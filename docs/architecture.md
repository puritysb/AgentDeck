---
id: arch.overview
title: System Architecture
description: Monorepo layout and the core abstractions — BridgeCore, PtyAdapter, AgentAdapter, device modules, plugin connection model.
category: Engineering
locale: en
canonical: true
status: stable
owner: Bridge maintainers
reviewed: 2026-08-19
revision: 2026-12-19
source_of_truth: docs/architecture.md
validators: [pnpm build, pnpm test]
---
# Architecture

Core bridge architecture, adapter hierarchy, and module system. See [daemon.md](daemon.md) for the daemon hub design and [plugin-conventions.md](plugin-conventions.md) for plugin internals.

## Monorepo layout

- **bridge/** — Node.js server: Daemon (sole hub for all clients, mDNS, device modules) + legacy managed Session Bridge (PTY transport, hook HTTP, state machine; a long-term compatibility path, [#273](https://github.com/puritysb/AgentDeck/issues/273)). BridgeCore (shared infra), lifecycle/event adapters, terminal UI observers, WebSocket server, voice (Apple on-device Speech via the bundled helper), usage API client, auth token, SSE broadcast, TUI dashboard (`tui/`)
- **plugin/** — Stream Deck plugin for buttons and encoders. [package.json](../plugin/package.json) declares the JavaScript SDK dependency. The separate [manifest](../plugin/bound.serendipity.agentdeck.sdPlugin/manifest.json) declares the host SDK level.
- **shared/** — TypeScript types and utilities shared between bridge and plugin (protocol, states, timeline, adapter interfaces, `format-utils` time/count/bytes formatters, `timeline-summarizer` extractTopicHint/cleanLLMOutput, `deduplicateEntry` pipeline, `session-utils` stateRank/sortSessions/assignDisplayNames — 세션 정렬/번호 공통 유틸리티, 6곳에서 import)
- **hooks/** — Claude Code CLI hook installer for `~/.claude/settings.json` (the App Store opt-in UI writes the same user-global file, user-selected), Codex lifecycle hook installer for `~/.codex/config.toml`, and OpenCode observer plugin installer for `~/.config/opencode/plugins/agentdeck.js`
- **config/** — Default settings and prompt templates
- **setup/** — npm setup package: `npx @agentdeck/setup` one-command installer
- **android/** — Jetpack Compose launcher app: e-ink monitoring + interactive Deck control (CremaS, Onyx, Kobo, tablets)
- **apple/** — SwiftUI Multiplatform app: iPhone/iPad/macOS dashboard + Deck control (App Store distribution). macOS includes an **in-process Swift daemon** (`AgentDeck/Daemon/`) with HTTP/WS, mDNS, native Serial/Pixoo/Timebox/iDotMatrix modules, WiFi ESP32 presence, Gateway proxy, and timeline/APME support. It has no Node.js dependency and never launches sessions; Claude hooks are installed only through the explicit user-consent file picker. D200H is driven only by the external Ulanzi Studio plugin; no direct-HID implementation or USB entitlement remains in the app. External Node-daemon-only capabilities are shown through progressive enhancement when `DaemonService.isUsingExternalDaemon` is true. The previous **Launch Session** entry point was removed on 2026-05-10; App Store builds never create Terminal windows, scripts, AppleScript prompts, or child processes. See [appstore-feature-matrix.md](appstore-feature-matrix.md) for the canonical tier split.
- **esp32/** — PlatformIO Arduino firmware: LVGL touch displays (ESP32-S3: 86Box 480×480, IPS 3.5" 480×320 landscape / 320×480 portrait, Round AMOLED 360×360) + WS2812B LED matrix (ESP32 classic: Ulanzi TC001 8×32). Board-specific `#ifdef`, per-board partition tables, FastLED matrix renderer bypasses LVGL entirely. IPS 3.5" supports runtime portrait↔landscape switching via `set_orientation` protocol command or Settings toggle (NVS persistent, `g_screenW`/`g_screenH` runtime globals)

## Language/tooling

- **pnpm workspaces** for monorepo management
- **ES modules** throughout (type: "module")
- **Node16 module resolution** in TypeScript

## BridgeCore

`bridge/src/bridge-core.ts` — Shared infrastructure class used by both `startSession()` (index.ts) and `startDaemon()` (daemon-server.ts). Contains StateMachine, WsServer, UsageTracker, DisplayMonitor, OllamaProbe, state caches, and common event wiring. Eliminates ~600 lines of duplication.

## PtyAdapter hierarchy

`bridge/src/adapters/pty-adapter.ts` — Transport base for legacy managed
agent terminals. Subclasses implement `getDefaultCommand()`, terminal UI
observation, and agent-specific input handling. PTY output is not a lifecycle
authority. This hierarchy remains as a long-term compatibility path (#273);
new ordinary-session features target daemon-first observed sessions.

- `ClaudeCodeAdapter` uses hooks for lifecycle/transcript response capture and a terminal UI observer only for real mode/diff/options/cursor affordances, plus Shift+Tab mode switching
- `CodexCliAdapter` uses lifecycle hooks + notify completion, with rollout-tail response capture; its terminal UI observer is limited to real approval/options detail
- `OpenCodeAdapter` extends PtyAdapter + SSE overlay (spawns `opencode --port XXXX` TUI, connects to embedded HTTP server for structured events — no TUI parsing needed)
- `MonitorAdapter` is hook-only (no PTY)

## Device module system

`bridge/src/modules/` — Pluggable `DeviceModule` interface with auto-detect. Modules include mDNS, serial, Pixoo, Timebox, and ADB. Timebox Mini Light is BLE (ISSC transparent-UART): the CLI daemon spawns `sync_ble.py`, while the App Store Swift daemon drives it natively through CoreBluetooth. D200H direct-HID was removed from both daemons; the **sole supported driver is `plugin-ulanzi/` running inside Ulanzi Studio**, with daemon connectivity derived from its WS presence. Session bridges never activate hardware modules — dashboard devices connect through the daemon. Session CLI flags are `--local` (all device modules off) and `--no-adb` only.

## Swift daemon isolation (`@DaemonActor`)

The macOS in-process daemon runs on its own global actor, **`DaemonActor`** (`apple/AgentDeck/Daemon/Core/DaemonActor.swift`) — **not** `@MainActor`. It is hosted inside the GUI app, so sharing the main executor meant SwiftUI rendering starved daemon service: a saturated main runloop left `/health` unanswered for 5s and stalled the daemon log for 24 minutes while the process stayed alive (2026-07-18).

The asymmetry in that incident — HTTP dead, WebSocket alive — is worth remembering, because it points at the wrong file if you read it too quickly. `WebSocketServer` owns the daemon's **only** listener and runs it on its own `ioQueue`, so accept and frame I/O kept working. Plain HTTP arrives on that same listener and is delegated to `HTTPServer.handle(request:on:)`, whose route handlers dispatch into `DaemonServer` — which was `@MainActor`. Requests were accepted and then starved. `HTTPServer.start(port:)` and its `NWListener` exist but are called only from tests; they were not involved. Debug listener behaviour in `WebSocketServer`, and handler starvation here.

**Rule for new code**: a type that holds daemon state is `@DaemonActor`. UI-facing types stay `@MainActor` and are reached with `await`. Today `DaemonServer`, `StateMachine`, `ModuleManager`, `ApmeCollector`, `OpenCodeObserver` and `ESP32WifiOtaManager` are `@DaemonActor`; `DaemonVoiceAssistant` (AVAudioEngine / SFSpeechRecognizer / AVSpeechSynthesizer), `ReviewPanelPresenter` and `DaemonService` (`@Published`) stay `@MainActor`.

A *global* actor rather than making `DaemonServer` an `actor`: the daemon is not one object, and its collaborators expose synchronous value-returning methods (`transition() -> Bool`, `activeTaskId`) taking non-Sendable `[String: Any]`. Independent actors would force `await` across ~105 call sites; plain classes have no isolation for `Task {}` to inherit. One shared global actor keeps calls between them synchronous and preserves isolation inheritance exactly as it behaved under `@MainActor`.

**Trap — C callbacks.** A `@convention(c)` callback written *inline* inside an isolated method statically inherits that method's isolation. A function pointer cannot carry isolation, so Swift compiles an executor assertion into its entry; when the callback fires on some other queue the process aborts with `Incorrect actor executor assumption`. The IOKit power notification hit exactly this. Declare such callbacks at **file scope** (see `daemonWakeCallback` in `DaemonServer.swift`) and hop with `Task { @DaemonActor in … }`. Swift 6 mode verifies data-race safety but cannot see this — it is a runtime-only failure.

Regression tests: `HTTPServerMainThreadStallTests` (transport must accept while main is blocked) and `DaemonActorIndependenceTests` (daemon work must progress while main is blocked).

## Cross-platform SSOT catalogue

Every row is defined in its canonical source first and generated or mirrored outward behind a drift gate — never introduced as a per-platform literal. The headline rule lives in
AGENTS.md § Key Conventions ("Cross-platform rules are SSOT-first"); this is the index, and four rules govern every row (moved here verbatim from the root map on 2026-09-29):

- **A comment-only edit still drifts** — JSDoc is carried into the Swift/Kotlin mirrors, and it also moves a `SYNC-HASH` blob hash, so grep `SYNC-HASH <path>` for every pin before editing any pinned origin.
- **A generated or derived value is never a merge side**: when a `SYNC-HASH` pin or any generated mirror conflicts during a rebase/cherry-pick, neither branch's value is authoritative — both are stale the moment the pinned origin is resolved. Recompute from the resolved file (`git hash-object <pinned-path>`) and only then stage it; picking `--ours`/`--theirs` lands a pin that matches no file on disk and the gate goes green on a lie only if you are unlucky.
- **Two SSOTs may split one table only over disjoint column sets bound by one gate**, never as a second copy (`shared/src/esp32-boards.ts` machine columns vs `docs/hardware-compatibility.md` human columns).
- **Never add a new hand mirror** — the remaining debt is listed below.

| Canonical source | Generator | Gate / note |
|---|---|---|
| `design/brand/agentdeck-icon.png` + `scripts/generate-app-icons.mjs` (export sizes and alpha policy) | `pnpm generate-app-icons` → Apple asset catalogs, Android mipmaps/drawable, Pages/README image and full-colour deck plugin marks | `scripts/__tests__/app-icons.test.ts` verifies pixel drift, dimensions and opaque Apple / transparent portable exports. Historical versioned listing artwork is unchanged. |
| `shared/src/daemon-recovery.ts` (opt-in cold-recovery filenames, SQLite schema and commit limits) | `pnpm generate-daemon-parity` → native constants | `daemon-recovery.test.ts`, `DaemonRecoveryTests` and signed `--cold-recovery` lifecycle acceptance. Schema v2 preserves both conflict snapshots behind explicit, revision-fenced choices; producer content checks and durable cursor ACK prevent stale approval replay. Credentials and original records are excluded. |
| `shared/src/daemon-configuration.ts` (minimized pin/Pixoo snapshot, limits and capability) | `pnpm generate-daemon-parity` → native constants; native Codable/validation mirror | `shared/daemon-configuration-vectors.json` replayed by Node and `DaemonConfigurationTests`, including revision SHA-256, strict types and exclusions. Actual CLI and native editors route to the active owner; no credentials or source grants. |
| `shared/src/daemon-parity.ts` (takeover lease, local aggregate checkpoint/receipt limits, runtime identity, Kiro boundaries, how long a quiet observed session stays listed, and daemon discovery/fallback window) | `pnpm generate-daemon-parity` → `DaemonParityRules.generated.swift`; Node registry delegates to the shared parser | `daemon-parity.test.ts` executes common policies and port-window vectors in Node/Swift; default discovery is unchanged and isolated fallback stays in the selected window. `daemon-checkpoint.test.ts` and `DaemonCheckpointTests` gate aggregate-only admission, receipt hashes, stale generations and corrupt-file preservation. |
| `shared/src/daemon-relay-policy.ts` (v1 limits, typed row fields, heartbeat/TTL and reconnect bounds) + `bridge/src/daemon-relay.ts` (routing/Node control allow-list) | `pnpm generate-daemon-relay` → `DaemonRelayPolicy.generated.swift`; Node imports the same policy | `daemon-relay-sync.test.ts` executes Node/Swift row and every canonical relay command-routing vector; `daemon-relay-native.test.ts` connects the production native relay/network/auth components to real Node peers in both directions; `DaemonRelayTests` covers native lifecycle, consent, stale and control gates. |
| `shared/src/ci-provider-policy.ts` + `shared/src/ci-wait.ts` (GitHub transport/freshness bounds and explicit watch identity) | `pnpm generate-ci-provider` → `GitHubCIPolicy.generated.swift`; existing `generate-ci-wait` also emits head enumeration/close for native polling | `ci-wait-sync.test.ts` gates generated policy and runs 63 response/6 aggregate verdict vectors against Node; `GitHubCIProviderTests` covers authorization, Keychain consent/restart, identity/page/head guards, bounded polling, stale, account change and late replies. |
| `shared/glance-frame-policy.json` + `bridge/src/glance-frame.ts` (geometry, layout units, icons, Bayer thresholds, font/renderer identity); `shared/glance-raster/Cargo.lock` pins the native resvg engine | `pnpm generate-glance-policy` → TS policy + `GlancePolicy.generated.swift`; macOS statically links the same resvg revision as resvg-js 2.6.2, with identical bundled fonts | `glance-frame-parity.test.ts` checks generated mirrors and executes both implementations against 29 SVG/packed/PNG vectors and daemon snapshot projections. `GlanceFrameTests` drives the actual Swift route, identity, 304 and listener auth. X4 physical acceptance is deferred to companion-app integration. |
| `shared/src/pocket-policy.ts` (adaptive selection weights, retention, card byte budgets and opaque ID grammar) + `bridge/src/pocket-autonomy.ts` (reference behavior) | `pnpm generate-pocket-policy` → Swift `PocketPolicy.generated.swift`; native `PocketAutonomy` mirrors state and selection | `pocket-autonomy-parity.test.ts` replays shared `pocket-autonomy-vectors.json` against the real Node and compiled Swift engines, including Unicode fingerprints, feedback, expiry and actual file reloads; `PocketAutonomyTests` replays the same golden vectors and actual Feed/Outbox handlers. Runtime state stores only aggregates and opaque IDs. |
| `hooks/src/opencode-install.ts` (native observer template, filenames, ownership and observation-only hook flag) | `pnpm generate-opencode-observer` → `apple/AgentDeck/Resources/OpenCodeObserver.json` | `opencode-native.test.ts` checks exact source/contract drift and live module receiver changes without command polling. Swift and Node suppress actionable permission IDs for `observer_only` hooks; native file tests verify ownership, preservation, update/removal and scoped access. |
| `shared/src/apme-comparison.ts` (minimum task samples and non-model/category exclusions) | `pnpm generate-apme-display-rules` → `ApmeComparisonRules.generated.swift` | `apme-display-rules-sync.test.ts` checks drift; `shared/apme-comparison-vectors.json` is replayed by the Node and Swift suites. Recommendations never fall back to another category or legacy run scores. |
| `shared/src/apme-review.ts` (activity projection SQL, task rubric and test summaries, task correction/attempt storage, bounded evidence selection and text budgets) | `pnpm generate-apme-display-rules` → `ApmeReviewRules.generated.swift` | Drift gate plus `shared/apme-evidence-vectors.json` replay in TS/Swift; real SQLite reopen and long-task prompt regressions. |
| `shared/src/apme-scorecard-sql.ts` (SQLite scorecard views, including cost per evaluated unit) | `pnpm generate-apme-display-rules` → `ApmeScorecardSQL.generated.swift` | The same SQL is imported by Node and generated for Swift; sample duplication, unknown pricing and store reopen behavior are covered by APME tests on both sides. |
| `shared/pixoo-loop-policy.json` and canonical `bridge/src/pixoo/pixoo-renderer.ts` / shared art-layout rules | `node scripts/generate-pixoo-loop-policy.mjs` and `node scripts/generate-pixoo-baked.mjs` → Node/Swift bounds, Tide slot/caption layout and compact caption glyphs and fixed bundled Pixoo pixel code | `pixoo-baked.test.ts` checks both generators and compares every RGB byte against actual Swift/JavaScriptCore; `PixooBakedTests` drives real module scheduling/payloads with bounded fixtures. |
| `shared/calendar-policy.json`, `shared/calendar-windows-zones.json` plus Glance event bounds in `shared/src/protocol.ts` (ICS subset, recurrence/fetch/cache limits) | `node scripts/generate-calendar-policy.mjs` → Node/Swift calendar policy | `calendar.test.ts` executes actual Node/Swift parser, URL and cache vectors; `CalendarTests` covers consent, Keychain, revocation and aggregate-only Pocket storage. |
| `shared/antigravity-observation-policy.json` (JSONL identity, read-only SQLite activity queries, status enums, metadata and freshness bounds) | `pnpm generate-antigravity-observation` → Node/Swift policy | `antigravity-observation.test.ts` executes both parsers/readers on shared vectors; `AntigravityObservationTests` covers scoped consent, restoration, renewal, revocation, rotation and unknown/stale refusal. |
| `shared/apme-retention-policy.json` (payload-only age predicate, scope, batch size and vacuum space gate) | `pnpm generate-apme-retention` → Node and Swift retention policy | `apme-retention-parity.test.ts` checks drift and executes both SQLite implementations against Unicode/NUL fixtures; `ApmeRetentionTests` covers history preservation, stale preview refusal, rollback, WAL, contention and temporary-store compaction. |
| `shared/apme-read-indexes.json` (APME metadata read plans) | `pnpm generate-apme-read-indexes` → Node and Swift index migrations | `apme-work-board-plan.test.ts` checks generated drift and real query plans; `apme-background-plan.test.ts` and `ApmeHotReadPlanTests` pin queue and native SQLite plans. |
| `shared/src/connection-status.ts` (native recovery labels) | `node scripts/generate-connection-labels.mjs` → existing Swift/Kotlin lexicons | `connection-status.test.ts` checks generated label drift; native connection tests cover selection, approval and recovery. |
| `shared/src/dot-appearance.ts` pearl geometry and habitat phase rules + `shared/src/dot-pixels.ts` | `pnpm generate-dot-contract` → native Swift/Kotlin/C++ constants and Swift pixel painter; Blender `assets/terrarium/build-dot-pearl.py` → Android pearl GLB | Dot appearance/pixel tests, native common-resident tests, Android asset contract; availability never creates observed work. |
| `shared/src/protocol.ts` (`DeckAssistant`) and `shared/src/agent-connector.ts` | The local plugins advertise at most one Muse and one Pickle receipt. Node and Swift forward bounded snapshots on private `sessions_list` only. Apple and Android prefer the optional 32 × 32 RGBA portrait and keep the 16 × 16 version for older peers and monochrome paper. Compact links carry only the 8 × 8 RGB332 tile when space permits. The launcher keeps the original PNG local. | Protocol generation, assistant registry and tile tests, Swift surface and Android decoding tests, ESP32 assistant snapshot tests. |
| `shared/src/external-tasks.ts` and `design/brand/` | `pnpm generate-external-tasks` generates the service marks and native constants. `externalWork` projects current tab and hook observations, authorized Dot reports and active Muse/Pickle receipts without changing session identities. | `external-task-art.test.ts` checks generated output. Registry tests exercise ownership, expiry and legacy fields. The hub suite runs a real native host and short-lived CLI hooks. |
| `shared/src/deck-prompts.ts` | Deck decision bindings and page capacity, mirrored by the Swift D200H preview | Ulanzi prompt tests and preview SYNC-HASH gate. |
| `shared/dot-report-priority-vectors.json` | Equivalent selection in the TypeScript relay and Swift host | Relay priority tests and Swift Dot hosting tests. |
| `shared/src/dot-deck.ts` | Both deck plugins consume one reservation/status SVG implementation; native D200H preview reservation mirror | Deck layout tests and preview SYNC-HASH drift gate; native Dot tests. |
| `shared/src/session-utils.ts` (independent top-level display identities) | Existing Swift roster and D200H preview projections; aquarium groups only exact identities | `shared/codex-display-vectors.json` replayed by TS and Swift; production roster/deck/focus and aquarium regressions. Project, weight and process membership never establish parentage; actual children are reduced by the observation layer. |
| `shared/src/session-labels.ts` (same-project deck tags, #544) | Direct TS import in Stream Deck and Ulanzi; hand-ported into the native D200H preview (`D200HLayoutModel.sessionDeckLabels` / `sessionTag` / `deckLabel`) | `session-labels.test.ts`, `session-slot-manager.test.ts` and shared `session-display-name-vectors.json` (normalization, Unicode cap and native replay); the preview port is behind a `SYNC-HASH shared/src/session-labels.ts` pin (`check-preview-mirror-sync.mjs`) and mirrored by `ProtocolTests.testD200HPreviewMirrorTagsSameProjectSessions`. Presentation only, never an identity key. |
| `shared/src/dot-rules.ts` + `shared/src/dot-interactions.ts` + `services/dot-relay/src/contracts.ts` | `pnpm generate-dot-contract` → Swift budgets, local MCP host/ports/public-client contract, relationship stages and bundled JSON schemas | `native-contract.test.ts` checks all generated budgets, event and tool schemas; `DotDirectHostingTests` exercises the native consumer. The loopback OAuth client rules (registered redirects, metadata-document URLs and port-agnostic redirect matching) are hand-mirrored in `DotOAuth.swift` and pinned by `shared/dot-oauth-client-vectors.json`, replayed by `local-oauth.test.ts` and `DotDirectHostingTests`. |
| `shared/src/timeline.ts` (scheduled evidence exact dedup) | Swift `DaemonTimelineStore.add` mirrors the session boundary and absolute 8-second window | Shared `timeline-ci-dedup-vectors.json` runs in TS and native XCTest: concurrent sessions retain independent CI annotations, repeated same-session evidence is deduplicated, legacy unattributed rows retain content dedup. |
| `shared/src/ci-wait.ts` (CI command intent and bounded hook lifecycle; #433) | `pnpm generate-ci-wait` → `CiWaitRules.generated.swift`, Hermes observer `ci-wait-rules.json`, Kotlin/C++ CI visual mirrors; Node and Swift daemons emit optional `SessionInfo.waitingOn` | Byte drift gate + command and lifecycle JSON vectors executed in TS and Swift (Vitest on macOS and native XCTest). Source-hook aliases normalize at the tracker boundary, including OpenCode and Interrupt. Strict identity, invocation matching, normalized Hermes intent with hashed tool IDs, background Stop retention, expiry and explicit wire clearing; Node GitHub/process evidence has separate tests. Shared accounting vectors pin union/clipping of foreground spans; background spans do not subtract active time. Original Octocat PNG → `assets/terrarium/build-ci-companion.py` → native USDZ/GLB and unchanged Canvas sprite preserves source artwork; `shared/src/terrarium-rules.ts` owns per-session orbit geometry and UTF-8 phase seeds. Official GitHub SVG-derived compact glyphs and stable phase IDs reach firmware surfaces. Hardware and real-agent receipts remain acceptance gates. |
| `bridge/src/compact-session-labels.ts` | `node bridge/generate-compact-session-labels.mjs` → Swift serial projection | Generator drift check and `shared/compact-session-label-vectors.json` replayed by Node/Swift; names are presentation only, IDs and folding keys unchanged. Firmware `ui/companion/session_glance.h` is consumed directly by the small-screen renderers and host-tested. |
| `shared/src/matrix-expression.ts` + `bridge/src/pixoo/matrix-art.ts` | `pnpm generate-matrix-expressions` | BLE robot-face/agent-world policy and RLE Swift frames. `matrix-expression.test.ts` gates generated drift and executes Swift and Node against identical wire-event sequences, comparing every RGB pixel. |
| `shared/project-name-vectors.json` | Existing Node `project-name.ts` / Swift `ProjectNameResolver` filesystem resolvers | Both suites replay the same linked-worktree, relative/absolute pointer, submodule and unreadable-metadata fixtures. Worktrees display `Repository · worktree-folder`; the suffix disambiguates independent worktrees; it never establishes session parentage. |
| `shared/src/openclaw-session-key.ts` (OpenClaw steering key: which Gateway session the deck's prompt/stop/settings target) | `pnpm generate-openclaw-session-key-rules` → `OpenClawSessionKeyRules.generated.swift` | `openclaw-session-key-sync.test.ts` byte gate; `shared/openclaw-session-key-vectors.json` replayed by `openclaw-session-key.test.ts` and `OpenClawSessionKeyRulesTests`. |
| `shared/src/session-web-link.ts` (Session Island web links: OpenClaw Control UI chat path from a Gateway URL and session key, Hermes dashboard Sessions page) | Hand mirror `apple/AgentDeck/App/SessionWebLinkRules.swift` | `session-web-link.test.ts` replays `shared/session-web-link-vectors.json` and checks the Swift constant and test wiring; `SessionWebLinkRulesTests` replays the same vectors. |
| `shared/src/claude-background-jobs.ts` (Claude Code background-job spare / PTY host / forked job, by argv) | `pnpm generate-claude-background-jobs` → `ClaudeBackgroundJobRules.generated.swift` | `claude-background-jobs-sync.test.ts` byte gate; `shared/claude-background-job-vectors.json` replayed by `claude-background-jobs.test.ts` and `ClaudeBackgroundJobRulesTests`. |
| `shared/src/claude-statusline.ts` (Claude Code status-line relay: window parse, per-session replay/order, bounded OAuth revalidation, repaint threshold) | `pnpm generate-claude-statusline-rules` → `ClaudeStatuslineRules.generated.swift` | `claude-statusline-sync.test.ts` byte gate; `shared/claude-statusline-vectors.json` replayed by `claude-statusline.test.ts` and `ClaudeStatuslineRulesTests`. The relay snippet itself is the hook installers' three-writer rule (observed-sessions.md). |
| `shared/src/hook-harness.ts` (which harness a hook POST came from: a Codex payload on an unprefixed endpoint routes to its `codex_*` event; one Codex event instance is ingested once) | `pnpm generate-hook-harness` → `CodexHookHarness.generated.swift` | `hook-harness-sync.test.ts` byte gate; `shared/hook-harness-vectors.json` (verbatim codex-cli 0.160.1 captures) replayed by `hook-harness.test.ts`, `codex-hook-replay.test.ts` and `CodexHookHarnessTests`; the Node daemon e2e replays the same captures over HTTP. |
| `shared/src/codex-approval-hold.ts` (Codex device approvals: full-rollout reviewer evidence, overlapping scan blocks and read deadline, hold header and remaining budget, eligibility, decision body, the Allow / Deny option press a deck sends, the events that end a hold) | `pnpm generate-codex-approval-hold` → `CodexApprovalHoldRules.generated.swift` | `codex-approval-hold-sync.test.ts` byte gate; `shared/codex-approval-hold-vectors.json` replayed by `codex-approval-hold.test.ts` (shared and bridge) and `CodexApprovalHoldTests`. The hold handler command itself extends the existing two-installer Codex hook mirror (`hooks/src/codex-install.ts` / `CodexConfigInstaller.swift`); the same vectors pin it byte-for-byte (`posixHoldCommand`, `posixPermissionRequestGroup`), since Codex hashes it for trust. |
| `apple/AgentDeck/Terrarium/AquariumResidents.swift` + `TerrariumRenderer.swift` | `node scripts/generate-background-presentation.mjs`; Blender `assets/terrarium/export-android-background-buddies.py` | Established Apple jar dimensions and Canvas paths → generated Kotlin; Apple 3D mesh source/GLB digest gate; `BackgroundWorkTest` covers depth, period, count changes, retention and reduced motion. |
| `shared/src/background-work-presentation.ts` | `node scripts/generate-background-presentation.mjs` | Device count bounds, exact count/status labels and bounded LCD/LED motion timing → Kotlin, Swift and allocation-free C++. `background-work-presentation.test.ts` gates drift and unknown/zero/reconnect semantics; Android `BackgroundWorkTest` covers completion transitions. |
| `shared/src/background-work.ts` (agent-agnostic background-work tracker + `<agent>_background_*` hook vocabulary) | `pnpm generate-background-work` → `BackgroundWorkTracker` / `BackgroundWorkHooks` block in `CoordinationTracker.swift` | `background-work.test.ts`: generated drift gate and `shared/background-work-vectors.json` (OpenCode plugin v4 and Hermes observer v2 payloads) replayed through Node and the extracted Swift block. Absent = unknown, explicit 0 = finished, start/finish-fed items carry a stale bound so a lost finish is reaped. |
| `bridge/src/codex-background-terminals.ts` (Codex background terminals read from the rollout) | Hand mirror `CodexBackgroundTerminals` between `BEGIN/END CODEX BACKGROUND TERMINALS` in `CoordinationTracker.swift` | `codex-background-terminals.test.ts` replays `shared/codex-background-terminal-vectors.json` (real rollout records) and one scripted lifecycle through Node and the extracted Swift block. A count needs a live Codex pid; a start that scrolls out of the read window is retained. |
| `bridge/src/claude-background-tasks.ts` (Claude hook background snapshots) | `node bridge/generate-claude-background.mjs` → Swift reducer in `CoordinationTracker.swift` | `claude-background-tasks.test.ts`: generated drift and executable Node/Swift lifecycle parity. Explicit background work projects an idle observed parent as working without reopening its turn or synthesizing a subagent; absent/malformed snapshots retain the last observation. |
| `bridge/src/ips10-roster.ts` | `node bridge/generate-ips10-roster.mjs` | `ips10-roster.test.ts`: generated Swift kernel drift and executable Node/Swift parity; bounded attention pinning and fair roster paging. |
| `shared/src/sample.ts` (`RelationEvent.relationId`) | Existing Node/Swift sample serializers | `shared/collaboration-identity-vectors.json` replayed through both collectors and stores (`apme-collector.test.ts`, `CollaborationIdentityPersistenceTests`); Swift projection checks that closing one of two identically named jobs leaves the other open. |
| `bridge/src/dashboard-providers.ts` provider vocabulary | `node scripts/generate-dashboard-providers.mjs` | `dashboard-providers-sync.test.ts` checks native validators/order and complete menu coverage; persistence tests keep explicit empty membership across initialization. |
| `shared/src/protocol.ts` | `pnpm generate-protocol` | vitest drift gate; Swift + Kotlin types. [Prompt decision tests](../bridge/src/__tests__/prompt-decisions.test.ts) also check the Swift receipt limit against `PROMPT_DECISION_HISTORY_LIMIT`. |
| `shared/src/terrarium-rules.ts` (including aquarium daylight, lunar phase, seasonal and weather rules) | `pnpm generate-terrarium-rules` | vitest drift gate; see below |
| `shared/src/states.ts` (state-machine transition table) | `pnpm generate-state-transitions` | vitest drift gate. A row present in one daemon and absent in the other is a session that wedges in `AWAITING_*` on one platform and recovers on the other, with nothing in either log saying why. A transition's rationale rides the SSOT as its `note` field so the mirror cannot restate and then contradict it; the generated file carries `#if os(macOS)` because it lives under `Daemon/` |
| `shared/src/esp32-boards.ts` (machine half of the board table: chip family, flash size/mode/freq, bootloader offset, upload baud, esptool flags, OTA capability, CLI aliases, `webFlash` evidence) | `pnpm generate-esp32-board-matrix` | GENERATES the `esp32-v*` release matrix; `--check` cross-checks `esp32/platformio.ini`, the spec sheet, `bridge/src/cli.ts` and the alias table in `docs/esp32.md`; gated in `design-system.yml`. The board set used to be hand-written in four places with a gate on one edge, and a board missing from the release matrix ships no firmware while nothing fails — how `t_embed`, `t_display_pro` and `esp32_c6_147` had no binaries at 1.0.1 |
| `shared/src/esp32-boards.ts` (`ESP32_USB_VENDOR_IDS`, supported USB serial bridge vendors) | `pnpm generate-esp32-board-matrix` → vendor region in `ESP32Serial.swift`; Node imports the shared set | `esp32-boards.test.ts` checks generated Swift bytes and detects changed membership; Node/Swift serial tests cover supported, foreign and unknown vendors. A failed vendor lookup retains pattern-based discovery. |
| `shared/src/esp32-wifi-provision.ts` (which serial ESP32 gets a `wifi_provision`, an operator's request included; the credential id that lets a parked board say it already holds the daemon's credentials; `wifiCredentialsProblem`, which credentials a board can use at all; and the ack ledger, which provision a `wifi_provision_ack` answers) | `pnpm generate-esp32-wifi-provision-rules` → `ESP32WifiProvisionRules.generated.swift` (decision, credential check + CryptoKit HMAC, ack ledger) and `esp32/src/net/wifi_cred_id.generated.h` (id length, what a board may store) | `esp32-wifi-provision-sync.test.ts` byte gate, which also greps the Swift test wiring and both firmware `device_info` builders; `shared/esp32-wifi-provision-vectors.json` replayed by `esp32-wifi-provision.test.ts`, `esp32-wifi-cred.test.ts` (node:crypto) and `ESP32WifiProvisionRulesTests` (CryptoKit). The board-side write order is host-tested by `esp32/sim/tests/wifi_cred_id_test.cpp` |
| `shared/esp32-wifi-setup-vectors.json` (`GET`/`POST /esp32/wifi`: status, apply and refusal bodies, board rows, acks, and which request bodies are read at all) | None: the routes are each daemon's plumbing over the generated provision rules, `bridge/src/esp32-wifi-setup.ts` and `apple/AgentDeck/Daemon/Server/ESP32WifiSetup.swift` | Both suites replay every vector (`esp32-wifi-setup.test.ts`; `ESP32WifiSetupTests`, which also drives the handler the Swift routes register), and `daemon-hub.e2e.test.ts` drives the Node route on a real daemon. The shape is a contract for the pairing routes' reason: the macOS sheet and `agentdeck wifi-setup` call whichever daemon holds the port |
| `docs/hardware-compatibility.md` board table (human columns) | `scripts/sync-hardware-spec-cards.mjs` | gated in `design-system.yml`. Two SSOTs over disjoint column sets bound by one gate, never a second copy |
| `shared/src/idotmatrix-identity.ts` (BLE discovery predicate) | `pnpm generate-idotmatrix-identity` | vitest drift gate; emits the Swift CoreBluetooth mirror and the Python/bleak one, and the generated `bridge/src/idotmatrix/identity_generated.py` ships in the npm package |
| `shared/src/mdns-identity.ts` (`_agentdeck._tcp` instance name + TXT keys) | `pnpm generate-mdns-identity` | vitest drift gate. A name whose only job is to be unique per segment is worthless unless both daemons compute it identically |
| `shared/src/model-provider.ts` (which company's endpoint answered) | `pnpm generate-model-provider` | vitest drift gate; Swift + Kotlin mirrors. A Claude Code session pointed at z.ai must read the same on every surface or the badge means nothing |
| `shared/src/task-title.ts` + `shared/src/action-fold.ts` (Work-board display projections) | `pnpm generate-apme-display-rules` (emits the Swift `TaskTitleRules` / `ActionFoldRules`) | `apme-display-rules-sync.test.ts`; behavior additionally pinned by `shared/task-title-vectors.json` / `shared/action-fold-vectors.json`, replayed by both suites, since both daemons NAME tasks and serve the same Work board |
| `bridge/src/apme/task-gradeability.ts` (which closed tasks the judge may score: `no_reply` / `aborted_only` / `trivial` / `notification_only`) | `pnpm generate-apme-display-rules` (emits `TaskGradeabilityRules.generated.swift`) | From TS the generator carries only the three thresholds and the envelope tag (plus JavaScript's `\s` set, read from its own engine); the decision logic is template text in `scripts/generate-apme-display-rules.mjs`, so `apme-display-rules-sync.test.ts` byte-gates the emitted file but cannot see a rule changed on one side. The behavior gate is `shared/task-gradeability-vectors.json`, replayed by `apme-task-gradeability.test.ts` and `ApmeTaskBoundaryTests.testTaskGradeabilityMatchesSharedVectors`; both daemons decline before calling the judge. |
| `shared/src/harness-queued-message.ts` (queued-message envelope opening a prompt: `<task-notification>` / `<agent-message>` / `<cross-session-message>`) | No generator for the matcher: Swift's `isNotificationEnvelope` in `TaskGradeabilityRules.generated.swift` is template text, and `generate-apme-display-rules` carries only the tag constant (`NOTIFICATION_ENVELOPE_TAG`, from `task-gradeability.ts`) plus JavaScript's `\s` ranges, read from its own engine | A new tag or a changed `[\s>]` boundary in the TS matcher regenerates nothing and leaves `apme-display-rules-sync.test.ts` green. The cross-daemon gate is the envelope vectors in `shared/task-gradeability-vectors.json` (leading whitespace, case, attributes, BOM and NEL, Kelvin sign), replayed by both suites; `harness-queued-message.test.ts` covers all three tags on the TS side. Swift mirrors only the `task-notification` tag, for gradeability; the `injected` turn close is Node-only. |
| `shared/src/claude-permission-rules.ts` (terminal Attention admission, retired permission-hold compatibility rules and legacy Notification sentence) | `pnpm generate-claude-permission-rules` (emits `ClaudePermissionRules.generated.swift`) | vitest byte gate + `shared/claude-permission-vectors.json` |
| `shared/src/mlx-safety.ts` (resident-model selection, admission and failure cooldown) | `pnpm generate-mlx-safety` (emits `MlxSafetyRules.generated.swift`) | byte-for-byte generator drift gate plus `shared/mlx-safety-vectors.json` replayed by Vitest and XCTest. Node and Swift route MLX inference through one per-process endpoint gate. Server enforcement remains required across processes. |
| `shared/src/apme-classifier-rules.ts` (LLM-assist `task_category` classifier: prompt, label vocabulary, output cap, timeout, backend try-order) | `pnpm generate-apme-classifier-rules` (emits `ApmeClassifierRules.generated.swift`) | `shared/src/__tests__/apme-classifier-rules-sync.test.ts`. `task_category` selects the judge rubric, so the two daemons disagreeing is a score difference — Swift's classifier used to route through `callConfiguredJudge`, i.e. whatever eval judge backend the user configured, including the paid `api`/`openai` legs (#299). The backend order is local-only by construction: `api`/`openai` are not members of the SSOT array |
| `shared/src/device-snapshot.ts` | Swift `DeviceSnapshotRules.swift` mirrors the scoped TLS projection | `device-credential-native.test.ts` compares constants and replays projections; `device-tls-server.test.ts` exercises both real TLS listeners with shared persisted device authority. |
| `shared/src/device-security.ts` | Swift `DeviceSecurityRules.swift` mirrors identity and owner-transfer limits | `device-credential-native.test.ts` compares constants and replays cross-profile custody; `device-security-replica.test.ts` checks private delivery, receipt admission and interrupted transfer. |
| `shared/src/device-credentials.ts` | Swift `DeviceCredentialRules.swift` mirrors the device authority policy | `device-credential-native.test.ts` compares policy constants and executes validation, revocation, conflict and registration vectors in both runtimes. `DEVICE_CONTROL` defines the enrollment and control routes, bounds and ESP32 USB frame limits. The same test checks the Swift constants and command projections, the Android paths and the ESP32 header. Device authority remains separate from legacy pairing. |
| `shared/src/pairing-credentials.ts` | `node scripts/generate-pairing-credentials.mjs` → Swift retirement rules | Shared credential-transition vectors and generated-byte drift; positive retirement revisions never retain a legacy ring or accept older/conflicting owner state. |
| `shared/src/pairing-code.ts` | `pnpm generate-pairing-code-rules` | vitest drift gate; Swift carries the whole evaluator, Kotlin a client mirror; both native clients share the selected-host reconnect cooldown |
| `shared/src/local-trust.ts` (same-machine trust: a request whose `Host` or `Origin` shows a web page is answered as a LAN peer) | `pnpm generate-local-trust-rules` → `LocalTrustRules.generated.swift` | `local-trust-sync.test.ts` byte gate; `shared/local-trust-vectors.json` replayed by `local-trust.test.ts` and `LocalTrustVectorsTests`. Each daemon supplies its own addresses, host name and port (`localTrustOf` in `bridge/src/auth.ts`, `LocalTrust.swift`). |
| `shared/setup-status-contract.json` (the key set of `GET /setup-status`, the one cross-origin daemon route, so it must carry no secret) | none; each daemon builds the body by hand (`bridge/src/setup-status.ts`, `DaemonServer.setupStatusPayload`) | Contract replayed by `bridge/src/__tests__/setup-status.test.ts` and `SetupStatusContractTests`: exact keys, a forbidden-key pattern, `sessions` as a count or null, `claudeHooks` from a closed set. |
| `shared/gateway-setup-status.json` | `node scripts/generate-gateway-setup-status.mjs` | Vitest drift gate (`scripts/__tests__/gateway-setup-status.test.ts`); Apple integration/setup status and Android Gateway guidance. Only explicit actionable authentication states request setup; transport progress and unknown states remain neutral. |
| `shared/src/deck-idle-return.ts` and `voice-ptt.ts` | Both keypad plugins import the same idle timer and voice-key presentation | Return after 60 seconds of confirmed idle with no pending action. Voice keys preview the observed Claude delivery route. |
| `shared/src/device-controller.ts` | `node scripts/generate-device-controller-rules.mjs` → Swift/Kotlin/C++ controller rules | Key typography, known input families, held-permission choices and bounded compact-display delivery; byte drift in `device-controller.test.ts`, native serial tests and firmware host interaction tests. Explicit false capabilities survive compaction; truncated subjects/IDs are read-only. |
| `shared/src/session-settings.ts` | `pnpm generate-session-settings-rules` | Shared request deadline and UTF-16 identifier/value bounds for correlated, conversation-bound deck settings; Swift `SessionSettingsRules.generated.swift` is byte-drift checked by `session-settings.test.ts`. |
| `shared/src/daemon-parity.ts` | `pnpm generate-daemon-parity` | Node takeover negotiation/reclaim budgets derive the Swift yield lease; aggregate checkpoint bounds, receipt field order and ACK/preparation budgets are generated too; current-peer/peerless authority transitions replay `daemon-checkpoint-vectors.json` in both stores; native and legacy Kiro turn boundaries share generated tables; Node readiness and Swift takeover attachment share the runtime-acceptance predicate. `daemon-parity.test.ts` checks byte drift and executes common `shared/daemon-parity-vectors.json` through TS and Swift on macOS. Production CLI tests reject Swift as Node readiness; Kiro observer tests retain silent turns. File-only discovery can expire without synthesizing a turn end; Node's live-process census remains a different evidence source. |
| `shared/src/session-utils.ts` (`SESSION_WEIGHT_MIN/MAX`; `SESSION_ORDER_TTL_MS`/`MAX_SESSION_ORDER_PINS`) | `pnpm generate-session-weight-rules` | vitest drift gate (`session-weight-rules.test.ts`); Swift + Kotlin mirrors, D200H hand-port literals grep-gated. The weight range is a wire contract; the order-pin TTL/cap are a cross-daemon FILE contract — both daemons read and write one `session-order.json` (#273), so a pin must not live 30 days under one daemon and 7 under the other |
| `shared/src/openclaw-approval.ts` (exec-approval parser/decision vocabulary, plain-language headline and default observer scopes; existing device grants retained) | `pnpm generate-openclaw-approval-rules` | `openclaw-approval-rules-sync.test.ts`; behavior additionally pinned by `shared/openclaw-approval-error-vectors.json` and `shared/openclaw-approval-summary-vectors.json`, replayed by both suites |
| `apple/AgentDeck/RemoteObservation/RemoteObservationPersistence.swift` (`RemoteObservationPolicy`) | One Swift source compiled by both Apple PoC targets | Development-only source age, retention, queue cap and backoff; `RemoteObservationProjectionTests` / `RemoteObservationPersistenceTests` cover both reader and publisher policy. No non-Apple consumer yet. |
| `shared/src/session-utils.ts` (`OPENCODE_QUESTION_RULES`) and `shared/src/opencode-question.ts` | `pnpm generate-observed-agent-rules` → Swift bounds; hand-mirrored native parser | Byte drift gate plus `shared/opencode-question-vectors.json` replayed by Vitest and `OpenCodeDeviceQuestionTests`; exact labels, unsupported shapes and malformed input agree across daemons. |
| `shared/src/session-utils.ts` (`OBSERVED_SESSION_PREFIXES`, `rawSessionId`) | `pnpm generate-observed-agent-rules` | Observed Node IDs and Swift `codex:` IDs normalize to the same bare session identity. Byte drift gate plus native timeline filter tests and bidirectional history-query tests; dashboard inspection follows declared folded members, never project-name inference. |
| `shared/src/opencode-question.ts` (`OPENCODE_PERMISSION_CHOICES`) | `pnpm generate-observed-agent-rules` → Swift permission choices | One-time Allow/Deny labels, indices and decisions; the byte drift gate pins native rendering/dispatch to the same contract as the Node daemon and Stream Deck. |
| `shared/src/timeline-task-display.ts` (`TIMELINE_TURN_RULES`) | `pnpm generate-observed-agent-rules` → existing Swift/Kotlin timeline rule mirrors | `observed-agent-rules.test.ts` byte drift gate; native `TimelineTests` / `TimelineStoreTest` exercise tool ownership, 80 interleaved groups, concurrent runs and orphan preservation. The retained store bounds the scan; display caps apply after grouping. |
| `shared/src/session-utils.ts` (`CODEX_OTEL_METADATA_RULES`, Codex session-meta subagent predicates) | `pnpm generate-observed-agent-rules` → macOS-only Swift metadata policy | `observed-agent-rules.test.ts` byte drift gate; Node Codex OTel/rollout tests and native Codex OTel metadata tests cover bounded asynchronous lookup, explicit subagent evidence, unknown retries and late phantom retraction. No parent/census inference. |
| `shared/src/gateway-live-activity.ts` (live run state and timeline bounds/vocabulary) | `pnpm generate-gateway-live-rules` → Swift reducer template | `gateway-live-activity.test.ts` drift check; Node and `GatewayLiveActivityTests` replay `tests/parity/gateway-live/turn.json` through the production reducers |
| `shared/src/openclaw-plugin-approval.ts` (plugin-approval parser/decision vocabulary, issue #309) | `pnpm generate-openclaw-plugin-approval-rules` | `openclaw-plugin-approval-rules-sync.test.ts`. Reuses the exec mirror's `ExecApprovalDecision` Swift type rather than redeclaring the (identical) vocabulary — two independently-typed enums for one Gateway-validated union is exactly how one kind could silently accept the plain `"allow"` the other already excludes |
| `shared/src/claude-weekly-view.ts` | Direct TS import in Stream Deck and Ulanzi | `deck-usage-modes.test.ts` exercises the three-mode cycle, fixed key allocation, unavailable readings and device isolation. Apple D200H preview mirrors the default combined layout behind its existing `SYNC-HASH` gate. |
| `shared/src/usage-severity.ts` | `pnpm generate-usage-severity` | Quota severity and token-derived bright/paper colors, consumed by TS and generated C++/Swift/Kotlin; boundary, contrast and mirror-drift tests |
| `shared/src/session-state-presentation.ts` (colours from the `Session` group of `design/tokens.css`) | `pnpm generate-session-state` | Session state → tone, dark/paper colour and label/short/tiny words for every product surface; also emits `esp32/src/ui/product_palette.generated.h`, the C++ mirror of the `--ui-*`/`--brand-*`/`--session-*` tokens that ESP32 never had. `shared/src/__tests__/session-state-presentation.test.ts` gates tones, contrast, vocabulary budgets and mirror drift; `scripts/__tests__/native-palette.test.ts` ratchets raw colour literals in native and TypeScript renderer code; `shared/src/__tests__/session-slot-palette.test.ts` pins the Stream Deck/Ulanzi session key to the same working and needs-you colours |
| `shared/src/usage-presentation.ts` | `pnpm generate-usage-presentation` | Generated C++/Swift/Kotlin heading, Luna and purchased-credit selection predicates, the credit-balance formatter (vectors: `shared/credit-balance-vectors.json`), plus the C++ plan-tier stripper (`subscriptionTier`); TS shared by Stream Deck and Ulanzi, C++ consumed by every ESP32 USAGE surface through `esp32/src/util/usage_rows.h`. Provider attribution table binds subscription metadata to usage rows. `usage-presentation.test.ts` gates drift and exhaustion/reset/unknown/tier cases. |
| `shared/src/collaboration-presentation.ts` | `pnpm generate-collaboration-presentation` | Generated Swift/C++ live-census labels and parent waiting-on-work predicate, consumed by macOS Collaboration and IPS10 Details. Also owns Node/Swift communication-history bounds, excerpt length, graph refresh, simultaneous-message uncertainty window, and shared 2D/3D habitat current limits/recent-message motion policy (Swift generated). The authenticated `/apme/communications` feed contains only recent message relations across tasks. Graph edges never come from shared project membership. Complete-message intent patterns and bounded content fingerprints are also generated into Swift; shared coordination vectors gate both daemons. Only explicit reply requests start elapsed waits; notifications and legacy/unknown intent do not. Explicit replies settle only a single earlier request, with crossed and multiple-request ambiguity retained. `collaboration-presentation.test.ts` gates drift and phase precedence. |
| `shared/transport-auth-policy.json` | `node scripts/generate-transport-auth-policy.mjs` | Node WebSocket refusal code and ESP32 HTTP/close classification; generated TS/C++ drift gate and actual host policy assertions. Network silence never means authentication refusal. |
| `bridge/src/codex-auth.ts` (`resolveChatGptRenewalDate`: reported future date first, otherwise a monthly UTC calendar estimate anchored to the old end date) | Existing Swift mirror in `UsageAPIClient.swift`; auth start/end spans never establish billing cadence | `shared/codex-renewal-vectors.json` replayed by `codex-auth.test.ts` and `ProtocolTests.testResolveChatGptRenewalDateSharedVectors`: multi-month snapshots, future reported dates, month-end clamps, leap years and missing anchors. |
| `shared/src/format-utils.ts` Codex snapshot freshness (`CODEX_SNAPSHOT_STALE_MS` + age-label bands) | `pnpm generate-codex-freshness-rules` | vitest drift gate; also emits Swift-only `CodexPlanRules` from `codexSnapshotMatchesAccountPlan`, since both daemons PRODUCE the wire snapshot but Android only consumes it |
| `shared/src/zai-quota.ts` (z.ai GLM Coding Plan monitor-response → wire windows: schema family, unit classification, window minutes, plan names, PAYG key shape, authentication-failure code) | `pnpm generate-zai-quota-rules` | vitest drift gate + `shared/zai-quota-vectors.json` replayed by both suites (`zai-quota.test.ts`, `ZaiQuotaRulesVectorsTests`); Swift-only mirror — both daemons produce the `zaiRateLimits` block, Android consumes the wire (#348) |
| `apmeDashboardHtml()` → `apple/AgentDeck/Resources/apme-dashboard.html` | `pnpm generate-apme-dashboard` | byte-gated in `apme-dashboard-html.test.ts`. As a hand copy it silently shipped App Store builds a whole feature behind |
| creature / brand SVGs | `pnpm generate-creature-glyphs`, `pnpm generate-micro-glyphs` | ESP32 alpha-mask headers, Pixoo/Timebox/TC001 masks |
| `shared/src/brand-features.ts` (creature feature materials) | `scripts/generate-brand-features.mjs` → JSON and Swift/Kotlin feature data; creature/micro-glyph generators → browser and cropped A8 layers, selecting exact closed contours from unchanged canonical SVGs | Pinned source hashes and generated JSON drift; pixel checks over two backgrounds prove Claude/OpenClaw black eyes, bright highlights and Codex’s filled white prompt while preserving OpenCode’s opening. Shared monochrome size/outline policy keeps large Claude/OpenClaw creatures light with black eyes; tiny UI logos retain inverse contrast. |
| `bridge/src/tui/terrarium.ts` canonical half-cell sampler and scale rules | `pnpm generate-tui-creatures` → Swift `TuiCanonicalCells.generated.swift` | Generated-data drift and executed Swift/Node pixel comparisons keep terminal Device Preview samples and scale thresholds aligned; tiny cells retain their finite-resolution limits. |
| `design/tokens.css` | 7 mirrors | `design/verify-tokens-sync.py` |
| `esp32/src/ui/eink/eink_dashboard_layout.h` | — (three consumers) | TRMNL 7.5" firmware compiles it directly, `scripts/sync-xteink-eink-dashboard.sh` copies it byte-identically into the XTeink fork, and `apple/AgentDeck/UI/Preview/Devices/Trmnl75Preview.swift` pins it via SYNC-HASH |

The existing Codex lossless editors and OpenCode hook-state projections remain
native mirrors, now exercised by `shared/codex-config-edit-vectors.json` and
`shared/opencode-wait-vectors.json` in Vitest and XCTest. Kiro's measured nested
record shape and public-text/timestamp projection are pinned by
`shared/kiro-observation-vectors.json`; it includes a Reasoning exclusion.
These fixtures cover existing integration contracts without introducing an
all-agent abstraction. OpenCode Swift hooks and SSE reuse one wait reducer;
SSE owns only rows not claimed by hooks, and disconnect removes only its rows.
The pending-request cap is `OPENCODE_PENDING_REQUEST_LIMIT` in
`shared/src/session-utils.ts`, generated by `generate-observed-agent-rules.mjs`
and covered by its existing byte-drift gate.

Known hand-mirror debt: `shared/src/creature-layout.ts` band layout (3-way comment-discipline mirror, test parity only) — fold it into a generator when next touched; its `spreadFloorResidents` floor-spacing pass is pinned by `shared/floor-spacing-vectors.json` in all three suites. The aquarium name-tag resolver (`resolveResidentLabels` in Kotlin, `ResidentLabelLayout.resolve` in Swift) is a two-way hand mirror of one algorithm; its thresholds and opacities are generated (`TERRARIUM_RULES.nativeLabel`) and its behaviour is pinned by `shared/resident-label-vectors.json`, replayed by both suites. The idle-gap
constant in `ApmeCollector` stays grep-pinned by `apme-display-rules-sync.test.ts`.
`shared/src/timeline-icons.ts` is a 3-way hand mirror too (Apple `TimelineStripView.swift`, Android `TimelineIcons.kt`), with per-surface tests rather than a drift gate — and it has
demonstrably diverged: on 2026-09-12 the Android mirror was found missing `error` from the `isRotatingEntry` completion list (so a failed turn kept spinning next to the error row that
explained it) and missing the rotating-glyph swap entirely (so `task_start` rotated the static checklist). Both had been correct in TS and Swift for some time. Parallel tests do not
catch an omission that exists in every surface's test alike; fold this into a generator when next touched.

## Terrarium rules SSOT (cross-platform behavior invariants)

`shared/src/terrarium-rules.ts` is the single source of truth for terrarium **rules** — numeric invariants every rendering surface must agree on regardless of its own world model: the OpenClaw crayfish's unified dashboard home (0.78, 0.64), the idle floor-rester clear anchor (`clearMaxX` 0.62), the dashboard floor-rest strip, the Antigravity idle-hover strip, and the native Apple/Android camera field of view, viewing-mode distance/response, underwater depth fade, native working-motion/activity-bar rhythm, and the shared shell entrance, individual berths, one-at-a-time entrance lease, front-lip approach, low depth lane and planted-foot compaction, Hermes shell opening, emergence, swimming and return timing. OpenClaw shares this entrance lifecycle while retaining a grounded side berth for the gateway’s entire available lifetime. Surface-specific *tuning* (per-board Y offsets, swim lanes, sprite sizes, TUI/Pixoo local homes) stays local to each platform.

`pnpm generate-terrarium-rules` emits three mirrors — `apple/AgentDeck/Terrarium/TerrariumRules.generated.swift`, `android/.../terrarium/TerrariumRules.generated.kt`, `esp32/src/ui/terrarium/terrarium_rules_generated.h` — and TypeScript surfaces (TUI, Pixoo) import `TERRARIUM_RULES` from `@agentdeck/shared` directly. A vitest gate (`shared/src/__tests__/terrarium-rules.test.ts`) re-emits from source and diffs against the files on disk, so hand edits or a skipped regeneration fail `pnpm test`; the same file asserts the clearance invariant itself (`clearMaxX + widest-rester/2 < crayfish claw left edge`, the 610fe15c bug class).

On the color dashboards and terminal reef, the local clock sets the Sun and Moon’s
paths. Both fade at the ends of their paths. These are illustrative positions.
They do not predict local rise or set times. The Moon’s illuminated fraction
comes from the same instant in UTC on every device, using the short phase-angle
series in Jean Meeus’s *Astronomical Algorithms*, chapter 48. A waxing Moon
lights up on the right by default. A configured southern location reverses the
orientation. The calculation needs no location lookup or network access.

The TUI and Node display dispatcher read `NATIVE_AQUARIUM_LAYOUT.atmosphere` directly. Swift and Kotlin use generated mirrors. The ESP32 mirror includes only the compact palettes, names and expiry interval. The `display_state.aquariumSky` stamp carries host-local light, season and a current MET Norway category. On pixel displays the three groups along the top left encode these in order, leaving bright foreground pixels untouched. The TC001 reserves them for spare space on the idle agent page. Paper screens use a static caption in the existing header or footer and retain their normal refresh policy.

**Rule for new features**: when a coordinate, clamp, or exclusion zone must hold on more than one surface, add it to `terrarium-rules.ts` first, regenerate, and reference the generated constant from platform code — never introduce the literal per-platform. This is the same codegen-SSOT pattern as creature glyphs and the protocol types, applied to behavior constants. (The multi-session band layout in `shared/src/creature-layout.ts` remains a 3-way hand mirror with test parity — a candidate for future migration into this pipeline.)

## AgentAdapter abstraction (Phase 1-2 complete)

- `shared/src/adapter.ts` — `AgentAdapter` interface, `AgentCapabilities`, `AdapterEvent` types, and the canonical `AgentType` union (`claude-code`, `openclaw`, `codex-cli`, `codex-app`, `opencode`, `antigravity`, `kiro-cli`, `kiro-ide`, `monitor`). Kiro's two members have no adapter — they are [passively observed](#passive-observation-no-adapter-no-pty)
- `bridge/src/adapters/pty-adapter.ts` — `PtyAdapter` abstract base (PtyManager + HookServer + common start/command handling)
- `bridge/src/adapters/claude-code.ts` — `ClaudeCodeAdapter extends PtyAdapter` (hook-owned lifecycle + terminal UI observer + Shift+Tab mode switch)
- `bridge/src/adapters/monitor.ts` — `MonitorAdapter` (hook-only, no PTY, `isAlive()` always true)
- `bridge/src/adapters/openclaw.ts` — `OpenClawAdapter` connecting to Gateway WebSocket
- `bridge/src/adapters/index.ts` — `createAdapter(type, gatewayUrl?)` factory (`'monitor'` → MonitorAdapter)
- Bridge `cli.ts` handles `--agent` + `--gateway` CLI flags; `index.ts` exports `startSession()`
- `StateUpdateEvent` includes `agentType` + `agentCapabilities` for plugin capability gating
- Adapter emits unified `AdapterEvent` (`hook`, structured `parser`, optional `terminal_ui`, metadata/activity/connection)
- **Command routing split**: ClaudeCode defers `select_option`/`navigate_option`/`send_prompt` to bridge (PTY); OpenClaw handles all commands via RPC. Bridge updates StateMachine for adapter-handled commands.
- **OpenClaw capabilities**: `hasTerminal=false`, `hasModeSwitching=false`, `hasDiffReview=false`, `hasOptionLists=true`, `hasNavigablePrompts=false`, `hasSuggestedPrompts=false`, `hasApiUsage=false`

### OpenClaw Gateway protocol (v2 + v3, verified against OpenClaw 2026.4.14)

- Custom framing: `{ type: "req"/"res"/"event", ... }` (NOT JSON-RPC)
- Ed25519 device auth handshake: `connect.challenge` → `connect`
  - **v2 (Node CLI bridge)**: signed with `~/.openclaw/identity/` keypair (file-based)
  - **v3 (App Store macOS)**: self-generated Ed25519 keypair (no file I/O; private key in Keychain). `deviceId = sha256(raw pubkey)`, `token` issued by Gateway in `hello-ok.auth.deviceToken` on first pairing and reused on reconnect. Pairing requires manual approval via `openclaw devices approve <requestId>` or OpenClaw Web UI.
- Methods: `connect`, `health`, `models.list`, `logs.tail`, `sessions.list`, `sessions.subscribe`, `sessions.messages.subscribe`, `chat.send`, `chat.abort`, `exec.approval.resolve`, `system-presence`
- Events: `connect.challenge`, `health`, `sessions.changed`, `session.message`, `session.tool`, `chat` (delta/final/aborted/error), `exec.approval.requested/resolved`, `presence`, `tick`, `shutdown`
- Session tracking via `sessionKey` from `sessions.list` / `chat` events
- Default port 18789, auto-reconnect with exponential backoff; auth failures (`pairing_required`/`token_mismatch`/`device_auth_invalid`) surface to UI instead of looping. See [docs/gateway-protocol.md](gateway-protocol.md) for wire format.

### External task observations (v1)

Use a task observation when a service can report progress but does not expose a session that AgentDeck can steer. Keep session adapters for OpenClaw and Hermes. Keep Dot's authorization and expiry checks and the Muse/Pickle receipts in their existing fields. The `externalWork` projection in `shared/src/external-tasks.ts` combines these sources for display. An app being ready to launch carries no evidence of work.

The private `sessions_list` snapshot can include `externalTasks: {version: 1, items: [...]}`. Omission clears the previous task list. Each item contains a 16-character lowercase hexadecimal ID, provider, state, millisecond revision and `canFocus`. A local controller can also receive `canCompose: true` for an idle tab with a compatible extension. Readers ignore unknown versions and reject ambiguous IDs or more than eight items. Older clients continue using the session list. No entry creates a session, becomes a voice target or opens an approval.

| Producer | Observed states | Lifetime and action |
|---|---|---|
| Selected Gemini or Claude Duet tab | `watching`, `working`, `ended` | One document per local socket. Only its owner can update it. A local focus request must match the current ID and revision. A [document-specific port](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-connect) pins the original page. The extension checks the current tab URL and lifecycle before activation. |
| Personal Copilot CLI hooks | `working`, `input_requested`, `ended`, `failed` | Notifications are receipts. Answer in the CLI. The daemon changes a silent working task to `unknown` after 30 minutes and removes receipts after three minutes. |

The local helper waits for the daemon's connected frame before sending a report. On macOS it prefers an account-owned Unix socket. The Node daemon's dedicated task socket accepts only updates, sends acknowledgements and directed focus requests, and never joins dashboard broadcasts. If the socket is unavailable, the ordinary local WebSocket still requires proof of account ownership. The registry accepts only increasing revisions within the admission window. At capacity, new reports may replace the oldest inactive CLI receipt. Ties discard the lexically last ID. Both daemons remember 64 recent closures. When that history fills, they reject new or restarted work at or before the discarded cutoff until it ages out. An existing tab or running turn keeps its own sequence. A normal CLI shutdown can supply a missing turn-end receipt. It cannot refresh an existing end or overwrite a failure. Tab navigation, loss of the publishing connection or a change to a display role retires that tab. The first roster omits both tasks and assistant receipts until the client identifies itself. Registration refreshes the roster even if no task has changed.

The local Mac dashboard, Stream Deck and Ulanzi plugins can request focus for the current revision. An optional `intent: "compose"` on `external_task_focus` asks the extension to open a one-use editor. This requires `canCompose`. Only a trusted click in that editor can submit text. The extension checks the pinned document and returns only an input status before the editor accepts text. It rechecks the document, input, attachments and visible send control on submission and makes at most one attempt. The daemon never receives message text.

iOS, Android, e-ink, terminal clients and registered boards receive read-only observations, including on loopback. A display cannot turn itself into a controller on the same connection. Unregistered connections, public Surface clients, portable readers, relay peers (including replaced workers) and cloud projections receive no task list.

A personal agent's mark moves while a task is working or a desktop app is waiting for a reply. The name, status, focus target and write button keep their positions. `AGENT_MOTION` in `shared/src/external-tasks.ts` supplies the same closed paths to Apple and Android. The first key is the resting pose. A single ripple signals arrival or a change of state. Keep a static mark on paper and with reduced motion. A movement or a portrait conveys no extra permissions.

When adding a provider, define its capabilities and accepted states in the shared contract, add source artwork and licensing details in `design/`, then run `pnpm generate-external-tasks`. Test both daemon registries, the producer, private and public projections, and the layouts with an existing approval present. See [connection and removal instructions](cli.md#external-tasks).

## Passive observation (no adapter, no PTY)

Not every agent enters through an adapter. Three tiers exist, and which one an
agent lands in is decided by what that agent will actually tell us — not by
preference.

1. **Managed PTY (legacy compatibility)** — `agentdeck <agent>`. AgentDeck owns the terminal; kept as a long-term compatibility path with no removal planned (#273).
2. **Hook-observed** — the user runs `claude` / `codex` / `opencode` normally and
   AgentDeck-installed lifecycle hooks POST to the daemon. This is the default
   and covers the great majority of real traffic.
3. **Transcript-observed** — the agent has no usable hook surface, so the daemon
   polls the agent's own on-disk store, using process correlation only where its source contract needs it.

**Kiro is tier 3 on both of its versions**, and that is a measurement, not a
default. Kiro CLI 2.13+ accepts global `~/.kiro/hooks/*.json` and AgentDeck can
install a telemetry-only file there — but installing it buys nothing for CLI
chat: measured on kiro-cli 2.18.1, Kiro logs the hooks as loaded and a real
`kiro-cli chat` turn then fires none of them (each hook was instrumented with a
marker file; a live turn produced zero markers, while a hand-POSTed hook
produced a timeline row normally, so the receiving side was never in question).
That surface belongs to the Kiro IDE agent.

- Node: `bridge/src/kiro-session.ts`, `bridge/src/passive-observer.ts`,
  `bridge/src/kiro-transcript-timeline.ts`, `bridge/src/kiro-timeline-feed.ts`
- Swift: `LocalKiroObserver`, `KiroTimelineFeed`
- Stores: v2 uses the macOS app-data `kiro-cli/data.sqlite3` (`conversations_v2`),
  read through a read-only/query-only handle that never touches auth or
  telemetry tables; v3 writes `KIRO_HOME/sessions/<workspace-hash>/<session>/`
  with `session.json` + `messages.jsonl`
- Sandbox: the App Store app reaches `~/.kiro` only through a user-granted
  security-scoped bookmark (Settings → Integrations → Kiro CLI). With no grant
  it observes nothing rather than guessing
- Probe: `agentdeck diag kiro [--json]` — daemon-free, content-free, safe to
  paste into an issue

Two properties follow from polling rather than being pushed, and both are
intended behaviour that surfaces must not paper over: a Kiro session **appears
seconds late** (`SCAN_INTERVAL_MS`), and state detail depends on the store.
Nested v3 transcripts carry explicit `turn_start` / `turn_end` records, which
Swift uses for processing/idle. Legacy Swift transcripts remain idle when no
explicit boundary exists. Node retains its existing store-specific inference.
File recency never proves a completed turn. Swift shares one bounded snapshot
between session rows and timeline while the granted-folder scope is open.

### Antigravity transcript observation

Node and Swift share the generated [observation policy](../shared/antigravity-observation-policy.json)
and [contract vectors](../shared/antigravity-observation-vectors.json). The supported
read-only source is `brain/<conversation-id>/.system_generated/logs/transcript.jsonl`
inside an Antigravity root. Node checks its CLI and IDE roots; Swift reads only the
root selected in Settings → Integrations → Antigravity → Session Observation.
The read-only security-scoped bookmark is separate from the existing account/plan
`state.vscdb` grant, survives relaunch and can be removed with Stop observing.
Neither observer reads OAuth credentials or changes transcript/DB records.

- Session identity is `observed:antigravity:<conversation-id>`. Turn identity is
  `<conversation-id>:step:<USER_INPUT step_index>:<created_at epoch-ms>` from an
  explicit `USER_EXPLICIT` record. Repeated updates to one step keep its identity;
  a rotated transcript that reuses an index with a new timestamp starts a new turn.
- The latest indexed step's `RUNNING`/`DONE` supplies processing/idle evidence.
  DONE describes that step; it does **not** assert a completed task/turn or produce
  APME Stop records. No permission request, answer options or controls are inferred.
- The CLI persists DONE-only JSONL while streaming ACTIVE. The direct activity
  reader therefore opens `conversations/<conversation-id>.db` read-only under the
  same folder grant. Explicit Cortex `steps.status` values RUNNING(2) and
  GENERATING(8) mean processing; DONE(3) means idle. Other values remain unknown,
  never permission attention. These values and all read queries are generated
  from the shared policy; they were checked against the installed CLI descriptor
  and actual ACTIVE/DONE stream events.
- The DB must identify the same `cascade_id`, current USER_INPUT index and user
  creation timestamp as JSONL. Metadata field 1 contains a protobuf Timestamp;
  comparison uses the precision JSONL actually preserves (seconds or milliseconds).
  A bounded indexed search refuses a newer/missing user step rather than borrowing
  a previous turn's state. Only scalar status/identity and bounded metadata columns are queried;
  no `step_payload`, prompt/response columns, OAuth data or model credentials are
  decoded or exposed.
- Read-only snapshot transactions include live WAL. Existing DB/WAL/SHM/journal symlinks
  are refused. A closed WAL-format main file with no WAL frames or rollback journal
  uses a stable, bounded (64 MiB) snapshot without creating sidecars: Swift opens a
  per-connection immutable read URI; Node deserializes a private RAM image with only
  its WAL header normalized. Source fingerprints before/after reject concurrent
  changes. Live WAL always uses normal SQLite snapshots; missing SHM is unknown
  rather than permission to create it. Neither SHM nor an empty
  WAL counts as activity; busy waits are capped at 25 ms,
  and native queries have a 100 ms progress deadline with a file-scope C callback.
  A present unreadable, unsupported or mismatched DB withdraws the source; it does
  not fall back to an older DONE JSONL step. An absent DB retains file-only behavior.
  Fresh explicit DB activity can revive a cold JSONL identity after revalidation;
  touching old activity cannot renew its source timestamp.
- Swift refreshes this consent-scoped source on a separate one-second loop. Slow
  registry/provider refreshes reapply the current activity snapshot, so they cannot
  overwrite WORKING with an older idle read. Revocation and shutdown reject late
  results and stop the owned task. Node uses the same DB projection within its
  existing passive scan cadence. This is direct state polling, not a CLI subprocess,
  stdout relay or cloud Remote Control subscription.
- Both original record time and file modification time must be fresh: RUNNING
  expires after ten minutes, other roster evidence after one hour. Unknown status,
  malformed final records, missing identity/time, unsafe paths or unreadable files
  withdraw source rows rather than converting them to idle. Historical files are
  skipped by metadata; touching an ancient record does not renew its evidence.
- A scan visits at most 256 conversation directories, returns 32 observations and
  has a two-second budget. Reads use 64 KiB head + 512 KiB tail; a gap requires an
  explicit USER_INPUT in the tail before its turn can be identified. Optional
  model/project metadata is bounded and workspace paths are never followed.
- Node now uses this same file-evidence lease, replacing the old PID-keyed idle
  fallback. Recent evidence can appear without a process; it is not proof of OS
  process liveness. An exact, unambiguous cwd/cache owner can still suppress a
  duplicate managed PTY. Swift has no process probe.
- Swift's authenticated `GET /antigravity/observation` reports status, reasons and
  identity/timestamps without transcript copy, model/tool labels or source paths.
  Revocation invalidates cached rows synchronously and rejects late reads.

**Rendering rule for any agent a surface predates.** Every surface's agent
handling is an allow-list, never a deny-list. A bucket spelled as "not these
known agents" dresses a future agent as the bucket's owner, which is a *wrong*
view rather than a degraded one — that is how Kiro sessions rendered as Claude
octopuses with Claude's glyph and OpenCode's palette. Gates pin the polarity,
not the membership, so adding a real agent needs no test edit.

## Plugin connection (daemon-only single path)

- `plugin/src/connection-manager.ts` — Bridge-only, no direct Gateway connection. `switchToOpenClaw()`/`switchToClaude()` send `switch_agent` WS command to daemon
- `plugin/src/agent-link.ts` — `AgentLink` interface (send/isConnected/getCapabilities/disconnect)
- Plugin connects to daemon or session bridge via BridgeClient only. All OpenClaw interaction proxied through daemon
- **Removed**: `gateway-client.ts`, `log-stream.ts`, `timeline-summarizer.ts` (plugin no longer connects to Gateway directly — daemon is sole Gateway connection point)

## Plugin capability gating (Phase 5 complete)

- `iterm-dial.ts`, `option-dial.ts` → `!hasTerminal`/`!hasSuggestedPrompts`
- `response-button.ts` → `!hasDiffReview`
- `plugin.ts` → 8곳 `caps` 전달

## node-pty optional

`optionalDependencies` + dynamic `await import('node-pty')` in PtyManager. Daemon/monitor modes never load the native module. Setup forces source build (`npm_config_build_from_source=true`) to avoid prebuilt ABI mismatch across Node versions. PtyManager catches `posix_spawnp` errors with rebuild guidance.

## ICS calendar context

Calendar access is explicit. Native Settings → Integrations → Calendar schedule
requires source/share consent and stores private URLs in a device-only,
non-synchronizing Data Protection Keychain item. UserDefaults stores only the
consent bit. No Node plaintext URLs are automatically imported. Configured means
saved, not a successful network probe. Disconnect disables access before deleting
the Keychain item, cancels owned work and invalidates all cached/late projections.

`calendar-ics.ts` and `CalendarICS.swift` implement the bounded shared subset in
[calendar-policy](../shared/calendar-policy.json). A calendar retains source wall
time and its UTC/IANA/floating form until occurrence expansion. Windows TZIDs use
the primary (`001`) IANA mapping from [Unicode CLDR release 48](https://raw.githubusercontent.com/unicode-org/cldr/release-48/common/supplemental/windowsZones.xml),
pinned in the shared mapping with its source checksum and Unicode license. The
display zone is the daemon's local zone. DAILY, WEEKLY (plain BYDAY with any valid
WKST, default Monday), MONTHLY (BYMONTHDAY including negative/list values or
ordinal/plain BYDAY, plus signed BYSETPOS over that monthly candidate set), and simple
YEARLY rules support INTERVAL and COUNT or inclusive UNTIL. EXDATE and moved or
cancelled RECURRENCE-ID entries match UID plus the full recurrence instant, scoped
per source. Date-only DTEND is exclusive. Timed events are retained while ongoing;
multiday events use the existing all-day Glance presentation. Explicit gap starts
use the pre-gap offset, repeated gap instances are skipped without consuming COUNT,
and overlap picks the first instant, following [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545.html).
Custom VTIMEZONE definitions, non-monthly BYSETPOS, RDATE/DURATION, RANGE and other
unsupported rule modifiers are omitted. Full authenticated `/health` includes a
content-free `calendar` snapshot: status, fetchedAt, skippedEvents and counts by
`unsupported_zone`, `unsupported_rule` and `invalid_event`. It reads the existing
cache without fetching feeds and exposes neither URLs nor event fields. Unknown
time zones are never guessed. The minimal unauthenticated LAN health is unchanged. Malformed calendar envelopes, invalid UTF-8 and expansion-limit failures cannot
replace a good cached parse. Expansion is bounded, not a full iCalendar engine.

This also corrects Node's former literal-TZID, ordinal-BYDAY, date-only end and
date-only exception matching behavior. Both implementations use the same vectors
for source zones differing from the display zone, DST gaps/overlaps, leap dates,
recurrence exceptions, UTF-8 bounds and invalid input. No platform keeps the old
timezone guess as its compatibility contract.

Subscription `webcal://` addresses are normalized to HTTPS before storage or fetch;
path and query bytes are preserved. There is no HTTP fallback. Settings explains
that the server must support HTTPS. The normalization and transport targets are
checked by shared URL vectors in Node and the actual Swift implementation.

Fetches accept HTTPS (HTTP only for explicit localhost/loopback testing), reject
URL credentials/fragments and redirects, omit ambient cookies/credentials, limit
each body to 1 MiB and the whole batch to eight seconds. At most four sources are
fetched. Parsed events remain only in memory: fresh for 30 minutes, last-good data
served stale after failures for less than six hours, then unknown/omitted. Failure
retries have a one-minute backoff and never renew fetchedAt. Every cache hit is
filtered against the current clock, including midnight/timezone changes. A source
change cannot reuse a different source's cache or in-flight response; invalid or
revoked consent never becomes an empty successful schedule. Logs carry only a
generic fetch failure, never the URL or its underlying error text. A daemon-instance
ownership token prevents retired teardown or late reads from clearing or publishing
over a replacement instance's calendar context.

Authorized Feed/Glance responses may include event titles/times and Pocket agenda
cards. The existing Feed signature, conditional response and Outbox feedback
contracts remain in place. Pocket persists only its existing aggregate counters,
opaque content hashes and feedback receipts: no feed, URL, UID, title or event
copy enters its learning file. Software acceptance does not claim X4 hardware
acceptance; that stays deferred to companion integration.

## Pixoo baked aquarium loops

`animation: "loop"` is an explicit opt-in in both daemons. Default single-frame
and the separate six-frame Tide scene retain their renderers. Baked aquarium
pixels use the existing canonical TypeScript art/layout renderer, generated as
fixed application code into both the Node package and the signed app resource.
Swift owns the module, scheduling, configuration, cache and LAN HTTP; the OS
[JavaScriptCore framework](https://developer.apple.com/documentation/javascriptcore)
evaluates only that bundled fixed pixel code. No Node process, bundled interpreter,
host callback, filesystem/network scripting API, remote code download or user-script
entry point is added. Generator checks reject retained external modules and execution
or I/O primitives. This is an implementation boundary, not a Store approval claim.

An isolated seeded simulation belongs to each baked renderer, independent of preview
calls. It continues across bakes, while simulation and camera are frozen inside each
loop. Equal ordered inputs/times from the same seed produce equal RGB bytes. Eight
unique frames at 200 ms form the closed 14-frame palindrome `0…7,6…1`; the final-to-first
step is the reverse of the first-to-second step. Optional Dot painting stays a
separate, development-only overlay; the generator strips it from the fixed core.

The bounded input is at most 32 sessions and 128 KiB of JSON. Native timeline
fallback keeps 96 non-tool rows and only the identity/time fields and a 256-Unicode-scalar
raw prefix needed for subagent counts. Each driver retains one raw frame pack and
one isolated rendering context, plus a small activity context in Swift. Cache keys
include the input and a ten-second clock bucket; a consumer cannot mutate the stored
pixels. Wake, source lifecycle and configuration changes invalidate the cache.

Active opted-in devices upload a loop at most every ten seconds, or after at least
three seconds when visible state changes. Both daemons use the same visible-state
signature, including subagent activity, and coalesce changes per device. Idle or cooling-down devices use single
frames. A failed loop aborts at its first failed frame and cools down to single frames
for 15 minutes; failed attempts consume the cadence budget. Each POST carries one
64×64 RGB frame, one shared PicID/PicNum and an increasing PicOffset, with 120 ms
between requests. Existing bounds cap animations at 40 frames. The generated 256-entry gamma LUT
keeps wire RGB/base64 identical; upload requests have a three-second deadline.
Explicit nonzero or missing error acknowledgements fail, and an absent/invalid
PicID stays unknown rather than becoming zero. HTTP awaits remain bounded, and no overlapping scheduled upload starts. Dim/stop/configuration epochs
stop the remainder of an in-flight loop without interpreting cancellation as a
network failure. A canceled reserved PicID is discarded and resynchronized before
the next upload. Counters reset at 250 only after an explicit successful reset
acknowledgement, with a two-second stabilization delay. A repeated unchanged display-on event does not cancel a loop.

Dim pauses uploads and applies the configured off/min level. Wake restores each
panel's own brightness (default 100), invalidates the baked cache and resumes the
normal rate limits. Explicit device wake recovery also drops PicID/backoff state
before resynchronizing. The Settings animation picker preserves brightness and
unknown fields in existing device rows; no unrelated setting is replaced.
