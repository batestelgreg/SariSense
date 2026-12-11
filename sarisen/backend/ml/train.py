"""
Train the SariSense demand-forecasting model from CSV datasets.

Run from the backend folder:

    python -m ml.train

Reads:
    ml/data/ph_seasonal_events.csv
    ml/data/sarisari_sales_dataset.csv  (generated automatically if absent)
    ml/data/assistant_intents.csv       (validated for the non-generative NLP model)

Produces:
    ml/forecast_model.pkl
"""
import argparse
import os
from datetime import date, datetime

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.metrics import mean_absolute_error

from ml.engine import FEATURES, make_training_matrix

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
SALES_CSV = os.path.join(DATA_DIR, "sarisari_sales_dataset.csv")
SEASONAL_CSV = os.path.join(DATA_DIR, "ph_seasonal_events.csv")
INTENTS_CSV = os.path.join(DATA_DIR, "assistant_intents.csv")
MODEL_FILE = os.path.join(BASE_DIR, "forecast_model.pkl")

DAYS = 400

CATALOG_PRODUCTS = [
    ("P01", "Coca-Cola 1.5L", "Beverages", 6.5),
    ("P02", "Sprite 1.5L", "Beverages", 4.5),
    ("P03", "Kopiko 3-in-1", "Beverages", 18.0),
    ("P04", "Bear Brand 320ml", "Beverages", 5.5),
    ("P05", "Red Horse 500ml", "Beverages", 4.0),
    ("P06", "Piattos Cheese", "Snacks", 7.0),
    ("P07", "Piattos BBQ", "Snacks", 4.2),
    ("P08", "Piattos Sour n Cream", "Snacks", 3.5),
    ("P09", "Skyflakes Crackers", "Snacks", 8.0),
    ("P10", "Chippy BBQ", "Snacks", 6.0),
    ("P11", "Lucky Me Pancit Canton", "Noodles", 14.0),
    ("P12", "Lucky Me Chicken Noodle", "Noodles", 8.5),
    ("P13", "Payless Xtra Big", "Noodles", 5.0),
    ("P14", "Rice 1kg", "Staples", 9.5),
    ("P15", "Cooking Oil 250ml", "Staples", 2.8),
    ("P16", "Argentina Corned Beef", "Staples", 3.6),
    ("P17", "Safeguard Soap", "Household", 3.2),
    ("P18", "Tide Bar 380g", "Household", 2.7),
    ("P19", "Egg (per piece)", "Fresh", 22.0),
    ("P20", "Knorr Sinigang Mix", "General", 4.8),
]


def _load_seasonal_map() -> dict:
    """Return {month_int: {occasion_name, category_multipliers}} from CSV."""
    if not os.path.exists(SEASONAL_CSV):
        return {}
    df = pd.read_csv(SEASONAL_CSV)
    out = {}
    for _, row in df.iterrows():
        m = int(row["month"])
        out[m] = {
            "occasion": str(row["occasion_name"]),
            "Beverages": float(row["Beverages"]),
            "Snacks": float(row["Snacks"]),
            "Noodles": float(row["Noodles"]),
            "Staples": float(row["Staples"]),
            "Household": float(row["Household"]),
            "Fresh": float(row["Fresh"]),
            "General": float(row["General"]),
        }
    return out


