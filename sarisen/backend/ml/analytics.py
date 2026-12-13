"""
SariSense Store Analytics & Prescriptive Engine (100% Non-Generative).

Provides:
1. FSN Velocity Classification (Fast, Normal, Slow, Non-Moving) using
   Sell-Through Rate (STR%), Days of Inventory on Hand (DOH), and median velocity.
2. Sales Decline Detection (period-over-period % change) and Data-Driven Recovery
   Actions (Fast+Slow Combo Bundling, Margin-Safe Clearance, Capital Reallocation).
3. Next-Month & Philippine Occasion Store-Wide Product Forecast backed by
   `ml/data/ph_seasonal_events.csv`.
"""
import csv
import math
import os
import re
from datetime import date, timedelta

import numpy as np
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from ml.engine import today_ph

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
SEASONAL_CSV = os.path.join(DATA_DIR, "ph_seasonal_events.csv")
SEASONAL_CATALOG_CSV = os.path.join(DATA_DIR, "ph_seasonal_catalog.csv")

_seasonal_df_cache = None
_catalog_cache = None

FSN_LABELS = {
    "fast": "Fast-Moving",
    "normal": "Normal",
    "slow": "Slow-Moving",
    "non_moving": "Non-Moving",
}

FSN_PARAMETERS = [
    {
        "tier": "Fast-Moving",
        "key": "fast",
        "rule": "Sell-Through Rate >= 50%, Days on Hand <= 10d, or velocity >= 1.25x store median",
        "meaning": "High customer turnover; prioritize restocking to prevent stockouts.",
    },
    {
        "tier": "Normal",
        "key": "normal",
        "rule": "Sell-Through Rate 20% to 49% and Days on Hand 11d to 30d",
        "meaning": "Balanced movement; restock regularly on supplier schedule.",
    },
    {
        "tier": "Slow-Moving",
        "key": "slow",
        "rule": "Sell-Through Rate < 20%, Days on Hand > 30d, or velocity < 0.50x store median",
        "meaning": "Capital sits too long on the shelf; pair with fast-movers or run a promo.",
    },
    {
        "tier": "Non-Moving",
        "key": "non_moving",
        "rule": "0 units sold in the last 30 days (with active stock > 0)",
        "meaning": "Dead or dormant stock; hold reordering and bundle or clear immediately.",
    },
]

# Complementary category affinities for Filipino sari-sari store bundles.
CATEGORY_PAIR_AFFINITY = {
    "Snacks": ("Beverages", "Noodles", "Fresh"),
    "Noodles": ("Beverages", "Fresh", "Staples"),
    "Staples": ("Fresh", "Noodles", "Beverages"),
    "Beverages": ("Snacks", "Noodles", "Staples"),
    "Household": ("Staples", "Beverages", "Snacks"),
    "Fresh": ("Staples", "Noodles", "Beverages"),
    "General": ("Staples", "Beverages", "Snacks"),
}


def rolling_window_dates(today: date | None = None, days: int = 30) -> dict:
    """
    Single source of truth for inclusive PH rolling date windows across Dashboard,
    Inventory, Forecasts, Reports, and Assistant:
      - day30: exact 30-day rolling start (today - 29 days, 30 days inclusive)
      - day28: prior 14d comparison start (today - 27 days)
      - day14: recent 14d comparison start (today - 13 days)
      - week_start: recent 7d start (today - 6 days)
    """
    ref = today or today_ph()
    span = max(0, int(days))
    start_date = ref if span == 0 else (ref - timedelta(days=span - 1))
    return {
        "today": ref,
        "day30": ref - timedelta(days=29),
        "day28": ref - timedelta(days=27),
        "day14": ref - timedelta(days=13),
        "week_start": ref - timedelta(days=6),
        "start_date": start_date,
    }


def load_seasonal_events() -> list[dict]:
    """Load the 12-month Philippine retail occasion multipliers from CSV."""
    global _seasonal_df_cache
    if _seasonal_df_cache is None:
        df = pd.read_csv(SEASONAL_CSV)
        _seasonal_df_cache = df.to_dict(orient="records")
    return _seasonal_df_cache


