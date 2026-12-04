"""Core typed schemas, unit registry, trust labels, and pack contract for Ymir Earth World."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from enum import Enum
from typing import Any

import pint
from pydantic import BaseModel, Field, field_validator

# Global Pint unit registry — no bare physical floats cross module boundaries.
UREG = pint.UnitRegistry()
UREG.define("cycle = [cycle]")
UREG.define("cycles = cycle")
UREG.define("USD = [currency]")
UREG.define("NGN = [local_currency]")
UREG.define("ppm = 1e-6 * dimensionless")
UREG.define("percent = 1e-2 * dimensionless")
UREG.define("millistrain = 1e-3 * dimensionless")
for _u_def, _u_name in [
    ("bpm = 1 / minute", "bpm"),
    ("hartree = 4.3597447222071e-18 * joule", "hartree"),
    ("bohr = 5.29177210903e-11 * meter", "bohr"),
    ("mmHg = 133.322387415 * pascal", "mmHg"),
]:
    if _u_name not in UREG:
        UREG.define(_u_def)


def _normalize_for_hash(obj: Any) -> Any:
    """Normalize JSON types so Python <-> JS round-trips hash identically (e.g., 5.0 == 5)."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        if obj.is_integer():
            return int(obj)
        return round(obj, 10)
    if isinstance(obj, dict):
        return {str(k): _normalize_for_hash(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_normalize_for_hash(v) for v in obj]
    return obj


def canonical_json(obj: Any) -> str:
    """Deterministic JSON serialization for reproducible cross-language content hashing."""
    return json.dumps(_normalize_for_hash(obj), sort_keys=True, separators=(",", ":"), default=str)


def sha256_of(obj: Any) -> str:
    """Compute canonical SHA-256 hex digest of any JSON-serializable object or bytes."""
    if isinstance(obj, bytes):
        return hashlib.sha256(obj).hexdigest()
    return hashlib.sha256(canonical_json(obj).encode("utf-8")).hexdigest()


class Domain(str, Enum):
    PHYSICS = "physics"
    CHEMISTRY = "chemistry"
    BIOLOGY = "biology"
    PSYCHOLOGY = "psychology"
    MATHEMATICS = "mathematics"
    TECHNOLOGY = "technology"
    ENERGY = "energy"
    INFRASTRUCTURE = "infrastructure"
    ECONOMICS = "economics"
    HYPOTHESIS = "hypothesis"


class FidelityRung(str, Enum):
    QUANTUM = "quantum"
    ATOMISTIC = "atomistic"
    MESO = "meso"
    CONTINUUM = "continuum"
    SYSTEM = "system"
    ECONOMIC = "economic"
    MATHEMATICAL = "mathematical"


class TrustLabel(str, Enum):
    VERIFIED = "VERIFIED"
    PLAUSIBLE = "PLAUSIBLE"
    SPECULATIVE = "SPECULATIVE"
    REFERENCE = "REFERENCE"
    REJECTED = "REJECTED"


class CalibrationStatus(str, Enum):
    CALIBRATED = "CALIBRATED"
    NOT_YET_CALIBRATED = "NOT_YET_CALIBRATED"
    HYPOTHESIS_ONLY = "HYPOTHESIS_ONLY"


class WorldKind(str, Enum):
    SETTLED_SCIENCE = "SETTLED_SCIENCE"
    HYPOTHESIS = "HYPOTHESIS"


class AccessTier(str, Enum):
    T0_OPEN = "T0_OPEN"
    T1_VERIFIED_PRO = "T1_VERIFIED_PRO"
    T2_INSTITUTIONAL = "T2_INSTITUTIONAL"


class PhysicalQuantity(BaseModel):
    """Typed physical quantity enforced with Pint unit parsing and explicit uncertainty."""

    value: float
    unit: str
    uncertainty: float = Field(default=0.0, ge=0.0)
    source: str | None = None

    @field_validator("unit")
    @classmethod
    def validate_unit(cls, v: str) -> str:
        try:
            UREG.parse_units(v)
        except Exception as exc:
            raise ValueError(f"Invalid physical unit '{v}': {exc}") from exc
        return v

    def to_pint(self) -> pint.Quantity:
        return UREG.Quantity(self.value, self.unit)

    def convert_to(self, target_unit: str) -> PhysicalQuantity:
        converted = self.to_pint().to(target_unit)
        unc_conv = (
            float(UREG.Quantity(self.uncertainty, self.unit).to(target_unit).magnitude)
            if self.uncertainty > 0
            else 0.0
        )
        return PhysicalQuantity(
            value=float(converted.magnitude),
            unit=target_unit,
            uncertainty=abs(unc_conv),
            source=self.source,
        )


class EnvelopeBound(BaseModel):
    """Declared valid operating range for a solver input parameter."""

    parameter: str
    min_value: float
    max_value: float
    unit: str
    rationale: str

    def __init__(
        self,
        parameter: str,
        min_value: float,
        max_value: float,
        unit: str,
        rationale: str,
    ) -> None:
        super().__init__(
            parameter=parameter,
            min_value=min_value,
            max_value=max_value,
            unit=unit,
            rationale=rationale,
        )


class ValidityEnvelope(BaseModel):
    """Explicit validity envelope for a physics/science pack."""

    pack_id: str
    bounds: list[EnvelopeBound]
    assumptions: list[str]
    known_limitations: list[str]

    def check(self, params: dict[str, PhysicalQuantity | float | int | str]) -> tuple[bool, list[str]]:
        violations: list[str] = []
        for bound in self.bounds:
            if bound.parameter not in params:
                continue
            raw = params[bound.parameter]
            if isinstance(raw, PhysicalQuantity):
                try:
                    val = float(raw.to_pint().to(bound.unit).magnitude)
                except (pint.DimensionalityError, pint.UndefinedUnitError, ValueError) as exc:
                    violations.append(
                        f"{bound.parameter}: unit '{raw.unit}' incompatible with '{bound.unit}' ({exc})"
                    )
                    continue
            elif isinstance(raw, (int, float)):
                val = float(raw)
            else:
                continue

            if val < bound.min_value or val > bound.max_value:
                violations.append(
                    f"{bound.parameter}={val:.4g} {bound.unit} outside valid range "
                    f"[{bound.min_value}, {bound.max_value}] {bound.unit} ({bound.rationale})"
                )
        return (len(violations) == 0, violations)


class CheckResult(BaseModel):
    """Result of an individual verification check (units, conservation, convergence, anchor)."""

    name: str
    passed: bool
    detail: str
    metric_value: float | None = None
    tolerance: float | None = None


class RunProvenance(BaseModel):
    """Cryptographic and version provenance tying a claim to a real solver execution."""

    pack_id: str
    solver: str
    solver_version: str
    fidelity_rung: FidelityRung
    inputs_sha256: str
    outputs_sha256: str
    wall_time_ms: float
    simulated_duration: str | None = None
    timestamp_utc: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())


