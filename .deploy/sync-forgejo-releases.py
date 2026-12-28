#!/usr/bin/env python3
"""Copy GitHub releases and their assets to the Forgejo mirror.

Public GitHub releases are read without credentials. If GH_RELEASE_READ_TOKEN is
set for private asset downloads, it is used only in memory and never printed.
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


def request(url, method="GET", headers=None, data=None):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=90) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def json_body(raw):
    try:
        return json.loads(raw.decode("utf-8"))
    except Exception:
        return None


def main():
    forgejo_url = os.environ.get("GITHUB_SERVER_URL", "").rstrip("/")
    repository = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    source_repo = os.environ.get("GITHUB_SOURCE_REPO", "drode1/opencode-time")
    read_token = os.environ.get("GH_RELEASE_READ_TOKEN", "")
    if not forgejo_url or not repository or not token:
        print("Missing Forgejo URL, repository or token", file=sys.stderr)
        return 2
    owner, _, repo = repository.partition("/")
    if not owner or not repo:
        print("Invalid repository", file=sys.stderr)
        return 2

    gh_headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "opencode-time-release-sync",
    }
    if read_token:
        gh_headers["Authorization"] = "Bearer " + read_token

    asset_headers = {"User-Agent": "opencode-time-release-sync"}
    if read_token:
        asset_headers["Authorization"] = "Bearer " + read_token

    github_releases = []
    page = 1
    while True:
        gh_url = f"https://api.github.com/repos/{source_repo}/releases?per_page=100&page={page}"
        status, raw = request(gh_url, headers=gh_headers)
        if status != 200:
            print(f"GitHub releases request failed: HTTP {status}", file=sys.stderr)
            return 1
        batch = json_body(raw)
        if not isinstance(batch, list):
            print("GitHub releases response is not a list", file=sys.stderr)
            return 1
        github_releases.extend(batch)
        if len(batch) < 100:
            break
        page += 1

    api = f"{forgejo_url}/api/v1/repos/{owner}/{repo}"
    auth = {"Authorization": "token " + token, "Accept": "application/json"}
    status, raw = request(f"{api}/releases?limit=50&page=1", headers=auth)
    if status != 200:
        print(f"Forgejo releases request failed: HTTP {status}", file=sys.stderr)
        return 1
    existing_list = json_body(raw) or []
    releases = {item.get("tag_name"): item for item in existing_list}

    created = 0
    uploaded = 0
    failures = []
    for gh_release in github_releases:
        tag = gh_release.get("tag_name")
        if not tag or gh_release.get("draft"):
            continue
        target = releases.get(tag)
        if target is None:
            payload = {
                "tag_name": tag,
                "target_commitish": "main",
                "name": gh_release.get("name") or tag,
                "body": gh_release.get("body") or "",
                "draft": False,
                "prerelease": bool(gh_release.get("prerelease")),
            }
            status, raw = request(
                f"{api}/releases",
                method="POST",
                headers={**auth, "Content-Type": "application/json"},
                data=json.dumps(payload).encode("utf-8"),
            )
            if status not in (200, 201):
                failures.append(f"create release {tag}: HTTP {status}")
                continue
            target = json_body(raw)
            if not isinstance(target, dict) or not target.get("id"):
                failures.append(f"create release {tag}: invalid response")
                continue
            releases[tag] = target
            created += 1
            print(f"created Forgejo release {tag}")
        release_id = target.get("id")
        assets = {
            a.get("name"): a
            for a in (target.get("assets") or [])
            if isinstance(a, dict)
        }
        for gh_asset in gh_release.get("assets") or []:
            name = gh_asset.get("name")
            if not name or name in assets:
                continue
            download_url = gh_asset.get("browser_download_url")
            if not download_url:
                failures.append(f"asset {tag}/{name}: missing download URL")
                continue
            status, asset_bytes = request(download_url, headers=asset_headers)
            if status != 200:
                failures.append(f"download {tag}/{name}: HTTP {status}")
                continue
            upload_url = (
                f"{api}/releases/{release_id}/assets?name={urllib.parse.quote(name)}"
            )
            status, raw = request(
                upload_url,
                method="POST",
                headers={**auth, "Content-Type": "application/octet-stream"},
                data=asset_bytes,
            )
            if status not in (200, 201):
                failures.append(f"upload {tag}/{name}: HTTP {status}")
                continue
            uploaded += 1
            print(f"uploaded Forgejo asset {tag}/{name} ({len(asset_bytes)} bytes)")

    print(
        f"sync summary: created={created} uploaded={uploaded} failures={len(failures)}"
    )
    for failure in failures:
        print("failure: " + failure, file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
