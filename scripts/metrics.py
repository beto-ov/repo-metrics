#!/usr/bin/env python3
"""Build schema-v3 engineering metrics from the checked-out git histories."""
from __future__ import annotations

import datetime as dt
import json
import math
import os
import re
import subprocess
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable

PROJECT_ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = PROJECT_ROOT / "config" / "metrics.json"
DEFAULT_OUTPUT = PROJECT_ROOT / "site" / "metrics.json"
COMMIT_TYPES = ("feature", "fix", "refactor", "test", "docs", "chore", "other")
NUMERIC_FIELDS = (
    "commits", "local_commits", "merge_commits", "prs", "reversals",
    "additions", "deletions",
    "updated_lines", "lines_added", "lines_deleted", "changed_lines", "files_changed",
)
SIZE_BUCKETS = ("small", "medium", "large", "xlarge")
LANGUAGE_BY_EXTENSION = {
    ".css": "CSS", ".go": "Go", ".html": "HTML", ".java": "Java",
    ".js": "JavaScript", ".jsx": "JavaScript", ".kt": "Kotlin", ".kts": "Kotlin",
    ".md": "Markdown", ".php": "PHP", ".py": "Python", ".rb": "Ruby",
    ".rs": "Rust", ".scss": "SCSS", ".sh": "Shell", ".sql": "SQL",
    ".svelte": "Svelte", ".swift": "Swift", ".ts": "TypeScript", ".tsx": "TypeScript",
    ".vue": "Vue", ".yml": "YAML", ".yaml": "YAML",
}
LANGUAGE_BY_FILENAME = {"Dockerfile": "Dockerfile", "Makefile": "Makefile"}
IGNORED_LANGUAGE_FILES = {
    "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "poetry.lock", "Pipfile.lock",
}
IMPACT_CATEGORIES = ("engineering", "generated", "artifact", "reversal")
IMPACT_FIELDS = (
    "additions", "deletions", "updated_lines", "lines_added", "lines_deleted",
    "changed_lines", "files_changed",
)
REVERSAL_SUBJECT = re.compile(r'^(?:Revert|Reapply) "(.+)"$')
PR_MERGE_SUBJECT = re.compile(r"^Merge pull request #\d+")
PR_SQUASH_SUBJECT = re.compile(r"\(#\d+\)$")


def is_pull_request_subject(subject: str) -> bool:
    """Return True when a commit subject represents a merged GitHub pull request."""
    text = subject.strip()
    return bool(PR_MERGE_SUBJECT.match(text) or PR_SQUASH_SUBJECT.search(text))


def size_bucket_for_lines(changed_lines: int) -> str:
    """Classify a commit's changed-line footprint into a coarse batch-size bucket."""
    if changed_lines < 50:
        return "small"
    if changed_lines < 250:
        return "medium"
    if changed_lines < 1000:
        return "large"
    return "xlarge"


def commit_contribution(changed_lines: int) -> float:
    """Mirror dashboard contribution scoring: 1 + sqrt(max(0, changed_lines))."""
    return 1.0 + math.sqrt(max(0, changed_lines))


def slug(value: str) -> str:
    result = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return result or "unknown"


def load_config(path: Path = CONFIG_PATH) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def normalize_identity(
    author_name: str,
    author_email: str,
    config: dict[str, Any],
) -> dict[str, str]:
    """Return a safe public identity; config aliases may contain private emails."""
    needle = {author_name.strip().lower(), author_email.strip().lower()}
    for person in config.get("people", []):
        aliases = {str(item).strip().lower() for item in person.get("aliases", [])}
        if needle & aliases:
            return {
                key: person.get(key, "")
                for key in ("id", "name", "login", "avatar_url", "kind")
            }
    candidate = " ".join(needle)
    automation_patterns = config.get("automation", {}).get("patterns", [])
    if any(word.lower() in candidate for word in automation_patterns):
        automation = config.get("automation", {})
        return {
            "id": automation.get("id", "automation"),
            "name": automation.get("name", "Automation"),
            "login": automation.get("login", "automation"),
            "avatar_url": "",
            "kind": "automation",
        }
    return {
        "id": slug(author_name),
        "name": author_name.strip() or "Unknown",
        "login": slug(author_name),
        "avatar_url": "",
        "kind": "human",
    }


