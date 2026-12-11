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


@router.get("/api/evidence/comparison/nasa-ames-b0005-v1")
def b0005_comparison() -> dict:
    """Retrospective curve check; never score or calibrate the full battery pack."""
    from ymir.packs.battery import nasa_b0005_screen_curve

    reference = public_reference(_REFERENCE_ID)
    observations = reference["reference"]["observations"]
    if (
        reference["reference"]["specimen"] != "B0005"
        or [row["discharge_ordinal"] for row in observations] != list(range(1, 169))
        or not all(
            row["ambient_C"] == 24
            and abs(row["median_current_A"] + 2.0) <= 0.05
            and 0.0 < row["capacity_Ah"] < 3.0
            for row in observations
        )
    ):
        raise HTTPException(status_code=503, detail="Reference conditions do not match comparison")
    baseline_ah = observations[0]["capacity_Ah"]
    rows = [
        {
            "discharge_ordinal": i + 1,
            "observed_pct": 100.0 * row["capacity_Ah"] / baseline_ah,
            "quadratic_pct": nasa_b0005_screen_curve(i),
            "no_fade_pct": 100.0,
        }
        for i, row in enumerate(observations)
    ]

    def residuals(start: int) -> dict:
        selected = rows[start - 1:]
        metrics = {}
        for curve in ("quadratic", "no_fade"):
            errors = [abs(row[f"{curve}_pct"] - row["observed_pct"]) for row in selected]
            metrics[curve] = {
                "mae_percentage_points": sum(errors) / len(errors),
                "max_error_percentage_points": max(errors),
            }
        return {"start_discharge": start, "count": len(selected), **metrics}

    return {
        "comparison_id": "nasa-ames-b0005-quadratic-v1",
        "reference_id": _REFERENCE_ID,
        "reference_sha256": reference["reference_sha256"],
        "scope": "retrospective_standalone_curve",
        "full_pack_status": "not_comparable",
        "calibrates_any_model": False,
        "independent_model_holdout": False,
        "measurement_uncertainty_ah": None,
        "normalization_baseline_ah": baseline_ah,
        "unmatched": [
            "cell parameters and chemistry",
            "full cycling protocol",
            "instrument uncertainty",
            "independent model holdout",
        ],
        "all_after_baseline": residuals(2),
        "late_segment": residuals(121),
        "rows": rows,
    }
