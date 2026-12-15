"""
SariSense ML engine.
Two non-generative machine-learning models live here:
1. Demand forecasting using GradientBoostingRegressor (scikit-learn).
2. Anomaly detection using IsolationForest (scikit-learn).

The forecasting model is trained offline from Supabase PostgreSQL (`ml_sales_dataset`)
and saved to ml/forecast_model.pkl. The API loads it once at startup and scores
live store records, keeping Render's 512 MB instance fast and stable.
"""
from contextvars import ContextVar, Token
import os
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_FILE = os.path.join(BASE_DIR, "forecast_model.pkl")

try:
    PH_TZ = ZoneInfo("Asia/Manila")
except ZoneInfoNotFoundError:
    # Philippines observes UTC+8 year-round with no daylight saving time.
    PH_TZ = timezone(timedelta(hours=8))

# Request-scoped date override used only when ALLOW_CLIENT_DATE_SYNC is enabled.
_CLIENT_DATE_OVERRIDE: ContextVar[date | None] = ContextVar("client_date_override", default=None)


def set_client_date_override(value: date | None) -> Token:
    """Bind a per-request PH calendar date override for today_ph()."""
    return _CLIENT_DATE_OVERRIDE.set(value)


def reset_client_date_override(token: Token) -> None:
    """Restore the per-request PH calendar date override after request handling."""
    _CLIENT_DATE_OVERRIDE.reset(token)


def today_ph() -> date:
    """Return today's calendar date in Philippine Time (UTC+8)."""
    override = _CLIENT_DATE_OVERRIDE.get()
    if override is not None:
        return override
    return datetime.now(PH_TZ).date()


FEATURES = [
    "dow", "dom", "month", "is_weekend", "is_payday",
    "lag_7", "lag_14", "roll_7", "roll_28", "prod_avg",
]

_bundle = None
_bundle_loaded = False


def load_bundle():
    global _bundle, _bundle_loaded
    if not _bundle_loaded:
        _bundle = joblib.load(MODEL_FILE) if os.path.exists(MODEL_FILE) else None
        _bundle_loaded = True
    return _bundle


def reload_bundle():
    global _bundle, _bundle_loaded
    _bundle_loaded = False
    return load_bundle()


def model_info():
    bundle = load_bundle()
    if bundle is None:
        return {"loaded": False, "model": None}
    return {
        "loaded": True,
        "model": "GradientBoostingRegressor",
        "trained_at": bundle.get("trained_at"),
        "mape": bundle.get("mape"),
        "mae": bundle.get("mae"),
        "products_in_training": bundle.get("n_products"),
        "training_rows": bundle.get("training_rows"),
        "dataset": bundle.get("dataset"),
    }


def build_series(rows, days=120, end=None):
    """
    Turn DB rows [{sold_at, quantity}] into a dense daily pandas Series.
    Missing days become 0 - important, because a day with no sale is a
    real signal, not a missing value.
    """
    end_ts = pd.Timestamp(end or today_ph()).normalize()
    start_ts = end_ts - pd.Timedelta(days=days - 1)
    index = pd.date_range(start_ts, end_ts, freq="D")

    if not rows:
        return pd.Series(0.0, index=index)

    data = {
        pd.Timestamp(r["sold_at"]).normalize(): float(r["quantity"])
        for r in rows
    }
    return pd.Series(data).reindex(index, fill_value=0.0).astype(float)


def _feature_row(series: pd.Series, day: pd.Timestamp):
    """One feature vector for `day`, using only information from before it."""
    past = series[series.index < day]
    avg = float(past.mean()) if len(past) else 0.0

    def lag(n):
        t = day - pd.Timedelta(days=n)
        return float(series[t]) if t in series.index else avg

    roll7 = float(past.tail(7).mean()) if len(past) else 0.0
    roll28 = float(past.tail(28).mean()) if len(past) else 0.0

    return [
        day.dayofweek,
        day.day,
        day.month,
        int(day.dayofweek >= 5),       # weekend
        int(day.day in (15, 30, 31)),  # payday window
        lag(7),
        lag(14),
        roll7,
        roll28,
        avg,
    ]


def make_training_matrix(series: pd.Series, min_history: int = 14):
    X, y = [], []
    for i in range(min_history, len(series)):
        day = series.index[i]
        X.append(_feature_row(series, day))
        y.append(float(series.iloc[i]))
    return np.asarray(X, dtype=float), np.asarray(y, dtype=float)


def _naive_forecast(series, horizon):
    """Fallback used when the trained model is not present."""
    baseline = float(series.tail(14).mean()) if len(series) else 0.0
    out = []
    for i in range(horizon):
        d = series.index[-1] + pd.Timedelta(days=i + 1)
        out.append({
            "date": d.strftime("%Y-%m-%d"),
            "predicted": round(baseline, 2),
            "lower": round(max(0.0, baseline * 0.6), 2),
            "upper": round(baseline * 1.4, 2),
        })
    return out