def classify_subject(subject: str) -> str:
    match = re.match(r"^([a-z]+)(?:\([^)]*\))?!?:", subject.strip(), re.I)
    name = match.group(1).lower() if match else ""
    aliases = {
        "feat": "feature", "feature": "feature", "fix": "fix", "bugfix": "fix",
        "refactor": "refactor", "test": "test", "tests": "test", "docs": "docs",
        "doc": "docs", "chore": "chore", "build": "chore", "ci": "chore",
    }
    return aliases.get(name, "other")


def line_metrics(additions: int, deletions: int) -> dict[str, int]:
    updated = min(additions, deletions)
    return {
        "additions": additions,
        "deletions": deletions,
        "updated_lines": updated,
        "lines_added": additions - updated,
        "lines_deleted": deletions - updated,
        "changed_lines": additions + deletions,
    }


def empty_impact() -> dict[str, dict[str, int]]:
    return {category: {field: 0 for field in IMPACT_FIELDS} for category in IMPACT_CATEGORIES}


def classify_path(path: str | Path) -> str:
    """Classify a changed path by its likely engineering impact."""
    value = str(path).replace("\\", "/")
    lower = value.lower()
    parts = [part.lower() for part in Path(value).parts]
    name = parts[-1] if parts else ""
    artifact_directories = {
        ".node-local", "coverage", "coverage-api", "temp-coverage", "htmlcov",
        ".nyc_output", ".playwright-mcp", "playwright-report", "test-results",
        ".claude-flow", "backups", "migration_backups", "uat_chunks",
    }
    if (
        any(part in artifact_directories for part in parts)
        or any(parts[index:index + 2] == [".serena", "cache"] for index in range(len(parts) - 1))
        or any(parts[index:index + 3] == ["tests", "load", "results"] for index in range(len(parts) - 2))
        or name in {"service-account.json", "coverage.json", "output.txt", ".env copy"}
        or name == ".env" or (name.startswith(".env.") and name != ".env.example")
        or name.startswith("_env.")
        or lower.endswith((".dump", ".dump.gz", ".backup", ".bak", ".log", ".pkl"))
    ):
        return "artifact"
    if (
        name in {filename.lower() for filename in IGNORED_LANGUAGE_FILES}
        or "generated" in parts
        or name in {"openapi.json", "openapi.yaml", "openapi.yml"}
        or lower.endswith((".gen.ts", ".gen.tsx", "_generated.py"))
    ):
        return "generated"
    return "engineering"


def add_impact_file(impact: dict[str, dict[str, int]], category: str, additions: int, deletions: int) -> None:
    impact[category]["additions"] += additions
    impact[category]["deletions"] += deletions
    impact[category]["changed_lines"] += additions + deletions
    impact[category]["files_changed"] += 1


def finalize_impact(impact: dict[str, dict[str, int]]) -> None:
    """Calculate mutually exclusive line metrics once per commit and category."""
    for category in IMPACT_CATEGORIES:
        metric = line_metrics(
            impact[category]["additions"], impact[category]["deletions"],
        )
        for field in ("updated_lines", "lines_added", "lines_deleted", "changed_lines"):
            impact[category][field] = metric[field]


def impact_for_commit(commit: dict[str, Any]) -> dict[str, dict[str, int]]:
    """Return parsed impact, retaining compatibility for callers with raw commits."""
    if "impact" in commit:
        return commit["impact"]
    impact = empty_impact()
    add_impact_file(
        impact, "engineering", commit["additions"], commit["deletions"],
    )
    impact["engineering"]["files_changed"] = commit["files_changed"]
    finalize_impact(impact)
    return impact


def public_commit_impact(commit: dict[str, Any]) -> dict[str, dict[str, int]]:
    """Keep drilldown impact useful without repeating every aggregate field."""
    impact = impact_for_commit(commit)
    return {
        "engineering": dict(impact["engineering"]),
        **{
            category: {"changed_lines": impact[category]["changed_lines"]}
            for category in ("generated", "artifact", "reversal")
        },
    }


