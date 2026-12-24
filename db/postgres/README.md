# PostgreSQL Migrations Pointer

Active Alembic migrations live at `../../backend/alembic/versions/` so FastAPI (`backend/`) and Render deployments resolve them from the service root without duplication.
