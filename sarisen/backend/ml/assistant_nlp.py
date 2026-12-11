"""
SariSense Non-Generative Conversational Analytics Assistant.

Uses TF-IDF Vectorization + Cosine Similarity (scikit-learn) trained on
`ml/data/assistant_intents.csv` plus live PostgreSQL store metrics,
FSN classification, Co-Purchase Bundling, and Seasonal Forecasting.

100% Non-Generative: never invents text or uses external LLMs.
"""
import os
import re

import numpy as np
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from ml.analytics import compute_seasonal_store_forecast

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
INTENTS_CSV = os.path.join(DATA_DIR, "assistant_intents.csv")

_nlp_model = None

_LANG_WORDS = {
    "ceb": {
        "unsa", "akong", "paliton", "sunod", "semana", "karon", "halin", "pila", "asa",
        "ngano", "kanus", "maayo", "hinay", "kusog", "gamay", "dako", "puhunan", "kita",
        "ginansya", "tindahan", "produkto", "duol", "hapit", "mahurot", "maexpire",
        "ipares", "lami", "mosaka", "buwan", "pasko", "kalag", "unsay", "kinahanglan",
    },
    "tl": {
        "ano", "alin", "magkano", "saan", "bakit", "kailan", "paano", "benta", "kita",
        "puhunan", "bilhin", "susunod", "linggo", "buwan", "malapit", "paubos", "mabenta",
        "mabagal", "mabilis", "pares", "lasa", "masarap", "tumaas", "bumaba", "tindahan",
        "produkto", "nakaraang", "araw", "ngayon", "lugi", "may", "ba", "ko",
    },
}

_STOP_TOKENS = {
    "unsa", "unsay", "akong", "nga", "ang", "sa", "mga", "pinaka", "lami", "flavor",
    "flavors", "ano", "alin", "masarap", "what", "which", "best", "taste", "tasting",
    "favorite", "popular", "product", "products", "produkto", "item", "items",
    "ipares", "pares", "pair", "bundle", "with", "para", "for", "the", "and", "or",
    "ng", "na", "ba", "ko", "mo", "ni", "kay", "ug", "og", "pila", "how", "much",
    "show", "tell", "me", "about", "status", "stock", "price", "halin", "benta",
    "sales", "slow", "fast", "moving", "low", "discount", "discounted", "expire",
    "expired", "almost", "near", "presyo", "cost", "sell", "mas", "gusto", "nindot",
}

_OCCASION_KEYWORDS = {
    12: ("christmas", "pasko", "noche buena", "december", "disyembre"),
    10: ("halloween", "undas", "kalag", "october", "oktubre", "trick or treat"),
    11: ("november", "nobyembre", "all saints"),
    1: ("new year", "bag-ong tuig", "bagong taon", "january", "enero"),
    4: ("summer", "holy week", "semana santa", "april", "abril", "init"),
    5: ("fiesta", "piyesta", "may", "mayo"),
    6: ("school", "pasukan", "ting-eskwela", "eskwela", "june", "hunyo"),
    7: ("rainy", "ulan", "uwan", "tag-ulan", "ting-uwan", "july", "hulyo"),
    9: ("ber month", "ber-month", "september", "setyembre"),
}


def detect_language(question: str, default_lang: str = "en") -> str:
    tokens = set(re.findall(r"[a-zA-Z]+", (question or "").lower()))
    ceb_hits = len(tokens & _LANG_WORDS["ceb"])
    tl_hits = len(tokens & _LANG_WORDS["tl"])
    if ceb_hits > tl_hits and ceb_hits >= 1:
        return "ceb"
    if tl_hits > ceb_hits and tl_hits >= 1:
        return "tl"
    if any(w in tokens for w in ("what", "which", "how", "show", "critical", "capital", "profit", "margin")):
        return "en"
    return default_lang if default_lang in ("en", "tl", "ceb") else "en"


