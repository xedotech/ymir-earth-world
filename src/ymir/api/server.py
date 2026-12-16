"""Ymir Labs · Ymir World — FastAPI Server, ComputeFabric (Cache + Async Jobs + Rate Limit), Proof Packs & Agent API."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

from fastapi import (
    FastAPI,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ymir.engines.agent_crew import AGENTS, run_multi_agent_mission
from ymir.engines.cesium_local import (
    get_local_cesium_status,
    is_localhost_request,
    resolve_local_cesium_token,
)
from ymir.engines.coupled_worlds import COUPLED_CHAINS, run_coupled_world_chain
from ymir.engines.discovery import (
    CIVILIAN_SYNTHESIS_PRESETS,
    NIST_SPECIES,
    evaluate_chemical_synthesis,
    run_inverse_design_search,
)
from ymir.engines.earth_twin import (
    FEATURED_DISTRICTS,
    fetch_real_earth_site_twin,
    fetch_satellite_tile_bytes,
    geocode_place,
)
from ymir.engines.environment import (
    EARTH_LOCATIONS,
    STANDARDS_LIBRARY,
    custom_location,
    enrich_location_live,
    get_location,
    isa_atmosphere,
)
from ymir.engines.iot_stream import IoTTelemetryHub
from ymir.engines.matter import CONSTANTS, MATERIALS
from ymir.engines.quote_audit import (
    CURRENCY_FX_PER_USD,
    QuoteAuditSpec,
    run_quote_underwriting_audit,
)
from ymir.engines.roof_design import Grid as RoofGrid
from ymir.engines.roof_design import preview as preview_roof
from ymir.engines.scientist import (
    run_device_counterfactual_campaign,
    run_energy_counterfactual_campaign,
)
from ymir.kernel.auth import AuthManager
from ymir.kernel.gap import RealityGapMeter
from ymir.kernel.ledger import ClaimLedger, PlanRevisionIntegrityError
from ymir.kernel.runtime import ComputeFabric
from ymir.kernel.spec import AccessTier, CalibrationStatus, WorldKind
from ymir.kernel.tiers import screen_request
from ymir.packs import PACK_REGISTRY, get_pack
from ymir.packs.battery import NASA_B0005_ANCHOR, run_nasa_b0005_anchor_prediction
from ymir.packs.cfd_navier_stokes_2d import GHIA_1982_RE100, run_ghia_1982_anchor_prediction
from ymir.packs.human_physiology import WEST_ALTITUDE_ANCHOR, run_west_altitude_pao2_anchor
from ymir.packs.microgrid_plan_comparison import Plan
from ymir.packs.molecular_quantum_chem import SZABO_OSTLUND_ANCHOR, run_szabo_ostlund_hf_anchor
from ymir.packs.psychology_cognitive import RATCLIFF_DDM_ANCHOR, run_ratcliff_prospect_anchor
from ymir.packs.structural_fea_2d import run_timoshenko_beam_anchor
from ymir.proofpack import meter_receipt
from ymir.proofpack.builder import (
    build_proof_pack_json,
    build_proof_pack_pdf,
    build_quote_underwriting_pdf,
    verify_proof_pack_bundle,
)
from ymir.proofpack.microgrid_review import MicrogridProofReviewError, review_microgrid_proof

LEDGER = ClaimLedger("data/ymir_ledger.sqlite")
AUTH = AuthManager("data/ymir_ledger.sqlite")
GAP_METER = RealityGapMeter()
FABRIC = ComputeFabric(ledger=LEDGER)
IOT_HUB = IoTTelemetryHub()
_QUOTE_AUDIT_DIR = Path("data/quote_audits")
_QUOTE_AUDIT_DIR.mkdir(parents=True, exist_ok=True)
_QUOTE_AUDITS: dict[str, dict[str, Any]] = {}


def _seed_reality_gap_anchors() -> None:
    """Compute real blind anchor scores for any unseeded benchmarks on startup."""
    existing = {g["anchor_name"] for g in LEDGER.list_reality_gaps()}

    def _add_if_missing(
        pack_id: str,
        anchor_name: str,
        anchor_source: str,
        predicted: list[float],
        measured: list[float],
        tolerance_pct: float,
        envelope_note: str,
    ) -> None:
        if anchor_name in existing:
            return
        GAP_METER.evaluate(
            pack_id=pack_id,
            anchor_name=anchor_name,
            anchor_source=anchor_source,
            predicted=predicted,
            measured=measured,
            tolerance_pct=tolerance_pct,
            envelope_note=envelope_note,
            ledger=LEDGER,
        )

    if "NASA PCoE B0005 18650 Capacity Fade (168 cycles)" not in existing:
        pred, meas = run_nasa_b0005_anchor_prediction()
        _add_if_missing(
            "battery_electrochem",
            "NASA PCoE B0005 18650 Capacity Fade (168 cycles)",
            NASA_B0005_ANCHOR["source"],
            pred,
            meas,
            3.5,
            "24°C, 2A discharge, 18650 Li-ion cycling envelope",
        )

    if "1D Quantum Harmonic Oscillator Eigenstates (n=0..5)" not in existing:
        q_res = get_pack("quantum_states").execute({"omega_THz": 5.0, "quantum_n": 2}, ledger=LEDGER)
        _add_if_missing(
            "quantum_states",
            "1D Quantum Harmonic Oscillator Eigenstates (n=0..5)",
            "Exact analytical eigenvalues E_n = (n + 1/2) hbar*omega",
            q_res.series["eigvals_natural"],
            [0.5, 1.5, 2.5, 3.5, 4.5, 5.5],
            0.05,
            "Non-relativistic 1D Schrödinger tridiagonal grid (N=601)",
        )

    if "US Standard Atmosphere 1976 Pressure Profile (0–10 km)" not in existing:
        alts = [0.0, 2000.0, 5000.0, 10000.0]
        isa_pred = [round(isa_atmosphere(a)["pressure_Pa"] / 1000.0, 3) for a in alts]
        isa_ref = [101.325, 79.495, 54.020, 26.436]
        _add_if_missing(
            "earth_environment",
            "US Standard Atmosphere 1976 Pressure Profile (0–10 km)",
            "NOAA / NASA / USAF US Standard Atmosphere 1976 Table",
            isa_pred,
            isa_ref,
            0.5,
            "Troposphere hydrostatic equilibrium (0–11 km)",
        )

    if "Hodgkin-Huxley (1952) Squid Giant Axon Action Potential Peak" not in existing:
        bio_res = get_pack("biology_biophysics").execute({"stimulus_uA_cm2": 10.0}, ledger=LEDGER)
        _add_if_missing(
            "biology_biophysics",
            "Hodgkin-Huxley (1952) Squid Giant Axon Action Potential Peak",
            "Hodgkin & Huxley (1952) J. Physiol. 117:500-544 (+40.0 mV peak overshoot at 10 uA/cm^2)",
            [bio_res.claims[2].quantity.value],
            [40.0],
            5.0,
            "6.3°C squid giant axon 4-state membrane conductance model",
        )

    if "Szabo & Ostlund STO-3G Restricted Hartree-Fock (H2 & HeH+)" not in existing:
        hf_pred, hf_meas = run_szabo_ostlund_hf_anchor()
        _add_if_missing(
            "molecular_quantum_chem",
            "Szabo & Ostlund STO-3G Restricted Hartree-Fock (H2 & HeH+)",
            SZABO_OSTLUND_ANCHOR["source"],
            hf_pred,
            hf_meas,
            0.5,
            "Gaussian STO-3G minimal basis Roothaan-Hall SCF energy",
        )

    if "Ghia et al. (1982) Re=100 2D Lid-Driven Cavity Centerline" not in existing:
        cfd_pred, cfd_meas = run_ghia_1982_anchor_prediction()
        _add_if_missing(
            "cfd_navier_stokes_2d",
            "Ghia et al. (1982) Re=100 2D Lid-Driven Cavity Centerline",
            GHIA_1982_RE100["source"],
            cfd_pred,
            cfd_meas,
            12.0,
            "25x25 staggered MAC Chorin Navier-Stokes projection at Re=100",
        )

    if "Timoshenko Analytical Cantilever Deflection (4 Slenderness Ratios)" not in existing:
        fem_pred, fem_meas = run_timoshenko_beam_anchor()
        _add_if_missing(
            "structural_fea_2d",
            "Timoshenko Analytical Cantilever Deflection (4 Slenderness Ratios)",
            "Exact Timoshenko shear-deformable beam formula across L=0.6–1.5 m",
            fem_pred,
            fem_meas,
            8.0,
            "2D plane-stress Q4 bilinear finite element mesh",
        )

    if "ISS Mean Low-Earth Orbit Velocity & Period (408 km)" not in existing:
        iss = get_pack("orbital_satellite").execute({"altitude_km": 408.0}, ledger=LEDGER)
        _add_if_missing(
            "orbital_satellite",
            "ISS Mean Low-Earth Orbit Velocity & Period (408 km)",
            "NASA ISS Flight Dynamics mean circular orbit telemetry (408 km)",
            [iss.claims[0].quantity.value, iss.claims[1].quantity.value],
            [7660.0, 92.68],
            0.5,
            "WGS84 two-body circular LEO kinematics",
        )

    if "Ratcliff (1978) Two-Choice Drift-Diffusion Cognitive Accuracy" not in existing:
        ddm_pred, ddm_meas = run_ratcliff_prospect_anchor()
        _add_if_missing(
            "psychology_cognitive_dynamics",
            "Ratcliff (1978) Two-Choice Drift-Diffusion Cognitive Accuracy",
            RATCLIFF_DDM_ANCHOR["source"],
            ddm_pred,
            ddm_meas,
            3.5,
            "2,500-trial Euler-Maruyama Monte Carlo vs analytical Wiener DDM",
        )

    if "West Respiratory High-Altitude Alveolar PaO2 (0–5,000 m)" not in existing:
        west_pred, west_meas = run_west_altitude_pao2_anchor()
        _add_if_missing(
            "human_physiology_cardio",
            "West Respiratory High-Altitude Alveolar PaO2 (0–5,000 m)",
            WEST_ALTITUDE_ANCHOR["source"],
            west_pred,
            west_meas,
            5.0,
            "ISA-1976 alveolar gas equation across 0–5 km ascent",
        )

    if "Chen et al. (2000) Supply-Chain Bullwhip Bound (L=14 & L=28 d)" not in existing:
        urb_pack = get_pack("urban_grid_supply_chain")
        b14 = urb_pack.execute({"supply_lead_days": 14.0, "smoothing_window": 14.0}, ledger=LEDGER)
        b28 = urb_pack.execute({"supply_lead_days": 28.0, "smoothing_window": 14.0}, ledger=LEDGER)
        _add_if_missing(
            "urban_grid_supply_chain",
            "Chen et al. (2000) Supply-Chain Bullwhip Bound (L=14 & L=28 d)",
            "Chen et al. (2000) Management Science 46(3): 1 + 2(L/p) + 2(L/p)^2 exact lower bound",
            [b14.claims[3].quantity.value, b28.claims[3].quantity.value],
            [5.0, 13.0],
            0.5,
            "AR(1)/moving-average order amplification across 14-day & 28-day lead times (p=14d)",
        )

    if "ASML Low-NA (0.33) & High-NA (0.55) Rayleigh Half-Pitch Resolution (13.5 nm)" not in existing:
        euv_pack = get_pack("semiconductor_euv")
        lo_na = euv_pack.execute({"wavelength_nm": 13.5, "numerical_aperture": 0.33, "k1_factor": 0.30}, ledger=LEDGER)
        hi_na = euv_pack.execute({"wavelength_nm": 13.5, "numerical_aperture": 0.55, "k1_factor": 0.30}, ledger=LEDGER)
        _add_if_missing(
            "semiconductor_euv",
            "ASML Low-NA (0.33) & High-NA (0.55) Rayleigh Half-Pitch Resolution (13.5 nm)",
            "Rayleigh-Abbe diffraction limit CD = k1 * lambda / NA (k1=0.30, lambda=13.5 nm)",
            [lo_na.claims[0].quantity.value, hi_na.claims[0].quantity.value],
            [12.273, 7.364],
            0.5,
            "13.5 nm EUV lithography Low-NA (0.33) & High-NA (0.55) half-pitch scaling",
        )

    if "ITU-R P.525 Free-Space Path Loss (2.4 GHz & 28 GHz, 1 km)" not in existing:
        em_pack = get_pack("electromagnetics")
        em24 = em_pack.execute({"frequency_GHz": 2.4, "distance_km": 1.0}, ledger=LEDGER)
        em28 = em_pack.execute({"frequency_GHz": 28.0, "distance_km": 1.0}, ledger=LEDGER)
        _add_if_missing(
            "electromagnetics",
            "ITU-R P.525 Free-Space Path Loss (2.4 GHz & 28 GHz, 1 km)",
            "ITU-R P.525 Friis exact FSPL = 20*log10(4*pi*d*f/c) at 1 km",
            [em24.claims[0].quantity.value, em28.claims[0].quantity.value],
            [100.052, 121.391],
            0.25,
            "1 km terrestrial/space LOS propagation at 2.4 GHz & 28 GHz",
        )

    if "Cengel & Boles Non-Ideal Brayton Cycle Thermal Efficiency (rp=10 & 20)" not in existing:
        aero_pack = get_pack("aerodynamics_thermo")
        b10 = aero_pack.execute({"altitude_m": 0.0, "pressure_ratio": 10.0}, ledger=LEDGER)
        b20 = aero_pack.execute({"altitude_m": 0.0, "pressure_ratio": 20.0}, ledger=LEDGER)
        _add_if_missing(
            "aerodynamics_thermo",
            "Cengel & Boles Non-Ideal Brayton Cycle Thermal Efficiency (rp=10 & 20)",
            "Cengel & Boles Air-Standard Brayton (eta_c=0.86, eta_t=0.89, gamma=1.4, T1=288.15K, T3=1450K)",
            [b10.claims[4].quantity.value, b20.claims[4].quantity.value],
            [36.50, 40.75],
            0.5,
            "Sea-level ISA Brayton cycle thermal efficiency across compression ratios 10 and 20",
        )

    if "Erickson & Maksimovic Synchronous Buck Efficiency (48V->24V, 1200 W)" not in existing:
        ckt_pack = get_pack("circuits_technology")
        ckt = ckt_pack.execute(
            {"v_in_V": 48.0, "v_out_V": 24.0, "load_power_W": 1200.0, "switching_freq_kHz": 100.0},
            ledger=LEDGER,
        )
        _add_if_missing(
            "circuits_technology",
            "Erickson & Maksimovic Synchronous Buck Efficiency (48V->24V, 1200 W)",
            "Erickson & Maksimovic Fundamentals of Power Electronics analytical conduction+switching loss",
            [ckt.claims[0].quantity.value],
            [96.84],
            0.5,
            "48 V to 24 V synchronous buck stage at 1200 W / 100 kHz switching",
        )

    if "Richardson 2nd-Order Convergence Proof (Damped Harmonic Oscillator)" not in existing:
        math_pack = get_pack("mathematics_verifier")
        m_res = math_pack.execute({"damping_zeta": 0.15, "omega_rad_s": 8.0}, ledger=LEDGER)
        _add_if_missing(
            "mathematics_verifier",
            "Richardson 2nd-Order Convergence Proof (Damped Harmonic Oscillator)",
            "Exact theoretical asymptotic order p = 2.0 for 2nd-order trapezoidal ODE integrator",
            [m_res.claims[1].quantity.value],
            [2.0],
            3.0,
            "Grid-refinement N->2N->4N order verification vs SymPy symbolic truth",
        )

    if "Atkins van 't Hoff Thermodynamic Equilibrium (300 K & 600 K)" not in existing:
        chem_pack = get_pack("chemistry_kinetics_md")
        ch300 = chem_pack.execute({"temperature_K": 300.0}, ledger=LEDGER)
        ch600 = chem_pack.execute({"temperature_K": 600.0}, ledger=LEDGER)
        _add_if_missing(
            "chemistry_kinetics_md",
            "Atkins van 't Hoff Thermodynamic Equilibrium (300 K & 600 K)",
            "Atkins Physical Chemistry van 't Hoff K_eq = exp(-(dH - T*dS)/(R*T))",
            [ch300.claims[1].quantity.value, ch600.claims[1].quantity.value],
            [67.3251, 1.8246],
            0.1,
            "Gas-phase isomerization thermodynamic equilibrium at 300 K and 600 K",
        )

    if "Newton-Euler EV Highway Consumption (90 & 110 km/h, 21 degC)" not in existing:
        ev_pack = get_pack("ev_vehicle")
        ev90 = ev_pack.execute({"location_id": "london", "cruise_speed_kmh": 90.0, "ambient_temp_C": 21.0}, ledger=LEDGER)
        ev110 = ev_pack.execute({"location_id": "london", "cruise_speed_kmh": 110.0, "ambient_temp_C": 21.0}, ledger=LEDGER)
        _add_if_missing(
            "ev_vehicle",
            "Newton-Euler EV Highway Consumption (90 & 110 km/h, 21 degC)",
            "Longitudinal drag + rolling resistance balance P_batt / v (1840 kg, Cd=0.22, A=2.22 m^2)",
            [ev90.claims[2].quantity.value, ev110.claims[2].quantity.value],
            [110.5, 138.0],
            1.0,
            "Sea-level ISA steady highway Wh/km across 90 km/h & 110 km/h cruise",
        )

    if "Clinical 2-Compartment Pharmacokinetics AUC (500 mg Dose, CL=8 L/h)" not in existing:
        gen_pack = get_pack("genetics_healthcare")
        pk_res = gen_pack.execute({"dose_mg": 500.0, "bioavailability_F": 0.85, "clearance_L_h": 8.0}, ledger=LEDGER)
        _add_if_missing(
            "genetics_healthcare",
            "Clinical 2-Compartment Pharmacokinetics AUC (500 mg Dose, CL=8 L/h)",
            "Rowland & Tozer Clinical Pharmacokinetics exact AUC_inf = F * Dose / CL = 53.125 mg*h/L",
            [pk_res.series["auc_inf_mg_h_L"]],
            [53.125],
            0.25,
            "First-order oral absorption & linear renal clearance exposure identity",
        )

    if "JESD22-B111 Drop-Shock Impact Velocity (1.0 m & 2.0 m)" not in existing:
        rel_pack = get_pack("reliability_mechanics")
        r1 = rel_pack.execute({"drop_height_m": 1.0}, ledger=LEDGER)
        r2 = rel_pack.execute({"drop_height_m": 2.0}, ledger=LEDGER)
        _add_if_missing(
            "reliability_mechanics",
            "JESD22-B111 Drop-Shock Impact Velocity (1.0 m & 2.0 m)",
            "Exact free-fall kinematics v = sqrt(2 * g0 * h) under CODATA standard gravity",
            [r1.claims[3].quantity.value, r2.claims[3].quantity.value],
            [4.429, 6.263],
            0.1,
            "Board-level handheld drop impact velocity calibration at 1.0 m and 2.0 m",
        )

    if "EN 590 Diesel Thermochemical Balance & 24h Grid Reliability (pvlib)" not in existing:
        mg_pack = get_pack("energy_microgrid")
        mg_diesel = mg_pack.execute(
            {
                "location_id": "lagos",
                "pv_kwp": 0.5,
                "battery_kwh": 1.0,
                "daily_load_kwh": 5000.0,
                "grid_uptime_hours": 0.0,
                "has_diesel_backup": True,
                "cloudy_week_stress": False,
                "days": 30,
            },
            ledger=LEDGER,
        )
        mg_grid = mg_pack.execute(
            {
                "location_id": "san_francisco_embarcadero",
                "pv_kwp": 15.0,
                "battery_kwh": 30.0,
                "daily_load_kwh": 65.0,
                "grid_uptime_hours": 24.0,
                "has_diesel_backup": False,
                "cloudy_week_stress": False,
                "days": 30,
            },
            ledger=LEDGER,
        )
        _add_if_missing(
            "energy_microgrid",
            "EN 590 Diesel Thermochemical Balance & 24h Grid Reliability (pvlib)",
            "IPCC/NIST EN 590 LHV (9.96 kWh/L x 0.31 = 3.0876 kWh/L) + Zero-Unserved Energy Conservation",
            [mg_diesel.claims[2].quantity.value, mg_grid.claims[0].quantity.value],
            [591073.97, 100.0],
            1.0,
            "30-day pvlib hourly energy conservation & IPCC/NIST EN 590 diesel conversion",
        )

    if "Closed-Form BOM CAPEX, 5-Yr TCO & Deterministic LCOE Identity" not in existing:
        vc_pack = get_pack("virtual_company")
        vc_res = vc_pack.execute(
            {
                "location_id": "london",
                "pv_kwp": 10.0,
                "battery_kwh": 20.0,
                "chemistry": "lfp_cell",
                "battery_eol_months": 120.0,
                "diesel_liters_per_year": 0.0,
                "grid_kwh_per_year": 0.0,
                "annual_load_kwh": 10000.0,
                "horizon_years": 5.0,
                "epc_markup_pct": 25.0,
                "fx_volatility_pct": 0.0,
            },
            ledger=LEDGER,
        )
        _add_if_missing(
            "virtual_company",
            "Closed-Form BOM CAPEX, 5-Yr TCO & Deterministic LCOE Identity",
            "Exact NREL ATB / Lazard capital + 2.5%/yr fixed O&M zero-fuel LCOE accounting identity",
            [
                vc_res.claims[2].quantity.value,
                vc_res.claims[1].quantity.value,
                vc_res.claims[0].quantity.value,
            ],
            [14000.0, 15750.0, 0.315],
            0.5,
            "10 kWp / 20 kWh LFP zero-replacement 5-yr deterministic CAPEX/TCO/LCOE identity",
        )


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    _seed_reality_gap_anchors()
    yield


app = FastAPI(
    title="Ymir Labs · Ymir World API",
    version="1.0.0",
    description="Physics-first virtual R&D operating system with Claim Ledger, real solvers, Virtual Company, and Proof Packs.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _enforce_rate_limit(request: Request, tier: AccessTier) -> AccessTier:
    raw_key = request.headers.get("X-Ymir-API-Key")
    ok, key_tier, key_info = AUTH.verify_key(raw_key)
    if not ok:
        raise HTTPException(
            status_code=401,
            detail="Authentication failed: missing, invalid, or revoked X-Ymir-API-Key.",
        )
    effective_tier = key_tier if key_info is not None else tier
    subject = key_info["key_id"] if key_info is not None else (request.client.host if request.client else "local")
    allowed, _rem = FABRIC.rate_limiter.allow(subject, effective_tier)
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Rate limit exceeded for tier {effective_tier.value}.")
    return effective_tier


def _load_quote_audit(audit_id: str) -> dict[str, Any]:
    if audit_id in _QUOTE_AUDITS:
        return _QUOTE_AUDITS[audit_id]
    safe_id = "".join(ch for ch in audit_id if ch.isalnum() or ch in {"_", "-"})
    disk_path = _QUOTE_AUDIT_DIR / f"{safe_id}.json"
    if disk_path.exists():
        data = json.loads(disk_path.read_text(encoding="utf-8"))
        _QUOTE_AUDITS[audit_id] = data
        return data
    raise HTTPException(status_code=404, detail=f"Quote underwriting audit '{audit_id}' not found.")


class CoupledChainRequest(BaseModel):
    chain_id: str = "atomic_to_grid_economics"
    location_id: str = "lagos"
    spec_overrides: dict[str, Any] = Field(default_factory=dict)


class IoTIngestRequest(BaseModel):
    site_id: str = "lagos-site-01"
    soh_measured_pct: float = 95.5
    temp_C: float = 36.0
    pv_kw: float = 7.8
    load_kw: float = 4.6
    predicted_soh_pct: float | None = None


class ApiKeyCreateRequest(BaseModel):
    owner_name: str = Field(min_length=1, max_length=100)
    organization: str = Field(default="Independent Lab", max_length=120)
    tier: AccessTier = AccessTier.T1_VERIFIED_PRO


class PackRunRequest(BaseModel):
    spec: dict[str, Any] = Field(default_factory=dict)
    tier: AccessTier = AccessTier.T1_VERIFIED_PRO
    use_cache: bool = True


class JobSubmitRequest(BaseModel):
    pack_id: str
    spec: dict[str, Any] = Field(default_factory=dict)
    tier: AccessTier = AccessTier.T1_VERIFIED_PRO


class MissionRequest(BaseModel):
    mission: str = "microgrid_bankability"
    location_id: str = "lagos"
    spec_overrides: dict[str, Any] = Field(default_factory=dict)


class SynthesisRequest(BaseModel):
    reactants: dict[str, float]
    products: dict[str, float]
    temperature_K: float = 350.0


class InverseDesignRequest(BaseModel):
    domain: str = "battery_electrochem"
    target_metric: str = "eol_months"
    target_value: float = 60.0
    location_id: str = "lagos"


class ExternalAgentToolCall(BaseModel):
    agent_name: str = "external-agent"
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "version": "1.0.0",
        "database_backend": LEDGER.backend_name,
        "auth_required": AUTH.require_auth,
        "packs_installed": len(PACK_REGISTRY),
        "claims_in_ledger": LEDGER.count_claims(),
        "reality_gap_anchors": len(LEDGER.list_reality_gaps()),
    }


@app.get("/api/metrics")
def runtime_metrics() -> dict[str, Any]:
    return {
        **FABRIC.metrics(),
        "database_backend": LEDGER.backend_name,
        "auth_required": AUTH.require_auth,
        "api_keys_active": sum(1 for k in AUTH.list_keys() if k["active"]),
        "packs_installed": len(PACK_REGISTRY),
        "ledger_runs": len(LEDGER.list_runs(limit=1000)),
    }


@app.get("/api/world/bootstrap")
def bootstrap() -> dict[str, Any]:
    _seed_reality_gap_anchors()
    gaps = LEDGER.list_reality_gaps()
    cal_by_pack: dict[str, float] = {}
    for g in gaps:
        if not g.get("calibrated"):
            continue
        pid_g = str(g["pack_id"])
        mae = float(g["mae_pct"])
        if pid_g not in cal_by_pack or mae < cal_by_pack[pid_g]:
            cal_by_pack[pid_g] = mae

    packs_meta = []
    for pid in PACK_REGISTRY:
        p = get_pack(pid)
        cal_status = p.calibration_status.value
        gap_pct = p.reality_gap_pct
        if p.world_kind != WorldKind.HYPOTHESIS and pid in cal_by_pack:
            cal_status = CalibrationStatus.CALIBRATED.value
            gap_pct = round(cal_by_pack[pid], 3)
        packs_meta.append(
            {
                "pack_id": p.pack_id,
                "name": p.name,
                "domain": p.domain.value,
                "world_kind": p.world_kind.value,
                "fidelity_rung": p.fidelity_rung.value,
                "solver_name": p.solver_name,
                "solver_version": p.solver_version,
                "calibration_status": cal_status,
                "reality_gap_pct": gap_pct,
                "envelope": p.envelope().model_dump(),
            }
        )
    return {
        "locations": [loc.model_dump() for loc in EARTH_LOCATIONS.values()],
        "packs": packs_meta,
        "agents": AGENTS,
        "standards": STANDARDS_LIBRARY,
        "materials_count": len(MATERIALS),
        "meter_replay_enabled": screen_request("", meter_receipt.MeterDispatchReplayPack.pack_id).allowed,
        "constants_count": len(CONSTANTS),
        "claims_total": LEDGER.count_claims(),
        "database_backend": LEDGER.backend_name,
        "auth_required": AUTH.require_auth,
        "currencies": CURRENCY_FX_PER_USD,
        "reality_gaps": gaps,
        "recent_runs": LEDGER.list_runs(limit=20),
    }


@app.get("/api/locations/{location_id}")
def fetch_location(
    location_id: str, live: bool = False, lat: float | None = None, lon: float | None = None
) -> dict[str, Any]:
    if location_id == "custom" and lat is not None and lon is not None:
        loc = custom_location(lat, lon)
    else:
        try:
            loc = get_location(location_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
    if live:
        loc = enrich_location_live(loc)
    return loc.model_dump()


@app.get("/api/microgrid/meter-sample")
def meter_sample():
    return meter_receipt.sample()


@app.post("/api/microgrid/meter-replay")
async def replay_meters(request: Request):
    if (not is_localhost_request(request.client.host if request.client else None,
                                  request.headers.get("host"), request.headers.get("x-forwarded-for"))
            or request.headers.get("origin", str(request.base_url).rstrip("/")) != str(request.base_url).rstrip("/")
            or "forwarded" in request.headers or "x-forwarded-for" in request.headers):
        raise HTTPException(403, "Use a direct local Ymir workspace.")
    tier = _enforce_rate_limit(request, AccessTier.T1_VERIFIED_PRO)
    if not screen_request("", meter_receipt.MeterDispatchReplayPack.pack_id, tier).allowed:
        raise HTTPException(403, "Meter replay requires owner approval in this workspace.")
    if request.headers.get("content-type","").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "Expected JSON.")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 2 * 1024 * 1024:
            raise HTTPException(413, "Replay body exceeds 2 MiB.")
        body.extend(chunk)
    try:
        result = await run_in_threadpool(meter_receipt.replay, body)
    except PermissionError:
        raise HTTPException(403, "Meter replay requires owner approval in this workspace.") from None
    except (UnicodeError, OverflowError):
        raise HTTPException(422, "Invalid file encoding or data range.") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    return JSONResponse(result, headers={"Cache-Control":"no-store"})


@app.post("/api/microgrid/plan-revisions", status_code=201)
def publish_plan_revision(revision: Plan, request: Request) -> dict[str, Any]:
    if not is_localhost_request(
        request.client.host if request.client else None,
        request.headers.get("host"),
        request.headers.get("x-forwarded-for"),
    ):
        raise HTTPException(status_code=403, detail="Publish plan revisions from a local Ymir workspace.")
    origin = request.headers.get("origin")
    if origin and origin != f"{request.url.scheme}://{request.url.netloc}":
        raise HTTPException(status_code=403, detail="Publish from the same Ymir workspace.")
    _enforce_rate_limit(request, AccessTier.T1_VERIFIED_PRO)
    if revision.revision > 2**53 - 1:
        raise HTTPException(status_code=422, detail="The revision number exceeds the interoperable integer range.")
    try:
        return LEDGER.put_plan_revision(revision.model_dump())
    except PlanRevisionIntegrityError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.exception_handler(RequestValidationError)
async def handle_request_validation(request: Request, exc: RequestValidationError) -> JSONResponse:
    try:
        return await request_validation_exception_handler(request, exc)
    except ValueError:
        if request.scope.get("endpoint") is not publish_plan_revision:
            raise
        # Validation can reject a malformed value that cannot itself be encoded as JSON.
        errors = [{key: item[key] for key in ("type", "loc", "msg")} for item in exc.errors()]
        return JSONResponse(status_code=422, content={"detail": errors})


@app.get("/api/microgrid/plan-revisions/{digest}")
def fetch_plan_revision(digest: str) -> dict[str, Any]:
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise HTTPException(status_code=404, detail="Plan revision not found.")
    try:
        record = LEDGER.get_plan_revision(digest)
    except PlanRevisionIntegrityError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="Plan revision not found.")
    return record


@app.post("/api/microgrid/review-proof")
async def review_microgrid_proof_route(request: Request) -> dict[str, Any]:
    tier = _enforce_rate_limit(request, AccessTier.T1_VERIFIED_PRO)
    max_bytes = 1024 * 1024
    try:
        declared_bytes = int(request.headers.get("content-length", "0"))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid content length.") from exc
    if declared_bytes > max_bytes:
        raise HTTPException(status_code=413, detail="The Proof Pack must be at most 1 MiB.")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > max_bytes:
            raise HTTPException(status_code=413, detail="The Proof Pack must be at most 1 MiB.")
        body.extend(chunk)
    try:
        return await run_in_threadpool(review_microgrid_proof, body, tier)
    except MicrogridProofReviewError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/packs/{pack_id}/run")
def run_pack(pack_id: str, req: PackRunRequest, request: Request) -> dict[str, Any]:
    effective_tier = _enforce_rate_limit(request, req.tier)
    if pack_id not in PACK_REGISTRY:
        raise HTTPException(status_code=404, detail=f"Unknown pack '{pack_id}'.")
    try:
        result, cache_hit = FABRIC.execute_pack(
            pack_id, req.spec, tier=effective_tier, use_cache=req.use_cache
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Solver execution failed: {exc}") from exc
    out = result.model_dump()
    out["cache_hit"] = cache_hit
    return out


@app.post("/api/jobs")
def submit_async_job(req: JobSubmitRequest, request: Request) -> dict[str, Any]:
    effective_tier = _enforce_rate_limit(request, req.tier)
    if req.pack_id not in PACK_REGISTRY:
        raise HTTPException(status_code=404, detail=f"Unknown pack '{req.pack_id}'.")
    rec = FABRIC.submit_job(req.pack_id, req.spec, tier=effective_tier)
    return {"job_id": rec.job_id, "status": rec.status, "pack_id": rec.pack_id}


@app.get("/api/jobs")
def list_async_jobs(limit: int = 25) -> list[dict[str, Any]]:
    return FABRIC.list_jobs(limit=limit)


@app.get("/api/jobs/{job_id}")
def get_async_job(job_id: str) -> dict[str, Any]:
    rec = FABRIC.get_job(job_id)
    if rec is None:
        raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found.")
    return {
        "job_id": rec.job_id,
        "pack_id": rec.pack_id,
        "status": rec.status,
        "cache_hit": rec.cache_hit,
        "run_id": rec.run_id,
        "created_at": rec.created_at,
        "completed_at": rec.completed_at,
        "result": rec.result,
        "error": rec.error,
    }


@app.post("/api/campaigns/energy")
def campaign_energy(req: PackRunRequest, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(request, req.tier)
    try:
        return run_energy_counterfactual_campaign(req.spec, ledger=LEDGER)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/campaigns/device")
def campaign_device(req: PackRunRequest, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(request, req.tier)
    try:
        return run_device_counterfactual_campaign(req.spec, ledger=LEDGER)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/agents/mission")
def agent_mission(req: MissionRequest) -> dict[str, Any]:
    try:
        return run_multi_agent_mission(
            mission=req.mission,
            location_id=req.location_id,
            spec_overrides=req.spec_overrides,
            ledger=LEDGER,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/discovery/catalog")
def discovery_catalog() -> dict[str, Any]:
    return {"species": NIST_SPECIES, "presets": CIVILIAN_SYNTHESIS_PRESETS}


@app.post("/api/discovery/synthesize")
def discovery_synthesize(req: SynthesisRequest) -> dict[str, Any]:
    try:
        return evaluate_chemical_synthesis(req.reactants, req.products, req.temperature_K)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/discovery/inverse-design")
def discovery_inverse_design(req: InverseDesignRequest) -> dict[str, Any]:
    try:
        return run_inverse_design_search(
            domain=req.domain,
            target_metric=req.target_metric,
            target_value=req.target_value,
            location_id=req.location_id,
            ledger=LEDGER,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/agents/tools")
def mcp_agent_tools_manifest() -> dict[str, Any]:
    tools = []
    for pid in PACK_REGISTRY:
        p = get_pack(pid)
        tools.append(
            {
                "name": f"ymir_run_{pid}",
                "description": f"Execute verified solver pack '{p.name}' ({p.solver_name}) and commit results to the Claim Ledger.",
                "domain": p.domain.value,
                "world_kind": p.world_kind.value,
                "fidelity_rung": p.fidelity_rung.value,
                "parameters_envelope": p.envelope().model_dump(),
            }
        )
    tools.append(
        {
            "name": "ymir_synthesize_chemistry",
            "description": "Mix civilian chemical species and verify exact atom balance + NIST Gibbs free energy spontaneity.",
            "domain": "chemistry",
        }
    )
    tools.append(
        {
            "name": "ymir_inverse_design",
            "description": "Search candidate hardware/energy designs against real physics targets and reject failures.",
            "domain": "discovery",
        }
    )
    tools.append(
        {
            "name": "ymir_audit_epc_quote",
            "description": "Underwrite a real solar+battery+inverter EPC quote (overcharge, harsh-climate battery EOL, 72h blackout, counter-specs).",
            "domain": "economics",
        }
    )
    tools.append(
        {
            "name": "ymir_run_coupled_chain",
            "description": "Execute a coupled multi-scale DAG across Quantum, Continuum CFD/FEA, Physiology, Psychology, and Grid Economics.",
            "domain": "coupling",
        }
    )
    return {
        "protocol": "ymir.agent_connector.v1 (MCP / REST compatible)",
        "endpoint": "/api/agents/call",
        "rule": "AI agents never author numbers directly; every quantitative claim must reference a returned Claim Ledger ID.",
        "tools": tools,
    }


@app.post("/api/agents/call")
def call_external_agent_tool(req: ExternalAgentToolCall, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(request, AccessTier.T1_VERIFIED_PRO)
    if req.tool_name.startswith("ymir_run_"):
        pid = req.tool_name.removeprefix("ymir_run_")
        if pid == "coupled_chain":
            out = run_coupled_world_chain(
                chain_id=str(req.arguments.get("chain_id", "atomic_to_grid_economics")),
                location_id=str(req.arguments.get("location_id", "lagos")),
                spec_overrides=req.arguments.get("spec_overrides") or {},
                ledger=LEDGER,
            )
            return {"agent_name": req.agent_name, "tool": req.tool_name, "result": out}
        if pid not in PACK_REGISTRY:
            raise HTTPException(status_code=404, detail=f"Unknown solver tool '{req.tool_name}'.")
        res, cache_hit = FABRIC.execute_pack(
            pid, req.arguments, proposed_by=f"external:{req.agent_name}"
        )
        return {
            "agent_name": req.agent_name,
            "tool": req.tool_name,
            "cache_hit": cache_hit,
            "result": res.model_dump(),
        }
    if req.tool_name == "ymir_synthesize_chemistry":
        out = evaluate_chemical_synthesis(
            req.arguments.get("reactants", {}),
            req.arguments.get("products", {}),
            float(req.arguments.get("temperature_K", 350.0)),
        )
        return {"agent_name": req.agent_name, "tool": req.tool_name, "result": out}
    if req.tool_name == "ymir_inverse_design":
        out = run_inverse_design_search(
            domain=str(req.arguments.get("domain", "battery_electrochem")),
            target_metric=str(req.arguments.get("target_metric", "eol_months")),
            target_value=float(req.arguments.get("target_value", 60.0)),
            location_id=str(req.arguments.get("location_id", "lagos")),
            ledger=LEDGER,
        )
        return {"agent_name": req.agent_name, "tool": req.tool_name, "result": out}
    if req.tool_name == "ymir_audit_epc_quote":
        audit_spec = QuoteAuditSpec(**req.arguments)
        audit = run_quote_underwriting_audit(audit_spec, ledger=LEDGER)
        _QUOTE_AUDITS[audit["audit_id"]] = audit
        (_QUOTE_AUDIT_DIR / f"{audit['audit_id']}.json").write_text(json.dumps(audit, indent=2), encoding="utf-8")
        return {"agent_name": req.agent_name, "tool": req.tool_name, "result": audit}
    raise HTTPException(status_code=404, detail=f"Unknown tool '{req.tool_name}'.")


@app.get("/api/earth/districts")
def earth_featured_districts() -> dict[str, Any]:
    return {"districts": FEATURED_DISTRICTS}


@app.get("/api/earth/geocode")
def earth_geocode(q: str = "") -> dict[str, Any]:
    return {"query": q, "results": geocode_place(q)}


@app.post("/api/earth/roof-layout")
def roof_layout(grid: RoofGrid, request: Request) -> dict[str, Any]:
    tier = _enforce_rate_limit(request, AccessTier.T1_VERIFIED_PRO)
    if not screen_request("", "energy_microgrid", tier).allowed:
        raise HTTPException(403, "Roof design requires access to the energy model.")
    try:
        return preview_roof(grid)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None


@app.get("/api/earth/site-twin")
def earth_site_twin(lat: float = 37.7953, lon: float = -122.3942, radius_m: float = 340.0) -> dict[str, Any]:
    return fetch_real_earth_site_twin(lat, lon, radius_m=radius_m)


@app.get("/api/earth/satellite-tile")
def earth_satellite_tile(lat: float = 37.7953, lon: float = -122.3942, zoom: int = 16) -> Response:
    tile = fetch_satellite_tile_bytes(lat, lon, zoom=zoom)
    if tile is None:
        raise HTTPException(status_code=503, detail="Live ESRI satellite imagery tile unavailable.")
    return Response(content=tile, media_type="image/jpeg")


@app.get("/api/earth/photorealistic/status")
def earth_photorealistic_status(request: Request) -> JSONResponse:
    localhost_ok = is_localhost_request(
        request.client.host if request.client else None,
        request.headers.get("host"),
        request.headers.get("x-forwarded-for"),
    )
    payload = get_local_cesium_status(localhost_allowed=localhost_ok)
    return JSONResponse(
        content=payload,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
        },
    )


@app.post("/api/earth/photorealistic/local-token")
def earth_photorealistic_local_token(request: Request) -> JSONResponse:
    localhost_ok = is_localhost_request(
        request.client.host if request.client else None,
        request.headers.get("host"),
        request.headers.get("x-forwarded-for"),
    )
    if not localhost_ok:
        raise HTTPException(
            status_code=403,
            detail="Local Cesium ion token config is strictly restricted to localhost evaluation.",
        )
    payload = resolve_local_cesium_token()
    return JSONResponse(
        content=payload,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "X-Robots-Tag": "noindex",
        },
    )


@app.get("/api/world/coupled-chains")
def list_coupled_chains() -> dict[str, Any]:
    return {"chains": [{"chain_id": cid, **meta} for cid, meta in COUPLED_CHAINS.items()]}


@app.post("/api/world/coupled-run")
def execute_coupled_chain(req: CoupledChainRequest, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(request, AccessTier.T1_VERIFIED_PRO)
    try:
        return run_coupled_world_chain(
            chain_id=req.chain_id,
            location_id=req.location_id,
            spec_overrides=req.spec_overrides,
            ledger=LEDGER,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/iot/ingest")
def iot_ingest(req: IoTIngestRequest) -> dict[str, Any]:
    return IOT_HUB.ingest(
        site_id=req.site_id,
        soh_measured_pct=req.soh_measured_pct,
        temp_C=req.temp_C,
        pv_kw=req.pv_kw,
        load_kw=req.load_kw,
        predicted_soh_pct=req.predicted_soh_pct,
    )


@app.get("/api/iot/stream/{site_id}")
def iot_stream(site_id: str) -> dict[str, Any]:
    return IOT_HUB.get_stream(site_id)


@app.post("/api/iot/simulate-pulse/{site_id}")
def iot_simulate_pulse(site_id: str, location_id: str = "lagos") -> dict[str, Any]:
    return IOT_HUB.simulate_hil_pulse(site_id=site_id, location_id=location_id)


@app.post("/api/iot/calibrate/{site_id}")
def iot_calibrate(site_id: str) -> dict[str, Any]:
    try:
        return IOT_HUB.commit_to_reality_gap(site_id=site_id, ledger=LEDGER)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/quote/currencies")
def list_quote_currencies() -> dict[str, float]:
    return CURRENCY_FX_PER_USD


@app.post("/api/quote/audit")
def audit_epc_quote(spec: QuoteAuditSpec, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(request, AccessTier.T1_VERIFIED_PRO)
    try:
        audit = run_quote_underwriting_audit(spec, ledger=LEDGER)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Quote underwriting failed: {exc}") from exc
    _QUOTE_AUDITS[audit["audit_id"]] = audit
    (_QUOTE_AUDIT_DIR / f"{audit['audit_id']}.json").write_text(json.dumps(audit, indent=2), encoding="utf-8")
    return audit


@app.get("/api/quote/{audit_id}/json")
def export_quote_audit_json(audit_id: str) -> JSONResponse:
    audit = _load_quote_audit(audit_id)
    return JSONResponse(
        content=audit,
        headers={"Content-Disposition": f'attachment; filename="{audit_id}_underwriting.json"'},
    )


@app.get("/api/quote/{audit_id}/pdf")
def export_quote_audit_pdf(audit_id: str) -> Response:
    audit = _load_quote_audit(audit_id)
    pdf_bytes = build_quote_underwriting_pdf(audit)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{audit_id}_underwriting.pdf"'},
    )


@app.get("/api/auth/keys")
def list_api_keys() -> dict[str, Any]:
    return {
        "require_auth": AUTH.require_auth,
        "database_backend": AUTH.backend_name,
        "keys": AUTH.list_keys(),
    }


@app.post("/api/auth/keys")
def create_api_key(req: ApiKeyCreateRequest) -> dict[str, Any]:
    return AUTH.create_key(owner_name=req.owner_name, organization=req.organization, tier=req.tier)


@app.delete("/api/auth/keys/{key_id}")
def revoke_api_key(key_id: str) -> dict[str, Any]:
    ok = AUTH.revoke_key(key_id)
    if not ok:
        raise HTTPException(status_code=404, detail=f"API key '{key_id}' not found.")
    return {"revoked": True, "key_id": key_id}


@app.get("/api/ledger/claims")
def list_claims(limit: int = 80, domain: str | None = None) -> list[dict[str, Any]]:
    return [c.model_dump() for c in LEDGER.list_claims(limit=limit, domain=domain)]


@app.get("/api/ledger/count")
def count_claims() -> dict[str, int]:
    return {"total_claims": LEDGER.count_claims()}


@app.get("/api/ledger/claims/{claim_id}")
def get_claim_detail(claim_id: str) -> dict[str, Any]:
    claim = LEDGER.get_claim(claim_id)
    if claim is None:
        raise HTTPException(status_code=404, detail=f"Claim '{claim_id}' not found.")
    run = LEDGER.get_run(claim.run_id)
    return {
        "claim": claim.model_dump(),
        "run_inputs": run.inputs if run else {},
        "run_summary": run.summary if run else "",
        "run_checks": [ch.model_dump() for ch in run.checks] if run else [],
    }


@app.get("/api/ledger/runs")
def list_runs(limit: int = 30) -> list[dict[str, Any]]:
    return LEDGER.list_runs(limit=limit)


@app.get("/api/reality-gap")
def get_reality_gaps() -> list[dict[str, Any]]:
    _seed_reality_gap_anchors()
    return LEDGER.list_reality_gaps()


@app.post("/api/reality-gap/calibrate-csv")
async def calibrate_field_csv(
    pack_id: Annotated[str, Form()] = "energy_microgrid",
    anchor_name: Annotated[str, Form()] = "Uploaded Field BMS / Inverter Telemetry",
    file: Annotated[UploadFile, File()] = ...,  # type: ignore[assignment]
) -> dict[str, Any]:
    raw = (await file.read()).decode("utf-8", errors="ignore")
    reader = csv.DictReader(io.StringIO(raw))
    rows = list(reader)
    if not rows:
        raise HTTPException(status_code=400, detail="CSV has no data rows.")
    cols = set(rows[0].keys())
    if "predicted" not in cols or "measured" not in cols:
        raise HTTPException(
            status_code=400,
            detail=f"CSV must contain 'predicted' and 'measured' columns. Found: {sorted(cols)}",
        )
    report = GAP_METER.calibrate_from_csv_rows(
        pack_id=pack_id,
        anchor_name=anchor_name,
        rows=rows,
        predicted_key="predicted",
        measured_key="measured",
        tolerance_pct=12.0,
        ledger=LEDGER,
    )
    return report.model_dump()


@app.get("/api/proofpack/{run_id}/json")
def export_proofpack_json(run_id: str) -> JSONResponse:
    run = LEDGER.get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")
    bundle = build_proof_pack_json(run)
    return JSONResponse(
        content=bundle,
        headers={"Content-Disposition": f'attachment; filename="{run_id}_proofpack.json"'},
    )


@app.get("/api/proofpack/{run_id}/pdf")
def export_proofpack_pdf(run_id: str) -> Response:
    run = LEDGER.get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")
    pdf_bytes = build_proof_pack_pdf(run)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{run_id}_proofpack.pdf"'},
    )


@app.post("/api/proofpack/verify")
def verify_proofpack(bundle: dict[str, Any]) -> dict[str, Any]:
    return verify_proof_pack_bundle(bundle)


@app.websocket("/ws/mission/{mission}")
async def ws_mission(websocket: WebSocket, mission: str, location_id: str = "lagos") -> None:
    await websocket.accept()
    try:
        await websocket.send_json(
            {"event": "plan_step", "detail": f"Launching {mission} multi-agent campaign in {location_id}..."}
        )
        out = await asyncio.to_thread(run_multi_agent_mission, mission, location_id, {}, LEDGER)
        for step in out["transcript"]:
            await websocket.send_json({"event": "agent_turn", "data": step})
            await asyncio.sleep(0.25)
        await websocket.send_json({"event": "campaign_complete", "data": out})
    except WebSocketDisconnect:
        return
    except Exception as exc:  # noqa: BLE001
        await websocket.send_json({"event": "error", "detail": str(exc)})


_WEB_DIST = Path(__file__).resolve().parents[3] / "web" / "dist"
if _WEB_DIST.exists():
    app.mount("/", StaticFiles(directory=str(_WEB_DIST), html=True), name="earth-world-ui")