def mark_reversals(commits: Iterable[dict[str, Any]]) -> None:
    """Annotate explicit reversals and pair Reverts with their prior subject match."""
    ordered = sorted(
        commits,
        key=lambda commit: (dt.datetime.fromisoformat(commit["timestamp"]), commit["sha"]),
    )
    for commit in ordered:
        commit["reversal"] = False
        commit["reversal_pair_sha"] = ""
    for index, commit in enumerate(ordered):
        match = REVERSAL_SUBJECT.match(commit["subject"])
        if not match:
            continue
        commit["reversal"] = True
        if commit["subject"].startswith("Revert "):
            target = next(
                (
                    candidate for candidate in reversed(ordered[:index])
                    if candidate["subject"] == match.group(1)
                    and not candidate["reversal_pair_sha"]
                ),
                None,
            )
            if target is not None:
                commit["reversal_pair_sha"] = target["sha"]
                target["reversal"] = True
                target["reversal_pair_sha"] = commit["sha"]
    for commit in ordered:
        if not commit["reversal"]:
            continue
        impact = impact_for_commit(commit)
        engineering = impact["engineering"]
        reversal = impact["reversal"]
        for field in IMPACT_FIELDS:
            reversal[field] += engineering[field]
            engineering[field] = 0


def public_commit_record(
    commit: dict[str, Any],
    repo_id: str,
    config: dict[str, Any],
) -> dict[str, Any]:
    """Return the privacy-safe, commit-level record used for dashboard drilldowns."""
    timestamp = commit["timestamp"]
    return {
        "sha": commit["sha"],
        "timestamp": timestamp,
        "date": timestamp[:10],
        "hour": int(timestamp[11:13]),
        "repo": repo_id,
        "person": normalize_identity(
            commit["author_name"], commit["author_email"], config,
        )["id"],
        "subject": commit["subject"],
        "type": classify_subject(commit["subject"]),
        "merge": len(commit["parents"]) > 1,
        "pr": is_pull_request_subject(commit["subject"]),
        **line_metrics(commit["additions"], commit["deletions"]),
        "files_changed": commit["files_changed"],
        "impact": public_commit_impact(commit),
        "reversal": commit.get("reversal", False),
        "reversal_pair_sha": commit.get("reversal_pair_sha", ""),
    }


def parse_git_log(text: str, local_only: set[str]) -> list[dict[str, Any]]:
    """Parse `git log --numstat` text using a control-character commit header."""
    commits: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    # str.splitlines treats the record separator used by git's format as a newline.
    for line in text.split("\n"):
        if line.startswith("\x1e"):
            if current is not None:
                finalize_impact(current["impact"])
                commits.append(current)
            parts = line[1:].split("\x1f")
            if len(parts) != 6:
                raise ValueError("unexpected git log header")
            sha, timestamp, name, email, parents, subject = parts
            current = {
                "sha": sha,
                "timestamp": timestamp,
                "author_name": name,
                "author_email": email,
                "parents": parents.split() if parents else [],
                "subject": subject,
                "additions": 0,
                "deletions": 0,
                "files_changed": 0,
                "local_only": sha in local_only,
                "impact": empty_impact(),
                "reversal": False,
                "reversal_pair_sha": "",
            }
        elif current is not None and "\t" in line:
            additions, deletions, _filename = line.split("\t", 2)
            if additions.isdigit() and deletions.isdigit():
                additions_value = int(additions)
                deletions_value = int(deletions)
                current["additions"] += additions_value
                current["deletions"] += deletions_value
                add_impact_file(
                    current["impact"], classify_path(_filename), additions_value, deletions_value,
                )
            else:
                add_impact_file(current["impact"], classify_path(_filename), 0, 0)
            current["files_changed"] += 1
    if current is not None:
        finalize_impact(current["impact"])
        commits.append(current)
    mark_reversals(commits)
    return commits


def empty_metrics() -> dict[str, Any]:
    return {
        **{field: 0 for field in NUMERIC_FIELDS},
        "contributions_engineering": 0.0,
        "contributions_raw": 0.0,
        "size_buckets": {bucket: 0 for bucket in SIZE_BUCKETS},
        "size_buckets_raw": {bucket: 0 for bucket in SIZE_BUCKETS},
        "commit_types": {kind: 0 for kind in COMMIT_TYPES},
        "impact": empty_impact(),
    }


