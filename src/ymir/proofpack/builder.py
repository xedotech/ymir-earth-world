"""Self-Contained Exportable Proof Packs (JSON + ReportLab PDF) + Independent Tamper-Detecting Rerun Verifier."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from typing import Any

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from ymir.engines.economics import VirtualCompanyPack
from ymir.kernel.spec import PackRunResult, sha256_of
from ymir.packs import PACK_REGISTRY, get_pack

YMIR_BROWN = colors.HexColor("#55270E")
YMIR_CREAM = colors.HexColor("#F9F0E0")
YMIR_AMBER = colors.HexColor("#D48A28")
YMIR_ORANGE = colors.HexColor("#C75B17")
YMIR_DARK = colors.HexColor("#1A0F08")


def build_proof_pack_json(result: PackRunResult) -> dict[str, Any]:
    """Create a self-contained, tamper-evident Proof Pack bundle anyone can independently rerun."""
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
        "claims": [c.model_dump() for c in result.claims],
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
        "manifest_intact": manifest_intact,
        "inputs_match": inputs_match,
        "outputs_match": outputs_match,
        "recomputed_outputs_sha256": rerun_result.outputs_sha256,
        "claimed_outputs_sha256": claimed_out,
        "reason": "Independent solver rerun matched bit-for-bit." if verified else " ".join(reasons),
    }


def build_proof_pack_pdf(result: PackRunResult) -> bytes:
    """Render a clean, Ymir-branded publication PDF Proof Pack with trust stamps and hashes."""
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
