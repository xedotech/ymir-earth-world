"""Scale-Ready Compute Fabric: Content-Addressed Result Cache, Bounded Async Job Queue & Tier Rate Limiter."""

from __future__ import annotations

import os
import threading
import time
import uuid
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, ClassVar

from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import AccessTier, PackRunResult, sha256_of
from ymir.packs import get_pack


class ResultCache:
    """Thread-safe content-addressed LRU cache keyed by canonical inputs_sha256."""

    def __init__(self, max_entries: int = 2048) -> None:
        self.max_entries = max_entries
        self._store: OrderedDict[str, PackRunResult] = OrderedDict()
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0

    def get(self, key: str) -> PackRunResult | None:
        with self._lock:
            val = self._store.get(key)
            if val is not None:
                self._store.move_to_end(key)
                self.hits += 1
                return val
            self.misses += 1
            return None

    def put(self, key: str, result: PackRunResult) -> None:
        with self._lock:
            self._store[key] = result
            self._store.move_to_end(key)
            while len(self._store) > self.max_entries:
                self._store.popitem(last=False)

    def stats(self) -> dict[str, Any]:
        with self._lock:
            total = self.hits + self.misses
            return {
                "entries": len(self._store),
                "max_entries": self.max_entries,
                "hits": self.hits,
                "misses": self.misses,
                "hit_rate_pct": round((self.hits / total * 100.0), 2) if total else 0.0,
            }


class TierRateLimiter:
    """Sliding-window per-client rate limiter scaled by AccessTier."""

    LIMITS_PER_MIN: ClassVar[dict[AccessTier, int]] = {
        AccessTier.T0_OPEN: 40,
        AccessTier.T1_VERIFIED_PRO: 240,
        AccessTier.T2_INSTITUTIONAL: 1200,
    }

    def __init__(self) -> None:
        self._windows: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, client_key: str, tier: AccessTier) -> tuple[bool, int]:
        limit = self.LIMITS_PER_MIN.get(tier, 40)
        now = time.monotonic()
        cutoff = now - 60.0
        with self._lock:
            q = self._windows.setdefault(client_key, deque())
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= limit:
                return False, 0
            q.append(now)
            return True, limit - len(q)


@dataclass
class JobRecord:
    job_id: str
    pack_id: str
    tier: str
    status: str = "queued"  # queued | running | completed | failed
    cache_hit: bool = False
    created_at: str = field(default_factory=lambda: datetime.now(UTC).isoformat())
    completed_at: str | None = None
    run_id: str | None = None
    result: dict[str, Any] | None = None
    error: str | None = None


class ComputeFabric:
    """Orchestrates cached synchronous and bounded async solver execution for multi-user load."""

    def __init__(self, ledger: ClaimLedger, max_workers: int | None = None) -> None:
        self.ledger = ledger
        workers = max_workers or max(2, min(8, (os.cpu_count() or 4)))
        self.pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="ymir-solver")
        self.cache = ResultCache(max_entries=2048)
        self.rate_limiter = TierRateLimiter()
        self._jobs: OrderedDict[str, JobRecord] = OrderedDict()
        self._jobs_lock = threading.Lock()
        self._latencies_ms: deque[float] = deque(maxlen=500)

    def _cache_key(self, pack_id: str, spec: dict[str, Any]) -> str:
        pack = get_pack(pack_id)
        normalized = pack.build_input(spec)
        return sha256_of(
            {
                "pack_id": pack.pack_id,
                "solver": pack.solver_name,
                "solver_version": pack.solver_version,
                "inputs": normalized,
            }
        )

    def execute_pack(
        self,
        pack_id: str,
        spec: dict[str, Any],
        tier: AccessTier = AccessTier.T1_VERIFIED_PRO,
        proposed_by: str = "api:direct",
        use_cache: bool = True,
    ) -> tuple[PackRunResult, bool]:
        pack = get_pack(pack_id)
        if use_cache:
            key = self._cache_key(pack_id, spec)
            cached = self.cache.get(key)
            if cached is not None:
                return cached, True

        result = pack.execute(spec, ledger=self.ledger, tier=tier, proposed_by=proposed_by)
        self._latencies_ms.append(result.wall_time_ms)
        if use_cache:
            self.cache.put(result.inputs_sha256, result)
        return result, False

    def submit_job(
        self,
        pack_id: str,
        spec: dict[str, Any],
        tier: AccessTier = AccessTier.T1_VERIFIED_PRO,
        proposed_by: str = "api:async_job",
    ) -> JobRecord:
        job_id = f"job_{uuid.uuid4().hex[:12]}"
        rec = JobRecord(job_id=job_id, pack_id=pack_id, tier=tier.value)
        with self._jobs_lock:
            self._jobs[job_id] = rec
            while len(self._jobs) > 500:
                self._jobs.popitem(last=False)

        def _worker() -> None:
            rec.status = "running"
            try:
                res, hit = self.execute_pack(pack_id, spec, tier=tier, proposed_by=proposed_by)
                rec.status = "completed"
                rec.cache_hit = hit
                rec.run_id = res.run_id
                rec.result = res.model_dump()
            except Exception as exc:  # noqa: BLE001
                rec.status = "failed"
                rec.error = str(exc)
            finally:
                rec.completed_at = datetime.now(UTC).isoformat()

        self.pool.submit(_worker)
        return rec

    def get_job(self, job_id: str) -> JobRecord | None:
        with self._jobs_lock:
            return self._jobs.get(job_id)

    def list_jobs(self, limit: int = 25) -> list[dict[str, Any]]:
        with self._jobs_lock:
            items = list(self._jobs.values())[-limit:]
        return [
            {
                "job_id": j.job_id,
                "pack_id": j.pack_id,
                "tier": j.tier,
                "status": j.status,
                "cache_hit": j.cache_hit,
                "run_id": j.run_id,
                "created_at": j.created_at,
                "completed_at": j.completed_at,
                "error": j.error,
            }
            for j in reversed(items)
        ]

    def metrics(self) -> dict[str, Any]:
        lats = sorted(self._latencies_ms)
        p50 = lats[len(lats) // 2] if lats else 0.0
        p95 = lats[int(len(lats) * 0.95)] if lats else 0.0
        with self._jobs_lock:
            active_jobs = sum(1 for j in self._jobs.values() if j.status in ("queued", "running"))
            total_jobs = len(self._jobs)
        return {
            "cache": self.cache.stats(),
            "jobs": {"active": active_jobs, "tracked_total": total_jobs},
            "solver_latency_ms": {"p50": round(p50, 2), "p95": round(p95, 2), "samples": len(lats)},
            "database_mode": "postgres" if os.getenv("YMIR_DATABASE_URL", "").startswith("postgres") else "sqlite-wal-local",
        }
