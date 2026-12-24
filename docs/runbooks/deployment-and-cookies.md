# Runbook: Production Deployment & Cross-Site Auth Cookies

## Render (Backend)

Required environment variables for cross-site Vercel -> Render dashboard sessions:

- `APP_ENV=production`
- `REFRESH_COOKIE_SECURE=true`
- `REFRESH_COOKIE_SAMESITE=none`
- `CORS_ORIGINS=https://session-replay-5g.vercel.app,https://session-replay-5g-pnvvsourd-amigos-1cfb.vercel.app`
- `RATE_LIMIT_STORAGE_URI` set to shared Redis URI

## Vercel (Frontend)

- `VITE_API_MODE=api`
- `VITE_API_BASE_URL=https://session-replay-54ob.onrender.com/api/v1`
- `VITE_REPLAY_API_BASE_URL=https://session-replay-54ob.onrender.com/api/v1`
- `VITE_SDK_BUNDLE_URL=https://cdn.jsdelivr.net/gh/orisi-srikanth/session-replay-sdk@v1.0.0/dist/replay.js`
