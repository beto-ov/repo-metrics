#!/usr/bin/env bash
# Upload generated Engineering Pulse metrics JSON files to Cloudflare R2 so web
# refreshes persist independently of Worker/frontend code deployments.
#
# Usage:
#   bash scripts/upload-metrics-r2.sh [--dry-run]
#
# Modes:
#   1. Scoped Worker publish endpoint (preferred for CI / least privilege):
#      Set METRICS_PUBLISH_TOKEN (and optional METRICS_PUBLISH_BASE_URL,
#      defaulting to https://engineering.onevisa.ai).
#   2. Direct Wrangler R2 upload (for local runs with ~/.config/cloudflare/onevisa.env):
#      Set CLOUDFLARE_API_TOKEN (with Workers R2 Storage:Edit) and optional
#      R2_BUCKET (default: engineering-pulse-data).
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"

dry_run=0
[ "${1:-}" = "--dry-run" ] && dry_run=1

bucket="${R2_BUCKET:-engineering-pulse-data}"
publish_base="${METRICS_PUBLISH_BASE_URL:-https://engineering.onevisa.ai}"
publish_base="${publish_base%/}"

echo "==> Validating generated metrics payloads"
for file in site/metrics.json site/commit-log.json site/metrics-summary.json; do
  test -f "$file" || { echo "missing $file"; exit 1; }
done

python3 - <<'PY'
import json, sys

full = json.load(open("site/metrics.json", encoding="utf-8"))
summary = json.load(open("site/metrics-summary.json", encoding="utf-8"))
commits = json.load(open("site/commit-log.json", encoding="utf-8"))

if full.get("schema_version") != 3:
    sys.exit(f"unexpected schema_version {full.get('schema_version')}")
if full.get("warnings"):
    sys.exit(f"payload carries warnings: {full['warnings']}")
if summary.get("generated_at") != full.get("generated_at"):
    sys.exit("metrics-summary.json generated_at does not match metrics.json")
if not isinstance(commits, list) or len(commits) != len(full.get("commit_log", [])):
    sys.exit("commit-log.json length does not match metrics.json commit_log")

print(
    f"    schema {full['schema_version']} | {full['repo_count']} repos | "
    f"{len(commits)} commits | generated {full['generated_at']}"
)
PY

if [ "$dry_run" -eq 1 ]; then
  echo "==> Dry run complete. Nothing was uploaded to R2."
  exit 0
fi

# Upload metrics-summary.json LAST because the dashboard and Worker treat its
# generated_at timestamp as the authoritative freshness version for commit-log.json.
if [ -n "${METRICS_PUBLISH_TOKEN:-}" ]; then
  for name in metrics.json commit-log.json metrics-summary.json; do
    echo "==> Publishing ${name} via ${publish_base}/api/metrics/${name}"
    curl --fail-with-body -sS -X PUT \
      -H "Authorization: Bearer ${METRICS_PUBLISH_TOKEN}" \
      -H "Content-Type: application/json; charset=utf-8" \
      --data-binary "@site/${name}" \
      "${publish_base}/api/metrics/${name}"
    echo ""
  done
  echo "==> Metrics published to R2 via Worker endpoint."
else
  for name in metrics.json commit-log.json metrics-summary.json; do
    echo "==> Uploading ${name} to R2 bucket ${bucket}"
    npx --yes wrangler@4 r2 object put "${bucket}/${name}" \
      --file "site/${name}" \
      --content-type "application/json; charset=utf-8" \
      --remote
  done
  echo "==> Metrics uploaded to R2 bucket ${bucket}."
fi
