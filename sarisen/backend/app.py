"""
SariSense API powered by Flask, Waitress, and PostgreSQL (Supabase).

API endpoints:
GET    /api/health
POST   /api/auth/register
POST   /api/auth/login
GET    /api/me

GET    /api/products
POST   /api/products
PATCH  /api/products/<product_id>
DELETE /api/products/<product_id>

POST   /api/sales
GET    /api/sales?days=7

GET    /api/dashboard
GET    /api/forecast/<product_id>?days=7
GET    /api/restock
GET    /api/alerts
POST   /api/alerts/<alert_id>/verify
POST   /api/assistant
"""
import math
import os
import re
import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal

from dotenv import load_dotenv

load_dotenv()

from flask import Flask, g, jsonify, request
from flask_cors import CORS
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
import psycopg2
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix

from auth import (
    hash_password,
    invalidate_user_token_cache,
    make_token,
    password_fingerprint,
    require_auth,
    verify_password,
)
from db import db_cursor, healthcheck, init_pool
from ml.analytics import (
    build_recovery_plan,
    classify_catalog_fsn,
    compute_seasonal_store_forecast,
    compute_store_trend_state,
    rolling_window_dates,
)
from ml.assistant_nlp import answer_question, extract_sales_period
from ml.engine import (
    build_series,
    detect_anomalies,
    forecast_product,
    model_info,
    reset_client_date_override,
    set_client_date_override,
    today_ph,
)

# Configure the Flask app, reverse-proxy IP handling, CORS, and rate limiter.
app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.config["JSON_SORT_KEYS"] = False
app.config["MAX_CONTENT_LENGTH"] = 1 * 1024 * 1024      # 1 MB request cap

_is_prod = bool(os.environ.get("RENDER")) or os.environ.get("SARISENSE_ENV") == "production"
_allow_client_date_sync = os.environ.get("ALLOW_CLIENT_DATE_SYNC", "true").strip().lower() in ("1", "true", "yes", "on")
_raw_origins = os.environ.get("ALLOWED_ORIGINS")
if _raw_origins is None:
    _origins = [] if _is_prod else ["*"]
else:
    _origins = [o.strip() for o in _raw_origins.split(",") if o.strip()]
CORS(
    app,
    resources={
        r"/api/*": {
            "origins": _origins,
            "allow_headers": ["Content-Type", "Authorization", "X-Client-Date"],
        }
    },
    max_age=600,
)

limiter = Limiter(
    key_func=get_remote_address,
    app=app,
    default_limits=[],
    storage_uri="memory://",
)

_CLIENT_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CLIENT_DATE_MIN = date(2020, 1, 1)
_CLIENT_DATE_MAX = date(2035, 12, 31)


def _parse_client_date(raw: str | None) -> date | None:
    """Validate X-Client-Date against YYYY-MM-DD and safe demo bounds."""
    if not raw:
        return None
    val = raw.strip()
    if not _CLIENT_DATE_RE.match(val):
        return None
    try:
        parsed = date.fromisoformat(val)
    except ValueError:
        return None
    if parsed < _CLIENT_DATE_MIN or parsed > _CLIENT_DATE_MAX:
        return None
    return parsed


@app.before_request
def _apply_client_date_header():
    """Bind a validated client PH calendar date for this request when enabled."""
    g._client_date_token = None
    if not _allow_client_date_sync:
        return
    parsed = _parse_client_date(request.headers.get("X-Client-Date"))
    if parsed is not None:
        g._client_date_token = set_client_date_override(parsed)


@app.teardown_request
def _clear_client_date_header(_exc=None):
    """Reset the request-scoped client date override after request handling."""
    token = getattr(g, "_client_date_token", None)
    if token is not None:
        reset_client_date_override(token)
        g._client_date_token = None


@app.after_request
def add_security_headers(response):
    """Attach standard security headers to API responses."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


_DATA_URL_AVATAR_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$")
_avatar_col_ready = False
_owner_parts_ready = False
_exp_col_ready = False
_inv_logs_ready = False
_promos_ready = False

STOCK_OUT_REASONS = (
    "Damaged / Spoiled",
    "Expired",
    "Personal / Store Use",
    "Lost / Shrinkage",
    "Other",
)


def _has_avatar_column() -> bool:
    """Check once whether stores.avatar_url exists so deploys stay backwards-compatible."""
    global _avatar_col_ready
    if _avatar_col_ready:
        return True
    with db_cursor() as cur:
        cur.execute(
            "select 1 from information_schema.columns "
            "where table_name = 'stores' and column_name = 'avatar_url'"
        )
        if cur.fetchone():
            _avatar_col_ready = True
            return True
    return False


def _has_owner_name_parts() -> bool:
    """Check once whether split owner name columns exist on stores."""
    global _owner_parts_ready
    if _owner_parts_ready:
        return True
    with db_cursor() as cur:
        cur.execute(
            "select count(*) as cnt from information_schema.columns "
            "where table_name = 'stores' "
            "  and column_name in ('owner_last_name', 'owner_first_name', 'owner_middle_name')"
        )
        row = cur.fetchone()
        if row and int(row["cnt"]) == 3:
            _owner_parts_ready = True
            return True
    return False


def _has_expiration_column() -> bool:
    """Check once whether products.expiration_date exists so deploys stay backwards-compatible."""
    global _exp_col_ready
    if _exp_col_ready:
        return True
    with db_cursor() as cur:
        cur.execute(
            "select 1 from information_schema.columns "
            "where table_name = 'products' and column_name = 'expiration_date'"
        )
        if cur.fetchone():
            _exp_col_ready = True
            return True
    return False


def _parse_expiration_date(raw):
    """Parse optional YYYY-MM-DD expiration date or return None."""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        d = date.fromisoformat(s)
    except ValueError as exc:
        raise ValueError("Invalid expiration date format. Use YYYY-MM-DD.") from exc
    if d.year < 2000 or d.year > 2100:
        raise ValueError("Expiration date must be between year 2000 and 2100.")
    return d


def _norm_space(val) -> str:
    return re.sub(r"\s+", " ", str(val or "").strip())


def _norm_cmp(val) -> str:
    return _norm_space(val).lower()


def _build_owner_name(first: str, middle: str, last: str) -> str:
    return " ".join(part for part in (_norm_space(first), _norm_space(middle), _norm_space(last)) if part)[:100]


def _has_inventory_logs_table() -> bool:
    """Check once whether inventory_logs exists so deploys stay backwards-compatible."""
    global _inv_logs_ready
    if _inv_logs_ready:
        return True
    with db_cursor() as cur:
        cur.execute("select to_regclass('public.inventory_logs') as tbl")
        row = cur.fetchone()
        if row and row.get("tbl"):
            _inv_logs_ready = True
            return True
    return False


def _ensure_promotions_table() -> bool:
    """Ensure additive store_promotions table exists without altering existing schema tables."""
    global _promos_ready
    if _promos_ready:
        return True
    try:
        with db_cursor() as cur:
            cur.execute("select to_regclass('public.store_promotions') as tbl")
            row = cur.fetchone()
            if row and row.get("tbl"):
                _promos_ready = True
                return True
        with db_cursor(commit=True) as cur:
            cur.execute(
                """
                create table if not exists store_promotions (
                    id                   uuid          primary key default gen_random_uuid(),
                    store_id             uuid          not null references stores(id) on delete cascade,
                    promo_type           text          not null check (promo_type in ('discount', 'combo')),
                    primary_product_id   uuid          not null references products(id) on delete cascade,
                    secondary_product_id uuid          references products(id) on delete cascade,
                    title                text          not null,
                    original_price       numeric(10,2) not null check (original_price >= 0),
                    promo_price          numeric(10,2) not null check (promo_price >= 0),
                    units_sold           integer       not null default 0 check (units_sold >= 0),
                    recovered_revenue    numeric(12,2) not null default 0 check (recovered_revenue >= 0),
                    status               text          not null default 'active' check (status in ('active', 'ended')),
                    created_at           timestamptz   not null default now(),
                    expires_at           timestamptz   not null default (now() + interval '7 days')
                );
                create index if not exists idx_store_promotions_store_status
                    on store_promotions (store_id, status, expires_at);
                alter table store_promotions enable row level security;
                """
            )
        _promos_ready = True
        return True
    except Exception as exc:  # noqa: BLE001
        app.logger.warning("store_promotions init skipped: %s", exc)
        return False


def _end_stale_promotions(cur, store_id: str) -> None:
    """End expired promotions and any active discount/combo tied to inactive or zero-stock items."""
    cur.execute(
        """
        update store_promotions
        set status = 'ended'
        where store_id = %s and status = 'active' and expires_at <= now()
        """,
        (store_id,),
    )
    cur.execute(
        """
        update store_promotions sp
        set status = 'ended'
        from products p
        where sp.store_id = %s and sp.status = 'active'
          and (
            (sp.primary_product_id = p.id and (p.is_active = false or p.stock <= 0))
            or (sp.secondary_product_id = p.id and (p.is_active = false or p.stock <= 0))
          )
        """,
        (store_id,),
    )


def _fetch_store_promotions(store_id: str, include_recent: bool = True) -> list[dict]:
    """Auto-expire lapsed promotions on read, then return store promotions with product metadata."""
    if not _ensure_promotions_table():
        return []
    with db_cursor(commit=True) as cur:
        _end_stale_promotions(cur, store_id)
        status_clause = (
            "(sp.status = 'active' or sp.created_at >= now() - interval '30 days')"
            if include_recent
            else "sp.status = 'active'"
        )
        cur.execute(
            f"""
            select sp.id, sp.store_id, sp.promo_type, sp.primary_product_id, sp.secondary_product_id,
                   sp.title, sp.original_price, sp.promo_price, sp.units_sold, sp.recovered_revenue,
                   sp.status, sp.created_at, sp.expires_at,
                   greatest(0, ceil(extract(epoch from (sp.expires_at - now())) / 86400.0))::int as days_remaining,
                   p1.name as primary_name, p1.stock as primary_stock,
                   p1.sell_price as primary_sell_price, p1.cost_price as primary_cost_price,
                   p2.name as secondary_name, p2.stock as secondary_stock,
                   p2.sell_price as secondary_sell_price, p2.cost_price as secondary_cost_price
            from store_promotions sp
            join products p1 on p1.id = sp.primary_product_id
            left join products p2 on p2.id = sp.secondary_product_id
            where sp.store_id = %s and {status_clause}
            order by (sp.status = 'active') desc, sp.created_at desc
            """,
            (store_id,),
        )
        return cur.fetchall()


def _record_inventory_log(
    cur,
    store_id: str,
    product_id,
    product_name: str,
    action: str,
    qty_change: int = 0,
    stock_before=None,
    stock_after=None,
    reason=None,
    note=None,
) -> None:
    """Write an audit entry inside the active transaction when inventory_logs is present."""
    if not _has_inventory_logs_table():
        return
    cur.execute(
        """
        insert into inventory_logs
            (store_id, product_id, product_name, action, qty_change,
             stock_before, stock_after, reason, note)
        values (%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        (
            store_id,
            product_id,
            product_name,
            action,
            int(qty_change or 0),
            stock_before,
            stock_after,
            (reason or "").strip()[:80] or None,
            (note or "").strip()[:200] or None,
        ),
    )
_restock_cache: dict = {}
_forecast_cache: dict = {}
_analytics_cache: dict = {}
RESTOCK_TTL = 300        # 5 minutes


def _invalidate_store_caches(store_id: str) -> None:
    """Clear cached restock, forecast, and analytics payloads belonging to a store."""
    sid = str(store_id)
    for cache in (_restock_cache, _forecast_cache, _analytics_cache):
        for key in [k for k in cache if k[0] == sid]:
            cache.pop(key, None)


# General formatting and query helpers.
def clean(value):
    """Make psycopg2 types JSON-serialisable."""
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    return value


def ok(payload=None, **kwargs):
    data = payload if payload is not None else {}
    if kwargs:
        data = {**data, **kwargs}
    return jsonify(clean(data))


def bad(message: str, status: int = 400):
    return jsonify({"error": message}), status


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _parse_float(raw, label: str, min_val: float = 0.0, max_val: float = 1_000_000.0) -> float:
    val = float(raw)
    if not math.isfinite(val):
        raise ValueError(f"{label} must be a valid finite number.")
    if val < min_val or val > max_val:
        raise ValueError(f"{label} must be between {min_val:g} and {max_val:,.0f}.")
    return val


def _parse_int(raw, label: str, min_val: int = 0, max_val: int = 1_000_000) -> int:
    if isinstance(raw, bool):
        raise ValueError(f"{label} must be a whole number.")
    val = int(raw)
    if val < min_val or val > max_val:
        raise ValueError(f"{label} must be between {min_val} and {max_val:,}.")
    return val


def _product_series(store_id: str, product_id: str, days: int = 120):
    today = today_ph()
    with db_cursor() as cur:
        cur.execute(
            """
            select sold_at, sum(quantity)::int as quantity
            from sales
            where store_id = %s and product_id = %s and sold_at >= %s and sold_at <= %s
            group by sold_at
            order by sold_at
            """,
            (store_id, product_id, today - timedelta(days=days), today),
        )
        rows = cur.fetchall()
    return build_series(rows, days=days)


# Health check endpoint.
@app.get("/api/health")
def health():
    return ok({
        "status": "ok",
        "database": healthcheck(),
        "model": model_info(),
        "time": datetime.utcnow().isoformat(timespec="seconds") + "Z",
    })


# Authentication and store profile endpoints.
@app.post("/api/auth/register")
@limiter.limit("5 per minute")
def register():
    data = request.get_json(silent=True) or {}
    store_name = _norm_space(data.get("store_name"))
    last_name = _norm_space(data.get("owner_last_name"))
    first_name = _norm_space(data.get("owner_first_name"))
    middle_name = _norm_space(data.get("owner_middle_name"))
    owner_name = _build_owner_name(first_name, middle_name, last_name) or _norm_space(data.get("owner_name"))
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    language = (data.get("language") or "en").lower()

    if len(store_name) < 2 or len(store_name) > 100:
        return bad("Store name must be between 2 and 100 characters.")
    if not last_name or not first_name:
        return bad("Last name and first name are required.")
    if len(last_name) > 60 or len(first_name) > 60 or len(middle_name) > 60:
        return bad("Name fields must be at most 60 characters each.")
    if len(email) > 254 or not EMAIL_RE.match(email):
        return bad("Please enter a valid email address.")
    if len(password) < 6 or len(password) > 128:
        return bad("Password must be between 6 and 128 characters.")
    if language not in ("en", "tl", "ceb"):
        language = "en"

    pw_hash = hash_password(password)
    has_parts = _has_owner_name_parts()
    try:
        with db_cursor(commit=True) as cur:
            cur.execute("select 1 from users where lower(email) = %s", (email,))
            if cur.fetchone():
                return bad("That email is already registered.", 409)

            if has_parts:
                cur.execute(
                    """
                    insert into stores
                        (name, owner_name, owner_last_name, owner_first_name, owner_middle_name, language)
                    values (%s,%s,%s,%s,%s,%s)
                    returning id
                    """,
                    (store_name, owner_name, last_name, first_name, middle_name or None, language),
                )
            else:
                cur.execute(
                    "insert into stores (name, owner_name, language) values (%s,%s,%s) returning id",
                    (store_name, owner_name, language),
                )
            store_id = cur.fetchone()["id"]

            cur.execute(
                "insert into users (store_id, email, password_hash) values (%s,%s,%s) returning id",
                (store_id, email, pw_hash),
            )
            user_id = cur.fetchone()["id"]
    except psycopg2.errors.UniqueViolation:
        return bad("That email is already registered.", 409)

    return ok({
        "token": make_token(user_id, store_id, password_fingerprint(pw_hash)),
        "store": {
            "id": str(store_id),
            "name": store_name,
            "owner_name": owner_name,
            "owner_last_name": last_name,
            "owner_first_name": first_name,
            "owner_middle_name": middle_name,
            "email": email,
            "language": language,
            "avatar_url": "",
        },
    }), 201


