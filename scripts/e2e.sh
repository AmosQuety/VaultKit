#!/usr/bin/env bash
# Runs the whole stack locally (Postgres + Redis must be running) and the smoke test.
# Usage: DATABASE_URL=postgres://... REDIS_URL=redis://localhost:6379 scripts/e2e.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_ENV=development PORT=${PORT:-3001} API_BASE_URL=http://localhost:${PORT:-3001} WEB_APP_URL=http://localhost:5173
export AUTHHUB_BASE_URL=http://localhost:4010/api/v1 REDIS_URL=${REDIS_URL:-redis://localhost:6379}
export ENCRYPTION_KEY=${ENCRYPTION_KEY:-$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")}
export MOBILE_REDIRECT_URIS=${MOBILE_REDIRECT_URIS:-http://localhost:8099/auth/callback}
export STORAGE_PROVIDER=local LOCAL_STORAGE_DIR=${LOCAL_STORAGE_DIR:-$(mktemp -d)} LOG_LEVEL=warn
: "${DATABASE_URL:?set DATABASE_URL to an empty test database}"
pnpm --filter @vaultkit/shared --filter @vaultkit/storage-adapter --filter @vaultkit/api build >/dev/null
(cd services/api && node dist/db/migrate.js)
node scripts/fake-authhub.mjs 4010 & AUTH=$!
(cd services/api && exec node dist/server.js) & API=$!
(cd services/workers && exec node --import tsx src/index.ts) & WRK=$!
trap 'kill $AUTH $API $WRK 2>/dev/null' EXIT
for i in $(seq 1 40); do curl -sf http://localhost:${PORT}/health >/dev/null && break; sleep 0.5; done
node scripts/e2e-smoke.mjs
if [ -d apps/mobile/dist-web ]; then
  node scripts/mobile-web-smoke.mjs
else
  echo "Skipping the mobile web check: build it first with pnpm --filter @vaultkit/mobile build:web"
fi
