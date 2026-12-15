"""Replay and independently score a local harmonic tide model against a pinned NOAA gauge."""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ymir.kernel.pack_contract import PhysicsPack
from ymir.kernel.spec import (
    UREG,
    CheckResult,
    Domain,
    FidelityRung,
    PhysicalQuantity,
    ValidityEnvelope,
)

_SNAPSHOT = Path(__file__).resolve().parents[1] / "data/sf_tide_replay.json"
_NUMERICAL_TOLERANCE_M = 1e-9


@lru_cache(maxsize=1)
def _load_snapshot() -> tuple[dict[str, Any], str]:
    body = _SNAPSHOT.read_bytes()
    return json.loads(body), hashlib.sha256(body).hexdigest()


def _utc_day(value: str) -> datetime:
    return datetime.fromisoformat(value).replace(tzinfo=UTC)


def _design(hours: NDArray[np.float64], speed_deg_per_hour: NDArray[np.float64]) -> NDArray[np.float64]:
    phase = np.deg2rad(np.multiply.outer(hours, speed_deg_per_hour))
    return np.column_stack((np.ones(hours.size), np.cos(phase), np.sin(phase)))


def _scores(residual_m: NDArray[np.float64]) -> NDArray[np.float64]:
    return np.array([
        np.mean(np.abs(residual_m)),
        np.sqrt(np.mean(residual_m**2)),
        np.mean(residual_m),
        np.quantile(np.abs(residual_m), 0.95),
    ])


def _daily_jackknife(residual_m: NDArray[np.float64], hours_per_day: int) -> NDArray[np.float64]:
    days = residual_m.reshape(-1, hours_per_day)
    leave_one_out = np.array([
        _scores(np.delete(days, i, axis=0).ravel()) for i in range(len(days))
    ])
    centered = leave_one_out - leave_one_out.mean(axis=0)
    return np.sqrt((len(days) - 1) * np.mean(centered**2, axis=0))


