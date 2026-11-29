"""
Authentication helpers.

Passwords use werkzeug pbkdf2 hashing and are never stored in plain text.
Sessions use signed, time-limited tokens sent via the Authorization header.
"""
import hashlib
import hmac
import os
import threading
import time
from functools import wraps

from flask import g, jsonify, request
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from werkzeug.security import check_password_hash, generate_password_hash

from db import db_cursor

_INSECURE_SECRETS = {
    "",
    "dev-only-secret-change-me",
    "replace-this-with-a-long-random-string",
}
_IS_PRODUCTION = bool(os.environ.get("RENDER")) or os.environ.get("SARISENSE_ENV") == "production"
SECRET_KEY = (os.environ.get("SECRET_KEY") or "").strip()

if _IS_PRODUCTION and (SECRET_KEY in _INSECURE_SECRETS or len(SECRET_KEY) < 32):
    raise RuntimeError(
        "A strong SECRET_KEY (at least 32 characters) must be configured in production."
    )
if not SECRET_KEY:
    SECRET_KEY = "dev-only-secret-change-me"

TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7

_serializer = URLSafeTimedSerializer(SECRET_KEY, salt="sarisen-auth-v1")
_pwv_cache: dict = {}
_pwv_lock = threading.Lock()
_PWV_CACHE_TTL = 60


# Password hashing helpers.
def hash_password(raw: str) -> str:
    return generate_password_hash(raw, method="pbkdf2:sha256:260000")


def verify_password(raw: str, hashed: str) -> bool:
    try:
        return check_password_hash(hashed, raw)
    except Exception:
        return False


def password_fingerprint(password_hash: str) -> str:
    """Return a short HMAC fingerprint used to revoke older tokens after password changes."""
    return hmac.new(
        SECRET_KEY.encode("utf-8"),
        (password_hash or "").encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()[:12]


def invalidate_user_token_cache(user_id: str) -> None:
    with _pwv_lock:
        _pwv_cache.pop(str(user_id), None)


def _current_password_fingerprint(user_id: str):
    now = time.time()
    uid = str(user_id)
    with _pwv_lock:
        cached = _pwv_cache.get(uid)
        if cached and (now - cached[1]) < _PWV_CACHE_TTL:
            return cached[0]

    with db_cursor() as cur:
        cur.execute("select password_hash from users where id = %s", (uid,))
        row = cur.fetchone()
    if not row:
        return None
    fp = password_fingerprint(row["password_hash"])
    with _pwv_lock:
        _pwv_cache[uid] = (fp, now)
    return fp


# Signed bearer token helpers.
def make_token(user_id: str, store_id: str, pw_ver: str = "") -> str:
    payload = {"uid": str(user_id), "sid": str(store_id)}
    if pw_ver:
        payload["pwv"] = pw_ver
    return _serializer.dumps(payload)


def _read_token(token: str) -> dict:
    return _serializer.loads(token, max_age=TOKEN_TTL_SECONDS)


def require_auth(view):
    """
    Decorator that rejects the request unless a valid Bearer token is present.
    On success it exposes g.user_id and g.store_id.
    """

    @wraps(view)
    def wrapper(*args, **kwargs):
        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return jsonify({"error": "Authentication required."}), 401

        try:
            payload = _read_token(header[7:].strip())
        except SignatureExpired:
            return jsonify({"error": "Session expired. Please log in again."}), 401
        except BadSignature:
            return jsonify({"error": "Invalid session token."}), 401

        uid = payload.get("uid")
        sid = payload.get("sid")
        if not uid or not sid:
            return jsonify({"error": "Invalid session token."}), 401

        token_pwv = payload.get("pwv")
        if token_pwv:
            current_pwv = _current_password_fingerprint(uid)
            if not current_pwv or not hmac.compare_digest(token_pwv, current_pwv):
                return jsonify({"error": "Session expired. Please log in again."}), 401

        g.user_id = uid
        g.store_id = sid
        return view(*args, **kwargs)

    return wrapper
