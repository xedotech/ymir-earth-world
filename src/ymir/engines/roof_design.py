"""A roof design binds grid indices to a fixed module and curated footprint."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ymir.engines.earth_twin import FEATURED_DISTRICTS, _load_curated_district_snapshot
from ymir.engines.matter import ROOF_MODULE
from ymir.engines.roof_geometry import layout_slots
from ymir.kernel.spec import UREG, PhysicalQuantity, canonical_json, sha256_of

VERSION = "roof-grid-v1"
DISTRICTS = frozenset(d["district_id"] for d in FEATURED_DISTRICTS)


class Grid(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)
    district_id: str
    building_id: str = Field(min_length=1, max_length=100)
    clearance_mm: int = Field(ge=0, le=10000)
    gap_mm: int = Field(ge=0, le=2000)
    rotate: bool

    @field_validator("district_id")
    @classmethod
    def curated(cls, value: str) -> str:
        if value not in DISTRICTS:
            raise ValueError("Choose a bundled district.")
        return value


class RoofDesign(Grid):
    slots_sha256: str = Field(pattern="^[a-f0-9]{64}$")
    excluded: list[int] = Field(max_length=12000)


def preview(grid: Grid) -> dict[str, Any]:
    district = _load_curated_district_snapshot(grid.district_id)
    if not district or district["district_id"] != grid.district_id:
        raise ValueError("District snapshot unavailable.")
    matches = [b for b in district["buildings"] if b["id"] == grid.building_id]
    if len(matches) != 1 or matches[0].get("roof_shape") != "flat":
        raise ValueError("Select a unique flat roof from this district.")
    building = matches[0]
    ring = building["polygon_m"]
    module = ROOF_MODULE.properties

    # Use the maximum documented dimensions for containment and spacing.
    def upper(key):
        q = module[key]
        return round(UREG.Quantity(q.value + q.uncertainty, q.unit).to("m").magnitude, 6)

    w, h = upper("width"), upper("length")
    slots = layout_slots(
        ring,
        width_m=w,
        length_m=h,
        clearance_m=round(UREG.Quantity(grid.clearance_mm, "mm").to("m").magnitude, 3),
        gap_m=round(UREG.Quantity(grid.gap_mm, "mm").to("m").magnitude, 3),
        rotate=grid.rotate,
    )
    source = {
        "version": VERSION,
        "snapshot_utc": district["osm_snapshot_utc"],
        "attribution": district["osm_attribution"],
        "district_id": grid.district_id,
        "building_id": grid.building_id,
        "building_name": building.get("name") or grid.building_id,
        "lat": district["lat"],
        "lon": district["lon"],
        "footprint_sha256": sha256_of(building),
        "module": ROOF_MODULE.model_dump(),
    }
    dims = {k: getattr(grid, k) for k in Grid.model_fields}
    return {
        "grid": dims,
        "polygon_m": ring,
        "centers_m": slots,
        "width_m": h if grid.rotate else w,
        "length_m": w if grid.rotate else h,
        "height_m": building["height_m"],
        "source": source,
        "slots_sha256": sha256_of([source, dims, slots]),
    }


class Scenario(BaseModel):
    model_config = ConfigDict(strict=True, allow_inf_nan=False)
    roof_design: RoofDesign
    battery_kwh: float = Field(ge=1, le=20000)
    daily_load_kwh: float = Field(ge=1, le=30000)


def design_inputs(spec, normalize):
    request = Scenario.model_validate(spec)
    design = request.roof_design
    layout = preview(design)
    if design.slots_sha256 != layout["slots_sha256"]:
        raise ValueError("The footprint or module layout changed. Rebuild the grid before editing.")
    available = len(layout["centers_m"])
    excluded = design.excluded
    if excluded != sorted(set(excluded)) or any(i < 0 or i >= available for i in excluded):
        raise ValueError("Removed slots must be distinct, sorted and within this roof.")
    count = available - len(excluded)
    nominal = ROOF_MODULE.properties["rated_power"].convert_to("kW")
    peak = round(count * nominal.value, 6)
    if not 0.5 <= peak <= 5000:
        raise ValueError("Choose a layout from 0.5 to 5000 kWp.")
    source = layout["source"]
    site = normalize(
        {
            "location_id": design.district_id,
            "latitude": source["lat"],
            "longitude": source["lon"],
            "pv_kwp": peak,
            "battery_kwh": request.battery_kwh,
            "daily_load_kwh": request.daily_load_kwh,
            "cloudy_week_stress": False,
            "has_diesel_backup": False,
            "days": 30,
        }
    )
    site.update(
        {
            "roof_design": design.model_dump(),
            "roof_source": source,
            "module_count": count,
            "slot_count": available,
            "roof_design_sha256": sha256_of(design.model_dump()),
        }
    )
    if set(spec) - set(Scenario.model_fields) and canonical_json(site) != canonical_json(spec):
        raise ValueError(
            "The design's derived site inputs must match the original roof and equipment."
        )
    return site


def run_design(site, dispatch):
    nominal = ROOF_MODULE.properties["rated_power"].convert_to("kW")
    spread = site["module_count"] * nominal.uncertainty
    peak = site["pv_kwp"]
    # Matched reference removes just the array. The same battery starts at the same charge.
    cases = [dispatch({**site, "pv_kwp": p}) for p in (0, peak, peak - spread, peak + spread)]
    return {"cases": cases, "spread": spread}


def parse_design(raw, site):
    reference, proposed, low, high = raw["cases"]

    def metric(name, value, unit, bound):
        return {
            "statement": name,
            "quantity": PhysicalQuantity(
                value=value,
                unit=unit,
                uncertainty=bound,
                source="Modeled June 2026. Sensitivity to module nameplate spread only.",
            ),
            "simulated_duration": "30 days at one-hour resolution",
        }

    def sensitivity(key):
        return max(abs(case[key] - proposed[key]) for case in (low, high))

    claims = [
        metric("Roof array nameplate at STC", site["pv_kwp"], "kW", raw["spread"]),
        metric(
            "Modeled PV generation", proposed["total_pv_kwh"], "kWh", sensitivity("total_pv_kwh")
        ),
    ]
    for label, key in [
        ("grid import", "total_grid_kwh"),
        ("unserved demand", "total_unserved_kwh"),
    ]:
        claims.extend(
            [
                metric("Without array, " + label, reference[key], "kWh", 0),
                metric("With array, " + label, proposed[key], "kWh", sensitivity(key)),
            ]
        )
    return (
        claims,
        {},
        (
            f"{site['roof_source']['building_name']} · {site['module_count']} horizontal panels. "
            "Generated June weather, district grid schedule and assumed demand. "
            "Footprint screening only. Roof condition, obstructions, shading and structural support are unknown."
        ),
    )