def load_seasonal_catalog() -> list[dict]:
    """Load the Philippine sari-sari seasonal assortment catalog from CSV."""
    global _catalog_cache
    if _catalog_cache is None:
        rows = []
        if os.path.exists(SEASONAL_CATALOG_CSV):
            with open(SEASONAL_CATALOG_CSV, "r", encoding="utf-8") as fh:
                for raw in csv.DictReader(fh):
                    months = {
                        int(m.strip())
                        for m in str(raw.get("months") or "").split("|")
                        if m.strip().isdigit()
                    }
                    keywords = tuple(
                        k.strip().lower()
                        for k in str(raw.get("keywords") or "").split("|")
                        if k.strip()
                    )
                    pair_with = tuple(
                        p.strip().lower()
                        for p in str(raw.get("pair_with") or "").split("|")
                        if p.strip()
                    )
                    rows.append({
                        "months": months,
                        "product_name": (raw.get("product_name") or "").strip(),
                        "category": (raw.get("category") or "General").strip() or "General",
                        "suggested_cost": round(float(raw.get("suggested_cost") or 0), 2),
                        "suggested_price": round(float(raw.get("suggested_price") or 0), 2),
                        "base_monthly_units": float(raw.get("base_monthly_units") or 20),
                        "keywords": keywords,
                        "pair_with": pair_with,
                        "occasion_reason": (raw.get("occasion_reason") or "").strip(),
                    })
        _catalog_cache = rows
    return _catalog_cache


def _norm_tokens(text: str) -> set[str]:
    stop = {
        "the", "and", "with", "for", "pack", "pouch", "can", "bottle", "sachet", "per",
        "piece", "regular", "style", "sweet", "real", "original", "classic", "active",
        "del", "monte", "lucky", "me", "nestle", "purefoods", "silver", "swan", "alaska",
        "eden", "cdo", "datu", "puti", "royal", "fiesta", "san", "marino", "lady", "ladys",
        "choice", "selecta", "oishi", "tender", "juicy", "great", "blossom", "sunrise", "fresh",
    }
    return {
        t for t in re.findall(r"[a-z0-9]+", (text or "").lower())
        if len(t) >= 2 and t not in stop and not re.fullmatch(r"\d+(?:g|kg|ml|l|s)?", t)
    }


