r"""
Safe SQLite-to-PostgreSQL migration script for AL JANNAT STORE (AI Smart Khaata).

Source: backend/aljannat_credit_backup.db (read-only; never modified or deleted)
Target: PostgreSQL database specified by TEST_DATABASE_URL environment variable

Usage (PowerShell):
  $env:TEST_DATABASE_URL = "postgresql://USER:PASSWORD@HOST/DBNAME"
  .\backend\.venv\Scripts\python.exe backend\migrate_sqlite_to_postgres.py
"""

from __future__ import annotations

import os
import re
import sqlite3
import sys
from decimal import Decimal
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import Base  # noqa: E402
from app.models import (  # noqa: E402
    AIActivityLog,
    AuditLog,
    Customer,
    MessageLog,
    NotificationSetting,
    Payment,
    PendingVoiceSession,
    Transaction,
)

SOURCE_DB_PATH = BACKEND_DIR / "aljannat_credit_backup.db"

# Dependency-safe insertion order
MIGRATION_MODELS = [
    Customer,
    NotificationSetting,
    AIActivityLog,
    AuditLog,
    Transaction,
    Payment,
    MessageLog,
    PendingVoiceSession,
]

TABLE_ORDER = [model.__tablename__ for model in MIGRATION_MODELS]


def redact_secrets(message: str) -> str:
    """Ensure database URLs or credentials are never printed to console."""
    redacted = re.sub(
        r"postgres(?:ql)?(?:\+[a-z0-9_]+)?://[^\s'\"<>]+",
        "<REDACTED_POSTGRES_URL>",
        str(message),
        flags=re.IGNORECASE,
    )
    env_url = os.environ.get("TEST_DATABASE_URL", "").strip()
    if env_url:
        redacted = redacted.replace(env_url, "<REDACTED_POSTGRES_URL>")
    return redacted


def normalize_postgres_url(raw_url: str) -> str:
    """Normalize Render PostgreSQL URL to use installed psycopg (v3) driver."""
    url = (raw_url or "").strip()
    if not url:
        raise RuntimeError(
            "TEST_DATABASE_URL environment variable is not set. "
            "Set it in PowerShell before running this script."
        )
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://") :]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]
    elif url.startswith("postgresql+psycopg2://"):
        url = "postgresql+psycopg://" + url[len("postgresql+psycopg2://") :]
    elif not url.startswith("postgresql+psycopg://"):
        raise RuntimeError("TEST_DATABASE_URL must be a valid PostgreSQL connection string.")
    return url


def build_sqlite_readonly_engine(db_path: Path) -> Engine:
    if not db_path.exists():
        raise FileNotFoundError(f"Source SQLite backup not found at: {db_path}")
    uri = f"file:{db_path.as_posix()}?mode=ro"
    return create_engine(
        "sqlite://",
        creator=lambda: sqlite3.connect(uri, uri=True, check_same_thread=False),
    )


def _coerce_row_dict(model: Any, row_obj: Any) -> dict[str, Any]:
    """Extract column values from an ORM row preserving exact IDs, Decimals, and timestamps."""
    data: dict[str, Any] = {}
    for col in model.__table__.columns:
        val = getattr(row_obj, col.name)
        if val is not None and col.type.__class__.__name__ == "Numeric":
            val = Decimal(str(val))
        data[col.name] = val
    return data


def verify_target_empty(pg_conn) -> None:
    non_empty: list[tuple[str, int]] = []
    for table_name in TABLE_ORDER:
        table = Base.metadata.tables[table_name]
        count = pg_conn.execute(select(func.count()).select_from(table)).scalar_one()
        if count > 0:
            non_empty.append((table_name, int(count)))
    if non_empty:
        details = ", ".join(f"{name}={cnt}" for name, cnt in non_empty)
        raise RuntimeError(
            f"Aborted: target PostgreSQL database already contains records ({details}). "
            "Existing data will not be overwritten."
        )


