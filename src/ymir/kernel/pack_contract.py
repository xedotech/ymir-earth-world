"""The Pack Contract — every science/physics pack implements four strict functions."""

from __future__ import annotations

import time
from abc import ABC, abstractmethod
from datetime import UTC, datetime
from typing import Any

from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import (
    AccessTier,
    CalibrationStatus,
    CheckResult,
    Claim,
    Domain,
    FidelityRung,
    PackRunResult,
    PhysicalQuantity,
    RunProvenance,
    TrustLabel,
    ValidityEnvelope,
    WorldKind,
    sha256_of,
)
from ymir.kernel.tiers import screen_request


class PhysicsPack(ABC):
    """Base contract for all Ymir Earth World packs (Physics, Chemistry, Biology, Math, Tech, Energy)."""

    pack_id: str
    name: str
    domain: Domain
    world_kind: WorldKind = WorldKind.SETTLED_SCIENCE
    fidelity_rung: FidelityRung
    solver_name: str
    solver_version: str
    calibration_status: CalibrationStatus = CalibrationStatus.NOT_YET_CALIBRATED
    reality_gap_pct: float | None = None

    @abstractmethod
    def envelope(self) -> ValidityEnvelope:
        """Declare explicit parameter bounds, assumptions, and limitations."""

    @abstractmethod
    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        """Validate, normalize, and unit-check raw spec into deterministic solver inputs."""

    @abstractmethod
    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        """Execute real numerical / analytical / scientific solver."""

    @abstractmethod
    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        """Return (claim_descriptors, series_dict, summary_text)."""

    @abstractmethod
    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        """Run conservation, dimensional, convergence, and physical-limit verification checks."""

    def execute(
        self,
        spec: dict[str, Any],
        ledger: ClaimLedger | None = None,
        tier: AccessTier = AccessTier.T1_VERIFIED_PRO,
        proposed_by: str = "kernel:direct",
        parent_claim_ids: list[str] | None = None,
    ) -> PackRunResult:
        """Full governed execution pipeline: safety screen -> envelope -> solver -> checks -> ledger."""
        verdict = screen_request(str(spec), self.pack_id, tier=tier)
        if ledger is not None:
            ledger.log_audit_event(
                tier=tier.value,
                pack_id=self.pack_id,
                allowed=verdict.allowed,
                category=verdict.category,
                reason=verdict.reason,
                created_at=datetime.now(UTC).isoformat(),
            )
        if not verdict.allowed:
            raise PermissionError(verdict.reason)

        t0 = time.perf_counter()
        solver_input = self.build_input(spec)
        env = self.envelope()
        env_inside, env_violations = env.check(solver_input)

        # Deterministic content hash of canonical inputs + pack/solver versions
        inputs_sha256 = sha256_of(
            {
                "pack_id": self.pack_id,
                "solver": self.solver_name,
                "solver_version": self.solver_version,
                "inputs": solver_input,
            }
        )

        raw_output = self.run(solver_input)
        claim_descriptors, series, summary = self.parse(raw_output, solver_input)
        check_results = self.checks(raw_output, solver_input)

        # Add explicit envelope check into check results
        check_results.insert(
            0,
            CheckResult(
                name="validity_envelope",
                passed=env_inside,
                detail="All inputs inside declared validity envelope"
                if env_inside
                else "; ".join(env_violations),
            ),
        )

        wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        # Deterministic output hash (excluding wall-clock timestamp so reruns match bit-for-bit!)
        outputs_sha256 = sha256_of(
            {
                "pack_id": self.pack_id,
                "claims": [
                    {
                        "statement": c["statement"],
                        "value": round(float(c["quantity"].value), 10)
                        if isinstance(c["quantity"], PhysicalQuantity)
                        else round(float(c["quantity"]["value"]), 10),
                        "unit": c["quantity"].unit
                        if isinstance(c["quantity"], PhysicalQuantity)
                        else c["quantity"]["unit"],
                    }
                    for c in claim_descriptors
                ],
                "checks": [{"name": ch.name, "passed": ch.passed} for ch in check_results],
            }
        )

        run_id = f"run_{self.pack_id[:8]}_{inputs_sha256[:10]}"
        all_non_env_passed = all(ch.passed for ch in check_results if ch.name != "validity_envelope")

        # Hypothesis worlds can NEVER receive a CALIBRATED status
        cal_status = (
            CalibrationStatus.HYPOTHESIS_ONLY
            if self.world_kind == WorldKind.HYPOTHESIS
            else self.calibration_status
        )
        gap_pct = None if self.world_kind == WorldKind.HYPOTHESIS else self.reality_gap_pct

        claims: list[Claim] = []
        for idx, desc in enumerate(claim_descriptors):
            qty = (
                desc["quantity"]
                if isinstance(desc["quantity"], PhysicalQuantity)
                else PhysicalQuantity(**desc["quantity"])
            )

            # Determine trust label strictly from solver checks + envelope + world kind
            explicit_trust: TrustLabel | None = desc.get("trust_override")
            if explicit_trust is not None:
                trust = explicit_trust
            elif not all_non_env_passed:
                trust = TrustLabel.REJECTED
            elif self.world_kind == WorldKind.HYPOTHESIS or not env_inside:
                trust = TrustLabel.SPECULATIVE
            else:
                trust = TrustLabel.VERIFIED

            claim_id = f"c_{inputs_sha256[:8]}_{idx:02d}"
            provenance = RunProvenance(
                pack_id=self.pack_id,
                solver=self.solver_name,
                solver_version=self.solver_version,
                fidelity_rung=self.fidelity_rung,
                inputs_sha256=inputs_sha256,
                outputs_sha256=outputs_sha256,
                wall_time_ms=wall_ms,
                simulated_duration=desc.get("simulated_duration"),
            )
            claims.append(
                Claim(
                    claim_id=claim_id,
                    run_id=run_id,
                    domain=self.domain,
                    world_kind=self.world_kind,
                    statement=desc["statement"],
                    quantity=qty,
                    trust=trust,
                    calibration=cal_status,
                    reality_gap_pct=gap_pct,
                    envelope_status="inside" if env_inside else "outside",
                    envelope_violations=env_violations,
                    checks=check_results,
                    provenance=provenance,
                    parent_claim_ids=list(parent_claim_ids or []),
                    permalink=f"/x/{claim_id}",
                    proposed_by=proposed_by,
                )
            )

        result = PackRunResult(
            run_id=run_id,
            pack_id=self.pack_id,
            domain=self.domain,
            world_kind=self.world_kind,
            fidelity_rung=self.fidelity_rung,
            inputs=solver_input,
            claims=claims,
            checks=check_results,
            series=series,
            summary=summary,
            envelope_inside=env_inside,
            envelope_violations=env_violations,
            inputs_sha256=inputs_sha256,
            outputs_sha256=outputs_sha256,
            wall_time_ms=wall_ms,
            calibration_status=cal_status,
            reality_gap_pct=gap_pct,
        )

        if ledger is not None:
            ledger.record_run(result)
        return result