def forecast_product(series: pd.Series, horizon: int = 7, start_after: date | None = None):
    """
    Recursive multi-step forecast. Each predicted day is fed back in as
    history for the next day, which is how real demand models roll forward.
    """
    vals = [float(v) for v in series.values]
    last_day = (
        series.index[-1].to_pydatetime()
        if len(series)
        else pd.Timestamp(today_ph()).normalize().to_pydatetime()
    )

    if start_after is not None:
        target_start = datetime.combine(start_after, datetime.min.time())
        if target_start > last_day:
            last_day = target_start

    # Brand-new or unsold products forecast zero demand instead of synthetic baselines.
    if not vals or sum(vals) <= 0.0:
        return [
            {
                "date": (last_day + timedelta(days=step)).strftime("%Y-%m-%d"),
                "predicted": 0.0,
                "lower": 0.0,
                "upper": 0.0,
            }
            for step in range(1, horizon + 1)
        ]

    bundle = load_bundle()
    if bundle is None:
        return _naive_forecast(series, horizon)

    model = bundle["model"]
    sigma = float(bundle.get("residual_std", 0.0))
    use_month = "month" in (bundle.get("features") or FEATURES)

    first_nz = next((i for i, v in enumerate(vals) if v > 0.0), 0)
    active_vals = vals[first_nz:]
    local_std = float(np.std(active_vals[-28:])) if len(active_vals) >= 7 else 0.0

    by_day = {ts.to_pydatetime(): float(v) for ts, v in series.items()}
    active_sum = sum(active_vals)
    active_len = len(active_vals)

    predictions = []
    for step in range(1, horizon + 1):
        day = last_day + timedelta(days=step)
        avg = (active_sum / active_len) if active_len else 0.0
        roll7_slice = vals[max(first_nz, len(vals) - 7):]
        roll28_slice = vals[max(first_nz, len(vals) - 28):]
        roll7 = (sum(roll7_slice) / len(roll7_slice)) if roll7_slice else 0.0
        roll28 = (sum(roll28_slice) / len(roll28_slice)) if roll28_slice else 0.0
        lag7 = by_day.get(day - timedelta(days=7), avg)
        lag14 = by_day.get(day - timedelta(days=14), avg)
        if day - timedelta(days=7) < series.index[first_nz].to_pydatetime():
            lag7 = avg
        if day - timedelta(days=14) < series.index[first_nz].to_pydatetime():
            lag14 = avg

        dow = day.weekday()
        if use_month:
            feats = [dow, day.day, day.month, int(dow >= 5), int(day.day in (15, 30, 31)), lag7, lag14, roll7, roll28, avg]
        else:
            feats = [dow, day.day, int(dow >= 5), int(day.day in (15, 30, 31)), lag7, lag14, roll7, roll28, avg]
        row = np.asarray([feats], dtype=float)
        value = max(0.0, float(model.predict(row)[0]))

        # 80% confidence interval (z = 1.28) scaled cleanly for low- and high-volume products.
        spread = max(local_std, min(sigma, max(0.25, value * 0.35)))
        band = 1.28 * spread

        predictions.append({
            "date": day.strftime("%Y-%m-%d"),
            "predicted": round(value, 2),
            "lower": round(max(0.0, value - band), 2),
            "upper": round(value + band, 2),
        })
        vals.append(value)
        by_day[day] = value
        active_sum += value
        active_len += 1

    return predictions


def detect_anomalies(series: pd.Series, lookback: int = 30):
    """
    IsolationForest on [daily quantity, prior 7-day rolling mean].
    Returns unusual days only (spikes and drops).
    """
    nz = series[series > 0]
    if nz.empty:
        return []

    active_series = series[series.index >= nz.index[0]]
    if len(active_series) < 21:
        return []

    frame = pd.DataFrame({"qty": active_series.astype(float)})
    frame["roll7"] = frame["qty"].shift(1).rolling(7, min_periods=1).mean().fillna(frame["qty"])

    X = frame[["qty", "roll7"]].to_numpy(dtype=float)
    forest = IsolationForest(
        n_estimators=120, contamination=0.05, random_state=42
    ).fit(X)

    frame["flag"] = forest.predict(X)
    frame["score"] = forest.decision_function(X)

    findings = []
    for ts, row in frame.tail(lookback).iterrows():
        if row["flag"] != -1:
            continue

        qty = float(row["qty"])
        expected = float(row["roll7"])
        gap = abs(qty - expected)
        direction = "spike" if qty > expected else "drop"

        # Practical noise filter: require >= 3 units gap AND >= 50% relative deviation
        if gap < 3.0 or (expected > 0 and (gap / expected) < 0.50):
            continue

        severity = "high" if gap >= max(5.0, expected * 0.85) else "medium"
        qty_i = int(round(qty))
        exp_i = int(round(expected))

        findings.append({
            "date": ts.strftime("%Y-%m-%d"),
            "quantity": qty_i,
            "expected": exp_i,
            "direction": direction,
            "severity": severity,
            "score": round(float(row["score"]), 4),
            "message": (
                f"Unusual {direction}: {qty_i} sold vs ~{exp_i} expected."
            ),
        })

    findings.sort(key=lambda f: f["date"], reverse=True)
    return findings
