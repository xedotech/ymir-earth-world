"""Exercise B03 geometry mutations and proof bindings on a disposable local API."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.runtime import ComputeFabric


class TestBeamRevision(unittest.TestCase):
    def test_dimensions_actually_drive_distinct_contexts(self):
        cwd=os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                from ymir.api import server
                ledger = ClaimLedger(Path(tmp) / 'beam.sqlite', database_url='')
                fabric = ComputeFabric(ledger, max_workers=1)
                self.addCleanup(fabric.pool.shutdown)
                for name, value in (("LEDGER", ledger), ("FABRIC", fabric)):
                    p = patch.object(server, name, value)
                    p.start()
                    self.addCleanup(p.stop)
                client=TestClient(server.app)
                self.addCleanup(client.close)
                def run(height=None):
                    overrides={} if height is None else {'beam_height_m':height}
                    return client.post('/api/world/coupled-run',json={'chain_id':'cfd_to_fea_reliability',
                        'location_id':'london','spec_overrides':overrides})
                responses = [run(), run(.18), run(.12)]
                for response in responses:
                    self.assertEqual(response.status_code, 200, response.text)
                A, B, C = (r.json() for r in responses)
                ra,rb,rc=(x['results']['fea'] for x in (A,B,C))
                self.assertEqual(ra['inputs']['height_m'],.12)
                self.assertEqual(rb['inputs']['height_m'],.18)
                self.assertEqual(ra['inputs']['tip_load_N'], rb['inputs']['tip_load_N'])
                self.assertNotEqual(ra['run_id'],rb['run_id'])
                self.assertEqual(ra['run_id'],rc['run_id'])
                self.assertEqual(ra['outputs_sha256'],rc['outputs_sha256'])
                self.assertLess(rb['claims'][0]['quantity']['value'],ra['claims'][0]['quantity']['value'])
                context=lambda q:next(s['context_id'] for s in q['steps'] if s['node_id']=='fea')
                self.assertNotEqual(context(A),context(B))
                self.assertEqual(context(A),context(C))
                r=client.get(f"/api/proofpack/{rb['run_id']}/json",params={'context_id':context(B)})
                self.assertEqual(r.status_code,200)
                self.assertEqual(r.json()['inputs']['height_m'],.18)
                self.assertEqual(r.json()['ancestry']['context_id'],context(B))
                self.assertEqual(run(.02).status_code,400)
                self.assertEqual(run(.25).status_code,400)
            finally:
                os.chdir(cwd)

if __name__=='__main__':
    unittest.main(verbosity=2)
