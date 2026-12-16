# Brightcone.ai Replay

Brightcone.ai Replay includes a responsive marketing site and dashboard
connected to the FastAPI authentication, project, analytics, and replay-event
APIs. Project analytics and session replays use project-scoped backend data;
empty states are shown when a project has no recordings.

## Run locally

Requirements: Node.js, npm, and the backend API running at
`http://127.0.0.1:8000` (see [the backend setup guide](../backend/README.md)).
From this `frontend` directory:

```sh
npm install
npm run dev
```

By default, Vite uses API mode and derives the local API hostname from the
frontend hostname. Copy
`.env.example` to `.env.local` to override these settings:

```dotenv
VITE_API_MODE=api
VITE_API_BASE_URL=
VITE_SDK_BUNDLE_URL=
```

Leave `VITE_API_BASE_URL` blank for local development so the API hostname
matches the frontend hostname (`localhost` or `127.0.0.1`). This is necessary
for the `SameSite=Lax` refresh cookie to be sent during browser refresh. If you
set the URL explicitly, use the same hostname as the page.

The backend allows both standard local Vite origins
(`http://localhost:5173` and `http://127.0.0.1:5173`) in development CORS
configuration. Its refresh-token cookie is sent with credentialed API requests.
Restart Vite after changing environment settings.

## Browser SDK

The esbuild production package outputs the minified browser bundle to
`sdk/dist/replay.js`. From the repository root, run:

```sh
cd sdk
npm install
npm run build
npm run typecheck
npm run test:bundle
```

The HTML fixture smoke test checks script-tag initialization and event batching
with a stubbed transport; it does not send events to the backend. A source map
is generated alongside the bundle. The existing frontend build also continues
to produce `frontend/dist/sdk/brightcone.js` through `npm run build:sdk` or
`npm run build` in the `frontend` directory.

Publishing a bundle and configuring `VITE_SDK_BUNDLE_URL` are separate
deployment steps; this repository does not assume or configure a hosted URL.
The project installation card stays disabled until a URL is configured.

The generated HTML, React/Vite, and Next.js examples include the backend-issued
project key and `VITE_API_BASE_URL`. Keys are shown only immediately after
project creation or explicit key rotation. If the key is no longer available,
rotate it to create a fresh installation snippet.

The SDK starts when the script loads unless `data-consent="false"` is set.
Integrate with the site's consent manager before loading the script, or defer
startup and call `window.BrightconeReplay.start({ consent: true })` only after
consent is granted. Inputs are masked by default. Add `data-brightcone-block` to
exclude an element and `data-brightcone-mask` to mask its text. SDK options also
support blocked selectors, excluded path prefixes, batching, and click
heuristics. Query strings and URL fragments are omitted from captured page
URLs.

The backend accepts cross-origin ingestion only when the request Origin matches
the project's configured website origin. Apply the Alembic migration before
installing the script:

```powershell
cd ..\backend
alembic upgrade head
```

Ingestion events are persisted in PostgreSQL. The recordings view uses
`GET /projects/{project_id}/sessions`; replay event pages are loaded from
`GET /projects/{project_id}/sessions/{session_id}?limit=1000&offset=0` and
subsequent offsets. The SDK emits start, heartbeat, end, and failure lifecycle
events so the UI can distinguish active, completed, interrupted, and failed
recordings. Older sessions without lifecycle markers are shown as interrupted.
Apply the current Alembic migrations before using the replay APIs. Worktrack is
not included in this repository; end-to-end replay should be verified against a
test site whose origin matches the project URL.

To run the UI without the backend, set `VITE_API_MODE=mock`. Mock sign-up
accounts are kept in memory until the page reloads, while preview projects and
remembered preview sessions are stored in browser `localStorage`.

To validate the frontend:

```sh
npm run build
npm run typecheck
npm test
```

## Integration behavior

- Sign-up, sign-in, session refresh, sign-out, and current-user requests use the
 backend in API mode. Access tokens are held in memory; refresh tokens stay in
 the backend's HttpOnly cookie.
- Project list, create, details, key status, and key rotation use the backend.
- The raw project key is displayed and copyable only immediately after creation
 or rotation. The backend returns only the key prefix later; rotate it to get a
 new one-time key.
- Project dashboard analytics, session lists, and replay events come from the
 authenticated project-scoped backend APIs.
- Theme preference is saved in browser `localStorage`.
- API failures are shown in the UI and never silently switch the user to mock
 data. Set `VITE_API_MODE=mock` explicitly for local preview.

The supplied temporary brand asset is `src/assets/logo.png`; replace it when
the official logo is available.

## Project structure

- `index.html` is the Vite entry page.
- `src/` contains the application, styles, types, API client, service adapters,
 theme manager, and colocated UI tests.
- `src/assets/` contains frontend assets such as the logo.
- `package.json`, `tsconfig.json`, and `vitest.config.ts` contain frontend
 scripts and tooling configuration.