def recommend_seasonal_catalog_gaps(
    products: list[dict],
    fsn_data: dict,
    target_month: int,
    occ: dict,
    horizon: int = 30,
    limit: int = 8,
) -> list[dict]:
    """
    100% Non-Generative Dynamic Assortment Gap Engine:
    Uses TF-IDF character/word cosine similarity + token matching against the store's
    existing catalog, then dynamically ranks missing seasonal products by:
      1. Occasion month match (exact vs. adjacent preparation month)
      2. Complementary pairing (`pair_with`) with items the store already sells well
      3. Store category demand share from the past 30 days
      4. Gross profit margin & store-scale velocity
    """
    catalog = load_seasonal_catalog()
    if not catalog:
        return []

    fsn_items = fsn_data.get("items") or []
    inv_names = [str(p.get("name") or "").strip() for p in products if str(p.get("name") or "").strip()]
    inv_token_sets = [_norm_tokens(n) for n in inv_names]

    # Build word-level TF-IDF index on core product-type names (brands/sizes stripped)
    # so "Spaghetti Pasta" and "Spaghetti Sauce" stay distinct complementary items.
    tfidf_mat_inv = None
    vec = None
    inv_core_strings = [" ".join(sorted(ts)) for ts in inv_token_sets]
    if any(inv_core_strings):
        try:
            vec = TfidfVectorizer(analyzer="word", ngram_range=(1, 2), token_pattern=r"(?u)\b[a-z0-9]+\b", lowercase=True)
            tfidf_mat_inv = vec.fit_transform(inv_core_strings)
        except ValueError:
            tfidf_mat_inv = None

    # Compute store's 30-day category sales share & total velocity for dynamic scaling
    cat_units: dict[str, int] = {}
    total_units_30d = 0
    total_daily = 0.0
    for item in fsn_items:
        u = int(item.get("units_30d") or 0)
        c = item.get("category") or "General"
        cat_units[c] = cat_units.get(c, 0) + u
        total_units_30d += u
        total_daily += float(item.get("avg_daily") or 0.0)

    # Dynamic scale adapts estimates to this specific store's customer traffic
    store_scale = min(2.8, max(0.40, total_daily / 30.0)) if total_daily > 0 else 0.50
    next_m = (target_month % 12) + 1
    prev_m = ((target_month - 2) % 12) + 1

    candidates = []
    for entry in catalog:
        months = entry["months"]
        if target_month in months:
            month_weight = 1.0
        elif next_m in months or prev_m in months:
            month_weight = 0.45
        else:
            continue

        cand_name = entry["product_name"]
        cand_tokens = _norm_tokens(cand_name)
        cand_core = " ".join(sorted(cand_tokens))

        # Skip if the store already sells this item (word TF-IDF similarity OR core token subset)
        already_in_store = False
        if vec is not None and tfidf_mat_inv is not None and cand_core:
            cand_vec = vec.transform([cand_core])
            sims = cosine_similarity(cand_vec, tfidf_mat_inv).flatten()
            if sims.size and float(np.max(sims)) >= 0.68:
                already_in_store = True

        if not already_in_store and cand_tokens:
            for itoks in inv_token_sets:
                overlap = cand_tokens & itoks
                if not overlap:
                    continue
                min_len = min(len(cand_tokens), len(itoks))
                if min_len > 0 and (len(overlap) / min_len) >= 0.85:
                    already_in_store = True
                    break

        if already_in_store:
            continue

        # Dynamic complementary pairing boost from existing store catalog
        paired_store_item = ""
        pair_score = 0.0
        if entry["pair_with"] and fsn_items:
            best_u = -1
            for inv_item in fsn_items:
                inv_lower = (inv_item.get("name") or "").lower()
                inv_cat_lower = (inv_item.get("category") or "").lower()
                for pw in entry["pair_with"]:
                    if pw in inv_lower or pw == inv_cat_lower:
                        if int(inv_item.get("units_30d") or 0) > best_u:
                            best_u = int(inv_item.get("units_30d") or 0)
                            paired_store_item = inv_item["name"]
            if paired_store_item:
                pair_score = 0.55 if best_u > 0 else 0.25

        # Store category demand affinity + seasonal occasion specificity
        cat = entry["category"]
        cat_share = (cat_units.get(cat, 0) / total_units_30d) if total_units_30d > 0 else 0.15
        cat_mult = float(occ.get(cat, occ.get("General", 1.0)))
        lift_pct = int(round((cat_mult - 1.0) * 100.0))
        occ_specificity = 0.35 if len(months) <= 2 else (0.15 if len(months) <= 4 else 0.0)

        margin_ratio = (
            (entry["suggested_price"] - entry["suggested_cost"]) / entry["suggested_price"]
            if entry["suggested_price"] > 0 else 0.2
        )
        relevance = round(
            month_weight + occ_specificity + pair_score + (cat_share * 0.55) + (cat_mult * 0.25) + (margin_ratio * 0.3),
            3,
        )

        seasonal_factor = 1.0 + max(0.0, cat_mult - 1.0) * 0.5
        expected_units = max(1, int(round(entry["base_monthly_units"] * store_scale * (horizon / 30.0) * seasonal_factor)))
        expected_rev = round(expected_units * entry["suggested_price"], 2)
        expected_prof = round(expected_units * max(0.0, entry["suggested_price"] - entry["suggested_cost"]), 2)
        starter_order = max(4, min(48, math.ceil(expected_units * 0.65)))
        cap_needed = round(starter_order * entry["suggested_cost"], 2)

        why_parts = []
        if paired_store_item:
            why_parts.append(f"Pairs well with your {paired_store_item}")
        elif cat_share >= 0.20:
            why_parts.append(f"Fits your strong {cat} demand")
        if entry["occasion_reason"]:
            why_parts.append(entry["occasion_reason"])
        reason_txt = " · ".join(why_parts) if why_parts else f"Popular for {occ.get('occasion_name', 'this season')}"

        candidates.append({
            "product_id": None,
            "name": cand_name,
            "category": cat,
            "stock": 0,
            "in_inventory": False,
            "is_new_suggestion": True,
            "fsn": "new_suggestion",
            "fsn_label": "Suggested New",
            "base_30d_units": 0,
            "seasonal_multiplier": round(cat_mult, 2),
            "seasonal_lift_pct": lift_pct,
            "expected_units": expected_units,
            "expected_revenue": expected_rev,
            "expected_profit": expected_prof,
            "suggested_order": starter_order,
            "capital_needed": cap_needed,
            "suggested_cost": entry["suggested_cost"],
            "suggested_price": entry["suggested_price"],
            "starter_stock": starter_order,
            "relevance_score": relevance,
            "paired_with": paired_store_item,
            "reason": reason_txt,
        })

    candidates.sort(key=lambda r: (r["relevance_score"], r["expected_units"]), reverse=True)
    return candidates[:limit]


