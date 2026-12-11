"""Read-only measured comparators, deliberately separate from calibration writes."""
import hashlib
import json
from functools import lru_cache
from importlib.resources import files

from fastapi import APIRouter, HTTPException

router = APIRouter(tags=["reference observations"])
_FIXTURE = "data/nasa_b0005_reference_v1.json"
_EXPECTED_SHA256 = "0fa976e0bbfa7e82d6880d14a03ec1d2d24c33ba4dc9135e72d422a7062a7a94"
_REFERENCE_ID = "nasa-ames-b0005-v1"


@lru_cache(maxsize=1)
def _reference_bytes() -> bytes:
    raw = files("ymir").joinpath(*_FIXTURE.split("/")).read_bytes()
    if hashlib.sha256(raw).hexdigest() != _EXPECTED_SHA256:
        raise ValueError("Reference fixture checksum mismatch")
    return raw


@router.get("/api/evidence/reference/{reference_id}")
def public_reference(reference_id: str) -> dict:
    if reference_id != _REFERENCE_ID:
        raise HTTPException(status_code=404, detail="Unknown public reference")
    try:
        observed = json.loads(_reference_bytes())
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="Reference fixture unavailable") from exc
    return {
        "reference_id": _REFERENCE_ID,
        "reference_sha256": _EXPECTED_SHA256,
        "scope": "independent_lab_reference_only",
        "model_equivalence_checked": False,
        "calibrates_any_model": False,
        "reference": observed,
    }