class Claim(BaseModel):
    """Central product object: every quantitative output is a typed, hashed, verified claim."""

    claim_id: str
    run_id: str
    domain: Domain
    world_kind: WorldKind = WorldKind.SETTLED_SCIENCE
    statement: str
    quantity: PhysicalQuantity
    trust: TrustLabel
    calibration: CalibrationStatus = CalibrationStatus.NOT_YET_CALIBRATED
    reality_gap_pct: float | None = None
    envelope_status: str = "inside"
    envelope_violations: list[str] = Field(default_factory=list)
    checks: list[CheckResult] = Field(default_factory=list)
    provenance: RunProvenance
    parent_claim_ids: list[str] = Field(default_factory=list)
    permalink: str = ""
    proposed_by: str = "kernel:direct"
    critiqued_by: str = "kernel:deterministic_verifier"


class PackRunResult(BaseModel):
    """Standardized output of executing any physics, chemistry, biology, math, or tech pack."""

    run_id: str
    pack_id: str
    domain: Domain
    world_kind: WorldKind
    fidelity_rung: FidelityRung
    inputs: dict[str, Any]
    claims: list[Claim]
    checks: list[CheckResult]
    series: dict[str, Any] = Field(default_factory=dict)
    summary: str
    envelope_inside: bool
    envelope_violations: list[str] = Field(default_factory=list)
    inputs_sha256: str
    outputs_sha256: str
    wall_time_ms: float
    calibration_status: CalibrationStatus = CalibrationStatus.NOT_YET_CALIBRATED
    reality_gap_pct: float | None = None