def get_occasion_for_month(month: int) -> dict:
    """Return seasonal metadata and category multipliers for month 1..12."""
    m = ((int(month) - 1) % 12) + 1
    for row in load_seasonal_events():
        if int(row["month"]) == m:
            return row
    return {
        "month": m,
        "month_name": f"Month {m}",
        "occasion_name": "Regular Season",
        "occasion_tag": "regular",
        "summary_en": "Regular monthly sari-sari store demand.",
        "summary_tl": "Karaniwang buwanang benta ng sari-sari store.",
        "summary_ceb": "Regular nga binulan nga halin sa sari-sari store.",
        "Beverages": 1.0, "Snacks": 1.0, "Noodles": 1.0,
        "Staples": 1.0, "Household": 1.0, "Fresh": 1.0, "General": 1.0,
    }


def classify_catalog_fsn(
    products: list[dict],
    sales_30d: dict,
    recent_14d: dict,
    prior_14d: dict,
) -> dict:
    """
    Classify every active product using FSN (Fast/Slow/Non-Moving) analysis
    and compute 14-day period-over-period sales trend percentages.
    Returns {
      "by_id": {pid: {...}},
      "items": [...],
      "counts": {"fast": n, "normal": n, "slow": n, "non_moving": n, "declining": n},
      "store_median_daily": float,
      "parameters": FSN_PARAMETERS,
    }
    """
    active_velocities = sorted(
        round(float(sales_30d.get(str(p["id"]), {}).get("units", 0)) / 30.0, 4)
        for p in products
        if float(sales_30d.get(str(p["id"]), {}).get("units", 0)) > 0
    )
    if active_velocities:
        mid = len(active_velocities) // 2
        if len(active_velocities) % 2 == 1:
            median_daily = active_velocities[mid]
        else:
            median_daily = (active_velocities[mid - 1] + active_velocities[mid]) / 2.0
    else:
        median_daily = 0.0

    counts = {"fast": 0, "normal": 0, "slow": 0, "non_moving": 0, "declining": 0}
    items = []
    by_id = {}

    for p in products:
        pid = str(p["id"])
        stock = int(p.get("stock") or 0)
        cost = float(p.get("cost_price") or 0)
        sell = float(p.get("sell_price") or 0)
        s30 = sales_30d.get(pid, {})
        units_30 = int(s30.get("units", 0) or 0)
        rev_30 = float(s30.get("revenue", 0.0) or 0.0)
        prof_30 = float(s30.get("profit", 0.0) or 0.0)

        avg_daily = units_30 / 30.0
        denom = units_30 + stock
        str_pct = round((units_30 / denom) * 100.0, 1) if denom > 0 else 0.0
        doh = max(1, int(round(stock / avg_daily))) if avg_daily > 0.01 and stock > 0 else (0 if avg_daily > 0.01 else None)
        lead = 3 if p.get("lead_time_days") is None else int(p.get("lead_time_days") or 0)

        exp_raw = p.get("expiration_date")
        days_until_expiry = None
        if exp_raw:
            try:
                exp_dt = exp_raw if isinstance(exp_raw, date) else date.fromisoformat(str(exp_raw)[:10])
                days_until_expiry = (exp_dt - today_ph()).days
            except ValueError:
                days_until_expiry = None
        expiring_soon = stock > 0 and days_until_expiry is not None and days_until_expiry <= 14
        overstocked = stock > 0 and doh is not None and doh > 30

        u_rec = int(recent_14d.get(pid, 0) or 0)
        u_pri = int(prior_14d.get(pid, 0) or 0)
        if u_pri > 0:
            trend_pct = round(((u_rec - u_pri) / u_pri) * 100.0, 1)
        elif u_rec > 0:
            trend_pct = 100.0
        else:
            trend_pct = 0.0

        is_new_sales = (u_pri == 0 and u_rec > 0)
        is_declining = (u_pri >= 3 and trend_pct <= -10.0) or (units_30 == 0 and stock > 0)

        if units_30 == 0:
            fsn = "non_moving"
        elif str_pct >= 50.0 or (doh is not None and doh <= 10.0) or (median_daily > 0 and avg_daily >= 1.25 * median_daily):
            fsn = "fast"
        elif str_pct < 20.0 or (doh is not None and doh > 30.0) or (median_daily > 0 and avg_daily < 0.50 * median_daily):
            fsn = "slow"
        else:
            fsn = "normal"

        # Unified Restock vs. Pause-Buying Decision Gate (eliminates contradictory advice)
        if fsn in ("slow", "non_moving") or overstocked or expiring_soon:
            restock_action = "pause_buying"
        elif trend_pct <= -15.0 and doh is not None and doh <= (lead * 2 + 2):
            restock_action = "restock_carefully"
        else:
            restock_action = "restock"

        counts[fsn] += 1
        if is_declining and units_30 > 0:
            counts["declining"] += 1

        rec = {
            "product_id": pid,
            "name": p["name"],
            "category": p.get("category") or "General",
            "stock": stock,
            "lead_time_days": lead,
            "cost_price": cost,
            "sell_price": sell,
            "cost_value": round(stock * cost, 2),
            "units_30d": units_30,
            "revenue_30d": round(rev_30, 2),
            "profit_30d": round(prof_30, 2),
            "avg_daily": round(avg_daily, 2),
            "sell_through_pct": str_pct,
            "days_on_hand": doh,
            "days_until_expiry": days_until_expiry,
            "expiring_soon": expiring_soon,
            "overstocked": overstocked,
            "restock_action": restock_action,
            "recent_14d_units": u_rec,
            "prior_14d_units": u_pri,
            "trend_pct": trend_pct,
            "is_new_sales": is_new_sales,
            "is_declining": is_declining,
            "fsn": fsn,
            "fsn_label": FSN_LABELS[fsn],
            "expiration_date": p.get("expiration_date"),
        }
        items.append(rec)
        by_id[pid] = rec

    return {
        "by_id": by_id,
        "items": items,
        "counts": counts,
        "store_median_daily": round(median_daily, 2),
        "parameters": FSN_PARAMETERS,
    }


