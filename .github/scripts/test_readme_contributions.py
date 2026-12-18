import email.message
import io
import time
import unittest
import urllib.error
from unittest.mock import patch
import xml.etree.ElementTree as ET

import readme_contributions as feed


def pr(number=1):
    return {"number": number, "title": "Fix & test",
            "html_url": f"https://github.com/upstream/project/pull/{number}",
            "repository_url": "https://api.github.com/repos/upstream/project",
            "pull_request": {"merged_at": "2026-11-22T03:23:42Z"},
            "merged_at": "2026-11-22T03:23:42Z"}


def commit(sha="a"*40, message="Fix\n\nCo-authored-by: Agent-Yan <352840372+Agent-Yan@users.noreply.github.com>", repo="upstream/project", fork=False, login=None):
    return {"sha": sha, "repository": {"full_name": repo, "fork": fork,
                                      "private": False},
            "html_url": f"https://github.com/{repo}/commit/{sha}",
            "author": {"login": login} if login else None,
            "commit": {"message": message,
                       "committer": {"date": "2026-11-22T03:23:40Z"}}}


class ContributionTests(unittest.TestCase):
    def test_exact_coauthor(self):
        self.assertTrue(feed.credited(commit()))
        self.assertTrue(feed.coauthored("Fix\n\nCo-Authored-By: agent <352840372+AGENT-YAN@users.noreply.github.com>\nSigned-off-by: A <a@example.org>"))
        self.assertFalse(feed.coauthored("Fix\n\nCo-authored-by: Agent-Yan <somebody@example.org>"))
        self.assertFalse(feed.coauthored("Fix\n\nCo-authored-by: Agent-Yan <352840372+Agent-Yan@users.noreply.github.com>\n\nExample only"))
        self.assertFalse(feed.credited(commit(message="Agent-Yan mentioned")))
        self.assertFalse(feed.credited(commit(message="Fix", login="Master-Norna")))
        self.assertFalse(feed.credited(commit(message="Fix\n\nCo-authored-by: Maintainer <263870076+Master-Norna@users.noreply.github.com>")))
        self.assertTrue(feed.credited(commit(message="Fix", login="Agent-Yan")))
        self.assertTrue(feed.credited(commit(login="unrelated-user")))
        self.assertTrue(feed.external("Master-Norna/another-project"))
        self.assertFalse(feed.external("yan-systems/YAN"))
        self.assertFalse(feed.external("MASTER-NORNA/TIANLAI"))
        self.assertIsNone(feed.pr_row(pr(), "Master-Norna/tianlai"))

    def test_collect_and_deduplicate(self):
        first = commit()
        standalone = commit(sha="b"*40, message="Direct commit", login="Agent-Yan")
        unrelated = commit(sha="c"*40, message="Mention Agent-Yan")
        fork = commit(sha="d"*40, fork=True)
        own = commit(sha="e"*40, repo="yan-systems/yan")
        maintainer_only = commit(sha="f"*40, message="Fix", login="Master-Norna")
        queries = []

        def search(kind, query, date_field):
            queries.append((kind, query))
            if kind == "issues":
                return [pr(1)]
            return [first, standalone, unrelated, fork, own, maintainer_only]

        def associated(repo, sha):
            if sha != first["sha"]:
                return []
            return [
                dict(pr(1), merge_commit_sha=sha),
                dict(pr(2), head={"sha": sha}),
                dict(pr(3), merge_commit_sha="f"*40, head={"sha": "0"*40}),
            ]

        with patch.object(feed, "search", side_effect=search), \
                patch.object(feed, "associated_pulls", side_effect=associated) as pulls:
            rows = feed.collect()
        self.assertEqual(pulls.call_count, 2)
        self.assertEqual([q for kind, q in queries if kind == "issues"],
                         ["author:Agent-Yan is:pr is:merged is:public" + feed.EXCLUDE_PROJECT])
        self.assertTrue(any("352840372+agent-yan@users.noreply.github.com" in q for _, q in queries))
        self.assertFalse(any("author:Master-Norna" in q for _, q in queries))
        self.assertFalse(any("-user:Master-Norna" in q for _, q in queries))
        self.assertEqual({feed.reference(p) for p in rows}, {"#1", "#2"})
        self.assertEqual(len(rows), 2)
        svg = feed.render_svg(rows)
        ET.fromstring(svg)
        self.assertNotIn("bbbbbbb", svg)
        self.assertIn("Fix &amp; test", svg)
        self.assertNotIn("bbbbbbb", feed.render_index(rows))

    def test_historical_manual_entries_without_automatic_attribution(self):
        item = pr(12)
        item["base"] = {"repo": {"full_name": "upstream/project", "private": False}}
        with patch.object(feed, "search", return_value=[]), patch.object(feed, "api", return_value=item):
            rows = feed.collect({"include": [item["html_url"]], "exclude": []})
        self.assertEqual([row["url"] for row in rows], [item["html_url"]])

    def test_manual_include_and_exclude(self):
        item = pr(2)
        item["base"] = {"repo": {"full_name": "upstream/project", "private": False}}
        found = {pr(1)["html_url"]: feed.pr_row(pr(1), "upstream/project")}
        overrides = {"include": [item["html_url"]], "exclude": [pr(1)["html_url"]]}
        with patch.object(feed, "api", return_value=item):
            feed.apply_overrides(found, overrides)
            feed.apply_overrides(found, overrides)
        self.assertEqual(list(found), [item["html_url"]])
        with self.assertRaises(ValueError):
            feed.apply_overrides(found, {"include": ["https://example.org/pull/1"], "exclude": []})

    def test_manual_direct_commit(self):
        sha = "a"*40
        url = f"https://github.com/upstream/project/commit/{sha}"
        def api(path):
            if path == "repos/upstream/project":
                return {"full_name": "upstream/project", "private": False, "default_branch": "main"}
            if path == f"repos/upstream/project/commits/{sha}":
                return commit(sha=sha)
            if path == f"repos/upstream/project/compare/{sha}...main":
                return {"status": "ahead"}
            self.fail(f"Unexpected API call: {path}")
        found = {}
        with patch.object(feed, "api", side_effect=api), patch.object(feed, "associated_pulls", return_value=[]):
            feed.apply_overrides(found, {"include": [url], "exclude": []})
        self.assertEqual(feed.reference(found[url]), sha[:7])
        with patch.object(feed, "api", side_effect=api), patch.object(feed, "associated_pulls", return_value=[dict(pr(2), merge_commit_sha=sha)]):
            with self.assertRaises(ValueError):
                feed.apply_overrides({}, {"include": [url], "exclude": []})

    def test_three_horizontal_lanes(self):
        rows = [feed.pr_row(pr(i), "upstream/project") for i in range(1, 7)]
        svg = feed.render_svg(rows)
        ET.fromstring(svg)
        self.assertIn('viewBox="0 0 850 326"', svg)
        self.assertIn('id="strip2"', svg)
        self.assertEqual(svg.count("<animateTransform"), 3)

    def test_spread_projects_across_lanes(self):
        rows = [feed.pr_row(pr(i), f"upstream/project-{group}")
                for group in range(7) for i in range(group * 4 + 1, group * 4 + 5)]
        ordered = feed.spread_projects(rows)
        self.assertCountEqual([row["number"] for row in ordered],
                              [row["number"] for row in rows])
        self.assertEqual(ordered, feed.spread_projects(rows))
        for i in range(len(ordered) - 6):
            self.assertEqual(len({row["repo"] for row in ordered[i:i+7]}), 7)
        for lane in range(3):
            strip = ordered[lane::3]
            self.assertTrue(all(a["repo"] != b["repo"]
                                for a, b in zip(strip, strip[1:])))

    def test_spread_projects_with_uneven_realistic_counts(self):
        counts = [1, 2, 1, 1, 1, 1, 13, 2, 4, 6, 1, 7, 1, 2, 1, 1, 2, 7]
        rows = []
        for group, count in enumerate(counts):
            for _ in range(count):
                rows.append(feed.pr_row(pr(len(rows) + 1), f"upstream/project-{group}"))
        ordered = feed.spread_projects(rows)
        self.assertCountEqual([row["number"] for row in ordered],
                              [row["number"] for row in rows])
        for i in range(len(ordered) - 5):
            self.assertGreaterEqual(len({row["repo"] for row in ordered[i:i+6]}), 4)
        for lane in range(3):
            strip = ordered[lane::3]
            self.assertTrue(all(a["repo"] != b["repo"]
                                for a, b in zip(strip, strip[1:])))

    def test_spread_projects_with_dominant_project(self):
        rows = [feed.pr_row(pr(i), "upstream/major") for i in range(1, 13)]
        rows += [feed.pr_row(pr(i), "upstream/minor") for i in range(13, 15)]
        self.assertCountEqual([row["number"] for row in feed.spread_projects(rows)],
                              [row["number"] for row in rows])
        self.assertEqual(feed.spread_projects([]), [])

    def test_search_splits_cap_and_paginates(self):
        calls = []

        def api(path, **kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                return {"total_count": 1001, "items": []}
            if len(calls) == 2:
                return {"total_count": 101, "items": [{"id": 1}]}
            if len(calls) == 3:
                return {"total_count": 101, "items": [{"id": 2}]}
            return {"total_count": 1, "items": [{"id": 3}]}

        with patch.object(feed, "api", side_effect=api):
            rows = list(feed.search("commits", "author:Agent-Yan", "committer-date"))
        self.assertEqual({p["id"] for p in rows}, {1, 2, 3})
        self.assertEqual(calls[2]["page"], 2)

    def test_search_retries_incomplete_page(self):
        calls = []

        def api(path, **kwargs):
            calls.append(kwargs["page"])
            if len(calls) == 1:
                return {"incomplete_results": True, "total_count": 3, "items": []}
            return {"total_count": 3, "items": [{"id": 1}, {"id": 2}, {"id": 3}]}

        with patch.object(feed, "api", side_effect=api), patch.object(feed.time, "sleep") as sleep:
            rows = list(feed.search("commits", "author:Agent-Yan", "committer-date"))
        self.assertEqual([p["id"] for p in rows], [1, 2, 3])
        self.assertEqual(calls, [1, 1])
        sleep.assert_called_once()

    def test_search_incomplete(self):
        calls = []

        def api(path, **kwargs):
            calls.append(kwargs["page"])
            return {"incomplete_results": True}

        with patch.object(feed, "api", side_effect=api), patch.object(feed.time, "sleep"):
            with self.assertRaises(RuntimeError):
                list(feed.search("commits", "author:Agent-Yan", "committer-date"))
        self.assertEqual(len(calls), feed.INCOMPLETE_ATTEMPTS)


def http_error(code=403, body='{"message": "Forbidden"}', headers=None):
    message = email.message.Message()
    for name, value in (headers or {}).items():
        message[name] = str(value)
    return urllib.error.HTTPError("https://api.github.com/search/commits", code,
                                  "Forbidden", message, io.BytesIO(body.encode("utf-8")))


class ApiRetryTests(unittest.TestCase):
    def call_api(self, *responses):
        calls = []

        def urlopen(request, timeout):
            calls.append(request.full_url)
            item = responses[len(calls) - 1]
            if isinstance(item, Exception):
                raise item
            return io.BytesIO(item.encode("utf-8"))

        with patch.dict(feed.os.environ, {"GITHUB_TOKEN": "token"}), \
                patch.object(feed.urllib.request, "urlopen", side_effect=urlopen), \
                patch.object(feed.time, "sleep") as sleep, \
                patch.object(feed.sys, "stderr", new=io.StringIO()) as log:
            try:
                outcome = feed.api("search/commits", q="author:Agent-Yan")
            except urllib.error.HTTPError as error:
                outcome = error
        return outcome, calls, sleep, log.getvalue()

    def test_retries_a_rate_limited_search(self):
        outcome, calls, sleep, log = self.call_api(
            http_error(403, '{"message": "You have exceeded a secondary rate limit"}',
                       {"retry-after": "3", "x-ratelimit-remaining": "42"}),
            '{"total_count": 1, "items": [{"id": 7}]}')
        self.assertEqual(outcome, {"total_count": 1, "items": [{"id": 7}]})
        self.assertEqual(len(calls), 2)
        sleep.assert_called_once_with(3)
        self.assertIn("secondary rate limit", log)
        self.assertIn("retry-after='3'", log)

    def test_waits_for_a_short_primary_limit_reset(self):
        reset = int(time.time()) + 5
        outcome, calls, sleep, _ = self.call_api(
            http_error(403, '{"message": "API rate limit exceeded"}',
                       {"x-ratelimit-remaining": "0", "x-ratelimit-reset": reset}),
            '{"total_count": 1, "items": []}')
        self.assertEqual(outcome, {"total_count": 1, "items": []})
        wait = sleep.call_args.args[0]
        self.assertGreaterEqual(wait, 5)
        self.assertLessEqual(wait, 7)

    def test_fails_instead_of_waiting_out_a_long_limit(self):
        reset = int(time.time()) + 3600
        outcome, calls, sleep, log = self.call_api(
            http_error(403, '{"message": "API rate limit exceeded"}',
                       {"x-ratelimit-remaining": "0", "x-ratelimit-reset": reset}))
        self.assertIsInstance(outcome, urllib.error.HTTPError)
        self.assertEqual(len(calls), 1)
        sleep.assert_not_called()
        self.assertIn("API rate limit exceeded", log)

    def test_waits_out_a_bare_secondary_limit(self):
        # Abuse detection sends neither retry-after nor an exhausted budget;
        # a one-second backoff just spends the attempts inside the same window.
        outcome, calls, sleep, log = self.call_api(
            http_error(403, '{"message": "You have exceeded a secondary rate limit. '
                             'Please wait a few minutes before you try again."}'),
            '{"total_count": 1, "items": []}')
        self.assertEqual(outcome, {"total_count": 1, "items": []})
        self.assertEqual(len(calls), 2)
        sleep.assert_called_once_with(feed.SECONDARY_WAIT)
        self.assertIn("secondary rate limit", log)

    def test_waits_out_a_bare_429_secondary_limit(self):
        # GitHub's secondary limits answer with 403 or 429; a bare 429 has
        # neither retry-after nor a spent budget header either.
        for body in ('{"message": "You have exceeded a secondary rate limit."}', ""):
            outcome, calls, sleep, log = self.call_api(
                http_error(429, body), '{"total_count": 1, "items": []}')
            self.assertEqual(outcome, {"total_count": 1, "items": []})
            self.assertEqual(len(calls), 2)
            sleep.assert_called_once_with(feed.SECONDARY_WAIT)

    def test_retries_upstream_errors_with_backoff(self):
        outcome, calls, sleep, log = self.call_api(
            http_error(502, "Bad Gateway"),
            http_error(503, "No server is currently available"),
            http_error(504, "Gateway Timeout"),
            http_error(504, "Gateway Timeout"))
        self.assertIsInstance(outcome, urllib.error.HTTPError)
        self.assertEqual(outcome.code, 504)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [1, 2, 4])
        self.assertIn("Gateway Timeout", log)

    def test_reports_an_unretryable_client_error_immediately(self):
        outcome, calls, sleep, log = self.call_api(
            http_error(404, '{"message": "Not Found"}'))
        self.assertIsInstance(outcome, urllib.error.HTTPError)
        self.assertEqual(len(calls), 1)
        sleep.assert_not_called()
        self.assertIn("Not Found", log)


if __name__ == "__main__":
    unittest.main()
