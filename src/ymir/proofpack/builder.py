"""Self-Contained Exportable Proof Packs (JSON + ReportLab PDF) + Independent Tamper-Detecting Rerun Verifier."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from pint.errors import PintError
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from ymir.engines.economics import VirtualCompanyPack
from ymir.kernel.chain_context import ChainContext, validate_context_record
from ymir.kernel.spec import Claim, PackRunResult, sha256_of
from ymir.packs import PACK_REGISTRY, get_pack

YMIR_BROWN = colors.HexColor("#55270E")
YMIR_CREAM = colors.HexColor("#F9F0E0")
YMIR_AMBER = colors.HexColor("#D48A28")
YMIR_ORANGE = colors.HexColor("#C75B17")
YMIR_DARK = colors.HexColor("#1A0F08")


def ancestry_manifest(contexts: list[ChainContext] | None) -> dict[str, Any]:
    if not contexts:
        return {"status": "not_recorded", "context_id": None, "records": []}
    records = [
        {"context_id": context.context_id, "context": context.model_dump(mode="json")}
        for context in contexts
    ]
    return {"status": "recorded", "context_id": records[-1]["context_id"], "records": records}


def build_proof_pack_json(
    result: PackRunResult, contexts: list[ChainContext] | None = None
) -> dict[str, Any]:
    """Export numerical replay and, when explicitly requested, recorded coupling context."""
    if contexts:
        result = contexts[-1].apply_to_result(result)
    payload = {
        "schema_version": "ymir.proofpack.v1",
        "exported_at_utc": datetime.now(UTC).isoformat(),
        "run_id": result.run_id,
        "pack_id": result.pack_id,
        "domain": result.domain.value,
        "world_kind": result.world_kind.value,
        "fidelity_rung": result.fidelity_rung.value,
        "calibration_status": result.calibration_status.value,
        "reality_gap_pct": result.reality_gap_pct,
        "envelope_inside": result.envelope_inside,
        "envelope_violations": result.envelope_violations,
        "inputs": result.inputs,
        "claims": [
            c.model_dump() if contexts else c.model_copy(update={"parent_claim_ids": []}).model_dump()
            for c in result.claims
        ],
        "ancestry": ancestry_manifest(contexts),
        "checks": [ch.model_dump() for ch in result.checks],
        "summary": result.summary,
        "hashes": {
            "inputs_sha256": result.inputs_sha256,
            "outputs_sha256": result.outputs_sha256,
        },
        "reproduce_command": "uv run ymir verify <this_file.json>",
    }
    payload["bundle_sha256"] = sha256_of(payload)
    return payload


def _ancestry_status(
    bundle: dict[str, Any], rerun: PackRunResult | None, manifest_intact: bool
) -> str:
    if "ancestry" not in bundle or bundle["ancestry"] == ancestry_manifest(None):
        return "not_recorded"
    if not manifest_intact or rerun is None:
        return "invalid"
    try:
        ancestry = bundle["ancestry"]
        if ancestry["status"] != "recorded" or not isinstance(ancestry["records"], list):
            return "invalid"
        available: dict[str, ChainContext] = {}
        for record in ancestry["records"]:
            context = ChainContext.model_validate(record["context"])
            cid = record["context_id"]
            if cid != context.context_id or cid in available:
                return "invalid"
            validate_context_record(context, available)
            available[cid] = context

        root_id = ancestry["context_id"]
        if not available or next(reversed(available)) != root_id:
            return "invalid"
        root = available[root_id]
        if not root.matches_result(rerun) or root.run_id != bundle["run_id"]:
            return "invalid"
        exported = rerun.model_copy(update={"claims": [Claim.model_validate(c) for c in bundle["claims"]]})
        if not root.matches_result(exported) or any(
            claim.parent_claim_ids != [binding.source_claim_id for binding in root.bindings]
            for claim in exported.claims
        ):
            return "invalid"
        # Exclude unrelated records even if separately self-consistent.
        required = {root_id}
        for cid, context in reversed(available.items()):
            if cid in required:
                required.update(binding.source_context_id for binding in context.bindings)
        return "record_consistent" if required == available.keys() else "invalid"
    except (KeyError, TypeError, ValueError, AttributeError, ArithmeticError, PintError):
        return "invalid"


def verify_proof_pack_bundle(bundle: dict[str, Any]) -> dict[str, Any]:
    """Independently verify bundle integrity AND rerun the actual physics solver from scratch."""
    bundle_copy = dict(bundle)
    claimed_bundle_hash = bundle_copy.pop("bundle_sha256", None)
    recomputed_bundle_hash = sha256_of(bundle_copy)
    manifest_intact = (claimed_bundle_hash == recomputed_bundle_hash)

    pack_id = bundle.get("pack_id", "")
    if pack_id == "virtual_company":
        pack = VirtualCompanyPack()
    elif pack_id in PACK_REGISTRY:
        pack = get_pack(pack_id)
    else:
        return {
            "verified": False,
            "manifest_intact": manifest_intact,
            "verification_scope": "numerical_replay",
            "ancestry_status": _ancestry_status(bundle, None, manifest_intact),
            "rerun_match": False,
            "reason": f"Unknown pack_id '{pack_id}'.",
        }

    rerun_result = pack.execute(bundle["inputs"], ledger=None)
    claimed_in = bundle.get("hashes", {}).get("inputs_sha256")
    claimed_out = bundle.get("hashes", {}).get("outputs_sha256")

    inputs_match = (rerun_result.inputs_sha256 == claimed_in)
    outputs_match = (rerun_result.outputs_sha256 == claimed_out)
    verified = bool(manifest_intact and inputs_match and outputs_match)

    reasons: list[str] = []
    if not manifest_intact:
        reasons.append("Bundle SHA-256 mismatch (file tampered after export).")
    if not inputs_match:
        reasons.append("Input hash mismatch against canonical solver inputs.")
    if not outputs_match:
        reasons.append("Independent solver rerun produced different claims/hashes.")

    return {
        "verified": verified,
        "verification_scope": "numerical_replay",
        "ancestry_status": _ancestry_status(bundle, rerun_result, manifest_intact),
        "manifest_intact": manifest_intact,
        "inputs_match": inputs_match,
        "outputs_match": outputs_match,
        "recomputed_outputs_sha256": rerun_result.outputs_sha256,
        "claimed_outputs_sha256": claimed_out,
        "reason": "Independent solver rerun matched bit-for-bit." if verified else " ".join(reasons),
    }


def build_proof_pack_pdf(result: PackRunResult, contexts: list[ChainContext] | None = None) -> bytes:
    """Render a Proof Pack whose numerical and lineage scope are visibly distinct."""
    context = contexts[-1] if contexts else None
    if context is not None:
        result = context.apply_to_result(result)
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=letter,
        leftMargin=0.7 * inch,
        rightMargin=0.7 * inch,
        topMargin=0.65 * inch,
        bottomMargin=0.65 * inch,
    )
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle("YmirTitle", parent=styles["Title"], textColor=YMIR_BROWN, fontSize=20, alignment=0)
    sub_style = ParagraphStyle("YmirSub", parent=styles["Normal"], textColor=YMIR_ORANGE, fontSize=10, spaceAfter=10)
    h2_style = ParagraphStyle("YmirH2", parent=styles["Heading2"], textColor=YMIR_BROWN, fontSize=12, spaceBefore=12, spaceAfter=6)
    body_style = ParagraphStyle("YmirBody", parent=styles["Normal"], fontSize=9.5, leading=13)
    mono_style = ParagraphStyle("YmirMono", parent=styles["Code"], fontSize=8, leading=10.5, textColor=YMIR_DARK)

    story: list[Any] = [
        Paragraph("YMIR LABS · EARTH WORLD — PROOF PACK", title_style),
        Paragraph(
            f"Run ID: {result.run_id} &nbsp;|&nbsp; Pack: {result.pack_id} &nbsp;|&nbsp; "
            f"World: {result.world_kind.value} &nbsp;|&nbsp; Calibration: {result.calibration_status.value}",
            sub_style,
        ),
        Paragraph(f"<b>Summary:</b> {result.summary}", body_style),
        Spacer(1, 8),
        Paragraph("Verified Claim Ledger Entries (Solver-Authored Only)", h2_style),
    ]

    claim_rows = [["Claim ID", "Statement", "Value ± Unc", "Unit", "Trust"]]
    for c in result.claims:
        claim_rows.append(
            [
                c.claim_id,
                Paragraph(c.statement, body_style),
                f"{c.quantity.value} ± {c.quantity.uncertainty}",
                c.quantity.unit,
                c.trust.value,
            ]
        )
    tbl = Table(claim_rows, colWidths=[1.1 * inch, 2.75 * inch, 1.2 * inch, 0.85 * inch, 0.9 * inch])
    tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), YMIR_BROWN),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("BACKGROUND", (0, 1), (-1, -1), YMIR_CREAM),
                ("GRID", (0, 0), (-1, -1), 0.4, YMIR_AMBER),
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("PADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(tbl)
    story.append(Spacer(1, 10))

    story.append(Paragraph("Verification Harness Checks", h2_style))
    chk_rows = [["Check", "Status", "Detail"]]
    for ch in result.checks:
        chk_rows.append([ch.name, "PASS" if ch.passed else "FAIL", Paragraph(ch.detail, body_style)])
    ctbl = Table(chk_rows, colWidths=[2.0 * inch, 0.7 * inch, 4.1 * inch])
    ctbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), YMIR_DARK),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("PADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(ctbl)
    story.append(Spacer(1, 10))

    story.append(Paragraph("Cryptographic Provenance & Independent Reproduction", h2_style))
    story.append(Paragraph(f"inputs_sha256:  {result.inputs_sha256}", mono_style))
    story.append(Paragraph(f"outputs_sha256: {result.outputs_sha256}", mono_style))
    story.append(
        Paragraph(
            "Honesty Notice: 'VERIFIED' means computationally consistent inside the declared solver envelope; "
            "'CALIBRATED' means reproduced against real measurements within a published gap. "
            "Always perform final physical confirmation before volume deployment.",
            body_style,
        )
    )

    story.append(Paragraph("Chain Ancestry Scope", h2_style))
    if context is None:
        story.append(Paragraph("Not recorded in this export. A numerical solver replay does not establish ancestry.", body_style))
    else:
        story.append(Paragraph(
            f"Recorded: {escape(context.chain_id)} / {escape(context.node_id)}. "
            "This is a record of the coupling, not a replay of upstream solvers or field validation.",
            body_style,
        ))
        story.append(Paragraph(context.context_id, mono_style))
        for binding in context.bindings:
            story.append(Paragraph(
                f"{escape(binding.source_node)} / {escape(binding.source_claim_id)} "
                f"[{binding.source_trust.value}] to {escape(binding.target_param)}: "
                f"{binding.transferred_value:.12g} {escape(binding.target_unit)}",
                body_style,
            ))
            story.append(Paragraph(binding.source_context_id, mono_style))
    doc.build(story)
    return buf.getvalue()


def save_proof_pack(result: PackRunResult, out_dir: str | Path = "exports") -> tuple[Path, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    json_path = out / f"{result.run_id}_proofpack.json"
    pdf_path = out / f"{result.run_id}_proofpack.pdf"
    json_path.write_text(json.dumps(build_proof_pack_json(result), indent=2), encoding="utf-8")
    pdf_path.write_bytes(build_proof_pack_pdf(result))
    return json_path, pdf_path


def build_quote_underwriting_pdf(audit: dict[str, Any]) -> bytes:
    """Render an executive Bankable EPC Quote & BMS Underwriting Report PDF with SHA-256 provenance."""
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=letter,
        leftMargin=0.65 * inch,
        rightMargin=0.65 * inch,
        topMargin=0.6 * inch,
        bottomMargin=0.6 * inch,
    )
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle("YmirQTitle", parent=styles["Title"], textColor=YMIR_BROWN, fontSize=18, alignment=0)
    sub_style = ParagraphStyle("YmirQSub", parent=styles["Normal"], textColor=YMIR_ORANGE, fontSize=9.5, spaceAfter=8)
    h2_style = ParagraphStyle("YmirQH2", parent=styles["Heading2"], textColor=YMIR_BROWN, fontSize=11.5, spaceBefore=10, spaceAfter=5)
    body_style = ParagraphStyle("YmirQBody", parent=styles["Normal"], fontSize=9, leading=12.5)
    mono_style = ParagraphStyle("YmirQMono", parent=styles["Code"], fontSize=7.8, leading=10, textColor=YMIR_DARK)

    verdict = str(audit.get("verdict", "UNKNOWN"))
    verdict_colors = {
        "BANKABLE_GO": colors.HexColor("#1E6B3A"),
        "NEGOTIATE_PRICE": colors.HexColor("#B56C10"),
        "REDESIGN_HARDWARE": colors.HexColor("#C75B17"),
        "REJECT_QUOTE": colors.HexColor("#A82424"),
    }
    v_color = verdict_colors.get(verdict, YMIR_BROWN)

    fin = audit["financials"]
    phy = audit["physics_audit"]
    loc = audit["location"]
    inp = audit["input_spec"]

    story: list[Any] = [
        Paragraph("YMIR LABS · YMIR WORLD — BANKABLE EPC QUOTE UNDERWRITING REPORT", title_style),
        Paragraph(
            f"Audit ID: {audit['audit_id']} &nbsp;|&nbsp; Project: {audit['project_name']} &nbsp;|&nbsp; "
            f"Vendor: {audit['epc_vendor']} &nbsp;|&nbsp; Site: {loc['name']}, {loc['country']}",
            sub_style,
        ),
    ]

    banner = Table(
        [[
            Paragraph(f"<b>UNDERWRITING VERDICT: {verdict.replace('_', ' ')}</b>", ParagraphStyle("VB", parent=body_style, textColor=colors.white, fontSize=11)),
            Paragraph(
                f"Overcharge: <b>{fin['overcharge_pct']:+.1f}%</b> (${fin['overcharge_usd']:+,.0f}) &nbsp;|&nbsp; "
                f"Max 5-Yr Savings: <b>${fin['max_5yr_savings_usd']:,.0f}</b>",
                ParagraphStyle("VB2", parent=body_style, textColor=colors.white, fontSize=9.5, alignment=2),
            ),
        ]],
        colWidths=[3.2 * inch, 3.8 * inch],
    )
    banner.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), v_color),
                ("PADDING", (0, 0), (-1, -1), 8),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ]
        )
    )
    story.append(banner)
    story.append(Spacer(1, 8))

    story.append(Paragraph("1. Installer Claim vs. Physics-Verified Reality", h2_style))
    comp_rows = [
        ["Underwriting Metric", "EPC Quote / Claim", "Ymir Solver Reality", "Status / Gap"],
        [
            "Upfront System CAPEX",
            f"{fin['currency']} {fin['quoted_amount_local']:,.0f} (${fin['quoted_usd']:,.0f})",
            f"${fin['fair_capex_usd']:,.0f} ({fin['currency']} {fin['fair_capex_local']:,.0f})",
            f"{fin['overcharge_pct']:+.1f}% (${fin['overcharge_usd']:+,.0f})",
        ],
        [
            "Battery Life to 80% SOH",
            f"{phy['installer_claimed_life_months']:.0f} months ({inp['installer_claimed_life_years']:.1f} yrs)",
            f"{phy['physics_eol_months']:.1f} months @ {inp['inverter_room_temp_C']:.0f}°C room",
            f"{-phy['life_gap_months']:+.1f} mo ({fin['replacements_in_horizon']} replacement(s))",
        ],
        [
            "30-day modeled load served",
            f"{inp['pv_kwp']} kWp PV / {inp['battery_kwh']} kWh {inp['chemistry']}",
            f"{phy['reliability_72h_blackout_pct']:.1f}% load served\n{phy['solar_fraction_pct']:.1f}% PV + battery",
            f"Diesel: {phy['diesel_liters_per_year']:,.0f} L/yr",
        ],
        [
            "Thermal Stress & Safety",
            f"Room {inp['inverter_room_temp_C']:.1f}°C (cooling {inp['cooling_factor']}x)",
            f"Peak cell {phy['peak_cell_temp_C']:.1f}°C ({phy['arrhenius_accel_x']:.2f}x accel.)",
            f"Runaway margin: {phy['thermal_runaway_margin_C']:.1f}°C",
        ],
        [
            "5-Yr FX/Diesel TCO (Monte Carlo)",
            f"{inp['horizon_years']:.0f}-yr horizon in {loc['name']}",
            f"P50: ${fin['tco_5yr_p50_usd']:,.0f} (LCOE ${fin['lcoe_p50_usd_kwh']:.3f}/kWh)",
            f"P10–P90: ${fin['tco_5yr_p10_usd']:,.0f}–${fin['tco_5yr_p90_usd']:,.0f}",
        ],
    ]
    ctbl = Table(comp_rows, colWidths=[1.65 * inch, 1.85 * inch, 1.95 * inch, 1.55 * inch])
    ctbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), YMIR_BROWN),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("BACKGROUND", (0, 1), (-1, -1), YMIR_CREAM),
                ("GRID", (0, 0), (-1, -1), 0.4, YMIR_AMBER),
                ("FONTSIZE", (0, 0), (-1, -1), 8.2),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("PADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(ctbl)
    story.append(Paragraph(
        "The 30-day dispatch includes a modeled 72-hour cloud/grid stress interval. PV + battery is a combined share of modeled load; the battery opening energy source is unspecified.",
        body_style,
    ))

    story.append(Paragraph("2. Engineering & Pricing Red Flags", h2_style))
    rf_rows = [["Severity", "Finding", "Quantitative Evidence"]]
    for rf in audit.get("red_flags", []):
        rf_rows.append([rf["severity"], Paragraph(f"<b>{rf['title']}</b>", body_style), Paragraph(rf["detail"], body_style)])
    rftbl = Table(rf_rows, colWidths=[0.85 * inch, 2.55 * inch, 3.6 * inch])
    rftbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), YMIR_DARK),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
                ("FONTSIZE", (0, 0), (-1, -1), 8.2),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("PADDING", (0, 0), (-1, -1), 4.5),
            ]
        )
    )
    story.append(rftbl)

    story.append(Paragraph("3. Solver-Verified Counter-Specifications (Negotiation Playbook)", h2_style))
    cs_rows = [["Option", "Fair CAPEX", "PyBaMM Life", "Reliability", "5-Yr TCO (P50)", "5-Yr Savings"]]
    for cs in audit.get("counter_specs", []):
        cs_rows.append(
            [
                Paragraph(f"<b>{cs['label']}</b><br/>{cs['changes']}", body_style),
                f"${cs['capex_usd']:,.0f}",
                f"{cs['eol_months']:.1f} mo",
                f"{cs['reliability_pct']:.1f}%",
                f"${cs['tco_5yr_usd']:,.0f}",
                f"${cs['savings_vs_quote_5yr_usd']:+,.0f}",
            ]
        )
    cstbl = Table(cs_rows, colWidths=[2.75 * inch, 0.85 * inch, 0.85 * inch, 0.75 * inch, 0.9 * inch, 0.9 * inch])
    cstbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), YMIR_BROWN),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("BACKGROUND", (0, 1), (-1, -1), YMIR_CREAM),
                ("GRID", (0, 0), (-1, -1), 0.4, YMIR_AMBER),
                ("FONTSIZE", (0, 0), (-1, -1), 8.0),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("PADDING", (0, 0), (-1, -1), 4.5),
            ]
        )
    )
    story.append(cstbl)

    bms = audit.get("bms_calibration")
    if bms and "mae_pct" in bms:
        story.append(Paragraph("4. Field BMS Telemetry Reality-Gap Audit", h2_style))
        story.append(
            Paragraph(
                f"Mode: <b>{bms['mode']}</b> | Points: <b>{bms['n_points']}</b> | "
                f"MAE: <b>{bms['mae_pct']:.2f}%</b> | Max Error: <b>{bms['max_error_pct']:.2f}%</b> | "
                f"Calibrated: <b>{'YES' if bms['calibrated'] else 'NO (Out of Tolerance)'}</b>",
                body_style,
            )
        )

    prov = audit["provenance"]
    story.append(Paragraph("Cryptographic Provenance & Claim Ledger Links", h2_style))
    story.append(Paragraph(f"audit_id:       {audit['audit_id']}", mono_style))
    story.append(Paragraph(f"bundle_sha256:  {audit['bundle_sha256']}", mono_style))
    story.append(
        Paragraph(
            f"ledger_runs:    microgrid={prov['microgrid_run_id']} | battery={prov['battery_run_id']} | econ={prov['economics_run_id']}",
            mono_style,
        )
    )
    story.append(
        Paragraph(
            "Epistemic Honesty Notice: Every figure above was computed deterministically by pvlib, PyBaMM/Arrhenius, "
            "and a 1,000-trial Monte Carlo engine and committed to the append-only Claim Ledger. Economic figures are "
            "probabilistic P10–P90 projections, not financial guarantees. Always verify physical equipment datasheets before procurement.",
            body_style,
        )
    )

    doc.build(story)
    return buf.getvalue()
