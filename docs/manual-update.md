# Manual Engineering Pulse update

The OneVisa Engineering Pulse has no scheduled refresh. Update it only when Beto explicitly requests a refresh.

Production URL: <https://engineering.onevisa.ai>

## What a manual update does

A complete update refreshes repository histories, regenerates the metrics payload, validates the dashboard, and publishes a new version to the existing Sites project behind the OneVisa Cloudflare-managed hostname.

The production project ID is stored in `.openai/hosting.json`. Always reuse it. Never create a second Sites project for this dashboard.

## 1. Prepare repository history

The default repository root is the parent of this repository. The configured checkouts are listed in `config/metrics.json`.

For repositories with remotes, fetch current remote history without resetting, cleaning, switching, or discarding any local work:

```bash
for repository in \
  ov-capture-frontend ov-capture-backend ov-admin ov-superadmin ov-cms \
  ov-translator ov-submitter ov-website2 ov-control-center ov-qa ov-pulse \
  claude-plugins ov-admin-schools onevisa-aws-cdk gtm-engine ov-advisor \
  ov-second-chance ov-cards ov-surya-worker; do
  git -C "../$repository" fetch --all --prune
done
```

`immi-scrapper` and `ov-agents` currently have no GitHub remotes. Their available local history is used as-is. If either receives a remote later, update `config/metrics.json`, this guide, and the manual GitHub workflow together.

## 2. Regenerate metrics

Run the collector from the repository root:

```bash
python3 scripts/metrics.py
```

Set `GITHUB_TOKEN` only when current GitHub language, pull-request, and issue metadata is required. Git history and commit drilldowns do not require the API.

Confirm the generated payload before publishing:

```bash
jq '{schema_version, generated_at, repo_count, commits: (.commit_log | length), warnings}' dashboard/public/metrics.json
```

Expected invariants:

- `schema_version` is `3`.
- `repo_count` is `21` while all configured checkouts are available.
- `warnings` is empty or every warning is understood before publishing.
- `commit_log` contains no author email, raw author name, or local-only indicator.

## 3. Validate the project

```bash
python3 -m unittest discover -s tests
python3 -m py_compile scripts/metrics.py
npm --prefix dashboard run lint
npm --prefix dashboard run build
git diff --check
```

Do not publish when a test, type check, lint check, or build fails.

## 4. Build and publish production (Cloudflare Workers)

This is the Codex-independent path. The dashboard runs as a Cloudflare Worker
with static assets. `wrangler.toml` holds the configuration and `sites/worker.js`
stays the request handler.

```bash
bash scripts/deploy-cloudflare.sh --dry-run       # build and validate only
bash scripts/deploy-cloudflare.sh                 # deploy Worker/UI only (preserves R2 metrics)
bash scripts/deploy-cloudflare.sh --publish-data  # deploy Worker/UI and publish local metrics to R2
bash scripts/upload-metrics-r2.sh                 # publish local metrics to R2 without redeploying code
```

Requirements:

- Authenticate against the Cloudflare account that **owns the `onevisa.ai` zone**.
  Run `npx wrangler login`, or export `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID`. Confirm with `npx wrangler whoami`.
- A token needs Workers Scripts:Edit and Workers R2 Storage:Edit on the account,
  plus Workers Routes:Edit and DNS:Edit on the `onevisa.ai` zone.
- When the logged-in account cannot see the zone, the deploy uploads the Worker
  but reports `Can't infer zone from route [code: 10082]` and leaves the public
  DNS record untouched.

Every deploy also publishes `https://engineering-pulse.<subdomain>.workers.dev`.
Check that URL before you trust the public hostname.

To roll back to the previous Worker version:

```bash
npx wrangler deployments list
npx wrangler rollback [VERSION_ID]
```

## 4b. Legacy path: OpenAI Sites

Build the root-hosted Cloudflare/Sites package:

```bash
bash scripts/build-sites.sh
```

Then use the `sites-hosting` workflow to update the existing project:

1. Read `.openai/hosting.json` and reuse its `project_id`.
2. Push the exact validated source snapshot to the existing Sites source repository.
3. Package `dist/` with the Sites `package-site.sh` helper.
4. Save one new site version using the pushed source SHA and archive.
5. Deploy that saved version to the existing public site.
6. Poll until the deployment succeeds.
7. Verify `https://engineering.onevisa.ai`, `/metrics.json`, and `/og.png` return successfully and that the live metrics schema is `3`.

