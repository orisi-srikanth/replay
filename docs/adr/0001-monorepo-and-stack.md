# ADR 0001: Monorepo Layout and Runtime Stack

## Decision

Organize Brightcone Replay as a cohesive monorepo (`sdk/`, `backend/`, `frontend/`, `schemas/`, `db/`, `integrations/`, `examples/`, `tools/`, `deploy/`, `docs/`) while keeping the existing **Python FastAPI + PostgreSQL + Vite TypeScript SPA + `rrweb` SDK** runtime stack intact.

## Rationale

- Keeping `backend/` (FastAPI + Alembic + PostgreSQL) and `frontend/` (Vite + TypeScript + Vitest) avoids breaking Render/Vercel build pipelines and local developer virtual environments.
- Centralizing wire contracts (`schemas/envelope.proto`, `schemas/events.md`), ClickHouse reference DDL (`db/clickhouse/migrations/`), integration helpers (`integrations/replay-python/`), synthetic load/traffic tools (`tools/`), and operational docs (`docs/`) establishes clear service boundaries if high-volume ingestion workers are later extracted into Go or Kafka/ClickHouse pipelines.
