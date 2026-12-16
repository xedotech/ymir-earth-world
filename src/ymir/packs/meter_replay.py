"""Offline, conditional self-consumption replay. No public pack registration or live control."""

import math
from datetime import datetime, timedelta
from hashlib import sha256
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ymir.engines.meter_intake import parse_meter_csv
from ymir.kernel.pack_contract import PhysicsPack
from ymir.kernel.spec import (
    UREG,
    CheckResult,
    Domain,
    EnvelopeBound,
    FidelityRung,
    PhysicalQuantity,
    ValidityEnvelope,
)

WEEK = 7 * 24
HOURS = 2 * WEEK
# Numerical domain limits for this adapter, not equipment specifications.
LIMIT = 1e7


class Settings(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False, frozen=True)
    source: Literal["operator", "synthetic"]
    policy: Literal["self_consumption"]
    policy_revision: str = Field(pattern=r"^[A-Za-z0-9._-]{1,64}$")
    independent_inputs: bool
    no_overrides: bool
    capacity_kwh: float = Field(gt=0, le=LIMIT)
    charge_kw: float = Field(gt=0, le=LIMIT)
    discharge_kw: float = Field(gt=0, le=LIMIT)
    charge_efficiency: float = Field(gt=0, le=1)
    discharge_efficiency: float = Field(gt=0, le=1)
    min_soc_pct: float = Field(ge=0, lt=100)
    max_soc_pct: float = Field(gt=0, le=100)
    energy_error_kwh: float = Field(ge=0, le=LIMIT)
    soc_error_pp: float = Field(ge=0, le=100)


def _dispatch(load, ev, pv, initial_pct, settings, dt_hours):
    """Only independent forcing and the opening observation enter the recurrence."""
    cap = settings.capacity_kwh
    lower = cap * (settings.min_soc_pct / 100)
    upper = cap * (settings.max_soc_pct / 100)
    energy = cap * (initial_pct / 100)
    max_in = settings.charge_kw * dt_hours
    max_out = settings.discharge_kw * dt_hours
    eta_in, eta_out = settings.charge_efficiency, settings.discharge_efficiency
    imports, soc = [], []
    worst = violation = 0.0
    for base, charging, solar in zip(load, ev, pv, strict=True):
        soc.append(100 * energy / cap)
        net = base + charging - solar
        into = min(max(-net, 0), max_in, max(0, upper - energy) / eta_in)
        out = min(max(net, 0), max_out, max(0, energy - lower) * eta_out)
        before = energy
        energy += into * eta_in - out / eta_out
        grid = net + into - out
        purchased, exported = max(0, grid), max(0, -grid)
        imports.append(purchased)
        ac = purchased + solar + out - base - charging - into - exported
        stored = energy - before - into * eta_in + out / eta_out
        worst = max(worst, abs(ac), abs(stored))
        violation = max(violation, lower - energy, energy - upper, into - max_in, out - max_out)
    return imports, soc, worst, violation


def _mae(left, right):
    return math.fsum(abs(a - b) for a, b in zip(left, right, strict=True)) / len(left)


def _hourly(energies, step):
    # Integral over exactly one hour converted to average kW.
    scale = (UREG.kWh / UREG.hour * 1).to("kW").magnitude
    return [math.fsum(energies[i : i + step]) * scale for i in range(0, len(energies), step)]


def score_gates(metrics):
    return {
        "import_mae": metrics["import_mae_kw"] <= metrics["weekly_mae_kw"],
        "energy_bias": abs(metrics["bias_pct"]) <= 5,
        "peak": metrics["peak_error_pct"] <= 10,
        "soc": metrics["soc_mae_pp"] <= 10,
    }


