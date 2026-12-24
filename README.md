# Brightcone Replay Monorepo

Cohesive monorepo containing the capture SDK, FastAPI ingestion/query API, Vite dashboard & replay player, wire schemas, database migrations, host integrations, load/synthetic tools, deployment manifests, and architecture docs.

```text
Session-Replay/
├── sdk/                          # TypeScript rrweb capture SDK, privacy masking, transport, esbuild bundle
│   ├── src/                      # index, session, recording, privacy, transport, activity trackers
│   └── test/                     # Unit & JSDOM script-tag bundle tests
├── backend/                      # Python FastAPI Query & Ingest API + PostgreSQL service layer
│   ├── app/
│   │   ├── api/v1/               # auth, projects, ingest endpoints
│   │   ├── services/             # auth, project, replay (analytics, sessions, constants)
│   │   ├── models/               # SQLAlchemy models
│   │   └── schemas/              # Pydantic contracts
│   ├── alembic/versions/         # Active PostgreSQL migrations (0001..0007)
│   └── tests/                    # Backend pytest suite
├── frontend/                     # Dashboard SPA + rrweb replay player (Vite + TypeScript)
│   ├── src/
│   │   ├── components/           # replay-player, modals, layout, project-cards, icons
│   │   ├── pages/                # overview, project-analytics, project-detail, auth, landing
│   │   ├── services/             # API & mock auth/project adapters
│   │   └── styles/               # Modular CSS stylesheets
├── schemas/
│   ├── envelope.proto            # Canonical protobuf wire-format specification
│   └── events.md                 # Semantic event & lifecycle catalog
├── db/
│   ├── postgres/                 # Pointer to active backend/alembic/versions/
│   └── clickhouse/migrations/    # Reference ClickHouse analytical DDL
├── integrations/
│   └── replay-python/            # Python helper package (pseudonymous IDs & script tag renderer)
├── examples/
│   ├── html-app/                 # Auth-aware browser integration example
│   ├── next-app/                 # Next.js auth lifecycle integration guide
│   └── django-app/               # Django template helper integration guide
├── tools/
│   ├── sessiongen/               # Synthetic session ingestion generator
│   └── loadtest/                 # k6 ingestion load test script
├── deploy/                       # Local Docker Compose & deployment guides (plus root vercel.json)
└── docs/
    ├── adr/                      # Architecture Decision Records
    └── runbooks/                 # Local dev & Render/Vercel operational runbooks
```
