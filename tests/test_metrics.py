import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("metrics", ROOT / "scripts" / "metrics.py")
metrics = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(metrics)
CONFIG = json.loads((ROOT / "config" / "metrics.json").read_text())


class MetricsTests(unittest.TestCase):
    def test_github_workflow_is_manual_only(self):
        workflow = (ROOT / ".github" / "workflows" / "metrics.yml").read_text(encoding="utf-8")
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotIn("schedule:", workflow)

    def test_all_configured_repositories_are_unique(self):
        repository_ids = [repository["id"] for repository in CONFIG["repositories"]]
        self.assertEqual(21, len(repository_ids))
        self.assertEqual(21, len(set(repository_ids)))
        self.assertTrue({
            "ov-submitter", "ov-website2", "claude-plugins", "immi-scrapper", "ov-agents",
            "ov-admin-schools", "onevisa-aws-cdk", "gtm-engine", "ov-advisor",
            "ov-second-chance", "ov-cards", "ov-surya-worker",
        }.issubset(repository_ids))

    def test_beto_aliases_normalize_to_one_person(self):
        for name, email in (("Alberto", "alberto@example.test"), ("Alberto Alcaraz", "beto@example.test"),
                            ("KurtKobalt", "kurt-kobalt@example.test"),
                            ("Alberto (aider)", "unknown@example.test")):
            self.assertEqual("beto", metrics.normalize_identity(name, email, CONFIG)["id"])

    def test_bots_are_grouped_as_automation(self):
        person = metrics.normalize_identity("github-actions[bot]", "41898282+github-actions[bot]@users.noreply.github.com", CONFIG)
        self.assertEqual({"id": "automation", "name": "Automation", "login": "automation", "avatar_url": "", "kind": "automation"}, person)

    def test_classifies_conventional_subjects(self):
        self.assertEqual("feature", metrics.classify_subject("feat(ui): add filters"))
        self.assertEqual("fix", metrics.classify_subject("fix!: resolve race"))
        self.assertEqual("refactor", metrics.classify_subject("refactor: simplify"))
        self.assertEqual("other", metrics.classify_subject("Ship it"))

    def test_line_metrics_separates_estimated_updates(self):
        self.assertEqual({"additions": 8, "deletions": 3, "updated_lines": 3, "lines_added": 5,
                          "lines_deleted": 0, "changed_lines": 11}, metrics.line_metrics(8, 3))

    def test_public_commit_record_is_private_safe_and_preserves_local_time(self):
        commit = {
            "sha": "abc123",
            "timestamp": "2026-01-02T23:15:00+08:00",
            "author_name": "Alberto",
            "author_email": "alberto@example.test",
            "parents": ["parent-a", "parent-b"],
            "subject": "fix(api): retain offset",
            "additions": 8,
            "deletions": 3,
            "files_changed": 2,
            "local_only": True,
            "impact": {
                "engineering": {"additions": 8, "deletions": 3, "updated_lines": 3, "lines_added": 5, "lines_deleted": 0, "changed_lines": 11, "files_changed": 2},
                "generated": {field: 0 for field in metrics.IMPACT_FIELDS},
                "artifact": {field: 0 for field in metrics.IMPACT_FIELDS},
                "reversal": {field: 0 for field in metrics.IMPACT_FIELDS},
            },
            "reversal": False,
            "reversal_pair_sha": "",
        }

        record = metrics.public_commit_record(commit, "ov-admin", CONFIG)

        self.assertEqual("abc123", record["sha"])
        self.assertEqual("2026-01-02T23:15:00+08:00", record["timestamp"])
        self.assertEqual("2026-01-02", record["date"])
        self.assertEqual(23, record["hour"])
        self.assertEqual("ov-admin", record["repo"])
        self.assertEqual("beto", record["person"])
        self.assertEqual("fix", record["type"])
        self.assertTrue(record["merge"])
        self.assertEqual(
            {"additions": 8, "deletions": 3, "updated_lines": 3, "lines_added": 5,
             "lines_deleted": 0, "changed_lines": 11, "files_changed": 2},
            {key: record[key] for key in ("additions", "deletions", "updated_lines", "lines_added",
                                           "lines_deleted", "changed_lines", "files_changed")},
        )
        self.assertNotIn("author_name", record)
        self.assertNotIn("author_email", record)
        self.assertNotIn("local_only", record)
        self.assertNotIn("local-only", record)
        self.assertFalse(record["reversal"])
        self.assertEqual("", record["reversal_pair_sha"])
        self.assertEqual(8, record["impact"]["engineering"]["additions"])
        self.assertEqual(
            {"changed_lines": 0},
            record["impact"]["generated"],
        )

    def test_parse_and_aggregate_local_and_merge_commits(self):
        log = (
            "\x1eaaa\x1f2026-01-02T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fparent\x1ffeat: one\n"
            "4\t1\tsrc/a.py\n"
            "\x1ebbb\x1f2026-01-02T12:00:00+00:00\x1fgithub-actions[bot]\x1fx@users.noreply.github.com\x1fp1 p2\x1fchore: merge\n"
        )
        commits = metrics.parse_git_log(log, {"aaa"})
        self.assertEqual(2, len(commits))
        self.assertTrue(commits[0]["local_only"])
        self.assertEqual(0, commits[1]["additions"])
        rows, people, totals = metrics.aggregate_commits(commits, "ov-admin", CONFIG)
        self.assertEqual(2, totals["commits"])
        self.assertEqual(1, totals["local_commits"])
        self.assertEqual(1, totals["merge_commits"])
        self.assertEqual(1, totals["updated_lines"])
        self.assertEqual(3, totals["lines_added"])
        self.assertEqual(0, totals["lines_deleted"])
        self.assertEqual(1, totals["files_changed"])
        self.assertEqual(1, totals["commit_types"]["feature"])
        self.assertEqual(1, totals["commit_types"]["chore"])
        self.assertEqual(1, people["beto"]["local_commits"])
        self.assertEqual(2, len(rows))

    def test_classifies_representative_impact_paths(self):
        cases = {
            "src/app.py": "engineering",
            "package-lock.json": "generated",
            "Pipfile.lock": "generated",
            "api/generated/client.ts": "generated",
            "schema/openapi.yaml": "generated",
            "web/widget.gen.tsx": "generated",
            "server/models_generated.py": "generated",
            ".node-local/cache.db": "artifact",
            "coverage-api/index.html": "artifact",
            "tests/load/results/run.log": "artifact",
            ".serena/cache/symbols.pkl": "artifact",
            ".serena/project.yml": "engineering",
            "secrets/.env": "artifact",
            ".env.example": "engineering",
            "db/prod.dump.gz": "artifact",
        }
        for path, expected in cases.items():
            with self.subTest(path=path):
                self.assertEqual(expected, metrics.classify_path(path))

    def test_artifacts_take_precedence_over_generated_paths(self):
        self.assertEqual("artifact", metrics.classify_path("coverage/generated/openapi.json"))

    def test_category_updates_are_estimated_after_category_totals(self):
        log = (
            "\x1eabc\x1f2026-01-02T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1ffeat: impact\n"
            "4\t0\tsrc/added.py\n"
            "0\t3\tsrc/deleted.py\n"
        )
        engineering = metrics.parse_git_log(log, set())[0]["impact"]["engineering"]
        self.assertEqual(3, engineering["updated_lines"])
        self.assertEqual(1, engineering["lines_added"])

    def test_impact_categories_conserve_numstat_metrics(self):
        log = (
            "\x1eabc\x1f2026-01-02T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1ffeat: impact\n"
            "4\t1\tsrc/a.py\n"
            "3\t3\tapi/generated/client.ts\n"
            "2\t0\tcoverage/generated/openapi.json\n"
        )
        commit = metrics.parse_git_log(log, set())[0]
        for field in ("additions", "deletions", "changed_lines", "files_changed"):
            expected = (
                metrics.line_metrics(commit["additions"], commit["deletions"])[field]
                if field == "changed_lines" else commit[field]
            )
            self.assertEqual(
                expected,
                sum(commit["impact"][category][field] for category in metrics.IMPACT_CATEGORIES),
            )
        self.assertEqual(1, commit["impact"]["generated"]["files_changed"])
        self.assertEqual(1, commit["impact"]["artifact"]["files_changed"])

    def test_revert_pairing_is_deterministic_when_log_is_shuffled(self):
        log = (
            "\x1erevert\x1f2026-01-03T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1fRevert \"feat: add thing\"\n"
            "2\t1\tsrc/a.py\n"
            "\x1eoriginal\x1f2026-01-02T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1ffeat: add thing\n"
            "5\t0\tsrc/a.py\n"
            "\x1ereapply\x1f2026-01-04T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1fReapply \"feat: add thing\"\n"
            "1\t0\tsrc/a.py\n"
        )
        commits = {commit["sha"]: commit for commit in metrics.parse_git_log(log, set())}
        self.assertEqual("revert", commits["original"]["reversal_pair_sha"])
        self.assertEqual("original", commits["revert"]["reversal_pair_sha"])
        self.assertTrue(commits["reapply"]["reversal"])
        self.assertEqual("", commits["reapply"]["reversal_pair_sha"])
        self.assertEqual(0, commits["original"]["impact"]["engineering"]["additions"])
        self.assertEqual(5, commits["original"]["impact"]["reversal"]["additions"])

    def test_revert_pairing_is_one_to_one(self):
        log = (
            "\x1eoriginal\x1f2026-01-01T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1ffeat: add thing\n"
            "1\t0\tsrc/a.py\n"
            "\x1efirst\x1f2026-01-02T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1fRevert \"feat: add thing\"\n"
            "1\t0\tsrc/a.py\n"
            "\x1esecond\x1f2026-01-03T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1fRevert \"feat: add thing\"\n"
            "1\t0\tsrc/a.py\n"
        )
        commits = {commit["sha"]: commit for commit in metrics.parse_git_log(log, set())}
        self.assertEqual("first", commits["original"]["reversal_pair_sha"])
        self.assertEqual("original", commits["first"]["reversal_pair_sha"])
        self.assertEqual("", commits["second"]["reversal_pair_sha"])

    def test_aggregate_impact_sums_match_raw_totals(self):
        log = (
            "\x1eabc\x1f2026-01-02T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1ffeat: impact\n"
            "4\t1\tsrc/a.py\n"
            "3\t3\tpackage-lock.json\n"
        )
        rows, _people, totals = metrics.aggregate_commits(metrics.parse_git_log(log, set()), "ov-admin", CONFIG)
        for target in (rows[0], totals):
            for field in ("additions", "deletions", "changed_lines", "files_changed"):
                raw = target[field]
                self.assertEqual(raw, sum(target["impact"][category][field] for category in metrics.IMPACT_CATEGORIES))

    def test_unknown_human_gets_stable_filterable_slug(self):
        person = metrics.normalize_identity("Pat Example", "pat@example.test", CONFIG)
        self.assertEqual("pat-example", person["id"])
        self.assertEqual("human", person["kind"])

    def test_language_classification_ignores_lockfiles(self):
        self.assertEqual("TypeScript", metrics.language_for_path(Path("src/App.tsx")))
        self.assertEqual("Dockerfile", metrics.language_for_path(Path("Dockerfile")))
        self.assertIsNone(metrics.language_for_path(Path("package-lock.json")))

    def test_detects_pull_request_subjects_and_size_buckets(self):
        self.assertTrue(metrics.is_pull_request_subject("Merge pull request #42 from onevisa-ai/feat"))
        self.assertTrue(metrics.is_pull_request_subject("feat(ui): add timeline (#123)"))
        self.assertFalse(metrics.is_pull_request_subject("Revert \"Merge pull request #42 from onevisa-ai/feat\""))
        self.assertFalse(metrics.is_pull_request_subject("fix: tweak copy"))
        self.assertEqual("small", metrics.size_bucket_for_lines(0))
        self.assertEqual("small", metrics.size_bucket_for_lines(49))
        self.assertEqual("medium", metrics.size_bucket_for_lines(50))
        self.assertEqual("large", metrics.size_bucket_for_lines(250))
        self.assertEqual("xlarge", metrics.size_bucket_for_lines(1000))

    def test_aggregates_prs_reversals_contributions_and_size_buckets(self):
        log = (
            "\x1epr1\x1f2026-01-02T10:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1ffeat: ship (#12)\n"
            "60\t10\tsrc/a.py\n"
            "\x1erev1\x1f2026-01-02T11:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp\x1fRevert \"feat: ship (#12)\"\n"
            "10\t60\tsrc/a.py\n"
            "\x1emerge1\x1f2026-01-02T12:00:00+00:00\x1fAlberto\x1falberto@example.test\x1fp1 p2\x1fMerge pull request #13 from onevisa-ai/fix\n"
            "4\t0\tsrc/b.py\n"
        )
        commits = metrics.parse_git_log(log, set())
        rows, _people, totals = metrics.aggregate_commits(commits, "ov-admin", CONFIG)
        self.assertEqual(2, totals["prs"])
        self.assertEqual(2, totals["reversals"])
        self.assertEqual(2, rows[0]["prs"])
        self.assertEqual(3, rows[0]["size_buckets"]["small"])
        self.assertEqual(2, rows[0]["size_buckets_raw"]["medium"])
        self.assertEqual(1, rows[0]["size_buckets_raw"]["small"])
        self.assertAlmostEqual(5.0, totals["contributions_engineering"], places=4)
        self.assertGreater(totals["contributions_raw"], totals["contributions_engineering"])
        record = metrics.public_commit_record(commits[0], "ov-admin", CONFIG)
        self.assertTrue(record["pr"])

    def test_collects_repository_without_a_remote(self):
        with tempfile.TemporaryDirectory() as directory:
            repository = Path(directory) / "local-repository"
            subprocess.run(["git", "init", "-b", "main", str(repository)], check=True, capture_output=True)
            (repository / "README.md").write_text("local history\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repository), "add", "README.md"], check=True, capture_output=True)
            subprocess.run(
                ["git", "-C", str(repository), "-c", "user.name=Test User", "-c", "user.email=test@example.test", "commit", "-m", "docs: start"],
                check=True,
                capture_output=True,
            )

            default_ref, commits = metrics.collect_repo_commits(repository)

            self.assertEqual("main", default_ref)
            self.assertEqual(1, len(commits))
            self.assertTrue(commits[0]["local_only"])


if __name__ == "__main__":
    unittest.main()
