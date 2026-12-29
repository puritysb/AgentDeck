# 2026-12-29 — Why a one-line fix took an hour to verify

The same `verify:full` steps took 1 h 42 min in one worktree on
December 28 with no other recorded run, and 9 h 25 min in another that started within a minute of a
`verify:quick` and a `verify:changed` elsewhere. In that overlap macOS Release went
from 702 s to 7,233 s and the simulators from 220 s to 2,089 s. Cache state
also differed, so these are not a controlled comparison. Nothing in the
runner stopped the overlap.

Four more causes, measured on an M-series Mac with ten cores:

- Any file under `apple/` selected five app builds. Uncontended, they added up to
  4,024 s. Three of them are optimized variants of code the other two compile,
  and pull request CI builds those variants too.
- `BridgeConnectionLifetimeTests` holds a socket for 125 s. That is 44% of the
  283 s XCTest run (1,749 tests).
- XcodeGen names the group for `../` after the checkout folder and derives IDs
  from it. Every verification in a worktree rewrote `project.pbxproj`, so the
  next run treated the build settings as changed. Generating through a link
  called `AgentDeck` gives byte-identical output in two worktrees.
  XcodeGen's `--project-root` did not matter; entering the linked directory did not help.
- Running `verify:changed` and then `verify:quick` repeated every shared step.

With the change, a one-line edit in `DaemonServer.swift` verifies in 3 min 28 s
(3 min 8 s of it XCTest) on a warm cache. The five builds above were cold, so the
ratio is not like for like. The first XCTest run failed
`testAWebPageOnThisMachineIsRefusedAtTheHandshake` with a 401 while other work ran,
and passed on the next run with the same code. The likely cause is the
local account check timing out under load, which #948 made rarer. We did not trace
this occurrence.

One gap went the other way. `vitest related shared/src/protocol.ts` found three
test files, because the other packages import `@agentdeck/shared` from `dist`.
A shared source now runs the whole suite in the changed tier.

Rejected: running XCTest in parallel (the suite shares ports and process-wide
state), sharing derived data between worktrees (absolute paths make it rebuild),
and narrowing `paths` in the catalog, which also selects the hosted jobs.

The rules are in the [verification guide](docs/testing.md#keeping-local-runs-short).