def compute_store_trend_state(daily_14d: list[dict]) -> dict:
    """
    Compare the last 7 days vs prior 7 days to detect overall store growth or decline.
    `daily_14d` is ordered oldest -> newest with keys `units` and `revenue`.
    """
    if len(daily_14d) < 8:
        return {
            "status": "stable",
            "rev_change_pct": 0.0,
            "units_change_pct": 0.0,
            "recent_rev": round(sum(d.get("revenue", 0) for d in daily_14d), 2),
            "prior_rev": 0.0,
        }

    prior = daily_14d[: len(daily_14d) - 7]
    recent = daily_14d[-7:]
    p_rev = sum(float(d.get("revenue") or 0) for d in prior)
    r_rev = sum(float(d.get("revenue") or 0) for d in recent)
    p_u = sum(int(d.get("units") or 0) for d in prior)
    r_u = sum(int(d.get("units") or 0) for d in recent)

    rev_pct = round(((r_rev - p_rev) / p_rev) * 100.0, 1) if p_rev > 0 else (100.0 if r_rev > 0 else 0.0)
    u_pct = round(((r_u - p_u) / p_u) * 100.0, 1) if p_u > 0 else (100.0 if r_u > 0 else 0.0)

    if rev_pct <= -5.0:
        status = "declining"
    elif rev_pct >= 5.0:
        status = "growing"
    else:
        status = "stable"

    return {
        "status": status,
        "rev_change_pct": rev_pct,
        "units_change_pct": u_pct,
        "recent_rev": round(r_rev, 2),
        "prior_rev": round(p_rev, 2),
    }


def _pick_bundle_anchor(target: dict, fast_items: list[dict], all_items: list[dict]) -> dict | None:
    """Select the strongest complementary Fast-Moving anchor product for bundling."""
    candidates = [i for i in fast_items if i["product_id"] != target["product_id"] and i["stock"] > 0]
    if not candidates:
        candidates = [
            i for i in sorted(all_items, key=lambda x: x["units_30d"], reverse=True)
            if i["product_id"] != target["product_id"] and i["stock"] > 0 and i["units_30d"] > 0
        ]
    if not candidates:
        return None

    prefs = CATEGORY_PAIR_AFFINITY.get(target["category"], ("Beverages", "Staples", "Snacks"))
    for pref_cat in prefs:
        matches = [c for c in candidates if c["category"] == pref_cat]
        if matches:
            return max(matches, key=lambda c: c["units_30d"])
    return max(candidates, key=lambda c: c["units_30d"])


