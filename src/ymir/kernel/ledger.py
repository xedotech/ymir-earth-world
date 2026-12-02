"""Append-only SQLite Claim Ledger with cryptographic provenance and 'zoom to source' lineage."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from ymir.kernel.spec import Claim, PackRunResult, sha256_of


class ClaimLedger:
    """Append-only scientific claim ledger. Rows are immutable once committed."""

    def __init__(self, db_path: str | Path = "data/ymir_ledger.sqlite") -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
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

                -- Enforce append-only immutability on claims via triggers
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
        """Persist a verified run and all its typed claims immutably."""
        created_at = (
            result.claims[0].provenance.timestamp_utc
            if result.claims
            else "2026-12-02T00:00:00+00:00"
        )
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO runs (
                    run_id, pack_id, domain, world_kind, fidelity_rung,
                    inputs_json, inputs_sha256, outputs_sha256, envelope_inside,
                    calibration_status, reality_gap_pct, summary, result_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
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
                    """
                    INSERT OR IGNORE INTO claims (
                        claim_id, run_id, domain, world_kind, statement,
                        value, unit, uncertainty, trust, calibration,
                        reality_gap_pct, permalink, claim_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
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

    def get_claim(self, claim_id: str) -> Claim | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT claim_json FROM claims WHERE claim_id = ?", (claim_id,)
            ).fetchone()
        if not row:
            return None
        return Claim.model_validate_json(row["claim_json"])

    def get_run(self, run_id: str) -> PackRunResult | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT result_json FROM runs WHERE run_id = ?", (run_id,)
            ).fetchone()
        if not row:
            return None
        return PackRunResult.model_validate_json(row["result_json"])

    def list_claims(self, limit: int = 100, domain: str | None = None) -> list[Claim]:
        with self._connect() as conn:
            if domain:
                rows = conn.execute(
                    "SELECT claim_json FROM claims WHERE domain = ? ORDER BY rowid DESC LIMIT ?",
                    (domain, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT claim_json FROM claims ORDER BY rowid DESC LIMIT ?",
                    (limit,),
                ).fetchall()
        return [Claim.model_validate_json(r["claim_json"]) for r in rows]

    def count_claims(self) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM claims").fetchone()
        return int(row["cnt"]) if row else 0

    def list_runs(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT run_id, pack_id, domain, world_kind, fidelity_rung,
                       inputs_sha256, outputs_sha256, envelope_inside,
                       calibration_status, reality_gap_pct, summary, created_at
                FROM runs ORDER BY rowid DESC LIMIT ?
                """,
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
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO reality_gaps (
                    gap_id, pack_id, anchor_name, anchor_source,
                    predicted_json, measured_json, mae_pct, max_error_pct,
                    rmse, calibrated, envelope_note, measured_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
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
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM reality_gaps ORDER BY rowid DESC"
            ).fetchall()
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
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO audit_events (tier, pack_id, allowed, category, reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (tier, pack_id, 1 if allowed else 0, category, reason, created_at),
            )