@app.post("/api/auth/login")
@limiter.limit("10 per minute")
def login():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""

    if not email or len(email) > 254 or not password or len(password) > 128:
        return bad("Incorrect email or password.", 401)

    avatar_sel = ", s.avatar_url" if _has_avatar_column() else ""
    parts_sel = (
        ", s.owner_last_name, s.owner_first_name, s.owner_middle_name"
        if _has_owner_name_parts()
        else ""
    )
    with db_cursor() as cur:
        cur.execute(
            f"""
            select u.id as user_id, u.email, u.password_hash,
                   s.id as store_id, s.name as store_name, s.owner_name, s.language{avatar_sel}{parts_sel}
            from users u
            join stores s on s.id = u.store_id
            where lower(u.email) = %s
            """,
            (email,),
        )
        row = cur.fetchone()

    if not row or not verify_password(password, row["password_hash"]):
        return bad("Incorrect email or password.", 401)

    first = row.get("owner_first_name") or ""
    middle = row.get("owner_middle_name") or ""
    last = row.get("owner_last_name") or ""
    combined = row["owner_name"] or _build_owner_name(first, middle, last)

    return ok({
        "token": make_token(row["user_id"], row["store_id"], password_fingerprint(row["password_hash"])),
        "store": {
            "id": str(row["store_id"]),
            "name": row["store_name"],
            "owner_name": combined,
            "owner_last_name": last,
            "owner_first_name": first,
            "owner_middle_name": middle,
            "email": row["email"],
            "language": row["language"],
            "avatar_url": row.get("avatar_url") or "",
        },
    })


@app.post("/api/auth/forgot-password")
@limiter.limit("5 per 15 minutes")
def forgot_password():
    """Verify store and owner identity fields to reset a forgotten password."""
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    store_name = _norm_space(data.get("store_name"))
    last_name = _norm_space(data.get("owner_last_name"))
    first_name = _norm_space(data.get("owner_first_name"))
    middle_name = _norm_space(data.get("owner_middle_name"))
    new_pw = data.get("new_password") or ""

    if not email or len(email) > 254 or not EMAIL_RE.match(email):
        return bad("Please enter a valid email address.")
    if email == "demo@sarisen.app":
        return bad("The demo account password cannot be reset here.", 403)
    if not store_name or not last_name or not first_name:
        return bad("Email, store name, last name, and first name are required.")
    if len(new_pw) < 6 or len(new_pw) > 128:
        return bad("New password must be between 6 and 128 characters.")

    has_parts = _has_owner_name_parts()
    parts_sel = (
        ", s.owner_last_name, s.owner_first_name, s.owner_middle_name"
        if has_parts
        else ""
    )

    with db_cursor(commit=True) as cur:
        cur.execute(
            f"""
            select u.id as user_id, s.name as store_name, s.owner_name{parts_sel}
            from users u
            join stores s on s.id = u.store_id
            where lower(u.email) = %s
            """,
            (email,),
        )
        row = cur.fetchone()

        if not row or _norm_cmp(row["store_name"]) != _norm_cmp(store_name):
            return bad("Account details do not match our records. Please check your entries.")

        stored_last = row.get("owner_last_name") or ""
        stored_first = row.get("owner_first_name") or ""
        stored_middle = row.get("owner_middle_name") or ""

        if has_parts and (stored_last or stored_first):
            name_ok = (
                _norm_cmp(stored_last) == _norm_cmp(last_name)
                and _norm_cmp(stored_first) == _norm_cmp(first_name)
                and _norm_cmp(stored_middle) == _norm_cmp(middle_name)
            )
        else:
            # Fallback for legacy accounts created before split owner-name columns.
            stored_owner = _norm_cmp(row.get("owner_name"))
            if not stored_owner:
                return bad("This account has no owner name on record. Contact support to reset.")
            candidate = _norm_cmp(_build_owner_name(first_name, middle_name, last_name))
            candidate_alt = _norm_cmp(f"{last_name} {first_name} {middle_name}")
            name_ok = stored_owner in (candidate, candidate_alt)

        if not name_ok:
            return bad("Account details do not match our records. Please check your entries.")

        new_hash = hash_password(new_pw)
        cur.execute(
            "update users set password_hash = %s where id = %s",
            (new_hash, row["user_id"]),
        )

    invalidate_user_token_cache(row["user_id"])
    return ok({"reset": True})


def _fetch_store_profile(store_id: str, user_id: str):
    avatar_sel = ", s.avatar_url" if _has_avatar_column() else ""
    parts_sel = (
        ", s.owner_last_name, s.owner_first_name, s.owner_middle_name"
        if _has_owner_name_parts()
        else ""
    )
    with db_cursor() as cur:
        cur.execute(
            f"""
            select s.id, s.name, s.owner_name, s.language, s.created_at{avatar_sel}{parts_sel},
                   u.email
            from stores s
            left join users u on u.id = %s and u.store_id = s.id
            where s.id = %s
            """,
            (user_id, store_id),
        )
        store = cur.fetchone()
    if store:
        store.setdefault("avatar_url", "")
        store["owner_last_name"] = store.get("owner_last_name") or ""
        store["owner_first_name"] = store.get("owner_first_name") or ""
        store["owner_middle_name"] = store.get("owner_middle_name") or ""
        if not store.get("owner_name"):
            store["owner_name"] = _build_owner_name(
                store["owner_first_name"], store["owner_middle_name"], store["owner_last_name"]
            )
    return store


@app.get("/api/me")
@require_auth
def me():
    store = _fetch_store_profile(g.store_id, g.user_id)
    if not store:
        return bad("Store not found.", 404)
    return ok({"store": store})


@app.patch("/api/me")
@require_auth
def update_me():
    data = request.get_json(silent=True) or {}
    fields, values = [], []

    if "name" in data and data["name"] is not None:
        name = _norm_space(data["name"])
        if len(name) < 2 or len(name) > 100:
            return bad("Store name must be between 2 and 100 characters.")
        fields.append("name = %s")
        values.append(name)

    has_parts_payload = any(
        k in data for k in ("owner_last_name", "owner_first_name", "owner_middle_name")
    )
    if has_parts_payload:
        last_name = _norm_space(data.get("owner_last_name"))
        first_name = _norm_space(data.get("owner_first_name"))
        middle_name = _norm_space(data.get("owner_middle_name"))
        if len(last_name) > 60 or len(first_name) > 60 or len(middle_name) > 60:
            return bad("Name fields must be at most 60 characters each.")
        if (last_name and not first_name) or (first_name and not last_name):
            return bad("Please provide both last name and first name.")
        combined = _build_owner_name(first_name, middle_name, last_name)
        fields.append("owner_name = %s")
        values.append(combined)
        if _has_owner_name_parts():
            fields.extend([
                "owner_last_name = %s",
                "owner_first_name = %s",
                "owner_middle_name = %s",
            ])
            values.extend([last_name or None, first_name or None, middle_name or None])
    elif "owner_name" in data and data["owner_name"] is not None:
        owner = _norm_space(data["owner_name"])
        if len(owner) > 100:
            return bad("Owner name is too long (max 100 characters).")
        fields.append("owner_name = %s")
        values.append(owner)

    if "language" in data and data["language"] is not None:
        lang = str(data["language"]).strip().lower()
        if lang not in ("en", "tl", "ceb"):
            return bad("Language must be English, Tagalog, or Cebuano.")
        fields.append("language = %s")
        values.append(lang)

    if "avatar_url" in data:
        raw_avatar = (data["avatar_url"] or "").strip()
        if raw_avatar:
            if len(raw_avatar) > 65000 or not _DATA_URL_AVATAR_RE.match(raw_avatar):
                return bad("Invalid profile photo format or size.")
        if not _has_avatar_column():
            return bad("Profile photo storage is not enabled on this server yet.")
        fields.append("avatar_url = %s")
        values.append(raw_avatar or None)

    if not fields:
        return bad("Nothing to update.")

    values.append(g.store_id)
    with db_cursor(commit=True) as cur:
        cur.execute(
            f"update stores set {', '.join(fields)} where id = %s returning id",
            values,
        )
        if not cur.fetchone():
            return bad("Store not found.", 404)

    return ok({"store": _fetch_store_profile(g.store_id, g.user_id)})


@app.post("/api/auth/password")
@require_auth
@limiter.limit("5 per minute")
def change_password():
    data = request.get_json(silent=True) or {}
    current_pw = data.get("current_password") or ""
    new_pw = data.get("new_password") or ""

    if not current_pw:
        return bad("Current password is required.")
    if len(new_pw) < 6 or len(new_pw) > 128:
        return bad("New password must be between 6 and 128 characters.")
    if new_pw == current_pw:
        return bad("New password must be different from your current password.")

    new_hash = hash_password(new_pw)
    with db_cursor(commit=True) as cur:
        cur.execute("select password_hash from users where id = %s", (g.user_id,))
        user = cur.fetchone()
        if not user or not verify_password(current_pw, user["password_hash"]):
            return bad("Current password is incorrect.")

        cur.execute(
            "update users set password_hash = %s where id = %s",
            (new_hash, g.user_id),
        )

    invalidate_user_token_cache(g.user_id)
    fresh_token = make_token(g.user_id, g.store_id, password_fingerprint(new_hash))
    return ok({"updated": True, "token": fresh_token})


# Product management endpoints.
def _decorate_products_metadata(store_id: str, products: list[dict]) -> list[dict]:
    """Attach active promotion pricing and recomputed 30-day FSN analytics to product dicts."""
    if not products:
        return products
    promos = _fetch_store_promotions(store_id, include_recent=False)
    active_disc = {
        str(pr["primary_product_id"]): pr
        for pr in promos
        if pr.get("promo_type") == "discount"
    }
    fsn_by_id = (_fsn_cached(store_id).get("fsn") or {}).get("by_id") or {}
    for p in products:
        pid_str = str(p["id"])
        disc = active_disc.get(pid_str)
        if disc and p.get("is_active"):
            p["active_promo_id"] = str(disc["id"])
            p["promo_price"] = float(disc["promo_price"])
            p["promo_expires_at"] = disc["expires_at"]
        else:
            p["active_promo_id"] = None
            p["promo_price"] = None
            p["promo_expires_at"] = None
        m = fsn_by_id.get(pid_str)
        if m:
            p["fsn"] = m["fsn"]
            p["fsn_label"] = m["fsn_label"]
            p["units_30d"] = m["units_30d"]
            p["sell_through_pct"] = m["sell_through_pct"]
            p["days_on_hand"] = m["days_on_hand"]
            p["trend_pct"] = m["trend_pct"]
            p["is_new_sales"] = m.get("is_new_sales", False)
            p["is_declining"] = m["is_declining"]
        else:
            p["fsn"] = "non_moving"
            p["fsn_label"] = "Non-Moving"
            p["units_30d"] = 0
            p["is_new_sales"] = False
            p["sell_through_pct"] = 0.0
            p["days_on_hand"] = None
            p["trend_pct"] = 0.0
            p["is_declining"] = False
    return products


@app.get("/api/products")
@require_auth
def list_products():
    include_inactive = request.args.get("include_inactive", "").lower() in ("1", "true", "yes")
    active_filter = "" if include_inactive else "and is_active = true"
    exp_sel = "expiration_date" if _has_expiration_column() else "null::date as expiration_date"
    with db_cursor() as cur:
        cur.execute(
            f"""
            select id, name, category, cost_price, sell_price, stock,
                   lead_time_days, {exp_sel}, is_active, created_at
            from products
            where store_id = %s {active_filter}
            order by is_active desc, name
            """,
            (g.store_id,),
        )
        products = cur.fetchall()
    _decorate_products_metadata(g.store_id, products)
    return ok({"products": products})


@app.post("/api/products")
@require_auth
def create_product():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if len(name) < 2 or len(name) > 120:
        return bad("Product name must be between 2 and 120 characters.")

    category = (data.get("category") or "General").strip() or "General"
    if len(category) > 60:
        return bad("Category is too long (max 60 characters).")

    try:
        raw_cost = data.get("cost_price")
        raw_sell = data.get("sell_price")
        raw_stock = data.get("stock")
        raw_lead = data.get("lead_time_days")
        cost = 0.0 if raw_cost is None or raw_cost == "" else _parse_float(raw_cost, "Cost price", 0.0, 1_000_000.0)
        sell = 0.0 if raw_sell is None or raw_sell == "" else _parse_float(raw_sell, "Selling price", 0.0, 1_000_000.0)
        stock = 0 if raw_stock is None or raw_stock == "" else _parse_int(raw_stock, "Stock", 0, 1_000_000)
        lead = 3 if raw_lead is None or raw_lead == "" else _parse_int(raw_lead, "Lead time", 0, 365)
        exp_date = _parse_expiration_date(data.get("expiration_date"))
    except (TypeError, ValueError) as exc:
        return bad(str(exc) if ("must be" in str(exc) or "Invalid expiration" in str(exc)) else "Prices, stock and lead time must be valid numbers.")

    has_exp = _has_expiration_column()
    if exp_date is not None and not has_exp:
        return bad("Expiration date column is not enabled in Supabase yet.")

    with db_cursor(commit=True) as cur:
        if has_exp:
            cur.execute(
                """
                insert into products
                    (store_id, name, category, cost_price, sell_price, stock, lead_time_days, expiration_date)
                values (%s,%s,%s,%s,%s,%s,%s,%s)
                returning id, name, category, cost_price, sell_price, stock, lead_time_days, expiration_date, is_active, created_at
                """,
                (g.store_id, name, category, cost, sell, stock, lead, exp_date),
            )
            product = cur.fetchone()
        else:
            cur.execute(
                """
                insert into products
                    (store_id, name, category, cost_price, sell_price, stock, lead_time_days)
                values (%s,%s,%s,%s,%s,%s,%s)
                returning id, name, category, cost_price, sell_price, stock, lead_time_days, is_active, created_at
                """,
                (g.store_id, name, category, cost, sell, stock, lead),
            )
            product = cur.fetchone()
            product["expiration_date"] = None

        _record_inventory_log(
            cur,
            g.store_id,
            product["id"],
            product["name"],
            "created",
            qty_change=stock,
            stock_before=0,
            stock_after=stock,
            reason="Initial stock" if stock > 0 else "Product added",
            note=f"Exp {exp_date.isoformat()}" if exp_date else None,
        )

    _invalidate_store_caches(g.store_id)
    _decorate_products_metadata(g.store_id, [product])
    return ok({"product": product}), 201


