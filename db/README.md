# Database Schemas & Migrations

## PostgreSQL (Active Primary Store)

The active relational schema is managed by Alembic inside `backend/alembic/versions/`:

- `0001_initial.py` — Users, refresh tokens, projects
- `0002_align_postgres_schema.py` — PostgreSQL column/index alignment
- `0003_add_replay_events.py` — `replay_events` table and unique `(project_id, session_id, event_id)` constraint
- `0004_encrypt_project_keys.py` — Encrypted project key storage
- `0005_add_replay_session_metadata.py` — `replay_session_metadata` device/browser/OS dimensions
- `0006_index_session_replay_order.py` — Chronological `(project_id, session_id, event_timestamp)` read index
- `0007_add_pseudonymous_user_id.py` — Pseudonymous user attribution column and index on `replay_session_metadata`

Run migrations locally from `backend/`:

```powershell
.\.venv\Scripts\python.exe -m alembic upgrade head
```

## ClickHouse (Planned Analytical Sink DDL)

`db/clickhouse/migrations/` contains the reference ClickHouse table definitions matching `replay_events` and `replay_session_metadata` for future high-volume analytical offloading.
