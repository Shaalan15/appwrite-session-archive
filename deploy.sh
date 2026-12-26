#!/usr/bin/env bash
# deploy.sh — build the dashboard and push it to Appwrite Sites (no GitHub CI).
# Run from anywhere; wired as a git pre-push hook in this repo.
set -euo pipefail
cd "$(dirname "$0")"

# Your live values (override via env if they change)
export VITE_APPWRITE_ENDPOINT="${VITE_APPWRITE_ENDPOINT:-https://appwrite.nokrit.com/v1}"
export VITE_APPWRITE_PROJECT="${VITE_APPWRITE_PROJECT:-pi-backup}"
APPWRITE_SITE_ID="${APPWRITE_SITE_ID:-history}"
: "${APPWRITE_API_KEY:?set APPWRITE_API_KEY (it lives in ~/.hermes/.env)}"

echo "building dashboard…"
cd dashboard
[ -d node_modules ] || npm install --silent
npm run build
tar czf /tmp/history-site.tar.gz -C dist .

echo "deploying to Appwrite Sites (site: $APPWRITE_SITE_ID)…"
appwrite client --endpoint "$VITE_APPWRITE_ENDPOINT" --project-id "$VITE_APPWRITE_PROJECT" --key "$APPWRITE_API_KEY" >/dev/null
# the CLI resolves the project from appwrite.config.json in the CWD — ensure it exists where we deploy
printf '{"projectId": "%s"}\n' "$VITE_APPWRITE_PROJECT" > /tmp/appwrite.config.json
( cd /tmp && appwrite sites create-deployment --site-id "$APPWRITE_SITE_ID" --code ./history-site.tar.gz --activate -j | grep -E '"status"|"\\$id"' )
echo "done."
