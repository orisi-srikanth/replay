# Runbook: SDK Release & jsDelivr CDN Delivery

## Build & Verify Bundle

```powershell
Set-Location sdk
npm run typecheck
npm run build
npm run test:bundle
```

This produces minified ES2020 `sdk/dist/replay.js` with linked source map `sdk/dist/replay.js.map`.

## Publishing a Versioned Release

1. Ensure `sdk/dist/replay.js` is built and committed in the dedicated SDK GitHub repository (`orisi-srikanth/session-replay-sdk`).
2. Tag a semantic version (`git tag v1.0.1 && git push origin v1.0.1`). Never overwrite existing immutable version tags (`Cache-Control: immutable`, 1-year TTL).
3. Update host websites and `VITE_SDK_BUNDLE_URL` to the new pinned version tag (`@v1.0.1`).
4. Never use `@main` or `@latest` in production script tags—jsDelivr applies shorter mutable caching and upstream changes immediately hit production sites.
