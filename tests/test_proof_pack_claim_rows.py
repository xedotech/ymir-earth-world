import json
import math

import pytest

from ymir.kernel.spec import PackRunResult
from ymir.packs import get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle


@pytest.fixture(scope="module")
def solver_result() -> PackRunResult:
    return get_pack("energy_microgrid").execute({"location_id": "lagos", "days": 7})


def test_exported_claims_match_the_independent_rerun(solver_result: PackRunResult) -> None:
    bundle = json.loads(json.dumps(build_proof_pack_json(solver_result)))
    verification = verify_proof_pack_bundle(bundle)
    assert verification["verified"]
    assert verification["claims_match"]


def test_exported_claims_use_canonical_precision(solver_result: PackRunResult) -> None:
    first, *rest = solver_result.claims
    close_value = math.nextafter(first.quantity.value, math.inf)
    assert round(close_value, 10) == round(first.quantity.value, 10)
    quantity = first.quantity.model_copy(update={"value": close_value})
    export_result = solver_result.model_copy(
        update={"claims": [first.model_copy(update={"quantity": quantity}), *rest]},
    )
    assert verify_proof_pack_bundle(build_proof_pack_json(export_result))["verified"]


@pytest.mark.parametrize("difference", ["statement", "value", "unit", "omitted"])
def test_export_with_inconsistent_claims_fails_verification(
    solver_result: PackRunResult, difference: str
) -> None:
    first, *rest = solver_result.claims
    if difference == "statement":
        first = first.model_copy(update={"statement": first.statement + " (draft)"})
    if difference in ("value", "unit"):
        change = {"value": first.quantity.value + 1.0} if difference == "value" else {"unit": "dimensionless"}
        first = first.model_copy(update={"quantity": first.quantity.model_copy(update=change)})
    claims = rest if difference == "omitted" else [first, *rest]
    export_result = solver_result.model_copy(update={"claims": claims})

    verification = verify_proof_pack_bundle(build_proof_pack_json(export_result))

    assert verification["manifest_intact"]
    assert verification["inputs_match"]
    assert verification["outputs_match"]
    assert not verification["claims_match"]
    assert not verification["verified"]
