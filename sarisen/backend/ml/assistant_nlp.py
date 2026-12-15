"""
SariSense Non-Generative Conversational Analytics Assistant.

Uses TF-IDF Vectorization + Cosine Similarity (scikit-learn) trained on
PostgreSQL `assistant_intents` plus live PostgreSQL store metrics,
FSN classification, Co-Purchase Bundling, and Dataset-Backed Seasonal Forecasting.

100% Non-Generative: never invents text or uses external LLMs.
Strictly replies in the language of the prompt (Cebuano, Tagalog, or English),
falling back to the store's language preference only when ambiguous.
"""
import re
import threading

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from db import db_cursor
from ml.analytics import compute_seasonal_store_forecast

_nlp_lock = threading.Lock()
_nlp_model = None

_LANG_WORDS = {
    "ceb": {
        "unsa", "unsay", "akong", "paliton", "sunod", "semana", "karon", "halin", "pila", "asa",
        "ngano", "kanus", "kanusa", "maayo", "hinay", "kusog", "gamay", "dako", "puhunan", "kita",
        "ginansya", "tindahan", "produkto", "duol", "hapit", "mahurot", "maexpire", "ipares", "lami",
        "mosaka", "niubos", "buwan", "pasko", "kalag", "kinahanglan", "adlaw", "tagpila", "nahibilin",
        "walay", "naay", "mga", "ug", "og", "ba", "ko", "nako", "para", "giunsa", "mahalin", "kini",
        "katong", "gusto", "nindot", "paborito", "baligya",
    },
    "tl": {
        "ano", "anong", "alin", "aling", "magkano", "saan", "bakit", "kailan", "paano", "benta",
        "kita", "puhunan", "bilhin", "bibilhin", "susunod", "linggo", "buwan", "malapit", "paubos",
        "mabenta", "mabagal", "mabilis", "ipares", "pares", "lasa", "masarap", "pinakamasarap",
        "tumaas", "bumaba", "tindahan", "produkto", "nakaraang", "araw", "ngayon", "lugi", "may",
        "meron", "wala", "kailangan", "natitira", "presyo", "paborito", "pwede", "kung", "natin",
        "ko", "ng", "mga", "ba", "sa", "na", "yung", "iyan",
    },
    "en": {
        "what", "which", "how", "when", "where", "why", "show", "tell", "list", "give", "what's",
        "should", "restock", "buy", "order", "critical", "urgent", "capital", "budget", "profit",
        "margin", "revenue", "sales", "today", "week", "month", "stock", "left", "days", "slow",
        "fast", "moving", "non", "decline", "drop", "grow", "recover", "bundle", "pair", "flavor",
        "best", "top", "sellers", "next", "christmas", "halloween", "expire", "expiring", "discount",
        "alerts", "anomaly", "anomalies", "losses", "loss", "help", "can", "you", "my", "store",
    },
}

_STOP_TOKENS = {
    "unsa", "unsay", "akong", "nga", "ang", "sa", "mga", "pinaka", "lami", "flavor",
    "flavors", "ano", "anong", "alin", "aling", "masarap", "pinakamasarap", "what", "which",
    "best", "taste", "tasting", "favorite", "popular", "product", "products", "produkto",
    "item", "items", "ipares", "pares", "pair", "bundle", "with", "para", "for", "the",
    "and", "or", "ng", "na", "ba", "ko", "mo", "ni", "kay", "ug", "og", "pila", "how",
    "much", "many", "left", "show", "tell", "me", "about", "status", "stock", "stocks",
    "price", "halin", "benta", "sales", "slow", "fast", "moving", "low", "discount",
    "discounted", "expire", "expired", "expiring", "almost", "near", "presyo", "cost",
    "sell", "mas", "gusto", "nindot", "tagpila", "magkano", "forecast", "predict",
    "prediction", "restock", "buy", "order", "semana", "week", "next", "sunod", "susunod",
    "palit", "paliton", "bilhin", "kabouk", "ilan", "tanan", "lahat", "total", "value",
}

_DOMAIN_TERMS = {
    "store", "tindahan", "sari", "sarisense", "product", "products", "produkto", "paninda",
    "item", "items", "stock", "stocks", "inventory", "imbentaryo", "price", "presyo",
    "tagpila", "magkano", "halin", "benta", "sales", "revenue", "kita", "ginansya", "profit",
    "margin", "puhunan", "capital", "budget", "cost", "cogs", "restock", "reorder", "order",
    "palit", "paliton", "bilhin", "bibilhin", "forecast", "predict", "prediction", "prediksyon",
    "suggest", "suggested", "suggestion", "suggestions", "sugyot", "mungkahi", "idea", "ideas",
    "combo", "combos", "bundle", "bundles", "ipares", "pares", "promo", "promos", "discount",
    "discounted", "diskwento", "expire", "expired", "expiring", "expiry", "anomaly", "anomalies",
    "alert", "alerts", "alerto", "loss", "losses", "alkansi", "lugi", "shrinkage", "log", "logs",
    "fast", "slow", "kusog", "hinay", "mabilis", "mabagal", "flavor", "flavors", "variant",
    "variants", "lami", "masarap", "category", "categories", "kategorya", "nahutdan", "paubos",
    "runway", "decline", "recover", "recovery", "bawi", "makabawi", "grow", "fsn", "sell-through",
    "str", "doh", "christmas", "pasko", "halloween", "undas", "fiesta", "semana santa",
    "valuation", "turnover", "top selling", "best seller", "best-seller", "out of stock",
}

_GREETING_RE = re.compile(
    r"^\s*(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening)|maayong\s+(?:buntag|hapon|gabii|adlaw)|kumusta|kamusta|help|tabang|tulong)[!?. ]*$",
    re.IGNORECASE,
)

_OCCASION_KEYWORDS = {
    12: ("christmas", "pasko", "noche buena", "december", "disyembre"),
    10: ("halloween", "undas", "kalag", "october", "oktubre", "trick or treat"),
    11: ("november", "nobyembre", "all saints"),
    1: ("new year", "bag-ong tuig", "bagong taon", "january", "enero"),
    2: ("valentine", "february", "pebrero"),
    3: ("march", "marso"),
    4: ("summer", "holy week", "semana santa", "april", "abril", "init"),
    5: ("fiesta", "piyesta", "may", "mayo"),
    6: ("school", "pasukan", "ting-eskwela", "eskwela", "june", "hunyo", "baon"),
    7: ("rainy", "ulan", "uwan", "tag-ulan", "ting-uwan", "july", "hulyo"),
    8: ("august", "agosto"),
    9: ("ber month", "ber-month", "september", "setyembre"),
}

_FSN_LOCAL = {
    "ceb": {
        "fast": "Kusog Mahalin",
        "normal": "Normal",
        "slow": "Hinay Mahalin",
        "non_moving": "Walay Halin",
    },
    "tl": {
        "fast": "Mabilis Mabenta",
        "normal": "Normal",
        "slow": "Mabagal Mabenta",
        "non_moving": "Walang Benta",
    },
    "en": {
        "fast": "Fast-Moving",
        "normal": "Normal",
        "slow": "Slow-Moving",
        "non_moving": "Non-Moving",
    },
}

_URGENCY_LOCAL = {
    "ceb": {"critical": "kritikal", "high": "taas", "medium": "tunga-tunga", "low": "ubos"},
    "tl": {"critical": "kritikal", "high": "mataas", "medium": "katamtaman", "low": "mababa"},
    "en": {"critical": "critical", "high": "high", "medium": "medium", "low": "low"},
}


def _fsn_text(fsn_key: str, lang: str) -> str:
    return (_FSN_LOCAL.get(lang) or _FSN_LOCAL["en"]).get(fsn_key, fsn_key or "")


def _urg_text(urg: str, lang: str) -> str:
    return (_URGENCY_LOCAL.get(lang) or _URGENCY_LOCAL["en"]).get(urg, urg or "")


def _fmt_days(val, lang: str, stock: int | float | None = None) -> str:
    if stock is not None and int(round(float(stock))) <= 0:
        return "hurot na" if lang == "ceb" else ("ubos na" if lang == "tl" else "out of stock")
    if val is None:
        return "walay bag-ong halin" if lang == "ceb" else ("walang kamakailang benta" if lang == "tl" else "no recent sales")
    d = max(0, int(round(float(val))))
    if lang == "ceb":
        return f"{d} ka adlaw" if d != 1 else "1 ka adlaw"
    if lang == "tl":
        return f"{d} araw"
    return f"{d} day" if d == 1 else f"{d} days"


def detect_language(question: str, default_lang: str = "en") -> str:
    """Strictly match prompt language; only fall back to store language if ambiguous."""
    tokens = set(re.findall(r"[a-zA-Z']+", (question or "").lower()))
    # Distinct strong markers break ties cleanly when shared words like 'ko', 'mga', 'sa' appear.
    ceb_strong = {
        "unsa", "unsay", "unsaon", "akong", "paliton", "giunsa", "pila", "halin", "hinay",
        "kusog", "ipares", "lami", "sunod", "buwan", "semana", "adlaw", "tagpila", "mahalin",
        "niubos", "mosaka", "maexpire", "nahibilin", "ug", "og", "nga", "ngano", "kanusa",
        "kanus", "karon", "baligya", "gamiton", "katong", "nahitabo", "makatabang",
    }
    tl_strong = {
        "ano", "anong", "alin", "aling", "bilhin", "bibilhin", "paano", "magkano", "benta",
        "mabagal", "mabilis", "masarap", "pinakamasarap", "susunod", "araw", "linggo", "buwan",
        "paubos", "tumaas", "bumaba", "bumababa", "natitira", "kailangan", "ipares", "ng",
        "bakit", "kailan", "ngayon", "makabawi", "magkano", "pinakamabili", "maubos",
    }

    ceb_strong_hits = len(tokens & ceb_strong)
    tl_strong_hits = len(tokens & tl_strong)
    if ceb_strong_hits > tl_strong_hits and ceb_strong_hits >= 1:
        return "ceb"
    if tl_strong_hits > ceb_strong_hits and tl_strong_hits >= 1:
        return "tl"

    ceb_hits = len(tokens & _LANG_WORDS["ceb"])
    tl_hits = len(tokens & _LANG_WORDS["tl"])
    en_hits = len(tokens & _LANG_WORDS["en"])

    if ceb_hits > tl_hits and ceb_hits > en_hits and ceb_hits >= 1:
        return "ceb"
    if tl_hits > ceb_hits and tl_hits > en_hits and tl_hits >= 1:
        return "tl"
    if en_hits > ceb_hits and en_hits > tl_hits and en_hits >= 1:
        return "en"

    return default_lang if default_lang in ("en", "tl", "ceb") else "en"


def _load_nlp():
    """Train/fit dual Word + Char TF-IDF models from PostgreSQL `assistant_intents`."""
    global _nlp_model
    with _nlp_lock:
        if _nlp_model is not None:
            return _nlp_model

        with db_cursor() as cur:
            cur.execute(
                """
                select intent, phrase
                from assistant_intents
                where is_active = true
                order by id
                """
            )
            rows = cur.fetchall()

        if not rows:
            raise RuntimeError(
                "PostgreSQL table `assistant_intents` is empty. Run schema.sql and seed assistant_intents."
            )

        texts = [str(r["phrase"]) for r in rows]
        intents = [str(r["intent"]) for r in rows]

        word_vec = TfidfVectorizer(
            ngram_range=(1, 2), lowercase=True, sublinear_tf=True
        )
        char_vec = TfidfVectorizer(
            analyzer="char_wb", ngram_range=(3, 5), lowercase=True, sublinear_tf=True
        )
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