class MeterDispatchReplayPack(PhysicsPack):
    pack_id = "meter_dispatch_replay"
    name = "Meter dispatch holdout"
    domain = Domain.ENERGY
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "ymir.self_consumption_ac"
    solver_version = "1.0.0"

    def __init__(self, csv_bytes: bytes, manifest_bytes: bytes, manifest: dict):
        self.data = parse_meter_csv(csv_bytes)
        self.manifest_sha256 = sha256(manifest_bytes).hexdigest()
        try:
            s = Settings.model_validate(manifest)
        except ValidationError as error:
            known = sorted(
                {
                    str(e["loc"][0])
                    for e in error.errors()
                    if e["loc"] and e["loc"][0] in Settings.model_fields
                }
            )
            raise ValueError(
                "Check manifest fields and units" + (": " + ", ".join(known) if known else ".")
            ) from None
        if not (s.independent_inputs and s.no_overrides):
            raise ValueError("Independent inputs and unchanged dispatch policy are required.")
        if s.min_soc_pct >= s.max_soc_pct:
            raise ValueError("The usable SoC range must be positive.")
        if s.source == "operator" and self.data["site_key"].lower().startswith("synthetic"):
            raise ValueError("The example requires a synthetic manifest.")
        self.settings = s

    def envelope(self):
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound(
                    "interval_minutes", 15, 60, "minute", "Only fixed 15 or 60 minute readings."
                )
            ],
            assumptions=[
                "Continuous grid, AC bus, solar surplus charges first, then exports.",
                "Fixed limits and efficiencies, no loss at rest, independent load, EV and PV.",
            ],
            known_limitations=[
                "Conditional replay only. No tariff, service, causal savings or controller advice.",
                "Meter error bounds condition on fixed forcing, settings and initial SoC.",
            ],
        )

    def build_input(self, spec):
        if spec:
            raise ValueError("No replay overrides are permitted.")
        # The ledger only receives digests and non-identifying configuration.
        return {
            "adapter": "ymir.meter-csv.v1",
            "raw_sha256": self.data["raw_sha256"],
            "manifest_sha256": self.manifest_sha256,
            "interval_minutes": self.data["interval_minutes"],
            "settings": self.settings.model_dump(exclude={"policy_revision"}),
        }

    def run(self, solver_input):
        s = self.settings
        step = 60 // solver_input["interval_minutes"]
        split = HOURS * step
        dt = UREG.Quantity(solver_input["interval_minutes"], "minute").to("hour").magnitude
        c = self.data["channels"]
        soc = c["battery_soc_pct_at_start"]
        measured = c["grid_import_kwh"]
        e = s.energy_error_kwh
        if any(max(v) > LIMIT for v in c.values()):
            raise ValueError("A reading exceeds the adapter's numerical domain.")
        for i, reading in enumerate(soc):
            into, out = c["battery_ac_charge_kwh"][i], c["battery_ac_discharge_kwh"][i]
            if not s.min_soc_pct - s.soc_error_pp <= reading <= s.max_soc_pct + s.soc_error_pp:
                raise ValueError(f"row {i + 2}: SoC is outside the declared limits.")
            if into > s.charge_kw * dt + e or out > s.discharge_kw * dt + e:
                raise ValueError(f"row {i + 2}: battery flow exceeds the declared limits.")
            balance = math.fsum(
                [
                    measured[i],
                    c["pv_ac_kwh"][i],
                    out,
                    -into,
                    -c["grid_export_kwh"][i],
                    -c["non_ev_load_kwh"][i],
                    -c["ev_ac_kwh"][i],
                ]
            )
            if abs(balance) > 7 * e + 1e-8:
                raise ValueError(f"row {i + 2}: AC meter balance exceeds the combined error bound.")
        if not s.min_soc_pct <= soc[split] <= s.max_soc_pct:
            raise ValueError("Opening holdout SoC must be inside the operating range.")
        model, predicted_soc, residual, violation = _dispatch(
            c["non_ev_load_kwh"][split:],
            c["ev_ac_kwh"][split:],
            c["pv_ac_kwh"][split:],
            soc[split],
            s,
            dt,
        )
        actual_hours = _hourly(measured, step)
        previous = actual_hours[HOURS - WEEK : -WEEK]
        actual = actual_hours[HOURS:]
        predicted = _hourly(model, step)
        total, modeled = math.fsum(measured[split:]), math.fsum(model)
        peak, forecast_peak = max(actual), max(predicted)
        hourly_error = e * step
        total_error = hourly_error * HOURS
        if total <= total_error or peak <= hourly_error:
            raise ValueError("Measured import must exceed its error bound for percentage scores.")
        metrics = {
            "import_mae_kw": (_mae(actual, predicted), "kW", hourly_error),
            "weekly_mae_kw": (_mae(actual, previous), "kW", 2 * hourly_error),
            "bias_pct": (
                100 * (modeled - total) / total,
                "percent",
                100 * (modeled / total) * total_error / (total - total_error),
            ),
            "peak_error_kw": (abs(forecast_peak - peak), "kW", hourly_error),
            "peak_error_pct": (
                100 * abs(forecast_peak - peak) / peak,
                "percent",
                100 * (forecast_peak / peak) * hourly_error / (peak - hourly_error),
            ),
            "soc_mae_pp": (
                _mae(predicted_soc[::step], soc[split::step]),
                "percent",
                s.soc_error_pp,
            ),
            "measured_kwh": (total, "kWh", total_error),
            "modeled_kwh": (modeled, "kWh", 0.0),
        }
        if not all(math.isfinite(n) for v, _, u in metrics.values() for n in (v, u)):
            raise ValueError("Scores exceed the numerical domain.")
        return {
            "metrics": metrics,
            "residual": residual,
            "violation": violation,
            "hours": len(predicted),
        }

    def parse(self, raw_output, solver_input):
        claims = [
            {
                "statement": key,
                "quantity": PhysicalQuantity(
                    value=value,
                    unit=unit,
                    uncertainty=bound,
                    source="Conditional replay. Meter comparison error only, fixed forcing and parameters.",
                ),
            }
            for key, (value, unit, bound) in raw_output["metrics"].items()
        ]
        return claims, {}, "Frozen-policy conditional replay on the second fortnight."

    def checks(self, raw_output, solver_input):
        return [
            CheckResult(
                name=name,
                passed=raw_output[key] <= 1e-8,
                detail="Maximum numerical discrepancy in kWh",
                metric_value=raw_output[key],
                tolerance=1e-8,
            )
            for key, name in [
                ("residual", "ac_and_stored_energy"),
                ("violation", "battery_constraints"),
            ]
        ] + [
            CheckResult(
                name="full_holdout",
                passed=raw_output["hours"] == HOURS,
                detail="Every hour scored.",
            )
        ]

    def dates(self):
        start = datetime.fromisoformat(self.data["start_utc"])
        return [
            (start + timedelta(hours=n)).strftime("%Y-%m-%dT%H:%M:%SZ")
            for n in (0, HOURS, HOURS * 2)
        ]
