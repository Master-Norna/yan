"""Archive daily GitHub clone counts and render a public aggregate badge."""
import argparse
import datetime
import json
import os
import pathlib
import urllib.request

# Maintainer-provided GitHub Traffic screenshot, covering Nov 17–30, 2026.
# Earlier traffic is unavailable; never add overlapping API days to this seed.
BASELINE_START = "2026-11-17"
BASELINE_END = "2026-11-30"
BASELINE_COUNT = 16939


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


def fetch_json(repo, path, token):
    request = urllib.request.Request(
        f"https://api.github.com/repos/{repo}/{path}",
        headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def fetch_clones(repo, token):
    return fetch_json(repo, "traffic/clones?per=day", token)


def fetch_downloads(repo, token):
    """Sum published release asset counters across every release page."""
    total = 0
    page = 1
    while True:
        releases = fetch_json(repo, f"releases?per_page=100&page={page}", token)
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=pathlib.Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    archive = args.output / "clone-counts.json"
    days = json.loads(archive.read_text(encoding="utf-8")) if archive.exists() else {}
    repo = os.environ["GITHUB_REPOSITORY"]
    downloads = fetch_downloads(repo, os.environ["GITHUB_TOKEN"])
    token = os.environ.get("TRAFFIC_TOKEN")
    if token:
        days = merge_days(days, fetch_clones(repo, token))
    else:
        print("::warning::YAN_TRAFFIC (or the legacy YAN_TRAFFIC_TOKEN) is not configured; retaining known clone counts.")
    archive.write_text(json.dumps(days, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    (args.output / "downloads.svg").write_text(render_badge(days, downloads), encoding="utf-8")


if __name__ == "__main__":
    main()