_FUTURE_PERIOD_RE = re.compile(
    r"\b(?:next|sunod|susunod|upcoming|forecast|restock\s+for)\s+\d+\s*(?:d|day|days|adlaw|araw|week|weeks|semana|linggo|month|months|buwan)\b",
    re.IGNORECASE,
)
_DAYS_PERIOD_RE = re.compile(
    r"\b(\d{1,3})\s*(?:d\b|days?\b|ka\s+adlaw\b|adlaw\b|araw\b)",
    re.IGNORECASE,
)
_WEEKS_PERIOD_RE = re.compile(
    r"\b(\d{1,2})\s*(?:weeks?\b|ka\s+semana\b|semana\b|linggo\b)",
    re.IGNORECASE,
)
_MONTHS_PERIOD_RE = re.compile(
    r"\b(\d{1,2})\s*(?:months?\b|ka\s+buwan\b|buwan\b)",
    re.IGNORECASE,
)
_YEARS_PERIOD_RE = re.compile(
    r"\b(\d)\s*(?:years?\b|ka\s+tuig\b|tuig\b|taon\b)",
    re.IGNORECASE,
)


def extract_sales_period(question: str):
    """
    Extract an explicit historical sales period from a user question.
    Returns an int in [1, 365] for N days, 'all' for all-time, or None if unspecified.
    Ignores forward-looking forecast/restock windows (e.g. 'next 7 days').
    """
    q = (question or "").strip().lower()
    if not q or _FUTURE_PERIOD_RE.search(q):
        return None

    if any(k in q for k in ("all time", "all-time", "overall sales", "total sales ever", "tanan nga halin", "lahat ng benta")):
        return "all"

    m = _DAYS_PERIOD_RE.search(q)
    if m:
        n = int(m.group(1))
        if 1 <= n <= 365:
            return n

    m = _WEEKS_PERIOD_RE.search(q)
    if m:
        n = int(m.group(1)) * 7
        if 1 <= n <= 365:
            return n

    m = _MONTHS_PERIOD_RE.search(q)
    if m:
        n = min(365, int(m.group(1)) * 30)
        if 1 <= n <= 365:
            return n

    m = _YEARS_PERIOD_RE.search(q)
    if m:
        return 365

    return None


_COUNT_BEFORE_UNIT_RE = re.compile(
    r"(?<![.\-\d])(\d{1,2})\s*(?:kabouk|kabuok|ka\s*buok|piraso|pcs\b|items?\b|products?\b|produkto\b|paninda\b|suggestions?\b|sugyot\b|mungkahi\b|combos?\b|promos?\b|pagkaon\b|foods?\b|snacks?\b|beverages?\b)",
    re.IGNORECASE,
)
_COUNT_AFTER_VERB_RE = re.compile(
    r"\b(?:top|give\s+me|show\s+me|list|hatagi\s+ko(?:\s+og|\s+ug)?|tagai\s+ko(?:\s+og|\s+ug)?|bigyan\s+mo\s+ako(?:\s+ng)?|mga)\s+(\d{1,2})(?![.\-\d])\b(?!\s*(?:d\b|days?\b|ka\s+adlaw|adlaw|araw|weeks?|semana|linggo|months?|buwan|years?|tuig|taon|ml\b|g\b|kg\b|l\b|php|pesos?|%))",
    re.IGNORECASE,
)


def extract_requested_count(question: str, max_cap: int = 25) -> int | None:
    """Extract an explicit list count requested by the user (e.g. '20 kabouk', 'top 10'), clamped to [1, max_cap]."""
    q = (question or "").strip().lower()
    if not q:
        return None
    for pat in (_COUNT_BEFORE_UNIT_RE, _COUNT_AFTER_VERB_RE):
        m = pat.search(q)
        if m:
            n = int(m.group(1))
            if 1 <= n <= max_cap:
                return n
            if n > max_cap:
                return max_cap
    return None


def _has_domain_signal(q: str, matched_prods: list | None = None) -> bool:
    if matched_prods:
        return True
    words = set(re.findall(r"[a-z0-9-]+", q))
    if words & _DOMAIN_TERMS:
        return True
    return any(term in q for term in ("out of stock", "top selling", "best seller", "new idea", "new product", "pila kabouk", "how many"))


def classify_intent(question: str, matched_prods: list | None = None) -> tuple[str, float]:
    """Classify user query into an analytics intent using TF-IDF + strict domain grounding."""
    q = (question or "").strip().lower()
    if not q or _GREETING_RE.match(q):
        return "help_capabilities", 0.99

    # 1. Explicit help requests
    if any(k in q for k in ("what can you", "what questions", "unsa akong pwede ipangutana", "ano ang pwede kong itanong", "unsay matabang")):
        return "help_capabilities", 0.98

    # 2. Flavor / variant comparisons
    if any(k in q for k in ("flavor", "lami", "masarap", "pinakamasarap", "variant", "kalasa")):
        return "flavor_preference", 0.99

    # 3. FSN research parameters
    if any(k in q for k in ("parameter", "formula", "basehan", "basis", "fsn", "paano malalaman", "giunsa pag determine", "fast vs slow")):
        return "fast_vs_slow_params", 0.98

    # 4. Expiring / discount status (kept ahead of seasonal & slow_moving)
    if any(k in q for k in ("expire", "expired", "expiring", "ma-expire", "ma expire", "expiry")):
        if not any(loss_w in q for loss_w in ("alkansi", "lugi", "shrinkage", "stock out", "stock-out", "losses", "loss")):
            return "expiration_discount", 0.97

    # 5. Dynamic New Product Suggestions (not yet in store)
    if any(k in q for k in (
        "new product", "new products", "bag-ong produkto", "bag ong produkto",
        "bag ong paninda", "bag-ong paninda", "bagong produkto", "bagong paninda",
        "new idea", "new ideas", "wala pa sa", "not yet in", "not in inventory",
        "idugang", "idagdag", "add product",
    )):
        return "new_suggestions", 0.97

    # 6. Seasonal / holiday forecasts
    if any(k in q for k in ("pasko", "christmas", "halloween", "undas", "summer", "next month", "sunod buwan", "sunod na buwan", "susunod na buwan", "okasyon", "occasion")):
        return "seasonal_forecast", 0.97

    # 7. Active promos, combos & decline recovery
    if any(k in q for k in ("ipares", "pares", "bundle", "combo", "promo", "promos", "diskwento", "discount", "decline", "bumaba", "niubos", "grow", "recover", "bawi", "makabawi")):
        return "bundle_recovery", 0.97

    # 8. Historical sales / revenue queries with explicit timeframe (e.g. 90 days, all time)
    req_period = extract_sales_period(q)
    if req_period is not None:
        has_sales_word = any(k in q for k in (
            "halin", "benta", "sales", "revenue", "profit", "ginansya", "kita", "income", "history"))
        has_restock_word = any(k in q for k in (
            "restock", "paliton", "bilhin", "bibilhin", "order", "forecast", "predict"))
        if has_sales_word and not has_restock_word:
            return "sales_summary", 0.97

    # 9. Store-wide Inventory counts, categories, valuation & out-of-stock
    is_inv_count_q = any(k in q for k in (
        "kabouk", "pila tanan", "how many product", "how many item", "how many stock",
        "ilan lahat", "ilang produkto", "total product", "total item", "total inventory",
        "inventory value", "stock value", "categories", "category", "kategorya",
        "out of stock", "nahutdan", "walay stock", "walang stock",
    ))
    if is_inv_count_q and not matched_prods:
        return "inventory_summary", 0.96

    # 10. Specific product lookup (price, stock, profit, 7d/30d forecast for named item)
    if matched_prods and len(matched_prods) <= 4:
        is_store_aggregate = any(k in q for k in ("top sell", "best sell", "pinakakusog",
                                 "pinakamabenta", "alert", "anomal", "slow moving", "slow-moving"))
        if not is_store_aggregate:
            return "product_lookup", 0.96

    m = _load_nlp()
    q_w = m["word_vec"].transform([q])
    q_c = m["char_vec"].transform([q])
    sim = 0.65 * cosine_similarity(q_w, m["X_word"]).ravel() + \
        0.35 * cosine_similarity(q_c, m["X_char"]).ravel()

    best_idx = int(np.argmax(sim))
    best_score = round(float(sim[best_idx]), 3)
    in_domain = _has_domain_signal(q, matched_prods)
    if (not in_domain and best_score < 0.42) or best_score < 0.22:
        return "out_of_scope", best_score

    return m["intents"][best_idx], best_score


def _match_products_in_query(question: str, items: list[dict]) -> list[dict]:
    """Find store products referenced by full name or exact whole-word tokens."""
    q_lower = (question or "").lower()
    q_tokens = [t for t in re.findall(
        r"[a-z0-9]+", q_lower) if len(t) >= 3 and t not in _STOP_TOKENS]
    if not q_tokens:
        return []

    matched = []
    for item in items:
        name_l = item["name"].lower()
        name_words = set(re.findall(r"[a-z0-9]+", name_l))
        cat_words = set(re.findall(
            r"[a-z0-9]+", (item.get("category") or "").lower()))
        score = 0
        if re.search(rf"\b{re.escape(name_l)}\b", q_lower):
            score += 12
        for tok in q_tokens:
            if tok in name_words:
                score += 5
            elif len(tok) >= 4 and tok.endswith("s") and tok[:-1] in name_words:
                score += 4
            elif tok in cat_words and len(q_tokens) <= 2:
                score += 1
        if score >= 4:
            matched.append((score, item))

    matched.sort(key=lambda x: (x[0], x[1].get("units_30d", 0)), reverse=True)
    if not matched:
        return []
    top_score = matched[0][0]
    return [item for sc, item in matched if sc >= max(4, top_score - 4)]


def _extract_target_month(question: str) -> int | None:
    q = (question or "").lower()
    for month, keys in _OCCASION_KEYWORDS.items():
        if any(k in q for k in keys):
            return month
    return None


def _default_suggestions(lang: str) -> list[str]:
    if lang == "ceb":
        return [
            "Unsa ang slow-moving ug unsay ipares?",
            "Unsaon pag-grow balik human niubos ang halin?",
            "Unsay produkto nga kinahanglan sa sunod buwan o Pasko?",
            "Unsa ang basehan sa kusog ug hinay mahalin?",
        ]
    if lang == "tl":
        return [
            "Ano ang mabagal mabenta at anong ipapares?",
            "Paano makabawi pagkatapos bumaba ang benta?",
            "Anong produkto ang kailangan sa susunod na buwan o Pasko?",
            "Ano ang basehan ng mabilis at mabagal mabenta?",
        ]
    return [
        "What should I pair with slow-moving items?",
        "How can I grow sales after a decline?",
        "What products are needed next month?",
        "How are fast vs. slow items measured?",
    ]


