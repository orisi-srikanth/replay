# Semantic Event Catalog

All replay events are captured by `sdk/`, sanitized before leaving the browser, and persisted in `replay_events` (`payload` JSON/JSONB) scoped by `(project_id, session_id, event_id)`.

## Lifecycle Events

Excluded from user-facing event totals (`LIFECYCLE_EVENT_TYPES`), used server-side to derive `recording_status` (`Recording`, `Completed`, `Interrupted`, `Failed`):

| Event Type | Trigger | Key Payload Fields | Resulting Status Impact |
| --- | --- | --- | --- |
| `recording_started` | `BrightconeReplay.start()` succeeds or `pageshow` bfcache resume | `{ reason?: "pageshow" }` | Active (`Recording` within 90s) |
| `recording_heartbeat` | Periodic 30s visibility-aware timer | `{}` | Refreshes active window |
| `recording_paused` | `pagehide` (tab close, navigation, reload) | `{ reason: "pagehide" }` | Preserves session; becomes `Interrupted` after 90s if not resumed |
| `recording_ended` | Explicit `BrightconeReplay.stop(reason)` | `{ reason: "logout" \| "session_expired" \| "recording_stopped" }` | Marks session `Completed` |
| `recording_failed` | Unrecoverable `rrweb` runtime/init error | `{ error_code: string }` | Marks session `Failed` |

## DOM & Replay Events

| Event Type | Source | Privacy Controls |
| --- | --- | --- |
| `rrweb:2` / `rrweb:full-snapshot` | `rrweb` FullSnapshot (`type: 2`) | CSS preserved; inputs masked; emails/JWTs/phones redacted |
| `rrweb:3` / `rrweb:incremental` | `rrweb` IncrementalSnapshot (`type: 3`) | Text & attribute PII redacted; input text masked; query/hash stripped from URLs |
| `rrweb:4` / `rrweb:meta` | Viewport metadata (`type: 4`) | `href` stripped to origin + pathname |

## Behavioral & Diagnostic Events

| Event Type | Trigger | Key Payload Fields |
| --- | --- | --- |
| `page_view` | Initial page load or SPA route change | `{ page_url }` (origin + pathname only) |
| `click` | Pointer click on DOM element | `{ x, y, target_tag, interactive }` |
| `scroll` | Throttled scroll depth update | `{ y, depth_percent, max_depth_percent, document_height, viewport_height }` |
| `rage_click` | Repeated rapid clicks in radius | `{ x, y, count, target_tag }` |
| `dead_click` | Click without DOM/navigation response | `{ x, y, target_tag }` |
| `javascript_error` | `window` error event | `{ name, message }` (redacted) |
| `unhandled_rejection` | Unhandled Promise rejection | `{ name, message }` (redacted) |
