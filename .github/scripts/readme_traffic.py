"""Archive daily GitHub clone counts and render a public aggregate badge."""
import argparse
import datetime
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request

# Maintainer-provided GitHub Traffic screenshot, covering Nov 17–30, 2026.
# Earlier traffic is unavailable; never add overlapping API days to this seed.
BASELINE_START = "2026-11-17"
BASELINE_END = "2026-11-30"
BASELINE_COUNT = 16939

ATTEMPTS = 3
# A primary limit that resets later than this would outlast the job anyway.
RETRY_WAIT_CAP = 120
# The refresh job has five minutes in all. Fetching may use this much of it;
# a retry that would wait past the deadline is skipped so the publish step
# still gets to commit the clone days already saved (they expire after 14 days).
FETCH_BUDGET = int(os.environ.get("TRAFFIC_FETCH_BUDGET", "150"))
# One request may not hang longer than this; with a budget it is clamped to the time left.
REQUEST_TIMEOUT = 30


def merge_days(days, payload):
    updated = dict(days)
    for row in payload["clones"]:
        date = datetime.date.fromisoformat(row["timestamp"][:10]).isoformat()
        count = row["count"]
        if type(count) is not int or count < 0:
            raise ValueError("Invalid clone count")
        if date > BASELINE_END:
            updated[date] = count
    return updated


def total_clones(days):
    return BASELINE_COUNT + sum(days.values())


def render_badge(days, downloads):
    label = "downloads + clones"
    value = f"{total_clones(days) + downloads:,}"
    left = 111
    right = max(48, len(value) * 7 + 12)
    width = left + right
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="22" '
        f'viewBox="0 0 {width} 22" role="img" aria-label="{label}: {value}">'
        f'<rect width="{width}" height="22" rx="3" fill="#9b5540"/>'
        f'<path d="M3 0H{left}V22H3Q0 22 0 19V3Q0 0 3 0" fill="#57534e"/>'
        '<g font-family="Arial, sans-serif" font-size="11" text-anchor="middle" fill="#fff">'
        f'<text x="{left / 2}" y="15">{label}</text>'
        f'<text x="{left + right / 2}" y="15">{value}</text></g></svg>\n'
    )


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
    return f"HTTP {error.code} {error.url}: {detail} ({fields})"


def retry_wait(error, attempt):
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
        wait = 2 ** attempt
    return wait if wait <= RETRY_WAIT_CAP else None


def fetch_json(repo, path, token, deadline=None):
    """One GET, with the retries GitHub asks of clients that get refused.

    A rate limited 403 or an upstream 5xx is re-asked, and a refusal that
    outlasts the retries has to say why. The waits are this script's own: it
    doubles from one second because the whole job has five minutes and the
    fetch half defaults to a 150-second budget (`FETCH_BUDGET`). The
    contributions feed, which runs without that deadline, starts
    abuse-detection 403s at a minute instead. Kept here rather than shared so
    both workflow scripts stay standalone, each with its own token, budget and
    path filters.

    deadline: a hard budget. No request starts once it has passed, each
    request's own timeout is clamped to the time left, and a retry that would
    wait past it is skipped. The clone archive is saved before the download
    half runs, so the publish step still commits it.
    """
    url = f"https://api.github.com/repos/{repo}/{path}"
    for attempt in range(ATTEMPTS):
        left = None if deadline is None else deadline - time.time()
        if left is not None and left <= 0:
            print(f"fetch budget spent before asking for {path}", file=sys.stderr)
            raise TimeoutError(f"fetch budget spent before {path}")
        request = urllib.request.Request(
            url,
            headers={
                "Authorization": "Bearer " + token,
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT if left is None
                                        else max(1.0, min(REQUEST_TIMEOUT, left))) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            note = describe(error)
            again = transient(error.code) and attempt + 1 < ATTEMPTS
            wait = retry_wait(error, attempt) if again else None
            if wait is not None and deadline is not None and time.time() + wait > deadline:
                print(f"{note}; retry in {wait}s would overrun the fetch budget", file=sys.stderr)
                raise
            if wait is None:
                print(note, file=sys.stderr)
                raise
            print(f"{note}; retrying in {wait}s", file=sys.stderr)
            time.sleep(wait)


def fetch_clones(repo, token, deadline=None):
    return fetch_json(repo, "traffic/clones?per=day", token, deadline)


def fetch_downloads(repo, token, deadline=None):
    """Sum published release asset counters across every release page."""
    total = 0
    page = 1
    while True:
        releases = fetch_json(repo, f"releases?per_page=100&page={page}", token, deadline)
        for release in releases:
            if not release["draft"]:
                for asset in release["assets"]:
                    count = asset["download_count"]
                    if type(count) is not int or count < 0:
                        raise ValueError("Invalid release download count")
                    total += count
        if len(releases) < 100:
            return total
        page += 1


def save_days(path, days):
    path.write_text(json.dumps(days, sort_keys=True, indent=2) + "\n", encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=pathlib.Path)
    args = parser.parse_args(argv)
    args.output.mkdir(parents=True, exist_ok=True)
    archive = args.output / "clone-counts.json"
    days = json.loads(archive.read_text(encoding="utf-8")) if archive.exists() else {}
    repo = os.environ["GITHUB_REPOSITORY"]
    token = os.environ.get("TRAFFIC_TOKEN")
    deadline = time.time() + FETCH_BUDGET
    if token:
        days = merge_days(days, fetch_clones(repo, token, deadline))
    else:
        print("::warning::YAN_TRAFFIC (or the legacy YAN_TRAFFIC_TOKEN) is not configured; retaining known clone counts.")
    # The traffic API only looks back 14 days, so a clone day that never lands
    # is gone for good. Save it before the recomputable half can fail; the
    # publish step runs either way and commits whatever was saved.
    save_days(archive, days)
    downloads = fetch_downloads(repo, os.environ["GITHUB_TOKEN"], deadline)
    (args.output / "downloads.svg").write_text(render_badge(days, downloads), encoding="utf-8")


if __name__ == "__main__":
    main()
