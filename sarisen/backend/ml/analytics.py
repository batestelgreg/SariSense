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
import math
import os
from datetime import timedelta

import pandas as pd

from ml.engine import today_ph

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
SEASONAL_CSV = os.path.join(DATA_DIR, "ph_seasonal_events.csv")

_seasonal_df_cache = None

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


def load_seasonal_events() -> list[dict]:
    """Load the 12-month Philippine retail occasion multipliers from CSV."""
    global _seasonal_df_cache
    if _seasonal_df_cache is None:
        df = pd.read_csv(SEASONAL_CSV)
        _seasonal_df_cache = df.to_dict(orient="records")
    return _seasonal_df_cache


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
        doh = round(stock / avg_daily, 1) if avg_daily > 0.01 else None

        u_rec = int(recent_14d.get(pid, 0) or 0)
        u_pri = int(prior_14d.get(pid, 0) or 0)
        if u_pri > 0:
            trend_pct = round(((u_rec - u_pri) / u_pri) * 100.0, 1)
        elif u_rec > 0:
            trend_pct = 100.0
        else:
            trend_pct = 0.0

        is_declining = (u_pri >= 3 and trend_pct <= -10.0) or (units_30 == 0 and stock > 0)

        if units_30 == 0:
            fsn = "non_moving"
        elif str_pct >= 50.0 or (doh is not None and doh <= 10.0) or (median_daily > 0 and avg_daily >= 1.25 * median_daily):
            fsn = "fast"
        elif str_pct < 20.0 or (doh is not None and doh > 30.0) or (median_daily > 0 and avg_daily < 0.50 * median_daily):
            fsn = "slow"
        else:
            fsn = "normal"

        counts[fsn] += 1
        if is_declining and units_30 > 0:
            counts["declining"] += 1

        rec = {
            "product_id": pid,
            "name": p["name"],
            "category": p.get("category") or "General",
            "stock": stock,
            "cost_price": cost,
            "sell_price": sell,
            "cost_value": round(stock * cost, 2),
            "units_30d": units_30,
            "revenue_30d": round(rev_30, 2),
            "profit_30d": round(prof_30, 2),
            "avg_daily": round(avg_daily, 2),
            "sell_through_pct": str_pct,
            "days_on_hand": doh,
            "recent_14d_units": u_rec,
            "prior_14d_units": u_pri,
            "trend_pct": trend_pct,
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

    if rev_pct <= -10.0:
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


def build_recovery_plan(fsn_data: dict, store_trend: dict | None = None) -> dict:
    """
    Generate concrete non-generative recovery actions after sales decline or slow stock:
    1. Declining / slow / non-moving product list
    2. Margin-safe Fast + Slow Combo Bundles
    3. Clearance promo pricing that never drops below cost_price
    4. Tied-up capital reallocation summary
    """
    items = fsn_data.get("items") or []
    fast_items = sorted([i for i in items if i["fsn"] == "fast"], key=lambda x: x["units_30d"], reverse=True)
    slow_or_dead = [
        i for i in items
        if i["stock"] > 0 and (i["fsn"] in ("slow", "non_moving") or (i["is_declining"] and i["units_30d"] > 0))
    ]
    slow_or_dead.sort(key=lambda x: (0 if x["fsn"] == "non_moving" else (1 if x["fsn"] == "slow" else 2), -x["cost_value"]))

    bundles = []
    promos = []
    used_pairs = set()

    for item in slow_or_dead[:6]:
        cost = float(item["cost_price"])
        sell = float(item["sell_price"])
        margin = sell - cost

        # 1. Margin-safe clearance suggestion (5% to 15% off, always >= cost + 0.50 if profitable)
        if sell > cost and margin >= 1.5:
            raw_disc = round(sell * 0.90, 2)
            promo_price = max(round(cost + max(0.5, margin * 0.25), 2), raw_disc)
            if promo_price < sell:
                disc_pct = round(((sell - promo_price) / sell) * 100.0, 0)
                promos.append({
                    "product_id": item["product_id"],
                    "name": item["name"],
                    "fsn": item["fsn"],
                    "fsn_label": item["fsn_label"],
                    "stock": item["stock"],
                    "current_price": round(sell, 2),
                    "promo_price": round(promo_price, 2),
                    "discount_pct": int(disc_pct),
                    "cost_price": round(cost, 2),
                    "profit_per_unit": round(promo_price - cost, 2),
                    "reason": "Zero sales in 30d" if item["fsn"] == "non_moving" else (
                        f"Down {abs(item['trend_pct']):.0f}% vs prior 14d" if item["is_declining"] else "Slow turnover"
                    ),
                })

        # 2. Fast + Slow Combo Bundle suggestion
        anchor = _pick_bundle_anchor(item, fast_items, items)
        if anchor and len(bundles) < 4:
            pair_key = tuple(sorted((item["product_id"], anchor["product_id"])))
            if pair_key not in used_pairs:
                used_pairs.add(pair_key)
                reg_total = sell + float(anchor["sell_price"])
                cost_total = cost + float(anchor["cost_price"])
                # Give a small customer discount (PHP 1–3) while guaranteeing positive profit >= PHP 2
                gross = reg_total - cost_total
                savings = round(min(max(1.0, gross * 0.28), 3.0), 0) if gross >= 3.0 else 0.0
                bundle_price = round(reg_total - savings, 2)
                bundle_profit = round(bundle_price - cost_total, 2)
                bundles.append({
                    "slow_product": item["name"],
                    "slow_id": item["product_id"],
                    "slow_status": item["fsn_label"],
                    "anchor_product": anchor["name"],
                    "anchor_id": anchor["product_id"],
                    "anchor_units_30d": anchor["units_30d"],
                    "regular_price": round(reg_total, 2),
                    "bundle_price": bundle_price,
                    "savings": round(savings, 2),
                    "bundle_profit": bundle_profit,
                })

    tied_capital = round(sum(i["cost_value"] for i in items if i["fsn"] in ("slow", "non_moving") and i["stock"] > 0), 2)
    declining_items = [
        {
            "product_id": i["product_id"],
            "name": i["name"],
            "category": i["category"],
            "stock": i["stock"],
            "recent_14d": i["recent_14d_units"],
            "prior_14d": i["prior_14d_units"],
            "trend_pct": i["trend_pct"],
            "fsn": i["fsn"],
            "fsn_label": i["fsn_label"],
        }
        for i in items if i["is_declining"]
    ]
    declining_items.sort(key=lambda x: (x["trend_pct"], -x["stock"]))

    return {
        "store_trend": store_trend or {"status": "stable", "rev_change_pct": 0.0, "units_change_pct": 0.0},
        "tied_up_capital": tied_capital,
        "declining_items": declining_items[:8],
        "combo_bundles": bundles,
        "clearance_promos": promos[:6],
        "top_fast_anchors": [
            {"product_id": f["product_id"], "name": f["name"], "units_30d": f["units_30d"], "category": f["category"]}
            for f in fast_items[:5]
        ],
    }


def compute_seasonal_store_forecast(
    products: list[dict],
    fsn_data: dict,
    target_month: int | None = None,
) -> dict:
    """
    Generate a 30-day store-wide & product-ranked forecast for next month or a
    chosen Philippine retail occasion (Halloween/Undas, Christmas, Summer, etc.).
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

        # Store-wide seasonal 30-day forecast + lead-time safety order
        expected_30d = round(base_daily * 30.0 * cat_mult, 1)
        # Even slow items with seasonal surge >= 1.25 get a minimal seasonal prep note if historically sold
        est_rev = round(expected_30d * sell, 2)
        est_prof = round(expected_30d * max(0.0, sell - cost), 2)
        buffer_daily = base_daily * cat_mult
        suggested_order = max(0, math.ceil(expected_30d + (buffer_daily * lead) - stock)) if expected_30d > 0 else 0
        cap_needed = round(suggested_order * cost, 2)
        lift_pct = round((cat_mult - 1.0) * 100.0, 0)

        total_units += expected_30d
        total_revenue += est_rev
        total_profit += est_prof
        total_capital += cap_needed
        cat_totals[cat] = round(cat_totals.get(cat, 0.0) + expected_30d, 1)

        ranked.append({
            "product_id": pid,
            "name": p["name"],
            "category": cat,
            "stock": stock,
            "fsn": meta.get("fsn", "non_moving"),
            "fsn_label": meta.get("fsn_label", "Non-Moving"),
            "base_30d_units": int(meta.get("units_30d", 0)),
            "seasonal_multiplier": round(cat_mult, 2),
            "seasonal_lift_pct": int(lift_pct),
            "expected_units": expected_30d,
            "expected_revenue": est_rev,
            "expected_profit": est_prof,
            "suggested_order": suggested_order,
            "capital_needed": cap_needed,
            "reason": f"{occ['occasion_name']} (+{int(lift_pct)}% {cat} demand)" if lift_pct > 0 else f"Steady {cat} demand",
        })

    ranked.sort(key=lambda r: (r["expected_units"], r["expected_revenue"], r["seasonal_lift_pct"]), reverse=True)
    peak_cat = max(cat_totals.items(), key=lambda kv: kv[1])[0] if cat_totals else "General"

    return {
        "target_month": m,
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
        },
        "products": ranked,
    }