@app.patch("/api/products/<product_id>")
@require_auth
def update_product(product_id):
    if not _UUID_RE.match(product_id):
        return bad("Product not found.", 404)

    data = request.get_json(silent=True) or {}
    fields, values = [], []
    has_exp = _has_expiration_column()

    if "name" in data and data["name"] is not None:
        name = str(data["name"]).strip()
        if len(name) < 2 or len(name) > 120:
            return bad("Product name must be between 2 and 120 characters.")
        fields.append("name = %s")
        values.append(name)

    if "category" in data and data["category"] is not None:
        category = str(data["category"]).strip() or "General"
        if len(category) > 60:
            return bad("Category is too long (max 60 characters).")
        fields.append("category = %s")
        values.append(category)

    for column, parser, max_val in (
        ("cost_price", _parse_float, 1_000_000.0),
        ("sell_price", _parse_float, 1_000_000.0),
        ("stock", _parse_int, 1_000_000),
        ("lead_time_days", _parse_int, 365),
    ):
        if column in data and data[column] is not None:
            label = column.replace("_", " ").capitalize()
            try:
                val = parser(data[column], label, 0, max_val)
            except (TypeError, ValueError) as exc:
                return bad(str(exc) if "must be" in str(exc) else f"{label} must be a valid number.")
            fields.append(f"{column} = %s")
            values.append(val)

    exp_touched = "expiration_date" in data
    if exp_touched:
        try:
            exp_date = _parse_expiration_date(data.get("expiration_date"))
        except ValueError as exc:
            return bad(str(exc))
        if has_exp:
            fields.append("expiration_date = %s")
            values.append(exp_date)
        elif exp_date is not None:
            return bad("Expiration date column is not enabled in Supabase yet.")

    add_delta = None
    remove_delta = None
    if "add_stock" in data and data["add_stock"] is not None:
        if "stock" in data and data["stock"] is not None:
            return bad("Specify either stock or add_stock, not both.")
        if "remove_stock" in data and data["remove_stock"] is not None:
            return bad("Specify either add_stock or remove_stock, not both.")
        try:
            add_delta = _parse_int(data["add_stock"], "Restock quantity", 1, 1_000_000)
        except (TypeError, ValueError) as exc:
            return bad(str(exc) if "must be" in str(exc) else "Restock quantity must be a whole number.")
        fields.append("stock = least(1000000, stock + %s)")
        values.append(add_delta)

    if "remove_stock" in data and data["remove_stock"] is not None:
        if "stock" in data and data["stock"] is not None:
            return bad("Specify either stock or remove_stock, not both.")
        try:
            remove_delta = _parse_int(data["remove_stock"], "Stock-out quantity", 1, 1_000_000)
        except (TypeError, ValueError) as exc:
            return bad(str(exc) if "must be" in str(exc) else "Stock-out quantity must be a whole number.")
        fields.append("stock = stock - %s")
        values.append(remove_delta)

    reason = (data.get("reason") or "").strip()
    note = (data.get("note") or "").strip()
    if len(reason) > 80:
        return bad("Reason is too long (max 80 characters).")
    if len(note) > 200:
        return bad("Note is too long (max 200 characters).")
    if remove_delta is not None:
        if not reason:
            reason = "Damaged / Spoiled"
        elif reason not in STOCK_OUT_REASONS:
            return bad("Invalid stock-out reason.")

    if "is_active" in data and data["is_active"] is not None:
        if not isinstance(data["is_active"], bool):
            return bad("is_active must be true or false.")
        fields.append("is_active = %s")
        values.append(data["is_active"])

    if not fields:
        return bad("Nothing to update.")

    exp_sel = "expiration_date" if has_exp else "null::date as expiration_date"
    with db_cursor(commit=True) as cur:
        cur.execute(
            f"""
            select id, name, category, cost_price, sell_price, stock, lead_time_days, {exp_sel}, is_active
            from products
            where id = %s and store_id = %s
            for update
            """,
            (product_id, g.store_id),
        )
        prev = cur.fetchone()
        if not prev:
            return bad("Product not found.", 404)

        if remove_delta is not None and remove_delta > int(prev["stock"]):
            return bad(f"Cannot stock out {remove_delta} unit(s); only {prev['stock']} in stock.")

        # Restocking a zero-stock shelf starts fresh unless a new expiry date is provided.
        if (
            add_delta is not None
            and int(prev["stock"] or 0) <= 0
            and not exp_touched
            and has_exp
            and prev.get("expiration_date") is not None
        ):
            fields.append("expiration_date = %s")
            values.append(None)

        values.extend([product_id, g.store_id])
        cur.execute(
            f"update products set {', '.join(fields)} "
            "where id = %s and store_id = %s "
            f"returning id, name, category, cost_price, sell_price, stock, lead_time_days, {exp_sel}, is_active, created_at",
            values,
        )
        product = cur.fetchone()

        old_stock = int(prev["stock"])
        new_stock = int(product["stock"])
        prev_exp = prev.get("expiration_date")
        new_exp = product.get("expiration_date")

        if add_delta is not None:
            exp_note = (
                f"Exp -> {new_exp.isoformat()}"
                if (exp_touched and prev_exp != new_exp and new_exp)
                else ("Stale exp cleared on fresh restock" if (prev_exp is not None and new_exp is None) else "")
            )
            full_note = "; ".join(p for p in (note, exp_note) if p) or None
            _record_inventory_log(
                cur, g.store_id, product["id"], product["name"], "stock_in",
                qty_change=new_stock - old_stock,
                stock_before=old_stock, stock_after=new_stock,
                reason=reason or "Supplier delivery", note=full_note,
            )
        elif remove_delta is not None:
            _record_inventory_log(
                cur, g.store_id, product["id"], product["name"], "stock_out",
                qty_change=new_stock - old_stock,
                stock_before=old_stock, stock_after=new_stock,
                reason=reason, note=note,
            )
        elif prev["is_active"] != product["is_active"]:
            action = "activated" if product["is_active"] else "deactivated"
            _record_inventory_log(
                cur, g.store_id, product["id"], product["name"], action,
                qty_change=0, stock_before=old_stock, stock_after=new_stock,
                reason="Product restored" if product["is_active"] else "Product deactivated",
            )
        else:
            changes = []
            if prev["name"] != product["name"]:
                changes.append(f"Name updated ({prev['name']})")
            if prev["category"] != product["category"]:
                changes.append(f"Category {prev['category']} -> {product['category']}")
            if float(prev["cost_price"]) != float(product["cost_price"]):
                changes.append(f"Cost PHP {float(prev['cost_price']):.2f} -> PHP {float(product['cost_price']):.2f}")
            if float(prev["sell_price"]) != float(product["sell_price"]):
                changes.append(f"Sell PHP {float(prev['sell_price']):.2f} -> PHP {float(product['sell_price']):.2f}")
            if old_stock != new_stock:
                changes.append(f"Stock {old_stock} -> {new_stock}")
            if int(prev["lead_time_days"]) != int(product["lead_time_days"]):
                changes.append(f"Lead {prev['lead_time_days']}d -> {product['lead_time_days']}d")
            if prev_exp != new_exp:
                old_lbl = prev_exp.isoformat() if prev_exp else "none"
                new_lbl = new_exp.isoformat() if new_exp else "none"
                changes.append(f"Exp {old_lbl} -> {new_lbl}")
            if changes:
                _record_inventory_log(
                    cur, g.store_id, product["id"], product["name"], "edit",
                    qty_change=new_stock - old_stock,
                    stock_before=old_stock, stock_after=new_stock,
                    reason="Product details updated",
                    note="; ".join(changes),
                )

        if new_stock <= 0 or not product["is_active"]:
            if _ensure_promotions_table():
                _end_stale_promotions(cur, g.store_id)

    _invalidate_store_caches(g.store_id)
    _decorate_products_metadata(g.store_id, [product])
    return ok({"updated": True, "product": product})


@app.delete("/api/products/<product_id>")
@require_auth
def delete_product(product_id):
    if not _UUID_RE.match(product_id):
        return bad("Product not found.", 404)

    with db_cursor(commit=True) as cur:
        cur.execute(
            "update products set is_active = false "
            "where id = %s and store_id = %s and is_active = true "
            "returning id, name, stock",
            (product_id, g.store_id),
        )
        prod = cur.fetchone()
        if not prod:
            return bad("Product not found.", 404)
        _record_inventory_log(
            cur, g.store_id, prod["id"], prod["name"], "deactivated",
            qty_change=0, stock_before=int(prod["stock"]), stock_after=int(prod["stock"]),
            reason="Product deactivated",
        )

    _invalidate_store_caches(g.store_id)
    return ok({"deleted": True})


@app.get("/api/inventory/logs")
@require_auth
def list_inventory_logs():
    if not _has_inventory_logs_table():
        return ok({"logs": [], "ready": False})

    try:
        days = max(1, min(int(request.args.get("days", 90)), 365))
    except ValueError:
        days = 90

    action = (request.args.get("action") or "").strip().lower()
    allowed_actions = {"stock_in", "stock_out", "edit", "created", "activated", "deactivated", "sale_undo"}
    product_id = (request.args.get("product_id") or "").strip()
    search_q = (request.args.get("q") or "").strip()

    where = ["store_id = %s", "created_at >= now() - (%s || ' days')::interval"]
    params = [g.store_id, days]

    if action and action != "all":
        if action not in allowed_actions:
            return bad("Invalid log action filter.")
        where.append("action = %s")
        params.append(action)

    if product_id:
        if not _UUID_RE.match(product_id):
            return bad("Invalid product filter.")
        where.append("product_id = %s")
        params.append(product_id)

    if search_q:
        like = f"%{search_q[:80]}%"
        where.append("(product_name ilike %s or coalesce(reason, '') ilike %s or coalesce(note, '') ilike %s)")
        params.extend([like, like, like])

    with db_cursor() as cur:
        cur.execute(
            f"""
            select id, product_id, product_name, action, qty_change,
                   stock_before, stock_after, reason, note, created_at
            from inventory_logs
            where {' and '.join(where)}
            order by created_at desc, id desc
            limit 200
            """,
            params,
        )
        rows = cur.fetchall()
    return ok({"logs": rows, "ready": True})


# Sales recording and listing endpoints.
def _stock_shortage_note(name: str, available: int, requested: int) -> str | None:
    """Return a plain-language shortage note when available stock cannot cover requested units."""
    if available <= 0:
        return f"{name} (out of stock)"
    if requested > available:
        return f"{name} (only {available} left)"
    return None


@app.post("/api/sales")
@require_auth
def create_sale():
    data = request.get_json(silent=True) or {}
    product_id = data.get("product_id")
    try:
        quantity = int(data.get("quantity") or 0)
    except (TypeError, ValueError):
        return bad("Quantity must be a whole number.")

    if not product_id or not _UUID_RE.match(str(product_id)):
        return bad("Product is required.")
    if quantity <= 0:
        return bad("Quantity must be greater than zero.")
    if quantity > 100000:
        return bad("Quantity exceeds the maximum allowed per transaction.")

    sold_at = str(data.get("sold_at") or today_ph().isoformat()).strip()
    try:
        sold_date = date.fromisoformat(sold_at)
    except ValueError:
        return bad("Invalid date format. Use YYYY-MM-DD.")

    today = today_ph()
    if sold_date > today:
        return bad("Sale date cannot be in the future.")
    if sold_date < today - timedelta(days=30):
        return bad("Sale date cannot be more than 30 days in the past.")

    applied_promo = None
    has_promos = _ensure_promotions_table()

    with db_cursor(commit=True) as cur:
        cur.execute(
            "select name, sell_price, stock from products where id = %s and store_id = %s and is_active = true for update",
            (product_id, g.store_id),
        )
        product = cur.fetchone()
        if not product:
            return bad("Product not found.", 404)

        shortage = _stock_shortage_note(product["name"], int(product["stock"] or 0), quantity)
        if shortage:
            return bad(f"Cannot record sale — {shortage}. Restock it in Inventory first.", 400)

        unit_price = float(product["sell_price"])
        if has_promos:
            _end_stale_promotions(cur, g.store_id)
            cur.execute(
                """
                select id, promo_price
                from store_promotions
                where store_id = %s
                  and promo_type = 'discount'
                  and primary_product_id = %s
                  and status = 'active'
                  and expires_at > now()
                order by created_at desc
                limit 1
                """,
                (g.store_id, product_id),
            )
            active_promo = cur.fetchone()
            if active_promo and float(active_promo["promo_price"]) < unit_price:
                unit_price = float(active_promo["promo_price"])
                applied_promo = {"id": str(active_promo["id"]), "promo_price": unit_price}

        oversold = False

        cur.execute(
            """
            insert into sales (store_id, product_id, quantity, unit_price, sold_at)
            values (%s,%s,%s,%s,%s)
            returning id, quantity, unit_price, sold_at
            """,
            (g.store_id, product_id, quantity, unit_price, sold_at),
        )
        sale = cur.fetchone()

        if applied_promo:
            cur.execute(
                """
                update store_promotions
                set units_sold = units_sold + %s,
                    recovered_revenue = round((recovered_revenue + %s::numeric), 2)
                where id = %s and store_id = %s
                """,
                (quantity, round(quantity * unit_price, 2), applied_promo["id"], g.store_id),
            )

        cur.execute(
            "update products set stock = greatest(0, stock - %s) "
            "where id = %s and store_id = %s returning stock",
            (quantity, product_id, g.store_id),
        )
        new_stock = int(cur.fetchone()["stock"])
        if new_stock <= 0 and has_promos:
            _end_stale_promotions(cur, g.store_id)

    _invalidate_store_caches(g.store_id)

    payload = {"sale": sale, "new_stock": new_stock, "oversold": oversold, "applied_promo": applied_promo}
    try:
        payload["new_alerts"] = _scan_product_anomalies(g.store_id, str(product_id), lookback=30)
        payload["unverified_alerts"] = _unverified_alert_count(g.store_id)
    except Exception as exc:                       # noqa: BLE001
        app.logger.warning("Auto anomaly scan skipped: %s", exc)

    return ok(payload), 201