class CoastalTideReplayPack(PhysicsPack):
    pack_id = "coastal_tide_replay"
    name = "San Francisco tide gauge replay"
    domain = Domain.PHYSICS
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "Station-specific harmonic least squares with a chronological holdout"
    solver_version = "sf-coops-replay-v1"

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[],
            assumptions=[
                "NOAA CO-OPS gauge 9414290 only, relative to the station mean sea level datum.",
                "Hourly verified observations in January–March 2025 fit six NOAA-frequency harmonics.",
                "April 1–14, 2025 is a separate evaluation window.",
            ],
            known_limitations=[
                "No predictions for other windows, locations, datums, or steps within an hour.",
                "The fitted model omits explicit winds, surges, and long-period nodal variation.",
                "Gauge elevation is not registered to the Ferry Building, terrain, or flood depth.",
                "Daily jackknife standard errors describe sensitivity within the evaluation window.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        snapshot, digest = _load_snapshot()
        canonical = {
            "station": snapshot["station"],
            "datum": snapshot["datum"],
            "unit": snapshot["unit"],
            "interval_hours": snapshot["interval_hours"],
            "fit_start_utc": snapshot["fit_start_utc"],
            "fit_end_utc": snapshot["fit_end_utc"],
            "holdout_start_utc": snapshot["holdout_start_utc"],
            "holdout_end_utc": snapshot["holdout_end_utc"],
            "harmonic_speed_deg_per_hour": snapshot["harmonic_speed_deg_per_hour"],
            "snapshot_sha256": digest,
            "sources": snapshot["sources"],
        }
        if spec and spec != canonical:
            raise ValueError("This replay uses a fixed gauge, datum, and historical window.")
        return deepcopy(canonical)

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        snapshot, digest = _load_snapshot()
        if solver_input["snapshot_sha256"] != digest:
            raise ValueError("The gauge snapshot changed before the fit")
        interval = int(solver_input["interval_hours"])
        day_hours = int(UREG.Quantity(1, "day").to("hour").magnitude)
        fit_start = _utc_day(solver_input["fit_start_utc"])
        fit_end = _utc_day(solver_input["fit_end_utc"])
        test_start = _utc_day(solver_input["holdout_start_utc"])
        test_end = _utc_day(solver_input["holdout_end_utc"])
        fit = UREG.Quantity(np.asarray(snapshot["fit_m"], dtype=float), solver_input["unit"]).to("m").magnitude
        measured = UREG.Quantity(np.asarray(snapshot["measured_m"], dtype=float), solver_input["unit"]).to("m").magnitude
        reference = UREG.Quantity(np.asarray(snapshot["noaa_prediction_m"], dtype=float), solver_input["unit"]).to("m").magnitude
        if (
            interval != 1 or not fit_start <= fit_end < test_start <= test_end
            or len(fit) != ((fit_end - fit_start).days + 1) * day_hours
            or len(measured) != ((test_end - test_start).days + 1) * day_hours
            or len(reference) != len(measured)
            or not all(np.all(np.isfinite(values)) for values in (fit, measured, reference))
        ):
            raise ValueError("The replay requires complete hourly UTC windows with no overlap")
        speeds = np.array(list(solver_input["harmonic_speed_deg_per_hour"].values()), dtype=float)
        fit_basis = _design(np.arange(len(fit), dtype=float) * interval, speeds)
        offset_hours = UREG.Quantity((test_start - fit_start).total_seconds(), "s").to("hour").magnitude
        test_basis = _design(offset_hours + np.arange(len(measured), dtype=float) * interval, speeds)
        coefficients, _, rank, _ = np.linalg.lstsq(fit_basis, fit, rcond=None)
        if rank != fit_basis.shape[1]:
            raise ValueError("The training observations cannot resolve the selected harmonic coefficients")
        model = test_basis @ coefficients
        q, r = np.linalg.qr(fit_basis, mode="reduced")
        qr_model = test_basis @ np.linalg.solve(r, q.T @ fit)
        residual = model - measured
        noaa_residual = reference - measured
        return {
            "model": model, "measured": measured, "noaa_prediction": reference,
            "fit_hours": len(fit), "holdout_hours": len(measured), "basis_rank": rank,
            "qr_max_diff_m": float(np.max(np.abs(model - qr_model))),
            "model_scores": _scores(residual),
            "model_se": _daily_jackknife(residual, day_hours),
            "noaa_scores": _scores(noaa_residual),
            "noaa_se": _daily_jackknife(noaa_residual, day_hours),
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict], dict, str]:
        scores = raw_output["model_scores"]
        model_se = raw_output["model_se"]
        noaa_rmse = raw_output["noaa_scores"][1]
        names = (
            "Ymir held-out mean absolute error",
            "Ymir held-out root mean square error",
            "Ymir held-out signed bias",
            "Ymir held-out 95th percentile absolute error",
            "NOAA prediction held-out root mean square error",
        )
        values = (*scores, noaa_rmse)
        errors = (*model_se, raw_output["noaa_se"][1])
        claims = [
            {"statement": name, "quantity": PhysicalQuantity(
                value=round(float(value), 8), unit="m", uncertainty=round(float(error), 8),
                source="NOAA CO-OPS gauge 9414290, verified hourly heights, MSL. Uncertainty is a daily-block jackknife standard error.",
            )}
            for name, value, error in zip(names, values, errors, strict=True)
        ]
        replay = {
            "station": solver_input["station"], "datum": solver_input["datum"],
            "unit": "m", "interval_hours": solver_input["interval_hours"],
            "fit_start_utc": solver_input["fit_start_utc"], "fit_end_utc": solver_input["fit_end_utc"],
            "holdout_start_utc": solver_input["holdout_start_utc"], "holdout_end_utc": solver_input["holdout_end_utc"],
            "fit_hours": raw_output["fit_hours"], "holdout_hours": raw_output["holdout_hours"],
            "measured_m": raw_output["measured"].tolist(),
            "model_m": raw_output["model"].round(6).tolist(),
            "noaa_prediction_m": raw_output["noaa_prediction"].tolist(),
            "sources": solver_input["sources"],
        }
        summary = (
            f"Gauge {solver_input['station']['id']} hourly replay. {raw_output['fit_hours']} fit hours "
            f"and {raw_output['holdout_hours']} held-out measurements. Ymir RMSE {scores[1]:.3f} m. "
            f"NOAA prediction RMSE {noaa_rmse:.3f} m over the same held-out hours."
        )
        return claims, {"tide_replay": replay}, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        expected_rank = 1 + 2 * len(solver_input["harmonic_speed_deg_per_hour"])
        return [
            CheckResult(
                name="harmonic_basis_rank", passed=raw_output["basis_rank"] == expected_rank,
                detail="Training observations identify the intercept and every sine/cosine coefficient.",
                metric_value=float(raw_output["basis_rank"]),
            ),
            CheckResult(
                name="independent_qr_solution",
                passed=raw_output["qr_max_diff_m"] <= _NUMERICAL_TOLERANCE_M,
                detail="The held-out predictions agree between SVD least squares and a separate QR solve.",
                metric_value=raw_output["qr_max_diff_m"], tolerance=_NUMERICAL_TOLERANCE_M,
            ),
        ]