def aggregate_commits(
    commits: Iterable[dict[str, Any]],
    repo_id: str,
    config: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]], dict[str, Any]]:
    commits = list(commits)
    rows: dict[tuple[str, str, str], dict[str, Any]] = {}
    people: dict[str, dict[str, Any]] = {}
    totals = empty_metrics()
    for commit in commits:
        person = normalize_identity(commit["author_name"], commit["author_email"], config)
        date = commit["timestamp"][:10]
        key = (date, repo_id, person["id"])
        row = rows.setdefault(
            key,
            {"date": date, "repo": repo_id, "person": person["id"], **empty_metrics()},
        )
        metric = line_metrics(commit["additions"], commit["deletions"])
        impact = impact_for_commit(commit)
        is_merge = len(commit["parents"]) > 1
        is_pr = is_pull_request_subject(commit["subject"])
        is_reversal = bool(commit.get("reversal", False))
        eng_lines = impact["engineering"]["changed_lines"]
        raw_lines = metric["changed_lines"]
        eng_score = commit_contribution(eng_lines)
        raw_score = commit_contribution(raw_lines)
        eng_bucket = size_bucket_for_lines(eng_lines)
        raw_bucket = size_bucket_for_lines(raw_lines)
        for target in (row, totals):
            target["commits"] += 1
            target["local_commits"] += int(commit["local_only"])
            target["merge_commits"] += int(is_merge)
            target["prs"] += int(is_pr)
            target["reversals"] += int(is_reversal)
            target["contributions_engineering"] += eng_score
            target["contributions_raw"] += raw_score
            target["size_buckets"][eng_bucket] += 1
            target["size_buckets_raw"][raw_bucket] += 1
            target["files_changed"] += commit["files_changed"]
            for field, value in metric.items():
                target[field] += value
            for category in IMPACT_CATEGORIES:
                for field in IMPACT_FIELDS:
                    target["impact"][category][field] += impact[category][field]
            target["commit_types"][classify_subject(commit["subject"])] += 1
        public = people.setdefault(
            person["id"],
            {**person, "commits": 0, "local_commits": 0},
        )
        public["commits"] += 1
        public["local_commits"] += int(commit["local_only"])
    for target in (*rows.values(), totals):
        target["contributions_engineering"] = round(target["contributions_engineering"], 4)
        target["contributions_raw"] = round(target["contributions_raw"], 4)
    totals["active_days"] = len({commit["timestamp"][:10] for commit in commits})
    ordered_rows = sorted(
        rows.values(),
        key=lambda row: (row["date"], row["repo"], row["person"]),
    )
    return ordered_rows, people, totals


def git(repo: Path, *args: str, check: bool = True, input_text: str | None = None) -> str:
    completed = subprocess.run(
        ["git", "-C", str(repo), *args],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        input=input_text,
        check=False,
    )
    if check and completed.returncode:
        raise RuntimeError(completed.stderr.strip() or f"git {' '.join(args)} failed")
    return completed.stdout


def first_existing_ref(repo: Path, refs: Iterable[str]) -> str | None:
    for ref in refs:
        if ref and git(repo, "rev-parse", "--verify", "--quiet", ref, check=False).strip():
            return ref
    return None


def collect_repo_commits(repo: Path) -> tuple[str, list[dict[str, Any]]]:
    origin_head = git(
        repo, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD", check=False,
    ).strip()
    default_ref = first_existing_ref(
        repo,
        [origin_head, "refs/remotes/origin/main", "main", "refs/remotes/origin/master", "master"],
    )
    if not default_ref:
        raise RuntimeError("no supported default branch ref found")
    local_only = set(git(repo, "rev-list", "--branches", "--not", "--remotes").split())
    selected = set(git(repo, "rev-list", default_ref).split()) | local_only
    header = "%x1e%H%x1f%aI%x1f%an%x1f%ae%x1f%P%x1f%s"
    log_output = git(
        repo,
        "log",
        "--stdin",
        "--no-walk",
        f"--format={header}",
        "--numstat",
        input_text="\n".join(sorted(selected)) + "\n",
    )
    commits = parse_git_log(log_output, local_only)
    deduplicated = list({commit["sha"]: commit for commit in commits}.values())
    return default_ref, deduplicated