def answer_question(bundle: dict, question: str, preferred_lang: str = "en") -> dict:
    """
    Generate a factual, non-generative response using TF-IDF intent detection +
    live store data, FSN classification, recovery bundles, and seasonal forecasts.
    Every branch strictly follows the detected prompt language (`ceb`, `tl`, `en`).
    """
    lang = detect_language(question, preferred_lang)

    snap = bundle["snap"]
    extra = bundle.get("extra") or {}
    fsn = bundle.get("fsn") or {}
    recovery = bundle.get("recovery") or {}
    restock7 = bundle["restock_7"]
    restock30 = bundle["restock_30"]["summary"]
    items = fsn.get("items") or []

    matched_prods = _match_products_in_query(question, items)
    intent, confidence = classify_intent(question, matched_prods=matched_prods)
    req_count = extract_requested_count(question)

    # 0. Strict Out-of-Scope Guard (never answer beyond SariSense store data)
    if intent == "out_of_scope":
        msg = (
            "Pasensya, makatubag ra ko sa mga pangutana bahin sa imong tindahan ug datos sulod sa **SariSense** "
            "(inventory, presyo, stocks, halin, ginansya, predictions, alerts, ug recovery promos). Sulayi pangutana gamit ang mga sugyot sa ubos:"
            if lang == "ceb" else
            "Paumanhin, sasagot lang ako sa mga tanong tungkol sa iyong tindahan at datos sa loob ng **SariSense** "
            "(inventory, presyo, stock, benta, kita, predictions, alerts, at recovery promos). Subukan ang mga mungkahi sa ibaba:"
            if lang == "tl" else
            "Sorry, I can only answer questions about your store and data inside **SariSense** "
            "(inventory, prices, stock, sales, profit, forecasts, alerts, and recovery promos). Try asking one of the questions below:"
        )
        return {"answer": msg, "intent": "out_of_scope", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 1. Flavor / Variant preference comparison (purely dynamic from store items)
    if intent == "flavor_preference" or (matched_prods and any(w in question.lower() for w in ("flavor", "lami", "masarap", "pinakamasarap", "best", "prefer", "variant"))):
        pool = matched_prods
        if not pool:
            # Dynamically group multi-variant families or top snack/beverage items in THIS store
            by_prefix: dict[str, list[dict]] = {}
            for it in items:
                words = [w for w in re.findall(
                    r"[a-z0-9]+", it["name"].lower()) if len(w) >= 3]
                if words:
                    by_prefix.setdefault(words[0], []).append(it)
            variant_groups = [g for g in by_prefix.values() if len(g) >= 2]
            if variant_groups:
                variant_groups.sort(key=lambda g: sum(
                    x["units_30d"] for x in g), reverse=True)
                pool = variant_groups[0]
            else:
                pool = [i for i in items if i["category"] in (
                    "Snacks", "Beverages")] or list(items)
        pool_sorted = sorted(pool, key=lambda x: (
            x["units_30d"], x["sell_through_pct"]), reverse=True)[:(req_count or 6)]
        if not pool_sorted:
            ans = (
                "Walay active nga flavors o variants sa imong inventory karon."
                if lang == "ceb" else
                "Walang active na flavors o variants sa iyong inventory ngayon."
                if lang == "tl" else
                "No active flavor variants found in your store inventory."
            )
            return {"answer": ans, "intent": "flavor_preference", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        if lang == "ceb":
            lines = [
                "**Base sa tinuod nga halin sa customers (last 30 days)** — dili makatilaw ang system, pero masukod niini kung unsang flavor ang **pinakagusto ug pinakakusog paliton**:",
                "",
            ]
        elif lang == "tl":
            lines = [
                "**Batay sa totoong benta ng customers (nakaraang 30 araw)** — hindi nakakatikim ang system, pero nasusukat nito kung aling flavor ang **pinakamabili at pinakagusto ng mamimili**:",
                "",
            ]
        else:
            lines = [
                "**Based on real customer purchases (last 30 days)** — the system ranks flavors objectively by **unit demand and sell-through speed**:",
                "",
            ]

        for rank, it in enumerate(pool_sorted, 1):
            fsn_lbl = _fsn_text(it["fsn"], lang)
            if lang == "ceb":
                star = " (Pinakahalin / Top Flavor)" if rank == 1 and it["units_30d"] > 0 else ""
                lines.append(
                    f"{rank}. **{it['name']}**{star} — **{int(it['units_30d'])}** nahalin "
                    f"(nahibilin: {int(it['stock'])}, presyo PHP {it['sell_price']:.2f}, *{fsn_lbl}*)"
                )
            elif lang == "tl":
                star = " (Pinakamabili / Paborito)" if rank == 1 and it["units_30d"] > 0 else ""
                lines.append(
                    f"{rank}. **{it['name']}**{star} — **{int(it['units_30d'])}** nabenta "
                    f"(natitira: {int(it['stock'])}, presyo PHP {it['sell_price']:.2f}, *{fsn_lbl}*)"
                )
            else:
                star = " (Top Customer Choice)" if rank == 1 and it["units_30d"] > 0 else ""
                lines.append(
                    f"{rank}. **{it['name']}**{star} — **{int(it['units_30d'])}** sold "
                    f"(stock: {int(it['stock'])}, price PHP {it['sell_price']:.2f}, *{fsn_lbl}*)"
                )

        if len(pool_sorted) >= 2 and pool_sorted[0]["units_30d"] > pool_sorted[-1]["units_30d"]:
            top, slowest = pool_sorted[0], pool_sorted[-1]
            if lang == "ceb":
                lines.append(
                    f"\n**Tip:** Ibutang sa atubangan ang **{top['name']}** isip best-seller, ug i-bundle ang **{slowest['name']}** ({int(slowest['units_30d'])} ra nahalin) aron mahalin sab."
                )
            elif lang == "tl":
                lines.append(
                    f"\n**Tip:** I-display sa harap ang **{top['name']}** bilang best-seller, at i-bundle ang **{slowest['name']}** ({int(slowest['units_30d'])} lang nabenta) para maubos din."
                )
            else:
                lines.append(
                    f"\n**Tip:** Feature **{top['name']}** up front as your top favorite, and bundle **{slowest['name']}** ({int(slowest['units_30d'])} sold) to speed up turnover."
                )
        return {"answer": "\n".join(lines), "intent": "flavor_preference", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 2. Decline Recovery + Active Promos + Dynamic Combo Bundles
    if intent == "bundle_recovery":
        trend = recovery.get("store_trend") or {}
        bundles = recovery.get("combo_bundles") or []
        promos = recovery.get("clearance_promos") or []
        active_promos = bundle.get("promotions") or []
        prog = recovery.get("recovery_progress") or {}
        rec_cash = float(prog.get("recovered_cash") or 0.0)
        tied = float(recovery.get("tied_up_capital") or 0.0)
        pause_list = recovery.get("pause_items") or []
        is_fast_slow = recovery.get(
            "combo_mode", "fast_plus_slow") == "fast_plus_slow"

        q_l = (question or "").lower()
        asks_active_only = (
            any(k in q_l for k in ("active", "aktibo",
                "currently", "right now", "live"))
            and not any(k in q_l for k in ("suggest", "idea", "recover", "decline", "grow", "bawi", "makabawi"))
        )
        if asks_active_only:
            if lang == "ceb":
                lines = [
                    f"**Mga Aktibong Promo ug Combo Karon:** ({len(active_promos)} aktibo · Nabawi na: **PHP {rec_cash:,.2f}** sa **PHP {tied:,.2f}**)"
                ]
            elif lang == "tl":
                lines = [
                    f"**Mga Aktibong Promo at Combo Ngayon:** ({len(active_promos)} aktibo · Nabawi na: **PHP {rec_cash:,.2f}** mula sa **PHP {tied:,.2f}**)"
                ]
            else:
                lines = [
                    f"**Currently Active Promos & Combos:** ({len(active_promos)} active · Recovered **PHP {rec_cash:,.2f}** of **PHP {tied:,.2f}** tied-up cash)"
                ]
            if active_promos:
                for ap in active_promos[:8]:
                    kind_lbl = "Combo" if ap.get(
                        "promo_type") == "combo" else "Discount"
                    title = (
                        f"{ap.get('primary_name', '')} + {ap.get('secondary_name', '')}"
                        if ap.get("promo_type") == "combo"
                        else (ap.get("primary_name") or "Promo")
                    )
                    lines.append(
                        f"• **[{kind_lbl}] {title}**: PHP {float(ap.get('original_price') or 0):,.2f} → **PHP {float(ap.get('promo_price') or 0):,.2f}** "
                        f"(recovered PHP {float(ap.get('recovered_revenue') or 0):,.2f})"
                    )
            else:
                lines.append(
                    "• Walay naka-activate nga promo o combo karon sa *Record Sales*." if lang == "ceb" else
                    "• Walang naka-activate na promo o combo ngayon sa *Record Sales*." if lang == "tl" else
                    "• No promos or combos are activated in *Record Sales* right now."
                )
                if bundles:
                    b0 = bundles[0]
                    lines.append(
                        f"Tip: Pwede nimo i-activate sa Dashboard ang **{b0['slow_product']} + {b0['anchor_product']}** (**PHP {b0['bundle_price']:.2f}**)."
                        if lang == "ceb" else
                        f"Tip: Pwede mong i-activate sa Dashboard ang **{b0['slow_product']} + {b0['anchor_product']}** (**PHP {b0['bundle_price']:.2f}**)."
                        if lang == "tl" else
                        f"Tip: You can activate **{b0['slow_product']} + {b0['anchor_product']}** (**PHP {b0['bundle_price']:.2f}**) from your Dashboard Recovery Plan."
                    )
            return {"answer": "\n".join(lines), "intent": "bundle_recovery", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        if lang == "ceb":
            lines = [
                f"**Plano sa Pagbawi ug Pagpatubo sa Halin:** "
                f"(7-day trend: **{trend.get('rev_change_pct', 0):+.0f}%**, naay **PHP {tied:,.2f}** nga puhunan nga nakapundo sa stocks · Nabawi na: **PHP {rec_cash:,.2f}**)."
            ]
        elif lang == "tl":
            lines = [
                f"**Plano sa Pagbawi at Pagpapalago ng Benta:** "
                f"(7-day trend: **{trend.get('rev_change_pct', 0):+.0f}%**, may **PHP {tied:,.2f}** na puhunang naka-tengga sa stocks · Nabawi na: **PHP {rec_cash:,.2f}**)."
            ]
        else:
            lines = [
                f"**Sales Decline Recovery & Growth Plan** "
                f"(7-day store trend: **{trend.get('rev_change_pct', 0):+.0f}%**, **PHP {tied:,.2f}** tied up · Recovered so far: **PHP {rec_cash:,.2f}**):"
            ]

        if active_promos:
            lines.append(
                "\n**Mga Aktibong Promo / Combo Karon (Live sa Record Sales):**" if lang == "ceb" else
                "\n**Mga Aktibong Promo / Combo Ngayon (Live sa Record Sales):**" if lang == "tl" else
                "\n**Currently Active Promos & Combos (Live in Record Sales):**"
            )
            for ap in active_promos[:6]:
                kind_lbl = "Combo" if ap.get(
                    "promo_type") == "combo" else "Discount"
                title = (
                    f"{ap.get('primary_name', '')} + {ap.get('secondary_name', '')}"
                    if ap.get("promo_type") == "combo"
                    else (ap.get("primary_name") or "Promo")
                )
                lines.append(
                    f"• **[{kind_lbl}] {title}**: PHP {float(ap.get('original_price') or 0):,.2f} → **PHP {float(ap.get('promo_price') or 0):,.2f}** "
                    f"(recovered PHP {float(ap.get('recovered_revenue') or 0):,.2f})"
                )

        if bundles:
            if is_fast_slow:
                lines.append(
                    "\n**1. Sugyot nga Combo Promos (Ipares ang Kusog + Hinay):**" if lang == "ceb" else
                    "\n**1. Mungkahing Combo Promos (Ipares ang Mabilis + Mabagal):**" if lang == "tl" else
                    "\n**1. Suggested Fast + Slow Combo Bundles:**"
                )
            else:
                lines.append(
                    "\n**1. Sugyot nga Combo Promos (Kusog + Sobra / Hapit Ma-expire):**" if lang == "ceb" else
                    "\n**1. Mungkahing Combo Promos (Mabilis + Labis / Malapit Ma-expire):**" if lang == "tl" else
                    "\n**1. Suggested Combo Promos (Fast + Overstocked / Expiring):**"
                )
            for b in bundles:
                if lang == "ceb":
                    lines.append(
                        f"• Ipares ang **{b['slow_product']}** + **{b['anchor_product']}** ({int(b['anchor_units_30d'])} nahalin) "
                        f"→ **Combo PHP {b['bundle_price']:.2f}** (makadaginot og PHP {b['savings']:.2f}; ginansya gihapon **PHP {b['bundle_profit']:.2f}**)"
                    )
                elif lang == "tl":
                    lines.append(
                        f"• Ipares ang **{b['slow_product']}** + **{b['anchor_product']}** ({int(b['anchor_units_30d'])} nabenta) "
                        f"→ **Combo PHP {b['bundle_price']:.2f}** (tipid PHP {b['savings']:.2f}; kita pa rin **PHP {b['bundle_profit']:.2f}**)"
                    )
                else:
                    lines.append(
                        f"• Pair **{b['slow_product']}** + **{b['anchor_product']}** ({int(b['anchor_units_30d'])} sold) "
                        f"→ **Bundle PHP {b['bundle_price']:.2f}** (save PHP {b['savings']:.2f}; net profit **PHP {b['bundle_profit']:.2f}**)"
                    )

        if promos:
            lines.append(
                "\n**2. Luwas nga Discount Ideas (May Ginansya Gihapon):**" if lang == "ceb" else
                "\n**2. Ligtas na Discount Ideas (May Kita Pa Rin):**" if lang == "tl" else
                "\n**2. Safe Discount Ideas (Always Above Cost):**"
            )
            for pr in promos[:4]:
                if lang == "ceb":
                    lines.append(
                        f"• **{pr['name']}**: PHP {pr['current_price']:.2f} → **PHP {pr['promo_price']:.2f}** "
                        f"(-{pr['discount_pct']}%, ginansya gihapon PHP {pr['profit_per_unit']:.2f} matag usa)"
                    )
                elif lang == "tl":
                    lines.append(
                        f"• **{pr['name']}**: PHP {pr['current_price']:.2f} → **PHP {pr['promo_price']:.2f}** "
                        f"(-{pr['discount_pct']}%, kita pa rin ng PHP {pr['profit_per_unit']:.2f} bawat piraso)"
                    )
                else:
                    lines.append(
                        f"• **{pr['name']}**: PHP {pr['current_price']:.2f} → **PHP {pr['promo_price']:.2f}** "
                        f"(-{pr['discount_pct']}%, profit still PHP {pr['profit_per_unit']:.2f}/pc)"
                    )

        if pause_list:
            names = ", ".join(
                f"{d['name']} ({d['stock']} stock)" for d in pause_list[:4])
            if lang == "ceb":
                lines.append(
                    f"\n**3. Pagbahin sa Puhunan (Ayaw Una Palit):** Ayaw una pag-order og dugang sa sobra o hinay mahalin ({names}); ibalhin ang budget sa imong mga kusog mahalin.")
            elif lang == "tl":
                lines.append(
                    f"\n**3. Paglipat ng Puhunan (Huwag Munang Bumili):** Huwag munang mag-order ng sobra o mabagal mabenta ({names}); ilaan ang budget sa mga pinakamabilis mabenta.")
            else:
                lines.append(
                    f"\n**3. Pause Buying & Reallocate Capital:** Hold reordering slow, overstocked, or expiring items ({names}) and move budget to fast-moving staples.")
        else:
            if lang == "ceb":
                lines.append(
                    "\n**3. Padayon nga Pag-atiman:** Ipokus ang puhunan sa mga fast-moving items nga hapit na mahurot.")
            elif lang == "tl":
                lines.append(
                    "\n**3. Panatilihing Bago ang Paninda:** Ituon ang puhunan sa mga mabilis mabentang items na malapit nang maubos.")
            else:
                lines.append(
                    "\n**3. Keep Shelf Fresh:** Focus restock capital on fast-moving items running low.")

        return {"answer": "\n".join(lines), "intent": "bundle_recovery", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 2B. Suggested New Products (Not Yet in Store)
    if intent == "new_suggestions":
        target_m = _extract_target_month(question)
        sugg_n = req_count or 6
        sf = bundle.get("seasonal")
        if target_m or sugg_n > 8 or not sf:
            sf = compute_seasonal_store_forecast(
                bundle.get("active_products") or [],
                fsn,
                target_month=target_m,
                suggestion_limit=max(8, sugg_n),
            )
        occ = (sf or {}).get("occasion") or {}
        new_ideas = ((sf or {}).get("new_suggestions") or [])[:sugg_n]
        if not new_ideas:
            msg = (
                "Naa na sa imong tindahan ang mga nag-unang seasonal items karon!" if lang == "ceb" else
                "Nasa tindahan mo na ang mga pangunahing seasonal items ngayon!" if lang == "tl" else
                "Your store already carries all top suggested seasonal items!"
            )
            return {"answer": msg, "intent": "new_suggestions", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        if lang == "ceb":
            lines = [
                f"**Mga Sugyot nga Bag-ong Produkto ({len(new_ideas)}) para sa {occ.get('month_name', 'Sunod Buwan')} ({occ.get('occasion_name', '')}) — Wala Pa sa Imong Store:**"]
        elif lang == "tl":
            lines = [
                f"**Mga Mungkahing Bagong Produkto ({len(new_ideas)}) para sa {occ.get('month_name', 'Susunod na Buwan')} ({occ.get('occasion_name', '')}) — Wala Pa sa Tindahan:**"]
        else:
            lines = [
                f"**Suggested New Products ({len(new_ideas)}) for {occ.get('month_name', 'Next Month')} ({occ.get('occasion_name', '')}) — Not Yet in Store:**"]

        for idx, n in enumerate(new_ideas, 1):
            exp_n = int(round(float(n.get("expected_units") or 0)))
            est_rev = float(n.get("expected_revenue") or 0)
            wtb = (
                n.get("when_to_buy_ceb") if lang == "ceb" else
                n.get("when_to_buy_tl") if lang == "tl" else
                n.get("when_to_buy")
            ) or ""
            ds_b = (
                n.get("dataset_basis_ceb") if lang == "ceb" else
                n.get("dataset_basis_tl") if lang == "tl" else
                n.get("dataset_basis")
            ) or ""
            basis_txt = f"{ds_b} · {n['reason']}" if ds_b else n["reason"]
            if lang == "ceb":
                lines.append(
                    f"{idx}. **{n['name']}** [{n['category']}] — est. **{exp_n} pcs/buwan** "
                    f"(Est. Halin PHP {est_rev:,.2f}, Puhunan PHP {n['suggested_cost']:.2f} → Baligya PHP {n['suggested_price']:.2f}) · "
                    f"Kanus-a paliton: **{wtb}** · *{basis_txt}*"
                )
            elif lang == "tl":
                lines.append(
                    f"{idx}. **{n['name']}** [{n['category']}] — est. **{exp_n} pcs/buwan** "
                    f"(Est. Benta PHP {est_rev:,.2f}, Puhunan PHP {n['suggested_cost']:.2f} → Benta PHP {n['suggested_price']:.2f}) · "
                    f"Kailan bilhin: **{wtb}** · *{basis_txt}*"
                )
            else:
                lines.append(
                    f"{idx}. **{n['name']}** [{n['category']}] — est. **{exp_n} pcs/mo** "
                    f"(Est. Sales PHP {est_rev:,.2f}, Buy PHP {n['suggested_cost']:.2f} → Sell PHP {n['suggested_price']:.2f}) · "
                    f"When to buy: **{wtb}** · *{basis_txt}*"
                )
        return {"answer": "\n".join(lines), "intent": "new_suggestions", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 3. Seasonal / Next-Month / Holiday Product Prediction
    if intent == "seasonal_forecast":
        target_m = _extract_target_month(question)
        q_l = (question or "").lower()
        wants_sugg_focus = bool(req_count) and any(k in q_l for k in (
            "suggest", "sugyot", "mungkahi", "hatagi", "tagai", "bigyan", "pagkaon", "food", "new", "bag-o", "bagong"))
        need_limit = max(8, req_count or 8)
        sf = bundle.get("seasonal")
        if target_m or need_limit > 8 or not sf or (target_m and sf.get("target_month") != target_m):
            sf = compute_seasonal_store_forecast(
                bundle.get("active_products") or [],
                fsn,
                target_month=target_m,
                suggestion_limit=need_limit,
            )
        occ = (sf or {}).get("occasion") or {}
        all_existing = [p for p in (sf or {}).get("products") or [] if p.get(
            "in_inventory", True) and p["expected_units"] > 0]
        all_new = (sf or {}).get("new_suggestions") or []
        sm = (sf or {}).get("summary") or {}

        food_only = any(k in q_l for k in ("pagkaon", "food", "foods", "pagkain")) and not any(
            k in q_l for k in ("product", "products", "produkto", "paninda", "item", "items"))
        if food_only:
            food_cats = {"Snacks", "Beverages", "Staples", "Fresh", "Noodles"}
            all_new = sorted(all_new, key=lambda x: (
                x.get("category") in food_cats, x.get("expected_units", 0)), reverse=True)
            all_existing = sorted(all_existing, key=lambda x: (
                x.get("category") in food_cats, x.get("expected_units", 0)), reverse=True)

        if wants_sugg_focus and req_count:
            new_ideas = all_new[:req_count]
            rem = max(0, req_count - len(new_ideas))
            existing_prods = all_existing[:rem] if rem > 0 else all_existing[:3]
        else:
            ex_lim = req_count if req_count else 5
            new_lim = req_count if req_count else 4
            existing_prods = all_existing[:ex_lim]
            new_ideas = all_new[:new_lim]

        tot_u = int(round(float(sm.get("total_expected_units", 0))))
        if lang == "ceb":
            lines = [
                f"**{occ.get('month_name')} Forecast — {occ.get('occasion_name')}:** {occ.get('summary_ceb', '')}",
                f"Gilauman nga Halin sa Tindahan: **{tot_u:,} ka piraso** (Est. Sales **PHP {sm.get('total_expected_revenue', 0):,.2f}**, Puhunan sa Restock **PHP {sm.get('total_capital_needed', 0):,.2f}**)",
            ]
            if not (wants_sugg_focus and len(new_ideas) >= (req_count or 0)):
                lines.append(
                    "\n**Mga Produkto sa Tindahan nga Unahon og Restock:**")
            elif existing_prods:
                top_str = ", ".join(
                    f"{p['name']} ({int(round(p['expected_units']))} pcs)" for p in existing_prods[:3])
                lines.append(f"Top sa Imong Store Karon: {top_str}")
        elif lang == "tl":
            lines = [
                f"**{occ.get('month_name')} Forecast — {occ.get('occasion_name')}:** {occ.get('summary_tl', '')}",
                f"Inaasahang Benta ng Tindahan: **{tot_u:,} piraso** (Est. Benta **PHP {sm.get('total_expected_revenue', 0):,.2f}**, Puhunan **PHP {sm.get('total_capital_needed', 0):,.2f}**)",
            ]
            if not (wants_sugg_focus and len(new_ideas) >= (req_count or 0)):
                lines.append(
                    "\n**Mga Kasalukuyang Produkto na Dapat I-restock:**")
            elif existing_prods:
                top_str = ", ".join(
                    f"{p['name']} ({int(round(p['expected_units']))} pcs)" for p in existing_prods[:3])
                lines.append(f"Pangunahin sa Tindahan Mo: {top_str}")
        else:
            lines = [
                f"**{occ.get('month_name')} Forecast — {occ.get('occasion_name')}:** {occ.get('summary_en', '')}",
                f"Projected Store Demand: **{tot_u:,} pcs** (Est. Sales **PHP {sm.get('total_expected_revenue', 0):,.2f}**, Restock Budget **PHP {sm.get('total_capital_needed', 0):,.2f}**)",
            ]
            if not (wants_sugg_focus and len(new_ideas) >= (req_count or 0)):
                lines.append("\n**Current Store Items to Restock:**")
            elif existing_prods:
                top_str = ", ".join(
                    f"{p['name']} ({int(round(p['expected_units']))} pcs)" for p in existing_prods[:3])
                lines.append(f"Top Current Store Restocks: {top_str}")

        if not (wants_sugg_focus and len(new_ideas) >= (req_count or 0)):
            for idx, p in enumerate(existing_prods, 1):
                exp_u = int(round(float(p["expected_units"])))
                wtb_p = (
                    p.get("when_to_buy_ceb") if lang == "ceb" else
                    p.get("when_to_buy_tl") if lang == "tl" else
                    p.get("when_to_buy")
                ) or ""
                wtb_suffix = f" ({wtb_p})" if wtb_p else ""
                if lang == "ceb":
                    lines.append(
                        f"{idx}. **{p['name']}** — gibanabana **{exp_u} pcs** (PHP {p['expected_revenue']:,.2f}), "
                        f"nahibilin: {int(p['stock'])}, palita: **{int(p['suggested_order'])}**{wtb_suffix}"
                    )
                elif lang == "tl":
                    lines.append(
                        f"{idx}. **{p['name']}** — tinatayang **{exp_u} pcs** (PHP {p['expected_revenue']:,.2f}), "
                        f"natitira: {int(p['stock'])}, bilhin: **{int(p['suggested_order'])}**{wtb_suffix}"
                    )
                else:
                    lines.append(
                        f"{idx}. **{p['name']}** — est. **{exp_u} pcs** (PHP {p['expected_revenue']:,.2f}), "
                        f"on hand: {int(p['stock'])}, order **{int(p['suggested_order'])}**{wtb_suffix}"
                    )

        if new_ideas:
            lines.append(
                f"\n**Sugyot nga Bag-ong Produkto ({len(new_ideas)} — Gikan sa Dataset, Wala Pa sa Imong Inventory):**" if lang == "ceb" else
                f"\n**Mungkahing Bagong Produkto ({len(new_ideas)} — Mula sa Dataset, Wala Pa sa Inventory Mo):**" if lang == "tl" else
                f"\n**Suggested New Products to Add ({len(new_ideas)} — Dataset-Backed, Not Yet in Store):**"
            )
            for idx, n in enumerate(new_ideas, 1):
                exp_n = int(round(float(n["expected_units"])))
                wtb = (
                    n.get("when_to_buy_ceb") if lang == "ceb" else
                    n.get("when_to_buy_tl") if lang == "tl" else
                    n.get("when_to_buy")
                ) or ""
                ds_b = (
                    n.get("dataset_basis_ceb") if lang == "ceb" else
                    n.get("dataset_basis_tl") if lang == "tl" else
                    n.get("dataset_basis")
                ) or ""
                why_line = f"{ds_b} · {n['reason']}" if ds_b else n["reason"]
                if lang == "ceb":
                    lines.append(
                        f"{idx}. **{n['name']}** [{n['category']}] — est. **{exp_n} pcs** "
                        f"(Puhunan PHP {n['suggested_cost']:.2f} → Baligya PHP {n['suggested_price']:.2f}) · "
                        f"Paliton: **{wtb}** · *{why_line}*"
                    )
                elif lang == "tl":
                    lines.append(
                        f"{idx}. **{n['name']}** [{n['category']}] — est. **{exp_n} pcs** "
                        f"(Puhunan PHP {n['suggested_cost']:.2f} → Benta PHP {n['suggested_price']:.2f}) · "
                        f"Bilhin: **{wtb}** · *{why_line}*"
                    )
                else:
                    lines.append(
                        f"{idx}. **{n['name']}** [{n['category']}] — est. **{exp_n} pcs** "
                        f"(Buy PHP {n['suggested_cost']:.2f} → Sell PHP {n['suggested_price']:.2f}) · "
                        f"When: **{wtb}** · *{why_line}*"
                    )
        return {"answer": "\n".join(lines), "intent": "seasonal_forecast", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 4. Fast vs Slow Parameters (Research Basis)
    if intent == "fast_vs_slow_params":
        counts = fsn.get("counts") or {}
        med = max(0, int(round(float(fsn.get("store_median_daily", 0.0)))))
        if lang == "ceb":
            lines = [
                "**Basehan sa FSN Inventory Classification (Research Basis):**",
                f"Gisukod ni gamit ang **30-day Sell-Through Rate (`STR = Nahalin / (Nahalin + Stock)`), Days on Hand (`DOH = Stock / Adlaw-adlaw nga Halin`),** ug store average (~**{med} pcs/adlaw**):",
                "",
                f"• **Kusog Mahalin / Fast-Moving ({counts.get('fast', 0)} items):** `STR >= 50%`, o mahurot sulod sa `<= 10 ka adlaw`, o mas kusog kay sa kasagaran.",
                f"• **Normal ({counts.get('normal', 0)} items):** `STR 20%–49%` ug naa sa `11–30 ka adlaw` ang stock.",
                f"• **Hinay Mahalin / Slow-Moving ({counts.get('slow', 0)} items):** `STR < 20%`, o sobra sa `30 ka adlaw` magpundo ang stock.",
                f"• **Walay Halin / Non-Moving ({counts.get('non_moving', 0)} items):** `0` ang nahalin sa miaging 30 ka adlaw bisan naay stock.",
            ]
        elif lang == "tl":
            lines = [
                "**Batayan ng FSN Inventory Classification (Research Basis):**",
                f"Nakabatay ito sa **30-day Sell-Through Rate (`STR = Nabenta / (Nabenta + Stock)`), Days on Hand (`DOH = Stock / Araw-araw na Benta`),** at average ng tindahan (~**{med} pcs/araw**):",
                "",
                f"• **Mabilis Mabenta / Fast-Moving ({counts.get('fast', 0)} items):** `STR >= 50%`, o mauubos sa `<= 10 araw`, o mas mabilis sa karaniwan.",
                f"• **Normal ({counts.get('normal', 0)} items):** `STR 20%–49%` at tatagal ng `11–30 araw` ang stock.",
                f"• **Mabagal Mabenta / Slow-Moving ({counts.get('slow', 0)} items):** `STR < 20%`, o lampas `30 araw` nang nakatengga ang stock.",
                f"• **Walang Benta / Non-Moving ({counts.get('non_moving', 0)} items):** `0` ang nabenta sa nakaraang 30 araw kahit may stock.",
            ]
        else:
            lines = [
                "**FSN Inventory Classification Parameters (Research Basis):**",
                f"Calculated using **30-day Sell-Through Rate (`STR = Sold / (Sold + Stock)`), Days on Hand (`DOH = Stock / Daily Avg Sales`),** and store median (~**{med} pcs/day**):",
                "",
                f"• **Fast-Moving ({counts.get('fast', 0)} items):** `STR >= 50%`, OR `<= 10 days` stock left, OR `>= 1.25x` store median speed.",
                f"• **Normal ({counts.get('normal', 0)} items):** `STR 20%–49%` and `11–30 days` stock on hand.",
                f"• **Slow-Moving ({counts.get('slow', 0)} items):** `STR < 20%`, OR `> 30 days` on shelf, OR `< 0.50x` store median speed.",
                f"• **Non-Moving ({counts.get('non_moving', 0)} items):** `0 sold` in the last 30 days while still in stock.",
            ]
        return {"answer": "\n".join(lines), "intent": "fast_vs_slow_params", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 5. Slow-moving & non-moving product list
    if intent == "slow_moving":
        slow_list = sorted(
            [i for i in items if i["fsn"] in (
                "slow", "non_moving") or i["is_declining"]],
            key=lambda x: (0 if x["fsn"] ==
                           "non_moving" else 1, x["units_30d"]),
        )
        if not slow_list:
            msg = (
                "Maayo ang dagan! Walay hinay o walay-halin nga items karon sa imong tindahan."
                if lang == "ceb" else
                "Maganda ang benta! Walang mabagal o walang-bentang items ngayon sa tindahan mo."
                if lang == "tl" else
                "Everything is moving well right now — no slow or non-moving items."
            )
            return {"answer": msg, "intent": "slow_moving", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        lines = [
            "**Mga Hinay Mahalin, Walay Halin, ug Niubos ang Benta (30 ka adlaw):**" if lang == "ceb" else
            "**Mga Mabagal Mabenta, Walang Benta, at Bumababa ang Kita (30 araw):**" if lang == "tl" else
            "**Slow-Moving, Non-Moving, and Declining Items (Last 30 Days):**"
        ]
        for i in slow_list[:(req_count or 8)]:
            has_doh = i.get("days_on_hand") is not None
            doh_txt = _fmt_days(i["days_on_hand"], lang)
            fsn_lbl = _fsn_text(i["fsn"], lang)
            if lang == "ceb":
                doh_phrase = f"molungtad og {doh_txt}" if has_doh else doh_txt
                lines.append(
                    f"• **{i['name']}** (*{fsn_lbl}*) — {int(i['units_30d'])} nahalin (stock: {int(i['stock'])}, {doh_phrase}, trend {i['trend_pct']:+.0f}%)"
                )
            elif lang == "tl":
                doh_phrase = f"tatagal ng {doh_txt}" if has_doh else doh_txt
                lines.append(
                    f"• **{i['name']}** (*{fsn_lbl}*) — {int(i['units_30d'])} nabenta (stock: {int(i['stock'])}, {doh_phrase}, trend {i['trend_pct']:+.0f}%)"
                )
            else:
                doh_phrase = f"{doh_txt} on hand" if has_doh else doh_txt
                lines.append(
                    f"• **{i['name']}** (*{fsn_lbl}*) — {int(i['units_30d'])} sold (stock: {int(i['stock'])}, {doh_phrase}, trend {i['trend_pct']:+.0f}%)"
                )
        lines.append(
            "\nTip: Pangutana og *'Unsay ipares sa slow-moving?'* aron makita ang combo promos!" if lang == "ceb" else
            "\nTip: Magtanong ng *'Anong ipapares sa mabagal mabenta?'* para makita ang combo promos!" if lang == "tl" else
            "\nTip: Ask *'What should I pair with slow-moving items?'* to see suggested combo promos."
        )
        return {"answer": "\n".join(lines), "intent": "slow_moving", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 5B. Store-Wide Inventory Count, Categories, Valuation & Stockout Summary (Aligned strictly to what was asked)
    if intent == "inventory_summary":
        inv = extra.get("inventory") or {}
        counts = fsn.get("counts") or {}
        active_n = int(inv.get("active_count", len(items)))
        inactive_n = int(inv.get("inactive_count", 0))
        total_n = int(inv.get("total_products", active_n + inactive_n))
        total_pcs = int(inv.get("total_units", 0))
        cost_val = float(inv.get("cost_value", 0))
        ret_val = float(inv.get("retail_value", 0))
        pot_prof = float(inv.get("potential_profit", 0))
        oos = inv.get("out_of_stock") or []
        low_s = inv.get("low_stock") or []
        exp_n = len(inv.get("expired") or []) + \
            len(inv.get("almost_expired") or [])
        cats = inv.get("categories") or []

        q_l = (question or "").lower()
        asks_cat = any(k in q_l for k in (
            "category", "categories", "kategorya"))
        asks_val = any(k in q_l for k in ("value", "worth", "valuation",
                       "balor", "halaga", "capital cost", "retail value"))
        asks_oos = any(k in q_l for k in (
            "out of stock", "nahutdan", "walay stock", "walang stock"))
        asks_count = any(k in q_l for k in ("kabouk", "how many", "ilan",
                         "total product", "total item", "pila tanan", "bilang"))

        # Focused reply 1: Categories breakdown
        if asks_cat and not asks_val:
            lines = [
                f"**Mga Kategorya sa Imong Tindahan ({len(cats)} tanan):**" if lang == "ceb" else
                f"**Mga Kategorya sa Tindahan Mo ({len(cats)} lahat):**" if lang == "tl" else
                f"**Store Product Categories ({len(cats)} total):**"
            ]
            for idx, c in enumerate(cats, 1):
                sample = ", ".join((c.get("items") or [])[:5])
                if lang == "ceb":
                    lines.append(
                        f"{idx}. **{c['name']}** — **{c['count']} ka produkto** ({int(c.get('units', 0)):,} pcs stock): {sample}")
                elif lang == "tl":
                    lines.append(
                        f"{idx}. **{c['name']}** — **{c['count']} produkto** ({int(c.get('units', 0)):,} pcs stock): {sample}")
                else:
                    lines.append(
                        f"{idx}. **{c['name']}** — **{c['count']} items** ({int(c.get('units', 0)):,} pcs on hand): {sample}")
            return {"answer": "\n".join(lines), "intent": "inventory_summary", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        # Focused reply 2: Inventory valuation
        if asks_val and not asks_count:
            top_cats = sorted(cats, key=lambda x: float(
                x.get("retail_value", 0)), reverse=True)[:4]
            if lang == "ceb":
                lines = [
                    "**Kinatibuk-ang Balor sa Imbentaryo (Live Valuation):**",
                    f"• **Puhunan (Capital Cost):** **PHP {cost_val:,.2f}**",
                    f"• **Presyo sa Baligya (Retail Value):** **PHP {ret_val:,.2f}**",
                    f"• **Potensyal nga Ginansya:** **PHP {pot_prof:,.2f}** (gikan sa {total_pcs:,} pcs nga stock)",
                ]
                if top_cats:
                    lines.append("\n**Pinakadakong Balor Matag Kategorya:**")
                    for c in top_cats:
                        lines.append(
                            f"• **{c['name']}**: Puhunan PHP {float(c.get('cost_value', 0)):,.2f} · Baligya PHP {float(c.get('retail_value', 0)):,.2f} ({int(c.get('units', 0)):,} pcs)")
            elif lang == "tl":
                lines = [
                    "**Kabuuang Halaga ng Imbentaryo (Live Valuation):**",
                    f"• **Puhunan (Capital Cost):** **PHP {cost_val:,.2f}**",
                    f"• **Halaga sa Benta (Retail Value):** **PHP {ret_val:,.2f}**",
                    f"• **Potensyal na Kita:** **PHP {pot_prof:,.2f}** (mula sa {total_pcs:,} pcs na stock)",
                ]
                if top_cats:
                    lines.append(
                        "\n**Pinakamalaking Halaga Bawat Kategorya:**")
                    for c in top_cats:
                        lines.append(
                            f"• **{c['name']}**: Puhunan PHP {float(c.get('cost_value', 0)):,.2f} · Benta PHP {float(c.get('retail_value', 0)):,.2f} ({int(c.get('units', 0)):,} pcs)")
            else:
                lines = [
                    "**Total Store Inventory Valuation (Live):**",
                    f"• **Capital Cost Value:** **PHP {cost_val:,.2f}**",
                    f"• **Retail Selling Value:** **PHP {ret_val:,.2f}**",
                    f"• **Potential Gross Profit:** **PHP {pot_prof:,.2f}** (across {total_pcs:,} units on shelf)",
                ]
                if top_cats:
                    lines.append("\n**Top Categories by Stock Value:**")
                    for c in top_cats:
                        lines.append(
                            f"• **{c['name']}**: Cost PHP {float(c.get('cost_value', 0)):,.2f} · Retail PHP {float(c.get('retail_value', 0)):,.2f} ({int(c.get('units', 0)):,} pcs)")
            return {"answer": "\n".join(lines), "intent": "inventory_summary", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        # Focused reply 3: Out-of-stock / Low-stock check
        if asks_oos:
            low_txt = ", ".join(
                f"{x['name']} ({x['stock']})" for x in low_s[:6])
            if lang == "ceb":
                lines = [
                    f"**Nahutdan o Ubos nga Stock:** **{len(oos)} walay stock**, **{len(low_s)} ubos (<=5 pcs)**.",
                    f"• **Walay Stock:** {', '.join(oos[:8]) if oos else 'Wala — naay stock tanang aktibo.'}",
                ]
                if low_txt:
                    lines.append(f"• **Hapit Mahurot (<=5 pcs):** {low_txt}")
            elif lang == "tl":
                lines = [
                    f"**Walang Stock o Paubos na Stock:** **{len(oos)} walang stock**, **{len(low_s)} paubos (<=5 pcs)**.",
                    f"• **Walang Stock:** {', '.join(oos[:8]) if oos else 'Wala — may stock lahat ng aktibo.'}",
                ]
                if low_txt:
                    lines.append(f"• **Paubos na (<=5 pcs):** {low_txt}")
            else:
                lines = [
                    f"**Out of Stock & Low Stock Check:** **{len(oos)} out of stock**, **{len(low_s)} low (<=5 pcs)**.",
                    f"• **Out of Stock:** {', '.join(oos[:8]) if oos else 'None — all active items have stock.'}",
                ]
                if low_txt:
                    lines.append(f"• **Low Stock (<=5 pcs):** {low_txt}")
            return {"answer": "\n".join(lines), "intent": "inventory_summary", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        # Focused reply 4: Product & stock counts (default for "how many / pila kabouk")
        if lang == "ceb":
            lines = [
                "**Kadaghanon sa Imong mga Produkto (Live Count):**",
                f"• **Total nga Produkto:** **{total_n}** (**{active_n} aktibo**, {inactive_n} gipalong/inactive) sa **{len(cats)} ka kategorya**",
                f"• **Total Stocks sa Estante:** **{total_pcs:,} pcs** ({len(oos)} walay stock · {exp_n} expired/hapit ma-expire)",
                f"• **Speed Breakdown (30d):** Kusog **{counts.get('fast', 0)}**, Normal **{counts.get('normal', 0)}**, Hinay **{counts.get('slow', 0)}**, Walay Halin **{counts.get('non_moving', 0)}**",
            ]
        elif lang == "tl":
            lines = [
                "**Bilang ng Iyong mga Produkto (Live Count):**",
                f"• **Kabuuang Produkto:** **{total_n}** (**{active_n} aktibo**, {inactive_n} nakatago/inactive) sa **{len(cats)} kategorya**",
                f"• **Kabuuang Stock sa Estante:** **{total_pcs:,} pcs** ({len(oos)} walang stock · {exp_n} expired/malapit ma-expire)",
                f"• **Bilis ng Benta (30d):** Mabilis **{counts.get('fast', 0)}**, Normal **{counts.get('normal', 0)}**, Mabagal **{counts.get('slow', 0)}**, Walang Benta **{counts.get('non_moving', 0)}**",
            ]
        else:
            lines = [
                "**Store Product & Stock Count (Live):**",
                f"• **Total Products:** **{total_n}** (**{active_n} active**, {inactive_n} inactive) across **{len(cats)} categories**",
                f"• **Total Units on Shelf:** **{total_pcs:,} pcs** ({len(oos)} out of stock · {exp_n} expired/expiring soon)",
                f"• **Sales Speed (30d):** Fast **{counts.get('fast', 0)}**, Normal **{counts.get('normal', 0)}**, Slow **{counts.get('slow', 0)}**, Non-Moving **{counts.get('non_moving', 0)}**",
            ]
        return {"answer": "\n".join(lines), "intent": "inventory_summary", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 6. Specific Product Lookup (Aligned strictly to asked fields: Price, Stock, Sales/FSN, and/or Forecast)
    if intent == "product_lookup" or (matched_prods and intent not in ("restock_priority", "top_sellers", "anomalies", "expiration_discount", "flavor_preference")):
        r7_map = {str(r["product_id"]): r for r in (
            restock7.get("items") or [])}
        r30_map = {str(r["product_id"]): r for r in (
            (bundle.get("restock_30") or {}).get("items") or [])}
        promo_by_pid = {
            str(pr.get("primary_product_id")): pr
            for pr in (bundle.get("promotions") or [])
            if pr.get("promo_type") == "discount"
        }

        q_l = (question or "").lower()
        asks_price = any(k in q_l for k in ("price", "presyo", "tagpila", "magkano",
                         "how much", "cost", "puhunan", "profit", "kita", "ginansya"))
        asks_stock = any(k in q_l for k in ("stock", "stocks", "left", "how many",
                         "nahibilin", "natitira", "runway", "expire", "expiring", "ma-expire"))
        asks_fc = any(k in q_l for k in ("forecast", "predict", "prediksyon", "demand",
                      "buy", "order", "restock", "palit", "paliton", "bilhin", "next week", "sunod"))
        asks_sales = any(k in q_l for k in (
            "sold", "halin", "benta", "sales", "fast", "slow", "fsn", "trend"))
        show_all = not (asks_price or asks_stock or asks_fc or asks_sales)

        lines = [
            "**Detalye sa Produkto:**" if lang == "ceb" else
            "**Detalye ng Produkto:**" if lang == "tl" else
            "**Product Details:**"
        ]
        for p in matched_prods[:5]:
            pid = str(p["product_id"])
            fsn_lbl = _fsn_text(p["fsn"], lang)
            margin_unit = max(0.0, float(
                p["sell_price"]) - float(p["cost_price"]))
            r7_it = r7_map.get(pid) or {}
            r30_it = r30_map.get(pid) or {}
            p7_need = int(round(float(r7_it.get("predicted_demand") or 0)))
            p30_need = int(round(float(r30_it.get("predicted_demand") or 0)))
            buy7 = int(round(float(r7_it.get("suggested_quantity") or 0)))
            cap7 = float(r7_it.get("capital_needed") or 0)
            days_left = _fmt_days(
                r7_it.get("days_until_stockout"), lang, stock=p.get("stock"))
            ap = promo_by_pid.get(pid)
            promo_txt = f" (Active Promo: **PHP {float(ap['promo_price']):.2f}**)" if ap else ""
            exp_txt = (
                f" · Exp: **{p['expiration_date']}**"
                if p.get("expiration_date") and int(p.get("stock") or 0) > 0
                else ""
            )

            parts = []
            if show_all or asks_price:
                if lang == "ceb":
                    parts.append(
                        f"Baligya **PHP {p['sell_price']:.2f}**{promo_txt} (Puhunan PHP {p['cost_price']:.2f}, ginansya **+PHP {margin_unit:.2f}/pc**)")
                elif lang == "tl":
                    parts.append(
                        f"Presyo **PHP {p['sell_price']:.2f}**{promo_txt} (Puhunan PHP {p['cost_price']:.2f}, kita **+PHP {margin_unit:.2f}/pc**)")
                else:
                    parts.append(
                        f"Sell **PHP {p['sell_price']:.2f}**{promo_txt} (Cost PHP {p['cost_price']:.2f}, profit **+PHP {margin_unit:.2f}/pc**)")
            if show_all or asks_stock:
                st_qty = int(p['stock'])
                if st_qty <= 0:
                    if lang == "ceb":
                        parts.append(
                            f"Nahibilin **0 pcs** (*hurot na*{exp_txt})")
                    elif lang == "tl":
                        parts.append(
                            f"Natitira **0 pcs** (*ubos na*{exp_txt})")
                    else:
                        parts.append(
                            f"On hand **0 pcs** (*out of stock*{exp_txt})")
                elif lang == "ceb":
                    parts.append(
                        f"Nahibilin **{st_qty} pcs** (mahurot sa *{days_left}*{exp_txt})")
                elif lang == "tl":
                    parts.append(
                        f"Natitira **{st_qty} pcs** (mauubos sa *{days_left}*{exp_txt})")
                else:
                    parts.append(
                        f"On hand **{st_qty} pcs** (*{days_left}* left{exp_txt})")
            if show_all or asks_sales:
                if lang == "ceb":
                    parts.append(
                        f"Nahalin 30d: **{int(p['units_30d'])} pcs** (*{fsn_lbl}*, trend {p['trend_pct']:+.0f}%)")
                elif lang == "tl":
                    parts.append(
                        f"Nabenta 30d: **{int(p['units_30d'])} pcs** (*{fsn_lbl}*, trend {p['trend_pct']:+.0f}%)")
                else:
                    parts.append(
                        f"Sold 30d: **{int(p['units_30d'])} pcs** (*{fsn_lbl}*, trend {p['trend_pct']:+.0f}%)")
            if (show_all or asks_fc) and r7_it:
                if lang == "ceb":
                    parts.append(
                        f"Forecast sunod 7d: **{p7_need} pcs** (30d: **{p30_need} pcs**), palit: **{buy7}** (PHP {cap7:,.2f})")
                elif lang == "tl":
                    parts.append(
                        f"Forecast susunod 7d: **{p7_need} pcs** (30d: **{p30_need} pcs**), bilhin: **{buy7}** (PHP {cap7:,.2f})")
                else:
                    parts.append(
                        f"Forecast next 7d: **{p7_need} pcs** (30d: **{p30_need} pcs**), order **{buy7}** (PHP {cap7:,.2f})")

            lines.append(
                f"• **{p['name']}** [{p['category']}]: " + " · ".join(parts))
        return {"answer": "\n".join(lines), "intent": "product_lookup", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 7. Expiration & Discount Status
    if intent == "expiration_discount":
        inv = extra.get("inventory") or {}
        expired = inv.get("expired") or []
        soon = inv.get("almost_expired") or []
        edits = (extra.get("movements") or {}).get("price_edits") or []
        if lang == "ceb":
            lines = [
                f"**Kahimtang sa Expiration ug Discount ({len(expired)} expired, {len(soon)} hapit ma-expire sulod sa 14 ka adlaw):**"]
        elif lang == "tl":
            lines = [
                f"**Lagay ng Expiration at Discount ({len(expired)} expired, {len(soon)} malapit ma-expire sa loob ng 14 araw):**"]
        else:
            lines = [
                f"**Expiration & Discount Status ({len(expired)} expired, {len(soon)} expiring within 14 days):**"]

        for e in expired[:5]:
            lines.append(
                f"• **EXPIRED — {e['name']}**: stock {int(e['stock'])}, PHP {e['sell_price']:.2f}, exp {e['expiration_date']}"
            )
        for s in soon[:6]:
            d_left = _fmt_days(s.get("days_left"), lang)
            if lang == "ceb":
                lines.append(
                    f"• **Hapit Ma-expire — {s['name']}**: stock {int(s['stock'])}, PHP {s['sell_price']:.2f}, nahibilin **{d_left}** ({s['expiration_date']})")
            elif lang == "tl":
                lines.append(
                    f"• **Malapit Ma-expire — {s['name']}**: stock {int(s['stock'])}, PHP {s['sell_price']:.2f}, natitira **{d_left}** ({s['expiration_date']})")
            else:
                lines.append(
                    f"• **Expiring Soon — {s['name']}**: stock {int(s['stock'])}, PHP {s['sell_price']:.2f}, **{d_left}** left ({s['expiration_date']})")
        if edits:
            lines.append(
                "\n**Bag-ong Gi-update nga Presyo / Discount:**" if lang == "ceb" else
                "\n**Mga Bagong Update sa Presyo / Discount:**" if lang == "tl" else
                "\n**Recent Price / Discount Updates:**"
            )
            for ed in edits[:5]:
                lines.append(
                    f"• **{ed['product_name']}** ({ed['log_date']}): {ed['note']}")
        if not expired and not soon and not edits:
            lines.append(
                "• Walay expired o hapit ma-expire nga items karon (sulod sa 14 ka adlaw)." if lang == "ceb" else
                "• Walang expired o malapit ma-expire na paninda ngayon (sa loob ng 14 araw)." if lang == "tl" else
                "• No expired or expiring items right now (within 14 days)."
            )
        return {"answer": "\n".join(lines), "intent": "expiration_discount", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 8. Anomalies
    if intent == "anomalies":
        alerts = snap.get("recent_alerts") or []
        if not alerts:
            msg = (
                "Maayo — walay talagsaon o kadudahang halin (anomaly alerts) karon." if lang == "ceb" else
                "Maayos — walang kakaibang benta o anomaly alerts ngayon." if lang == "tl" else
                "No unusual sales or anomaly alerts right now."
            )
            return {"answer": msg, "intent": "anomalies", "confidence": confidence, "suggestions": _default_suggestions(lang)}
        unv = int(snap.get("unverified_alerts", 0))
        hdr = (
            f"**Mga Nadiskubre nga Unusual Sales ({unv} wala pa na-verify):**" if lang == "ceb" else
            f"**Mga Natuklasang Kakaibang Benta ({unv} hindi pa na-verify):**" if lang == "tl" else
            f"**Detected Unusual Sales Alerts ({unv} unverified):**"
        )
        lines = [hdr]
        for a in alerts[:6]:
            lines.append(
                f"• **{a.get('product_name') or 'Product'}** ({a['alert_date']}, {_urg_text(a['severity'], lang)}): {a['message']}")
        return {"answer": "\n".join(lines), "intent": "anomalies", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 9. Top Sellers
    if intent == "top_sellers":
        top_lim = req_count or 5
        top = snap.get("top_products") or []
        if top_lim > len(top) and items:
            ranked_fsn = sorted([x for x in items if x.get(
                "units_30d", 0) > 0], key=lambda x: x["units_30d"], reverse=True)
            top = [
                {
                    "name": x["name"],
                    "units": int(x["units_30d"]),
                    "revenue": round(float(x["units_30d"]) * float(x.get("sell_price") or 0), 2),
                }
                for x in ranked_fsn
            ]
        if not top:
            msg = (
                "Walay halin nga na-record sa miaging 30 ka adlaw." if lang == "ceb" else
                "Walang benta na naitala sa nakaraang 30 araw." if lang == "tl" else
                "No sales recorded in the last 30 days yet."
            )
            return {"answer": msg, "intent": "top_sellers", "confidence": confidence, "suggestions": _default_suggestions(lang)}
        lines = [
            "**Pinakakusog Mahalin (Miaging 30 ka Adlaw):**" if lang == "ceb" else
            "**Pinakamabentang Produkto (Nakaraang 30 Araw):**" if lang == "tl" else
            "**Top Fast-Selling Products (Last 30 Days):**"
        ]
        for idx, t in enumerate(top[:top_lim], 1):
            u_word = "nahalin" if lang == "ceb" else (
                "nabenta" if lang == "tl" else "sold")
            lines.append(
                f"{idx}. **{t['name']}** — {int(t['units'])} {u_word} (PHP {float(t['revenue']):,.2f})")
        return {"answer": "\n".join(lines), "intent": "top_sellers", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 10. Stock Losses / Shrinkage
    if intent == "stock_losses":
        mov = extra.get("movements") or {}
        if lang == "ceb":
            lines = [
                "**Paglihok sa Stock ug Mga Alkansi (Miaging 30 ka Adlaw):**",
                f"• Gisulod nga Stock: **{int(mov.get('stock_in_units', 0))} pcs** ({int(mov.get('stock_in_events', 0))} ka delivery)",
                f"• Gipagawas (Guba/Expired/Nakuha): **{int(mov.get('stock_out_units', 0))} pcs** (gibana-bana nga alkansi: **PHP {mov.get('est_loss', 0):,.2f}**)",
            ]
        elif lang == "tl":
            lines = [
                "**Galaw ng Stock at Mga Lugi (Nakaraang 30 Araw):**",
                f"• Ipinasok na Stock: **{int(mov.get('stock_in_units', 0))} pcs** ({int(mov.get('stock_in_events', 0))} delivery)",
                f"• Ibinawas (Sira/Expired/Nawala): **{int(mov.get('stock_out_units', 0))} pcs** (tinatayang lugi: **PHP {mov.get('est_loss', 0):,.2f}**)",
            ]
        else:
            lines = [
                "**Stock Movement & Shrinkage Losses (Last 30 Days):**",
                f"• Stock Added: **{int(mov.get('stock_in_units', 0))} pcs** ({int(mov.get('stock_in_events', 0))} deliveries)",
                f"• Stock Removed: **{int(mov.get('stock_out_units', 0))} pcs** (est. loss: **PHP {mov.get('est_loss', 0):,.2f}**)",
            ]
        for r in (mov.get("loss_by_reason") or [])[:5]:
            lines.append(
                f"  - {r['reason']}: {int(r['units'])} pcs (PHP {r['est_loss']:,.2f})")
        return {"answer": "\n".join(lines), "intent": "stock_losses", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 11. Sales & Profit Summary (supports dynamic requested period e.g. 90d, 60d, 14d, all-time)
    if intent == "sales_summary":
        custom_p = bundle.get("custom_sales_period")
        if custom_p:
            is_all = bool(custom_p.get("is_all_time"))
            days_n = int(custom_p.get("days") or 30)
            tx = int(custom_p.get("transactions") or 0)
            units = int(custom_p.get("units") or 0)
            rev = float(custom_p.get("revenue") or 0.0)
            cost = float(custom_p.get("cost") or 0.0)
            profit = float(custom_p.get("profit") or 0.0)
            margin = float(custom_p.get("margin_pct") or 0.0)
            sdate = custom_p.get("start_date") or ""
            edate = custom_p.get("end_date") or ""
            date_span = f" ({sdate} – {edate})" if (
                sdate and edate and not is_all) else ""
            top_items = custom_p.get("top_products") or []

            if lang == "ceb":
                p_lbl = "Tanan nga Na-record (All Time)" if is_all else f"Miaging {days_n} ka adlaw{date_span}"
                lines = [
                    f"**Sumaryo sa Halin — {p_lbl}:**",
                    f"• **Kinatibuk-ang Halin:** **PHP {rev:,.2f}** (**{units:,} pcs**, **{tx:,} ka halin**)",
                    f"• **Puhunan (Item Cost):** PHP {cost:,.2f}",
                    f"• **Gibanabana nga Ginansya:** **PHP {profit:,.2f}** (**{margin:.1f}%** margin)",
                ]
                if top_items:
                    lines.append("\n**Pinakakusog Nahalin Niining Panahona:**")
                    for idx, tp in enumerate(top_items[:3], 1):
                        lines.append(
                            f"{idx}. **{tp['name']}** — **{int(tp['units']):,} pcs** (PHP {float(tp['revenue']):,.2f})")
            elif lang == "tl":
                p_lbl = "Lahat ng Naitalang Benta (All Time)" if is_all else f"Nakaraang {days_n} araw{date_span}"
                lines = [
                    f"**Buod ng Benta — {p_lbl}:**",
                    f"• **Kabuuang Benta:** **PHP {rev:,.2f}** (**{units:,} pcs**, **{tx:,} transaksyon**)",
                    f"• **Puhunan (Item Cost):** PHP {cost:,.2f}",
                    f"• **Tinatayang Kita:** **PHP {profit:,.2f}** (**{margin:.1f}%** margin)",
                ]
                if top_items:
                    lines.append("\n**Pinakamabenta sa Panahong Ito:**")
                    for idx, tp in enumerate(top_items[:3], 1):
                        lines.append(
                            f"{idx}. **{tp['name']}** — **{int(tp['units']):,} pcs** (PHP {float(tp['revenue']):,.2f})")
            else:
                p_lbl = "All-Time Recorded Sales" if is_all else f"Last {days_n} Days{date_span}"
                lines = [
                    f"**Sales & Profit Summary — {p_lbl}:**",
                    f"• **Total Sales:** **PHP {rev:,.2f}** (**{units:,} pcs**, **{tx:,} transactions**)",
                    f"• **Item Cost (Capital):** PHP {cost:,.2f}",
                    f"• **Est. Take-Home Profit:** **PHP {profit:,.2f}** (**{margin:.1f}%** margin)",
                ]
                if top_items:
                    lines.append("\n**Top-Selling Items in This Period:**")
                    for idx, tp in enumerate(top_items[:3], 1):
                        lines.append(
                            f"{idx}. **{tp['name']}** — **{int(tp['units']):,} pcs** (PHP {float(tp['revenue']):,.2f})")
            return {"answer": "\n".join(lines), "intent": "sales_summary", "confidence": confidence, "suggestions": _default_suggestions(lang)}

        prof = extra.get("profit") or {}
        t = snap["today"]
        w = snap["week"]
        if lang == "ceb":
            lines = [
                "**Sumaryo sa Halin, Puhunan ug Ginansya:**",
                f"• **Karon nga adlaw:** PHP {float(t['revenue']):,.2f} ({int(t['units'])} pcs, {int(t['transactions'])} ka halin)",
                f"• **Miaging 7 ka adlaw:** PHP {float(w['revenue']):,.2f} ({int(w['units'])} pcs)",
                f"• **Miaging 30 ka adlaw:** Halin **PHP {prof.get('month_revenue', 0):,.2f}**, Puhunan **PHP {prof.get('month_cost', 0):,.2f}**, Ginansya **PHP {prof.get('month_profit', 0):,.2f}** (**{prof.get('margin_pct', 0):.1f}%** margin)",
            ]
        elif lang == "tl":
            lines = [
                "**Buod ng Benta, Puhunan at Kita:**",
                f"• **Ngayong araw:** PHP {float(t['revenue']):,.2f} ({int(t['units'])} pcs, {int(t['transactions'])} transaksyon)",
                f"• **Nakaraang 7 araw:** PHP {float(w['revenue']):,.2f} ({int(w['units'])} pcs)",
                f"• **Nakaraang 30 araw:** Benta **PHP {prof.get('month_revenue', 0):,.2f}**, Puhunan **PHP {prof.get('month_cost', 0):,.2f}**, Kita **PHP {prof.get('month_profit', 0):,.2f}** (**{prof.get('margin_pct', 0):.1f}%** margin)",
            ]
        else:
            lines = [
                "**Sales, Cost & Profit Summary:**",
                f"• **Today:** PHP {float(t['revenue']):,.2f} ({int(t['units'])} pcs, {int(t['transactions'])} transactions)",
                f"• **Last 7 days:** PHP {float(w['revenue']):,.2f} ({int(w['units'])} pcs)",
                f"• **Last 30 days:** Sales **PHP {prof.get('month_revenue', 0):,.2f}**, Item Cost **PHP {prof.get('month_cost', 0):,.2f}**, Est. Profit **PHP {prof.get('month_profit', 0):,.2f}** (**{prof.get('margin_pct', 0):.1f}%** margin)",
            ]
        return {"answer": "\n".join(lines), "intent": "sales_summary", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 12. Help / Capabilities
    if intent == "help_capabilities":
        if lang == "ceb":
            lines = [
                "**SariSense ML Assistant (100% Data-Driven, Non-Generative):**",
                "Makapangutana ka sa **Bisaya, Tagalog, o English** bahin sa:",
                "• **Pag-restock ug Budget:** *'Unsa akong paliton sa sunod semana?'*",
                "• **Slow-Moving ug Pagbawi sa Halin:** *'Unsay ipares sa slow-moving?'* / *'Unsaon pag-grow balik?'*",
                "• **Paborito sa Customers:** *'Unsa ang pinaka kusog nga flavor o snack?'*",
                "• **Okasyon ug Sunod Buwan:** *'Unsay need sa Pasko / Halloween / sunod buwan?'*",
                "• **Kita ug Basehan sa Kusog/Hinay:** *'Pila akong ginansya?'* / *'Unsa ang basehan sa fast vs slow?'*",
            ]
        elif lang == "tl":
            lines = [
                "**SariSense ML Assistant (100% Data-Driven, Non-Generative):**",
                "Maaari kang magtanong sa **Tagalog, Bisaya, o English** tungkol sa:",
                "• **Pag-restock at Budget:** *'Ano ang bibilhin ko sa susunod na linggo?'*",
                "• **Mabagal Mabenta at Pagbawi:** *'Anong ipapares sa mabagal mabenta?'* / *'Paano makabawi?'*",
                "• **Paborito ng Mamimili:** *'Aling flavor o snack ang pinakamabenta?'*",
                "• **Okasyon at Susunod na Buwan:** *'Anong kailangan sa Pasko / Undas / susunod na buwan?'*",
                "• **Kita at Batayan ng Bilis:** *'Magkano ang kita ko?'* / *'Ano ang basehan ng mabilis at mabagal?'*",
            ]
        else:
            lines = [
                "**SariSense ML Assistant (100% Data-Driven, Non-Generative):**",
                "You can ask in **English, Tagalog, or Cebuano** about:",
                "• **Restock & Budget:** *'What should I restock next week?'*",
                "• **Slow-Moving & Recovery:** *'What should I pair with slow items?'* / *'How to recover from a decline?'*",
                "• **Customer Favorites:** *'Which flavor or variant sells best?'*",
                "• **Next-Month & Occasions:** *'What products are needed for Christmas / Halloween?'*",
                "• **Profit & FSN Criteria:** *'What is my profit summary?'* / *'How are fast vs slow items measured?'*",
            ]
        return {"answer": "\n".join(lines), "intent": "help_capabilities", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    # 13. Default: restock_priority (Strictly 100% localized!)
    urgent = [i for i in restock7["items"] if i["urgency"] in (
        "critical", "high") or i["suggested_quantity"] > 0][:(req_count or 7)]
    if not urgent:
        msg = (
            "Maayo ang imong stocks karon — walay urgent nga palitunon." if lang == "ceb" else
            "Maayos pa ang mga paninda mo ngayon — walang urgent na bibilhin." if lang == "tl" else
            "Your stocks look healthy right now — no urgent restock needed."
        )
        return {"answer": msg, "intent": "restock_priority", "confidence": confidence, "suggestions": _default_suggestions(lang)}

    crit_n = int(restock7["summary"]["critical_count"])
    high_n = int(restock7["summary"]["high_count"])
    if lang == "ceb":
        lines = [
            f"**Mga Unahon og Palit ({crit_n} kritikal, {high_n} taas ang prayoridad):**"]
    elif lang == "tl":
        lines = [
            f"**Mga Unang Dapat Bilhin ({crit_n} kritikal, {high_n} mataas ang prayoridad):**"]
    else:
        lines = [
            f"**Priority Restock List ({crit_n} critical, {high_n} high priority):**"]

    for it in urgent:
        days_t = _fmt_days(it["days_until_stockout"],
                           lang, stock=it.get("stock"))
        urg_t = _urg_text(it["urgency"], lang)
        st_qty = int(it["stock"])
        if lang == "ceb":
            run_txt = f"(*{days_t}*)" if st_qty <= 0 else f"({days_t} na lang)"
            lines.append(
                f"• **{it['name']}** (*{urg_t}*): nahibilin {st_qty} {run_txt} → palita **{int(it['suggested_quantity'])}** (PHP {it['capital_needed']:,.2f})"
            )
        elif lang == "tl":
            run_txt = f"(*{days_t}*)" if st_qty <= 0 else f"({days_t} na lang)"
            lines.append(
                f"• **{it['name']}** (*{urg_t}*): natitira {st_qty} {run_txt} → bilhin **{int(it['suggested_quantity'])}** (PHP {it['capital_needed']:,.2f})"
            )
        else:
            run_txt = f"(*{days_t}*)" if st_qty <= 0 else f"({days_t} left)"
            lines.append(
                f"• **{it['name']}** (*{urg_t}*): stock {st_qty} {run_txt} → order **{int(it['suggested_quantity'])}** (PHP {it['capital_needed']:,.2f})"
            )

    if lang == "ceb":
        lines.append(
            f"\n**Kinatibuk-ang Puhunan nga Kinahanglan:** PHP {restock7['summary']['total_capital']:,.2f} (7 ka adlaw) · PHP {restock30['total_capital']:,.2f} (30 ka adlaw)"
        )
    elif lang == "tl":
        lines.append(
            f"\n**Kabuuang Puhunan na Kailangan:** PHP {restock7['summary']['total_capital']:,.2f} (7 araw) · PHP {restock30['total_capital']:,.2f} (30 araw)"
        )
    else:
        lines.append(
            f"\n**Total Capital Needed:** PHP {restock7['summary']['total_capital']:,.2f} (7 days) · PHP {restock30['total_capital']:,.2f} (30 days)"
        )
    return {"answer": "\n".join(lines), "intent": "restock_priority", "confidence": confidence, "suggestions": _default_suggestions(lang)}
