"""Refresh the public upstream contribution feed without touching README or main."""
from collections import defaultdict, deque
import datetime
import html
import json
import os
import pathlib
import re
import sys
import textwrap
import time
import urllib.error
import urllib.parse
import urllib.request

AGENT_ACCOUNT = "Agent-Yan"
# The project, its agent profile and Tianlai are not showcased upstream work.
# The maintainer is not an attribution identity; other authors remain eligible.
EXCLUDED_REPOS = ("yan-systems/yan", "Agent-Yan/Agent-Yan", "Master-Norna/tianlai")
INTERNAL_REPOS = {repo.lower() for repo in EXCLUDED_REPOS}
DEST = pathlib.Path("assets/readme")
SVG_HEAD = "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" viewBox=\"0 0 850 326\" role=\"img\" aria-label=\"Upstream contributions\"><style>.card{fill:#fcfbf9;stroke:#e4ded4}.project{fill:#49433d;font:600 13px Arial,sans-serif}.num{fill:#978576;font:11px Arial,sans-serif}.prtitle{fill:#48443e;font:12px Arial,sans-serif}.owner{fill:#978576;font:10px Arial,sans-serif}.fade{stop-color:#fff}.still{display:none}@media(prefers-color-scheme:dark){.card{fill:#1c2025;stroke:#383d45}.project{fill:#e5e0d9}.num,.owner{fill:#bba191}.prtitle{fill:#c7c8c9}.fade{stop-color:#0d1117}}@media(prefers-reduced-motion:reduce){.moving{display:none}.still{display:inline}}</style><defs><clipPath id=\"window\"><rect width=\"850\" height=\"326\"/></clipPath><linearGradient id=\"left\"><stop class=\"fade\" offset=\"0\" stop-opacity=\"1\"/><stop class=\"fade\" offset=\"1\" stop-opacity=\"0\"/></linearGradient><linearGradient id=\"right\"><stop class=\"fade\" offset=\"0\" stop-opacity=\"0\"/><stop class=\"fade\" offset=\"1\" stop-opacity=\"1\"/></linearGradient>"
MERGE = "<g fill=\"none\" stroke=\"#8250df\" stroke-width=\"1.55\"><circle cx=\"4\" cy=\"3\" r=\"1.75\"/><circle cx=\"4\" cy=\"13\" r=\"1.75\"/><circle cx=\"12\" cy=\"6\" r=\"1.75\"/><path d=\"M4 5v6m1-5c0 3 3 4 5 1\"/></g>"

# GitHub's public noreply addresses, not a name match. A different "Yan"
# in a commit message is not evidence of participation.
COAUTHOR_EMAILS = {
    "352840372+agent-yan@users.noreply.github.com",
    "agent-yan@users.noreply.github.com",
}
EXCLUDE_PROJECT = "".join(f" -repo:{repo}" for repo in EXCLUDED_REPOS)
CLA = re.compile(r"^(sign the cla|cla signature)", re.I)


ATTEMPTS = 4
# A primary limit that resets later than this would outlast the job anyway.
RETRY_WAIT_CAP = 120
# Abuse detection answers with a bare 403: no retry-after, no exhausted primary
# budget, just "wait a few minutes". Doubling from one second lands inside the
# same window and burns every attempt, so start at a minute instead.
SECONDARY_WAIT = 60


def transient(code):
    """Rate limits and upstream outages deserve another ask; other 4xx do not."""
    return code in (403, 429) or 500 <= code < 600


def describe(error):
    """GitHub's own words and limit headers; a red run has to explain itself."""
    headers = error.headers or {}
    body = error.read().decode("utf-8", "replace")
    try:
        message = (json.loads(body) or {}).get("message") or ""
    except (ValueError, AttributeError):
        message = ""
    detail = " ".join((message or body).split())[:200]
    fields = " ".join(f"{name}={headers.get(name)!r}"
                      for name in ("retry-after", "x-ratelimit-remaining", "x-ratelimit-reset"))
    return f"HTTP {error.code} {error.url}: {detail} ({fields})", detail


def retry_wait(error, detail, attempt):
    """Seconds to wait before asking again, or None when it is not worth it."""
    headers = error.headers or {}

    def seconds(name):
        value = (headers.get(name) or "").strip()
        return int(value) if value.isdigit() else None

    wait = seconds("retry-after")
    if wait is None and (headers.get("x-ratelimit-remaining") or "").strip() == "0":
        reset = seconds("x-ratelimit-reset")
        if reset is not None:
            wait = max(0, reset - int(time.time())) + 1
    if wait is None:
        # A 403 or 429 without either header is abuse detection rather than
        # a spent budget: GitHub asks for minutes, so pace the retries to match.
        refused = re.sub(r"[\s_-]", "", detail.lower())
        throttled = error.code in (403, 429) and ("ratelimit" in refused or not refused)
        wait = min((SECONDARY_WAIT if throttled else 1) * 2 ** attempt, RETRY_WAIT_CAP)
    return wait if wait <= RETRY_WAIT_CAP else None


