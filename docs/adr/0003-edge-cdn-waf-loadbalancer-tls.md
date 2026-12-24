# ADR 0003: Edge CDN, WAF, Load Balancer, TLS, and Gzip Architecture

## Architecture

1. **SDK Delivery (GitHub + jsDelivr)**:
   - Public versioned releases in GitHub are served over HTTPS via `https://cdn.jsdelivr.net/gh/orisi-srikanth/session-replay-sdk@v<semver>/dist/replay.js`.
   - jsDelivr serves immutable `Cache-Control: public, max-age=31536000, s-maxage=31536000, immutable` with edge `br` and `gzip` compression.
2. **Ingestion Pipeline (`Browser -> Cloudflare WAF -> GCLB -> Stateless FastAPI Collectors -> Shared Redis/PostgreSQL`)**:
   - Browser SDK enforces HTTPS on non-loopback ingestion endpoints (`validateApiBaseUrl`), resolves origin-only URLs cleanly (`https://ingest.brightcone.ai` -> `/api/v1/ingest/events`), compresses payloads `> 512` bytes with `Content-Encoding: gzip`, and chunks snapshots exceeding `40 KB`.
   - Cloudflare terminates edge TLS 1.2/1.3 (`Strict` mode), bypasses caching on `/api/v1/ingest/*`, enforces method/Origin/body-size WAF rules, and rate-limits bursts per `CF-Connecting-IP`.
   - Google Cloud Global HTTPS Load Balancer checks `/readyz` across multiple stateless FastAPI Collectors configured with shared PostgreSQL connection pools and Redis-backed rate limiting (`trust_proxy_headers=True`).
3. **Hosting Boundary**:
   - Current Render deployment runs a single managed instance (`https://session-replay-54ob.onrender.com`). Multi-region Anycast GCLB + Cloud Armor + Cloudflare DNS/WAF requires applying `deploy/terraform/` on GCP and Cloudflare with `ingest.brightcone.ai` DNS cutover.