@app.post("/api/sales/combo")
@require_auth
def create_combo_sale():
    """Atomically record a 2-item active combo sale, deducting 1 unit per item per combo set."""
    data = request.get_json(silent=True) or {}
    promo_id = str(data.get("promo_id") or "").strip()
    if not _UUID_RE.match(promo_id):
        return bad("Invalid combo promotion ID.")

    try:
        quantity = int(data.get("quantity") or 1)
    except (TypeError, ValueError):
        return bad("Quantity must be a whole number.")
    if quantity <= 0 or quantity > 1000:
        return bad("Combo quantity must be between 1 and 1,000.")

    sold_at = str(data.get("sold_at") or today_ph().isoformat()).strip()
    try:
        sold_date = date.fromisoformat(sold_at)
    except ValueError:
        return bad("Invalid date format. Use YYYY-MM-DD.")

    today = today_ph()
    if sold_date > today or sold_date < today - timedelta(days=30):
        return bad("Sale date must be within the last 30 days.")

    if not _ensure_promotions_table():
        return bad("Promotions table is not available.", 503)

    with db_cursor(commit=True) as cur:
        _end_stale_promotions(cur, g.store_id)
        cur.execute(
            """
            select id, primary_product_id, secondary_product_id, title, promo_price
            from store_promotions
            where id = %s and store_id = %s and promo_type = 'combo'
              and status = 'active' and expires_at > now()
            for update
            """,
            (promo_id, g.store_id),
        )
        promo = cur.fetchone()
        if not promo or not promo.get("secondary_product_id"):
            return bad("Combo promotion is inactive or expired.", 404)

        id1 = str(promo["primary_product_id"])
        id2 = str(promo["secondary_product_id"])
        ordered_ids = sorted([id1, id2])

        cur.execute(
            """
            select id, name, sell_price, stock, is_active
            from products
            where store_id = %s and id = any(%s::uuid[])
            order by id
            for update
            """,
            (g.store_id, ordered_ids),
        )
        locked = {str(r["id"]): r for r in cur.fetchall()}
        p1 = locked.get(id1)
        p2 = locked.get(id2)
        if not p1 or not p2 or not p1["is_active"] or not p2["is_active"]:
            return bad("One or both combo items are unavailable or inactive.", 400)

        if int(p1["stock"]) < quantity or int(p2["stock"]) < quantity:
            low_names = [
                f"{p['name']} ({int(p['stock'])} left)"
                for p in (p1, p2) if int(p["stock"]) < quantity
            ]
            return bad(f"Not enough stock for combo: {', '.join(low_names)}.", 400)

        combo_price = float(promo["promo_price"])
        s1 = float(p1["sell_price"] or 0)
        s2 = float(p2["sell_price"] or 0)
        total_reg = s1 + s2
        ratio1 = (s1 / total_reg) if total_reg > 0 else 0.5
        unit_p1 = round(combo_price * ratio1, 2)
        unit_p2 = round(combo_price - unit_p1, 2)

        inserted_sales = []
        updated_stocks = {}
        for prod, u_price in ((p1, unit_p1), (p2, unit_p2)):
            cur.execute(
                """
                insert into sales (store_id, product_id, quantity, unit_price, sold_at)
                values (%s,%s,%s,%s,%s)
                returning id, product_id, quantity, unit_price, sold_at
                """,
                (g.store_id, prod["id"], quantity, u_price, sold_at),
            )
            inserted_sales.append(cur.fetchone())

            cur.execute(
                "update products set stock = greatest(0, stock - %s) "
                "where id = %s and store_id = %s returning stock",
                (quantity, prod["id"], g.store_id),
            )
            updated_stocks[str(prod["id"])] = int(cur.fetchone()["stock"])

        total_rev = round(combo_price * quantity, 2)
        cur.execute(
            """
            update store_promotions
            set units_sold = units_sold + %s,
                recovered_revenue = round((recovered_revenue + %s::numeric), 2)
            where id = %s and store_id = %s
            returning units_sold, recovered_revenue
            """,
            (quantity, total_rev, promo_id, g.store_id),
        )
        promo_stats = cur.fetchone()
        if any(st <= 0 for st in updated_stocks.values()):
            _end_stale_promotions(cur, g.store_id)

    _invalidate_store_caches(g.store_id)
    for pid_scan in (id1, id2):
        try:
            _scan_product_anomalies(g.store_id, pid_scan, lookback=30)
        except Exception as exc:  # noqa: BLE001
            app.logger.warning("Combo anomaly scan skipped: %s", exc)

    return ok({
        "promo_id": promo_id,
        "title": promo["title"],
        "quantity": quantity,
        "total_amount": total_rev,
        "sales": inserted_sales,
        "stocks": updated_stocks,
        "promo_stats": promo_stats,
        "unverified_alerts": _unverified_alert_count(g.store_id),
    }), 201


@app.post("/api/sales/batch")
@require_auth
def create_batch_sale():
    """Atomically record multiple selected products in a single checkout transaction."""
    data = request.get_json(silent=True) or {}
    raw_items = data.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        return bad("Select at least one product to record a sale.")
    if len(raw_items) > 100:
        return bad("Too many items in one checkout (max 100).")

    merged: dict[str, int] = {}
    order: list[str] = []
    for entry in raw_items:
        if not isinstance(entry, dict):
            return bad("Invalid item payload.")
        pid = str(entry.get("product_id") or "").strip()
        if not _UUID_RE.match(pid):
            return bad("Invalid product ID in cart.")
        try:
            qty = int(entry.get("quantity") or 0)
        except (TypeError, ValueError):
            return bad("Quantity must be a whole number.")
        if qty <= 0 or qty > 100000:
            return bad("Each item quantity must be between 1 and 100,000.")
        if pid not in merged:
            merged[pid] = 0
            order.append(pid)
        merged[pid] += qty
        if merged[pid] > 100000:
            return bad("Combined item quantity exceeds 100,000.")

    if len(order) > 50:
        return bad("Maximum 50 distinct products per checkout.")

    sold_at = str(data.get("sold_at") or today_ph().isoformat()).strip()
    try:
        sold_date = date.fromisoformat(sold_at)
    except ValueError:
        return bad("Invalid date format. Use YYYY-MM-DD.")

    today = today_ph()
    if sold_date > today:
        return bad("Sale date cannot be in the future.")
    if sold_date < today - timedelta(days=30):
        return bad("Sale date cannot be more than 30 days in the past.")

    ordered_ids = sorted(order)
    has_promos = _ensure_promotions_table()
    inserted_sales = []
    updated_stocks = {}
    applied_promos = []
    oversold_items = []
    total_units = 0
    total_amount = 0.0

    with db_cursor(commit=True) as cur:
        cur.execute(
            """
            select id, name, sell_price, stock, is_active
            from products
            where store_id = %s and id = any(%s::uuid[])
            order by id
            for update
            """,
            (g.store_id, ordered_ids),
        )
        locked = {str(r["id"]): r for r in cur.fetchall()}
        for pid in order:
            prod = locked.get(pid)
            if not prod or not prod["is_active"]:
                return bad("One or more selected products were not found or are inactive.", 404)

        shortages = [
            note
            for pid in order
            if (note := _stock_shortage_note(locked[pid]["name"], int(locked[pid]["stock"] or 0), merged[pid]))
        ]
        if shortages:
            return bad(f"Cannot record sale — {', '.join(shortages)}.", 400)

        promo_by_prod = {}
        if has_promos:
            _end_stale_promotions(cur, g.store_id)
            cur.execute(
                """
                select id, primary_product_id, promo_price
                from store_promotions
                where store_id = %s
                  and promo_type = 'discount'
                  and primary_product_id = any(%s::uuid[])
                  and status = 'active'
                  and expires_at > now()
                order by created_at desc
                """,
                (g.store_id, ordered_ids),
            )
            for pr in cur.fetchall():
                promo_by_prod.setdefault(str(pr["primary_product_id"]), pr)

        for pid in order:
            prod = locked[pid]
            qty = merged[pid]
            unit_price = float(prod["sell_price"])
            pr = promo_by_prod.get(pid)
            if pr and float(pr["promo_price"]) < unit_price:
                unit_price = float(pr["promo_price"])
                applied_promos.append({"product_id": pid, "name": prod["name"], "promo_price": unit_price})
                cur.execute(
                    """
                    update store_promotions
                    set units_sold = units_sold + %s,
                        recovered_revenue = round((recovered_revenue + %s::numeric), 2)
                    where id = %s and store_id = %s
                    """,
                    (qty, round(qty * unit_price, 2), pr["id"], g.store_id),
                )

            cur.execute(
                """
                insert into sales (store_id, product_id, quantity, unit_price, sold_at)
                values (%s,%s,%s,%s,%s)
                returning id, product_id, quantity, unit_price, sold_at
                """,
                (g.store_id, pid, qty, unit_price, sold_at),
            )
            inserted_sales.append(cur.fetchone())

            cur.execute(
                "update products set stock = greatest(0, stock - %s) "
                "where id = %s and store_id = %s returning stock",
                (qty, pid, g.store_id),
            )
            updated_stocks[pid] = int(cur.fetchone()["stock"])
            total_units += qty
            total_amount += qty * unit_price

        if has_promos and any(st <= 0 for st in updated_stocks.values()):
            _end_stale_promotions(cur, g.store_id)

    _invalidate_store_caches(g.store_id)
    new_alerts = 0
    for pid in order:
        try:
            new_alerts += int(_scan_product_anomalies(g.store_id, pid, lookback=30) or 0)
        except Exception as exc:  # noqa: BLE001
            app.logger.warning("Batch anomaly scan skipped: %s", exc)

    return ok({
        "sales": inserted_sales,
        "item_count": len(order),
        "total_units": total_units,
        "total_amount": round(total_amount, 2),
        "stocks": updated_stocks,
        "applied_promos": applied_promos,
        "oversold_items": oversold_items,
        "new_alerts": new_alerts,
        "unverified_alerts": _unverified_alert_count(g.store_id),
    }), 201


@app.get("/api/promotions")
@require_auth
def list_promotions():
    promos = _fetch_store_promotions(g.store_id, include_recent=True)
    active_discounts = [p for p in promos if p["status"] == "active" and p["promo_type"] == "discount"]
    active_combos = [p for p in promos if p["status"] == "active" and p["promo_type"] == "combo"]
    return ok({
        "active_discounts": active_discounts,
        "active_combos": active_combos,
        "promotions": promos,
    })


@app.post("/api/promotions")
@require_auth
def activate_promotion():
    data = request.get_json(silent=True) or {}
    promo_type = str(data.get("promo_type") or "").strip().lower()
    primary_id = str(data.get("primary_product_id") or "").strip()
    secondary_id = str(data.get("secondary_product_id") or "").strip() or None

    if promo_type not in ("discount", "combo"):
        return bad("promo_type must be 'discount' or 'combo'.")
    if not _UUID_RE.match(primary_id):
        return bad("Invalid primary product ID.")
    if promo_type == "combo":
        if not secondary_id or not _UUID_RE.match(secondary_id) or secondary_id == primary_id:
            return bad("Combo promotion requires two distinct store products.")
    else:
        secondary_id = None

    if not _ensure_promotions_table():
        return bad("Unable to initialize promotions table.", 503)

    with db_cursor(commit=True) as cur:
        cur.execute(
            "select id, name, cost_price, sell_price, stock, is_active from products where id = %s and store_id = %s",
            (primary_id, g.store_id),
        )
        p1 = cur.fetchone()
        if not p1 or not p1["is_active"]:
            return bad("Primary product not found or inactive.", 404)
        if int(p1["stock"] or 0) <= 0:
            return bad(f"Cannot activate promo — {p1['name']} is out of stock.", 400)

        p2 = None
        if promo_type == "combo":
            cur.execute(
                "select id, name, cost_price, sell_price, stock, is_active from products where id = %s and store_id = %s",
                (secondary_id, g.store_id),
            )
            p2 = cur.fetchone()
            if not p2 or not p2["is_active"]:
                return bad("Paired product not found or inactive.", 404)
            if int(p2["stock"] or 0) <= 0:
                return bad(f"Cannot activate combo — {p2['name']} is out of stock.", 400)

        _end_stale_promotions(cur, g.store_id)

        if promo_type == "discount":
            cur.execute(
                """
                select id, title, original_price, promo_price, status, expires_at
                from store_promotions
                where store_id = %s and promo_type = 'discount' and primary_product_id = %s and status = 'active'
                limit 1
                """,
                (g.store_id, primary_id),
            )
            existing = cur.fetchone()
            if existing:
                return ok({"promotion": existing, "already_active": True})

            cost = float(p1["cost_price"] or 0)
            sell = float(p1["sell_price"] or 0)
            margin = sell - cost
            if sell <= cost or margin < 1.0:
                return bad("Product margin is too small to run a profitable discount.", 400)

            try:
                req_price = float(data.get("promo_price") or 0)
            except (TypeError, ValueError):
                req_price = 0.0
            max_disc = margin * 0.50
            min_safe = max(int(math.floor(cost)) + 1, int(math.ceil(sell - max_disc)))
            default_price = max(min_safe, int(round(sell - min(sell * 0.12, max_disc))))
            promo_int = int(round(req_price)) if req_price > 0 else default_price
            promo_int = max(min_safe, min(int(math.floor(sell)) if sell - math.floor(sell) >= 1.0 else int(sell) - 1, promo_int))
            if promo_int <= cost or promo_int >= sell:
                return bad("Cannot compute a whole-peso profitable promo price below regular selling price.", 400)
            orig_price = round(sell, 2)
            promo_price = round(float(promo_int), 2)
            title = f"{p1['name']} Promo"[:120]
        else:
            cur.execute(
                """
                select id, title, original_price, promo_price, status, expires_at
                from store_promotions
                where store_id = %s and promo_type = 'combo' and status = 'active'
                  and ((primary_product_id = %s and secondary_product_id = %s)
                       or (primary_product_id = %s and secondary_product_id = %s))
                limit 1
                """,
                (g.store_id, primary_id, secondary_id, secondary_id, primary_id),
            )
            existing = cur.fetchone()
            if existing:
                return ok({"promotion": existing, "already_active": True})

            cost_total = float(p1["cost_price"] or 0) + float(p2["cost_price"] or 0)
            reg_total = float(p1["sell_price"] or 0) + float(p2["sell_price"] or 0)
            gross = reg_total - cost_total
            if gross < 2.0:
                return bad("Combined combo margin is too small for a bundle discount.", 400)

            try:
                req_price = float(data.get("promo_price") or 0)
            except (TypeError, ValueError):
                req_price = 0.0
            default_int = int(round(reg_total - min(max(1.0, gross * 0.25), 3.0)))
            min_safe_bundle = int(math.floor(cost_total)) + 1
            max_safe_bundle = int(math.floor(reg_total - 1.0))
            bundle_int = int(round(req_price)) if req_price > 0 else default_int
            bundle_int = max(min_safe_bundle, min(max_safe_bundle, bundle_int))
            if bundle_int <= cost_total or bundle_int >= reg_total:
                return bad("Cannot compute a profitable whole-peso combo price.", 400)
            orig_price = round(reg_total, 2)
            promo_price = round(float(bundle_int), 2)
            title = f"{p1['name']} + {p2['name']}"[:120]

        cur.execute(
            """
            insert into store_promotions
                (store_id, promo_type, primary_product_id, secondary_product_id, title, original_price, promo_price)
            values (%s,%s,%s,%s,%s,%s,%s)
            returning id, store_id, promo_type, primary_product_id, secondary_product_id,
                      title, original_price, promo_price, units_sold, recovered_revenue,
                      status, created_at, expires_at
            """,
            (g.store_id, promo_type, primary_id, secondary_id, title, orig_price, promo_price),
        )
        created = cur.fetchone()

    _invalidate_store_caches(g.store_id)
    return ok({"promotion": created}), 201


@app.post("/api/promotions/<promo_id>/end")
@require_auth
def end_promotion(promo_id: str):
    if not _UUID_RE.match(str(promo_id)):
        return bad("Invalid promotion ID.")
    if not _ensure_promotions_table():
        return bad("Promotion not found.", 404)
    with db_cursor(commit=True) as cur:
        cur.execute(
            """
            update store_promotions
            set status = 'ended'
            where id = %s and store_id = %s and status = 'active'
            returning id
            """,
            (promo_id, g.store_id),
        )
        if not cur.fetchone():
            return bad("Active promotion not found.", 404)
    _invalidate_store_caches(g.store_id)
    return ok({"ended": True, "id": promo_id})


