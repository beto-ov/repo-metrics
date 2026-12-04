#!/usr/bin/env bash
# Publish the Engineering Pulse to Cloudflare Workers.
#
# Prerequisite: authenticate against the Cloudflare account that OWNS the
# onevisa.ai zone. The custom domain fails with "Can't infer zone from route"
# when the logged-in account cannot see the zone.
#
#   npx wrangler login
# or
#   export CLOUDFLARE_API_TOKEN=...    # Workers Scripts:Edit (account)
#   export CLOUDFLARE_ACCOUNT_ID=...   # Workers Routes:Edit + DNS:Edit (zone)
#
# Check the active identity with `npx wrangler whoami`.
#
#   bash scripts/deploy-cloudflare.sh                 deploy Worker/UI only (keeps R2 data intact)
#   bash scripts/deploy-cloudflare.sh --publish-data  also upload local site/*.json to R2
#   bash scripts/deploy-cloudflare.sh --dry-run       build and validate, do not deploy
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"

dry_run=0
publish_data=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    --publish-data) publish_data=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

echo "==> Building the root-hosted package"
bash scripts/build-sites.sh

echo "==> Verifying the package"
test -f dist/client/index.html || { echo "missing dist/client/index.html"; exit 1; }
test -f dist/client/metrics.json || { echo "missing dist/client/metrics.json"; exit 1; }
test -f dist/client/metrics-summary.json || { echo "missing dist/client/metrics-summary.json"; exit 1; }
test -f dist/client/commit-log.json || { echo "missing dist/client/commit-log.json"; exit 1; }
test -f dist/server/index.js || { echo "missing dist/server/index.js"; exit 1; }
grep -q 'src="/assets/' dist/client/index.html || { echo "dist is not a root-hosted build"; exit 1; }
python3 - <<'PY'
import json, sys
payload = json.load(open("dist/client/metrics.json"))
if payload["schema_version"] != 3:
    sys.exit(f"unexpected schema_version {payload['schema_version']}")
if payload["warnings"]:
    sys.exit(f"payload carries warnings: {payload['warnings']}")
print(f"    schema {payload['schema_version']} | {payload['repo_count']} repos | "
      f"{len(payload['commit_log'])} commits | generated {payload['generated_at']}")
PY

if [ "$dry_run" -eq 1 ]; then
  echo "==> Dry run complete. Nothing was deployed."
  exit 0
fi

echo "==> Deploying Worker and frontend assets to Cloudflare"
npx --yes wrangler@4 deploy

if [ "$publish_data" -eq 1 ]; then
  echo "==> Publishing local metrics snapshot to Cloudflare R2"
  bash scripts/upload-metrics-r2.sh
else
  echo "==> Live metrics in Cloudflare R2 left untouched (pass --publish-data to overwrite R2 with local site/*.json)"
fi

echo "==> Restoring the GitHub Pages base build"
npm --prefix dashboard run build >/dev/null

echo "==> Done. Verify https://engineering.onevisa.ai"