def build_recovery_plan(
    fsn_data: dict,
    store_trend: dict | None = None,
    active_promos: list[dict] | None = None,
) -> dict:
    """
    Generate concrete non-generative recovery actions without contradicting Restock List:
    - Never marks Fast-Moving low-stock items under Pause Buying.
    - Dynamically pairs Fast-Moving anchors with actual Slow/Non-Moving, Expiring, or Overstocked items.
    - Rounds all Promo & Combo prices to whole Pesos while enforcing margin > 0 (<= 50% margin discount).
    - Tracks live recovered cash from active/recent store_promotions against tied-up capital.
    """
    items = fsn_data.get("items") or []
    fast_items = sorted([i for i in items if i["fsn"] == "fast"], key=lambda x: x["units_30d"], reverse=True)
    has_slow_movers = any(i["fsn"] in ("slow", "non_moving") for i in items)

    promo_rows = active_promos or []
    active_disc_map = {
        str(pr.get("primary_product_id")): pr
        for pr in promo_rows
        if pr.get("status") == "active" and pr.get("promo_type") == "discount"
    }
    active_combo_map = {
        tuple(sorted((str(pr.get("primary_product_id")), str(pr.get("secondary_product_id"))))): pr
        for pr in promo_rows
        if pr.get("status") == "active" and pr.get("promo_type") == "combo" and pr.get("secondary_product_id")
    }

    # Eligible items to push via recovery/clearance (NEVER low-stock fast staples!)
    push_pool = [
        i for i in items
        if i["stock"] > 0 and i.get("restock_action") == "pause_buying"
    ]
    push_pool.sort(
        key=lambda x: (
            0 if x.get("expiring_soon") else (1 if x["fsn"] == "non_moving" else (2 if x["fsn"] == "slow" else 3)),
            -x["cost_value"],
        )
    )

    bundles = []
    promos = []
    used_pairs = set()

    for item in push_pool[:8]:
        cost = float(item["cost_price"])
        sell = float(item["sell_price"])
        margin = sell - cost

        # 1. Margin-safe whole-peso clearance discount (discount capped <= 50% of unit margin, profit > 0)
        if sell > cost and margin >= 1.0:
            max_disc_amt = margin * 0.50
            desired_disc = min(sell * 0.12, max_disc_amt)
            min_profitable_int = int(math.floor(cost)) + 1
            raw_promo_int = int(round(sell - desired_disc))
            promo_int = max(min_profitable_int, raw_promo_int)
            if promo_int >= sell and int(math.floor(sell)) > cost and (sell - math.floor(sell)) >= 1.0:
                promo_int = int(math.floor(sell))
            # Respect <= 50% margin rule strictly while keeping whole-peso price
            if (sell - promo_int) > max_disc_amt and (promo_int + 1) < sell:
                promo_int += 1
            promo_price = round(float(promo_int), 2)
            disc_pct = int(round(((sell - promo_price) / sell) * 100.0)) if sell > 0 else 0
            if promo_price < sell and promo_price > cost and disc_pct >= 5:
                matched_disc = active_disc_map.get(item["product_id"])
                promos.append({
                    "product_id": item["product_id"],
                    "name": item["name"],
                    "fsn": item["fsn"],
                    "fsn_label": item["fsn_label"],
                    "stock": item["stock"],
                    "current_price": round(sell, 2),
                    "promo_price": promo_price,
                    "discount_pct": min(15, disc_pct),
                    "cost_price": round(cost, 2),
                    "profit_per_unit": round(promo_price - cost, 2),
                    "reason": (
                        "Expiring soon" if item.get("expiring_soon") else
                        "Zero sales in 30d" if item["fsn"] == "non_moving" else
                        "Overstocked" if item.get("overstocked") else "Slow turnover"
                    ),
                    "active_promo_id": str(matched_disc["id"]) if matched_disc else None,
                    "active_expires_at": str(matched_disc.get("expires_at")) if matched_disc else None,
                })

        # 2. Complementary Whole-Peso Combo Bundle (anchor = Fast-Moving, push = Slow/Overstocked/Expiring)
        anchor = _pick_bundle_anchor(item, fast_items, items)
        if anchor and len(bundles) < 4:
            pair_key = tuple(sorted((item["product_id"], anchor["product_id"])))
            if pair_key not in used_pairs:
                used_pairs.add(pair_key)
                reg_total = sell + float(anchor["sell_price"])
                cost_total = cost + float(anchor["cost_price"])
                gross = reg_total - cost_total
                target_savings = min(max(1.0, gross * 0.25), 3.0) if gross >= 2.0 else 0.0
                if target_savings >= 1.0:
                    bundle_int = int(round(reg_total - target_savings))
                    min_prof_bundle = int(math.floor(cost_total)) + 1
                    bundle_int = max(min_prof_bundle, bundle_int)
                    if bundle_int >= reg_total:
                        bundle_int = int(math.floor(reg_total - 1.0))
                    bundle_price = round(float(bundle_int), 2)
                    savings = round(reg_total - bundle_price, 2)
                    bundle_profit = round(bundle_price - cost_total, 2)
                    if bundle_price > cost_total and savings >= 1.0 and bundle_profit > 0:
                        matched_combo = active_combo_map.get(pair_key)
                        push_reason = (
                            "expiring soon" if item.get("expiring_soon") else
                            "overstocked" if item.get("overstocked") else
                            "slow"
                        )
                        bundles.append({
                            "slow_product": item["name"],
                            "slow_id": item["product_id"],
                            "slow_status": item["fsn_label"],
                            "push_fsn": item["fsn"],
                            "push_label": push_reason,
                            "anchor_product": anchor["name"],
                            "anchor_id": anchor["product_id"],
                            "anchor_units_30d": int(anchor["units_30d"]),
                            "regular_price": round(reg_total, 2),
                            "bundle_price": bundle_price,
                            "savings": savings,
                            "bundle_profit": bundle_profit,
                            "active_promo_id": str(matched_combo["id"]) if matched_combo else None,
                            "active_expires_at": str(matched_combo.get("expires_at")) if matched_combo else None,
                        })

    bundles_have_slow = any(b.get("push_fsn") in ("slow", "non_moving") for b in bundles)
    if bundles:
        combo_mode = "fast_plus_slow" if bundles_have_slow else "fast_plus_overstocked_expiring"
    else:
        combo_mode = "fast_plus_slow" if has_slow_movers else "fast_plus_overstocked_expiring"

    tied_capital = round(sum(i["cost_value"] for i in push_pool), 2)
    pause_items = []
    for i in push_pool[:8]:
        d_exp = i.get("days_until_expiry")
        if i.get("expiring_soon"):
            r_key = "expired" if (d_exp is not None and d_exp <= 0) else "expiring_in"
            r_tag = "Expired" if r_key == "expired" else f"Expiring in {max(1, int(d_exp))}d"
        elif i["fsn"] == "non_moving":
            r_key = "non_moving"
            r_tag = "No sales in 30d"
        elif i["fsn"] == "slow":
            r_key = "slow"
            r_tag = "Slow-Moving"
        else:
            r_key = "overstocked"
            r_tag = f"Overstocked · {int(i['stock'])} pcs"

        pause_items.append({
            "product_id": i["product_id"],
            "name": i["name"],
            "category": i["category"],
            "stock": int(i["stock"]),
            "recent_14d": int(i["recent_14d_units"]),
            "prior_14d": int(i["prior_14d_units"]),
            "trend_pct": i["trend_pct"],
            "is_new_sales": bool(i.get("is_new_sales")),
            "fsn": i["fsn"],
            "fsn_label": i["fsn_label"],
            "days_on_hand": i.get("days_on_hand"),
            "days_until_expiry": d_exp,
            "expiring_soon": bool(i.get("expiring_soon")),
            "overstocked": bool(i.get("overstocked")),
            "reason_key": r_key,
            "reason_tag": r_tag,
        })

    warning_mode = (
        "items_to_move_first"
        if any(p["expiring_soon"] or p["overstocked"] or p["trend_pct"] > -10.0 for p in pause_items)
        else "items_slowing_down"
    )

    recovered_cash = round(sum(float(pr.get("recovered_revenue") or 0.0) for pr in promo_rows), 2)
    promo_units_sold = sum(int(pr.get("units_sold") or 0) for pr in promo_rows)
    active_promo_count = sum(1 for pr in promo_rows if pr.get("status") == "active")
    recovery_pct = (
        min(100, int(round((recovered_cash / tied_capital) * 100.0)))
        if tied_capital > 0
        else (100 if recovered_cash > 0 else 0)
    )

    return {
        "store_trend": store_trend or {"status": "stable", "rev_change_pct": 0.0, "units_change_pct": 0.0},
        "has_slow_movers": has_slow_movers,
        "combo_mode": combo_mode,
        "warning_mode": warning_mode,
        "tied_up_capital": tied_capital,
        "recovery_progress": {
            "recovered_cash": recovered_cash,
            "tied_up_capital": tied_capital,
            "progress_pct": recovery_pct,
            "promo_units_sold": promo_units_sold,
            "active_promos": active_promo_count,
        },
        "declining_items": pause_items,
        "pause_items": pause_items,
        "combo_bundles": bundles,
        "clearance_promos": promos[:6],
        "top_fast_anchors": [
            {"product_id": f["product_id"], "name": f["name"], "units_30d": int(f["units_30d"]), "category": f["category"]}
            for f in fast_items[:5]
        ],
    }


