"""Coupling Graph — typed multi-domain DAG connecting Physics, Chemistry, Biology, Tech, and Economics."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Any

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
    ) -> dict[str, PackRunResult]:
        """Execute coupled multi-physics / economics pipeline in topological order with unit validation."""
        order = self.topological_order()
        results: dict[str, PackRunResult] = {}

        for nid in order:
            node = self.nodes[nid]
            spec = dict(node.base_spec)
            parent_ids: list[str] = []

            for edge in [e for e in self.edges if e.target_node == nid]:
                upstream = results[edge.source_node]
                matched_claim = next(
                    (
                        c
                        for c in upstream.claims
                        if edge.source_claim_contains.lower() in c.statement.lower()
                    ),
                    None,
                )
                if matched_claim is None:
                    raise ValueError(
                        f"Coupling hand-off failed: claim matching '{edge.source_claim_contains}' "
                        f"not found in upstream node '{edge.source_node}'."
                    )
                # Strict Pint unit conversion across the coupling boundary!
                qty: PhysicalQuantity = matched_claim.quantity
                converted = UREG.Quantity(qty.value, qty.unit).to(edge.target_unit)
                spec[edge.target_param] = float(converted.magnitude)
                parent_ids.append(matched_claim.claim_id)

            results[nid] = node.pack.execute(
                spec=spec,
                ledger=ledger,
                tier=tier,
                proposed_by="kernel:coupling_graph",
                parent_claim_ids=parent_ids,
            )

        return results