@app.delete("/api/sales/<int:sale_id>")
@require_auth
def delete_sale(sale_id: int):
    """Undo a recently recorded sale (within 24 hours) and restore stock."""
    with db_cursor(commit=True) as cur:
        cur.execute(
            """
            select id, created_at >= now() - interval '24 hours' as within_window
            from sales
            where id = %s and store_id = %s
            """,
            (sale_id, g.store_id),
        )
        sale_row = cur.fetchone()
        if not sale_row:
            return bad("Sale record not found.", 404)
        if not sale_row["within_window"]:
            return bad("Only sales recorded within the last 24 hours can be undone.", 400)

        cur.execute(
            """
            delete from sales
            where id = %s and store_id = %s
            returning product_id, quantity
            """,
            (sale_id, g.store_id),
        )
        removed = cur.fetchone()

        cur.execute(
            "update products set stock = least(1000000, stock + %s) "
            "where id = %s and store_id = %s returning name, stock",
            (removed["quantity"], removed["product_id"], g.store_id),
        )
        prod_row = cur.fetchone()
        new_stock = int(prod_row["stock"]) if prod_row else None
        if prod_row:
            restored = int(removed["quantity"])
            _record_inventory_log(
                cur, g.store_id, removed["product_id"], prod_row["name"], "sale_undo",
                qty_change=restored,
                stock_before=max(0, new_stock - restored),
                stock_after=new_stock,
                reason="Sale undone",
            )

    _invalidate_store_caches(g.store_id)
    return ok({
        "deleted": True,
        "product_id": str(removed["product_id"]),
        "restored_quantity": int(removed["quantity"]),
        "new_stock": new_stock,
    })


@app.get("/api/sales")
@require_auth
def list_sales():
    raw_start = (request.args.get("start") or "").strip()
    raw_end = (request.args.get("end") or "").strip()
    product_id = (request.args.get("product_id") or "").strip()
    search_q = (request.args.get("q") or "").strip()

    try:
        limit = max(1, min(int(request.args.get("limit", 200)), 500))
    except ValueError:
        limit = 200

    today = today_ph()
    if raw_start or raw_end:
        try:
            end_date = date.fromisoformat(raw_end) if raw_end else today
            start_date = date.fromisoformat(raw_start) if raw_start else (end_date - timedelta(days=30))
        except ValueError:
            return bad("Invalid date format. Use YYYY-MM-DD.")
        if start_date > end_date:
            return bad("Start date must be on or before end date.")
        if (end_date - start_date).days > 365:
            return bad("Date range cannot exceed 365 days.")
    else:
        try:
            days = max(1, min(int(request.args.get("days", 7)), 365))
        except ValueError:
            days = 7
        end_date = today
        start_date = rolling_window_dates(today, days)["start_date"]

    where = ["s.store_id = %s", "s.sold_at >= %s", "s.sold_at <= %s"]
    params = [g.store_id, start_date, end_date]

    if product_id:
        if not _UUID_RE.match(product_id):
            return bad("Invalid product filter.")
        where.append("s.product_id = %s")
        params.append(product_id)

    if search_q:
        where.append("p.name ilike %s")
        params.append(f"%{search_q[:80]}%")

    clause = " and ".join(where)
    with db_cursor() as cur:
        cur.execute(
            f"""
            select count(*) as transactions,
                   coalesce(sum(s.quantity), 0)::int as total_units,
                   coalesce(sum(s.quantity * s.unit_price), 0) as total_revenue
            from sales s
            join products p on p.id = s.product_id
            where {clause}
            """,
            params,
        )
        summary = cur.fetchone()

        cur.execute(
            f"""
            select s.id, s.product_id, s.quantity, s.unit_price, s.sold_at, s.created_at,
                   (s.created_at >= now() - interval '24 hours') as can_undo,
                   p.name as product_name, p.category
            from sales s
            join products p on p.id = s.product_id
            where {clause}
            order by s.sold_at desc, s.created_at desc
            limit %s
            """,
            [*params, limit],
        )
        rows = cur.fetchall()
    return ok({"sales": rows, "summary": summary})


# Restock metrics and demand forecast calculations.
def _restock_metrics(product: dict, predicted_total: float, horizon: int, fsn_meta: dict | None = None) -> dict:
    """Compute urgency, days until stockout, suggested order, and capital."""
    fsn_meta = fsn_meta or {}
    action = fsn_meta.get("restock_action") or "restock"
    raw_pred = max(0.0, float(predicted_total or 0.0))
    effective_total = raw_pred * 0.85 if action == "restock_carefully" else raw_pred

    avg_daily = effective_total / horizon if horizon else 0.0
    stock = int(product["stock"])
    raw_lead = product.get("lead_time_days")
    lead = 3 if raw_lead is None else int(raw_lead)

    days_left = (stock / avg_daily) if avg_daily > 0.01 else 999.0
    if action == "pause_buying":
        suggested = 0
        urgency = "low"
    else:
        suggested = max(0, math.ceil(effective_total + avg_daily * lead - stock))
        if avg_daily <= 0.01 or suggested == 0:
            urgency = "low"
        elif days_left <= lead:
            urgency = "critical"
        elif days_left <= lead * 2:
            urgency = "high"
        elif days_left <= 7:
            urgency = "medium"
        else:
            urgency = "low"

    capital = suggested * float(product["cost_price"])
    is_paused = action == "pause_buying"
    final_action = action if is_paused else ("enough" if suggested == 0 else action)

    return {
        "predicted_demand": int(round(effective_total)),
        "avg_daily": round(avg_daily, 1),
        "days_until_stockout": max(0, int(round(days_left))) if days_left < 900 else None,
        "suggested_quantity": int(suggested),
        "capital_needed": round(capital, 2),
        "urgency": urgency,
        "restock_action": final_action,
        "restock_paused": is_paused,
        "fsn": fsn_meta.get("fsn"),
        "fsn_label": fsn_meta.get("fsn_label"),
        "expiring_soon": bool(fsn_meta.get("expiring_soon")),
    }


def _compute_restock(store_id: str, horizon: int = 7):
    """Forecast every product once, then rank restock urgency using unified FSN rules."""
    with db_cursor() as cur:
        cur.execute(
            """
            select id, name, category, cost_price, sell_price, stock, lead_time_days
            from products
            where store_id = %s and is_active = true
            order by name
            """,
            (store_id,),
        )
        products = cur.fetchall()

        cur.execute(
            """
            select product_id, sold_at, sum(quantity)::int as quantity
            from sales
            where store_id = %s and sold_at >= %s and sold_at <= %s
            group by product_id, sold_at
            """,
            (store_id, today_ph() - timedelta(days=120), today_ph()),
        )
        sales_rows = cur.fetchall()

    fsn_bundle = _fsn_cached(store_id)
    fsn_by_id = (fsn_bundle.get("fsn") or {}).get("by_id") or {}

    by_product = defaultdict(list)
    for row in sales_rows:
        by_product[row["product_id"]].append(row)

    items = []
    for product in products:
        pid = str(product["id"])
        series = build_series(by_product.get(product["id"], []), days=120)
        forecast = forecast_product(series, horizon)
        predicted_total = sum(p["predicted"] for p in forecast)
        metrics = _restock_metrics(product, predicted_total, horizon, fsn_meta=fsn_by_id.get(pid))

        items.append({
            "product_id": pid,
            "name": product["name"],
            "category": product["category"],
            "stock": int(product["stock"]),
            **metrics,
        })

    rank = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    items.sort(
        key=lambda i: (
            rank[i["urgency"]],
            999.0 if i["days_until_stockout"] is None else i["days_until_stockout"],
        )
    )

    return {
        "horizon_days": horizon,
        "generated_at": datetime.utcnow().isoformat(timespec="seconds") + "Z",
        "items": items,
        "summary": {
            "total_capital": round(sum(i["capital_needed"] for i in items), 2),
            "critical_count": sum(1 for i in items if i["urgency"] == "critical"),
            "high_count": sum(1 for i in items if i["urgency"] == "high"),
            "products": len(items),
        },
    }


def _restock_cached(store_id: str, horizon: int = 7):
    key = (str(store_id), horizon, today_ph().isoformat())
    cached = _restock_cache.get(key)
    if cached and (time.time() - cached[0]) < RESTOCK_TTL:
        return cached[1]

    payload = _compute_restock(store_id, horizon)
    _restock_cache[key] = (time.time(), payload)
    return payload


def _compute_fsn_bundle(store_id: str) -> dict:
    """Compute FSN classification, 14-day store trend state, and recovery plan."""
    win = rolling_window_dates()
    today = win["today"]
    day30 = win["day30"]
    day28 = win["day28"]
    day14 = win["day14"]
    exp_sel = "expiration_date" if _has_expiration_column() else "null::date as expiration_date"

    with db_cursor() as cur:
        cur.execute(
            f"""
            select id, name, category, cost_price, sell_price, stock, lead_time_days, {exp_sel}
            from products
            where store_id = %s and is_active = true
            order by name
            """,
            (store_id,),
        )
        products = cur.fetchall()

        cur.execute(
            """
            select s.product_id,
                   coalesce(sum(s.quantity), 0)::int as units_30d,
                   coalesce(round(sum(s.quantity * s.unit_price), 2), 0) as revenue_30d,
                   coalesce(round(sum(s.quantity * (s.unit_price - p.cost_price)), 2), 0) as profit_30d,
                   coalesce(sum(case when s.sold_at >= %s then s.quantity else 0 end), 0)::int as recent_14d,
                   coalesce(sum(case when s.sold_at >= %s and s.sold_at < %s then s.quantity else 0 end), 0)::int as prior_14d
            from sales s
            join products p on p.id = s.product_id
            where s.store_id = %s and s.sold_at >= %s and s.sold_at <= %s
            group by s.product_id
            """,
            (day14, day28, day14, store_id, day30, today_ph()),
        )
        agg_rows = cur.fetchall()

        cur.execute(
            """
            select sold_at,
                   coalesce(sum(quantity), 0)::int as units,
                   coalesce(sum(quantity * unit_price), 0) as revenue
            from sales
            where store_id = %s and sold_at >= %s and sold_at <= %s
            group by sold_at
            order by sold_at
            """,
            (store_id, day14, today_ph()),
        )
        daily_rows = cur.fetchall()

    sales_30d = {}
    recent_14d = {}
    prior_14d = {}
    for r in agg_rows:
        pid = str(r["product_id"])
        sales_30d[pid] = {
            "units": int(r["units_30d"] or 0),
            "revenue": float(r["revenue_30d"] or 0),
            "profit": float(r["profit_30d"] or 0),
        }
        recent_14d[pid] = int(r["recent_14d"] or 0)
        prior_14d[pid] = int(r["prior_14d"] or 0)

    daily_map = {r["sold_at"]: r for r in daily_rows}
    daily_14d = []
    for i in range(13, -1, -1):
        d = today - timedelta(days=i)
        hit = daily_map.get(d)
        daily_14d.append({
            "date": d.isoformat(),
            "units": int(hit["units"]) if hit else 0,
            "revenue": float(hit["revenue"]) if hit else 0.0,
        })

    fsn = classify_catalog_fsn(products, sales_30d, recent_14d, prior_14d)
    trend_state = compute_store_trend_state(daily_14d)
    promo_rows = _fetch_store_promotions(store_id, include_recent=True)
    recovery = build_recovery_plan(fsn, store_trend=trend_state, active_promos=promo_rows)
    return {
        "products": products,
        "fsn": fsn,
        "trend_state": trend_state,
        "recovery": recovery,
    }


def _fsn_cached(store_id: str) -> dict:
    key = (str(store_id), "fsn", today_ph().isoformat())
    cached = _analytics_cache.get(key)
    if cached and (time.time() - cached[0]) < RESTOCK_TTL:
        return cached[1]
    payload = _compute_fsn_bundle(store_id)
    _analytics_cache[key] = (time.time(), payload)
    return payload


@app.get("/api/restock")
@require_auth
def restock():
    try:
        horizon = int(request.args.get("days", 7))
    except ValueError:
        horizon = 7
    horizon = 7 if horizon not in (7, 14, 30) else horizon
    return ok(_restock_cached(g.store_id, horizon))


