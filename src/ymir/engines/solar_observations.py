"""Pinned observations and a controlled input comparison for energy_microgrid."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from ymir.kernel.spec import UREG, PhysicalQuantity, canonical_json

SNAPSHOT = Path(__file__).resolve().parents[1] / "data/uscrn_solar_202606.json"
DIGEST = "d658a081ab8a38b79734f0a9e60571e2e0f270cbe8ac5fe4d80f821cbb1a4ae6"
SOLAR = "solar_benchmark"
HOURS = 720


class Selection(BaseModel):
    model_config = ConfigDict(strict=True, allow_inf_nan=False)
    solar_benchmark: Literal["92826", "54808"]
    pv_kwp: float = Field(default=15.0, ge=0.5, le=5000)
    battery_kwh: float = Field(default=30.0, ge=1, le=20000)


def station(identifier: str) -> dict[str, Any]:
    raw = SNAPSHOT.read_bytes()
    if hashlib.sha256(raw).hexdigest() != DIGEST:
        raise ValueError("USCRN snapshot failed its integrity check")
    record = json.loads(raw)[identifier]
    if (
        record["station_id"] != identifier
        or record["quality_flag"] != 0
        or len(record["ghi"]) != HOURS
    ):
        raise ValueError("Incomplete USCRN record")
    return record


def controlled_site(spec, normalize):
    selection = Selection.model_validate(spec)
    row = station(selection.solar_benchmark)
    site = normalize(
        {
            "location_id": "uscrn_" + row["station_id"],
            "location_name": row["station_name"],
            "latitude": row["latitude"],
            "longitude": row["longitude"],
            "altitude_m": UREG.Quantity(row["elevation_ft"], "ft").to("m").magnitude,
            "pv_kwp": selection.pv_kwp,
            "battery_kwh": selection.battery_kwh,
            "grid_uptime_hours": 24.0,
            "cloudy_week_stress": False,
            "has_diesel_backup": False,
            "days": 30,
            "daily_load_kwh": 65.0,
        }
    )
    site.update(
        {
            SOLAR: row["station_id"],
            "solar_comparison_version": "uscrn-june-v1",
            "snapshot_sha256": DIGEST,
            **{
                k: v
                for k, v in row.items()
                if k not in {"ghi", "latitude", "longitude", "station_name", "station_id"}
            },
        }
    )
    # A request selects equipment. A Proof Pack must preserve every frozen field.
    if set(spec) - set(Selection.model_fields) and canonical_json(spec) != canonical_json(site):
        raise ValueError(
            "Only station, PV capacity and storage capacity may change in a solar comparison."
        )
    return site


def irradiance_cases(inputs: dict[str, Any], synthetic):
    row = station(inputs[SOLAR])
    observed = UREG.Quantity(np.array(row["ghi"], dtype=float), row["unit"]).to("W/m^2")
    # A one-display-unit sensitivity experiment, not sensor accuracy.
    step = UREG.Quantity(1, row["unit"]).to("W/m^2")
    return (
        synthetic,
        observed.magnitude,
        np.maximum(0, (observed - step).magnitude),
        (observed + step).magnitude,
    )


def compare(inputs, irradiances, outputs):
    generated, observed, *perturbed = irradiances
    reference, measured, *sensitivity = outputs

    def score(values):
        delta = generated - values
        return float(np.abs(delta).mean()), float(100 * delta.sum() / values.sum())

    mae, bias = score(observed)
    variants = [score(values) for values in perturbed]

    def change(key):
        return max(abs(out[key] - measured[key]) for out in sensitivity)

    def quantity(value, unit, bound):
        return PhysicalQuantity(
            value=value,
            unit=unit,
            uncertainty=bound,
            source="NOAA USCRN and paired dispatch. Sensitivity to shifting observed GHI by ±1 W/m² only.",
        )

    metrics = [
        (
            "Hourly GHI mean absolute error",
            quantity(mae, "W/m^2", max(abs(a - mae) for a, _ in variants)),
        ),
        (
            "Signed GHI energy bias, generated minus observed",
            quantity(bias, "percent", max(abs(b - bias) for _, b in variants)),
        ),
    ]
    for key, label in [
        ("total_pv_kwh", "modeled solar generation"),
        ("total_grid_kwh", "modeled grid import"),
    ]:
        metrics.extend(
            [
                ("Generated sunlight, " + label, quantity(reference[key], "kWh", 0)),
                ("Observed sunlight, " + label, quantity(measured[key], "kWh", change(key))),
            ]
        )
    return {
        "claims": [
            {"statement": name, "quantity": qty, "simulated_duration": "June 2026 UTC"}
            for name, qty in metrics
        ],
        "series": {
            SOLAR: {
                "station_id": inputs[SOLAR],
                "station_name": inputs["location_name"],
                "hours": HOURS,
                "source_url": inputs["source_url"],
                "snapshot_sha256": DIGEST,
                "synthetic_w_m2": generated.tolist(),
                "observed_w_m2": observed.tolist(),
            }
        },
        "summary": f"{inputs['location_name']}, June 2026 UTC. Only horizontal irradiance is measured. "
        "Generation, storage, demand and imports are modeled. No site calibration.",
        "cases": outputs,
    }
