# Deployment Layout

- **Frontend (`frontend/`)**: Deployed on Vercel using root [vercel.json](../vercel.json).
- **Backend / Collectors (`backend/`)**: Containerized via [backend/Dockerfile](../backend/Dockerfile) for stateless horizontal scaling (`/livez`, `/readyz`, `/health`, graceful shutdown, proxy headers).
- **Edge CDN & WAF (`deploy/cloudflare/`)**: [edge-waf-rules.json](./cloudflare/edge-waf-rules.json) defines TLS Strict mode, cache bypass on `/api/v1/ingest/*`, edge body-size cap, and IP burst rate limits.
- **Load Balancer & Cloud IaC (`deploy/terraform/`, `deploy/helm/`)**: Google Cloud Global HTTPS Load Balancer + Cloud Armor + Cloud Run Collectors blueprint (`terraform/`), plus GKE HPA deployment (`helm/`).
- **Local Multi-Collector Stack (`deploy/docker-compose.yml`, `deploy/nginx/`)**: PostgreSQL, Redis, two stateless FastAPI Collectors behind Nginx round-robin LB.
