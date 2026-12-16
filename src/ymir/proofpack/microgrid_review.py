"""Verify a portable microgrid comparison before its plans are reused."""

from __future__ import annotations

import json
import math
from typing import Any

from ymir.kernel.spec import AccessTier, canonical_json, sha256_of
from ymir.packs import get_pack
from ymir.packs.microgrid_plan_comparison import MicrogridPlanComparisonPack
from ymir.proofpack.builder import _exported_claims_match


class MicrogridProofReviewError(ValueError):
    """The submitted proof cannot establish a reproducible source comparison."""


def _finite_float(token: str) -> float:
    value = float(token)
    if not math.isfinite(value):
        raise ValueError("Proof Pack numbers must be finite.")
    return value


def _unique_fields(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Proof Pack fields must be unique.")
    return fields


def review_microgrid_proof(body: bytes | bytearray, tier: AccessTier) -> dict[str, Any]:
    """Reproduce a v1 comparison without writing to the ledger."""
    try:
        bundle = json.loads(
            body,
            parse_float=_finite_float,
            parse_constant=_finite_float,
            object_pairs_hook=_unique_fields,
        )
    except (ValueError, RecursionError) as exc:
        raise MicrogridProofReviewError(
            "The Proof Pack must be valid JSON with finite numbers."
        ) from exc
    if not isinstance(bundle, dict) or bundle.get("schema_version") != "ymir.proofpack.v1":
        raise MicrogridProofReviewError("Upload a v1 Ymir Proof Pack JSON object.")
    if bundle.get("pack_id") != MicrogridPlanComparisonPack.pack_id:
        raise MicrogridProofReviewError("Upload a microgrid plan comparison Proof Pack.")

    claimed_digest = bundle.pop("bundle_sha256", None)
    try:
        bundle_digest = sha256_of(bundle)
    except (ValueError, RecursionError) as exc:
        raise MicrogridProofReviewError("The Proof Pack manifest could not be read.") from exc
    if claimed_digest != bundle_digest:
        raise MicrogridProofReviewError("The Proof Pack manifest hash does not match its contents.")

    inputs = bundle.get("inputs")
    hashes = bundle.get("hashes")
    if not isinstance(inputs, dict) or not isinstance(hashes, dict):
        raise MicrogridProofReviewError(
            "The Proof Pack must include its normalized inputs and solver hashes."
        )
    if bundle.get("envelope_inside") is not True or bundle.get("envelope_violations") != []:
        raise MicrogridProofReviewError("The source comparison must pass its solver envelope.")
    checks = bundle.get("checks")
    if not isinstance(checks, list) or not checks or any(
        not isinstance(check, dict) or check.get("passed") is not True for check in checks
    ):
        raise MicrogridProofReviewError("The source comparison must pass all verification checks.")

    pack = get_pack(MicrogridPlanComparisonPack.pack_id)
    try:
        normalized = pack.build_input(inputs)
    except (KeyError, TypeError, ValueError, ArithmeticError) as exc:
        raise MicrogridProofReviewError("The source inputs could not be accepted by the solver.") from exc
    # Preserve JSON integer/float round-trips while rejecting bool/numeric substitutions
    # and any changes hidden by the hash's numeric precision.
    if inputs != normalized or canonical_json(inputs) != canonical_json(normalized):
        raise MicrogridProofReviewError(
            "The Proof Pack must contain the exact normalized comparison inputs."
        )
    plans = normalized["plans"]
    if len(plans) != 2 or {plan["kind"] for plan in plans} != {"ev_charging", "storage_addition"}:
        raise MicrogridProofReviewError(
            "The comparison must include one charging plan and one storage plan."
        )
    if any(plan["revision"] > 2**53 - 1 for plan in plans):
        raise MicrogridProofReviewError("The revision number exceeds the interoperable integer range.")
    if any(plan != json.loads(canonical_json(plan)) for plan in plans):
        raise MicrogridProofReviewError(
            "Plan values must survive canonical serialization exactly. Use at most 10 decimal places."
        )

    try:
        source = pack.execute(normalized, ledger=None, tier=tier)
    except (KeyError, TypeError, ValueError, ArithmeticError, PermissionError) as exc:
        raise MicrogridProofReviewError("The source inputs could not be reproduced by the solver.") from exc
    if not source.envelope_inside or not source.checks or not all(
        check.passed for check in source.checks
    ):
        raise MicrogridProofReviewError("The solver rerun must pass its envelope and verification checks.")
    if (
        hashes.get("inputs_sha256") != source.inputs_sha256
        or hashes.get("outputs_sha256") != source.outputs_sha256
        or bundle.get("run_id") != source.run_id
    ):
        raise MicrogridProofReviewError(
            "The Proof Pack solver hashes or run ID differ from the solver rerun."
        )
    if [check.get("name") for check in checks] != [check.name for check in source.checks]:
        raise MicrogridProofReviewError("The Proof Pack checks differ from the solver rerun.")
    claims = bundle.get("claims")
    if not _exported_claims_match(claims, source.claims) or any(
        type(row["quantity"].get("uncertainty")) not in (int, float)
        or row["quantity"]["uncertainty"] != claim.quantity.uncertainty
        for row, claim in zip(claims, source.claims, strict=True)
    ):
        raise MicrogridProofReviewError(
            "The Proof Pack claim statements or quantities differ from the solver rerun."
        )
    return {"source_bundle_sha256": bundle_digest, "source": source.model_dump()}