def reset_postgres_sequences(pg_conn) -> list[tuple[str, int]]:
    seq_updates: list[tuple[str, int]] = []
    for table_name in TABLE_ORDER:
        table = Base.metadata.tables[table_name]
        if "id" not in table.c:
            continue
        seq_name = pg_conn.execute(
            text("SELECT pg_get_serial_sequence(:tbl, 'id')"),
            {"tbl": table_name},
        ).scalar_one_or_none()
        if not seq_name:
            continue
        max_id = pg_conn.execute(select(func.max(table.c.id))).scalar_one()
        if max_id is None:
            pg_conn.execute(
                text("SELECT setval(:seq, 1, false)"),
                {"seq": seq_name},
            )
            seq_updates.append((table_name, 0))
        else:
            pg_conn.execute(
                text("SELECT setval(:seq, :val, true)"),
                {"seq": seq_name, "val": int(max_id)},
            )
            seq_updates.append((table_name, int(max_id)))
    return seq_updates


def verify_foreign_keys(pg_conn) -> list[str]:
    checks = [
        (
            "transactions.customer_id -> customers.id",
            """
            SELECT COUNT(*) FROM transactions t
            LEFT JOIN customers c ON t.customer_id = c.id
            WHERE c.id IS NULL
            """,
        ),
        (
            "transactions.reference_tx_id -> transactions.id",
            """
            SELECT COUNT(*) FROM transactions t
            LEFT JOIN transactions p ON t.reference_tx_id = p.id
            WHERE t.reference_tx_id IS NOT NULL AND p.id IS NULL
            """,
        ),
        (
            "payments.customer_id -> customers.id",
            """
            SELECT COUNT(*) FROM payments p
            LEFT JOIN customers c ON p.customer_id = c.id
            WHERE c.id IS NULL
            """,
        ),
        (
            "payments.transaction_id -> transactions.id",
            """
            SELECT COUNT(*) FROM payments p
            LEFT JOIN transactions t ON p.transaction_id = t.id
            WHERE t.id IS NULL
            """,
        ),
        (
            "message_logs.customer_id -> customers.id",
            """
            SELECT COUNT(*) FROM message_logs m
            LEFT JOIN customers c ON m.customer_id = c.id
            WHERE c.id IS NULL
            """,
        ),
        (
            "message_logs.transaction_id -> transactions.id",
            """
            SELECT COUNT(*) FROM message_logs m
            LEFT JOIN transactions t ON m.transaction_id = t.id
            WHERE m.transaction_id IS NOT NULL AND t.id IS NULL
            """,
        ),
        (
            "pending_voice_sessions.created_customer_id -> customers.id",
            """
            SELECT COUNT(*) FROM pending_voice_sessions v
            LEFT JOIN customers c ON v.created_customer_id = c.id
            WHERE v.created_customer_id IS NOT NULL AND c.id IS NULL
            """,
        ),
    ]
    errors: list[str] = []
    for label, sql in checks:
        orphans = int(pg_conn.execute(text(sql)).scalar_one())
        if orphans > 0:
            errors.append(f"{label}: {orphans} orphan record(s) found")
    return errors


def verify_decimal_totals(src_session, pg_conn) -> list[str]:
    mismatches: list[str] = []
    checks = [
        ("customers.credit_limit", Customer, Customer.credit_limit),
        ("transactions.amount", Transaction, Transaction.amount),
        ("payments.amount", Payment, Payment.amount),
    ]
    for label, model, col in checks:
        src_sum = src_session.execute(select(func.coalesce(func.sum(col), 0))).scalar_one()
        tbl = model.__table__
        pg_sum = pg_conn.execute(select(func.coalesce(func.sum(tbl.c[col.name]), 0))).scalar_one()
        src_dec = Decimal(str(src_sum)).quantize(Decimal("0.01"))
        pg_dec = Decimal(str(pg_sum)).quantize(Decimal("0.01"))
        if src_dec != pg_dec:
            mismatches.append(f"{label}: source={src_dec} != target={pg_dec}")
    return mismatches


