"""Compose versioned design changes against one site and dispatch baseline."""

from __future__ import annotations

from typing import Annotated, Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from ymir.kernel.spec import UREG, CheckResult, PhysicalQuantity, ValidityEnvelope, sha256_of
from ymir.packs.energy_microgrid import EnergyMicrogridPack

_UTC_DAY_HOURS = int(UREG.Quantity(1, "day").to("hour").magnitude)


class PlanRevision(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    plan_id: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
    revision: int = Field(strict=True, ge=1)


class ChargingPlan(PlanRevision):
    kind: Literal["ev_charging"]
    start_hour_utc: int = Field(strict=True, ge=0, lt=_UTC_DAY_HOURS)
    duration_hours: int = Field(strict=True, ge=1, le=_UTC_DAY_HOURS)
    power_kw: float = Field(strict=True, gt=0, allow_inf_nan=False)


class StoragePlan(PlanRevision):
    kind: Literal["storage_addition"]
    capacity_kwh: float = Field(strict=True, gt=0, allow_inf_nan=False)


Plan = Annotated[ChargingPlan | StoragePlan, Field(discriminator="kind")]
_PLAN_LIST = TypeAdapter(Annotated[list[Plan], Field(max_length=8)])


def plan_effects(plans: list[Plan]) -> tuple[np.ndarray, float, float]:
    """Return the UTC demand profile, added kWh/day, and added storage kWh."""
    daily_kw = np.zeros(_UTC_DAY_HOURS, dtype=float)
    daily_kwh = 0.0
    storage_kwh = 0.0
    for plan in plans:
        if isinstance(plan, ChargingPlan):
            power = UREG.Quantity(plan.power_kw, "kW")
            hours = (plan.start_hour_utc + np.arange(plan.duration_hours)) % _UTC_DAY_HOURS
            daily_kw[hours] += power.to("kW").magnitude
            energy = power * UREG.Quantity(plan.duration_hours, "hour")
            daily_kwh += energy.to("kWh").magnitude
        else:
            storage_kwh += UREG.Quantity(plan.capacity_kwh, "kWh").to("kWh").magnitude
    return daily_kw, daily_kwh, storage_kwh


class MicrogridPlanComparisonPack(EnergyMicrogridPack):
    pack_id = "microgrid_plan_comparison"
    name = "Local microgrid plan comparison"
    solver_name = f"{EnergyMicrogridPack.solver_name} + linked plan comparison"
    solver_version = f"{EnergyMicrogridPack.solver_version}-plans-1"

    def envelope(self) -> ValidityEnvelope:
        envelope = super().envelope()
        return envelope.model_copy(update={
            "assumptions": [
                *envelope.assumptions,
                "Both cases use one site, weather sequence, equipment chemistry, and outage schedule.",
                "Charging is a repeating UTC wall-load schedule. Added storage shares the modeled battery chemistry and dispatch settings.",
            ],
            "known_limitations": [
                *envelope.known_limitations,
                "An hourly import peak cannot establish electrical service or protection compliance.",
                "Site demand and plan changes are design assumptions unless supplied from site measurements.",
            ],
        })

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        plans = sorted(_PLAN_LIST.validate_python(spec.get("plans", [])), key=lambda plan: plan.plan_id)
        if len({plan.plan_id for plan in plans}) != len(plans):
            raise ValueError("Select only one revision of each plan.")
        site = super().build_input(spec)
        if not 7 <= site["days"] <= 90:
            raise ValueError("The dispatch comparison supports 7 to 90 days.")
        _, extra_kwh, storage_kwh = plan_effects(plans)
        combined = {
            **site,
            "daily_load_kwh": site["daily_load_kwh"] + extra_kwh,
            "battery_kwh": site["battery_kwh"] + storage_kwh,
        }
        for case in (site, combined):
            inside, violations = self.envelope().check(case)
            if not inside:
                raise ValueError("Microgrid comparison outside the solver envelope. " + " ".join(violations))
        return {**site, "plans": [plan.model_dump() for plan in plans]}

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        plans = _PLAN_LIST.validate_python(solver_input["plans"])
        daily_kw, daily_kwh, storage_kwh = plan_effects(plans)
        combined_site = {**solver_input, "battery_kwh": solver_input["battery_kwh"] + storage_kwh}
        return {
            "baseline": super().run(solver_input),
            "combined": super().run(combined_site, daily_extra_load_kw=daily_kw),
            "combined_site": combined_site,
            "added_daily_kwh": daily_kwh,
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict], dict, str]:
        metrics = (
            ("total_load_kwh", "Total site electricity demand", "kWh"),
            ("peak_grid_import_kw", "Peak hourly grid import", "kW"),
            ("total_unserved_kwh", "Unserved electricity demand", "kWh"),
        )
        claims = [
            {
                "statement": f"{case.title()} · {label}",
                "quantity": PhysicalQuantity(
                    value=round(raw_output[case][metric], 6), unit=unit,
                    source="Modeled dispatch with stated assumptions. Physical prediction uncertainty is unquantified.",
                ),
            }
            for case in ("baseline", "combined")
            for metric, label, unit in metrics
        ]
        plans = [{**plan, "sha256": sha256_of(plan)} for plan in solver_input["plans"]]
        series = {
            "days": solver_input["days"],
            "grid_uptime_hours": solver_input["grid_uptime_hours"],
            "has_diesel_backup": solver_input["has_diesel_backup"],
            "baseline_battery_kwh": solver_input["battery_kwh"],
            "combined_battery_kwh": raw_output["combined_site"]["battery_kwh"],
            "plans": plans,
        }
        summary = f"{solver_input['location_name']} · baseline and combined plan dispatch over {solver_input['days']} modeled days."
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        checks = []
        for case, case_input in (("baseline", solver_input), ("combined", raw_output["combined_site"])):
            checks.extend(
                check.model_copy(update={"name": f"{case}_{check.name}"})
                for check in super().checks(raw_output[case], case_input)
            )
        actual = raw_output["combined"]["total_load_kwh"] - raw_output["baseline"]["total_load_kwh"]
        expected = raw_output["added_daily_kwh"] * solver_input["days"]
        error = abs(actual - expected)
        checks.append(CheckResult(
            name="plan_load_energy_conservation", passed=error < 1e-6,
            detail="Added demand equals total scheduled charging energy over the common run.",
            metric_value=error, tolerance=1e-6,
        ))
        return checks