@app.get("/api/reports")
@require_auth
@limiter.limit("30 per minute")
def reports():
    """Return store-scoped sales profit, inventory valuation, stock movement losses, and restock budget."""
    raw_start = (request.args.get("start") or "").strip()
    raw_end = (request.args.get("end") or "").strip()
    today = today_ph()

    if raw_start or raw_end:
        try:
            end_date = date.fromisoformat(raw_end) if raw_end else today
            start_date = date.fromisoformat(raw_start) if raw_start else (end_date - timedelta(days=30))
        except ValueError:
            return bad("Invalid date format. Use YYYY-MM-DD.")
        if start_date > end_date:
            return bad("Start date must be on or before end date.")
        if (end_date - start_date).days > 365:
            return bad("Date range cannot exceed 365 days.")
    else:
        try:
            days = max(0, min(int(request.args.get("days", 30)), 365))
        except ValueError:
            days = 30
        end_date = today
        start_date = rolling_window_dates(today, days)["start_date"]

    try:
        horizon = int(request.args.get("horizon", 7))
    except ValueError:
        horizon = 7
    horizon = 7 if horizon not in (7, 14, 30) else horizon

    has_exp = _has_expiration_column()
    exp_sel = "expiration_date" if has_exp else "null::date as expiration_date"
    has_logs = _has_inventory_logs_table()

    with db_cursor() as cur:
        cur.execute(
            """
            select s.sold_at as date,
                   sum(s.quantity)::int as units,
                   round(sum(s.quantity * s.unit_price), 2) as revenue,
                   round(sum(s.quantity * p.cost_price), 2) as cost,
                   round(sum(s.quantity * (s.unit_price - p.cost_price)), 2) as profit
            from sales s
            join products p on p.id = s.product_id
            where s.store_id = %s and s.sold_at >= %s and s.sold_at <= %s
            group by s.sold_at
            order by s.sold_at
            """,
            (g.store_id, start_date, end_date),
        )
        daily_rows = cur.fetchall()

        cur.execute(
            """
            select p.id as product_id, p.name, p.category, p.stock, p.is_active,
                   coalesce(sum(s.quantity), 0)::int as units,
                   coalesce(round(sum(s.quantity * s.unit_price), 2), 0) as revenue,
                   coalesce(round(sum(s.quantity * p.cost_price), 2), 0) as cost,
                   coalesce(round(sum(s.quantity * (s.unit_price - p.cost_price)), 2), 0) as profit
            from products p
            left join sales s
              on s.product_id = p.id
             and s.store_id = p.store_id
             and s.sold_at >= %s
             and s.sold_at <= %s
            where p.store_id = %s and p.is_active = true
            group by p.id, p.name, p.category, p.stock, p.is_active
            order by units desc, profit desc, revenue desc, p.name
            """,
            (start_date, end_date, g.store_id),
        )
        product_sales = cur.fetchall()

        cur.execute(
            f"""
            select id, name, category, cost_price, sell_price, stock, {exp_sel}, is_active
            from products
            where store_id = %s and is_active = true
            order by name
            """,
            (g.store_id,),
        )
        inv_products = cur.fetchall()

        log_rows = []
        if has_logs:
            cur.execute(
                """
                select l.id, l.product_id, l.product_name, l.action, l.qty_change,
                       l.stock_before, l.stock_after, l.reason, l.note, l.created_at,
                       coalesce(p.cost_price, 0) as unit_cost
                from inventory_logs l
                left join products p on p.id = l.product_id and p.store_id = l.store_id
                where l.store_id = %s
                  and (l.created_at at time zone 'Asia/Manila')::date >= %s
                  and (l.created_at at time zone 'Asia/Manila')::date <= %s
                order by l.created_at desc, l.id desc
                limit 300
                """,
                (g.store_id, start_date, end_date),
            )
            log_rows = cur.fetchall()

    # Zero-fill continuous dates for the Sales & Profit chart.
    daily_map = {r["date"]: r for r in daily_rows}
    daily_series = []
    span_days = (end_date - start_date).days
    for i in range(span_days + 1):
        d = start_date + timedelta(days=i)
        hit = daily_map.get(d)
        daily_series.append({
            "date": d.isoformat(),
            "units": int(hit["units"]) if hit else 0,
            "revenue": float(hit["revenue"]) if hit else 0.0,
            "cost": float(hit["cost"]) if hit else 0.0,
            "profit": float(hit["profit"]) if hit else 0.0,
        })

    fsn_bundle = _fsn_cached(g.store_id)
    fsn_by_id = (fsn_bundle.get("fsn") or {}).get("by_id") or {}

    for row in product_sales:
        rev = float(row["revenue"] or 0)
        prof = float(row["profit"] or 0)
        row["margin_pct"] = round((prof / rev) * 100, 1) if rev > 0 else 0.0
        meta = fsn_by_id.get(str(row["product_id"])) or {}
        row["fsn"] = meta.get("fsn", "non_moving")
        row["fsn_label"] = meta.get("fsn_label", "Non-Moving")
        row["sell_through_pct"] = meta.get("sell_through_pct", 0.0)
        row["days_on_hand"] = meta.get("days_on_hand")
        row["trend_pct"] = meta.get("trend_pct", 0.0)
        row["recent_14d_units"] = int(meta.get("recent_14d_units") or 0)
        row["prior_14d_units"] = int(meta.get("prior_14d_units") or 0)
        row["is_new_sales"] = bool(meta.get("is_new_sales"))
        row["is_declining"] = meta.get("is_declining", False)

    total_units = sum(int(r["units"] or 0) for r in product_sales)
    total_rev = round(sum(float(r["revenue"] or 0) for r in product_sales), 2)
    total_cost = round(sum(float(r["cost"] or 0) for r in product_sales), 2)
    total_profit = round(sum(float(r["profit"] or 0) for r in product_sales), 2)
    margin_pct = round((total_profit / total_rev) * 100, 1) if total_rev > 0 else 0.0
    products_sold_cnt = sum(1 for r in product_sales if int(r["units"] or 0) > 0)

    # Use unified 7d vs prior 7d store trend when viewing the default 30d window
    # so Reports top chart and bottom Recovery Plan stay 100% synchronized.
    is_default_30d = (not raw_start and not raw_end and days == 30)
    if is_default_30d:
        span_chg = fsn_bundle["trend_state"]["rev_change_pct"]
        span_status = fsn_bundle["trend_state"]["status"]
        span_recent_rev = float(fsn_bundle["trend_state"].get("recent_rev") or 0.0)
        span_prior_rev = float(fsn_bundle["trend_state"].get("prior_rev") or 0.0)
        trend_window = "7d"
    elif len(daily_series) >= 6:
        mid_pt = len(daily_series) // 2
        prior_rev_span = sum(d["revenue"] for d in daily_series[:mid_pt])
        recent_rev_span = sum(d["revenue"] for d in daily_series[mid_pt:])
        span_chg = round(((recent_rev_span - prior_rev_span) / prior_rev_span) * 100, 1) if prior_rev_span > 0 else (100.0 if recent_rev_span > 0 else 0.0)
        span_status = "declining" if span_chg <= -5.0 else ("growing" if span_chg >= 5.0 else "stable")
        span_recent_rev = round(float(recent_rev_span), 2)
        span_prior_rev = round(float(prior_rev_span), 2)
        trend_window = "half"
    else:
        span_chg = fsn_bundle["trend_state"]["rev_change_pct"]
        span_status = fsn_bundle["trend_state"]["status"]
        span_recent_rev = float(fsn_bundle["trend_state"].get("recent_rev") or 0.0)
        span_prior_rev = float(fsn_bundle["trend_state"].get("prior_rev") or 0.0)
        trend_window = "7d"

    # Inventory valuation and expiration summary (14-day PH window).
    cat_agg = defaultdict(lambda: {"cost_value": 0.0, "retail_value": 0.0, "units": 0, "products": 0})
    inv_items = []
    inv_cost_total = 0.0
    inv_retail_total = 0.0
    out_of_stock = 0
    low_stock = 0
    expired_count = 0
    almost_expired_count = 0

    for p in inv_products:
        stock = int(p["stock"] or 0)
        c_price = float(p["cost_price"] or 0)
        s_price = float(p["sell_price"] or 0)
        c_val = round(stock * c_price, 2)
        r_val = round(stock * s_price, 2)
        inv_cost_total += c_val
        inv_retail_total += r_val

        if stock == 0:
            out_of_stock += 1
        elif stock <= 5:
            low_stock += 1

        exp = p.get("expiration_date")
        if exp is not None and stock > 0:
            days_left = (exp - today).days
            if days_left <= 0:
                expired_count += 1
            elif days_left <= 14:
                almost_expired_count += 1

        cat = p["category"] or "General"
        cat_agg[cat]["cost_value"] += c_val
        cat_agg[cat]["retail_value"] += r_val
        cat_agg[cat]["units"] += stock
        cat_agg[cat]["products"] += 1

        inv_items.append({
            "id": str(p["id"]),
            "name": p["name"],
            "category": cat,
            "stock": stock,
            "cost_price": c_price,
            "sell_price": s_price,
            "cost_value": c_val,
            "retail_value": r_val,
            "potential_profit": round(r_val - c_val, 2),
            "expiration_date": exp if stock > 0 else None,
        })

    by_category = sorted(
        (
            {
                "category": k,
                "cost_value": round(v["cost_value"], 2),
                "retail_value": round(v["retail_value"], 2),
                "units": v["units"],
                "products": v["products"],
            }
            for k, v in cat_agg.items()
        ),
        key=lambda x: x["cost_value"],
        reverse=True,
    )

    # Stock movement & shrinkage loss aggregation.
    reason_agg = defaultdict(lambda: {"events": 0, "units": 0, "est_loss": 0.0})
    stock_in_events = 0
    stock_in_units = 0
    stock_out_events = 0
    stock_out_units = 0
    est_loss_total = 0.0

    for l in log_rows:
        act = l["action"]
        q = int(l["qty_change"] or 0)
        if act == "stock_in":
            stock_in_events += 1
            stock_in_units += max(0, q)
        elif act == "stock_out":
            removed = abs(q)
            loss = round(removed * float(l.get("unit_cost") or 0), 2)
            stock_out_events += 1
            stock_out_units += removed
            est_loss_total += loss
            rsn = l.get("reason") or "Other"
            reason_agg[rsn]["events"] += 1
            reason_agg[rsn]["units"] += removed
            reason_agg[rsn]["est_loss"] = round(reason_agg[rsn]["est_loss"] + loss, 2)
        l["est_value"] = round(abs(q) * float(l.get("unit_cost") or 0), 2) if act in ("stock_in", "stock_out") else 0.0

    by_reason = sorted(
        ({"reason": k, **v} for k, v in reason_agg.items()),
        key=lambda x: (x["est_loss"], x["units"]),
        reverse=True,
    )

    restock_payload = _restock_cached(g.store_id, horizon)

    return ok({
        "range": {"start": start_date.isoformat(), "end": end_date.isoformat()},
        "sales_profit": {
            "summary": {
                "total_units": total_units,
                "total_revenue": total_rev,
                "total_cost": total_cost,
                "total_profit": total_profit,
                "margin_pct": margin_pct,
                "products_sold": products_sold_cnt,
                "total_active_products": len(product_sales),
                "trend_status": span_status,
                "trend_change_pct": span_chg,
                "recent_rev": span_recent_rev,
                "prior_rev": span_prior_rev,
                "trend_window": trend_window,
            },
            "daily": daily_series,
            "by_product": product_sales,
        },
        "trend_state": fsn_bundle["trend_state"],
        "fsn": {
            "counts": fsn_bundle["fsn"]["counts"],
            "store_median_daily": fsn_bundle["fsn"]["store_median_daily"],
            "parameters": fsn_bundle["fsn"]["parameters"],
        },
        "recovery": fsn_bundle["recovery"],
        "inventory": {
            "summary": {
                "products": len(inv_items),
                "total_units": sum(i["stock"] for i in inv_items),
                "cost_value": round(inv_cost_total, 2),
                "retail_value": round(inv_retail_total, 2),
                "potential_profit": round(inv_retail_total - inv_cost_total, 2),
                "out_of_stock": out_of_stock,
                "low_stock": low_stock,
                "expired": expired_count,
                "almost_expired": almost_expired_count,
            },
            "by_category": by_category,
            "items": inv_items,
        },
        "movements": {
            "ready": has_logs,
            "summary": {
                "total_events": len(log_rows),
                "stock_in_events": stock_in_events,
                "stock_in_units": stock_in_units,
                "stock_out_events": stock_out_events,
                "stock_out_units": stock_out_units,
                "est_loss": round(est_loss_total, 2),
            },
            "by_reason": by_reason,
            "logs": log_rows,
        },
        "restock": restock_payload,
        "model": model_info(),
    })


@app.get("/api/forecast/overview")
@require_auth
def forecast_overview():
    """Return store-wide combined demand forecast, next-month/occasion product list, FSN breakdown, and recovery plan."""
    try:
        horizon = int(request.args.get("days", 30))
    except ValueError:
        horizon = 30
    horizon = 30 if horizon not in (7, 14, 30) else horizon

    raw_month = request.args.get("month")
    try:
        target_month = int(raw_month) if raw_month is not None and str(raw_month).strip() else None
    except ValueError:
        target_month = None
    if target_month is not None and not (1 <= target_month <= 12):
        target_month = None

    win = rolling_window_dates()
    today = win["today"]
    day30 = win["day30"]
    fsn_bundle = _fsn_cached(g.store_id)
    products = fsn_bundle["products"]
    fsn = fsn_bundle["fsn"]

    with db_cursor() as cur:
        cur.execute(
            """
            select s.sold_at,
                   coalesce(sum(s.quantity), 0)::int as units,
                   coalesce(round(sum(s.quantity * s.unit_price), 2), 0) as revenue
            from sales s
            where s.store_id = %s and s.sold_at >= %s and s.sold_at <= %s
            group by s.sold_at
            order by s.sold_at
            """,
            (g.store_id, today - timedelta(days=119), today),
        )
        store_rows = cur.fetchall()

        cur.execute(
            """
            select product_id, sold_at, sum(quantity)::int as quantity
            from sales
            where store_id = %s and sold_at >= %s and sold_at <= %s
            group by product_id, sold_at
            """,
            (g.store_id, today - timedelta(days=119), today),
        )
        prod_rows = cur.fetchall()

    # Store-wide combined history (last 30d) & summed product ML predictions
    daily_map = {r["sold_at"]: r for r in store_rows}
    history_30d = []
    for i in range(29, -1, -1):
        d = today - timedelta(days=i)
        hit = daily_map.get(d)
        history_30d.append({
            "date": d.isoformat(),
            "units": int(hit["units"]) if hit else 0,
            "revenue": float(hit["revenue"]) if hit else 0.0,
        })

    by_product = defaultdict(list)
    for row in prod_rows:
        by_product[row["product_id"]].append(row)

    agg_days = {}
    for p in products:
        sell_p = float(p.get("sell_price") or 0)
        series = build_series(by_product.get(p["id"], []), days=120)
        preds = forecast_product(series, horizon=horizon)
        for pt in preds:
            slot = agg_days.setdefault(pt["date"], {"date": pt["date"], "predicted_units": 0.0, "lower_units": 0.0, "upper_units": 0.0, "predicted_revenue": 0.0})
            slot["predicted_units"] += pt["predicted"]
            slot["lower_units"] += pt["lower"]
            slot["upper_units"] += pt["upper"]
            slot["predicted_revenue"] += pt["predicted"] * sell_p

    store_forecast = [
        {
            "date": v["date"],
            "predicted_units": max(0, int(round(v["predicted_units"]))),
            "lower_units": max(0, int(round(v["lower_units"]))),
            "upper_units": max(0, int(round(v["upper_units"]))),
            "predicted_revenue": round(v["predicted_revenue"], 2),
        }
        for v in sorted(agg_days.values(), key=lambda x: x["date"])
    ]

    seasonal = compute_seasonal_store_forecast(products, fsn, target_month=target_month)
    return ok({
        "horizon_days": horizon,
        "history": history_30d,
        "forecast": store_forecast,
        "trend_state": fsn_bundle["trend_state"],
        "seasonal": seasonal,
        "fsn": {
            "counts": fsn["counts"],
            "store_median_daily": fsn["store_median_daily"],
            "parameters": fsn["parameters"],
            "items": fsn["items"],
        },
        "recovery": fsn_bundle["recovery"],
        "model": model_info(),
    })


@app.get("/api/forecast/<product_id>")
@require_auth
def forecast(product_id):
    if not _UUID_RE.match(product_id):
        return bad("Product not found.", 404)

    try:
        horizon = int(request.args.get("days", 7))
    except ValueError:
        horizon = 7
    horizon = 7 if horizon not in (7, 14, 30) else horizon

    key = (str(g.store_id), product_id, horizon, today_ph().isoformat())
    cached = _forecast_cache.get(key)
    if cached and (time.time() - cached[0]) < RESTOCK_TTL:
        return ok(cached[1])

    with db_cursor() as cur:
        cur.execute(
            "select id, name, category, stock, sell_price, cost_price, lead_time_days "
            "from products where id = %s and store_id = %s and is_active = true",
            (product_id, g.store_id),
        )
        product = cur.fetchone()
    if not product:
        return bad("Product not found.", 404)

    series = _product_series(g.store_id, product_id, days=120)
    predictions = forecast_product(series, horizon)
    total_predicted = sum(p["predicted"] for p in predictions)

    history = [
        {"date": ts.strftime("%Y-%m-%d"), "quantity": int(round(float(v)))}
        for ts, v in series.tail(30).items()
    ]

    fsn_meta = (_fsn_cached(g.store_id).get("fsn") or {}).get("by_id", {}).get(str(product_id)) or {}
    product_out = dict(product)
    product_out.update({
        "fsn": fsn_meta.get("fsn", "non_moving"),
        "fsn_label": fsn_meta.get("fsn_label", "Non-Moving"),
        "sell_through_pct": fsn_meta.get("sell_through_pct", 0.0),
        "days_on_hand": fsn_meta.get("days_on_hand"),
        "trend_pct": fsn_meta.get("trend_pct", 0.0),
        "recent_14d_units": int(fsn_meta.get("recent_14d_units") or 0),
        "prior_14d_units": int(fsn_meta.get("prior_14d_units") or 0),
        "is_new_sales": bool(fsn_meta.get("is_new_sales")),
        "is_declining": bool(fsn_meta.get("is_declining")),
        "restock_action": fsn_meta.get("restock_action", "restock"),
    })
    restock_meta = _restock_metrics(product, total_predicted, horizon, fsn_meta=fsn_meta)
    payload = {
        "product": product_out,
        "horizon_days": horizon,
        "history": history,
        "forecast": predictions,
        "total_predicted": int(round(restock_meta["predicted_demand"])),
        "restock": restock_meta,
        "fsn": fsn_meta,
        "model": model_info(),
    }
    _forecast_cache[key] = (time.time(), payload)
    return ok(payload)


