"""Ymir Labs · Ymir World — FastAPI Server, ComputeFabric (Cache + Async Jobs + Rate Limit), Proof Packs & Agent API."""

from __future__ import annotations

import asyncio
import csv
import io
import json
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
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ymir.engines.agent_crew import AGENTS, run_multi_agent_mission
from ymir.engines.discovery import (
    CIVILIAN_SYNTHESIS_PRESETS,
    NIST_SPECIES,
    evaluate_chemical_synthesis,
    run_inverse_design_search,
)
from ymir.engines.environment import (
    EARTH_LOCATIONS,
    STANDARDS_LIBRARY,
    custom_location,
    enrich_location_live,
    get_location,
    isa_atmosphere,
)
from ymir.engines.matter import CONSTANTS, MATERIALS
from ymir.engines.quote_audit import (
    CURRENCY_FX_PER_USD,
    QuoteAuditSpec,
    run_quote_underwriting_audit,
)
from ymir.engines.scientist import (
    run_device_counterfactual_campaign,
    run_energy_counterfactual_campaign,
)
from ymir.kernel.auth import AuthManager
from ymir.kernel.gap import RealityGapMeter
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.runtime import ComputeFabric
from ymir.kernel.spec import AccessTier
from ymir.packs import PACK_REGISTRY, get_pack
from ymir.packs.battery import NASA_B0005_ANCHOR, run_nasa_b0005_anchor_prediction
from ymir.proofpack.builder import (
    build_proof_pack_json,
    build_proof_pack_pdf,
    build_quote_underwriting_pdf,
    verify_proof_pack_bundle,
)

LEDGER = ClaimLedger("data/ymir_ledger.sqlite")
AUTH = AuthManager("data/ymir_ledger.sqlite")
GAP_METER = RealityGapMeter()
FABRIC = ComputeFabric(ledger=LEDGER)
_QUOTE_AUDIT_DIR = Path("data/quote_audits")
_QUOTE_AUDIT_DIR.mkdir(parents=True, exist_ok=True)
_QUOTE_AUDITS: dict[str, dict[str, Any]] = {}


def _seed_reality_gap_anchors() -> None:
    """Compute real blind anchor scores once on startup if table is empty."""
    if LEDGER.list_reality_gaps():
        return
    pred, meas = run_nasa_b0005_anchor_prediction()
    GAP_METER.evaluate(
        pack_id="battery_electrochem",
        anchor_name="NASA PCoE B0005 18650 Capacity Fade (168 cycles)",
        anchor_source=NASA_B0005_ANCHOR["source"],
        predicted=pred,
        measured=meas,
        tolerance_pct=3.5,
        envelope_note="24°C, 2A discharge, 18650 Li-ion cycling envelope",
        ledger=LEDGER,
    )
    q_res = get_pack("quantum_states").execute({"omega_THz": 5.0, "quantum_n": 2}, ledger=LEDGER)
    GAP_METER.evaluate(
        pack_id="quantum_states",
        anchor_name="1D Quantum Harmonic Oscillator Eigenstates (n=0..5)",
        anchor_source="Exact analytical eigenvalues E_n = (n + 1/2) hbar*omega",
        predicted=q_res.series["eigvals_natural"],
        measured=[0.5, 1.5, 2.5, 3.5, 4.5, 5.5],
        tolerance_pct=0.05,
        envelope_note="Non-relativistic 1D Schrödinger tridiagonal grid (N=601)",
        ledger=LEDGER,
    )
    alts = [0.0, 2000.0, 5000.0, 10000.0]
    isa_pred = [round(isa_atmosphere(a)["pressure_Pa"] / 1000.0, 3) for a in alts]
    isa_ref = [101.325, 79.495, 54.020, 26.436]
    GAP_METER.evaluate(
        pack_id="earth_environment",
        anchor_name="US Standard Atmosphere 1976 Pressure Profile (0–10 km)",
        anchor_source="NOAA / NASA / USAF US Standard Atmosphere 1976 Table",
        predicted=isa_pred,
        measured=isa_ref,
        tolerance_pct=0.5,
        envelope_note="Troposphere hydrostatic equilibrium (0–11 km)",
        ledger=LEDGER,
    )
    bio_res = get_pack("biology_biophysics").execute({"stimulus_uA_cm2": 10.0}, ledger=LEDGER)
    GAP_METER.evaluate(
        pack_id="biology_biophysics",
        anchor_name="Hodgkin-Huxley (1952) Squid Giant Axon Action Potential Peak",
        anchor_source="Hodgkin & Huxley (1952) J. Physiol. 117:500-544 (+40.0 mV peak overshoot at 10 uA/cm^2)",
        predicted=[bio_res.claims[2].quantity.value],
        measured=[40.0],
        tolerance_pct=5.0,
        envelope_note="6.3°C squid giant axon 4-state membrane conductance model",
        ledger=LEDGER,
    )


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    _seed_reality_gap_anchors()
    yield


app = FastAPI(
    title="Ymir Labs · Ymir World API",
    version="0.1.0",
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
        "version": "0.2.0",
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
    packs_meta = []
    for pid in PACK_REGISTRY:
        p = get_pack(pid)
        packs_meta.append(
            {
                "pack_id": p.pack_id,
                "name": p.name,
                "domain": p.domain.value,
                "world_kind": p.world_kind.value,
                "fidelity_rung": p.fidelity_rung.value,
                "solver_name": p.solver_name,
                "solver_version": p.solver_version,
                "calibration_status": p.calibration_status.value,
                "reality_gap_pct": p.reality_gap_pct,
                "envelope": p.envelope().model_dump(),
            }
        )
    return {
        "locations": [loc.model_dump() for loc in EARTH_LOCATIONS.values()],
        "packs": packs_meta,
        "agents": AGENTS,
        "standards": STANDARDS_LIBRARY,
        "materials_count": len(MATERIALS),
        "constants_count": len(CONSTANTS),
        "claims_total": LEDGER.count_claims(),
        "database_backend": LEDGER.backend_name,
        "auth_required": AUTH.require_auth,
        "currencies": CURRENCY_FX_PER_USD,
        "reality_gaps": LEDGER.list_reality_gaps(),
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
