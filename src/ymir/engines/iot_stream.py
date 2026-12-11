"""Battery telemetry previews: simulated and unverified observations are not field validation."""

from __future__ import annotations

from datetime import UTC, datetime
from threading import Lock
from typing import Any, Literal

from ymir.kernel.gap import RealityGapMeter
from ymir.packs import get_pack

Stream = Literal["demo", "submitted"]
StreamSelector = Literal["demo", "submitted", "latest"]
_EVIDENCE_KIND = {"demo": "synthetic_replay", "submitted": "unverified_submission"}


class IoTTelemetryHub:
    """Keep demonstration data separate from user-supplied, unverified observations."""

    def __init__(self) -> None:
        self._streams: dict[tuple[str, Stream], list[dict[str, Any]]] = {}
        self._latest: dict[str, Stream] = {}
        self._lock = Lock()

    @staticmethod
    def _point(
        site_id: str,
        source: Stream,
        soh_measured_pct: float,
        temp_C: float,
        pv_kw: float,
        load_kw: float,
        predicted_soh_pct: float,
    ) -> dict[str, Any]:
        drift_pct = abs(predicted_soh_pct - soh_measured_pct) / max(abs(soh_measured_pct), 1e-6) * 100.0
        return {
            "timestamp_utc": datetime.now(UTC).isoformat(),
            "site_id": site_id,
            "evidence_kind": _EVIDENCE_KIND[source],
            "field_validated": False,
            "temp_C": round(float(temp_C), 2),
            "pv_kw": round(float(pv_kw), 2),
            "load_kw": round(float(load_kw), 2),
            "predicted_soh_pct": round(float(predicted_soh_pct), 2),
            "measured_soh_pct": round(float(soh_measured_pct), 2),
            "drift_pct": round(drift_pct, 2),
            "anomaly": drift_pct > 10.0 or temp_C > 48.0,
        }

    def ingest(
        self,
        site_id: str,
        soh_measured_pct: float,
        temp_C: float,
        pv_kw: float,
        load_kw: float,
        predicted_soh_pct: float | None = None,
    ) -> dict[str, Any]:
        if predicted_soh_pct is None:
            batt = get_pack("battery_electrochem").execute({"ambient_temp_C": temp_C, "horizon_years": 2.0})
            predicted_soh_pct = float(batt.claims[2].quantity.value)

        entry = self._point(site_id, "submitted", soh_measured_pct, temp_C, pv_kw, load_kw, predicted_soh_pct)
        with self._lock:
            buf = self._streams.setdefault((site_id, "submitted"), [])
            buf.append(entry)
            del buf[:-120]
            self._latest[site_id] = "submitted"
        return entry.copy()

    def _snapshot(self, site_id: str, source: StreamSelector) -> tuple[Stream, list[dict[str, Any]]]:
        with self._lock:
            selected = self._latest.get(site_id, "submitted") if source == "latest" else source
            return selected, [r.copy() for r in self._streams.get((site_id, selected), [])]

    @staticmethod
    def _status(site_id: str, source: Stream, pts: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "site_id": site_id,
            "source": source,
            "evidence_kind": _EVIDENCE_KIND[source],
            "field_validated": False,
            "points_count": len(pts),
            "anomalies_count": sum(1 for p in pts if p["anomaly"]),
            "mean_drift_pct": round(sum(p["drift_pct"] for p in pts) / len(pts), 2) if pts else 0.0,
            "points": pts[-30:],
        }

    def get_stream(self, site_id: str, source: StreamSelector = "latest") -> dict[str, Any]:
        selected, pts = self._snapshot(site_id, source)
        return self._status(site_id, selected, pts)

    def simulate_hil_pulse(self, site_id: str, location_id: str = "lagos") -> dict[str, Any]:
        """Preview a fixed model-derived replay. The location label is not sensor data."""
        batt = get_pack("battery_electrochem").execute({"ambient_temp_C": 35.0, "chemistry": "lfp_cell", "horizon_years": 2.0})
        soh = batt.series["soh_pct"]
        pts = []
        for k, idx in enumerate([0, 4, 8, 12, 16, min(24, len(soh) - 1)]):
            pred_s = float(soh[idx])
            # Synthetic comparison value generated from the prediction itself.
            meas_s = round(max(40.0, pred_s - 0.8 - 0.35 * k), 2)
            pts.append(self._point(site_id, "demo", meas_s, 34.0 + k * 0.9,
                                   round(8.2 - k * 0.4, 2), round(4.5 + k * 0.2, 2), pred_s))
        with self._lock:
            self._streams[(site_id, "demo")] = pts
            self._latest[site_id] = "demo"
        return self._status(site_id, "demo", [r.copy() for r in pts])

    def preview(self, site_id: str, source: StreamSelector = "latest") -> dict[str, Any]:
        selected, pts = self._snapshot(site_id, source)
        if not pts:
            raise LookupError("No points recorded for this site and sample source.")
        # Ephemeral error arithmetic only: this function has no ledger argument.
        r = RealityGapMeter().evaluate(
            pack_id="battery_electrochem",
            anchor_name="Battery telemetry preview",
            anchor_source=_EVIDENCE_KIND[selected],
            predicted=[p["predicted_soh_pct"] for p in pts],
            measured=[p["measured_soh_pct"] for p in pts],
            tolerance_pct=10.0,
            envelope_note="Model agreement is not independent field validation.",
        )
        return {
            "site_id": site_id,
            "source": selected,
            "evidence_kind": _EVIDENCE_KIND[selected],
            "field_validated": False,
            "persisted": False,
            "n_points": r.n_points,
            "mae_pct": r.mae_pct,
            "max_error_pct": r.max_error_pct,
            "within_tolerance": r.calibrated,
            "tolerance_pct": r.tolerance_pct,
        }
