"""Public API contract for a synthetic replay, not real-world battery accuracy."""

import math
import tempfile
import unittest
from contextlib import chdir
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from ymir.engines.iot_stream import IoTTelemetryHub
from ymir.kernel.ledger import ClaimLedger


class IoTEvidenceTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        # Use a fresh SQLite database; never mutate prior evidence during tests.
        self.enterContext(patch.dict("os.environ", {"YMIR_DATABASE_URL": ""}))
        with chdir(directory):
            from ymir.api import server
        self.ledger = ClaimLedger(Path(directory) / "evidence.db", database_url="")
        self.enterContext(patch.object(server, "LEDGER", self.ledger))
        self.enterContext(patch.object(server, "IOT_HUB", IoTTelemetryHub()))
        self.client = TestClient(server.app)
        self.addCleanup(self.client.close)

    def demo(self, site: str = "example") -> dict:
        r = self.client.post(f"/api/iot/simulate-pulse/{site}")
        self.assertEqual(r.status_code, 200)
        return r.json()

    def ingest(self, measured: float, predicted: float = 100) -> dict:
        r = self.client.post("/api/iot/ingest", json={
            "site_id": "example", "soh_measured_pct": measured, "predicted_soh_pct": predicted,
            "temp_C": 32, "pv_kw": 2, "load_kw": 1,
        })
        self.assertEqual(r.status_code, 200)
        return r.json()

    def preview(self, source: str) -> dict:
        r = self.client.get("/api/iot/preview/example", params={"source": source})
        self.assertEqual(r.status_code, 200)
        d = r.json()
        self.assertIs(d["persisted"], False)
        self.assertIs(d["field_validated"], False)
        self.assertNotIn("calibrated", d)
        return d

    def test_generated_pulse_and_preview_leave_existing_evidence_unchanged(self) -> None:
        # Pre-existing, deliberately constructed control row in a temporary database.
        from ymir.kernel.gap import RealityGapMeter
        RealityGapMeter().evaluate("test_fixture", "control", "constructed test values",
                                   [3.0], [2.0], 5.0, "test only", ledger=self.ledger)
        before = self.ledger.list_reality_gaps()
        self.assertEqual(len(before), 1)
        pulse = self.demo()
        self.assertEqual(pulse["evidence_kind"], "synthetic_replay")
        self.assertFalse(pulse["field_validated"])
        points = pulse["points"]
        self.assertEqual(len(points), 6)
        self.assertTrue(all(p["evidence_kind"] == "synthetic_replay" for p in points))
        expected = [abs(p["predicted_soh_pct"] - p["measured_soh_pct"]) /
                    p["measured_soh_pct"] * 100 for p in points]
        view = self.preview("demo")
        self.assertEqual(view["source"], "demo")
        self.assertEqual(view["n_points"], 6)
        self.assertEqual(view["mae_pct"], round(math.fsum(expected) / 6, 3))
        self.assertEqual(view["max_error_pct"], round(max(expected), 3))
        self.assertIs(view["within_tolerance"], True)
        self.assertEqual(self.client.post("/api/iot/calibrate/example").status_code, 409)
        self.assertEqual(self.ledger.list_reality_gaps(), before)

    def test_submission_is_unverified_and_cannot_establish_field_validation(self) -> None:
        self.assertEqual(self.ingest(100)["evidence_kind"], "unverified_submission")
        good = self.preview("submitted")
        self.assertEqual(good["mae_pct"], 0)
        self.assertTrue(good["within_tolerance"])
        self.assertEqual(self.client.post("/api/iot/calibrate/example").status_code, 409)
        self.ingest(50)
        bad = self.preview("submitted")
        self.assertFalse(bad["within_tolerance"])
        self.assertEqual(bad["mae_pct"], 50)
        self.assertEqual(self.client.post("/api/iot/calibrate/example").status_code, 409)
        self.assertEqual(self.ledger.list_reality_gaps(), [])

    def test_demo_never_replaces_submitted_points_or_merges_them(self) -> None:
        self.ingest(98)
        prior = self.preview("submitted")
        initial = self.demo()
        self.assertEqual(self.preview("submitted"), prior)
        self.assertEqual(self.preview("demo")["n_points"], 6)
        self.ingest(97)
        self.assertEqual(self.preview("latest")["source"], "submitted")
        self.assertEqual(self.preview("submitted")["n_points"], 2)
        after = self.demo()
        self.assertEqual(after["points_count"], initial["points_count"])
        self.assertEqual(self.preview("latest")["source"], "demo")
        self.assertEqual(self.preview("submitted")["n_points"], 2)
        self.assertEqual(self.client.get("/api/iot/stream/example?source=submitted").json()["points_count"], 2)
        self.assertEqual(self.client.get("/api/iot/preview/another?source=demo").status_code, 404)
        self.assertEqual(self.ledger.list_reality_gaps(), [])

    def test_empty_stream_or_unknown_source_never_creates_an_anchor(self) -> None:
        self.assertEqual(self.client.get("/api/iot/preview/example").status_code, 404)
        self.assertEqual(self.client.post("/api/iot/calibrate/example").status_code, 404)
        self.assertEqual(self.client.get("/api/iot/preview/example?source=unknown").status_code, 422)
        self.assertEqual(self.ledger.list_reality_gaps(), [])
