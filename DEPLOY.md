# Deploying Ymir World to Public Cloud

Ymir World ships as a single self-contained container (React/Three.js 3D WebGL UI + FastAPI + 17 real scientific solvers) with a dual-backend append-only Claim Ledger:

- **Local / Single-Node**: SQLite WAL (`data/ymir_ledger.sqlite`) — zero setup.
- **Public Cloud / Multi-Worker**: PostgreSQL via `YMIR_DATABASE_URL` (`psycopg 3`), including an append-only PL/pgSQL trigger that blocks `UPDATE`/`DELETE` on `claims`.

---

## Option 1 — One-Click Deploy on Render (Web + Managed PostgreSQL)

1. Push this repository to GitHub/GitLab.
2. Open [Render Blueprints](https://dashboard.render.com/blueprints) and select this repo — Render reads [`render.yaml`](render.yaml) automatically.
3. Render provisions:
   - `ymir-world` Docker web service with `/api/health` monitoring
   - `ymir-world-ledger` managed PostgreSQL database wired to `YMIR_DATABASE_URL`
4. To enforce API key authentication publicly, set `YMIR_REQUIRE_AUTH=true` in Render's Environment tab after creating your first admin key via `/api/auth/keys` (or the UI **Keys & Cloud** drawer).

---

## Option 2 — Deploy on Fly.io (Global Edge)

```bash
fly launch --copy-config --no-deploy
fly postgres create --name ymir-world-db
fly postgres attach ymir-world-db
fly volumes create ymir_data --size 5
fly deploy
```

Verify health:

```bash
curl https://<your-app>.fly.dev/api/health
```

---

## Option 3 — Self-Hosted Docker Compose (App + PostgreSQL 16 + Redis)

```bash
docker compose up --build -d
```

Open `http://localhost:8000/`. Confirm `"database_backend": "postgresql"` at `http://localhost:8000/api/health`.

---

## Multi-Tenant API Key Authentication

Issue a key from the **Keys & Cloud** panel in the UI or via REST:

```bash
curl -X POST http://localhost:8000/api/auth/keys \
  -H "Content-Type: application/json" \
  -d '{"owner_name":"R&D Team","organization":"Ymir Partner Lab","tier":"T1_VERIFIED_PRO"}'
```

Pass the returned secret on every request using `X-Ymir-API-Key`:

```bash
curl -X POST http://localhost:8000/api/quote/audit \
  -H "Content-Type: application/json" \
  -H "X-Ymir-API-Key: ymir_<your-secret-key>" \
  -d '{"project_name":"Clinic Microgrid","location_id":"lagos","currency":"USD","quoted_total_amount":34000,"pv_kwp":15,"battery_kwh":25,"inverter_kva":15,"chemistry":"nmc_cell","daily_load_kwh":65}'
```

When `YMIR_REQUIRE_AUTH=true`, any request without a valid active `X-Ymir-API-Key` header receives HTTP `401`.
