"""Post-processor enforcing Design Principle #1: 'AI never authors a number.'"""

from __future__ import annotations

import re
from dataclasses import dataclass

from ymir.kernel.spec import Claim

# Matches standalone numeric literals (not embedded in hyphenated labels like Year-10 or 0-100)
_NUMBER_RE = re.compile(r"(?<![A-Za-z0-9_-])([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![A-Za-z0-9_-])")
_CITE_RE = re.compile(r"\[(c_[a-f0-9]+_\d+)\]")
# Strip well-known non-output unit/benchmark phrases (e.g. "0-100 km/h", "Year-10", "Month 24", "5-year")
_BENCHMARK_LABEL_RE = re.compile(
    r"\b(0[-–]100|Year[- ]?\d+|Month[- ]?\d+|\d+[- ]?(?:year|yr|month|mo|nm|NA)|(?:0\.33|0\.55)\s*NA)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class NarrativeAuditResult:
    passed: bool
    grounded_numbers: list[float]
    ungrounded_numbers: list[str]
    cited_claim_ids: list[str]
    missing_claim_ids: list[str]


def audit_narrative_against_ledger(
    text: str,
    claims: list[Claim],
    relative_tolerance: float = 0.02,
    extra_known_inputs: list[float] | None = None,
) -> NarrativeAuditResult:
    """Verify that every quantitative result in a generated explanation maps to a real ledger claim or input."""
    claim_map = {c.claim_id: c for c in claims}
    cited_ids = _CITE_RE.findall(text)
    missing_ids = [cid for cid in cited_ids if cid not in claim_map]

    cleaned = _CITE_RE.sub("", text)
    cleaned = _BENCHMARK_LABEL_RE.sub("", cleaned)

    known_values = (
        [c.quantity.value for c in claims]
        + [c.quantity.uncertainty for c in claims]
        + [float(len(c.checks)) for c in claims]
        + list(extra_known_inputs or [])
    )

    grounded: list[float] = []
    ungrounded: list[str] = []

    for match in _NUMBER_RE.finditer(cleaned):
        token = match.group(1)
        val = float(token)
        is_grounded = any(
            abs(val - kv) <= max(abs(kv) * relative_tolerance, 1e-3) for kv in known_values
        )
        if is_grounded:
            grounded.append(val)
        else:
            ungrounded.append(token)

    passed = len(ungrounded) == 0 and len(missing_ids) == 0
    return NarrativeAuditResult(
        passed=passed,
        grounded_numbers=grounded,
        ungrounded_numbers=ungrounded,
        cited_claim_ids=cited_ids,
        missing_claim_ids=missing_ids,
    )