def _load_nlp():
    """Train/fit dual Word + Char TF-IDF models from `assistant_intents.csv` once."""
    global _nlp_model
    if _nlp_model is not None:
        return _nlp_model

    df = pd.read_csv(INTENTS_CSV)
    texts = df["text"].astype(str).tolist()
    intents = df["intent"].astype(str).tolist()

    word_vec = TfidfVectorizer(ngram_range=(1, 2), lowercase=True, sublinear_tf=True)
    char_vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), lowercase=True, sublinear_tf=True)
    X_word = word_vec.fit_transform(texts)
    X_char = char_vec.fit_transform(texts)

    _nlp_model = {
        "word_vec": word_vec,
        "char_vec": char_vec,
        "X_word": X_word,
        "X_char": X_char,
        "intents": intents,
    }
    return _nlp_model


def classify_intent(question: str) -> tuple[str, float]:
    """Classify user query into an analytics intent using TF-IDF Cosine Similarity."""
    q = (question or "").strip().lower()
    if not q:
        return "help_capabilities", 0.0

    # Fast deterministic keyword guards for unmistakable domain prompts.
    if any(k in q for k in ("flavor", "lami", "masarap", "variant", "kalasa")):
        return "flavor_preference", 0.99
    if any(k in q for k in ("parameter", "formula", "basehan", "basis", "fsn", "paano malalaman", "giunsa pag determine")):
        return "fast_vs_slow_params", 0.98
    if any(k in q for k in ("pasko", "christmas", "halloween", "undas", "summer", "next month", "sunod buwan", "susunod na buwan", "okasyon", "occasion")):
        return "seasonal_forecast", 0.97
    if any(k in q for k in ("ipares", "pares", "bundle", "decline", "bumaba", "ubos", "grow", "recover", "bawi")):
        return "bundle_recovery", 0.97

    m = _load_nlp()
    q_w = m["word_vec"].transform([q])
    q_c = m["char_vec"].transform([q])
    sim = 0.65 * cosine_similarity(q_w, m["X_word"]).ravel() + 0.35 * cosine_similarity(q_c, m["X_char"]).ravel()

    best_idx = int(np.argmax(sim))
    best_score = float(sim[best_idx])
    return m["intents"][best_idx], round(best_score, 3)


def _match_products_in_query(question: str, items: list[dict]) -> list[dict]:
    """Find products (or product brand families like 'Piattos') mentioned in the question."""
    q_lower = (question or "").lower()
    q_tokens = [t for t in re.findall(r"[a-z0-9]+", q_lower) if len(t) >= 3 and t not in _STOP_TOKENS]
    if not q_tokens:
        return []

    matched = []
    for item in items:
        name_l = item["name"].lower()
        cat_l = (item.get("category") or "").lower()
        # Direct substring match on product name or shared meaningful tokens
        score = 0
        if name_l in q_lower:
            score += 10
        for tok in q_tokens:
            if tok in name_l:
                score += 4
            elif tok in cat_l:
                score += 1
        if score >= 3:
            matched.append((score, item))

    matched.sort(key=lambda x: (x[0], x[1].get("units_30d", 0)), reverse=True)
    if not matched:
        return []
    top_score = matched[0][0]
    # Keep all brand/variant siblings that share the primary matched token (>= 4).
    return [item for sc, item in matched if sc >= min(top_score, 4)]


def _extract_target_month(question: str) -> int | None:
    q = (question or "").lower()
    for month, keys in _OCCASION_KEYWORDS.items():
        if any(k in q for k in keys):
            return month
    return None


def _default_suggestions(lang: str) -> list[str]:
    if lang == "ceb":
        return [
            "Unsa ang slow-moving ug ipares?",
            "Unsaon pag-grow balik after decline?",
            "Unsay need para sunod buwan / Pasko?",
            "Unsa ang parameters sa fast vs slow?",
        ]
    if lang == "tl":
        return [
            "Ano ang slow-moving at ipares?",
            "Paano makabawi pagkatapos bumaba ang benta?",
            "Anong produkto ang malakas sa susunod na buwan?",
            "Ano ang basehan ng fast vs slow moving?",
        ]
    return [
        "What should I pair with slow-moving items?",
        "How can I grow sales after a decline?",
        "What products are needed next month?",
        "How are fast vs slow moving classified?",
    ]


