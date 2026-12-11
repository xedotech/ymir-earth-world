"""Versioned coupling records. Identity deliberately excludes wall time and timestamps."""

from __future__ import annotations

import json
import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, FiniteFloat, NonNegativeInt

from ymir.kernel.spec import UREG, PackRunResult, TrustLabel, sha256_of


class RecordModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ChainEdge(RecordModel):
    source_node: str
    source_claim_contains: str
    target_node: str
    target_param: str
    target_unit: str


class EdgeBinding(ChainEdge):
    edge_index: NonNegativeInt
    source_context_id: str
    source_claim_index: NonNegativeInt
    source_claim_id: str
    source_unit: str
    source_trust: TrustLabel
    source_value: FiniteFloat
    transferred_value: FiniteFloat


class ChainDefinition(RecordModel):
    nodes: dict[str, str]
    edges: list[ChainEdge]


class RecordedClaim(RecordModel):
    claim_id: str
    statement: str
    value: FiniteFloat
    unit: str
    trust: TrustLabel


class ChainContext(RecordModel):
    schema_version: Literal["ymir.chain-context.v1"] = "ymir.chain-context.v1"
    chain_id: str
    location_id: str
    definition: ChainDefinition
    node_id: str
    run_id: str
    pack_id: str
    inputs_sha256: str
    outputs_sha256: str
    bindings: list[EdgeBinding]
    claims: list[RecordedClaim]

    def canonical_payload(self) -> str:
        # Preserve all precision in an observed hand-off, independently of the older numerical ID.
        return json.dumps(
            self.model_dump(mode="json"), sort_keys=True, separators=(",", ":"), allow_nan=False
        )

    @property
    def context_id(self) -> str:
        return "ctx_" + sha256_of(self.canonical_payload().encode("utf-8"))

    def matches_result(self, result: PackRunResult) -> bool:
        return (
            self.run_id == result.run_id
            and self.pack_id == result.pack_id
            and self.inputs_sha256 == result.inputs_sha256
            and self.outputs_sha256 == result.outputs_sha256
            and self.claims == capture_claims(result)
            and all(
                isinstance(result.inputs.get(target_param), (int, float))
                and result.inputs[target_param] == binding.transferred_value
                for target_param, binding in {b.target_param: b for b in self.bindings}.items()
            )
        )

    def apply_to_result(self, result: PackRunResult) -> PackRunResult:
        if not self.matches_result(result):
            raise ValueError("Chain context does not match the stored numerical result.")
        parents = [b.source_claim_id for b in self.bindings]
        return result.model_copy(
            update={
                "claims": [
                    claim.model_copy(update={"parent_claim_ids": parents, "proposed_by": "kernel:coupling_graph"})
                    for claim in result.claims
                ]
            }
        )


def capture_claims(result: PackRunResult) -> list[RecordedClaim]:
    return [
        RecordedClaim(
            claim_id=c.claim_id,
            statement=c.statement,
            value=c.quantity.value,
            unit=c.quantity.unit,
            trust=c.trust,
        )
        for c in result.claims
    ]


def validate_context_record(context: ChainContext, ancestors: dict[str, ChainContext]) -> None:
    """Check definition, ordered claim selection, units, and explicit source support; do not run a solver."""
    if context.definition.nodes.get(context.node_id) != context.pack_id:
        raise ValueError("Context node does not match its chain definition.")
    expected = [(i, e) for i, e in enumerate(context.definition.edges) if e.target_node == context.node_id]
    if len(context.bindings) != len(expected):
        raise ValueError("Missing or extra bindings for this node.")
    for binding, (edge_index, edge) in zip(context.bindings, expected, strict=True):
        if binding.edge_index != edge_index or ChainEdge.model_validate(
            binding.model_dump(include=set(ChainEdge.model_fields))
        ) != edge:
            raise ValueError("Binding does not match the ordered edge definition.")
        source = ancestors.get(binding.source_context_id)
        if (
            source is None
            or source.chain_id != context.chain_id
            or source.location_id != context.location_id
            or source.definition != context.definition
            or source.node_id != edge.source_node
        ):
            raise ValueError("Binding source context is missing or belongs to a different chain, site, or node.")
        matches = (
            (idx, claim) for idx, claim in enumerate(source.claims)
            if edge.source_claim_contains.lower() in claim.statement.lower()
        )
        matched = next(matches, None)
        if matched is None:
            raise ValueError("The source record contains no matching claim.")
        idx, claim = matched
        if (
            idx != binding.source_claim_index
            or claim.claim_id != binding.source_claim_id
            or claim.unit != binding.source_unit
            or claim.trust != binding.source_trust
            or claim.value != binding.source_value
        ):
            raise ValueError("Binding does not match the recorded source claim.")
        converted = float(UREG.Quantity(claim.value, claim.unit).to(edge.target_unit).magnitude)
        if not math.isclose(converted, binding.transferred_value, rel_tol=1e-12, abs_tol=1e-12):
            raise ValueError("Binding amount does not match the recorded unit conversion.")
