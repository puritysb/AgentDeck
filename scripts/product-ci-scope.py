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
    for name, step, extra in [
        ("apple", "apple-macos", {".github/workflows/apple-test.yml", ".github/workflows/apple-release.yml",
                                 "docs/appstore-metadata-draft.md"}),
        ("android", "android", {".github/workflows/android-test.yml"}),
    ]:
        # Native paths are files or directory prefixes. A future, more complex
        # glob or a missing path list must run the suite until we support it.
        patterns = inputs.get(step)
        selected = paths is None or not patterns or bool(paths & (common | extra))
        for pattern in patterns or []:
            if pattern.endswith("/**") and "*" not in pattern[:-3]:
                selected |= any(path.startswith(pattern[:-2]) for path in paths or ())
            else:
                selected |= "*" in pattern or pattern in (paths or ())
        yield f"{name}={str(selected).lower()}"


if __name__ == "__main__":
    diff = subprocess.run(["git", "diff", "--no-renames", "--name-only", "-z",
                           f"{sys.argv[1]}...{sys.argv[2]}"], stdout=subprocess.PIPE)
    paths = None if diff.returncode else {os.fsdecode(p) for p in diff.stdout.split(b"\0") if p}
    print(*select(paths), sep="\n")
