from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, tzinfo
from pathlib import Path
from threading import Barrier

import pytest

import ymir.kernel.ledger as ledger_module
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import sha256_of

STORAGE_PLAN = {
    "kind": "storage_addition",
    "plan_id": "store-1",
    "revision": 1,
    "capacity_kwh": 30.0,
}


def test_plan_revision_survives_reopen_and_republication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Clock:
        current = datetime(2026, 1, 1, tzinfo=UTC)

        @classmethod
        def now(cls, tz: tzinfo) -> datetime:
            return cls.current.astimezone(tz)

    monkeypatch.setattr(ledger_module, "datetime", Clock)
    db_path = tmp_path / "plans.sqlite"
    ledger = ClaimLedger(db_path, database_url="")
    published = ledger.put_plan_revision(STORAGE_PLAN)
    assert published == {
        "digest": sha256_of(STORAGE_PLAN),
        "revision": STORAGE_PLAN,
        "published_at_utc": Clock.current.isoformat(),
    }

    Clock.current = datetime(2026, 1, 2, tzinfo=UTC)
    reopened = ClaimLedger(db_path, database_url="")
    assert reopened.get_plan_revision(published["digest"]) == published
    reordered = dict(reversed(list(STORAGE_PLAN.items())))
    assert reopened.put_plan_revision(reordered) == published


def test_distinct_plan_revisions_keep_their_original_records(tmp_path: Path) -> None:
    ledger = ClaimLedger(tmp_path / "plans.sqlite", database_url="")
    newer = {**STORAGE_PLAN, "revision": 2, "capacity_kwh": 60.0}
    alternative = {**newer, "capacity_kwh": 75.0}
    revisions = [STORAGE_PLAN, newer, alternative]
    stored = [ledger.put_plan_revision(revision) for revision in revisions]

    assert len({record["digest"] for record in stored}) == len(revisions)
    for record, revision in zip(stored, revisions, strict=True):
        assert record["digest"] == sha256_of(revision)
        assert record["revision"] == revision
        assert ledger.get_plan_revision(record["digest"]) == record
    assert ledger.get_plan_revision(sha256_of({})) is None


def test_concurrent_publication_preserves_one_record(tmp_path: Path) -> None:
    db_path = tmp_path / "plans.sqlite"
    ledgers = [ClaimLedger(db_path, database_url="") for _ in range(8)]
    start = Barrier(len(ledgers))

    def publish(ledger: ClaimLedger) -> dict:
        start.wait(timeout=10)
        return ledger.put_plan_revision(STORAGE_PLAN)

    with ThreadPoolExecutor(max_workers=len(ledgers)) as pool:
        records = list(pool.map(publish, ledgers))

    first = records[0]
    assert all(record == first for record in records)
    assert ClaimLedger(db_path, database_url="").get_plan_revision(first["digest"]) == first
