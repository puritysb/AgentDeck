---
id: design.dot-creature-surfaces
title: Dot Creature Surface Design
description: Dot identity, activity, relationship visualization and adaptation across every AgentDeck surface family.
category: Design
locale: en
canonical: true
status: required
owner: Design system and surface maintainers
reviewed: 2026-12-28
revision: 2026-11-01
source_of_truth: docs/dot-creature-surfaces.md
validators: [pnpm docs:check, pnpm design-system:check]
---

# Dot Creature Surface Design

**Apple build scope (2026-10-12):** all Apple implementations described below are DotPreview-only. Standard macOS/iOS builds exclude Dot rendering, setup and report intake, even when connected to an external Dot-enabled daemon. Non-Apple surfaces keep their existing behavior. See [the release boundary](../RELEASING.md#dot-development-and-store-builds).

Dot is an independent companion in AgentDeck's aquarium. Its appearance adapts to the surface while preserving the meaning of activity, report age and relationships. This is the adopted design contract for those adaptations; the implementation column below records what exists in the current development branch. It does not assert shipped support or real Dot-account interoperability.

Follow the [creature marks](../DESIGN.md#64-creature-marks) and the [hardware matrix](hardware-compatibility.md#surface-matrix). AgentDeck displays the user's imported portrait first. The fallback is [Blossie](https://chatgpt.com/dots/), an example published by OpenAI. A user can [personalize Dot](https://developers.openai.com/training/walkthroughs/dots/personalize), so the bundled example may differ from the character in ChatGPT.

## Identity and role

- Preserve Blossie’s lobed outline, pale shading and dark eyes. Drop highlights and shading first as the available pixels decrease. A custom portrait replaces the whole default face, including the silhouette behind the eyes.
- In rich scenes, place Dot outside the coding-session roster. It must not occupy an agent session slot, increase working/waiting agent counts, acquire another provider's mark, or consume a session LED in a fleet ring.
- A connected but quiet Dot is not necessarily doing nothing in the cloud. Labels describe only this integration's known requests. Local ChatGPT app presence, AgentDeck hosting, connection authorization and reported activity remain separate facts.
- Selecting the companion opens requests, results and relationship history. An information card is not a command, retry, cancellation or approval button. Future controls need their own capability and authorization contract.
- Cosmetic proximity, looking toward another creature or swimming beside it never establishes delegation. Relationship visualization requires an explicit correlated record.

## Activity lifetime

The Apple 3D companion reconciles the latest host snapshot and checks report expiry during scene updates, including when motion is disabled. Completion, stopped hosting and a cleared/disconnected snapshot override previous working motion immediately. No long-lived timer may replay an initial snapshot over newer state. D200H static keys schedule a one-shot repaint at the report deadline, and their pixel signature includes the current report phase; rendering the same cached frame cannot extend that deadline. Stale work becomes an old report, not a fabricated completion. Compact firmware uses the host-authored relative validity budget; report age must not be renewed merely because a cached frame is displayed again.

## Habitat composition

Dot shares the habitat with the other residents. Hermes and Dot use one shared scallop on
the substrate, leave through its mouth in sequence, and take distinct berths.
The shell closes after returning bodies disappear. OpenClaw keeps the adjacent
rock. The original face/custom pixels remain identifiable at each scale.
Coordinates, travel and lifecycle rates live in the generated shared rules.
Fresh work drives bounded movement; attention holds position and stale evidence
stops work. Reduce Motion preserves explicit status while freezing motion.

Apple and Android put Dot in the ordinary presentation roster with read-only
detail access. macOS has no dedicated Dashboard title-bar Dot entry. Dot does
not enter the wire session list, session counts or chronological task grouping.
Labels and cues disappear with hidden bodies; viewing mode hides names with
other resident labels. Setup remains available in Settings.

LCD firmware uses the same habitat layer or an ordinary read-only list/seat.
IPS10 includes a Dot seat in its existing project-space layout; its agent total
and voice target still derive only from real sessions. T-Embed and Focus Strip
use ordinary roster entries. Paper firmware uses static priority cards. Matrix
surfaces include Dot in their size-appropriate identity composition, rather than
reserving a separate DOT page or corner status panel. The 11×11 Timebox uses
its collective face during session activity and can rotate linked services
when the roster is empty. Shape and text carry status independently of colour.
Custom portraits retain their pixels. See [surface acceptance](devices.md#creature-surface-acceptance)
for the coverage and the distinction between host frames and physical panels.

“Awaiting activity” means AgentDeck has received no shared activity report. Configuration alone does not prove an authorized connection, global idle or work in progress. The detail panel explains this explicitly. This wording also propagates to the deck, Android and generated firmware labels; compact pixel surfaces omit the sentence entirely. Narrow firmware badges use generated short words (“Dot”, “Working”, “Help”, “Done”) instead of ambiguous initial pairs; quiet labels occupy one line. No report-driven animation runs for this state. Completion stops working motion immediately, including the older native companion view.

## Connection discovery

macOS exposes **Settings → Dot** before the host reports a configured integration. Settings setup is not a creature or a connection claim. The native-owner UI offers local MCP setup and approval; external-host dashboards show the reported connection context. The [current distribution plan](dot-distribution-decision.md) documents the private plugin preview and its remaining real Dot interoperability acceptance. Editing an external host’s Dot configuration from the Mac app remains unimplemented. Missing dashboard connectivity is shown as unknown, not unconfigured. Public HTTPS reachability applies only to the earlier direct-host experiment, not ordinary local onboarding.

## User-selected character

Users can select a static PNG, WebP or JPEG on the owning macOS host, or run `agentdeck dot character import <file>` / `reset` on a Node host. This is a manual AgentDeck appearance override; it does not retrieve or synchronize ChatGPT's Dot customization. The selected anatomy replaces the bundled portrait while the Dot name, report state, relation direction, unverified-target wording and provenance remain independent of the artwork.

The host normalizes the image to a static 64×64 PNG and a 16×16 straight-alpha RGBA8 glyph. Original metadata and file paths are not distributed. Budgets and default glyph geometry are owned by [dot-appearance.ts](../shared/src/dot-appearance.ts), generated into Swift/Kotlin/C++. Input is limited to 2 MiB and four megapixels; assets are persisted atomically in the owning daemon's data directory. Import/reset is local configuration, never an MCP execution or approval tool. No arbitrary SVG, image URL, executable model or remote asset fetching is accepted.

Normal paired snapshots carry the PNG and small glyph. Compact firmware transport strips the PNG, removes optional artwork/relation data when needed, and preserves the existing session budget. A saturated compact frame may omit Dot entirely; absence clears its old state rather than retain an unrelated character. Invalid assets fall back to the bundled portrait. Alpha is retained for color surfaces; paper variants add a silhouette outline and monochrome threshold so eyes and pale bodies remain readable.

A supplied image is a billboard in the Apple 3D habitat, with a separate status label. It is not reconstructed into a volumetric model. User-supplied GLB/USDZ packs and automatic OpenAI appearance synchronization are not implemented.

## Activity and accessible state grammar

Use semantic tokens from [the design system](../DESIGN.md#27-status-semantics). Add text or shape so color and animation are never the sole state signal. Numeric freshness and completion durations are owned by [dot-rules.ts](../shared/src/dot-rules.ts); surface implementations must consume generated or daemon-authored values rather than copy durations.

| Meaning | Required appearance and wording | Motion and recovery |
|---|---|---|
| Integration not configured | No persistent Dot resident; setup remains in settings | No phantom connection or session |
| Hosting stopped | No habitat resident; stopped-host wording in the status entry, history retained | No work motion; does not mean cloud Dot stopped |
| Awaiting connection | No habitat resident; quiet connection wording in toolbar/settings or fixed deck key | No work motion |
| Connected, no work reported | No habitat resident; Awaiting activity in the status entry | No inference of global idle |
| Request sent or callback accepted, no report | Status-entry wording only; no habitat resident or work spark | Delivery receipt alone never starts working motion |
| Fresh working report | Cyan activity cue, work marker and “reported by Dot” wording | Gentle displacement is allowed; no brightness pulse |
| Reported attention | Amber attention cue and visible `!`, with the reported issue | Optional amber pulse only; Reduce Motion freezes motion |
| Completed request | Completion label or check, retained result and timestamp | Bounded completion reaction, then rest; never an endless success loop |
| Reported failure / delivery failure | Red failure cue with explicit distinction between report failure and delivery failure | No work motion; no implied automatic retry |
| Stale, future-dated, expired or unknown activity | Hide the habitat resident; retain report time and unknown-current-activity wording in details | Stop work motion; silence is not completion |

These are required cross-surface semantics, not a claim that all badges already exist. The portable Apple/Android companion has explicit status text. The Apple 3D resident now adds an in-scene Dot status label, including for user-image billboards; full accessibility/occlusion acceptance remains device work. Do not claim accessibility parity from a successful geometry test.

## Surface adaptation matrix

**Implemented** means present in this branch and locally tested. **Producer only** means both daemons can emit an inert `dot` module card; each client still needs decoder/rendering acceptance and may skip an unknown module. **Planned** means this contract defines the intended treatment but the surface has no dedicated Dot renderer yet. None of these labels means deployed.

| Surface family and members | Creature treatment | Relationship and interaction treatment | Current implementation |
|---|---|---|---|
| macOS 3D aquarium | Lobed resident with paired eyes in the shared shell habitat; separate berths and attached labels | Tap opens relationship panel. Future spatial links connect only independently bound targets; unverified references stay in a separate panel | Implemented portable snapshot consumer, Blossie mesh or custom portrait billboard, separate status label and detail selection. Geometry/motion tested; assembled-scene/device acceptance remains separate |
| macOS 2D habitat/dashboard | Personal portrait or Blossie, restrained halo, eyes and adjacent status text; peer uses the ordinary creature layer | Compact relationship summary opens full history, direction, target and provenance | Implemented portable snapshot/appearance/relationship consumer; local and remote hosts; SwiftUI fixtures rendered |
| macOS menu bar / compact popup | Monochrome or compact portrait with nearby Dot label; preserve the existing app icon and session counters | Latest relationship as text, with a route to full detail; no animated relationship graph in a narrow popup | Implemented read-only companion and latest relation in the compact popup; app icon/session counters unchanged |
| iPhone / iPad 2D and 3D | Same identity in flat or volumetric form; keep touch targets and status text readable independently of creature scale | Selected relationship in a sheet; retain direction, stage and provenance when layout collapses | Implemented portable Apple 2D companion and 3D mesh or custom billboard; readonly latest-relation detail; physical acceptance separate |
| Android LCD tablet, including 2D and 3D habitats | Same portrait silhouette and semantic state cues; flat or volumetric according to the selected habitat | Relationship panel beside or below the habitat; avoid persistent edges across unrelated residents | Implemented 2D/3D resident and read-only roster detail; image is not a volumetric model |
| Android e-ink readers, including Crema/Onyx/Kobo configurations | Static high-contrast outline/filled silhouette; eyes cut out clearly, no glow or transparency | Text-first durable report, direction and absolute “as of” time; retain paper face/refresh arbitration | Implemented static monochrome glyph/status in ordinary paper cards; respects existing refresh zones. Full relation history stays on a richer surface |
| Stream Deck, Mini, XL, + and + XL keys | Static AGENT portrait on the first available list key | Tap to open the primary dot or run a configured task. Hold for the task menu. | Optional Mac launcher. Confirm delivery and results in Dot. |
| Stream Deck encoder touch strips | Dot entry on E4 | Rotate to Dot and press to open | Available when the Mac launcher is enabled |
| Ulanzi D200H / D200X LCD keys | Same portrait, current status and action label | Tap to open or run a configured task. Hold for the task menu where Studio delivers both press and release. | Mac launcher for LCD keys. D200X encoders remain outside this scope. |
| ESP32 IPS 3.5 / 86 Box / IPS 10.1 | Dot in the small-panel habitat or an ordinary IPS10 project-space seat | Direction and stage near the companion; detailed history only where text fits; preserve session priority | Implemented independent generated glyph/custom pixels and status/reported-relation text in LCD habitat; no session count/relief-provider substitution |
| ESP32 round AMOLED 1.8 | Centered compact portrait within the circular safe area; status outside the eyes | One selected relationship at a time; target and stage in a readable band, not lines clipped by the round mask | Implemented circle-safe companion glyph/status label, preserving independent identity |
| TTGO T-Display 1.14 / Waveshare LCD 1.47 / T-Display-S3-Pro Focus Strip | Small flat glyph and text; do not shrink a complete aquarium into a strip | Prefer stage + direction + target; long result belongs in detail. Preserve Focus pinning and result arbitration | Implemented LCD habitat glyph/status on TTGO/C6; Focus Strip uses an ordinary inert roster entry |
| T-Embed Companion Knob | Compact on-screen Dot icon; existing ring continues to represent actual sessions | Local inspect/detail first. Encoder, voice and approval actions do not automatically apply to Dot | Implemented ordinary read-only list entry; voice/reply/approval UI has priority and the ring remains actual sessions |
| TRMNL 7.5 / RockBase NM-EPD-420 / LilyGo T5 ePaper S3 | Static paper silhouette; black/white shape carries state even on tri-color or grayscale panels | Durable report/relationship card with absolute time; no per-animation refresh and no transient work event taking over the body | Implemented ordinary static priority card with glyph/status; appearance/status changes join semantic content hashes, no animation refresh. Physical acceptance separate |
| XTeink X3 / X4 readers | Paper glyph beside a text report, following the reader's supported face set | Selected relation and report age; preserve offline history without presenting cached work as live | Planned dedicated creature; producer-only fallback subject to client compatibility |
| Divoom Pixoo64 | Compact pixel portrait, generated from the approved companion artwork; shape-coded state cue | A selected relationship may earn an event scene, with direction and provenance available in the companion UI; no cosmetic message particles as execution proof | Implemented independent compact custom/default Dot glyph with punctuation cues, across normal and loop/Tide uploads; provider/session counts unchanged |
| iDotMatrix 32×32 | Pixel portrait when the scene includes Dot; keep normal fleet counts truthful | Do not add Dot to live/working/waiting session counts; never relabel existing ASK/SENT semantics as target acknowledgement | Implemented independent glyph/status on 32×32 fleet scenes; Timebox face/accounting unchanged; relation detail stays on the host |
| Divoom Timebox Mini 11×11 | During session activity, keep the collective face. When idle with no sessions, the display can show one linked provider at a time. | Read the conversation, action and report details on the host. | No dedicated Dot portrait on the 11×11 face. |
| Ulanzi TC001 32×8 | Minimal labeled glyph/marker with stage text where legible; no tiny 3D shading or two-agent tableau | Direction and stage take priority over long target names; detail is deferred to the host | Implemented custom/default Dot glyph in the normal agent strip; no added session/LED counts |
| TUI dashboard | Text glyph/name and explicit state; color is redundant | Plain directional text, stage, report time and source; safe truncation, no implicit interactive control | Implemented ordinary read-only Dot roster card with report expiry; custom bitmap is represented by the Dot label |
| Third-party/browser/SSE surfaces | Choose flat glyph, text or no creature according to the negotiated profile | Display only fields actually supplied by the selected public contract. Generic SSE availability does not imply a Dot snapshot or relationship feed | Planned renderer integration; direct MCP and portable cards are distinct interfaces |

This matrix covers the product surface families in the hardware catalogue, plus their compact and 3D presentation modes. It does not add hardware support, new protocol capabilities or distribution claims.

## Fixed deck placement

With the Mac launcher enabled, Dot occupies the first AgentDeck list key on each page, even if the daemon is offline. The remaining keys retain the existing session order: Hermes and OpenClaw share the assistant priority group, and existing weight/project ordering still applies. Neither agent is displaced from the roster or given a new relative ranking. Dot is not a session and does not enter agent counts.

Both plugins use [dot-deck.ts](../shared/src/dot-deck.ts) for reservation and the same static portrait and status SVG. A local user portrait takes precedence, including offline. Blossie retains the same outline and eyes across task states. The status text carries the state color. Pagination accounts for the reserved key. With one or two placed keys, reservation is omitted if it would hide sessions or navigation; with Dot and usage gauges together, session/navigation capacity takes precedence. Detail pages keep their controls. The Stream Deck E4 launcher adds a Dot entry. On Stream Deck and Ulanzi the [Mac panel shortcut](streamdeck-layout.md#dot-integration-key) is off by default. The key shows OPEN, TEST or RUN TASK according to the saved action. When an automated task returns a matching reply, both decks display its status. Read the full reply in Dot. A USB IPS10 can request the same panel through a separate opt-in.

Both daemons emit a sanitized optional snapshot on `sessions_list`. The two installed deck plugins ignore this snapshot for key placement and display. The snapshot reports hosting and the selected report’s state and age, not global cloud activity, ChatGPT process presence or target acknowledgement. The native D200H preview model accepts the same reservation policy, and live preview input now carries the host Dot label and character.

## Relationship grammar

The canonical relationship types, directions and stages live in [dot-interactions.ts](../shared/src/dot-interactions.ts); the native model is generated. A relationship carries request/attempt identity, relation identity, sequence, kind, direction, nullable target reference, bounded summary, receipt time and provenance. Keep it separate from creature pose and parent request completion.

| Meaning | Visual grammar |
|---|---|
| Direction | Explicit arrow from sender to recipient. Text fallback uses the same order; do not reverse arrows for scene composition |
| Kind | Name delegation, message, control, result or attention; color alone must not encode the kind |
| Stage | Show requested, delivered, accepted, running, needs_attention, completed, failed or cancelled as reported. Missing earlier stages are not fabricated |
| Dot-authored evidence | Always label “Dot report.” A reported acceptance or completion does not establish target-side acknowledgement |
| Unknown or unbound target | Show “Unknown target” or the sanitized reference with “target unverified”; do not draw a line to a real agent based on matching name, project, provider or proximity |
| Independently confirmed target | Future extension only: require an authenticated target-side correlation before attaching a spatial edge, and retain the distinction between report and acknowledgement |
| Old evidence | Retain history with absolute timestamps; make current uncertainty explicit and stop transient transfer/work motion |
| Multiple relations | Group by relation identity, preserve sequence history, prioritize the selected/attention relation and expose a bounded remainder count; never turn a crowded scene into an unreadable graph |

A future rich-scene edge uses a directional arrow and a kind/stage label. Report-only edges use a dashed treatment and explicit provenance; a solid confirmed edge is reserved for independently verified binding, which is not implemented. On paper use line style and text rather than translucency. On a small matrix, omit the edge if its direction and meaning cannot be read. Cosmetic eye gaze is allowed but must not substitute for this grammar.

For compact cards, retain **kind → stage → direction → target** in that priority order, with provenance and absolute time in context. Truncate the target/summary before losing the stage. If the destination cannot display provenance, downgrade to a neutral “Dot report” notification rather than imply verified agent execution. Current cards are informational and contain no response choices.

## Assets, motion and delivery

The current native reference implementations are [DotCompanionView.swift](../apple/AgentDeck/UI/Monitor/DotCompanionView.swift) and [DotAquariumResident.swift](../apple/AgentDeck/Terrarium/DotAquariumResident.swift). [DotPresentation.swift](../apple/AgentDeck/Daemon/Dot/DotPresentation.swift) resolves the macOS phase; [DotInteractionView.swift](../apple/AgentDeck/UI/Monitor/DotInteractionView.swift) renders the evidence panel. Portable phase/asset rules and default pixel geometry now have generated Swift/Kotlin/C++ consumers and drift tests. User GLB/USDZ import and a volumetric custom-character generator remain unsupported.

The portrait source, derived pixels, phase rules and native copies are listed in [Design Resources](../design/RESOURCES.md) and the [architecture SSOT catalogue](architecture.md#cross-platform-ssot-catalogue). Keep them separate from upstream provider marks and regenerate consumers from their canonical source.

Animation expresses known activity and must stop on stale evidence, backgrounding or Reduce Motion. Never use animation as the only sign of work. Baked loops must close; paper never animates; limited-bandwidth displays update on meaningful report/state changes. Screen wake, card refresh and animation ticks never create MCP Events or new work.

Both daemons currently emit bounded read-only Dot cards. That producer does not automatically make every dashboard a Dot client. The first-party snapshot can carry a bounded character image and report relation. Both hosts prioritize fresh attention reports, then fresh work, then historical reports and finally requests without a report. A new request alone cannot hide an earlier live wait. Rich remote creature snapshots still need an additive, capability-aware contract with freshness, absence/clearing and reconnect behavior; do not invent a session to transport them. Existing clients may skip an unknown module. The [e-ink contract](eink-surface-contract.md) and [surface protocol](surface-protocol.md) retain authority over delivery, arbitration and controls.

## Acceptance before marking a surface complete

1. Verify identity at the actual display size, monochrome/high contrast and reduced motion; status remains legible without animation or hue.
2. Exercise stopped hosting, missing authorization, delivery-only receipt, fresh work, attention, completion, failure, future/stale timestamps and reconnect. Compare phase semantics against the shared generated reference.
3. Exercise both directions and each relationship kind, unknown targets, long/CJK text, duplicate/reordered reports and terminal history. Verify that reports cannot become approval or execution commands.
4. Check dense-scene occlusion, selection, accessibility labels and focus. Dot must not hide a higher-priority resident or affect session counts.
5. For hardware, inspect actual pixels and inputs, offline recovery, refresh/transport budget and loop closure. For 3D, inspect the assembled scene as well as model geometry.
6. Record contract, runtime, device and release evidence separately under the [handover evidence levels](../agentdeck-design-system/docs/handover.md#evidence-levels). Local tests and a preview are not live Dot or hardware acceptance.

Implementation and interoperability evidence stays in the [Dot integration plan](dot-mcp-events-plan.md); this document is the canonical visual contract.

## Connection readiness and reported activity

Configuration only makes the companion discoverable. The host emits an explicit
`authorized` boolean for a current, unrevoked grant with `agentdeck:report`.
False displays **Not linked** (phase 8) in status chrome and fixed control keys.
It removes the habitat resident even if an old report remains. True without a report displays **Awaiting activity**; it does not
prove the client is Dot or that unrelated Dot work is idle. Missing authorization
metadata from an older host remains unknown and preserves legacy report handling.

Node and Swift author the same field. Generated Swift/Kotlin consumers and compact
firmware use the shared phase vocabulary; older firmware maps the new phase to
Unknown. Host-stopped takes precedence over authorization. Report freshness still
bounds work independently of connection permission. An approved grant is permission,
not a heartbeat or proof of a successful Dot invocation.

The initial 2026-10-09 live check found zero approved grants and zero requests while the
user was exercising Dot. This establishes that no task report reached this host;
it is not an animation failure. Only an actual authenticated Dot request/report
round trip can establish interoperability. MCP Events delivers our events to
ChatGPT; it does not provide a global Dot activity feed. A subsequent local OAuth
login exposed the five AgentDeck MCP tools to the local Codex client. That proves
client authorization and tool discovery, not Dot interoperability; the real Dot
claim/report round trip remains a separate acceptance gate.

The subsequent real Dot attempt and a Dot-created task both reported unavailable
AgentDeck MCP tools. The child task was created successfully, but neither attempt
produced a claim or report. See the [real-account result](dot-distribution-decision.md#real-account-validation).
Keep **Awaiting activity** and the absent habitat resident for this case; do not
infer Working from task creation, Completed from the child's error response, or
Not linked from tool absence when a local grant still exists.

The shared `DOT_HABITAT_PHASES` allow-list admits only valid working, attention,
completed and failed reports to immersive scenes and matrix overlays. Its generated
Swift/Kotlin/C++ mirrors prevent configuration or OAuth permission alone from
creating a floating resident. The toolbar and fixed first deck key retain setup
and history access. On Android tablets this is a measured row below the AgentDeck
hub in the scrollable System rail, never an absolute overlay over provider quotas.
Details open on tap. Hiding a portrait never removes an agent session or its controls.

The dedicated TC001 DOT status page and paper/status chrome may keep a labeled
connection state. They are diagnostic controls, not evidence of a present habitat
resident. The native 3D Hermes resident has a fixed, hinged scallop home authored in
Blender. Active work or waiting opens the lid before she emerges and swims;
idle/error returns her to that seat before she settles into the shell and the
lid closes. The substrate and bowl stay fixed throughout. Reduce Motion uses a
static open active pose or closed resting pose. The imported mesh bounds determine
contact height; the shell's hinge and the resident's lift remain independent.