def api_get(url: str, token: str) -> tuple[Any, dict[str, str]] | None:
    if not token:
        return None
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            return json.loads(response.read().decode("utf-8")), dict(response.headers.items())
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, json.JSONDecodeError):
        return None


def api_count(owner: str, name: str, endpoint: str, state: str, token: str) -> int | None:
    if endpoint == "issues":
        response = api_get(
            f"https://api.github.com/search/issues?q=repo:{owner}/{name}+is:issue+is:{state}",
            token,
        )
        return response[0].get("total_count") if response and isinstance(response[0], dict) else None
    response = api_get(
        f"https://api.github.com/repos/{owner}/{name}/{endpoint}?state={state}&per_page=1",
        token,
    )
    if not response:
        return None
    body, headers = response
    match = re.search(r"[?&]page=(\d+)>;\s*rel=\"last\"", headers.get("Link", ""))
    return int(match.group(1)) if match else len(body)


def optional_metadata(
    owner: str,
    name: str,
    token: str,
) -> tuple[dict[str, int], dict[str, int], dict[str, int]]:
    response = api_get(f"https://api.github.com/repos/{owner}/{name}/languages", token)
    languages = response[0] if response and isinstance(response[0], dict) else {}
    prs = {
        state: api_count(owner, name, "pulls", state, token)
        for state in ("open", "closed")
    }
    issues = {
        state: api_count(owner, name, "issues", state, token)
        for state in ("open", "closed")
    }
    return (
        languages,
        {key: value for key, value in prs.items() if value is not None},
        {key: value for key, value in issues.items() if value is not None},
    )


def language_for_path(path: Path) -> str | None:
    """Return a small, deterministic language classification for a tracked file."""
    if path.name in IGNORED_LANGUAGE_FILES:
        return None
    return LANGUAGE_BY_FILENAME.get(path.name) or LANGUAGE_BY_EXTENSION.get(path.suffix.lower())


def local_languages(repo: Path) -> dict[str, int]:
    """Estimate the current codebase language footprint from tracked file bytes."""
    totals: dict[str, int] = defaultdict(int)
    for relative in git(repo, "ls-files", "-z").split("\0"):
        if not relative:
            continue
        relative_path = Path(relative)
        language = language_for_path(relative_path)
        if not language:
            continue
        try:
            totals[language] += (repo / relative_path).stat().st_size
        except OSError:
            continue
    return dict(sorted(totals.items(), key=lambda pair: pair[1], reverse=True))


def merge_totals(target: dict[str, Any], source: dict[str, Any]) -> None:
    for field in NUMERIC_FIELDS:
        target[field] += source[field]
    target["contributions_engineering"] = round(
        target["contributions_engineering"] + source["contributions_engineering"], 4,
    )
    target["contributions_raw"] = round(
        target["contributions_raw"] + source["contributions_raw"], 4,
    )
    for bucket in SIZE_BUCKETS:
        target["size_buckets"][bucket] += source["size_buckets"][bucket]
        target["size_buckets_raw"][bucket] += source["size_buckets_raw"][bucket]
    for kind in COMMIT_TYPES:
        target["commit_types"][kind] += source["commit_types"][kind]
    for category in IMPACT_CATEGORIES:
        for field in IMPACT_FIELDS:
            target["impact"][category][field] += source["impact"][category][field]


