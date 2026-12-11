"""
Seed a demo store so the instructor can test SariSense immediately.

Run from the backend folder AFTER running schema.sql in Supabase:

    python -m ml.seed_demo
    python -m ml.seed_demo --refresh   # rebuild demo store up to today

Creates:
    store  : "Sari-Sari ni Aling Nena (Demo)"
    login  : demo@sarisen.app  /  demo1234
    products: 12 common sari-sari items (including low-stock items)
    sales  : ~12 months of realistic daily sales + sample anomalies
"""
import random
import sys
from datetime import date, timedelta

from dotenv import load_dotenv

load_dotenv()

from auth import hash_password
from db import db_cursor
from psycopg2.extras import execute_values

DEMO_EMAIL = "demo@sarisen.app"
DEMO_PASSWORD = "demo1234"

PRODUCTS = [
    # name, category, cost, sell, stock, lead_time, base_demand, mode, exp_days_ahead
    ("Coca-Cola 1.5L", "Beverages", 58.00, 72.00, 14, 3, 6.0, "normal", None),
    ("Lucky Me Pancit Canton", "Noodles", 12.50, 17.00, 22, 2, 14.0, "normal", None),
    ("Kopiko 3-in-1", "Beverages", 6.50, 9.00, 32, 2, 18.0, "normal", None),
    ("Skyflakes Crackers", "Snacks", 6.00, 9.00, 48, 3, 1.2, "slow", None),
    ("Piattos Cheese", "Snacks", 15.00, 20.00, 30, 3, 7.0, "normal", None),
    ("Piattos BBQ", "Snacks", 15.00, 20.00, 19, 3, 3.0, "normal", None),
    ("Safeguard Soap", "Household", 32.00, 42.00, 4, 5, 3.2, "normal", None),
    ("Tide Bar 380g", "Household", 28.00, 38.00, 42, 5, 0.8, "slow", None),
    ("Egg (per piece)", "Fresh", 7.50, 9.00, 90, 2, 22.0, "normal", 10),
    ("Bear Brand 320ml", "Beverages", 27.00, 34.00, 36, 3, 5.0, "normal", None),
    ("Rice 1kg", "Staples", 48.00, 58.00, 40, 4, 9.0, "normal", None),
    ("Cooking Oil 250ml", "Staples", 38.00, 48.00, 3, 4, 2.2, "normal", None),
    ("Datu Puti Vinegar 385ml", "Staples", 16.50, 22.00, 28, 4, 0.0, "dormant_30d", None),
    ("Mega Sardines Green 155g", "Staples", 20.00, 26.00, 36, 4, 0.7, "slow", 12),
]

# Realistic isolated anomalies within the last 14 days so IsolationForest flags
# clear spikes and drops without store-wide zero-sale spam.
DEMO_ANOMALIES = {
    ("Coca-Cola 1.5L", 5): 34,          # fiesta / bulk order spike
    ("Lucky Me Pancit Canton", 9): 58,  # relief / bulk order spike
    ("Egg (per piece)", 3): 4,          # sudden drop vs ~22 expected
}


def seasonal_demand(base: float, day: date, days_ago: int, mode: str, rng: random.Random) -> int:
    if mode == "dormant_30d" and days_ago < 32:
        return 0
    v = base if base > 0 else 1.2
    if day.weekday() >= 5:
        v *= 1.28
    if day.day in (15, 30, 31):
        v *= 1.45
    if day.month == 12:
        v *= 1.20
    # Smooth ~22% slowdown in recent 7 days so Decline Warning + Recovery Plan show realistically
    if days_ago <= 6:
        v *= 0.76
    if mode == "slow":
        # Intermittent low-volume shelf movement (stays Slow-Moving in FSN)
        if rng.random() > 0.38:
            return 0
        return max(1, int(round(v)))
    v += rng.gauss(0, max(0.5, v * 0.20))
    return max(0, int(round(v)))


def main() -> None:
    refresh = "--refresh" in sys.argv[1:]
    rng = random.Random(2026)
    today = date.today()
    start = today - timedelta(days=365)

    with db_cursor(commit=True) as cur:
        cur.execute(
            "select id, store_id from users where lower(email) = lower(%s)",
            (DEMO_EMAIL,),
        )
        existing = cur.fetchone()
        if existing:
            if not refresh:
                print(f"Demo user already exists ({DEMO_EMAIL}). Pass --refresh to rebuild.")
                return
            cur.execute("delete from stores where id = %s", (existing["store_id"],))
            print("Removed existing demo store (--refresh).")

        cur.execute(
            "insert into stores (name, owner_name, language) values (%s,%s,%s) returning id",
            ("Sari-Sari ni Aling Nena (Demo)", "Aling Nena", "ceb"),
        )
        store_id = cur.fetchone()["id"]

        cur.execute(
            "insert into users (store_id, email, password_hash) values (%s,%s,%s)",
            (store_id, DEMO_EMAIL, hash_password(DEMO_PASSWORD)),
        )

        rows = []
        for name, category, cost, sell, stock, lead, base, mode, exp_ahead in PRODUCTS:
            exp_dt = (today + timedelta(days=exp_ahead)) if exp_ahead else None
            cur.execute(
                """insert into products
                   (store_id, name, category, cost_price, sell_price, stock, lead_time_days, expiration_date)
                   values (%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
                (store_id, name, category, cost, sell, stock, lead, exp_dt),
            )
            pid = cur.fetchone()["id"]

            day = start
            while day <= today:
                days_ago = (today - day).days
                if (name, days_ago) in DEMO_ANOMALIES:
                    qty = DEMO_ANOMALIES[(name, days_ago)]
                else:
                    qty = seasonal_demand(base, day, days_ago, mode, rng)
                if qty:
                    rows.append((store_id, pid, qty, sell, day))
                day += timedelta(days=1)

        execute_values(
            cur,
            """insert into sales (store_id, product_id, quantity, unit_price, sold_at)
               values %s""",
            rows,
            page_size=2000,
        )

    print(f"Demo store created: {store_id}")
    print(f"  Login    : {DEMO_EMAIL}")
    print(f"  Password : {DEMO_PASSWORD}")
    print(f"  Sales    : {len(rows):,} rows across {len(PRODUCTS)} products")


if __name__ == "__main__":
    main()
