"""Select native product tests using the same input paths as verify:changed."""
import json
import os
import subprocess
import sys
from pathlib import Path


def select(paths):
    catalog = json.loads(Path(__file__).with_name("verification-catalog.json").read_text())
    inputs = {step["id"]: step.get("paths") for step in catalog["steps"]}
    common = {".github/workflows/ci.yml", "scripts/product-ci-scope.py", "scripts/verification-catalog.json"}
    # Skip platform runtime jobs only for known editorial inputs. Unknown
    # paths, empty ranges and missing history all retain runtime coverage.
    editorial = {"README.md", "CHANGELOG.md", "RELEASING.md", "CONTRIBUTING.md", "AGENTS.md",
                 ".github/pull_request_template.md"}
    runtime = not paths or any(p not in editorial and not (
        p.startswith("docs/devlog/entries/") and p.endswith(".md")) for p in paths)
    yield f"runtime={str(runtime).lower()}"
    for name, step, extra in [
        ("vobot", "vobot-python", set()),
        ("apple", "apple-macos", {".github/workflows/apple-test.yml", ".github/workflows/apple-release.yml",
                                 "docs/appstore-metadata-draft.md"}),
        ("android", "android", {".github/workflows/android-test.yml"}),
    ]:
        # Native paths are files or directory prefixes. A future, more complex
        # glob or a missing path list must run the suite until we support it.
        patterns = inputs.get(step)
        selected = not paths or not patterns or bool(paths & (common | extra))
        for pattern in patterns or []:
            if pattern.endswith("/**") and "*" not in pattern[:-3]:
                selected |= any(path.startswith(pattern[:-2]) for path in paths or ())
            else:
                selected |= "*" in pattern or pattern in (paths or ())
        yield f"{name}={str(selected).lower()}"


if __name__ == "__main__":
    # A push replaces the old tip, while a PR is relative to its merge base.
    separator = ".." if os.getenv("GITHUB_EVENT_NAME") == "push" else "..."
    diff = subprocess.run(["git", "diff", "--no-renames", "--name-only", "-z",
                           sys.argv[1] + separator + sys.argv[2]], stdout=subprocess.PIPE)
    paths = None if diff.returncode else {os.fsdecode(p) for p in diff.stdout.split(b"\0") if p}
    print(*select(paths), sep="\n")