def main() -> None:
    config = load_config()
    root = Path(os.environ.get("METRICS_REPOS_ROOT", PROJECT_ROOT.parent)).resolve()
    output_env = os.environ.get("METRICS_OUTPUT")
    output = Path(output_env).expanduser().resolve() if output_env else DEFAULT_OUTPUT
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    activity: list[dict[str, Any]] = []
    commit_log: list[dict[str, Any]] = []
    people: dict[str, dict[str, Any]] = {}
    repos: dict[str, Any] = {}
    warnings: list[str] = []
    aggregate = empty_metrics()
    languages_total: dict[str, int] = defaultdict(int)
    prs_total: dict[str, int] = defaultdict(int)
    issues_total: dict[str, int] = defaultdict(int)
    found = 0

    for repo_config in config["repositories"]:
        repo_id = repo_config["id"]
        directory = root / repo_config.get("directory", repo_id)
        if not directory.is_dir() or not (directory / ".git").exists():
            if not repo_config.get("local_repository"):
                warnings.append(f"{repo_id}: configured repository directory not found")
            continue
        found += 1
        try:
            default_ref, commits = collect_repo_commits(directory)
        except RuntimeError as error:
            warnings.append(f"{repo_id}: {error}")
            continue

        rows, repo_people, totals = aggregate_commits(commits, repo_id, config)
        activity.extend(rows)
        commit_log.extend(public_commit_record(commit, repo_id, config) for commit in commits)
        merge_totals(aggregate, totals)
        for person_id, person in repo_people.items():
            existing = people.setdefault(
                person_id,
                {**person, "commits": 0, "local_commits": 0},
            )
            existing["commits"] += person["commits"]
            existing["local_commits"] += person["local_commits"]

        owner = repo_config.get("github_owner", config["owner"])
        github_name = repo_config.get("github_name", repo_id)
        if owner:
            languages, pr_counts, issue_counts = optional_metadata(owner, github_name, token)
        else:
            languages, pr_counts, issue_counts = {}, {}, {}
        if not languages:
            languages = local_languages(directory)
        for key, value in languages.items():
            languages_total[key] += value
        for key, value in pr_counts.items():
            prs_total[key] += value
        for key, value in issue_counts.items():
            issues_total[key] += value
        repos[repo_id] = {
            "display_name": repo_config["display_name"],
            "github": {
                "owner": owner,
                "name": github_name,
                "historical_owners": repo_config["historical_owners"],
            },
            "default_ref": default_ref,
            "totals": totals,
            "languages": languages,
            "pr_counts": pr_counts,
            "issue_counts": issue_counts,
            "warnings": [],
        }

    if not found:
        raise SystemExit(f"ERROR: no configured repositories found below {root}")
    aggregate["active_days"] = len({row["date"] for row in activity})
    aggregate_payload: dict[str, Any] = {
        "totals": aggregate,
        "languages": dict(sorted(languages_total.items(), key=lambda pair: pair[1], reverse=True)),
    }
    if prs_total:
        aggregate_payload["pr_counts"] = dict(prs_total)
    if issues_total:
        aggregate_payload["issue_counts"] = dict(issues_total)
    dates = [row["date"] for row in activity]
    ordered_commit_log = sorted(
        commit_log, key=lambda commit: (commit["timestamp"], commit["repo"], commit["sha"]),
    )
    payload = {
        "schema_version": 3,
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "owner": config["owner"],
        "repo_count": len(repos),
        "data_range": {
            "earliest_date": min(dates) if dates else None,
            "latest_date": max(dates) if dates else None,
        },
        "data_source": (
            "local git history; optional GitHub API metadata"
            if token else "local git history"
        ),
        "line_metric_note": (
            "updated_lines is estimated per commit as min(additions, deletions); "
            "remaining additions/deletions are lines_added/lines_deleted."
        ),
        "people": sorted(
            people.values(), key=lambda item: (-item["commits"], item["id"]),
        ),
        "activity": sorted(
            activity, key=lambda row: (row["date"], row["repo"], row["person"]),
        ),
        "commit_log": ordered_commit_log,
        "commit_log_count": len(ordered_commit_log),
        "aggregate": aggregate_payload,
        "repos": repos,
        "warnings": warnings,
    }
    summary_payload = {**payload, "commit_log": []}
    serialized = json.dumps(payload, separators=(",", ":")) + "\n"
    serialized_summary = json.dumps(summary_payload, separators=(",", ":")) + "\n"
    serialized_commits = json.dumps(ordered_commit_log, separators=(",", ":")) + "\n"

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(serialized, encoding="utf-8")
    (output.parent / "metrics-summary.json").write_text(serialized_summary, encoding="utf-8")
    (output.parent / "commit-log.json").write_text(serialized_commits, encoding="utf-8")
    if not output_env:
        mirror_dir = PROJECT_ROOT / "dashboard" / "public"
        mirror_dir.mkdir(parents=True, exist_ok=True)
        (mirror_dir / "metrics.json").write_text(serialized, encoding="utf-8")
        (mirror_dir / "metrics-summary.json").write_text(serialized_summary, encoding="utf-8")
        (mirror_dir / "commit-log.json").write_text(serialized_commits, encoding="utf-8")
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
