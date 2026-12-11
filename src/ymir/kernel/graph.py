"""Coupling Graph — typed multi-domain DAG connecting Physics, Chemistry, Biology, Tech, and Economics."""

from __future__ import annotations

from collections import deque
from dataclasses import asdict, dataclass, field
from typing import Any

from ymir.kernel.chain_context import (
    ChainContext,
    ChainDefinition,
    ChainEdge,
    EdgeBinding,
    capture_claims,
)
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.pack_contract import PhysicsPack
from ymir.kernel.spec import UREG, AccessTier, PackRunResult, PhysicalQuantity


@dataclass
class GraphEdge:
    """Typed parameter hand-off between an upstream pack claim and a downstream pack input."""

    source_node: str
    source_claim_contains: str
    target_node: str
    target_param: str
    target_unit: str


@dataclass
class GraphNode:
    node_id: str
    pack: PhysicsPack
    base_spec: dict[str, Any] = field(default_factory=dict)


class CouplingGraph:
    """DAG scheduler with strict unit hand-off conversion and full claim lineage."""

    def __init__(self) -> None:
        self.nodes: dict[str, GraphNode] = {}
        self.edges: list[GraphEdge] = []
        self.contexts: dict[str, ChainContext] = {}

    def add_node(self, node_id: str, pack: PhysicsPack, base_spec: dict[str, Any] | None = None) -> None:
        self.nodes[node_id] = GraphNode(node_id=node_id, pack=pack, base_spec=dict(base_spec or {}))

    def add_edge(self, edge: GraphEdge) -> None:
        if edge.source_node not in self.nodes or edge.target_node not in self.nodes:
            raise KeyError(f"Edge references unknown node: {edge.source_node} -> {edge.target_node}")
        self.edges.append(edge)

    def topological_order(self) -> list[str]:
        indeg: dict[str, int] = {nid: 0 for nid in self.nodes}
        adj: dict[str, list[str]] = {nid: [] for nid in self.nodes}
        for e in self.edges:
            adj[e.source_node].append(e.target_node)
            indeg[e.target_node] += 1

        q = deque([nid for nid, deg in indeg.items() if deg == 0])
        order: list[str] = []
        while q:
            curr = q.popleft()
            order.append(curr)
            for nxt in adj[curr]:
                indeg[nxt] -= 1
                if indeg[nxt] == 0:
                    q.append(nxt)
        if len(order) != len(self.nodes):
            raise ValueError("CouplingGraph contains a cycle; DAG required.")
        return order

    def run_all(
        self,
        ledger: ClaimLedger | None = None,
        tier: AccessTier = AccessTier.T1_VERIFIED_PRO,
        *,
        context_scope: tuple[str, str] | None = None,
    ) -> dict[str, PackRunResult]:
        """Execute coupled multi-physics / economics pipeline in topological order with unit validation."""
        order = self.topological_order()
        results: dict[str, PackRunResult] = {}
        self.contexts = {}
        pending: dict[str, ChainContext] = {}
        definition = (
            ChainDefinition(
                nodes={nid: node.pack.pack_id for nid, node in self.nodes.items()},
                edges=[ChainEdge(**asdict(edge)) for edge in self.edges],
            )
            if ledger is not None and context_scope is not None else None
        )

        for nid in order:
            node = self.nodes[nid]
            spec = dict(node.base_spec)
            parent_ids: list[str] = []
            bindings: list[EdgeBinding] = []

            for edge_index, edge in enumerate(self.edges):
                if edge.target_node != nid:
                    continue
                upstream = results[edge.source_node]
                match = next(
                    (
                        (idx, claim)
                        for idx, claim in enumerate(upstream.claims)
                        if edge.source_claim_contains.lower() in claim.statement.lower()
                    ),
                    None,
                )
                if match is None:
                    raise ValueError(
                        f"Coupling hand-off failed: claim matching '{edge.source_claim_contains}' "
                        f"not found in upstream node '{edge.source_node}'."
                    )
                # Strict Pint unit conversion across the coupling boundary!
                claim_index, matched_claim = match
                qty: PhysicalQuantity = matched_claim.quantity
                converted = UREG.Quantity(qty.value, qty.unit).to(edge.target_unit)
                spec[edge.target_param] = float(converted.magnitude)
                parent_ids.append(matched_claim.claim_id)
                if definition is not None:
                    bindings.append(EdgeBinding(
                        **asdict(edge),
                        edge_index=edge_index,
                        source_context_id=pending[edge.source_node].context_id,
                        source_claim_index=claim_index,
                        source_claim_id=matched_claim.claim_id,
                        source_unit=qty.unit,
                        source_trust=matched_claim.trust,
                        source_value=qty.value,
                        transferred_value=spec[edge.target_param],
                    ))

            results[nid] = node.pack.execute(
                spec=spec,
                ledger=ledger,
                tier=tier,
                proposed_by="kernel:coupling_graph",
                parent_claim_ids=parent_ids,
            )

            if definition is not None and context_scope is not None:
                result = results[nid]
                pending[nid] = ChainContext(
                    chain_id=context_scope[0],
                    location_id=context_scope[1],
                    definition=definition,
                    node_id=nid,
                    run_id=result.run_id,
                    pack_id=result.pack_id,
                    inputs_sha256=result.inputs_sha256,
                    outputs_sha256=result.outputs_sha256,
                    bindings=bindings,
                    claims=capture_claims(result),
                )

        if ledger is not None and definition is not None:
            ledger.record_chain_contexts(list(pending.values()))
            self.contexts = pending
        return results
