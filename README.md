# Brightcone Replay

Session Replay, Click/Scroll Heatmaps, Error Tracking, and Analytics platform.

```text
Browser SDK (sdk/)
   │  POST /v1/ingest or /v1/beacon (batched, gzipped)
   ▼
Collector (:8088)  ──► Postgres project cache (30s) & Redis rate limit (2,000 req/s)
   │  Kafka: replay.raw.v1 (fallback: ./spool on disk)
   ├──► blob-writer (:8091)      ──► MinIO / S3 (replay-chunks/raw/)
   └──► event-extractor (:8092)  ──► Kafka: replay.events.v1
                                      ├──► clickhouse-sink (:8093) ──► ClickHouse (events, heatmap_clicks)
                                      ├──► sessionizer (:8094)     ──► ClickHouse (sessions) + replay.session-closed.v1
                                      │                                  └──► compactor (:8095) ──► MinIO / S3 (sessions/)
                                      └──► insights (:8097)        ──► frustration / rage / dead clicks

Query API (:8090, Fastify) ──► Dashboard (:3000, Next.js)
```

---

## Prerequisites

- **Docker Desktop** (for Postgres, Redis, ClickHouse, MinIO, Redpanda/Kafka)
- **Go** `1.22+` (repo uses `go 1.27.5`)
- **Node.js** `20+` & `npm`

---

## Quick Clone (Single Branch)

```bash
git clone -b <branch-name> --single-branch https://github.com/orisi-srikanth/replay.git
cd replay
```

---

## 1. Environment Setup

Copy the example env file and update passwords/secrets if needed:

```powershell
Copy-Item deploy/.env.example deploy/.env
```

*(Never commit `deploy/.env` or `dashboard/.env.local`.)*

Create `dashboard/.env.local`:

```env
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8090
NEXT_PUBLIC_SDK_URL=http://localhost:3000/replay.js
NEXT_PUBLIC_INGEST_BASE_URL=http://localhost:8088

# Must match JWT_SECRET in deploy/.env (used by NextAuth token minting)
API_JWT_SECRET=change-me-to-a-long-random-secret
AUTH_SECRET=change-me-nextauth-secret
AUTH_URL=http://localhost:3000
# Optional SSO providers:
# AUTH_GOOGLE_ID=...
# AUTH_GOOGLE_SECRET=...
# AUTH_MICROSOFT_ENTRA_ID_ID=...
# AUTH_MICROSOFT_ENTRA_ID_SECRET=...
```

---

## 2. Start Infrastructure (Docker)

```powershell
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
```

Check containers are healthy:

```powershell
docker compose -f deploy/docker-compose.yml ps
```

| Service | Port(s) |
| --- | --- |
| Postgres 17 | `5433` |
| Redis 7 | `6379` |
| ClickHouse 24.8 | `8123` (HTTP), `9009` (Native) |
| MinIO (S3) | `9000` (API), `9001` (Console UI) |
| Redpanda (Kafka) | `19092` (Kafka), `18081` (Schema), `9644` (Admin) |

*(Optional observability stack — Grafana `:3001`, Prometheus `:9090`, Loki `:3100`, OTel `:4317/:4318`:)*

```powershell
docker compose -f deploy/observability/docker-compose.observability.yml up -d
```

---

## 3. Run Database Migrations

ClickHouse migrations inside `db/clickhouse/migrations/` are auto-loaded on first container boot.

Run Postgres migrations once (replace `replay_user` / `replay_db` if changed in `deploy/.env`):

```powershell
Get-ChildItem db/postgres/migrations/*.sql | Sort-Object Name | ForEach-Object {
  Get-Content $_.FullName | docker exec -i replay-postgres psql -U replay_user -d replay_db
}
```

Ensure the MinIO bucket (`replay-chunks`) exists (create it in MinIO Console at `http://localhost:9001` if not already created).

---

## 4. Start Go Services (separate terminals)

All Go services auto-load `deploy/.env` via `pkg/config/config.go`.

```powershell
go run ./services/collector        # :8088  Ingest API
go run ./services/blob-writer      # :8091  Kafka -> MinIO/S3 raw chunks
go run ./services/event-extractor  # :8092  Decompress -> replay.events.v1
go run ./services/clickhouse-sink  # :8093  ClickHouse events & heatmap_clicks
go run ./services/sessionizer      # :8094  ClickHouse sessions + close events
go run ./services/compactor        # :8095  Compact raw chunks -> sessions/
go run ./services/insights         # :8097  Frustration / rage / dead clicks
# Optional:
go run ./services/delete-worker    # :8096  GDPR deletion worker
```

*(Health checks: `GET /healthz`, `GET /readyz`, `GET /metrics` on each service port.)*

---

## 5. Start Query API (`api/`)

```powershell
cd api
npm install
npm run dev    # :8090 (or npm run build && npm start)
```

---

## 6. Start Dashboard (`dashboard/`)

```powershell
cd dashboard
npm install
npm run dev    # http://localhost:3000
```

Sign up, create a project, and add your app's origin (e.g., `http://localhost:5173`) under **Project Settings → Allowed Origins**.

---

## 7. Build Browser SDK (`sdk/`)

```powershell
cd sdk
npm install
npm run typecheck
npm run build   # Outputs sdk/dist/replay.js (v2.0.0)
```

Embed snippet (copied from Dashboard → Project Settings):

```html
<script>
(function(w,d,k){
  w.replay = w.replay || function(){ (w.replay.q = w.replay.q || []).push(arguments) };
  var s = d.createElement('script');
  s.async = true;
  s.src = 'YOUR_SDK_URL/replay.js';
  s.setAttribute('data-project-key', k);
  s.setAttribute('data-api-base-url', 'http://localhost:8088');
  d.head.appendChild(s);
})(window, document, 'YOUR_PROJECT_KEY');
</script>
```

---

## Service Ports Reference

| Component | Port |
| --- | --- |
| Dashboard (Next.js) | `3000` |
| Collector (Go) | `8088` |
| Query API (Fastify) | `8090` |
| blob-writer | `8091` |
| event-extractor | `8092` |
| clickhouse-sink | `8093` |
| sessionizer | `8094` |
| compactor | `8095` |
| delete-worker | `8096` |
| insights | `8097` |

---

## Useful Checks & Troubleshooting

- **Collector accepts batches (`204`) but Dashboard doesn't show new sessions:** Make sure all Go consumer services (`blob-writer`, `event-extractor`, `clickhouse-sink`, `sessionizer`, `compactor`, `insights`) are running. Check consumer groups:
  ```powershell
  docker exec replay-redpanda rpk group list
  ```
- **Collector metrics & readiness:**
  ```powershell
  curl.exe http://localhost:8088/readyz
  curl.exe http://localhost:8088/metrics
  ```
- **GeoIP (optional):** Download `GeoLite2-City.mmdb` from MaxMind and set `GEOIP_DB_PATH` in `deploy/.env`. If unset, the collector runs normally without country/region fields.
- **Run Go unit tests:**
  ```powershell
  go test ./...
  ```
