"""Append-only Dual-Backend Claim Ledger (SQLite WAL local-first + PostgreSQL Cloud Scale via YMIR_DATABASE_URL)."""

from __future__ import annotations

import json
import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from ymir.kernel.chain_context import ChainContext, validate_context_record
from ymir.kernel.spec import Claim, PackRunResult, sha256_of

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:  # pragma: no cover
    psycopg = None  # type: ignore[assignment]
    dict_row = None  # type: ignore[assignment]


class ChainContextPersistenceError(RuntimeError):
    """The numerical run may exist, but chain evidence did not commit."""


class ClaimLedger:
    """Append-only scientific claim ledger supporting local SQLite WAL and cloud PostgreSQL seamlessly."""

    def __init__(self, db_path: str | Path = "data/ymir_ledger.sqlite", database_url: str | None = None) -> None:
        env_url = database_url if database_url is not None else os.getenv("YMIR_DATABASE_URL", "")
        self.database_url = env_url.strip()
        self.is_postgres = self.database_url.startswith(("postgres://", "postgresql://"))
        self.db_path = Path(db_path)
        if not self.is_postgres:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    @property
    def backend_name(self) -> str:
        return "postgresql" if self.is_postgres else "sqlite-wal"

    @contextmanager
    def _conn(self) -> Iterator[Any]:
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
            conn.execute("PRAGMA foreign_keys=ON;")
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()

    def _p(self, sql: str) -> str:
        """Convert SQLite '?' placeholders to PostgreSQL '%s' when running on Postgres."""
        return sql.replace("?", "%s") if self.is_postgres else sql

    def _init_db(self) -> None:
        if self.is_postgres:
            with self._conn() as conn, conn.cursor() as cur:
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS runs (
                        run_id TEXT PRIMARY KEY,
                        pack_id TEXT NOT NULL,
                        domain TEXT NOT NULL,
                        world_kind TEXT NOT NULL,
                        fidelity_rung TEXT NOT NULL,
                        inputs_json TEXT NOT NULL,
                        inputs_sha256 TEXT NOT NULL,
                        outputs_sha256 TEXT NOT NULL,
                        envelope_inside INTEGER NOT NULL,
                        calibration_status TEXT NOT NULL,
                        reality_gap_pct DOUBLE PRECISION,
                        summary TEXT NOT NULL,
                        result_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS claims (
                        claim_id TEXT PRIMARY KEY,
                        run_id TEXT NOT NULL REFERENCES runs(run_id),
                        domain TEXT NOT NULL,
                        world_kind TEXT NOT NULL,
                        statement TEXT NOT NULL,
                        value DOUBLE PRECISION NOT NULL,
                        unit TEXT NOT NULL,
                        uncertainty DOUBLE PRECISION NOT NULL,
                        trust TEXT NOT NULL,
                        calibration TEXT NOT NULL,
                        reality_gap_pct DOUBLE PRECISION,
                        permalink TEXT NOT NULL,
                        claim_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS chain_contexts (
                        context_id TEXT PRIMARY KEY,
                        run_id TEXT NOT NULL REFERENCES runs(run_id),
                        payload_json TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS reality_gaps (
                        gap_id TEXT PRIMARY KEY,
                        pack_id TEXT NOT NULL,
                        anchor_name TEXT NOT NULL,
                        anchor_source TEXT NOT NULL,
                        predicted_json TEXT NOT NULL,
                        measured_json TEXT NOT NULL,
                        mae_pct DOUBLE PRECISION NOT NULL,
                        max_error_pct DOUBLE PRECISION NOT NULL,
                        rmse DOUBLE PRECISION NOT NULL,
                        calibrated INTEGER NOT NULL,
                        envelope_note TEXT NOT NULL,
                        measured_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS audit_events (
                        event_id SERIAL PRIMARY KEY,
                        tier TEXT NOT NULL,
                        pack_id TEXT NOT NULL,
                        allowed INTEGER NOT NULL,
                        category TEXT,
                        reason TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE OR REPLACE FUNCTION ymir_prevent_claim_mutation() RETURNS trigger AS $$
                    BEGIN
                        RAISE EXCEPTION 'ClaimLedger is append-only: % cannot be modified or deleted', TG_TABLE_NAME;
                    END;
                    $$ LANGUAGE plpgsql;
                    DROP TRIGGER IF EXISTS prevent_chain_context_mutation ON chain_contexts;
                    CREATE TRIGGER prevent_chain_context_mutation
                    BEFORE UPDATE OR DELETE ON chain_contexts
                    FOR EACH ROW EXECUTE FUNCTION ymir_prevent_claim_mutation();
                    DROP TRIGGER IF EXISTS prevent_claim_mutation ON claims;
                    CREATE TRIGGER prevent_claim_mutation
                    BEFORE UPDATE OR DELETE ON claims
                    FOR EACH ROW EXECUTE FUNCTION ymir_prevent_claim_mutation();
                    """
                )
        else:
            with self._conn() as conn:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS runs (
                        run_id TEXT PRIMARY KEY,
                        pack_id TEXT NOT NULL,
                        domain TEXT NOT NULL,
                        world_kind TEXT NOT NULL,
                        fidelity_rung TEXT NOT NULL,
                        inputs_json TEXT NOT NULL,
                        inputs_sha256 TEXT NOT NULL,
                        outputs_sha256 TEXT NOT NULL,
                        envelope_inside INTEGER NOT NULL,
                        calibration_status TEXT NOT NULL,
                        reality_gap_pct REAL,
                        summary TEXT NOT NULL,
                        result_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS claims (
                        claim_id TEXT PRIMARY KEY,
                        run_id TEXT NOT NULL,
                        domain TEXT NOT NULL,
                        world_kind TEXT NOT NULL,
                        statement TEXT NOT NULL,
                        value REAL NOT NULL,
                        unit TEXT NOT NULL,
                        uncertainty REAL NOT NULL,
                        trust TEXT NOT NULL,
                        calibration TEXT NOT NULL,
                        reality_gap_pct REAL,
                        permalink TEXT NOT NULL,
                        claim_json TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        FOREIGN KEY (run_id) REFERENCES runs(run_id)
                    );
                    CREATE TABLE IF NOT EXISTS chain_contexts (
                        context_id TEXT PRIMARY KEY,
                        run_id TEXT NOT NULL REFERENCES runs(run_id),
                        payload_json TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS reality_gaps (
                        gap_id TEXT PRIMARY KEY,
                        pack_id TEXT NOT NULL,
                        anchor_name TEXT NOT NULL,
                        anchor_source TEXT NOT NULL,
                        predicted_json TEXT NOT NULL,
                        measured_json TEXT NOT NULL,
                        mae_pct REAL NOT NULL,
                        max_error_pct REAL NOT NULL,
                        rmse REAL NOT NULL,
                        calibrated INTEGER NOT NULL,
                        envelope_note TEXT NOT NULL,
                        measured_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS audit_events (
                        event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                        tier TEXT NOT NULL,
                        pack_id TEXT NOT NULL,
                        allowed INTEGER NOT NULL,
                        category TEXT,
                        reason TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TRIGGER IF NOT EXISTS prevent_chain_context_update
                    BEFORE UPDATE ON chain_contexts
                    BEGIN
                        SELECT RAISE(ABORT, 'ClaimLedger is append-only: chain contexts cannot be updated');
                    END;
                    CREATE TRIGGER IF NOT EXISTS prevent_chain_context_delete
                    BEFORE DELETE ON chain_contexts
                    BEGIN
                        SELECT RAISE(ABORT, 'ClaimLedger is append-only: chain contexts cannot be deleted');
                    END;
                    CREATE TRIGGER IF NOT EXISTS prevent_claim_update
                    BEFORE UPDATE ON claims
                    BEGIN
                        SELECT RAISE(ABORT, 'ClaimLedger is append-only: claims cannot be updated');
                    END;
                    CREATE TRIGGER IF NOT EXISTS prevent_claim_delete
                    BEFORE DELETE ON claims
                    BEGIN
                        SELECT RAISE(ABORT, 'ClaimLedger is append-only: claims cannot be deleted');
                    END;
                    """
                )

    def record_run(self, result: PackRunResult) -> str:
        created_at = (
            result.claims[0].provenance.timestamp_utc
            if result.claims
            else "2026-12-02T00:00:00+00:00"
        )
        run_sql = (
            """
            INSERT INTO runs (
                run_id, pack_id, domain, world_kind, fidelity_rung,
                inputs_json, inputs_sha256, outputs_sha256, envelope_inside,
                calibration_status, reality_gap_pct, summary, result_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (run_id) DO NOTHING
            """
        )
        claim_sql = (
            """
            INSERT INTO claims (
                claim_id, run_id, domain, world_kind, statement,
                value, unit, uncertainty, trust, calibration,
                reality_gap_pct, permalink, claim_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (claim_id) DO NOTHING
            """
        )
        with self._conn() as conn:
            conn.execute(
                self._p(run_sql),
                (
                    result.run_id,
                    result.pack_id,
                    result.domain.value,
                    result.world_kind.value,
                    result.fidelity_rung.value,
                    json.dumps(result.inputs, sort_keys=True),
                    result.inputs_sha256,
                    result.outputs_sha256,
                    1 if result.envelope_inside else 0,
                    result.calibration_status.value,
                    result.reality_gap_pct,
                    result.summary,
                    result.model_dump_json(),
                    created_at,
                ),
            )
            for claim in result.claims:
                if not claim.permalink:
                    claim.permalink = f"/x/{claim.claim_id}"
                conn.execute(
                    self._p(claim_sql),
                    (
                        claim.claim_id,
                        claim.run_id,
                        claim.domain.value,
                        claim.world_kind.value,
                        claim.statement,
                        claim.quantity.value,
                        claim.quantity.unit,
                        claim.quantity.uncertainty,
                        claim.trust.value,
                        claim.calibration.value,
                        claim.reality_gap_pct,
                        claim.permalink,
                        claim.model_dump_json(),
                        claim.provenance.timestamp_utc,
                    ),
                )
        return result.run_id

    def record_chain_contexts(self, contexts: list[ChainContext]) -> None:
        """Commit complete context graph atomically; never update numerical or historical rows."""
        available: dict[str, ChainContext] = {}
        try:
            with self._conn() as conn:
                for context in contexts:
                    validate_context_record(context, available)
                    row = conn.execute(
                        self._p("SELECT result_json FROM runs WHERE run_id = ?"), (context.run_id,)
                    ).fetchone()
                    if row is None or not context.matches_result(PackRunResult.model_validate_json(row["result_json"])):
                        raise ValueError("Chain context does not match the stored numerical result.")
                    context_id = context.context_id
                    payload = context.canonical_payload()
                    conn.execute(
                        self._p(
                            "INSERT INTO chain_contexts (context_id, run_id, payload_json) VALUES (?, ?, ?) "
                            "ON CONFLICT (context_id) DO NOTHING"
                        ),
                        (context_id, context.run_id, payload),
                    )
                    saved = conn.execute(
                        self._p("SELECT payload_json FROM chain_contexts WHERE context_id = ?"), (context_id,)
                    ).fetchone()
                    if saved is None or saved["payload_json"] != payload:
                        raise ValueError("Chain context identity conflicts with its stored payload.")
                    available[context_id] = context
        except Exception as exc:
            raise ChainContextPersistenceError("Complete chain evidence could not be recorded.") from exc

    def get_chain_contexts(self, context_id: str) -> list[ChainContext]:
        """Return only the requested context and its exact ancestor closure in dependency order."""
        available: dict[str, ChainContext] = {}
        pending: set[str] = set()
        with self._conn() as conn:
            def collect(cid: str) -> None:
                if cid in available:
                    return
                if cid in pending:
                    raise ValueError("Chain context contains a cycle.")
                pending.add(cid)
                row = conn.execute(
                    self._p("SELECT payload_json FROM chain_contexts WHERE context_id = ?"), (cid,)
                ).fetchone()
                if row is None and cid == context_id:
                    raise KeyError("Chain context was not found.")
                if row is None:
                    raise ValueError("Chain context is missing a recorded ancestor.")
                context = ChainContext.model_validate_json(row["payload_json"])
                if context.context_id != cid:
                    raise ValueError("Stored chain context identity does not match its payload.")
                for binding in context.bindings:
                    collect(binding.source_context_id)
                validate_context_record(context, available)
                available[cid] = context
                pending.remove(cid)

            collect(context_id)
        return list(available.values())

    def get_claim(self, claim_id: str) -> Claim | None:
        with self._conn() as conn:
            row = conn.execute(self._p("SELECT claim_json FROM claims WHERE claim_id = ?"), (claim_id,)).fetchone()
        return Claim.model_validate_json(row["claim_json"]) if row else None

    def get_run(self, run_id: str) -> PackRunResult | None:
        with self._conn() as conn:
            row = conn.execute(self._p("SELECT result_json FROM runs WHERE run_id = ?"), (run_id,)).fetchone()
        return PackRunResult.model_validate_json(row["result_json"]) if row else None

    def list_claims(self, limit: int = 100, domain: str | None = None) -> list[Claim]:
        order_col = "created_at DESC" if self.is_postgres else "rowid DESC"
        with self._conn() as conn:
            if domain:
                rows = conn.execute(
                    self._p(f"SELECT claim_json FROM claims WHERE domain = ? ORDER BY {order_col} LIMIT ?"),
                    (domain, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    self._p(f"SELECT claim_json FROM claims ORDER BY {order_col} LIMIT ?"),
                    (limit,),
                ).fetchall()
        return [Claim.model_validate_json(r["claim_json"]) for r in rows]

    def count_claims(self) -> int:
        with self._conn() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM claims").fetchone()
        return int(row["cnt"]) if row else 0

    def list_runs(self, limit: int = 50) -> list[dict[str, Any]]:
        order_col = "created_at DESC" if self.is_postgres else "rowid DESC"
        with self._conn() as conn:
            rows = conn.execute(
                self._p(
                    f"""
                    SELECT run_id, pack_id, domain, world_kind, fidelity_rung,
                           inputs_sha256, outputs_sha256, envelope_inside,
                           calibration_status, reality_gap_pct, summary, created_at
                    FROM runs ORDER BY {order_col} LIMIT ?
                    """
                ),
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def record_reality_gap(
        self,
        pack_id: str,
        anchor_name: str,
        anchor_source: str,
        predicted: list[float],
        measured: list[float],
        mae_pct: float,
        max_error_pct: float,
        rmse: float,
        calibrated: bool,
        envelope_note: str,
        measured_at: str,
    ) -> str:
        gap_id = "gap_" + sha256_of({"pack": pack_id, "anchor": anchor_name})[:12]
        sql = """
            INSERT INTO reality_gaps (
                gap_id, pack_id, anchor_name, anchor_source,
                predicted_json, measured_json, mae_pct, max_error_pct,
                rmse, calibrated, envelope_note, measured_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (gap_id) DO UPDATE SET
                predicted_json = EXCLUDED.predicted_json,
                measured_json = EXCLUDED.measured_json,
                mae_pct = EXCLUDED.mae_pct,
                max_error_pct = EXCLUDED.max_error_pct,
                rmse = EXCLUDED.rmse,
                calibrated = EXCLUDED.calibrated,
                envelope_note = EXCLUDED.envelope_note,
                measured_at = EXCLUDED.measured_at
        """
        with self._conn() as conn:
            conn.execute(
                self._p(sql),
                (
                    gap_id,
                    pack_id,
                    anchor_name,
                    anchor_source,
                    json.dumps(predicted),
                    json.dumps(measured),
                    mae_pct,
                    max_error_pct,
                    rmse,
                    1 if calibrated else 0,
                    envelope_note,
                    measured_at,
                ),
            )
        return gap_id

    def list_reality_gaps(self) -> list[dict[str, Any]]:
        order_col = "measured_at DESC" if self.is_postgres else "rowid DESC"
        with self._conn() as conn:
            rows = conn.execute(f"SELECT * FROM reality_gaps ORDER BY {order_col}").fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            d = dict(r)
            d["predicted"] = json.loads(d.pop("predicted_json"))
            d["measured"] = json.loads(d.pop("measured_json"))
            d["calibrated"] = bool(d["calibrated"])
            out.append(d)
        return out

    def log_audit_event(
        self, tier: str, pack_id: str, allowed: bool, category: str | None, reason: str, created_at: str
    ) -> None:
        with self._conn() as conn:
            conn.execute(
                self._p(
                    """
                    INSERT INTO audit_events (tier, pack_id, allowed, category, reason, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """
                ),
                (tier, pack_id, 1 if allowed else 0, category, reason, created_at),
            )