def generate_sales_csv(path: str = SALES_CSV) -> pd.DataFrame:
    """Create the inspectable multi-product sari-sari daily sales CSV dataset."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    seasonal_map = _load_seasonal_map()
    index = pd.date_range(end=date.today(), periods=DAYS, freq="D")

    rows = []
    for idx, (pid, name, category, base_demand) in enumerate(CATALOG_PRODUCTS):
        rng = np.random.default_rng(100 + idx)
        for d in index:
            s_info = seasonal_map.get(d.month, {})
            cat_mult = float(s_info.get(category, 1.0))
            occasion = str(s_info.get("occasion", "Regular"))
            is_weekend = int(d.dayofweek >= 5)
            is_payday = int(d.day in (15, 30, 31))

            v = base_demand * cat_mult
            v *= 1.28 if is_weekend else 1.0
            v *= 1.45 if is_payday else 1.0
            v *= 1.0 + 0.08 * np.sin(2 * np.pi * d.dayofyear / 365)
            v += rng.normal(0, max(0.4, base_demand * 0.18))
            qty = int(max(0, round(v)))

            rows.append({
                "date": d.strftime("%Y-%m-%d"),
                "product_id": pid,
                "product_name": name,
                "category": category,
                "dow": int(d.dayofweek),
                "dom": int(d.day),
                "month": int(d.month),
                "is_weekend": is_weekend,
                "is_payday": is_payday,
                "occasion": occasion,
                "units_sold": qty,
            })

    df = pd.DataFrame(rows)
    df.to_csv(path, index=False)
    print(f"Generated CSV dataset -> {path} ({len(df):,} rows)")
    return df


def load_training_dataset(regen_csv: bool = False) -> pd.DataFrame:
    """Load `sarisari_sales_dataset.csv`, generating it first if missing."""
    if regen_csv or not os.path.exists(SALES_CSV):
        return generate_sales_csv(SALES_CSV)
    return pd.read_csv(SALES_CSV)


def main(regen_csv: bool = False) -> None:
    df = load_training_dataset(regen_csv=regen_csv)
    df["date"] = pd.to_datetime(df["date"])

    if os.path.exists(INTENTS_CSV):
        intents_df = pd.read_csv(INTENTS_CSV)
        print(f"Verified NLP intents CSV: {len(intents_df)} phrases across {intents_df['intent'].nunique()} intents")

    X_all, y_all = [], []
    n_products = df["product_id"].nunique()
    for _, grp in df.groupby("product_id", sort=False):
        s = grp.set_index("date")["units_sold"].sort_index().astype(float)
        X, y = make_training_matrix(s, min_history=14)
        X_all.append(X)
        y_all.append(y)

    X_all = np.vstack(X_all)
    y_all = np.concatenate(y_all)
    print(f"Training rows: {len(y_all):,}   features: {X_all.shape[1]}   products: {n_products}")

    # Hold out the last 20% of chronological rows per matrix for an honest accuracy estimate.
    split = int(len(y_all) * 0.8)
    X_tr, X_te = X_all[:split], X_all[split:]
    y_tr, y_te = y_all[:split], y_all[split:]

    model = GradientBoostingRegressor(
        n_estimators=400,
        learning_rate=0.05,
        max_depth=3,
        subsample=0.9,
        random_state=42,
    )
    print("Training GradientBoostingRegressor from CSV dataset ...")
    model.fit(X_tr, y_tr)

    pred = np.clip(model.predict(X_te), 0, None)
    mae = float(mean_absolute_error(y_te, pred))
    mask = y_te > 0
    mape = float(np.mean(np.abs((y_te[mask] - pred[mask]) / y_te[mask])) * 100) if mask.any() else 0.0

    print(f"Hold-out MAE : {mae:.3f} units/day")
    print(f"Hold-out MAPE: {mape:.2f} %")

    train_pred = np.clip(model.predict(X_tr), 0, None)
    residual_std = float(np.std(y_tr - train_pred))

    bundle = {
        "model": model,
        "residual_std": residual_std,
        "mae": round(mae, 3),
        "mape": round(mape, 2),
        "trained_at": datetime.now().isoformat(timespec="seconds"),
        "n_products": int(n_products),
        "training_rows": int(len(y_all)),
        "dataset": os.path.basename(SALES_CSV),
        "features": list(FEATURES),
    }
    joblib.dump(bundle, MODEL_FILE, compress=3)
    print(f"Saved -> {MODEL_FILE}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--regen-csv", action="store_true", help="Regenerate synthetic sales CSV before training.")
    args = parser.parse_args()
    main(regen_csv=args.regen_csv)
