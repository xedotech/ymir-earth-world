"""Ymir Earth World CLI — run solvers, verify Proof Packs independently, and compute Reality-Gap anchors."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from ymir.kernel.gap import RealityGapMeter
from ymir.kernel.ledger import ClaimLedger
from ymir.packs import PACK_REGISTRY, get_pack
from ymir.packs.battery import NASA_B0005_ANCHOR, run_nasa_b0005_anchor_prediction
from ymir.proofpack.builder import save_proof_pack, verify_proof_pack_bundle


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="ymir", description="Ymir Labs Earth World CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_run = sub.add_parser("run", help="Run a scientific pack and export a Proof Pack")
    p_run.add_argument("pack_id", choices=sorted(PACK_REGISTRY.keys()))
    p_run.add_argument("--spec", default="{}", help="JSON spec string")
    p_run.add_argument("--export", action="store_true", help="Export JSON + PDF Proof Pack")

    p_ver = sub.add_parser("verify", help="Independently rerun and verify a Proof Pack JSON bundle")
    p_ver.add_argument("bundle_path", type=Path)

    sub.add_parser("anchors", help="Run blind Reality-Gap Meter anchor suite")

    args = parser.parse_args(argv)

    if args.command == "run":
        ledger = ClaimLedger()
        spec = json.loads(args.spec)
        pack = get_pack(args.pack_id)
        res = pack.execute(spec, ledger=ledger)
        print(res.summary)
        print(f"run_id={res.run_id} inputs_sha256={res.inputs_sha256[:16]} outputs_sha256={res.outputs_sha256[:16]}")
        if args.export:
            jp, pp = save_proof_pack(res)
            print(f"Exported: {jp} | {pp}")
        return 0

    if args.command == "verify":
        bundle = json.loads(args.bundle_path.read_text(encoding="utf-8"))
        report = verify_proof_pack_bundle(bundle)
        print(json.dumps(report, indent=2))
        return 0 if report["verified"] and report["ancestry_status"] != "invalid" else 1

    if args.command == "anchors":
        ledger = ClaimLedger()
        meter = RealityGapMeter()
        pred, meas = run_nasa_b0005_anchor_prediction()
        rep = meter.evaluate(
            pack_id="battery_electrochem",
            anchor_name="NASA PCoE B0005 18650 Capacity Fade",
            anchor_source=NASA_B0005_ANCHOR["source"],
            predicted=pred,
            measured=meas,
            tolerance_pct=3.5,
            envelope_note="24°C, 1C/2A cycling to 168 cycles",
            ledger=ledger,
        )
        print(rep.model_dump_json(indent=2))
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
