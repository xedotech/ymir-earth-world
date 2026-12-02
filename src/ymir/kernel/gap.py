"""Reality-Gap Meter — blind benchmark reproduction and real field telemetry calibration."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import numpy as np
from pydantic import BaseModel

from ymir.kernel.ledger import ClaimLedger


class RealityGapReport(BaseModel):
    gap_id: str
    pack_id: str
    anchor_name: str
    anchor_source: str
    n_points: int
    mae_pct: float
    max_error_pct: float
    rmse: float
    tolerance_pct: float
    calibrated: bool
    envelope_note: str
    measured_at: str
    predicted: list[float]
    measured: list[float]


class RealityGapMeter:
    """Computes public, honest reality-gap scores comparing solver predictions to real measurements."""

    def evaluate(
        self,
        pack_id: str,
        anchor_name: str,
        anchor_source: str,
        predicted: list[float],
        measured: list[float],
        tolerance_pct: float,
        envelope_note: str,
        ledger: ClaimLedger | None = None,
    ) -> RealityGapReport:
        if len(predicted) != len(measured) or len(predicted) == 0:
            raise ValueError("Predicted and measured arrays must be non-empty and equal length.")

        pred_arr = np.asarray(predicted, dtype=float)
        meas_arr = np.asarray(measured, dtype=float)
        denom = np.maximum(np.abs(meas_arr), 1e-12)
        pct_errors = np.abs(pred_arr - meas_arr) / denom * 100.0

        mae_pct = float(np.mean(pct_errors))
        max_err_pct = float(np.max(pct_errors))
        rmse = float(np.sqrt(np.mean((pred_arr - meas_arr) ** 2)))
        calibrated = mae_pct <= tolerance_pct
        measured_at = datetime.now(UTC).isoformat()

        gap_id = "gap_ephemeral"
        if ledger is not None:
            gap_id = ledger.record_reality_gap(
                pack_id=pack_id,
                anchor_name=anchor_name,
                anchor_source=anchor_source,
                predicted=[round(float(x), 6) for x in pred_arr],
                measured=[round(float(x), 6) for x in meas_arr],
                mae_pct=round(mae_pct, 4),
                max_error_pct=round(max_err_pct, 4),
                rmse=round(rmse, 6),
                calibrated=calibrated,
                envelope_note=envelope_note,
                measured_at=measured_at,
            )

        return RealityGapReport(
            gap_id=gap_id,
            pack_id=pack_id,
            anchor_name=anchor_name,
            anchor_source=anchor_source,
            n_points=len(predicted),
            mae_pct=round(mae_pct, 3),
            max_error_pct=round(max_err_pct, 3),
            rmse=round(rmse, 6),
            tolerance_pct=tolerance_pct,
            calibrated=calibrated,
            envelope_note=envelope_note,
            measured_at=measured_at,
            predicted=[round(float(x), 6) for x in pred_arr],
            measured=[round(float(x), 6) for x in meas_arr],
        )

    def calibrate_from_csv_rows(
        self,
        pack_id: str,
        anchor_name: str,
        rows: list[dict[str, Any]],
        predicted_key: str,
        measured_key: str,
        tolerance_pct: float = 12.0,
        ledger: ClaimLedger | None = None,
    ) -> RealityGapReport:
        predicted = [float(r[predicted_key]) for r in rows]
        measured = [float(r[measured_key]) for r in rows]
        return self.evaluate(
            pack_id=pack_id,
            anchor_name=anchor_name,
            anchor_source="User-uploaded field telemetry CSV (anonymized calibration anchor)",
            predicted=predicted,
            measured=measured,
            tolerance_pct=tolerance_pct,
            envelope_note="Empirical field calibration within uploaded site envelope",
            ledger=ledger,
        )