def api(path, **params):
    """One GET, with the retries GitHub asks of clients that get refused."""
    url = "https://api.github.com/" + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    for attempt in range(ATTEMPTS):
        request = urllib.request.Request(url, headers={
            "Authorization": "Bearer " + os.environ["GITHUB_TOKEN"],
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        })
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            note, detail = describe(error)
            again = transient(error.code) and attempt + 1 < ATTEMPTS
            wait = retry_wait(error, detail, attempt) if again else None
            if wait is None:
                print(note, file=sys.stderr)
                raise
            print(f"{note}; retrying in {wait}s", file=sys.stderr)
            time.sleep(wait)


INCOMPLETE_ATTEMPTS = 3


def search_page(kind, query, page):
    """One result page, retried while GitHub reports it incomplete.

    `incomplete_results` means the search index timed out, not that the query
    is wrong: the same page usually comes back whole on the next ask. Retry a
    couple of times before failing the run -- the scheduled refresh turns red
    every time a single page hiccups otherwise.
    """
    for attempt in range(INCOMPLETE_ATTEMPTS):
        result = api("search/" + kind, q=query, per_page=100, page=page)
        if not result.get("incomplete_results"):
            return result
        if attempt + 1 < INCOMPLETE_ATTEMPTS:
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"GitHub returned incomplete search results: {query}")


