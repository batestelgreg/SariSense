"""
Database access layer.

A single thread-safe connection pool is created once and reused for every
request, keeping Supabase queries fast across Waitress worker threads.
"""
import os
import threading
from contextlib import contextmanager

import psycopg2
from psycopg2 import pool
from psycopg2.extras import RealDictCursor

_pool: "pool.ThreadedConnectionPool | None" = None
_pool_lock = threading.Lock()

# Supabase requires SSL. Passing sslmode=require is safe even if already in DSN.
_MIN_CONN = 1
_MAX_CONN = int(os.environ.get("DB_POOL_MAX", "8"))


def init_pool() -> "pool.ThreadedConnectionPool":
    """Create the thread-safe connection pool once."""
    global _pool
    if _pool is None:
        with _pool_lock:
            if _pool is None:
                dsn = os.environ.get("DATABASE_URL")
                if not dsn:
                    raise RuntimeError(
                        "DATABASE_URL is not set. Copy .env.example to .env and fill it in."
                    )
                _pool = pool.ThreadedConnectionPool(
                    _MIN_CONN, _MAX_CONN, dsn=dsn, sslmode="require", connect_timeout=10
                )
    return _pool


def close_pool() -> None:
    global _pool
    with _pool_lock:
        if _pool is not None:
            _pool.closeall()
            _pool = None


def _acquire_healthy_conn():
    """Return an open pooled connection, discarding stale SSL connections."""
    db_pool = init_pool()
    for _ in range(2):
        conn = db_pool.getconn()
        if conn.closed:
            db_pool.putconn(conn, close=True)
            continue
        try:
            with conn.cursor() as cur:
                cur.execute("select 1")
            conn.rollback()
            return db_pool, conn
        except (psycopg2.OperationalError, psycopg2.InterfaceError):
            db_pool.putconn(conn, close=True)
    conn = db_pool.getconn()
    return db_pool, conn


@contextmanager
def db_cursor(commit: bool = False):
    """Yield a RealDictCursor and safely commit, rollback, or close on drop."""
    db_pool, conn = _acquire_healthy_conn()
    broken = False
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            yield cur
        if commit:
            conn.commit()
        else:
            conn.rollback()
    except (psycopg2.OperationalError, psycopg2.InterfaceError):
        broken = True
        if not conn.closed:
            try:
                conn.rollback()
            except Exception:
                pass
        raise
    except Exception:
        if not conn.closed:
            conn.rollback()
        raise
    finally:
        db_pool.putconn(conn, close=broken or bool(conn.closed))


def healthcheck() -> bool:
    """Return True when the database answers a trivial query."""
    try:
        with db_cursor() as cur:
            cur.execute("select 1 as ok")
            return cur.fetchone()["ok"] == 1
    except Exception:
        return False