def run_migration() -> int:
    load_dotenv(ROOT_DIR / ".env", override=False)

    try:
        pg_url = normalize_postgres_url(os.environ.get("TEST_DATABASE_URL", ""))
    except RuntimeError as exc:
        print(f"[ERROR] {exc}")
        return 1

    print("=== AL JANNAT STORE: SQLite -> PostgreSQL Migration ===")
    print(f"Source SQLite (read-only): {SOURCE_DB_PATH}")
    print("Target PostgreSQL: TEST_DATABASE_URL (connection string hidden)")

    sqlite_engine = build_sqlite_readonly_engine(SOURCE_DB_PATH)
    pg_engine = create_engine(pg_url, pool_pre_ping=True)

    SqliteSession = sessionmaker(bind=sqlite_engine)

    try:
        # 1. Create target schema using existing SQLAlchemy metadata
        print("\n[1/5] Ensuring target schema via SQLAlchemy metadata...")
        Base.metadata.create_all(bind=pg_engine)

        with SqliteSession() as src_session:
            source_rows: dict[str, list[dict[str, Any]]] = {}
            for model in MIGRATION_MODELS:
                order_col = getattr(model, "id")
                objs = src_session.execute(select(model).order_by(order_col.asc())).scalars().all()
                source_rows[model.__tablename__] = [_coerce_row_dict(model, o) for o in objs]

            # 2. Single-transaction atomic migration (rollback on any failure)
            print("[2/5] Checking target tables are empty and inserting records...")
            with pg_engine.begin() as pg_conn:
                verify_target_empty(pg_conn)

                tx_self_refs: list[tuple[int, int]] = []
                for model in MIGRATION_MODELS:
                    table_name = model.__tablename__
                    rows = source_rows[table_name]
                    if not rows:
                        continue

                    table = model.__table__
                    if table_name == "transactions":
                        # Insert without reference_tx_id first so self-references work in any order
                        insert_rows = []
                        for r in rows:
                            r_copy = dict(r)
                            if r_copy.get("reference_tx_id") is not None:
                                tx_self_refs.append((r_copy["id"], r_copy["reference_tx_id"]))
                                r_copy["reference_tx_id"] = None
                            insert_rows.append(r_copy)
                        pg_conn.execute(table.insert(), insert_rows)
                        for tx_id, ref_id in tx_self_refs:
                            pg_conn.execute(
                                table.update()
                                .where(table.c.id == tx_id)
                                .values(reference_tx_id=ref_id)
                            )
                    else:
                        pg_conn.execute(table.insert(), rows)

                # 3. Reset PostgreSQL sequences
                print("[3/5] Resetting PostgreSQL sequences...")
                seq_updates = reset_postgres_sequences(pg_conn)

                # 4. Verify row counts
                print("[4/5] Verifying row counts and decimal totals...")
                summary_rows: list[tuple[str, int, int]] = []
                count_mismatches: list[str] = []
                for table_name in TABLE_ORDER:
                    table = Base.metadata.tables[table_name]
                    src_cnt = len(source_rows[table_name])
                    pg_cnt = int(
                        pg_conn.execute(select(func.count()).select_from(table)).scalar_one()
                    )
                    summary_rows.append((table_name, src_cnt, pg_cnt))
                    if src_cnt != pg_cnt:
                        count_mismatches.append(f"{table_name}: source={src_cnt} != target={pg_cnt}")

                if count_mismatches:
                    raise RuntimeError("Row count mismatch: " + "; ".join(count_mismatches))

                dec_mismatches = verify_decimal_totals(src_session, pg_conn)
                if dec_mismatches:
                    raise RuntimeError("Decimal sum mismatch: " + "; ".join(dec_mismatches))

                # 5. Verify foreign-key integrity
                print("[5/5] Verifying foreign-key integrity...")
                fk_errors = verify_foreign_keys(pg_conn)
                if fk_errors:
                    raise RuntimeError("Foreign-key integrity errors: " + "; ".join(fk_errors))

        # Print clear migration summary
        print("\n=== MIGRATION SUMMARY (COMMITTED) ===")
        print(f"{'Table':<26} {'SQLite':>8} {'Postgres':>10} {'Status':>10}")
        print("-" * 58)
        for tbl, s_cnt, p_cnt in summary_rows:
            print(f"{tbl:<26} {s_cnt:>8} {p_cnt:>10} {'OK':>10}")
        print("-" * 58)
        print(f"Sequences reset: {len(seq_updates)} tables")
        print("Decimal sums verified: customers.credit_limit, transactions.amount, payments.amount")
        print("Foreign-key integrity: 7/7 checks passed (0 orphan rows)")
        print("SQLite backup database: untouched (read-only)")
        return 0

    except Exception as exc:
        print(f"\n[FAILED - ROLLED BACK] {redact_secrets(str(exc))}")
        return 1
    finally:
        sqlite_engine.dispose()
        pg_engine.dispose()


if __name__ == "__main__":
    sys.exit(run_migration())