Never expose or persist the temporary Sites source credential. Delete temporary source clones and archives after the deployment succeeds.

## 5. Restore the GitHub Pages build

`scripts/build-sites.sh` temporarily builds with a root URL. Restore the repository's normal `/repo-metrics/` build afterward:

```bash
npm --prefix dashboard run build
```

This keeps `site/index.html` compatible with the manual GitHub Pages workflow.

## Optional manual GitHub Pages publication

`.github/workflows/metrics.yml` has only a `workflow_dispatch` trigger. Running it from the GitHub Actions UI refreshes the GitHub Pages copy from organization-hosted repositories. It does not update `engineering.onevisa.ai`, and it cannot include `immi-scrapper` or `ov-agents` until those repositories have remotes.

## On-demand refresh button in the footer

The dashboard footer displays the last-updated timestamp alongside a compact refresh button that calls `POST /api/refresh` on `sites/worker.js` and polls `GET /api/refresh/status` until `.github/workflows/refresh-cloudflare.yml` regenerates metrics and uploads `metrics.json`, `commit-log.json`, and `metrics-summary.json` to the `engineering-pulse-data` Cloudflare R2 bucket, then reloads the fresh JSON in place. Because `sites/worker.js` serves metrics from R2 first (falling back to static assets only when R2 is empty), web refreshes persist across browser reloads and subsequent code deployments.

Required one-time secrets for the live refresh button:

1. **Cloudflare Worker secrets**:
   - `GITHUB_REFRESH_TOKEN` (`npx --yes wrangler@4 secret put GITHUB_REFRESH_TOKEN`): a fine-grained GitHub PAT with `Actions: Read and write` on `beto-ov/repo-metrics`.
   - `METRICS_PUBLISH_TOKEN` (`npx --yes wrangler@4 secret put METRICS_PUBLISH_TOKEN`): scoped bearer token shared with GitHub Actions to authenticate `PUT /api/metrics/{metrics.json,commit-log.json,metrics-summary.json}` writes into R2.
2. **GitHub repository secrets** on `beto-ov/repo-metrics`:
   - `GH_PAT`: read access to the configured `onevisa-ai` repositories.
   - `METRICS_PUBLISH_TOKEN`: matches the Worker secret above (preferred; least privilege — no account-wide Cloudflare API token required in CI).
   - `CLOUDFLARE_API_TOKEN` (optional fallback if `METRICS_PUBLISH_TOKEN` is unset): Cloudflare token with Workers R2 Storage:Edit.
   - `CLOUDFLARE_ACCOUNT_ID` (optional; defaults to `12f9ed5042ad1708f481b3e36c36c5cb`).

Note: GitHub Actions can only clone repositories with GitHub remotes (the 19 `onevisa-ai` repositories). Local-only repositories (`immi-scrapper` and `ov-agents`) require a local manual run via `python3 scripts/metrics.py` + `bash scripts/upload-metrics-r2.sh`.

## On-demand AI Work Digest (`/api/ai-summary`)

The FilterBar and Period Detail popup include an on-demand **AI summary** dialog that calls `POST /api/ai-summary` on `sites/worker.js` to synthesize high-level engineering topics (grouped by member or by topic, with one-level-down drilldown to deliverables and Git commits). Generated digests are persisted in the `engineering-pulse-data` R2 bucket (under `ai-summaries/v2/`, keyed by `generated_at` and filter scope) and mirrored in browser `localStorage`, so summaries survive page reloads and are shared across sessions until the underlying metrics refresh or **Regenerate** is clicked.

Provider configuration on the Cloudflare Worker:

1. **Primary (OpenAI):** set `OPENAI_API_KEY` as a Worker secret (`npx --yes wrangler@4 secret put OPENAI_API_KEY`). Model defaults to `OPENAI_SUMMARY_MODEL` in `wrangler.toml` (`gpt-6.1-terra`; can also be set to `gpt-6.2-sol` or `gpt-6-luna`).
2. **Fallback (Cloudflare Workers AI):** `[ai] binding = "AI"` in `wrangler.toml` automatically serves requests if `OPENAI_API_KEY` is unset or OpenAI fails transiently (model `WORKERS_AI_SUMMARY_MODEL`).
3. **Local dev:** export `OPENAI_API_KEY` before running `npm --prefix dashboard run dev`; the Vite dev middleware routes `/api/ai-summary` through `sites/worker.js` against `dashboard/public/*.json`.
