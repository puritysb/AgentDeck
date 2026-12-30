"""Allow omissions only for ordinary files outside both Swift extraction builds."""
import re
import subprocess
import sys


def unrelated(path):
    # apple/project.yml also reads generated models, shared/glance-raster,
    # design assets and bridge fonts. Keep those trees and unknown inputs in scope.
    if path in (b"README.md", b"SECURITY.md", b"CONTRIBUTING.md", b"CODE_OF_CONDUCT.md",
                b"CHANGELOG.md", b"RELEASING.md", b"AGENTS.md", b"pnpm-lock.yaml",
                b"package.json", b"scripts/verification-catalog.json"):
        return True
    if path.startswith((b"docs/", b".claude/rules/")):
        return path.endswith(b".md") and path != b"docs/appstore-metadata-draft.md"
    if re.fullmatch(rb"\.github/workflows/(android|apple|esp32|npm|streamdeck|ulanzi)-release\.yml", path):
        return True
    if re.fullmatch(rb"integrations/vobot/AgentDeck/resources/[\w.-]+\.png", path):
        return True
    if path == b"bridge/src/glance-frame.ts":
        return False
    if path in (b".github/workflows/security-scan.yml", b".github/workflows/security-health.yml",
                b"scripts/security-pipeline-health.mjs", b"scripts/release-review.json",
                b"security/osv-scanner.toml", b"security/audit-policy.json", b"scripts/python-audit.mjs",
                b"scripts/report-locales/ko.json", b"scripts/report-locales/ja.json"):
        return True
    # Only ordinary files in known non-Apple projects. Never omit Swift sources.
    return re.fullmatch(
        rb"(android|esp32|plugin|plugin-ulanzi|bridge/src|hooks|setup|services|integrations|tests|scripts/__tests__)/"
        rb"([\w-][\w.-]*/)*[\w-][\w.-]*\.(ts|tsx|js|mjs|json|py|kt|kts|xml|properties|ini|cpp|hpp|h|c|md)",
        path,
    ) is not None


def unaffected(base, merge):
    diff = subprocess.run(
        ["git", "diff", "--raw", "-z", "--no-renames", base, merge, "--"],
        stdout=subprocess.PIPE, check=False,
    )
    if diff.returncode or not diff.stdout.endswith(b"\0"):
        return False
    fields = diff.stdout[:-1].split(b"\0")
    if len(fields) % 2:
        return False
    for metadata, path in zip(fields[::2], fields[1::2]):
        if not re.fullmatch(rb":(?:100644|000000) (?:100644|000000) [0-9a-f]+ [0-9a-f]+ [AMD]", metadata):
            return False
        if not unrelated(path):
            return False
    return True


if __name__ == "__main__":
    print("unaffected=" + str(unaffected(*sys.argv[1:])).lower())
