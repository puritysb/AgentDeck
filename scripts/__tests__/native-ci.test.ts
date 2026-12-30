import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('limits the owner runner to protected master deployment and macOS tests', () => {
  const approved = (workflow: string, event: string, job: string, ref = 'refs/heads/master', protectedRef = 'true',
    role = job === 'test-macos' ? 'macos-tests' : 'deploy', attempt = '1') =>
    spawnSync('bash', ['scripts/owner-runner-start.sh'], { env: {
      AGENTDECK_RUNNER_ROLE: role, GITHUB_RUN_ATTEMPT: attempt,
      PATH: process.env.PATH, GITHUB_REPOSITORY: 'puritysb/AgentDeck', GITHUB_REF: ref,
      GITHUB_REF_PROTECTED: protectedRef, GITHUB_JOB: job, GITHUB_EVENT_NAME: event,
      GITHUB_WORKFLOW_REF: `puritysb/AgentDeck/.github/workflows/${workflow}.yml@${ref}`,
    } }).status === 0;
  expect(approved('local-deploy', 'push', 'deploy')).toBe(true);
  expect(approved('local-deploy', 'workflow_dispatch', 'deploy')).toBe(true);
  expect(approved('apple-test', 'push', 'test-macos')).toBe(true);
  expect(approved('apple-test', 'push', 'test-macos', undefined, 'true', 'deploy')).toBe(false);
  expect(approved('apple-test', 'push', 'test-macos', undefined, 'true', 'macos-tests', '2')).toBe(false);
  expect(approved('local-deploy', 'push', 'deploy', undefined, 'true', 'macos-tests')).toBe(false);
  expect(approved('local-deploy', 'push', 'deploy', undefined, 'true', '')).toBe(false);
  expect(approved('apple-test', 'pull_request', 'test-macos')).toBe(false);
  expect(approved('apple-test', 'push', 'test-macos', 'refs/heads/topic')).toBe(false);
  expect(approved('apple-test', 'push', 'test-macos', undefined, 'false')).toBe(false);
  expect(approved('apple-test', 'push', 'build-ios')).toBe(false);
  expect(approved('unknown', 'push', 'deploy')).toBe(false);
  const workflow = readFileSync('.github/workflows/apple-test.yml', 'utf8');
  expect(workflow).toMatch(/validate-submission:\s+runs-on: ubuntu-latest/);
  expect(workflow).toMatch(/github.event_name == 'push'[\s\S]*github.ref_protected[\s\S]*github.run_attempt == 1[\s\S]*'agentdeck-local-macos-tests' \|\| 'xcode-27'/);
});

it('compares catalog definitions and keeps mixed native inputs in scope', () => {
  execFileSync('python3', ['-c', `
import json, runpy
scope = runpy.run_path("scripts/product-ci-scope.py")
catalog = scope["CATALOG"]
previous = scope["catalog_steps"](json.load(open(catalog)))
def selected(*paths):
    return {s.split("=")[0] for s in scope["select"](set(paths), previous) if s.endswith("=true")}
assert selected(catalog) == set()
assert selected("esp32/src/main.cpp", "esp32/platformio.ini", catalog) == set()
assert selected("esp32/src/main.cpp", "bridge/src/device.ts") == {"runtime"}
validator = "apple/scripts/validate-appstore-submission.sh"
assert selected(validator) == {"apple"}
assert scope["submission_only"]({validator, "docs/appstore-metadata-draft.md"})
assert not scope["submission_only"]({validator, "apple/AgentDeck/Main.swift"})
assert not scope["submission_only"](None)
assert selected("android/app/src/Foo.kt") == {"android"}
assert selected(catalog, "bridge/src/main.ts") == {"runtime"}
assert selected("design/brand/antigravity-color.png") == {"apple", "runtime"}
assert selected(".github/workflows/apple-release.yml") == {"apple"}
assert selected("shared/credit-balance-vectors.json", "README.md") == {"runtime", "apple", "android"}
previous["apple-ios"]["paths"] = []
assert selected(catalog) == {"apple"}
assert selected(catalog, "android/app/src/Foo.kt") == {"apple", "android"}
assert all(x.endswith("=true") for x in scope["select"]({catalog}))
`]);
});

it('requires the exact tree, tested base, workflow and all runtime results for reuse', () => {
  execFileSync('python3', ['-c', `
import runpy
from unittest.mock import Mock, patch
scope = runpy.run_path("scripts/verified-pr-runtime.py")
verify = scope["verified"]
run = dict(event="pull_request", head_sha="head", path=".github/workflows/ci.yml",
           conclusion="success", status="completed", id=42, run_attempt=2)
step = dict(name="Verified against base", conclusion="success")
jobs = [dict(name=n, conclusion="success", steps=[step]) for n in scope["REQUIRED"]]
def check(tree="same", changes="", before="base", ancestor=0):
    evidence = Mock(side_effect=[{"workflow_runs":[run]}, {"jobs":jobs}])
    git = Mock(side_effect=["base head", "same", tree, changes])
    with patch.dict(verify.__globals__, api=evidence, output=git), patch("subprocess.run", return_value=Mock(returncode=ancestor)):
        return verify(before, "merge")
assert check() == 42
assert not check(tree="changed")
assert not check(changes=".github/workflows/ci.yml")
assert not check(before="other")
assert not check(ancestor=1)
for key, wrong in [("event","push"), ("path","other"), ("head_sha","other"), ("conclusion","cancelled")]:
    with patch.dict(run, {key:wrong}):
        assert not check()
with patch.dict(step, name="Verified against stale"):
    assert not check()
for job in jobs:
    with patch.dict(job, conclusion="skipped"):
        assert not check()
`]);
});
