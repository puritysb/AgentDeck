"""Avoid repeating native Node tests on a merge with exactly the verified tree."""
import json
import os
import subprocess
import sys

PRODUCT = "Product verification"
REQUIRED = {PRODUCT, "macOS native parity (Swift toolchain)",
            *(f"Windows native runtime (Node {n})" for n in (22, 24, 26))}


def output(*args):
    return subprocess.check_output(args, text=True, timeout=15).strip()


def api(path):
    return json.loads(output("gh", "api", "repos/" + os.environ["GITHUB_REPOSITORY"] + "/actions/" + path))


def verified(before, sha):
    # Only a single ordinary merge of an up-to-date branch. Squash, rebase,
    # manual edits, or an extra push between testing and merge run both jobs.
    parents = output("git", "show", "-s", "--format=%P", sha).split()
    if len(parents) != 2 or parents[0] != before:
        return None
    head = parents[1]
    if subprocess.run(["git", "merge-base", "--is-ancestor", before, head]).returncode:
        return None
    if output("git", "rev-parse", head + "^{tree}") != output("git", "rev-parse", sha + "^{tree}"):
        return None
    if output("git", "diff", "--name-only", before, sha, "--", ".github/workflows/ci.yml",
              "scripts/product-ci-scope.py", "scripts/verified-pr-runtime.py"):
        return None
    runs = api(f"workflows/ci.yml/runs?event=pull_request&head_sha={head}&per_page=1")["workflow_runs"]
    if not runs:
        return None
    run = runs[0]
    if (run["event"] != "pull_request" or run["head_sha"] != head or run["conclusion"] != "success"
            or run["path"] != ".github/workflows/ci.yml" or run["status"] != "completed"):
        return None
    jobs = api(f"runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")["jobs"]
    passed = {job["name"]: job for job in jobs if job["conclusion"] == "success"}
    if not REQUIRED <= passed.keys():
        return None
    # Head SHA alone is insufficient. GitHub builds a synthetic PR merge.
    if any(step["name"] == f"Verified against {before}" and step["conclusion"] == "success"
           for step in passed[PRODUCT]["steps"]):
        return run["id"]
    return None


if __name__ == "__main__":
    try:
        run_id = verified(*sys.argv[1:])
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        print("PR evidence unavailable. Running native tests.", file=sys.stderr)
        run_id = None
    if run_id:
        print(f"Verified native runtime in PR run {run_id} on the same tree.", file=sys.stderr)
        print("reuse=true")
