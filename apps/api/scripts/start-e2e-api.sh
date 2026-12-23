#!/usr/bin/env bash
# Starts the production build for the browser end-to-end test (apps/web/e2e).
# Throwaway keys every run; the caller sets DATABASE_URL, REDIS_URL, PORT, CORS_ORIGIN and ADMIN_TOKEN.
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_ENV=production
export ACCESS_TOKEN_SECRET="${ACCESS_TOKEN_SECRET:-$(openssl rand -hex 32)}"
export TICKET_SIGNING_KEY="${TICKET_SIGNING_KEY:-$(node -e "console.log(require('crypto').generateKeyPairSync('ed25519').privateKey.export({format:'der',type:'pkcs8'}).toString('base64'))")}"
export AUTH_SIGNING_KEY="${AUTH_SIGNING_KEY:-$(node -e "console.log(require('crypto').generateKeyPairSync('ed25519').privateKey.export({format:'der',type:'pkcs8'}).toString('base64'))")}"
export PAYMENT_PROVIDER=mock
export ADMIT_RATE_PER_SEC="${ADMIT_RATE_PER_SEC:-50}"
export DEMO_MODE=false
export LOG_LEVEL=warn
node dist/release.js
exec node dist/server.js
