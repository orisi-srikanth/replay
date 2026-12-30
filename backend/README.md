# Brightcone.ai Replay API

This service provides authentication, project-management, and session-event
ingestion APIs. It uses PostgreSQL, SQLAlchemy, and Alembic.

## Local setup (Windows PowerShell)

Run commands from this `backend` directory:

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

On Windows, install and start Docker Desktop if Docker is unavailable:

```powershell
winget install --id Docker.DockerDesktop --exact
```

In `backend/.env`, replace `POSTGRES_PASSWORD` with a private URL-safe local
password. `DATABASE_URL` interpolates the database name, user, and password
from those PostgreSQL variables. Do not share or commit `.env`.

Replace `JWT_SECRET_KEY` in `.env` with a unique random value of at least 32
bytes. For example:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Set `PROJECT_KEY_ENCRYPTION_KEY` to a separate private random secret and keep
it stable: it encrypts recoverable project SDK keys at rest. Existing projects
created before migration `0004_encrypt_project_keys` cannot recover their
original key; rotate those keys once after migration.

Start PostgreSQL and the API together with Docker Compose:

```powershell
docker compose up --build -d
docker compose ps
```

The API container waits for PostgreSQL to become healthy, applies Alembic
migrations, and then serves on `http://127.0.0.1:8000`. The container is named
`brightcone-postgres` and persists data in the
`brightcone_postgres_data` volume. The prior
`brightcone_replay_backend_postgres_data` volume, if present, is left untouched.
Do not use `docker compose down -v` if you need to preserve database data.

The API listens on `http://127.0.0.1:8000`. Interactive docs are at `/docs`,
ReDoc at `/redoc`, OpenAPI at `/openapi.json`, and the liveness endpoint at
`/health`. Startup verifies that the configured database accepts a query; the
health endpoint also checks database connectivity. Database tables are created
only by Alembic migrations.

## Tests

The API tests use an isolated in-memory SQLite database and do not require
PostgreSQL or Docker:

```powershell
python -m pytest -q
```

These tests verify API behavior, not PostgreSQL connectivity. Run the migration
against PostgreSQL before deploying.

## API routes

All application routes are under `/api/v1`.

- `POST /auth/signup`, `POST /auth/login`, `POST /auth/logout`,
  `POST /auth/refresh`, `GET /auth/me`
- `GET /users/me`
- `POST /projects`, `GET /projects`, `GET /projects/{project_id}`,
  `PATCH /projects/{project_id}`, `DELETE /projects/{project_id}`
- `GET /projects/{project_id}/key`, `POST /projects/{project_id}/key/rotate`
- `GET /projects/{project_id}/analytics`,
  `GET /projects/{project_id}/sessions`,
  `GET /projects/{project_id}/sessions/{session_id}?limit=1000&offset=0`
- `POST /ingest/events`

Authentication uses short-lived bearer access tokens and rotating refresh
tokens in an HttpOnly cookie. Refresh-token hashes—not raw refresh tokens—are
stored in the database. Refresh-token reuse revokes its token family. Configure
`REFRESH_COOKIE_SECURE=true` when serving over HTTPS.

Project keys are generated with a cryptographically secure random generator.
Their SHA-256 hashes are used to authenticate SDK ingestion; an AES-GCM
encrypted copy is retained for authenticated owner-only retrieval by project
ID. The encryption secret must remain stable. Key retrieval does not rotate
the key, while deliberate rotation invalidates the previous key. A project key
is not a dashboard authentication credential.

The ingestion endpoint accepts batches of up to 100 events and 1 MB. It
validates the project key against its stored hash, requires the request origin
to match the project's website origin, and stores event payloads in the
`replay_events` table. A batch may also carry normalized device, browser, and
operating-system metadata once for the session; it is stored separately in
`replay_session_metadata`, scoped by project and session. The raw user-agent
string is not sent or stored. Sessions without metadata remain supported and
are reported as `Unknown`. Repeated event IDs and session metadata are handled
idempotently. Ingestion is rate-limited per remote address. Apply migrations
through `0006_index_session_replay_order` before using the updated replay API.

Project routes scope every lookup and mutation to the authenticated owner.
Invalid or unowned project IDs return the same not-found response.

## Deployment notes

- Set `DATABASE_URL`, `JWT_SECRET_KEY`, `CORS_ORIGINS`, and cookie settings via
  the environment; never commit `.env`.
- `.env.example` values are for local development only. Replace its database
  password and signing key before use beyond a local machine.
- Auth routes have per-process SlowAPI limits. `memory://` is suitable only for
  local development. Production settings require shared rate-limit storage;
  configure `RATE_LIMIT_STORAGE_URI` for Redis or another supported backend.
- Use HTTPS, set `REFRESH_COOKIE_SECURE=true`, and configure only trusted
  frontend origins before production.
- The frontend is a separate app in `../frontend`; its API-mode configuration
  chooses `localhost` or `127.0.0.1` to match the browser's local hostname
  unless `VITE_API_BASE_URL` is explicitly set. Keep that hostname aligned with
  the frontend origin when using the default `SameSite=Lax` refresh cookie.
  - The public SDK ingestion route has separate origin handling: each batch must
    contain a valid project key and its Origin must match that project's website
    origin. The route does not use dashboard cookies or allow credentials.