# Store summary snapshot shared by the dashboard and non-generative ML assistant.
def _store_snapshot(store_id: str) -> dict:
    """Fetch today/week sales, top sellers, low stock, and recent alerts."""
    win = rolling_window_dates()
    today = win["today"]
    week_start = win["week_start"]
    month_start = win["day30"]

    with db_cursor() as cur:
        cur.execute(
            """
            select coalesce(sum(quantity * unit_price), 0) as revenue,
                   coalesce(sum(quantity), 0)          as units,
                   count(*)                            as transactions
            from sales
            where store_id = %s and sold_at = %s
            """,
            (store_id, today),
        )
        today_stats = cur.fetchone()

        cur.execute(
            """
            select coalesce(sum(quantity * unit_price), 0) as revenue,
                   coalesce(sum(quantity), 0)          as units
            from sales
            where store_id = %s and sold_at >= %s and sold_at <= %s
            """,
            (store_id, week_start, today_ph()),
        )
        week_stats = cur.fetchone()

        cur.execute(
            """
            select p.id, p.name, sum(s.quantity)::int as units,
                   sum(s.quantity * s.unit_price)     as revenue
            from sales s
            join products p on p.id = s.product_id
            where s.store_id = %s and s.sold_at >= %s and s.sold_at <= %s and p.is_active = true
            group by p.id, p.name
            order by units desc
            limit 5
            """,
            (store_id, month_start, today_ph()),
        )
        top_products = cur.fetchall()

        cur.execute(
            """
            select id, name, stock
            from products
            where store_id = %s and is_active = true and stock <= 5
            order by stock asc
            limit 10
            """,
            (store_id,),
        )
        low_stock = cur.fetchall()

        cur.execute(
            """
            select a.id, a.product_id, a.alert_date, a.severity, a.message,
                   a.is_verified, p.name as product_name
            from alerts a
            left join products p on p.id = a.product_id
            where a.store_id = %s and (a.product_id is null or p.is_active = true)
            order by a.is_verified asc, a.alert_date desc, a.id desc
            limit 5
            """,
            (store_id,),
        )
        recent_alerts = cur.fetchall()

        cur.execute(
            """
            select count(*) as n
            from alerts a
            left join products p on p.id = a.product_id
            where a.store_id = %s and a.is_verified = false
              and (a.product_id is null or p.is_active = true)
            """,
            (store_id,),
        )
        unverified_alerts = cur.fetchone()["n"]

        cur.execute(
            "select language from stores where id = %s",
            (store_id,),
        )
        lang_row = cur.fetchone()
        store_language = (lang_row["language"] if lang_row and lang_row.get("language") else "en")

    return {
        "today": today_stats,
        "week": week_stats,
        "top_products": top_products,
        "low_stock": low_stock,
        "recent_alerts": recent_alerts,
        "unverified_alerts": unverified_alerts,
        "language": store_language,
    }


@app.get("/api/dashboard")
@require_auth
def dashboard():
    today = today_ph()
    snap = _store_snapshot(g.store_id)

    with db_cursor() as cur:
        cur.execute(
            """
            select sold_at,
                   sum(quantity)::int                as units,
                   sum(quantity * unit_price)        as revenue
            from sales
            where store_id = %s and sold_at >= %s and sold_at <= %s
            group by sold_at
            order by sold_at
            """,
            (g.store_id, today - timedelta(days=13), today),
        )
        trend_rows = cur.fetchall()

    trend_map = {r["sold_at"]: r for r in trend_rows}
    trend = []
    for i in range(13, -1, -1):
        day = today - timedelta(days=i)
        row = trend_map.get(day)
        trend.append({
            "date": day.isoformat(),
            "units": int(row["units"]) if row else 0,
            "revenue": float(row["revenue"]) if row else 0.0,
        })

    restock_payload = _restock_cached(g.store_id, 7)
    fsn_bundle = _fsn_cached(g.store_id)
    seasonal_next = compute_seasonal_store_forecast(fsn_bundle["products"], fsn_bundle["fsn"])

    return ok({
        "today": snap["today"],
        "week": snap["week"],
        "trend": trend,
        "trend_state": fsn_bundle["trend_state"],
        "top_products": snap["top_products"],
        "low_stock": snap["low_stock"],
        "recent_alerts": snap["recent_alerts"],
        "unverified_alerts": snap["unverified_alerts"],
        "restock": restock_payload["summary"],
        "fsn_summary": fsn_bundle["fsn"]["counts"],
        "recovery": fsn_bundle["recovery"],
        "next_occasion": {
            "occasion": seasonal_next["occasion"],
            "summary": seasonal_next["summary"],
            "top_products": seasonal_next["products"][:5],
        },
        "model": model_info(),
    })


# Anomaly alert scanning, listing, and verification endpoints.
def _unverified_alert_count(store_id: str) -> int:
    with db_cursor() as cur:
        cur.execute(
            """
            select count(*) as n
            from alerts a
            left join products p on p.id = a.product_id
            where a.store_id = %s and a.is_verified = false
              and (a.product_id is null or p.is_active = true)
            """,
            (store_id,),
        )
        return int(cur.fetchone()["n"])


def _upsert_anomalies(store_id: str, findings: list) -> int:
    """Insert or update one anomaly per product and date, returning new inserts."""
    if not findings:
        return 0
    inserted = 0
    with db_cursor(commit=True) as cur:
        for anomaly in findings:
            cur.execute(
                """
                select id, is_verified, severity, message
                from alerts
                where store_id = %s and product_id = %s and alert_date = %s
                order by id desc
                limit 1
                """,
                (store_id, anomaly["product_id"], anomaly["date"]),
            )
            existing = cur.fetchone()
            if existing:
                if existing["message"] != anomaly["message"] or existing["severity"] != anomaly["severity"]:
                    cur.execute(
                        "update alerts set severity = %s, message = %s, is_verified = false where id = %s",
                        (anomaly["severity"], anomaly["message"], existing["id"]),
                    )
                continue

            cur.execute(
                """
                insert into alerts
                    (store_id, product_id, alert_date, severity, message)
                values (%s,%s,%s,%s,%s)
                on conflict (product_id, alert_date, message) do nothing
                returning id
                """,
                (store_id, anomaly["product_id"], anomaly["date"],
                 anomaly["severity"], anomaly["message"]),
            )
            if cur.fetchone():
                inserted += 1
    return inserted


def _scan_product_anomalies(store_id: str, product_id: str, lookback: int = 30) -> int:
    """Run IsolationForest on one product's 120-day series and store new alerts."""
    series = _product_series(store_id, product_id, days=120)
    findings = [
        {"product_id": str(product_id), **anomaly}
        for anomaly in detect_anomalies(series, lookback=lookback)
    ]
    return _upsert_anomalies(store_id, findings)


@app.get("/api/alerts/count")
@require_auth
def alerts_count():
    return ok({"unverified_count": _unverified_alert_count(g.store_id)})


@app.get("/api/alerts")
@require_auth
def alerts():
    """Recompute anomalies across active products in one batched query, grouping store-closed 0-sale days."""
    win = rolling_window_dates()
    today = win["today"]
    day30 = win["day30"]

    with db_cursor() as cur:
        cur.execute(
            """
            select id, name
            from products
            where store_id = %s and is_active = true
            order by name
            limit 50
            """,
            (g.store_id,),
        )
        products = cur.fetchall()

        cur.execute(
            """
            select product_id, sold_at, sum(quantity)::int as quantity
            from sales
            where store_id = %s and sold_at >= %s and sold_at <= %s
            group by product_id, sold_at
            order by sold_at
            """,
            (g.store_id, today - timedelta(days=120), today),
        )
        sales_rows = cur.fetchall()

    # Identify consecutive days in the last 30 days where the whole store had 0 sales
    # (so store closures show as one calm reminder card instead of dozens of product drop alerts).
    store_day_units: dict[date, int] = defaultdict(int)
    by_product = defaultdict(list)
    for row in sales_rows:
        by_product[row["product_id"]].append(row)
        store_day_units[row["sold_at"]] += int(row["quantity"] or 0)

    has_any_sales_in_window = any(
        store_day_units.get(day30 + timedelta(days=i), 0) > 0
        for i in range(30)
    )
    closed_dates: set[date] = set()
    closed_periods: list[dict] = []
    if has_any_sales_in_window:
        run_start: date | None = None
        run_end: date | None = None
        for i in range(30):
            d = day30 + timedelta(days=i)
            if store_day_units.get(d, 0) == 0:
                if run_start is None:
                    run_start = d
                run_end = d
            else:
                if run_start is not None:
                    span_len = (run_end - run_start).days + 1
                    closed_periods.append({
                        "start_date": run_start.isoformat(),
                        "end_date": run_end.isoformat(),
                        "days": span_len,
                        "message": (
                            f"No sales recorded from {run_start.isoformat()} to {run_end.isoformat()} ({span_len} days) — was the store closed?"
                            if span_len > 1
                            else f"No sales recorded on {run_start.isoformat()} — was the store closed?"
                        ),
                    })
                    for j in range(span_len):
                        closed_dates.add(run_start + timedelta(days=j))
                    run_start = None
                    run_end = None
        if run_start is not None:
            span_len = (run_end - run_start).days + 1
            closed_periods.append({
                "start_date": run_start.isoformat(),
                "end_date": run_end.isoformat(),
                "days": span_len,
                "message": (
                    f"No sales recorded from {run_start.isoformat()} to {run_end.isoformat()} ({span_len} days) — was the store closed?"
                    if span_len > 1
                    else f"No sales recorded on {run_start.isoformat()} — was the store closed?"
                ),
            })
            for j in range(span_len):
                closed_dates.add(run_start + timedelta(days=j))

    closed_date_strs = {d.isoformat() for d in closed_dates}
    closed_periods.reverse()

    if closed_dates:
        with db_cursor(commit=True) as cur:
            cur.execute(
                """
                delete from alerts
                where store_id = %s
                  and is_verified = false
                  and alert_date = any(%s::date[])
                  and (message like 'Unusual drop: 0 sold%%' or message like '0 sold%%')
                """,
                (g.store_id, list(closed_dates)),
            )

    found = []
    for product in products:
        rows = by_product.get(product["id"])
        if not rows:
            continue
        series = build_series(rows, days=120)
        for anomaly in detect_anomalies(series, lookback=30):
            if anomaly["date"] in closed_date_strs and anomaly.get("direction") == "drop" and int(anomaly.get("quantity", 0)) == 0:
                continue
            found.append({
                "product_id": str(product["id"]),
                "product_name": product["name"],
                **anomaly,
            })

    found.sort(key=lambda a: (a["severity"] != "high", a["date"]), reverse=False)

    # Purge stale unverified alerts from the last 30 days (e.g. pre-filter 2-sold noise
    # or closed-day 0-sold rows) before upserting freshly validated anomalies.
    valid_keys = {(f["product_id"], str(f["date"]), f["message"]) for f in found}
    with db_cursor(commit=True) as cur:
        cur.execute(
            """
            select id, product_id, alert_date, message
            from alerts
            where store_id = %s and is_verified = false and alert_date >= %s
            """,
            (g.store_id, day30),
        )
        stale_ids = [
            r["id"] for r in cur.fetchall()
            if (str(r["product_id"]), r["alert_date"].isoformat(), r["message"]) not in valid_keys
        ]
        if stale_ids:
            cur.execute("delete from alerts where store_id = %s and id = any(%s::bigint[])", (g.store_id, stale_ids))

    _upsert_anomalies(g.store_id, found)

    with db_cursor() as cur:
        cur.execute(
            """
            select a.id, a.product_id, a.alert_date, a.severity, a.message,
                   a.is_verified, a.created_at,
                   p.name as product_name
            from alerts a
            left join products p on p.id = a.product_id
            where a.store_id = %s and (a.product_id is null or p.is_active = true)
            order by a.is_verified asc, a.alert_date desc, a.id desc
            limit 100
            """,
            (g.store_id,),
        )
        stored = cur.fetchall()

    unverified_count = _unverified_alert_count(g.store_id)
    return ok({
        "detected": found,
        "alerts": stored,
        "closed_periods": closed_periods,
        "unverified_count": unverified_count,
        "model": model_info(),
    })


@app.post("/api/alerts/verify-all")
@require_auth
def verify_all_alerts():
    """Mark all unverified alerts for the current store as reviewed."""
    with db_cursor(commit=True) as cur:
        cur.execute(
            "update alerts set is_verified = true where store_id = %s and is_verified = false",
            (g.store_id,),
        )
        updated = cur.rowcount
    return ok({"verified_all": True, "updated": int(updated or 0), "unverified_count": 0})


@app.post("/api/alerts/<int:alert_id>/verify")
@require_auth
def verify_alert(alert_id: int):
    with db_cursor(commit=True) as cur:
        cur.execute(
            "update alerts set is_verified = true "
            "where id = %s and store_id = %s returning id",
            (alert_id, g.store_id),
        )
        if not cur.fetchone():
            return bad("Alert not found.", 404)
    return ok({"verified": True, "unverified_count": _unverified_alert_count(g.store_id)})


