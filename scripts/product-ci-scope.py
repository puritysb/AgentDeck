"""Select native product tests using the same input paths as verify:changed."""
import json
import os
import subprocess
import sys
from pathlib import Path

CATALOG = "scripts/verification-catalog.json"
COMMON = {".github/workflows/ci.yml", "scripts/product-ci-scope.py"}
APPLE = {".github/workflows/apple-test.yml", ".github/workflows/apple-release.yml",
         "docs/appstore-metadata-draft.md", "scripts/asc-release-media.mjs",
         "design/brand/antigravity-color.png"}


def submission_only(paths):
    """Only the bundle validator consumes these files. Unknown means build."""
    return bool(paths) and all(
        path.startswith("apple/appstore-submission/") or path in {
            "docs/appstore-metadata-draft.md", "scripts/asc-release-media.mjs",
            "apple/scripts/validate-appstore-submission.sh",
        } for path in paths)


def runtime_input(path):
    if path in {"README.md", "CHANGELOG.md", "RELEASING.md", "CONTRIBUTING.md", "AGENTS.md",
                ".github/pull_request_template.md", CATALOG, "scripts/release-review.json",
                "scripts/security-pipeline-health.mjs", "scripts/__tests__/security-pipeline-health.test.ts"}:
        return False
    if path.startswith(("docs/", ".claude/rules/")) and path.endswith(".md"):
        return False
    if path.startswith(".github/workflows/") and path.endswith(".yml") and path not in COMMON:
        return False
    # Keep shared inputs, application code, generators and unknown paths.
    return not path.startswith(("android/", "apple/appstore-submission/", "esp32/",
                                "scripts/report-locales/"))


def catalog_steps(data):
    return {step["id"]: step for step in data["steps"]}


def select(paths, previous=None):
    steps = catalog_steps(json.loads(Path(__file__).with_name("verification-catalog.json").read_text()))
    # Editorial changes to the catalog don't change native selection. Compare
    # the actual definitions. Lost history must never turn a suite off.
    def changed(*ids):
        return CATALOG in paths and (previous is None or any(
            key not in steps or previous.get(key) != steps[key] for key in ids))

    runtime = (not paths or changed("vitest", "build", "windows-runtime")
               or (not submission_only(paths) and any(map(runtime_input, paths))))
    yield f"runtime={str(runtime).lower()}"
    for name, step, extra in [
        ("vobot", "vobot-python", set()),
        ("apple", "apple-macos", APPLE),
        ("android", "android", {".github/workflows/android-test.yml"}),
    ]:
        patterns = steps.get(step, {}).get("paths")
        relevant = [step]
        if name == "apple":
            relevant = [key for key in steps.keys() | (previous or {}).keys() if key.startswith("apple-")]
        selected = not paths or not patterns or bool(paths & (COMMON | extra)) or changed(*relevant)
        for pattern in patterns or []:
            if pattern.endswith("/**") and "*" not in pattern[:-3]:
                selected |= any(path.startswith(pattern[:-2]) for path in paths or ())
            else:
                selected |= "*" in pattern or pattern in (paths or ())
        yield f"{name}={str(selected).lower()}"


if __name__ == "__main__":
    # HEAD is the synthetic merge for a PR. Compare exactly what CI builds.
    base, head = sys.argv[1:]
    diff = subprocess.run(["git", "diff", "--no-renames", "--name-only", "-z",
                           base, head, "--"], stdout=subprocess.PIPE)
    paths = None if diff.returncode else {os.fsdecode(p) for p in diff.stdout.split(b"\0") if p}
    previous = None
    if paths and CATALOG in paths:
        old = subprocess.run(["git", "show", f"{base}:{CATALOG}"], stdout=subprocess.PIPE)
        if old.returncode == 0:
            previous = catalog_steps(json.loads(old.stdout))
    print(*select(paths, previous), sep="\n")
    print("submission_only=" + str(submission_only(paths)).lower())
