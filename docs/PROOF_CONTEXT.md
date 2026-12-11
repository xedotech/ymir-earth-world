# Proof Pack scopes

Numerical replay is not chain replay. Two different upstream simulations can supply the same
load or temperature to a child solver. The child has one stable numerical run ID, but may
have more than one valid chain context. A direct run does not acquire a parent just because
a later chain uses identical numerical inputs.

## Coupled Lab API

1. Execute `POST /api/world/coupled-run` as before. A committed response adds
   `ancestry_status: "recorded"` and a separate `context_id` on each `steps[]` entry.
   Example: `{"chain_id":"cfd_to_fea_reliability","location_id":"lagos","spec_overrides":{"reynolds_number":100}}`.
2. `GET /api/world/coupled-context/{context_id}` returns the selected record as `context`
   and its transitive ancestry as `ancestry`. `context.bindings` is the exact ordered list
   of hand-offs to that node. It includes the edge's source selector, selected claim slot,
   source trust, source/converted value and units, target parameter, and source context ID.
   A disconnected node's record can have no parents; it is not evidence of every node in
   the named workflow.
3. Export `GET /api/proofpack/{run_id}/json?context_id=…` or `/pdf?context_id=…` for that
   run and context. The JSON contains only that context and its ancestor closure in
   dependency order. The PDF summarizes its immediate edges and scope; JSON contains
   the full machine-readable ancestry. Missing/mismatched IDs fail closed, not to a
   numerical-only export. `GET /api/ledger/claims/{claim_id}?context_id=…` scopes claim
   inspection in the same way.
4. Without a `context_id`, newly exported numerical-only packs report
   `ancestry.status: "not_recorded"`; first-written parent pointers from old rows are
   not promoted into export evidence. A historical Proof Pack issued before this change
   can still replay numerically and will report `ancestry_status: "not_recorded"`, even if
   it contains historical parent claim IDs. Do not infer or retrofit ancestry from a
   later run.

## Verification

`POST /api/proofpack/verify` and `uv run ymir verify <file.json>` report
`verification_scope: "numerical_replay"`. Existing `verified` continues to mean
"the manifest hash and selected solver replay matched", not field validation.
The separate `ancestry_status` is `not_recorded`, `record_consistent` (the recorded
context IDs, ordered edge definitions, source claims, transferred quantities, and selected
numerical result agree), or `invalid`. Consistency does not authenticate the bundle's
origin, rerun upstream solvers, validate a physical facility, or raise an upstream
speculative claim to verified. The verifier still checks only the selected solver, not
execution of the whole graph. CLI exit is nonzero if either a requested ancestry record
is invalid or the numerical verification fails.

## Persistence and upgrade

Run, claim and audit storage use the existing paths and identities. Contexts are appended
in a separate all-or-nothing transaction after the complete graph runs. If the context
transaction fails, the API returns 503 without context IDs. Previous contexts are untouched;
already persisted numerical results remain available only as numerical-only evidence
unless an eligible context was committed. A content ID hashes the exact stable payload,
including the versioned definition, location, node, numerical IDs and digests, and ordered
resolved bindings, but excludes timestamps and wall time. Exact repeats reuse IDs.
Timing and claim timestamps in a context-scoped Proof Pack describe the stored numerical
run, not when a later equivalent workflow was executed.

Opening an existing ledger creates an additive `chain_contexts` table; there is no
backfill or update of historical rows. SQLite was exercised through HTTP plus on-disk
reopen and an injected transaction failure; PostgreSQL DDL and the shared prepared
statements are included but were not exercised on a PostgreSQL server. Test PostgreSQL
upgrade, concurrent inserts and rollback in a non-production database before using that
backend. A deployment or a database migration over a real project ledger is not required
for the local tests below.

```sh
YMIR_DATABASE_URL='' PYBAMM_DISABLE_TELEMETRY=true OPENBLAS_NUM_THREADS=1 \
  PYTHONPATH=src python -m unittest discover -v -s tests -p test_proofpack_ancestry.py
```