# Non-Generative ML assistant and chat history endpoints.
def _assistant_extra_metrics(store_id: str) -> dict:
    """Fetch store-scoped inventory valuation, 14-day expiration, 30d profit, and movement losses."""
    win = rolling_window_dates()
    today = win["today"]
    month_start = win["day30"]
    exp_sel = "expiration_date" if _has_expiration_column() else "null::date as expiration_date"
    has_logs = _has_inventory_logs_table()

    with db_cursor() as cur:
        cur.execute(
            f"""
            select name, category, cost_price, sell_price, stock, lead_time_days,
                   {exp_sel}, is_active
            from products
            where store_id = %s
            order by is_active desc, name
            """,
            (store_id,),
        )
        all_products = cur.fetchall()

        cur.execute(
            """
            select
                coalesce(sum(case when s.sold_at = %s then s.quantity * (s.unit_price - p.cost_price) else 0 end), 0) as today_profit,
                coalesce(sum(s.quantity * s.unit_price), 0) as month_revenue,
                coalesce(sum(s.quantity * p.cost_price), 0) as month_cost,
                coalesce(sum(s.quantity * (s.unit_price - p.cost_price)), 0) as month_profit,
                coalesce(sum(s.quantity), 0)::int as month_units
            from sales s
            join products p on p.id = s.product_id
            where s.store_id = %s and s.sold_at >= %s and s.sold_at <= %s
            """,
            (today, store_id, month_start, today),
        )
        profit_row = cur.fetchone() or {}

        mov_agg = []
        recent_logs = []
        price_edits = []
        if has_logs:
            cur.execute(
                """
                select l.action, l.reason, count(*)::int as events,
                       coalesce(sum(abs(l.qty_change)), 0)::int as units,
                       coalesce(sum(abs(l.qty_change) * coalesce(p.cost_price, 0)), 0) as est_value
                from inventory_logs l
                left join products p on p.id = l.product_id and p.store_id = l.store_id
                where l.store_id = %s and l.created_at >= now() - interval '30 days'
                group by l.action, l.reason
                order by est_value desc, units desc
                """,
                (store_id,),
            )
            mov_agg = cur.fetchall()

            cur.execute(
                """
                select l.product_name, l.action, l.qty_change, l.reason, l.note,
                       (l.created_at at time zone 'Asia/Manila')::date as log_date
                from inventory_logs l
                where l.store_id = %s
                order by l.created_at desc, l.id desc
                limit 10
                """,
                (store_id,),
            )
            recent_logs = cur.fetchall()

            cur.execute(
                """
                select l.product_name, l.note,
                       (l.created_at at time zone 'Asia/Manila')::date as log_date
                from inventory_logs l
                where l.store_id = %s
                  and l.action = 'edit'
                  and l.note ilike '%%Sell PHP%%'
                  and l.created_at >= now() - interval '30 days'
                order by l.created_at desc, l.id desc
                limit 10
                """,
                (store_id,),
            )
            price_edits = cur.fetchall()

    active_prods = [p for p in all_products if p["is_active"]]
    inactive_names = [p["name"] for p in all_products if not p["is_active"]]
    inactive_count = len(inactive_names)
    expired = []
    almost_expired = []
    out_of_stock = []
    low_stock = []
    category_stats: dict[str, dict] = {}
    cost_value = 0.0
    retail_value = 0.0
    total_units = 0

    for p in active_prods:
        stock = int(p["stock"] or 0)
        c_price = float(p["cost_price"] or 0)
        s_price = float(p["sell_price"] or 0)
        cat_name = p.get("category") or "General"
        cs = category_stats.setdefault(cat_name, {
            "count": 0, "units": 0, "cost_value": 0.0, "retail_value": 0.0, "items": []
        })
        cs["count"] += 1
        cs["units"] += stock
        cs["cost_value"] += stock * c_price
        cs["retail_value"] += stock * s_price
        cs["items"].append(p["name"])
        total_units += stock
        cost_value += stock * c_price
        retail_value += stock * s_price
        if stock == 0:
            out_of_stock.append(p["name"])
        elif stock <= 5:
            low_stock.append({"name": p["name"], "stock": stock})

        exp = p.get("expiration_date")
        if exp is not None and stock > 0:
            days_left = (exp - today).days
            entry = {
                "name": p["name"],
                "category": p.get("category") or "General",
                "stock": stock,
                "sell_price": s_price,
                "expiration_date": exp.isoformat(),
                "days_left": days_left,
            }
            if days_left <= 0:
                expired.append(entry)
            elif days_left <= 14:
                almost_expired.append(entry)

    expired.sort(key=lambda x: (x["days_left"], x["name"]))
    almost_expired.sort(key=lambda x: (x["days_left"], x["name"]))

    m_rev = float(profit_row.get("month_revenue") or 0)
    m_cost = float(profit_row.get("month_cost") or 0)
    m_profit = float(profit_row.get("month_profit") or 0)
    m_margin = round((m_profit / m_rev) * 100, 1) if m_rev > 0 else 0.0

    stock_in_units = 0
    stock_in_events = 0
    stock_out_units = 0
    stock_out_events = 0
    est_loss = 0.0
    loss_by_reason = []
    for r in mov_agg:
        act = r["action"]
        u = int(r["units"] or 0)
        ev = int(r["events"] or 0)
        val = float(r["est_value"] or 0)
        if act == "stock_in":
            stock_in_units += u
            stock_in_events += ev
        elif act == "stock_out":
            stock_out_units += u
            stock_out_events += ev
            est_loss += val
            loss_by_reason.append({
                "reason": r.get("reason") or "Other",
                "units": u,
                "events": ev,
                "est_loss": round(val, 2),
            })

    return {
        "today_ph": today.isoformat(),
        "profit": {
            "today_profit": round(float(profit_row.get("today_profit") or 0), 2),
            "month_units": int(profit_row.get("month_units") or 0),
            "month_revenue": round(m_rev, 2),
            "month_cost": round(m_cost, 2),
            "month_profit": round(m_profit, 2),
            "margin_pct": m_margin,
        },
        "inventory": {
            "total_products": len(all_products),
            "active_count": len(active_prods),
            "inactive_count": inactive_count,
            "inactive_names": inactive_names[:20],
            "total_units": total_units,
            "cost_value": round(cost_value, 2),
            "retail_value": round(retail_value, 2),
            "potential_profit": round(retail_value - cost_value, 2),
            "categories": [
                {
                    "name": k,
                    "count": v["count"],
                    "units": v["units"],
                    "cost_value": round(v["cost_value"], 2),
                    "retail_value": round(v["retail_value"], 2),
                    "items": v["items"][:8],
                }
                for k, v in sorted(category_stats.items(), key=lambda x: (-x[1]["count"], -x[1]["retail_value"], x[0]))
            ],
            "out_of_stock": out_of_stock,
            "low_stock": low_stock,
            "expired": expired,
            "almost_expired": almost_expired,
            "catalog": active_prods[:60],
        },
        "movements": {
            "ready": has_logs,
            "stock_in_units": stock_in_units,
            "stock_in_events": stock_in_events,
            "stock_out_units": stock_out_units,
            "stock_out_events": stock_out_events,
            "est_loss": round(est_loss, 2),
            "loss_by_reason": loss_by_reason,
            "recent_logs": recent_logs,
            "price_edits": price_edits,
        },
    }


def _query_sales_period_summary(store_id: str, period) -> dict:
    """Query live store-scoped sales, cost, profit, and top items for a requested period."""
    today = today_ph()
    is_all = period == "all"
    if is_all:
        where_sql = "s.store_id = %s"
        params = (store_id,)
        start_date = None
        days = None
    else:
        days = max(1, min(int(period), 365))
        start_date = rolling_window_dates(today, days)["start_date"]
        where_sql = "s.store_id = %s and s.sold_at >= %s and s.sold_at <= %s"
        params = (store_id, start_date, today)

    with db_cursor() as cur:
        cur.execute(
            f"""
            select count(*)::int as transactions,
                   coalesce(sum(s.quantity), 0)::int as units,
                   coalesce(sum(s.quantity * s.unit_price), 0) as revenue,
                   coalesce(sum(s.quantity * p.cost_price), 0) as cost
            from sales s
            join products p on p.id = s.product_id
            where {where_sql}
            """,
            params,
        )
        row = cur.fetchone() or {}
        cur.execute(
            f"""
            select p.name,
                   coalesce(sum(s.quantity), 0)::int as units,
                   coalesce(sum(s.quantity * s.unit_price), 0) as revenue
            from sales s
            join products p on p.id = s.product_id
            where {where_sql}
            group by p.id, p.name
            order by units desc, revenue desc
            limit 3
            """,
            params,
        )
        top_products = [
            {
                "name": r["name"],
                "units": int(r["units"] or 0),
                "revenue": round(float(r["revenue"] or 0), 2),
            }
            for r in cur.fetchall()
        ]

    rev = round(float(row.get("revenue") or 0), 2)
    cost = round(float(row.get("cost") or 0), 2)
    profit = round(rev - cost, 2)
    margin = round((profit / rev) * 100.0, 1) if rev > 0 else 0.0
    return {
        "is_all_time": is_all,
        "days": days,
        "start_date": start_date.isoformat() if start_date else None,
        "end_date": today.isoformat(),
        "transactions": int(row.get("transactions") or 0),
        "units": int(row.get("units") or 0),
        "revenue": rev,
        "cost": cost,
        "profit": profit,
        "margin_pct": margin,
        "top_products": top_products,
    }


def _assistant_data(store_id: str) -> dict:
    """Fetch store snapshot, 7/30-day restock data, FSN, recovery, promos, seasonal, and movement metrics."""
    fsn_bundle = _fsn_cached(store_id)
    seasonal_next = compute_seasonal_store_forecast(fsn_bundle["products"], fsn_bundle["fsn"])
    try:
        active_promos = _fetch_store_promotions(store_id, include_recent=False)
    except Exception:                        # noqa: BLE001
        active_promos = []
    return {
        "restock_7": _restock_cached(store_id, 7),
        "restock_30": _restock_cached(store_id, 30),
        "snap": _store_snapshot(store_id),
        "extra": _assistant_extra_metrics(store_id),
        "active_products": fsn_bundle["products"],
        "fsn": fsn_bundle["fsn"],
        "recovery": fsn_bundle["recovery"],
        "promotions": active_promos,
        "seasonal": seasonal_next,
    }


def _session_title(question: str) -> str:
    clean_q = " ".join((question or "").split())
    if not clean_q:
        return "New chat"
    return clean_q if len(clean_q) <= 56 else clean_q[:55].rstrip() + "…"


@app.get("/api/assistant/sessions")
@require_auth
def list_chat_sessions():
    with db_cursor() as cur:
        cur.execute(
            """
            select id, title, created_at, updated_at
            from chat_sessions
            where store_id = %s
            order by updated_at desc, created_at desc
            limit 50
            """,
            (g.store_id,),
        )
        sessions = cur.fetchall()
    return ok({"sessions": sessions})


@app.post("/api/assistant/sessions")
@require_auth
@limiter.limit("15 per minute")
def create_chat_session():
    data = request.get_json(silent=True) or {}
    title = _session_title(data.get("title") or "New chat")
    with db_cursor(commit=True) as cur:
        cur.execute(
            """
            insert into chat_sessions (store_id, title)
            values (%s, %s)
            returning id, title, created_at, updated_at
            """,
            (g.store_id, title),
        )
        session = cur.fetchone()
    return ok({"session": session}), 201


@app.get("/api/assistant/sessions/<session_id>")
@require_auth
def get_chat_session(session_id):
    if not _UUID_RE.match(session_id):
        return bad("Chat session not found.", 404)
    with db_cursor() as cur:
        cur.execute(
            "select id, title, created_at, updated_at "
            "from chat_sessions where id = %s and store_id = %s",
            (session_id, g.store_id),
        )
        session = cur.fetchone()
        if not session:
            return bad("Chat session not found.", 404)
        cur.execute(
            """
            select id, role, content, source, created_at
            from chat_messages
            where session_id = %s and store_id = %s
            order by id asc
            limit 200
            """,
            (session_id, g.store_id),
        )
        messages = cur.fetchall()
    return ok({"session": session, "messages": messages})


@app.patch("/api/assistant/sessions/<session_id>")
@require_auth
def rename_chat_session(session_id):
    if not _UUID_RE.match(session_id):
        return bad("Chat session not found.", 404)
    data = request.get_json(silent=True) or {}
    title = _session_title(data.get("title") or "")
    if not (data.get("title") or "").strip():
        return bad("Title is required.")
    with db_cursor(commit=True) as cur:
        cur.execute(
            """
            update chat_sessions
            set title = %s, updated_at = now()
            where id = %s and store_id = %s
            returning id, title, created_at, updated_at
            """,
            (title, session_id, g.store_id),
        )
        session = cur.fetchone()
        if not session:
            return bad("Chat session not found.", 404)
    return ok({"session": session})


@app.delete("/api/assistant/sessions/<session_id>")
@require_auth
def delete_chat_session(session_id):
    if not _UUID_RE.match(session_id):
        return bad("Chat session not found.", 404)
    with db_cursor(commit=True) as cur:
        cur.execute(
            "delete from chat_sessions where id = %s and store_id = %s returning id",
            (session_id, g.store_id),
        )
        if not cur.fetchone():
            return bad("Chat session not found.", 404)
    return ok({"deleted": True})


@app.post("/api/assistant")
@require_auth
@limiter.limit("10 per minute")
@limiter.limit("15 per minute", key_func=lambda: f"store:{g.store_id}")
def assistant():
    data = request.get_json(silent=True) or {}
    question = (data.get("question") or "").strip()
    if not question:
        return bad("Please type a question.")
    if len(question) > 500:
        return bad("Question is too long (max 500 characters).")

    session_id = data.get("session_id")
    should_save = bool(session_id or data.get("save"))
    history = []
    session_title = None

    if session_id:
        if not _UUID_RE.match(str(session_id)):
            return bad("Chat session not found.", 404)
        with db_cursor() as cur:
            cur.execute(
                "select id, title from chat_sessions where id = %s and store_id = %s",
                (session_id, g.store_id),
            )
            sess = cur.fetchone()
            if not sess:
                return bad("Chat session not found.", 404)
            session_title = sess["title"]
            cur.execute(
                """
                select role, content
                from chat_messages
                where session_id = %s and store_id = %s
                order by id desc
                limit 8
                """,
                (session_id, g.store_id),
            )
            history = list(reversed(cur.fetchall()))

    bundle = _assistant_data(g.store_id)
    req_period = extract_sales_period(question)
    if req_period is not None:
        bundle["custom_sales_period"] = _query_sales_period_summary(g.store_id, req_period)
    req_lang = (data.get("language") or "").strip().lower()
    preferred_lang = req_lang if req_lang in ("en", "tl", "ceb") else bundle["snap"].get("language", "en")
    nlp_res = answer_question(bundle, question=question, preferred_lang=preferred_lang)
    answer = nlp_res["answer"]
    source = "rules"
    intent = nlp_res.get("intent")
    confidence = nlp_res.get("confidence")
    suggestions = nlp_res.get("suggestions") or []

    if should_save:
        try:
            auto_title = _session_title(question)
            with db_cursor(commit=True) as cur:
                if not session_id:
                    cur.execute(
                        """
                        insert into chat_sessions (store_id, title)
                        values (%s, %s)
                        returning id, title
                        """,
                        (g.store_id, auto_title),
                    )
                    created = cur.fetchone()
                    session_id = str(created["id"])
                    session_title = created["title"]
                else:
                    new_title = auto_title if session_title == "New chat" else session_title
                    cur.execute(
                        """
                        update chat_sessions
                        set title = %s, updated_at = now()
                        where id = %s and store_id = %s
                        returning title
                        """,
                        (new_title, session_id, g.store_id),
                    )
                    session_title = cur.fetchone()["title"]

                cur.execute(
                    """
                    insert into chat_messages (session_id, store_id, role, content, source)
                    values (%s, %s, 'user', %s, %s),
                           (%s, %s, 'assistant', %s, %s)
                    """,
                    (session_id, g.store_id, question, source,
                     session_id, g.store_id, answer, source),
                )
        except Exception as exc:                   # noqa: BLE001
            # Do not break Quick Chat if chat tables have not been migrated yet.
            app.logger.warning("Skipping chat persistence: %s", exc)
            session_id = None
            session_title = None

    payload = {
        "answer": answer,
        "source": source,
        "intent": intent,
        "confidence": confidence,
        "suggestions": suggestions,
    }
    if should_save:
        payload["saved"] = bool(session_id)
    if session_id:
        payload["session_id"] = str(session_id)
        payload["title"] = session_title
    return ok(payload)


# Global JSON error handlers.
@app.errorhandler(404)
def not_found(_):
    return jsonify({"error": "Endpoint not found."}), 404


@app.errorhandler(429)
def rate_limited(_):
    return jsonify({"error": "Too many requests. Please slow down."}), 429


@app.errorhandler(Exception)
def unhandled(exc):                              # noqa: BLE001
    # Let Flask handle normal HTTP errors (400, 405, ...) as themselves.
    if isinstance(exc, HTTPException):
        return jsonify({"error": exc.description}), exc.code
    app.logger.exception("Unhandled error")
    return jsonify({"error": "Something went wrong on the server."}), 500


# Local development server entry point (production uses Waitress).
if __name__ == "__main__":
    try:
        init_pool()
        print("Database pool ready.")
    except Exception as exc:                      # noqa: BLE001
        print(f"[warn] Database not ready: {exc}")

    info = model_info()
    print(f"ML engine ready: {info.get('model')} (loaded={info.get('loaded')}) + TF-IDF Assistant")
    app.run(host="127.0.0.1", port=5000, debug=os.environ.get("FLASK_DEBUG") == "1")
