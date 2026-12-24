# Runbook: Local Development

## Prerequisites

- PostgreSQL 17 running on `127.0.0.1:5432`
- Python virtual environment in `backend/.venv`
- Node dependencies installed in `frontend/` and `sdk/`

## Start Backend & Apply Migrations

```powershell
Set-Location backend
.\.venv\Scripts\python.exe -m alembic upgrade head
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

## Start Frontend

```powershell
Set-Location frontend
npx vite --host 0.0.0.0 --port 5174 --strictPort
```

`frontend/vite.config.ts` and `frontend/src/api.ts` proxy `/api` requests in local dev so `HttpOnly` `SameSite=Lax` refresh cookies persist across reloads regardless of `localhost` vs `127.0.0.1`.

## Rebuild SDK Bundle

```powershell
Set-Location sdk
npm run typecheck
npm run build
npm run test:bundle
```
