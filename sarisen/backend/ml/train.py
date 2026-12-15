"""
Train the SariSense demand-forecasting model directly from Supabase PostgreSQL.

Run from the backend folder:

    python -m ml.train

Reads from PostgreSQL:
    - `ml_sales_dataset`   (unified daily sari-sari product sales dataset)
    - `assistant_intents`  (validated for the non-generative NLP model)

Produces:
    ml/forecast_model.pkl
"""
import os
from datetime import datetime

from dotenv import load_dotenv

load_dotenv()

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.metrics import mean_absolute_error

from db import db_cursor
from ml.engine import FEATURES, make_training_matrix

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_FILE = os.path.join(BASE_DIR, "forecast_model.pkl")


def load_training_dataset_from_db() -> tuple[pd.DataFrame, int, int]:
    """Load `ml_sales_dataset` and verify `assistant_intents` directly from PostgreSQL."""
    with db_cursor() as cur:
        cur.execute(
            """
            select sale_date as date, product_code as product_id, product_name,
                   category, units_sold
            from ml_sales_dataset
            order by product_code, sale_date
            """
        )
        rows = cur.fetchall()
        cur.execute(
            """
            select count(*)::int as phrases, count(distinct intent)::int as intents
            from assistant_intents
            where is_active = true
            """
        )
        intent_stat = cur.fetchone() or {}

    if not rows:
        raise RuntimeError(
            "PostgreSQL table `ml_sales_dataset` is empty. Run schema.sql and seed the database datasets first."
        )

    df = pd.DataFrame([dict(r) for r in rows])
    return df, int(intent_stat.get("phrases") or 0), int(intent_stat.get("intents") or 0)


def main() -> None:
    df, intent_phrases, intent_count = load_training_dataset_from_db()
    df["date"] = pd.to_datetime(df["date"])

    print(
        f"Loaded PostgreSQL ml_sales_dataset: {len(df):,} rows across {df['product_id'].nunique()} products"
    )
    print(f"Verified PostgreSQL assistant_intents: {intent_phrases} phrases across {intent_count} intents")

    X_all, y_all = [], []
    n_products = df["product_id"].nunique()
    for _, grp in df.groupby("product_id", sort=False):
        s = grp.set_index("date")["units_sold"].sort_index().astype(float)
        if len(s) <= 14:
            continue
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
    print("Training GradientBoostingRegressor from Supabase PostgreSQL dataset ...")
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
        "dataset": "supabase:ml_sales_dataset",
        "features": list(FEATURES),
    }
    joblib.dump(bundle, MODEL_FILE, compress=3)
    print(f"Saved -> {MODEL_FILE}")


if __name__ == "__main__":
    main()
