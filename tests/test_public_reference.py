"""Run with an isolated working directory and YMIR_DATABASE_URL empty."""
import hashlib
import json
import os
import sqlite3
import statistics
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from ymir.kernel.ledger import ClaimLedger


class PublicReferenceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.cwd = os.getcwd()
        os.chdir(cls.tmp.name)
        from ymir.api import public_references, server

        cls.ref = public_references
        cls.server = server
        cls.db_path = Path(cls.tmp.name) / "reference.sqlite"
        cls.ledger_patch = patch.object(server, "LEDGER", ClaimLedger(cls.db_path, database_url=""))
        cls.ledger_patch.start()
        cls.client = TestClient(server.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.ledger_patch.stop()
        os.chdir(cls.cwd)
        cls.tmp.cleanup()

    def counts(self):
        with sqlite3.connect(self.db_path) as con:
            return {t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
                    for t in ("runs", "claims", "audit_events", "reality_gaps")}

    def test_measured_reference_never_calibrates_or_writes(self):
        before = self.counts()
        r = self.client.get("/api/evidence/reference/nasa-ames-b0005-v1")
        self.assertEqual(r.status_code, 200)
        p = r.json()
        self.assertEqual(p["scope"], "independent_lab_reference_only")
        self.assertFalse(p["calibrates_any_model"])
        self.assertFalse(p["model_equivalence_checked"])
        self.assertEqual(hashlib.sha256(self.ref._reference_bytes()).hexdigest(), p["reference_sha256"])
        ref = p["reference"]
        self.assertFalse(ref["retrieval"]["official_download_verified"])
        rows = ref["observations"]
        self.assertEqual(list(range(1,169)), [s["discharge_ordinal"] for s in rows])
        self.assertAlmostEqual(1.8564874208181574, rows[0]["capacity_Ah"], places=13)
        self.assertAlmostEqual(1.323872422244268, rows[149]["capacity_Ah"], places=13)
        self.assertEqual(before, self.counts())

    def test_measured_comparison_is_read_only_and_uses_elapsed_ordinals(self):
        before = self.counts()
        response = self.client.get("/api/evidence/comparison/nasa-ames-b0005-v1")
        self.assertEqual(response.status_code, 200)
        p = response.json()
        self.assertEqual(p["full_pack_status"], "not_comparable")
        self.assertFalse(p["calibrates_any_model"])
        self.assertFalse(p["independent_model_holdout"])
        self.assertIsNone(p["measurement_uncertainty_ah"])
        self.assertEqual(p["all_after_baseline"]["count"], 167)
        self.assertEqual(p["late_segment"]["start_discharge"], 121)
        self.assertEqual(p["late_segment"]["count"], 48)
        self.assertAlmostEqual(p["rows"][0]["observed_pct"], 100.0)
        self.assertAlmostEqual(p["rows"][1]["quadratic_pct"], 99.89)
        self.assertAlmostEqual(p["rows"][-1]["observed_pct"], 71.37561578838874, places=8)
        raw = json.loads(self.ref._reference_bytes())["observations"]
        errors = [
            abs(round(100 - .112 * i - .00034 * i * i, 2) - 100 * r["capacity_Ah"] / raw[0]["capacity_Ah"])
            for i, r in enumerate(raw) if i != 0
        ]
        self.assertAlmostEqual(p["all_after_baseline"]["quadratic"]["mae_percentage_points"],
                               statistics.mean(errors), places=12)
        self.assertAlmostEqual(p["late_segment"]["quadratic"]["max_error_percentage_points"],
                               max(errors[-48:]), places=12)
        self.assertEqual(before, self.counts())

    def test_comparison_rejects_mismatched_temperature(self):
        ref = self.ref.public_reference("nasa-ames-b0005-v1")
        ref["reference"]["observations"][20]["ambient_C"] = 42
        with patch.object(self.ref, "public_reference", return_value=ref):
            result = self.client.get("/api/evidence/comparison/nasa-ames-b0005-v1")
        self.assertEqual(result.status_code, 503)
        self.assertNotIn("rows", result.json())

    def test_unknown_is_not_a_synthetic_fallback(self):
        response = self.client.get("/api/evidence/reference/not-observed")
        self.assertEqual(response.status_code, 404)
        self.assertNotIn("observations", response.json())

    def test_checksum_failure_returns_no_reference(self):
        self.ref._reference_bytes.cache_clear()
        with patch.object(self.ref, "_EXPECTED_SHA256", "0"*64):
            response = self.client.get("/api/evidence/reference/nasa-ames-b0005-v1")
        self.ref._reference_bytes.cache_clear()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("observations", response.json())

if __name__ == "__main__":
    unittest.main(verbosity=2)