def answer_question(bundle: dict, question: str, preferred_lang: str = "en") -> dict:
    """
    Generate a factual, non-generative response using TF-IDF intent detection +
    live store data, FSN classification, recovery bundles, and seasonal forecasts.
    """
    lang = detect_language(question, preferred_lang)
    intent, confidence = classify_intent(question)

    snap = bundle["snap"]
    extra = bundle.get("extra") or {}
    fsn = bundle.get("fsn") or {}
    recovery = bundle.get("recovery") or {}
    restock7 = bundle["restock_7"]
    restock30 = bundle["restock_30"]["summary"]
    items = fsn.get("items") or []

    matched_prods = _match_products_in_query(question, items)

    # 1. Flavor / Variant preference comparison (e.g., "Unsa ang pinaka lami nga flavor sa Piattos?")
    if intent == "flavor_preference" or (matched_prods and any(w in question.lower() for w in ("flavor", "lami", "masarap", "best", "prefer", "variant"))):
        pool = matched_prods if matched_prods else [i for i in items if i["category"] in ("Snacks", "Beverages")]
        pool_sorted = sorted(pool, key=lambda x: (x["units_30d"], x["sell_through_pct"]), reverse=True)
        if not pool_sorted:
            ans = (
                "Walay active flavors o variants nga nakita sa imong inventory karon."
                if lang == "ceb" else "No active flavor variants found in your store inventory."
            )
            return {"answer": ans, "intent": intent, "confidence": confidence, "suggestions": _default_suggestions(lang)}

        top = pool_sorted[0]
        slowest = pool_sorted[-1] if len(pool_sorted) > 1 else None

        if lang == "ceb":
            lines = [
                f"**Base sa tinuod nga customer demand (last 30 days)** — kay dili maka-tilaw ang system pero makasukod kini sa halin — "
                f"ang **pinaka-gusto ug pinaka-halinon** nga variant kay **{top['name']}** "
                f"({top['units_30d']} units sold, {top['sell_through_pct']}% sell-through, *{top['fsn_label']}*)."
            ]
            lines.append("\n**Flavor / Variant Ranking sa Imong Tindahan:**")
        elif lang == "tl":
            lines = [
                f"**Batay sa aktwal na dami ng bumibili (nakaraang 30 araw)**, ang **pinakamabili at pinakagusto ng mga suki** ay ang **{top['name']}** "
                f"({top['units_30d']} units sold, {top['sell_through_pct']}% sell-through, *{top['fsn_label']}*)."
            ]
            lines.append("\n**Flavor / Variant Ranking sa Store Mo:**")
        else:
            lines = [
                f"**Based on actual customer sales demand (last 30 days)**, the best-selling customer favorite is **{top['name']}** "
                f"({top['units_30d']} units sold, {top['sell_through_pct']}% sell-through, *{top['fsn_label']}*)."
            ]
            lines.append("\n**Store Variant Ranking:**")

        for idx, p in enumerate(pool_sorted[:6], 1):
            lines.append(
                f"{idx}. **{p['name']}** — {p['units_30d']} units (PHP {p['sell_price']:.2f}, stock {p['stock']}, *{p['fsn_label']}*)"
            )

        if slowest and slowest["product_id"] != top["product_id"] and slowest["stock"] > 0:
            if lang == "ceb":
                lines.append(
                    f"\n**Tip:** I-display sa atubangan ang **{top['name']}** isip best-seller, ug i-bundle o i-promo ang **{slowest['name']}** ({slowest['units_30d']} sold) aron mahalin sab."
                )
            elif lang == "tl":
                lines.append(
                    f"\n**Tip:** I-pwesto sa harap ang **{top['name']}** bilang best-seller, at i-bundle o i-promo ang **{slowest['name']}** ({slowest['units_30d']} sold) para mabilis maubos."
                )
            else:
                lines.append(
                    f"\n**Tip:** Feature **{top['name']}** up front as your customer favorite, and bundle or discount **{slowest['name']}** ({slowest['units_30d']} sold) to boost turnover."
                )
        return {"answer": "\n".join(lines), "intent": "flavor_preference", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 2. Decline Recovery + Slow-Moving Combo Bundles (with exact pricing & margins!)
    if intent == "bundle_recovery":
        trend = recovery.get("store_trend") or {}
        bundles = recovery.get("combo_bundles") or []
        promos = recovery.get("clearance_promos") or []
        tied = float(recovery.get("tied_up_capital") or 0.0)
        declining = recovery.get("declining_items") or []

        if lang == "ceb":
            lines = [
                f"**Recovery & Growth Plan (Human sa Sales Decline):** "
                f"(7-day store trend: **{trend.get('rev_change_pct', 0):+.1f}%**, naay **PHP {tied:,.2f}** nga puhunan sa slow/non-moving stocks)."
            ]
        elif lang == "tl":
            lines = [
                f"**Recovery & Growth Plan (Pagkatapos Bumaba ang Benta):** "
                f"(7-day store trend: **{trend.get('rev_change_pct', 0):+.1f}%**, may **PHP {tied:,.2f}** na puhunan sa slow/non-moving stocks)."
            ]
        else:
            lines = [
                f"**Sales Decline Recovery & Growth Plan** "
                f"(7-day store trend: **{trend.get('rev_change_pct', 0):+.1f}%**, **PHP {tied:,.2f}** tied up in slow/non-moving inventory):"
            ]

        if bundles:
            hdr = "\n**1. Recommended Fast + Slow Combo Bundles (I-pares para mahalin):**" if lang == "ceb" else (
                "\n**1. Inirerekomendang Fast + Slow Combo Bundles:**" if lang == "tl" else "\n**1. Data-Driven Fast + Slow Combo Bundles:**"
            )
            lines.append(hdr)
            for b in bundles:
                lines.append(
                    f"• Pair **{b['slow_product']}** ({b['slow_status']}) + **{b['anchor_product']}** (Fast seller: {b['anchor_units_30d']} sold) "
                    f"→ **Bundle PHP {b['bundle_price']:.2f}** (save PHP {b['savings']:.2f} vs PHP {b['regular_price']:.2f}; net profit **PHP {b['bundle_profit']:.2f}**)"
                )

        if promos:
            hdr2 = "\n**2. Safe Clearance Discount (Dili mo-ubos sa Cost Price):**" if lang == "ceb" else (
                "\n**2. Ligtas na Clearance Discount (Higit pa rin sa Cost Price):**" if lang == "tl" else "\n**2. Margin-Safe Promo Pricing (Always Above Cost):**"
            )
            lines.append(hdr2)
            for pr in promos[:4]:
                lines.append(
                    f"• **{pr['name']}** ({pr['reason']}): PHP {pr['current_price']:.2f} → **PHP {pr['promo_price']:.2f}** "
                    f"(-{pr['discount_pct']}%, ginansya gihapon PHP {pr['profit_per_unit']:.2f}/unit)"
                    if lang == "ceb" else
                    f"• **{pr['name']}** ({pr['reason']}): PHP {pr['current_price']:.2f} → **PHP {pr['promo_price']:.2f}** "
                    f"(-{pr['discount_pct']}%, profit still PHP {pr['profit_per_unit']:.2f}/unit)"
                )

        if declining:
            names = ", ".join(f"{d['name']} ({d['trend_pct']:+.0f}%)" for d in declining[:4])
            lines.append(f"\n**3. Capital Reallocation:** Hold ordering declining/slow items ({names}) and shift budget to your top fast-moving sellers.")
        else:
            lines.append("\n**3. Keep Shelf Fresh:** Focus restock capital on fast-moving items with <= 5 days stock runway.")

        return {"answer": "\n".join(lines), "intent": "bundle_recovery", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 3. Seasonal / Next-Month / Holiday Product Prediction
    if intent == "seasonal_forecast":
        target_m = _extract_target_month(question)
        sf = bundle.get("seasonal")
        if target_m and (not sf or sf.get("target_month") != target_m):
            sf = compute_seasonal_store_forecast(bundle.get("active_products") or [], fsn, target_month=target_m)
        occ = (sf or {}).get("occasion") or {}
        existing_prods = [p for p in (sf or {}).get("products") or [] if p.get("in_inventory", True) and p["expected_units"] > 0][:5]
        new_ideas = ((sf or {}).get("new_suggestions") or [])[:4]
        sm = (sf or {}).get("summary") or {}

        if lang == "ceb":
            lines = [
                f"**{occ.get('month_name')} Forecast — {occ.get('occasion_name')}:** {occ.get('summary_ceb', '')}",
                f"Projected Store Demand: **{sm.get('total_expected_units', 0):,.0f} units** (Est. Revenue **PHP {sm.get('total_expected_revenue', 0):,.2f}**, Capital Needed **PHP {sm.get('total_capital_needed', 0):,.2f}**)\n",
                "**Current Store Items nga Unahon og Restock:**",
            ]
        elif lang == "tl":
            lines = [
                f"**{occ.get('month_name')} Forecast — {occ.get('occasion_name')}:** {occ.get('summary_tl', '')}",
                f"Projected Store Demand: **{sm.get('total_expected_units', 0):,.0f} units** (Est. Revenue **PHP {sm.get('total_expected_revenue', 0):,.2f}**, Puhunan **PHP {sm.get('total_capital_needed', 0):,.2f}**)\n",
                "**Current Store Items na Dapat I-restock:**",
            ]
        else:
            lines = [
                f"**{occ.get('month_name')} Forecast — {occ.get('occasion_name')}:** {occ.get('summary_en', '')}",
                f"Projected Store Demand: **{sm.get('total_expected_units', 0):,.0f} units** (Est. Revenue **PHP {sm.get('total_expected_revenue', 0):,.2f}**, Restock Capital **PHP {sm.get('total_capital_needed', 0):,.2f}**)\n",
                "**Current Store Items to Restock:**",
            ]

        for idx, p in enumerate(existing_prods, 1):
            lift = f" (+{p['seasonal_lift_pct']}%)" if p["seasonal_lift_pct"] > 0 else ""
            lines.append(
                f"{idx}. **{p['name']}** [{p['category']}{lift}] — est. **{p['expected_units']:.0f} units** "
                f"(PHP {p['expected_revenue']:,.2f}), stock {p['stock']}, order **{p['suggested_order']}**"
            )

        if new_ideas:
            idea_hdr = (
                "\n**Suggested New Products (Wala Pa sa Imong Inventory):**"
                if lang == "ceb" else
                "\n**Suggested New Products (Wala Pa sa Inventory Mo):**"
                if lang == "tl" else
                "\n**Suggested New Products to Add (Not Yet in Inventory):**"
            )
            lines.append(idea_hdr)
            for idx, n in enumerate(new_ideas, 1):
                lines.append(
                    f"{idx}. **{n['name']}** [{n['category']}] — est. **{n['expected_units']:.0f} units** "
                    f"(Buy PHP {n['suggested_cost']:.2f} → Sell PHP {n['suggested_price']:.2f}) · *{n['reason']}*"
                )
        return {"answer": "\n".join(lines), "intent": "seasonal_forecast", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 4. Fast vs Slow Parameters (Research Basis)
    if intent == "fast_vs_slow_params":
        counts = fsn.get("counts") or {}
        med = fsn.get("store_median_daily", 0.0)
        lines = [
            "**FSN Inventory Classification Parameters (Research Basis):**",
            f"Gi-base ang classification sa **30-day Sell-Through Rate (`STR = Sold / (Sold + Stock)`), Days of Inventory on Hand (`DOH = Stock / Avg Daily Sales`),** ug store median velocity (**{med:.2f} units/day**):",
            "",
            f"• **Fast-Moving ({counts.get('fast', 0)} items):** `STR >= 50%`, OR `DOH <= 10 days`, OR velocity `>= 1.25x` store median.",
            f"• **Normal ({counts.get('normal', 0)} items):** `STR 20%–49%` and `DOH 11–30 days`.",
            f"• **Slow-Moving ({counts.get('slow', 0)} items):** `STR < 20%`, OR `DOH > 30 days`, OR velocity `< 0.50x` store median.",
            f"• **Non-Moving ({counts.get('non_moving', 0)} items):** `0 units sold` sa last 30 days samtang naay stock.",
        ]
        return {"answer": "\n".join(lines), "intent": "fast_vs_slow_params", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 5. Slow-moving & non-moving product list
    if intent == "slow_moving":
        slow_list = sorted(
            [i for i in items if i["fsn"] in ("slow", "non_moving") or i["is_declining"]],
            key=lambda x: (0 if x["fsn"] == "non_moving" else 1, x["units_30d"]),
        )
        if not slow_list:
            msg = "Maayo ang dagan! Walay slow-moving o non-moving items karon sa imong tindahan." if lang == "ceb" else "All active products have healthy movement right now."
            return {"answer": msg, "intent": "slow_moving", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        hdr = "**Mga Slow-Moving, Non-Moving, ug Declining Products (last 30 days):**" if lang == "ceb" else "**Slow-Moving, Non-Moving, and Declining Products (last 30 days):**"
        lines = [hdr]
        for i in slow_list[:8]:
            doh_txt = f"{i['days_on_hand']}d on hand" if i["days_on_hand"] is not None else "no recent sales"
            lines.append(
                f"• **{i['name']}** [*_{i['fsn_label']}_*] — {i['units_30d']} sold (STR {i['sell_through_pct']}%, {doh_txt}, stock {i['stock']}, trend {i['trend_pct']:+.0f}%)"
            )
        lines.append("\nTip: Pangutan-a ko og *'Unsay ipares sa slow-moving products?'* para makakita og combo bundle pricing!")
        return {"answer": "\n".join(lines), "intent": "slow_moving", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 6. Product lookup if user specifically asked about a product name (not flavor)
    if matched_prods and intent not in ("restock_priority", "top_sellers", "anomalies", "expiration_discount"):
        lines = ["**Store Product Lookup (Live Inventory & 30d Velocity):**"]
        for p in matched_prods[:5]:
            exp_txt = f", exp {p['expiration_date']}" if p.get("expiration_date") else ""
            lines.append(
                f"• **{p['name']}** [{p['category']}]: Stock **{p['stock']}**, Sell **PHP {p['sell_price']:.2f}** (Cost PHP {p['cost_price']:.2f}), "
                f"Sold 30d: **{p['units_30d']} units** (*{p['fsn_label']}*, STR {p['sell_through_pct']}%, trend {p['trend_pct']:+.0f}%{exp_txt})"
            )
        return {"answer": "\n".join(lines), "intent": "product_lookup", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 7. Standard store intents (restock, top sellers, expiration, anomalies, sales summary, logs, help)
    if intent == "expiration_discount":
        inv = extra.get("inventory") or {}
        expired = inv.get("expired") or []
        soon = inv.get("almost_expired") or []
        edits = (extra.get("movements") or {}).get("price_edits") or []
        lines = [f"**Expiration & Discount Status ({len(expired)} expired, {len(soon)} within 14 days):**"]
        for e in expired[:5]:
            lines.append(f"• **EXPIRED — {e['name']}**: stock {e['stock']}, sell PHP {e['sell_price']:.2f}, exp {e['expiration_date']}")
        for s in soon[:6]:
            lines.append(f"• **Almost Expired — {s['name']}**: stock {s['stock']}, sell PHP {s['sell_price']:.2f}, exp {s['expiration_date']} ({s['days_left']}d left)")
        if edits:
            lines.append("\n**Recent Price / Discount Updates:**")
            for ed in edits[:5]:
                lines.append(f"• **{ed['product_name']}** ({ed['log_date']}): {ed['note']}")
        if not expired and not soon and not edits:
            lines.append("• Walay expired o hapit ma-expire nga items karon (14-day window).")
        return {"answer": "\n".join(lines), "intent": "expiration_discount", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    if intent == "anomalies":
        alerts = snap.get("recent_alerts") or []
        if not alerts:
            msg = "Walay unverified anomaly alerts karon." if lang == "ceb" else "No active anomaly alerts right now."
            return {"answer": msg, "intent": "anomalies", "confidence": confidence, "suggestions": _default_suggestions(lang)}
        lines = [f"**Detected Anomaly Alerts ({snap.get('unverified_alerts', 0)} unverified):**"]
        for a in alerts[:6]:
            lines.append(f"• **{a.get('product_name') or 'Product'}** ({a['alert_date']}, {a['severity']}): {a['message']}")
        return {"answer": "\n".join(lines), "intent": "anomalies", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    if intent == "top_sellers":
        top = snap.get("top_products") or []
        if not top:
            return {"answer": "No sales recorded in the last 30 days yet.", "intent": "top_sellers", "confidence": confidence, "suggestions": _default_suggestions(lang)}
        lines = ["**Top Fast-Selling Products (Last 30 Days):**"]
        for idx, t in enumerate(top[:5], 1):
            lines.append(f"{idx}. **{t['name']}** — {t['units']} units (PHP {float(t['revenue']):,.2f})")
        return {"answer": "\n".join(lines), "intent": "top_sellers", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    if intent == "stock_losses":
        mov = extra.get("movements") or {}
        lines = [
            f"**Inventory Movement & Shrinkage Losses (Last 30 Days):**",
            f"• Stock In: **{mov.get('stock_in_units', 0)} units** ({mov.get('stock_in_events', 0)} deliveries)",
            f"• Stock Out: **{mov.get('stock_out_units', 0)} units** ({mov.get('stock_out_events', 0)} deductions, est. cost loss **PHP {mov.get('est_loss', 0):,.2f}**)",
        ]
        for r in (mov.get("loss_by_reason") or [])[:5]:
            lines.append(f"  - {r['reason']}: {r['units']} units (PHP {r['est_loss']:,.2f})")
        return {"answer": "\n".join(lines), "intent": "stock_losses", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    if intent == "sales_summary":
        prof = extra.get("profit") or {}
        t = snap["today"]
        w = snap["week"]
        lines = [
            "**Sales, Cost & Profit Summary:**",
            f"• **Today:** PHP {float(t['revenue']):,.2f} ({t['units']} units, {t['transactions']} transactions)",
            f"• **Last 7 days:** PHP {float(w['revenue']):,.2f} ({w['units']} units)",
            f"• **Last 30 days:** Revenue **PHP {prof.get('month_revenue', 0):,.2f}**, COGS **PHP {prof.get('month_cost', 0):,.2f}**, Est. Profit **PHP {prof.get('month_profit', 0):,.2f}** (**{prof.get('margin_pct', 0):.1f}%** margin)",
        ]
        return {"answer": "\n".join(lines), "intent": "sales_summary", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    if intent == "help_capabilities":
        lines = [
            "**SariSense ML Assistant (100% Data-Driven, Non-Generative):**",
            "Makapangutana ka in **Cebuano, Tagalog, or English** bahin sa:",
            "• **Restock & Budget:** *'Unsa akong paliton?'* / *'Which items are critical?'*",
            "• **Slow-Moving & Decline Recovery:** *'Unsay ipares sa slow-moving?'* / *'Unsaon pag-grow balik after decline?'*",
            "• **Customer Favorites / Flavors:** *'Unsa ang pinaka lami nga flavor sa Piattos?'*",
            "• **Seasonal & Next-Month Products:** *'Unsay need sa Pasko / Halloween / sunod buwan?'*",
            "• **FSN Parameters & Profit:** *'Unsa ang parameters sa fast vs slow?'* / *'Pila ang profit margin?'*",
        ]
        return {"answer": "\n".join(lines), "intent": "help_capabilities", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # Default: restock_priority
    urgent = [i for i in restock7["items"] if i["urgency"] in ("critical", "high") or i["suggested_quantity"] > 0][:7]
    if not urgent:
        return {
            "answer": "Maayo ang imong inventory karon — walay critical o urgent restock items.",
            "intent": "restock_priority",
            "confidence": confidence,
            "suggestions": _default_suggestions(lang),
        }
    lines = [
        f"**Priority Restock List ({restock7['summary']['critical_count']} critical, {restock7['summary']['high_count']} high):**"
    ]
    for it in urgent:
        days_t = f"{it['days_until_stockout']}d left" if it["days_until_stockout"] is not None else "no sales"
        lines.append(
            f"• **{it['name']}** (*{it['urgency']}*): stock {it['stock']} ({days_t}) → order **{it['suggested_quantity']}** (PHP {it['capital_needed']:,.2f})"
        )
    lines.append(
        f"\n**Total Capital Needed:** PHP {restock7['summary']['total_capital']:,.2f} (7d) · PHP {restock30['total_capital']:,.2f} (30d)"
    )
    return {"answer": "\n".join(lines), "intent": "restock_priority", "confidence": confidence, "suggestions": _default_suggestions(lang)}
