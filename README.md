# OneVisa Engineering Pulse

An engineering activity dashboard spanning twenty-one configured OneVisa repositories:

- Capture Frontend (`ov-capture-frontend`)
- Capture Backend (`ov-capture-backend`)
- Admin (`ov-admin`)
- Superadmin (`ov-superadmin`)
- CMS (`ov-cms`)
- Translator (`ov-translator`)
- Submitter (`ov-submitter`)
- Website (`ov-website2`, hosted as `onevisa-ai/ov-website`)
- Control Center (`ov-control-center`)
- QA (`ov-qa`)
- Pulse (`ov-pulse`)
- Claude Plugins (`claude-plugins`)
- Admin Schools (`ov-admin-schools`)
- AWS Infrastructure (`onevisa-aws-cdk`)
- GTM Engine (`gtm-engine`)
- Advisor (`ov-advisor`)
- Second Chance (`ov-second-chance`)
- Cards (`ov-cards`)
- Surya OCR Worker (`ov-surya-worker`)
- IMMI Scrapper (`immi-scrapper`)
- Agents (`ov-agents`)

The dashboard provides a full-history GitHub-style contribution heatmap with contribution-point, commit, line, and binary active/idle views, person/repository/date filters, commit trends, added/updated/deleted line impact, and time-filtered comparisons by person or repository. Two clicks on the heatmap bound a period, the way a flight search takes an outbound and a return date. The period opens a popup that carries the same repository, person, and impact filters as the dashboard, so a range can be sliced without disturbing the page behind it, and shows where the effort went as a repository share donut. Charts plot every day and week in the selected range, so an idle stretch reads as a gap instead of being closed up. Comparisons can switch between weekly and accumulated commits or changed lines, and a separate 24-hour cadence chart shows when contributions happen across the current filters. It also includes repository and contributor rankings, work patterns, language composition, and data coverage indicators.

## Update policy

Updates are manual. There is no nightly refresh. Follow [the manual update runbook](docs/manual-update.md) when the metrics or production dashboard should be refreshed. The GitHub Actions workflow is retained only as an on-demand GitHub Pages publication and does not update `engineering.onevisa.ai`.

## How history is counted

For each configured repository, the collector reads every unique commit reachable from:

1. the canonical remote default branch; and
2. any local branch commit that is not reachable from any remote branch.

Commits are deduplicated by SHA. This preserves the full history through repository transfers from Beto-owned accounts to `onevisa-ai`, while keeping each product as one canonical repository. Contributor aliases are normalized through [config/metrics.json](config/metrics.json), including Beto's `KurtKobalt`, `beto-ov`, and earlier local Git display names.

Git reports additions and deletions, not exact line replacements. `updated_lines` is therefore an explicit estimate calculated per commit as `min(additions, deletions)`. The remaining additions and deletions are shown as newly added and removed lines.

## Reading the clock

Each commit timestamp carries the UTC offset its author recorded, so the 24-hour charts can be read two ways. **Author local** keeps every commit on its own clock, which shows each person's working rhythm but moves when someone travels. Choosing a team zone — Abu Dhabi, Spain, LatAm, Bali, or UTC — converts every commit to that one clock, which is what to use when comparing a distributed team on a shared axis. Conversion goes through the IANA zone database, so daylight saving is applied per commit rather than as a flat offset.

The clock choice affects the hour-of-day charts only. Day and week bucketing still follows the date recorded with the commit.

## Contribution points

Commit counts ignore the size of a change. Changed lines let one bulk commit dominate a quarter. The dashboard therefore leads with a single combined metric, **contribution points**, scored per commit:

```
points(commit) = 1 + sqrt(lines changed in that commit)
```

One point is the act of shipping; the square root is the size credit, damped so scale cannot run away. Against the current history the curve behaves like this:

| Commit size | Points |
| --- | --- |
| 0 lines (a merge) | 1.0 |
| 39 lines (median) | 7.2 |
| 572 lines (p90) | 24.9 |
| 4,353 lines (p99) | 67.0 |
| 83,169 lines (largest) | 289.4 |

Raw changed lines give the top 1% of commits 44% of the total. Contribution points give them 10%, so the score tracks sustained delivery instead of churn: a 6-commit day that dropped 106K vendored lines leaves the top-five days, and a 328-commit day leads.

Points follow the active impact mode, so engineering impact excludes generated files, artifacts, and reversals. Because the score is summed per commit, it is derived from the commit log in the dashboard rather than stored in the payload; the JSON schema is unchanged. The formula lives in [`dashboard/src/utils/contributions.ts`](dashboard/src/utils/contributions.ts) and is the only place to change it.

## Run locally

The default repository root is the parent directory of this project, matching the standard OV workspace layout.

```bash
python3 scripts/metrics.py
cd dashboard
npm ci
npm run dev
```

The collector writes `site/metrics.json`, `site/metrics-summary.json`, and `site/commit-log.json` (plus mirrors under `dashboard/public/`). A local run includes all twenty-one configured repositories and commits from their unpublished branches. The optional manual GitHub Actions run clones the nineteen repositories hosted by `onevisa-ai`. `immi-scrapper` and `ov-agents` currently have no GitHub remotes, so they are available only to local manual generation until remotes exist.

To use a different checkout root or output file:

```bash
METRICS_REPOS_ROOT=/path/to/repos python3 scripts/metrics.py
METRICS_OUTPUT=/tmp/metrics.json python3 scripts/metrics.py
```

Set `GITHUB_TOKEN` to enrich the generated data with current language, pull-request, and issue counts. Activity history itself comes from Git and does not need network access.

## Verification

```bash
python3 -m unittest discover -s tests
python3 -m py_compile scripts/metrics.py
cd dashboard
npm run build
npm run lint
```

For the Cloudflare/Sites production package, run `bash scripts/build-sites.sh`. This produces the root-hosted worker and static assets under `dist/`; the regular dashboard build keeps the `/repo-metrics/` base used by GitHub Pages.

The manual GitHub Pages workflow requires `GH_PAT` to read private repositories. It runs only when explicitly started from GitHub Actions.
