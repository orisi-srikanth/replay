# ADR 0002: Capture-Time Privacy & Auth-Aware Session Lifecycle

## Decision

1. **Capture-Time Sanitization**: All `rrweb` DOM snapshots, DOM mutations, inputs, and diagnostic errors are scrubbed inside `sdk/src/privacy.ts` before leaving the browser—masking inputs (`maskAllInputs: true`, `maskInputOptions`), redacting Gmail/email addresses, phones, and JWT/Bearer tokens while leaving CSS stylesheets intact.
2. **Pseudonymous Attribution**: Authenticated callers pass `userId` to `BrightconeReplay.start({ userId })`, which hashes raw emails into non-reversible `usr_<hex>` pseudonymous IDs. The backend ingestion schema rejects raw `@` email strings.
3. **Session Isolation per Visit**:
   - Browser refresh reuses the active `sessionStorage` session only when `pseudonymousUserId` matches and the session was not explicitly ended (`pagehide` emits `recording_paused`).
   - Explicit logout calls `BrightconeReplay.stop("logout")`, which stops `rrweb`, emits `recording_ended`, flushes queued batches, and clears `sessionStorage` so subsequent logins allocate fresh UUIDs.
   - Unexpected tab closures stop heartbeats after `recording_paused` and transition to `Interrupted` after 90s rather than falsely reporting `Completed`.