def compute_seasonal_store_forecast(
    products: list[dict],
    fsn_data: dict,
    target_month: int | None = None,
    horizon: int = 30,
    suggestion_limit: int = 8,
) -> dict:
    """
    Generate a store-wide & product-ranked forecast for next month or a
    chosen Philippine retail occasion (Halloween/Undas, Christmas, Summer, etc.),
    combining existing inventory forecasts with dynamic non-generative new product
    suggestions from `ph_seasonal_catalog.csv` that the store does not yet carry.
    """
    today = today_ph()
    default_next_month = (today.month % 12) + 1
    m = int(target_month) if target_month in range(1, 13) else default_next_month
    occ = get_occasion_for_month(m)

    by_id = fsn_data.get("by_id") or {}
    ranked = []
    total_units = 0.0
    total_revenue = 0.0
    total_profit = 0.0
    total_capital = 0.0
    cat_totals = {}

    for p in products:
        pid = str(p["id"])
        meta = by_id.get(pid, {})
        cat = p.get("category") or "General"
        stock = int(p.get("stock") or 0)
        lead = 3 if p.get("lead_time_days") is None else int(p["lead_time_days"])
        cost = float(p.get("cost_price") or 0)
        sell = float(p.get("sell_price") or 0)

        base_daily = float(meta.get("avg_daily") or 0.0)
        cat_mult = float(occ.get(cat, occ.get("General", 1.0)))

        # Store-wide seasonal forecast + lead-time safety order
        expected_h = int(round(base_daily * float(horizon) * cat_mult))
        est_rev = round(expected_h * sell, 2)
        est_prof = round(expected_h * max(0.0, sell - cost), 2)
        buffer_daily = base_daily * cat_mult
        suggested_order = max(0, math.ceil(expected_h + (buffer_daily * lead) - stock)) if expected_h > 0 else 0
        cap_needed = round(suggested_order * cost, 2)
        lift_pct = round((cat_mult - 1.0) * 100.0, 0)

        total_units += expected_h
        total_revenue += est_rev
        total_profit += est_prof
        total_capital += cap_needed
        cat_totals[cat] = int(round(cat_totals.get(cat, 0) + expected_h))

        ranked.append({
            "product_id": pid,
            "name": p["name"],
            "category": cat,
            "stock": stock,
            "in_inventory": True,
            "is_new_suggestion": False,
            "fsn": meta.get("fsn", "non_moving"),
            "fsn_label": meta.get("fsn_label", "Non-Moving"),
            "base_30d_units": int(meta.get("units_30d", 0)),
            "seasonal_multiplier": round(cat_mult, 2),
            "seasonal_lift_pct": int(lift_pct),
            "expected_units": expected_h,
            "expected_revenue": est_rev,
            "expected_profit": est_prof,
            "suggested_order": suggested_order,
            "capital_needed": cap_needed,
            "reason": f"{occ['occasion_name']} (+{int(lift_pct)}% {cat} demand)" if lift_pct > 0 else f"Steady {cat} demand",
        })

    safe_limit = max(1, min(int(suggestion_limit or 8), 30))
    new_suggestions = recommend_seasonal_catalog_gaps(
        products, fsn_data, target_month=m, occ=occ, horizon=horizon, limit=safe_limit
    )

    combined = ranked + new_suggestions
    combined.sort(
        key=lambda r: (
            1 if r.get("expected_units", 0) > 0 else 0,
            r["expected_units"],
            r.get("relevance_score", 0),
            r["expected_revenue"],
        ),
        reverse=True,
    )
    peak_cat = max(cat_totals.items(), key=lambda kv: kv[1])[0] if cat_totals else (
        new_suggestions[0]["category"] if new_suggestions else "General"
    )

    return {
        "target_month": m,
        "horizon_days": horizon,
        "default_next_month": default_next_month,
        "occasion": {
            "month": m,
            "month_name": occ["month_name"],
            "occasion_name": occ["occasion_name"],
            "occasion_tag": occ["occasion_tag"],
            "summary_en": occ["summary_en"],
            "summary_tl": occ["summary_tl"],
            "summary_ceb": occ["summary_ceb"],
        },
        "available_occasions": [
            {
                "month": int(r["month"]),
                "month_name": r["month_name"],
                "occasion_name": r["occasion_name"],
            }
            for r in load_seasonal_events()
        ],
        "summary": {
            "total_expected_units": round(total_units, 1),
            "total_expected_revenue": round(total_revenue, 2),
            "total_expected_profit": round(total_profit, 2),
            "total_capital_needed": round(total_capital, 2),
            "peak_category": peak_cat,
            "products_needed": sum(1 for r in ranked if r["expected_units"] > 0),
            "existing_count": len(ranked),
            "new_suggestion_count": len(new_suggestions),
        },
        "products": combined,
        "new_suggestions": new_suggestions,
    }
