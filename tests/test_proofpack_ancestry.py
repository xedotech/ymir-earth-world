"""Regression tests through the same FastAPI routes as the Coupled Lab."""

from __future__ import annotations

import copy
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.runtime import ComputeFabric
from ymir.kernel.spec import sha256_of


class ProofPackAncestryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.work = tempfile.TemporaryDirectory(prefix="ymir-test-context-")
        cls.start_dir = Path.cwd()
        os.chdir(cls.work.name)
        cls.addClassCleanup(cls.work.cleanup)
        cls.addClassCleanup(os.chdir, cls.start_dir)
        env = patch.dict(os.environ, {"YMIR_DATABASE_URL": ""})
        env.start()
        cls.addClassCleanup(env.stop)
        from ymir.api import server
        cls.server = server

    def setUp(self) -> None:
        self.scratch = tempfile.TemporaryDirectory(prefix="ledger-", dir=self.work.name)
        self.addCleanup(self.scratch.cleanup)
        self.path = Path(self.scratch.name) / "evidence.sqlite"
        self.install_ledger(self.path)
        self.client = TestClient(self.server.app)
        self.addCleanup(self.client.close)

    def install_ledger(self, path: str | Path) -> None:
        ledger = ClaimLedger(path, database_url="")
        fabric = ComputeFabric(ledger, max_workers=1)
        self.addCleanup(fabric.pool.shutdown)
        for name, value in (("LEDGER", ledger), ("FABRIC", fabric)):
            p = patch.object(self.server, name, value)
            p.start()
            self.addCleanup(p.stop)

    def sql(self, statement: str) -> list[tuple]:
        with closing(sqlite3.connect(self.server.LEDGER.db_path)) as conn, conn:
            return conn.execute(statement).fetchall()

    def chain(self, re: float, *, expected: int = 200, location_id: str = "lagos"):
        response = self.client.post("/api/world/coupled-run", json={
            "chain_id": "cfd_to_fea_reliability",
            "location_id": location_id,
            "spec_overrides": {"reynolds_number": re},
        })
        self.assertEqual(response.status_code, expected, response.text)
        return response.json()

    def fea(self, chain):
        self.assertEqual(chain["ancestry_status"], "recorded")
        return next(s for s in chain["steps"] if s["node_id"] == "fea")

    def export(self, run_id, context_id=None):
        args = {"context_id": context_id} if context_id is not None else {}
        response = self.client.get(f"/api/proofpack/{run_id}/json", params=args)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def verify(self, bundle):
        response = self.client.post("/api/proofpack/verify", json=bundle)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_same_beam_physics_different_district_context(self):
        ids = {}
        for location_id in ("london", "lagos", "london"):
            result = self.chain(100, location_id=location_id)
            self.assertEqual(result["location_id"], location_id)
            step = self.fea(result)
            run_id, context_id = step["run_id"], step["context_id"]
            context = self.client.get(f"/api/world/coupled-context/{context_id}")
            self.assertEqual(context.status_code, 200)
            self.assertEqual(context.json()["context"]["location_id"], location_id)
            proof = self.export(run_id, context_id)
            self.assertEqual(proof["ancestry"]["records"][-1]["context"]["location_id"], location_id)
            self.assertTrue(self.verify(proof)["verified"])
            self.assertEqual(ids.setdefault(location_id, (run_id, context_id)), (run_id, context_id))
        self.assertEqual(ids["london"][0], ids["lagos"][0])
        self.assertNotEqual(ids["london"][1], ids["lagos"][1])

    def test_twenty_occurrences_preserve_distinct_ancestry_without_changing_numerical_identity(self):
        identities = {}
        for order in (
            (100, 140, 220, 450, 100),
            (220, 140, 100, 450, 220),
            (140, 100, 220, 450, 140),
            (450, 100, 140, 220, 450),
        ):
            scratch = tempfile.TemporaryDirectory(prefix="order-", dir=self.work.name)
            self.addCleanup(scratch.cleanup)
            self.install_ledger(Path(scratch.name) / "evidence.sqlite")
            for re in order:
                live = self.chain(re)
                step = self.fea(live)
                cid, run_id = step["context_id"], step["run_id"]
                proof = self.export(run_id, cid)
                self.assertEqual(proof["ancestry"]["status"], "recorded")
                self.assertEqual(proof["ancestry"]["context_id"], cid)
                root = proof["ancestry"]["records"][-1]["context"]
                upstream = proof["ancestry"]["records"][0]
                self.assertEqual(len(proof["ancestry"]["records"]), 2)
                self.assertEqual(root["location_id"], "lagos")
                self.assertEqual(root["bindings"], [{
                    "source_node": "cfd",
                    "source_claim_contains": "Hydrodynamic air stagnation force",
                    "target_node": "fea",
                    "target_param": "tip_load_N",
                    "target_unit": "N",
                    "edge_index": 0,
                    "source_context_id": upstream["context_id"],
                    "source_claim_index": 3,
                    "source_claim_id": live["results"]["cfd"]["claims"][3]["claim_id"],
                    "source_unit": "N",
                    "source_trust": "SPECULATIVE" if re == 450 else "VERIFIED",
                    "source_value": 446.513,
                    "transferred_value": live["results"]["fea"]["inputs"]["tip_load_N"],
                }])
                self.assertEqual(proof["claims"][0]["parent_claim_ids"], step["parent_claim_ids"])
                self.assertEqual(proof["claims"][0]["trust"], "VERIFIED")
                verification = self.verify(proof)
                self.assertTrue(verification["verified"])
                self.assertEqual(verification["ancestry_status"], "record_consistent")
                identity = cid, run_id, proof["hashes"]["inputs_sha256"], proof["hashes"]["outputs_sha256"]
                self.assertEqual(identities.setdefault(re, identity), identity)
            self.assertEqual(self.sql("SELECT count(*) FROM chain_contexts"), [(9,)])
        self.assertEqual(len({t[0] for t in identities.values()}), 4)
        self.assertEqual(len({t[1:] for t in identities.values()}), 1)

    def test_direct_first_historical_bundle_scope_and_sqlite_reopen(self):
        direct = self.client.post("/api/packs/structural_fea_2d/run", json={
            "spec": {"tip_load_N": 446.513}, "use_cache": False,
        })
        self.assertEqual(direct.status_code, 200, direct.text)
        run_id = direct.json()["run_id"]
        unscoped = self.export(run_id)
        legacy = copy.deepcopy(unscoped)
        del legacy["ancestry"]
        del legacy["bundle_sha256"]
        legacy["bundle_sha256"] = sha256_of(legacy)
        before = self.sql("SELECT result_json FROM runs WHERE pack_id='structural_fea_2d'")
        claims = self.sql("SELECT claim_json FROM claims ORDER BY claim_id")
        live = self.chain(100)
        step = self.fea(live)
        cid = step["context_id"]
        self.assertEqual(run_id, step["run_id"])
        self.assertEqual(self.sql("SELECT result_json FROM runs WHERE pack_id='structural_fea_2d'"), before)
        for row in claims:
            self.assertIn(row, self.sql("SELECT claim_json FROM claims ORDER BY claim_id"))
        self.install_ledger(self.path)  # different connection and initialization, same on-disk ledger
        context = self.client.get(f"/api/world/coupled-context/{cid}")
        self.assertEqual(context.status_code, 200, context.text)
        self.assertEqual(context.json()["context"]["run_id"], run_id)
        self.assertEqual(context.json()["ancestry"]["context_id"], cid)
        for bundle in (legacy, self.export(run_id)):
            verified = self.verify(bundle)
            self.assertTrue(verified["verified"])
            self.assertEqual(verified["ancestry_status"], "not_recorded")
            self.assertFalse(bundle["claims"][0]["parent_claim_ids"])
        scoped = self.export(run_id, cid)
        self.assertEqual(scoped["claims"][0]["parent_claim_ids"], step["parent_claim_ids"])
        claim_id = scoped["claims"][0]["claim_id"]
        claim = self.client.get(f"/api/ledger/claims/{claim_id}", params={"context_id": cid})
        self.assertEqual(claim.status_code, 200, claim.text)
        self.assertEqual(claim.json()["claim"]["parent_claim_ids"], step["parent_claim_ids"])
        self.assertEqual(claim.json()["ancestry_status"], "recorded")
        for maybe_cid in (None, cid):
            params = {"context_id": maybe_cid} if maybe_cid else {}
            pdf = self.client.get(f"/api/proofpack/{run_id}/pdf", params=params)
            self.assertEqual(pdf.status_code, 200, pdf.text)
            self.assertTrue(pdf.content.startswith(b"%PDF"))
        wrong_context = next(s["context_id"] for s in live["steps"] if s["node_id"] == "cfd")
        for absent in (wrong_context, "ctx_missing", ""):
            self.assertEqual(self.client.get(
                f"/api/proofpack/{run_id}/json", params={"context_id": absent}
            ).status_code, 404)

    def test_first_parent_left_in_storage_but_not_reused_by_unscoped_export(self):
        first, second = (self.fea(self.chain(re)) for re in (100, 140))
        self.assertEqual(first["run_id"], second["run_id"])
        self.assertNotEqual(first["parent_claim_ids"], second["parent_claim_ids"])
        historical = self.server.LEDGER.get_run(first["run_id"])
        self.assertEqual(historical.claims[0].parent_claim_ids, first["parent_claim_ids"])
        self.assertEqual(self.export(first["run_id"])["claims"][0]["parent_claim_ids"], [])
        self.assertEqual(self.export(first["run_id"], second["context_id"])["claims"][0]["parent_claim_ids"],
                         second["parent_claim_ids"])

    def test_replay_does_not_authenticate_incomplete_ancestry(self):
        step = self.fea(self.chain(100))
        proof = self.export(step["run_id"], step["context_id"])
        proof["ancestry"]["records"].pop(0)
        self.assertFalse(self.verify(proof)["verified"])
        del proof["bundle_sha256"]
        proof["bundle_sha256"] = sha256_of(proof)
        verified = self.verify(proof)
        self.assertTrue(verified["verified"])
        self.assertEqual(verified["verification_scope"], "numerical_replay")
        self.assertEqual(verified["ancestry_status"], "invalid")

    def test_context_commit_rolls_back_entire_batch_when_a_later_insert_fails(self):
        old = self.fea(self.chain(100))
        self.assertEqual(self.sql("SELECT count(*) FROM chain_contexts"), [(3,)])
        self.sql("""CREATE TRIGGER test_injected_context_failure BEFORE INSERT ON chain_contexts
                    WHEN NEW.run_id LIKE 'run_structur_%'
                    BEGIN SELECT RAISE(ABORT, 'test failure after root insertion'); END""")
        response = self.chain(140, expected=503)
        self.assertEqual(response, {"detail": "Chain ancestry was not recorded."})
        self.assertEqual(self.sql("SELECT count(*) FROM chain_contexts"), [(3,)])
        self.assertEqual(self.sql("SELECT count(*) FROM runs"), [(4,)])
        self.assertEqual(self.export(old["run_id"], old["context_id"])["ancestry"]["status"], "recorded")

    def test_multiple_actual_bindings_are_ordered_and_target_typed(self):
        response = self.client.post("/api/world/coupled-run", json={
            "chain_id": "atomic_to_grid_economics", "location_id": "lagos", "spec_overrides": {},
        })
        self.assertEqual(response.status_code, 200, response.text)
        econ = next(step for step in response.json()["steps"] if step["node_id"] == "econ")
        proof = self.export(econ["run_id"], econ["context_id"])
        records = proof["ancestry"]["records"]
        self.assertEqual([row["context"]["node_id"] for row in records], ["mg", "batt", "econ"])
        bindings = records[-1]["context"]["bindings"]
        self.assertEqual([b["edge_index"] for b in bindings], [1, 2, 3])
        self.assertEqual([(b["source_node"], b["target_param"], b["target_unit"]) for b in bindings], [
            ("batt", "battery_eol_months", "month"),
            ("mg", "diesel_liters_per_year", "L"),
            ("mg", "grid_kwh_per_year", "kWh"),
        ])
        self.assertEqual(self.verify(proof)["ancestry_status"], "record_consistent")


if __name__ == "__main__":
    unittest.main()