def search(kind, query, date_field):
    """Exhaust indexed results, splitting dates above the API's 1,000 cap."""
    intervals = [(datetime.date(2008, 1, 1),
                  datetime.datetime.now(datetime.timezone.utc).date())]
    while intervals:
        lo, hi = intervals.pop()
        q = f"{query} {date_field}:{lo}..{hi}"
        first = search_page(kind, q, 1)
        total = first["total_count"]
        if total > 1000:
            if lo == hi:
                raise RuntimeError("Search result limit reached for one day")
            mid = lo + (hi - lo) // 2
            intervals.extend([(lo, mid), (mid + datetime.timedelta(days=1), hi)])
            continue
        for page in range(1, (total + 99) // 100 + 1):
            result = first if page == 1 else search_page(kind, q, page)
            yield from result["items"]


def external(repo):
    return repo.lower() not in INTERNAL_REPOS


def coauthored(message):
    # Only accept exact addresses in a trailing Git trailer block, not
    # arbitrary mentions in the subject/body. GitHub compares email case
    # insensitively, and the standard trailer is case insensitive too.
    trailer = re.compile(r"^[A-Za-z][A-Za-z0-9-]*:\s*.+$")
    author = re.compile(r"^co-authored-by:\s*.+<([^<>]+)>\s*$", re.I)
    for line in reversed(message.rstrip().splitlines()):
        if not trailer.fullmatch(line):
            break
        match = author.fullmatch(line)
        if match and match.group(1).strip().lower() in COAUTHOR_EMAILS:
            return True
    return False


def credited(item):
    return ((item.get("author") or {}).get("login", "").lower() == AGENT_ACCOUNT.lower()
            or coauthored(item["commit"]["message"]))


def pr_row(item, repo):
    merged = item.get("merged_at") or item.get("pull_request", {}).get("merged_at")
    title = " ".join(item["title"].split())
    if not merged or not external(repo) or CLA.match(title):
        return None
    if (item.get("base") or {}).get("repo", {}).get("private"):
        return None
    return {"repo": repo, "number": item["number"], "title": title,
            "url": item["html_url"], "merged": merged}


def associated_pulls(repo, sha):
    page = 1
    while True:
        result = api(f"repos/{repo}/commits/{sha}/pulls", per_page=100, page=page)
        yield from result
        if len(result) < 100:
            break
        page += 1


OVERRIDES = pathlib.Path(__file__).with_name("readme_contributions.json")
PR_LINK = re.compile(r"https://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/pull/([1-9][0-9]*)/?", re.I)
COMMIT_LINK = re.compile(r"https://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/commit/([0-9a-f]{40})/?", re.I)


def is_original_pr(pr, sha):
    """Do not treat a downstream sync carrying a copied commit as a contribution."""
    return sha in (pr.get("merge_commit_sha"), (pr.get("head") or {}).get("sha"))


def manual_commit(repo, sha):
    target = api(f"repos/{repo}")
    canonical = target["full_name"]
    if target.get("private") is not False or not external(canonical):
        raise ValueError(f"Expected a public upstream repository: {repo}")
    item = api(f"repos/{canonical}/commits/{sha}")
    if item["sha"].lower() != sha.lower():
        raise ValueError(f"Expected an exact commit SHA: {sha}")
    branch = urllib.parse.quote(target["default_branch"], safe="")
    comparison = api(f"repos/{canonical}/compare/{sha}...{branch}")
    if comparison["status"] not in ("ahead", "identical"):
        raise ValueError(f"Commit is not on the default branch: {sha}")
    for pr in associated_pulls(canonical, sha):
        if pr.get("merged_at") and is_original_pr(pr, sha):
            raise ValueError(f"Use the original merged PR URL instead: {pr['html_url']}")
    title = " ".join(item["commit"]["message"].splitlines()[0].split())
    if not title or CLA.match(title):
        raise ValueError(f"Expected an eligible contribution: {sha}")
    return {"repo": canonical, "sha": sha, "title": title,
            "url": item["html_url"], "merged": item["commit"]["committer"]["date"]}


def apply_overrides(found, overrides):
    # Manual entries cover work not discoverable through public attribution.
    for url in overrides["include"]:
        match = PR_LINK.fullmatch(url)
        if match:
            repo, number = match.groups()
            pr = api(f"repos/{repo}/pulls/{number}")
            target = (pr.get("base") or {}).get("repo") or {}
            if target.get("private") is not False or not target.get("full_name"):
                raise ValueError(f"Expected a public upstream PR: {url}")
            row = pr_row(pr, target["full_name"])
            if not row:
                raise ValueError(f"Expected an eligible merged upstream PR: {url}")
        else:
            match = COMMIT_LINK.fullmatch(url)
            if not match:
                raise ValueError(f"Expected a GitHub PR or commit URL: {url}")
            row = manual_commit(*match.groups())
        found[row["url"].lower()] = row
    # Exclusion wins over either source.
    for url in overrides["exclude"]:
        if not (PR_LINK.fullmatch(url) or COMMIT_LINK.fullmatch(url)):
            raise ValueError(f"Expected a GitHub PR or commit URL: {url}")
        found.pop(url.rstrip("/").lower(), None)


def collect(overrides=None):
    found = {}
    # Direct PR authorship by Yan is evidence; no other account is implicit.
    for item in search("issues", f"author:{AGENT_ACCOUNT} is:pr is:merged is:public"
                       + EXCLUDE_PROJECT, "created"):
        repo = item["repository_url"].split("/repos/", 1)[1]
        row = pr_row(item, repo)
        if row:
            found[row["url"].lower()] = row

    # Search globally, regardless of PR author. Use both the display name
    # and known public email addresses so a different co-author display
    # name cannot hide a valid signature. Exact trailer validation follows.
    queries = (f"author:{AGENT_ACCOUNT}",
               f'"Co-authored-by" "{AGENT_ACCOUNT}"',
               *(f'"{email}"' for email in sorted(COAUTHOR_EMAILS)))
    seen = set()
    for query in queries:
        for item in search("commits", query + EXCLUDE_PROJECT, "committer-date"):
            repository = item["repository"]
            repo, sha = repository["full_name"], item["sha"]
            key = (repo.lower(), sha)
            if (key in seen or not external(repo) or repository.get("private")
                    or repository.get("fork") or not credited(item)):
                continue
            seen.add(key)
            for pr in associated_pulls(repo, sha):
                # Retain the original-PR guard: imported historical commits
                # are not new contributions. Ambiguous cases can be opted in.
                if not is_original_pr(pr, sha):
                    continue
                base = pr.get("base") or {}
                target = (base.get("repo") or {}).get("full_name", repo)
                row = pr_row(pr, target)
                if row:
                    found[row["url"].lower()] = row
    apply_overrides(found, overrides if overrides is not None else {"include": [], "exclude": []})
    return sorted(found.values(), key=lambda p: (p["merged"], p["url"]), reverse=True)


def reference(row):
    return f'#{row["number"]}' if "number" in row else row["sha"][:7]


COMMIT = '<g fill="none" stroke="#827969" stroke-width="1.55"><path d="M0 8h4m8 0h4"/><circle cx="8" cy="8" r="4"/></g>'


def wrap_title(title, width):
    lines = textwrap.wrap(title, width=width)
    if len(lines) > 2:
        lines = lines[:2]
        lines[1] = lines[1][:width - 1].rstrip() + "…"
    return lines


def spread_projects(rows, lanes=3):
    """Space each project's cards evenly while keeping every contribution.

    Each project's next card has a normalized midpoint in its own sequence.
    Prefer the earliest midpoint, avoiding the preceding column when
    possible. This prevents large projects from accumulating at the end.
    The chronological text index is unaffected.
    """
    groups = defaultdict(deque)
    for row in rows:
        groups[row["repo"].lower()].append(row)
    totals = {repo: len(group) for repo, group in groups.items()}
    recent = deque(maxlen=lanes)
    ordered = []
    while groups:
        available = [repo for repo in groups if repo not in recent]
        if not available:
            # Avoid repeating the preceding card in the same strip if possible.
            previous = recent[0] if len(recent) == lanes else None
            available = [repo for repo in groups if repo != previous]
        repo = min(available or groups, key=lambda key: (
            (totals[key] - len(groups[key]) + 0.5) / totals[key]))
        ordered.append(groups[repo].popleft())
        recent.append(repo)
        if not groups[repo]:
            del groups[repo]
    return ordered


def render_svg(rows):
    rows = spread_projects(rows)
    parts = [SVG_HEAD]
    lengths = []
    for k in range(3):
        x = 0
        parts.append(f'<g id="strip{k}">')
        for i, p in enumerate(rows[k::3]):
            w = [265, 304, 281, 322, 290, 276][(i + 2*k) % 6]
            y = [0, 5, -3, 3, -2, 6][(i + 3*k) % 6]
            h = [86, 88, 84, 87, 89][(i + k) % 5]
            label = html.escape(f'{p["repo"]} {reference(p)} — {p["title"]}')
            mark = MERGE if "number" in p else COMMIT
            project = html.escape(p["repo"].split("/")[-1])
            parts.append(f'<g transform="translate({x} {y})"><title>{label}</title>'
                         f'<rect class="card" x=".5" y=".5" rx="6" width="{w}" height="{h}"/>'
                         f'<g transform="translate(12 11)">{mark}</g>'
                         f'<text class="project" x="34" y="23">{project}</text>'
                         f'<text class="num" x="{w-12}" y="23" text-anchor="end">{reference(p)}</text>'
                         f'<path d="M13 31H{w-13}" stroke="#b6a99a" opacity=".2"/>')
            for j, line in enumerate(wrap_title(p["title"], (w-28)//7)):
                parts.append(f'<text class="prtitle" x="13" y="{46+j*14}">{html.escape(line)}</text>')
            parts.append(f'<text class="owner" x="13" y="{h-9}">{html.escape(p["repo"].split("/")[0])}</text>')
            parts.append("</g>")
            x += w + 13
        parts.append("</g>")
        lengths.append(x)
    parts.append('</defs><g clip-path="url(#window)">')
    for k, length in enumerate(lengths):
        if not length:
            continue
        copies = "".join(f'<use xlink:href="#strip{k}" x="{i*length}"/>'
                         for i in range((962 + length - 1)//length + 2))
        parts.append(f'<g transform="translate({0} {6+k*108})">'
                     f'<g class="moving"><animateTransform attributeName="transform" type="translate" '
                     f'from="{-length if k == 1 else 0} 0" to="{0 if k == 1 else -length} 0" '
                     f'dur="{length/24:.2f}s" repeatCount="indefinite"/>{copies}</g>'
                     f'<g class="still">{copies}</g></g>')
    parts.append('</g><rect width="28" height="326" fill="url(#left)"/>'
                 '<rect x="822" width="28" height="326" fill="url(#right)"/></svg>\n')
    return "".join(parts)


def render_index(rows):
    lines = ["# Upstream contributions / 上游贡献", "",
             "Upstream contributions collected from public GitHub records and maintainer-selected contributions. / 言参与的上游贡献，自动发现与人工补录。", ""]
    for p in rows:
        title = re.sub(r"([\\\[\]<>*_])", r"\\\1", p["title"])
        lines.append(f'- [{p["repo"]} {reference(p)}]({p["url"]}) — {title}')
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    rows = collect(json.loads(OVERRIDES.read_text(encoding="utf-8")))
    if not rows:
        raise RuntimeError("Empty contribution feed; preserve the previous version")
    DEST.mkdir(parents=True, exist_ok=True)
    (DEST / "contributions.svg").write_text(render_svg(rows), encoding="utf-8")
    (DEST / "contributions.md").write_text(render_index(rows), encoding="utf-8")
