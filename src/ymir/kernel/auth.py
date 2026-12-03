"""Multi-tenant API Key Authentication, Tier Authorization & Usage Metering for Public Cloud Alpha (SQLite + PostgreSQL)."""

from __future__ import annotations

import hashlib
import os
import secrets
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ymir.kernel.spec import AccessTier

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:  # pragma: no cover
    psycopg = None  # type: ignore[assignment]
    dict_row = None  # type: ignore[assignment]


def _hash_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


class AuthManager:
    """Manages SHA-256 hashed API keys, organization tiers, and per-key solver call metering."""

    def __init__(
        self,
        db_path: str | Path = "data/ymir_ledger.sqlite",
        database_url: str | None = None,
        require_auth: bool | None = None,
    ) -> None:
        env_url = database_url if database_url is not None else os.getenv("YMIR_DATABASE_URL", "")
        self.database_url = env_url.strip()
        self.is_postgres = self.database_url.startswith(("postgres://", "postgresql://"))
        self.db_path = Path(db_path)
        if not self.is_postgres:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        if require_auth is not None:
            self.require_auth = require_auth
        else:
            self.require_auth = os.getenv("YMIR_REQUIRE_AUTH", "false").lower() in {"1", "true", "yes"}
        self._init_table()

    @property
    def backend_name(self) -> str:
        return "postgresql" if self.is_postgres else "sqlite-wal"

    @contextmanager
    def _connect(self) -> Iterator[Any]:
        if self.is_postgres:
            if psycopg is None:
                raise RuntimeError("psycopg is required for PostgreSQL mode.")
            conn = psycopg.connect(self.database_url, row_factory=dict_row)
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()
        else:
            conn = sqlite3.connect(str(self.db_path), timeout=15.0)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA busy_timeout=15000;")
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()

    def _p(self, sql: str) -> str:
        return sql.replace("?", "%s") if self.is_postgres else sql

    def _init_table(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS api_keys (
                    key_id TEXT PRIMARY KEY,
                    key_hash TEXT UNIQUE NOT NULL,
                    key_prefix TEXT NOT NULL,
                    owner_name TEXT NOT NULL,
                    organization TEXT NOT NULL,
                    tier TEXT NOT NULL,
                    calls_used INTEGER NOT NULL DEFAULT 0,
                    active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL
                );
                """
            )

    def create_key(
        self,
        owner_name: str,
        organization: str = "Independent Lab",
        tier: AccessTier = AccessTier.T1_VERIFIED_PRO,
    ) -> dict[str, Any]:
        clean_owner = owner_name.strip() or "Researcher"
        clean_org = organization.strip() or "Independent Lab"
        raw_secret = f"ymir_{secrets.token_urlsafe(24)}"
        key_id = f"key_{secrets.token_hex(6)}"
        key_prefix = raw_secret[:12] + "…"
        now = datetime.now(UTC).isoformat()
        with self._connect() as conn:
            conn.execute(
                self._p(
                    """
                    INSERT INTO api_keys (key_id, key_hash, key_prefix, owner_name, organization, tier, calls_used, active, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)
                    """
                ),
                (key_id, _hash_key(raw_secret), key_prefix, clean_owner, clean_org, tier.value, now),
            )
        return {
            "key_id": key_id,
            "api_key": raw_secret,  # Shown once on creation!
            "key_prefix": key_prefix,
            "owner_name": clean_owner,
            "organization": clean_org,
            "tier": tier.value,
            "calls_used": 0,
            "active": True,
            "created_at": now,
        }

    def verify_key(self, raw_key: str | None) -> tuple[bool, AccessTier, dict[str, Any] | None]:
        """Validate an API key and increment call metering. In open local alpha mode, anonymous requests default to T1."""
        if not raw_key:
            if self.require_auth:
                return False, AccessTier.T0_OPEN, None
            return True, AccessTier.T1_VERIFIED_PRO, None

        kh = _hash_key(raw_key.strip())
        with self._connect() as conn:
            row = conn.execute(
                self._p(
                    "SELECT key_id, owner_name, organization, tier, calls_used, active FROM api_keys WHERE key_hash = ?"
                ),
                (kh,),
            ).fetchone()
            if not row or not row["active"]:
                return False, AccessTier.T0_OPEN, None
            conn.execute(
                self._p("UPDATE api_keys SET calls_used = calls_used + 1 WHERE key_id = ?"),
                (row["key_id"],),
            )
        tier = AccessTier(row["tier"])
        info = dict(row)
        info["calls_used"] = int(info["calls_used"]) + 1
        info["active"] = bool(info["active"])
        return True, tier, info

    def revoke_key(self, key_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                self._p("UPDATE api_keys SET active = 0 WHERE key_id = ?"),
                (key_id,),
            )
            return cur.rowcount > 0

    def list_keys(self) -> list[dict[str, Any]]:
        order_col = "created_at DESC" if self.is_postgres else "rowid DESC"
        with self._connect() as conn:
            rows = conn.execute(
                f"SELECT key_id, key_prefix, owner_name, organization, tier, calls_used, active, created_at FROM api_keys ORDER BY {order_col} LIMIT 50"
            ).fetchall()
        return [{**dict(r), "active": bool(r["active"])} for r in rows]
