"""
Admin CLI for the license server. Run on the SAME machine/DB as the server
(or point LICENSE_DB_PATH at the same licenses.db file).

Examples:
  python admin.py create-key --days 30 --note "order #123"
  python admin.py list
  python admin.py revoke ABCD1234EFGH5678
  python admin.py unrevoke ABCD1234EFGH5678
  python admin.py reset-hwid ABCD1234EFGH5678
  python admin.py extend ABCD1234EFGH5678 --days 30
"""
import argparse
import os
import secrets
import sqlite3
import string
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from dotenv import load_dotenv

WEBSITE_ROOT = Path(__file__).resolve().parent
load_dotenv(WEBSITE_ROOT / ".env")

configured_db_path = Path(os.environ.get("LICENSE_DB_PATH", "licenses.db")).expanduser()
DB_PATH = str(
    configured_db_path
    if configured_db_path.is_absolute()
    else WEBSITE_ROOT / configured_db_path
)
ALLOWED_DAYS = {30, 180, 270, 365}


def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with closing(db()) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS licenses (
                key TEXT PRIMARY KEY, hwid TEXT, status TEXT NOT NULL DEFAULT 'active',
                expires_at TEXT NOT NULL, created_at TEXT NOT NULL, activated_at TEXT,
                last_seen_at TEXT, activation_count INTEGER NOT NULL DEFAULT 0, note TEXT,
                email TEXT, payment_provider TEXT, provider_event_id TEXT,
                plan TEXT NOT NULL DEFAULT 'paid',
                blocked_attempts INTEGER NOT NULL DEFAULT 0,
                last_blocked_hwid TEXT, last_blocked_at TEXT
            )
        """)
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(licenses)")}
        for column, definition in (
            ("email", "TEXT"),
            ("payment_provider", "TEXT"),
            ("provider_event_id", "TEXT"),
            ("plan", "TEXT NOT NULL DEFAULT 'paid'"),
            ("blocked_attempts", "INTEGER NOT NULL DEFAULT 0"),
            ("last_blocked_hwid", "TEXT"),
            ("last_blocked_at", "TEXT"),
        ):
            if column not in columns:
                conn.execute(f"ALTER TABLE licenses ADD COLUMN {column} {definition}")
        conn.commit()


def gen_key() -> str:
    alphabet = string.ascii_uppercase + string.digits
    return "-".join("".join(secrets.choice(alphabet) for _ in range(5)) for _ in range(4))


def create_key(days: int, note: str):
    if days not in ALLOWED_DAYS:
        raise SystemExit(f"--days must be one of {sorted(ALLOWED_DAYS)} (30/180/270/365)")
    key = gen_key()
    now = datetime.now(timezone.utc)
    expires = now + timedelta(days=days)
    with closing(db()) as conn:
        conn.execute(
            "INSERT INTO licenses (key, status, expires_at, created_at, note) VALUES (?,?,?,?,?)",
            (key, "active", expires.isoformat(), now.isoformat(), note),
        )
        conn.commit()
    print(f"Key:     {key}")
    print(f"Expires: {expires.strftime('%Y-%m-%d')} UTC ({days} days)")
    print("Give this key to the customer. It activates on their first private registry access.")


def list_keys():
    with closing(db()) as conn:
        rows = conn.execute("SELECT * FROM licenses ORDER BY created_at DESC").fetchall()
    for r in rows:
        print(f"{r['key']}  status={r['status']:10s}  expires={r['expires_at'][:10]}  "
              f"hwid={r['hwid'] or '-':16s}  note={r['note'] or ''}")
        if r["blocked_attempts"]:
            print(f"  blocked_attempts={r['blocked_attempts']}  "
                  f"last_blocked_hwid={r['last_blocked_hwid'] or '-'}  "
                  f"last_blocked_at={r['last_blocked_at'] or '-'}")


def set_status(key: str, status: str):
    with closing(db()) as conn:
        cur = conn.execute("UPDATE licenses SET status=? WHERE key=?", (status, key))
        conn.commit()
        if cur.rowcount == 0:
            raise SystemExit("no such key")
    print(f"{key} -> {status}")


def reset_hwid(key: str):
    with closing(db()) as conn:
        cur = conn.execute(
            "UPDATE licenses SET hwid=NULL, activated_at=NULL WHERE key=? AND plan != 'trial'",
            (key,),
        )
        conn.commit()
        if cur.rowcount == 0:
            row = conn.execute("SELECT plan FROM licenses WHERE key=?", (key,)).fetchone()
            if row and row["plan"] == "trial":
                raise SystemExit("Device reset is only available on paid plans.")
            raise SystemExit("no such key")
    print(f"{key}: hwid lock cleared; it will activate on whichever PC uses it next")


def extend(key: str, days: int):
    with closing(db()) as conn:
        row = conn.execute("SELECT expires_at FROM licenses WHERE key=?", (key,)).fetchone()
        if row is None:
            raise SystemExit("no such key")
        base = max(datetime.fromisoformat(row["expires_at"]), datetime.now(timezone.utc))
        new_expiry = base + timedelta(days=days)
        conn.execute("UPDATE licenses SET expires_at=? WHERE key=?", (new_expiry.isoformat(), key))
        conn.commit()
    print(f"{key}: now expires {new_expiry.strftime('%Y-%m-%d')} UTC")


def main():
    init_db()
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("create-key")
    c.add_argument("--days", type=int, required=True, choices=sorted(ALLOWED_DAYS))
    c.add_argument("--note", default="")

    sub.add_parser("list")

    r = sub.add_parser("revoke"); r.add_argument("key")
    u = sub.add_parser("unrevoke"); u.add_argument("key")
    h = sub.add_parser("reset-hwid"); h.add_argument("key")
    e = sub.add_parser("extend"); e.add_argument("key"); e.add_argument("--days", type=int, required=True)

    args = p.parse_args()
    if args.cmd == "create-key":
        create_key(args.days, args.note)
    elif args.cmd == "list":
        list_keys()
    elif args.cmd == "revoke":
        set_status(args.key, "revoked")
    elif args.cmd == "unrevoke":
        set_status(args.key, "active")
    elif args.cmd == "reset-hwid":
        reset_hwid(args.key)
    elif args.cmd == "extend":
        extend(args.key, args.days)


if __name__ == "__main__":
    main()
