---
id: policy.app-review
title: App Review Notes
description: Review-facing rationale and sandbox invariants for the shipped Apple apps.
category: Engineering
locale: en
canonical: true
status: required
owner: Apple release maintainers
reviewed: 2026-09-02
revision: 2026-09-02
source_of_truth: apple/APP_REVIEW_NOTES.md
validators: [bash apple/scripts/verify-appstore-archive.sh]
---

# AgentDeck Dashboard — App Review Notes

**Prepared candidate — macOS 2.4.1, December 16. iOS remains at 2.4.0.** The marked fields below are drafts for review.

**Historical submission — macOS and iOS 2.0.0, November 2:** the owner authorized
build, upload and submission with updated media and localized copy. Submission/build readback is recorded
separately in RELEASING.md; preparation alone does not assert review or public availability.

**Historical prepared candidate — macOS 1.9.5, October 30:** the marked macOS Notes field
below prepares the integration correction after released 1.9.4. The October 30
19:47 UTC ASC readback shows 1.9.4 / 10001 READY_FOR_SALE with AFTER_APPROVAL.
1.9.5 needs a new version record; this preparation does not cancel, submit or
release a review. iOS is unchanged.

**Historical 9801 submission, October 27:** macOS 1.9.3 / 9801 was submitted
with the 1.9.3 notes and was `IN_REVIEW` at the October 28 readback; the
maintainer withdrew it on October 29 in favour of 1.9.4.

**Historical 9401 submission, October 23:** these macOS notes were submitted with
**1.9.2 / 9401** at **23:26:58 KST**, replacing the withdrawn 9301 submission.
They include the dashboard Keychain and Settings rendering corrections.
The [submission run](https://github.com/puritysb/AgentDeck/actions/runs/39969655330)
confirmed the exact build, repository copy and `AFTER_APPROVAL` setting. The
[final readback](https://github.com/puritysb/AgentDeck/actions/runs/39969780932)
confirmed **Waiting for Review** at that checkpoint. The
[October 24 public-release receipt](../RELEASING.md#2026-10-24-macos-192-9401-public-release)
supersedes that review status: macOS 1.9.2 / 9401 is public. The historical
[submission record](../RELEASING.md#2026-10-23-macos-settings-responsiveness-replacement)
retains its original artifact and scoped runtime evidence.

Standalone Swift receives Claude status-line
observations for diagnostics only; it does not promote them into current
account quota, gauges or subscription display. A documented interface does not
make a session snapshot a verified current-account reading. The earlier runtime
checks below do not validate this correction. Session observation and external
Node quota policy are unchanged.

**Historical 9301 delivery:** the [upload run](https://github.com/puritysb/AgentDeck/actions/runs/39892713289)
from `7e3d3033` succeeded at **2026-10-23 03:15:06 UTC**. The package's Info.plist
confirms **1.9.2 / 9301**; strict Apple Distribution signing for `QF36NDHYHD`,
package signing and App Store/Dot exclusion checks passed. All 25 automatic
full-verification gates passed in **21m 56s**; source CI passed 13 checks and skipped
the TTGO target compile check. The
[preparation readback](https://github.com/puritysb/AgentDeck/actions/runs/39894326306)
confirmed build 9301 Valid, its exact version association, `AFTER_APPROVAL`
release and matching English, Korean, Japanese and macOS reviewer text.
Apple recorded the [submission](https://github.com/puritysb/AgentDeck/actions/runs/39894729567)
at **12:23:33 KST on October 23**, under submission
`5e08427d-e1dc-4657-933e-609e9e6cbf1f`. The
[final readback](https://github.com/puritysb/AgentDeck/actions/runs/39894803126)
confirmed **Waiting for Review** and `AFTER_APPROVAL`. This is not a public release.
This status is outside the Notes field; see the
[replacement delivery record](../RELEASING.md#macos-192-replacement-delivery-2026-10-23).

**9201 withdrawn:** the [ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39886718986)
at **10:55:45 KST on October 23** confirmed macOS 1.9.2 **Developer Rejected**;
the portal showed the 10:13 submission as deleted. Build **9201 remains Valid**
as an uploaded artifact but is no longer under review. The
[Claude accuracy reassessment](../RELEASING.md#macos-192-claude-accuracy-reassessment-2026-10-23)
records the decision and withdrawal separately from the historical checks below.

**Historical delivery, October 23 at 10:13 KST:** macOS **1.9.2 / 9201** was submitted
and entered **Waiting for Review**, under submission
`f8ec7cb8-636e-4c1c-8026-f67a8fe4c582`. The prior 1.9.1 / 8601 submission was
cancelled. The [upload run](https://github.com/puritysb/AgentDeck/actions/runs/39879934528)
from `6d1b3238` succeeded and [ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39881726973)
confirmed build 9201 Valid. The English, Korean and Japanese What's New and the
macOS Review Notes then in use were saved and matched exactly after reload.
Automatic release after approval and immediate availability to all users were
selected; existing ratings were retained. **1.9.2 was not yet publicly released at that checkpoint.** iOS is
unchanged and npm 1.9.3 was unpublished at that checkpoint. Build, upload, submission
and withdrawal evidence is recorded separately in the [delivery record](../RELEASING.md#macos-192-delivery-2026-10-23).

_Paste the relevant platform's sections into App Store Connect's "Notes" field when submitting its verified candidate._

**Earlier candidate acceptance, October 23 — build 9101:** the Development-signed
derivative preserves the exported Store candidate's Release code, resources
and entitlements. The measured Shortcuts cases and actual system notification
click passed. A session-matched Swift status-line snapshot, classified as fresh
by that build, recorded Claude usage at 33% for 5 hours and 9% for 7 days. Gauge rendering is
still unverified because Claude is hidden in the user's existing Displayed
providers selection; that preference remains unchanged. These receipts establish
what the earlier build accepted, not that it represented current account usage.
They do not validate the replacement policy. Real Codex
Allow/Deny and unanswered fallback passed with a native controller under Node
and the Development-signed app. Intermittent accessibility timeouts remain
unexplained; later 2–6-second tool operations do not measure UI input latency.
Physical deck-button and sleep/wake checks were skipped because direct user
interaction was unavailable; neither is a pass or waiver. Runtime token
continuity and matching Node/Swift disk token values were verified across the
observed handover; cold launch, reboot and sleep/wake persistence were not.
This preparation status is not part of either Notes field; see the measured
scope and remaining limits in the [October 23 follow-up](../RELEASING.md#macos-192-authorization-and-acceptance-follow-up-2026-10-23).

**Historical build 9201 checks:** archive/package signatures and the Dot gate
passed. The derivative made by replacing its signing passed comparison against
the 9201 Store app. Cold Shortcuts List Waiting Sessions plus Count returned 0
in **3.56 seconds**, launching app PID **23875** while Node PID **69242** stayed
running. Dashboard, the Settings pane and return navigation passed. This does
not extend 9101's full acceptance record to 9201: although the executable source
inputs were unchanged, generated metadata ordering and the compiled
`ApmeStore.getSampleDict` function length differ. Byte identity and full semantic
equivalence between 9101 and 9201 have not been established. This internal
acceptance record is not part of either Notes field.

## What AgentDeck does

AgentDeck Dashboard is a real-time monitoring and evaluation app for AI coding agents (Claude Code, opt-in Codex lifecycle hooks, opt-in OpenCode local-server monitoring, opt-in Kiro CLI observation read from a user-granted `~/.kiro` folder, and OpenClaw Gateway sessions). The submitted macOS app's built-in Swift daemon owns the dashboard server, hook ingestion, session state, local-network pairing, APME Layer 2 evaluation, and native hardware modules. It shows live status, tool activity, and quality scores on Mac and on the paired iOS companion. When an agent genuinely waits on a question, AgentDeck shows the choices the agent itself supplied. The user may answer from the app, in which case the app replies to that agent's own local hook request with the option the user chose; if nobody answers, the request is released untouched and the agent's normal prompt appears in the user's terminal. AgentDeck never invents a choice and never proceeds on the user's behalf.

**Works standalone on Mac.** The review scope is a clean Mac running only the submitted Swift app. Dashboard, APME reports, the 17-target Device Preview, opt-in Claude/Codex observation, opt-in OpenCode/OpenClaw monitoring, opt-in Kiro observation, and iOS pairing work without another AgentDeck executable. Users start their chosen agent independently and AgentDeck receives only the integrations they enable.

**Glance rendering implementation (local development, not a release receipt).** The macOS daemon renders optional Glance framebuffers inside the app. A statically linked resvg library and bundled OFL fonts produce the same pixels as the Node daemon. There is no renderer executable, interpreter, runtime download, system-font scan or external install requirement. The app bundle includes `Glance-ThirdPartyNotices.txt` with the engine/font notices and source locations. X4 integration is reserved for the future companion-app work and is not claimed as physical-device acceptance.

**Optional native daemon relay (local implementation).** The macOS daemon accepts authenticated observed-session relay workers and can publish its own observed rows to an explicitly consented hub. Native Settings stores the hub endpoint/token in app-owned device-local Keychain. The existing pairing and browser-origin gates protect the listener; public health exposes only the capability. Commands return over the same outbound connection and must match current published/local session or held-request identity. Native workers support hook controls and held approvals, refuse terminal injection and unsupported commands, and expire disconnected/stale rows. No CLI, subprocess, runtime download or companion installation is used. Signed-app and two-Mac acceptance is recorded separately in the feature matrix.

**Scoped ATS exception for user-selected relay hubs.** The existing local daemon protocol uses HTTP/WebSocket. macOS adds `NSExceptionAllowsInsecureHTTPLoads` only for the RFC 6598 CIDR `100.64.0.0/10`, used by numeric Tailscale endpoints that are outside RFC 1918 local-network space. There is no arbitrary-load flag, public DNS exception, TLS-version reduction or custom server-trust bypass. The address range is not authentication or proof of a VPN; users explicitly choose and consent to a trusted hub, and non-loopback connections require its pairing token. This exception does not install or require Tailscale and does not change the iOS transport policy.

**Optional GitHub CI enrichment (local implementation).** Settings asks explicit consent for the selected repository/run identities sent to GitHub.com. Public repositories may be read anonymously; a user-pasted fine-grained token for selected private repositories is verified against GitHub's authenticated-user endpoint and stored in the app's own device-local Data Protection Keychain. Only a consent bit goes into preferences. The app never reads `gh` or another tool's credential store. Native bounded read-only HTTPS supplies existing CI-wait badges; denied, unavailable, incomplete or stale observations stay unknown. There is no workflow control, subprocess or external install requirement. Disconnect disables polling before attempting credential deletion.

**First use.** Users choose the 2D or available 3D appearance, optionally connect Claude Code or Codex through explicit file-access consent, and enter the dashboard. The app distinguishes observation being configured from a session actually arriving. Every step can be skipped, and Settings → Dashboard → Set Up AgentDeck reopens setup without clearing integrations. Hardware examples are optional: existing Stream Deck users can preview session keys, and companion owners can open pairing. No purchase, plugin installation, agent launch, or API key is required to complete setup. iOS/iPadOS offers appearance followed by bounded discovery, Mac approval or QR pairing, with retry/manual/offline recovery. QR does not provide connectivity across otherwise unreachable networks. Notification authorization is offered only when the user chooses it.

**Optional hardware extensions** render the same state on Stream Deck+ (Elgato plugin), Ulanzi D200H (Ulanzi Studio plugin), supported ESP32 status displays (native serial/network), Divoom Pixoo (network), and iDotMatrix / Divoom Timebox Mini (native CoreBluetooth). Hardware is not required.

The product page and screenshots describe only this standalone Swift-daemon experience. Features that are not implemented by the submitted Swift app are not claimed and are not part of the review flow.

The app is sandboxed. Entitlements below support local monitoring and user-selected integrations. There is no analytics or advertising SDK. The optional remote evaluation backends (Anthropic API, any user-configured OpenAI-compatible endpoint, MLX) are off by default and are disclosed in App Privacy; the default Foundation Models backend stays on-device.

## Network server rationale (port 9120+)

> An automated App Review analysis (2026-07-20) flagged this entitlement as having no matching functionality. The section below is the canonical **Resolution Center reply**. Answering the message is not sufficient on its own — the App Review Information → Notes field must also carry the rationale, or the same automated rejection recurs on the next build. Use the condensed block at the end of this document for that field.

AgentDeck Dashboard requires `com.apple.security.network.server`. The app is not only an outbound client — it listens for and responds to incoming connections on the local network.

**What listens.** The app runs an in-process local dashboard hub implemented with Apple's Network.framework. Two `NWListener` instances are created at launch — HTTP (`apple/AgentDeck/Daemon/Server/HTTPServer.swift`) and WebSocket (`apple/AgentDeck/Daemon/Server/WebSocketServer.swift`) — on port 9120 by default (user-configurable in Settings → Port, range 1024–65535; falls back within 9120–9139 when the default is occupied). The service is advertised on the local network via Bonjour as `_agentdeck._tcp`, as described by `NSLocalNetworkUsageDescription` in Info.plist.

**Optional device TLS listener.** A third, separate `NWListener` (`apple/AgentDeck/Daemon/Server/DeviceTLSServer.swift`) starts only after the owner has explicitly configured a device TLS identity on this Mac; without that configuration it never opens. It serves a read-only, scope-limited session and usage snapshot over TLS (native Security and Network APIs, no custom trust bypass) to individually revocable device credentials, and it never uses the dashboard's route table or pairing token. Unconfigured installs, including review installs, have only the two listeners above.

**Who connects in** (all incoming, none of which the app can initiate itself):

1. **The AgentDeck Dashboard iOS companion app** (same bundle family, `bound.serendipity.agent.deck`). The user's own iPhone/iPad discovers the Mac over Bonjour on the same Wi-Fi network and opens a WebSocket connection to the Mac to receive live session events. The Mac cannot reach the iOS device as a client — the iOS app is a pure client with no server entitlement, so this data path only exists if the Mac accepts inbound connections.
2. **AI coding-agent lifecycle hooks.** When the user opts in, Claude Code / Codex (the user's own separately-installed CLIs, running in their own terminal under their own process tree) POST session events to `http://127.0.0.1:<port>/hooks/...`. AgentDeck is the HTTP server receiving those POSTs.
3. **Optional hardware plugins** on the same machine or LAN — the Elgato Stream Deck plugin and the Ulanzi Studio plugin connect inbound over WebSocket to render session state on the user's deck hardware.
4. **Optional paired Pocket Daily readers** on the same LAN — an offline-first e-reader pulls a bounded Surface feed and a bundled Japanese study pack. The read-only pack endpoint requires the same pairing token plus the registered eight-field Surface identity and explicit learning-pack capabilities.

**Scope and safety.**

- Binding is limited to loopback and the local network interfaces. The app opens no firewall rules, performs no port mapping/UPnP, and accepts no traffic from the public internet.
- Endpoints are read-only dashboard reads plus the local hook POST endpoint.
- Connections from outside the machine must be paired (the iOS companion pairs via a QR code / auth token shown on the Mac). This is enforced at the socket layer: a non-local WebSocket upgrade without the pairing token is rejected with 401, non-local HTTP requests without the token are denied except a minimal `GET /health` that carries no credentials or session data, and the Bonjour TXT record never contains the token. A web page open in a browser on the Mac is held to the same rule: it connects from the machine itself, so its `Host` and `Origin` headers identify it, and it must carry the token.
- Since 1.2.0 a refused device additionally surfaces as a pending entry in the Mac's **Pair a Device** window, where the user may approve that specific device. Approval is granted on the Mac by the user and scoped to the one device (its random per-install id, or its address for devices that predate the id header); it mints no credential, opens no new endpoint, and a device can never approve itself. The default with no user action remains refusal.
- The learning pack is a non-executable signed-bundle resource. Before serving it, the Swift daemon verifies its CC BY-SA 4.0 source ledger and attribution, transfer MD5, fixed-format header checksum, and payload SHA-256. It reads no external file and starts no process.

**How to verify during review.** Launch the app, then open Settings → Port to see the active listening port (9120 by default), and use "Pair iPad" in the menu bar to display the pairing QR code the iOS companion scans to connect inbound. With the app running, `lsof -nP -iTCP -sTCP:LISTEN | grep AgentDeck` shows the AgentDeck process listening on it.

Without `com.apple.security.network.server` the iOS companion, the agent hooks, and the hardware plugins all lose their only data path, which removes the central feature of the product.

## Bonjour (`_agentdeck._tcp`)

Used so the iOS companion can discover the Mac dashboard on the same LAN without asking the user for an IP address. `NSLocalNetworkUsageDescription` in Info.plist explains this to the user at the system prompt.

## Sandbox Data Container

AgentDeck stores daemon state (session registry, auth token, cached usage metrics, APME evaluation SQLite database) inside the app's own sandbox container at `Application Support/AgentDeck`. The build does not request the optional App Groups entitlement because the submitted app has no helper, extension, or login item. Data stays local unless the user explicitly selects a disclosed network integration such as Anthropic API evaluation.

## Hook installation (Claude Code settings file)

AgentDeck can optionally register hooks in `~/.claude/settings.json` so Claude Code sessions report state to the dashboard. This is entirely opt-in:

1. On first launch the dashboard does **not** touch that file.
2. The user navigates to Settings → Claude Code Hooks → "Enable Claude Code Hooks…".
3. An `NSAlert` explains what keys will be written.
4. On acceptance, an `NSOpenPanel` requires the user to explicitly pick `~/.claude/settings.json`. Only then do we acquire a security-scoped bookmark and write the hook entries.
5. Writes are scoped to this single user-selected file; the app reads no other files in `~/.claude/`.

The UI also offers a "Remove" button that deletes our hook entries and revokes the bookmark.

The `PermissionRequest` event makes Claude's actual permission request visible
as it is about to ask, with its permission Notification as a fallback. This
display signal never creates an answerable request or replaces a held request's
identity. AgentDeck does not approve anything merely because the event arrived.

The optional Claude status-line integration receives session observations
through a local HTTP endpoint. In the replacement macOS 1.9.2 candidate these
observations provide diagnostic metadata only: the standalone Swift daemon
does not use them to display 5-hour/7-day account usage or a Claude subscription.
Claude's documented status-line interface does not prove that a session
snapshot represents current account usage. Settings offers Wrap / Always / Off;
an existing user status line is preserved and restored on removal. With no
status line configured, enabling one is an explicit choice because it hides
Claude's footer hints. No direct OAuth access or subprocess is added. Session
monitoring and the external Node daemon's existing quota policy are unchanged.

When Claude Code uses child agents or agent teams, the same opt-in integration
receives lifecycle-only `SubagentStart`, `SubagentStop`, `TaskCompleted`, and
`TeammateIdle` events. AgentDeck collapses those signals into concise Timeline
start/completion summaries inside the parent session. It does not create
controllable child sessions, send messages or approvals to children, or read
or modify Claude Code's team configuration. The Terrarium may derive a
non-interactive ring, wire, and satellite accent around that same parent from
the summarized Timeline rows. These accents are decorative, have no hit target,
and do not expose child-agent controls.

## Local notifications

AgentDeck posts a local `UNUserNotification` on macOS when a monitored session genuinely waits for the user's response (e.g. Claude Code shows a permission prompt in the user's terminal), and clears it the moment the session moves on. Nothing is requested at launch: authorization is asked only when the user presses "Choose Notifications…" on the last setup step or in Settings → Dashboard, which shows the system dialog directly. If notifications were turned off, the same button explains that and opens AgentDeck's page in System Settings → Notifications. These macOS attention notifications remain local. The optional iPhone CloudKit route is described separately below.

Clicking a notification opens that session in the macOS Dashboard. The request
includes a credential-free host identity and session ID; it does not answer the
prompt or change the control target on connected hardware. If the host changed,
the session ended, or the roster cannot be refreshed, the app explains that the
session could not be opened instead of selecting another session.

## Optional read-only remote monitoring (source implemented; Production acceptance pending)

Mac Settings → Remote monitoring offers explicit sharing of encrypted aggregate
working/waiting counts, source times and random attention IDs through the user's
private CloudKit database. iPhone/iPad's Remote tab is reachable without local
network discovery or pairing. Both devices use the same Apple Account. No
question text, project name, transcript, path, credential or daemon token is
uploaded. There is no AgentDeck-operated backend, external helper or subprocess.
The Mac app itself must remain running and online for new observations.
A separate sharing setting adds bounded agent/state/start-time rows and
available account usage windows with their original observation/reset times;
private session text and provider credentials remain local.

The iPhone separately enables receiving and chooses visible notifications;
authorization is never requested at launch. CloudKit sends generic creation
alerts and Apple forwards eligible iPhone alerts to the paired Watch. Opening an
alert refreshes a read-only summary/event and reports
resolved, expired or unconfirmed state. Cloud data cannot answer or approve any
request. Cached observations retain their original time and become historical.

The included Apple Watch app is a read-only viewer of the same summary: it reads
the user's private CloudKit database with the same Apple Account, shows counts,
agent types, states and allowance windows, and offers four complications. It
has no network listener, no LAN connection, no push registration of its own and
no way to answer or approve anything. A forwarded alert shows a graphical long
look built from the Watch's last saved summary for the same account. Without a
Mac that has Remote monitoring turned on, the Watch shows "Turn on Remote
observation in AgentDeck on your Mac."

After a reinstall, the same Apple Account can explicitly replace a stopped
publisher or one inactive for at least 24 hours. Recovery leaves sharing off
and requires a fresh opt-in for receiver notifications.

Stop sharing records a disabled state, with durable retry when offline. Delete
remote data stops sharing and removes this installation's product records and
subscriptions; uncertain deletion stays pending. Stop receiving clears the
phone reader and removes its subscription. Account changes revoke consent and
isolate pending cleanup to the original account. Already delivered notifications
and Apple's backup retention are not under the app's erasure control.

Review acceptance must use the actual signed Production/TestFlight pair and
deployed schema. Earlier Development notification/device evidence is not a
claim of Production availability. See `docs/apple-remote-observation.md` for
the schema, signing, privacy and device matrix required before submission.

## macOS Shortcuts

The main macOS app exposes **List Waiting Sessions** and **Open Session** through
App Intents. Both actions run in the foreground. The list returns the project,
agent, question and observation time for live sessions awaiting a response; it
requires a recent session roster and reports unavailable data as an error, not
as an empty queue. Open Session uses the same local Dashboard navigation as a
notification click. Startup readiness is bounded to eight seconds. These actions
do not launch coding agents, approve requests or execute commands. They add no
extension, entitlement, helper, external service or new permission prompt.

To review: in macOS Shortcuts, add AgentDeck's List Waiting Sessions, choose an
item from its result and pass it to Open Session. A live empty roster returns an
empty list; a disconnected app reports that its session list is unavailable.

## Bluetooth entitlement (`com.apple.security.device.bluetooth`)

> This section is also the canonical reply to the Guideline 2.4.5(i) question "describe how and where the app uses `com.apple.security.device.bluetooth`".

Used to drive the optional iDotMatrix and Divoom Timebox Mini LED pixel displays over Bluetooth Low Energy, using Apple's first-party CoreBluetooth framework (no subprocess, no bundled interpreter). AgentDeck acts only as a BLE *central*: it scans for the user's own display, connects, and writes display frames over a GATT characteristic. `NSBluetoothAlwaysUsageDescription` in Info.plist explains the purpose at the system prompt.

**Where in the app.** Both devices are paired from Settings → ESP32 & Pixoo, each with its own sheet:

- **iDotMatrix LED display → "Pair…"** (`UI/Settings/IDotMatrixSheet.swift`). Tapping **Scan** runs a CoreBluetooth scan for peripherals advertising the iDotMatrix service UUID `000000fa-…` or a known panel name family (`IDM-`, `iPixel-`); the user picks one and taps **Pair**. The selected `CBPeripheral.identifier` is stored and `IDotMatrixModule` drives the panel over BLE.
- **Divoom Timebox Mini → "Pair…"** (`UI/Settings/TimeboxSheet.swift`). Same flow against the `TimeBox-mini-light` advertised name, driven by `TimeboxModule`.

Each sheet also exposes a brightness slider that writes to the connected panel live, and a trash button that unpairs — on unpair AgentDeck sends a farewell frame (black for Timebox, OFFLINE for iDotMatrix) so the hardware does not keep displaying stale state, then drops the GATT link.

Note that these are BLE peripherals reached directly through CoreBluetooth, so they never appear in macOS System Settings → Bluetooth; the in-app sheets above are the only pairing UI. A reviewer without either display sees an empty "No device yet" list and a Scan button that finds nothing — the feature is inert, and nothing else in the app depends on it.

## Audio input + serial entitlements

- Microphone (`com.apple.security.device.audio-input`) drives the optional voice-command input for AI sessions. Usage description in Info.plist explains the purpose at the system prompt.
- Serial (`com.apple.security.device.serial`) is only used by optional ESP32-based status displays over USB-serial. Inert unless the user connects such hardware.

## WeatherKit entitlement (`com.apple.developer.weatherkit`)

The macOS Dashboard uses Apple's WeatherKit framework to show current conditions
after the user explicitly chooses Use Current Location. Apple Weather values stay
inside the app and use only an in-memory refresh cache; the Dashboard displays the
provider's Apple Weather mark and legal attribution link. The local-network portable
feed uses separately attributed MET Norway open data, not Apple Weather. AgentDeck
does not infer location from an IP address or retain location history. No analytics,
AgentDeck cloud backend, or subprocess is involved.

Portable Feed responses can also include locally selected adaptive Pocket cards
(PULSE, NUDGE and QUEST). Their selection uses already available session/weather
context; no remote model or executable is downloaded or launched. Device choices
return through the existing authenticated Outbox. Learning persistence contains
only category counters, hour buckets, bounded exposure/answer metadata and opaque
content fingerprints, never session names, card copy or weather locations.
Conditional and OTA-first responses do not count as new card exposure. The app
adds no analytics upload or account credential requirement for this feature.

The one-time Core Location result is immediately rounded to two decimal places
(roughly 1 km), stored only in the app container, and declared as unlinked coarse
location for app functionality in `PrivacyInfo.xcprivacy`.

**Prerequisite that lives outside the repository.** The App ID
`bound.serendipity.agent.deck` must have WeatherKit enabled under **both**
Capabilities and App Services in the developer portal. The entitlement and the
provisioning profile reflect only the first; the framework's request-time JWT
needs the second. With App Services off — the state found on 2026-09-02 while
answering the 5.2.5 question — `WeatherService.weather(for:)` throws on every
build and the Dashboard falls back to the MET Norway feed with *that*
provider's attribution, so the Apple Weather mark is on no screen at all. The
toggle is account state: flipping it needs no new binary.

**Reviewer path (macOS).** Open AgentDeck Settings → Dashboard → Weather
context and click **Use Current Location**. After granting the macOS location
prompt, close Settings. The weather pill at the top of the Dashboard displays
the WeatherKit-provided ** Weather** mark. Clicking the mark opens
WeatherKit's `legalPageURL` (`https://weatherkit.apple.com/legal-attribution.html`).
The App Review Information attachment `weatherkit-attribution-macos.mov` is a
recording of this complete flow on a physical Mac.

### Guideline 5.2.5 + 2.3.10 reply for macOS 1.2.0 (5801)

```text
Hello,

Thank you for the review. Both items are resolved without a new binary.

Guideline 5.2.5 — AgentDeck supports WeatherKit and build 5801 already follows the attribution requirements: the Dashboard's weather pill renders the  Weather mark supplied by WeatherKit's attribution API, and clicking the mark opens Apple's legal attribution page. While preparing the recording we found that WeatherKit was enabled for the App ID under Capabilities but not under App Services, which made the request fail and the Dashboard show the separately attributed MET Norway fallback instead. That App Services setting is now enabled. The attached weatherkit-attribution-macos.mov, recorded on a physical Mac, shows the complete flow:

1. AgentDeck Settings → Dashboard → Weather context → Use Current Location.
2. After location consent, the weather pill appears at the top of the Dashboard with the  Weather mark.
3. Clicking the mark opens Apple's WeatherKit legal-attribution page.

Apple Weather values stay inside the Mac app and are cached only in memory. Paired offline-first readers use separately attributed MET Norway data; Apple Weather data is never exported to them. The Review Notes now include this reviewer path.

Guideline 2.3.10 — The Android reference has been removed from the What's New text in English, Korean, and Japanese.

Please continue the review of macOS 1.2.0 (5801).

Thank you.
```

## Subprocess execution

**The App Store build of AgentDeck does not spawn any subprocess or create shell scripts for Terminal.** The macOS source tree contains no `Process()` invocation, no `.command` script writer, no AppleScript paths, and no probes for external binaries (`security`, `sqlite3`, `bin/sh`, `/usr/bin/env`, `openclaw`, `whisper-cli`, `networksetup`, `node`, `adb`). The `AGENTDECK_APP_STORE` Swift compile condition is retained as a defense-in-depth gate, and a CI script (`apple/scripts/verify-appstore-archive.sh`) runs after archive to fail the pipeline if any forbidden path string ever reappears in the shipped `.app`'s main Mach-O, or if any bundled executable besides the signed AgentDeck binary is present.

### What about the Claude Code hook commands?

Claude Code hooks run `python3` / `curl` at the user's shell prompt, in their own terminal session, under Claude Code's process tree — not AgentDeck's. The hook *string* is data AgentDeck writes (with the user's explicit consent via `NSOpenPanel` + security-scoped bookmark) into `~/.claude/settings.json`. Claude Code's own runtime is what eventually executes that string when the user runs Claude Code. AgentDeck itself only receives HTTP POSTs from those hooks on `localhost:9120`.

### Bundled helpers

The island appears by default on a MacBook with a notch and optionally on any display.
To try the island without an agent, choose Try Session Island in Settings → Dashboard. Click the sample island and choose an answer. The exercise sends no commands. On a live island, right-click and choose Browse Sessions with Keyboard. Use the arrow keys to select a row and Esc to leave. Global shortcuts are optional and off by default.
Right-click the island and choose Presentation Mode to hide it. Use the eye icon in the menu bar to resume. Other windows and notifications remain visible. In Settings, hide project and question details until expansion to keep previews brief.
On click, AppKit can reveal a known iTerm2 pane, Codex thread or Claude chat in
a running app, or activate the local agent's host. The active local connection
supplies identifiers only. Unknown destinations open in AgentDeck's Dashboard.

The App Store archive contains no `Contents/Helpers/`, no `Contents/Resources/node`, no `Contents/Resources/agentdeck-runtime`, and no `Contents/Resources/bridge/cli.js`. The sole binary is `Contents/MacOS/AgentDeck`; non-executable resources include the attributed CC BY-SA Japanese study pack. Every feature claimed on the product page is implemented by that Swift app and its sandbox-approved frameworks.

### OpenClaw Gateway integration

Unlike the other advanced integrations, OpenClaw **is** first-class in the App Store build — entirely through the local network and (optionally) explicit user-selected file scope, never through subprocess or unsolicited file I/O:

- AgentDeck requires a local Gateway configured for TLS with a certificate valid for `localhost`. Under Settings → Integrations → OpenClaw → Advanced, choose **Import Gateway certificate** and select the verified public server certificate (PEM or DER). AgentDeck checks this certificate at `wss://localhost:18789` before sending credentials. The Gateway itself is the user's own program, started independently. AgentDeck never spawns the `openclaw` CLI and never enumerates the contents of `~/.openclaw/`. The only programmatic touch of that path is a single `FileManager.fileExists` existence check used to decide where the Import-token open-panel should *start* navigation (see step 2): if `~/.openclaw/` exists, the panel's `directoryURL` is set there so the (non-hidden) `openclaw.json` is immediately visible; otherwise it falls back to the user's real home directory. `directoryURL` is only a Powerbox navigation hint and grants no read access by itself. No file under that directory is read unless the user explicitly selects it in step 2.
- When the adapter first starts with a selected Gateway certificate, AgentDeck generates its own Ed25519 key pair (stored in the macOS Keychain, accessible-after-first-unlock / this-device-only). The public key's SHA-256 hex becomes the `deviceId` sent to the Gateway during the v3 pairing handshake. A short-lived `deviceToken` issued by the Gateway is used for subsequent reconnects.
- The user must approve the new device in OpenClaw's Web UI — AgentDeck only displays the pairing state; it never writes to OpenClaw's own config.
- **Optional shared-token mode.** If the user's Gateway is configured to require a shared token in addition to (or instead of) device pairing, the user can provide it in two ways:
  1. Paste the value into Settings → Integrations → OpenClaw → Advanced ("Shared Gateway token") and tap "Save".
  2. Tap "Import token" in the OpenClaw troubleshoot row. AgentDeck presents an `NSOpenPanel`. The panel's title and message text mention `~/.openclaw/openclaw.json` as the *typical* OpenClaw config location — this is human-readable hint text only. `directoryURL` is set to `~/.openclaw/` when that folder exists (so the non-hidden `openclaw.json` is immediately visible), otherwise to the user's real home directory (resolved via `getpwuid(getuid()).pw_dir`, since `NSHomeDirectory()` inside the sandbox returns the app's container path which is not where OpenClaw lives). The only programmatic file-system call before the user selects anything is a single `FileManager.fileExists` check to choose that starting folder — no directory enumeration. The panel itself runs in Powerbox outside the sandbox and is allowed to present that path as a navigation starting point; the hint grants no read permission by itself — only what the user explicitly selects in the panel is readable. The panel does **not** preselect any specific file, the user is free to navigate elsewhere or cancel, and AgentDeck never opens, traverses, or enumerates any path under the user's real home outside the file the user picks here. The selected file's bytes are read into memory (`Data(contentsOf:)`) and parsed via `JSONSerialization`; from the resulting object **only the gateway token string is used** — it is written to the macOS Keychain via `OpenClawGatewayTokenStore`, and every other parsed value goes out of scope and is freed when the import method returns. The read is performed inside a `startAccessingSecurityScopedResource()` / `defer stop` pair under the existing `com.apple.security.files.user-selected.read-write` entitlement. AgentDeck additionally stores an app-scoped security-scoped bookmark to **the single file the user picked** (under `com.apple.security.files.bookmarks.app-scope`, the same mechanism used for the Claude/Codex/Antigravity file integrations) so that a later rotated token can be re-read from that same file on reconnect — never any other path. The bookmark is revoked when the user taps "Clear" on the token.
- Reviewers without OpenClaw installed will see "Not configured" and can skip this integration entirely. The "Import token" button is also fully optional — reviewers can validate the panel without selecting any file.

### OpenCode (opt-in monitoring and observer file setup)

Settings → Integrations → OpenCode also offers optional **observer file setup**.
The user picks an existing OpenCode plugins directory through NSOpenPanel,
then explicitly chooses Install / Update. An app-scoped security bookmark retains
access to that folder. The app writes only `agentdeck.js` and its owned
`agentdeck-connection.json` receiver data; it never edits OpenCode JSON/JSONC,
package manifests, credentials or other plugins. The bundled template is
canonical AgentDeck source packaged as JSON data, never executed by this app.
OpenCode independently loads the installed plugin. No interpreter, subprocess,
companion-install prompt or new entitlement is added.

This native installation is observation-only: it sends activity to the ready
local receiver, including after port changes, and never polls device commands.
Permission/question attention remains display-only. Installation receipts do
not claim event delivery. Modified or unrecognized files and symlinks are
refused; only verified owned files can be updated or removed. Removing folder
access leaves installed files in place. Removal deletes the verified plugin and
receiver file, and revokes the bookmark. An already-running OpenCode process
retains loaded code until it exits. The existing server-monitoring option below
remains separate and off by default.

OpenCode session monitoring in the App Store build is an **opt-in, read-only local network client** to a server the user runs themselves — the same posture as the OpenClaw Gateway integration:

- The feature is **off by default**. While off, AgentDeck makes zero OpenCode-related network probes. The user enables it from Settings → Integrations → OpenCode ("Monitor OpenCode server").
- When enabled, AgentDeck connects (plain `URLSession`, `com.apple.security.network.client`) to an OpenCode HTTP server that the user started independently in their own terminal (`opencode serve`). Discovery is limited to exactly three inputs: (1) the URL the user typed into Settings (default `http://127.0.0.1:4096`), (2) a health check of OpenCode's fixed default port 4096 (the same shape as the OpenClaw fixed-port probe on 18789), and (3) macOS process metadata (`sysctl KERN_PROC_ALL` / `KERN_PROCARGS2` — the same first-party API already used for Codex Desktop detection) to notice an `opencode` process the user launched with an explicit `--port N` argument. AgentDeck does **not** port-scan and never spawns `opencode`.
- The connection consumes OpenCode's own read-only event stream (`GET /global/event`, Server-Sent Events) and renders session rows (project, working/idle, current tool). When OpenCode reports a permission request, AgentDeck shows a display-only "needs attention" state — the user responds in their own OpenCode terminal; AgentDeck sends no commands to the server.
- Reviewers without OpenCode installed see "Not configured" with the toggle off; the integration is fully inert. No OpenCode-related copy prompts the user to install or launch OpenCode or a companion executable. Observer file installation is the separate, explicit consent action described above.

### Antigravity (usage only in the App Store build)

Antigravity coding-session monitoring is intentionally **not** claimed by the submitted app. Its only App Store feature is a user-approved local status integration: the user explicitly selects the Antigravity `state.vscdb` file through an `NSOpenPanel`, AgentDeck stores a security-scoped bookmark to that one file, and the dashboard displays plan/credit information only when parseable. AgentDeck does not install Antigravity hooks, spawn another app, enumerate the user's real home directory, or scan processes.

### Codex observation path

Codex (OpenAI's CLI) is observed through a fully opt-in path that mirrors the Claude Code hook flow:

1. The user enables it from Settings → Integrations → "Enable Codex Observation…".
2. An `NSAlert` explains that AgentDeck will write Codex lifecycle hook entries into `~/.codex/config.toml`, with optional `notify` and `[otel]` fallback entries when the user has not already configured those channels.
3. On acceptance, an `NSOpenPanel` requires the user to explicitly pick `~/.codex/config.toml`. Only then do we acquire a security-scoped bookmark and write the entries.
4. AgentDeck only edits inside its own fenced TOML block (`# >>> AgentDeck managed (do not edit) <<<` / `# <<<` markers) — user keys (`model`, profiles, MCP servers) are preserved verbatim. If the user already wrote `[features]` or `[hooks]`, AgentDeck aborts instead of unsafe-merging lifecycle hooks. If the user already wrote a top-level `notify` or `[otel]`, AgentDeck still installs lifecycle hooks but omits that optional fallback/exporter to avoid duplicate keys.
5. The values written enable `[features] hooks = true` and inline `[[hooks.*]]` command hooks. Those commands resolve AgentDeck's local-only HTTP port and POST Codex hook JSON to `http://127.0.0.1:$PORT/hooks/codex_session_start`, `/hooks/codex_user_prompt_submit`, `/hooks/codex_tool_start`, `/hooks/codex_tool_end`, `/hooks/codex_stop`, `/hooks/codex_subagent_start`, and `/hooks/codex_subagent_stop`. The two subagent endpoints produce read-only parent-Timeline summaries and never return control or approval decisions. Optional fallback entries POST notify JSON to `/hooks/codex_turn_complete` and OTel JSON traces to `/otel/v1/traces` (`protocol = "json"`). All endpoints listen on `127.0.0.1` only. The OTel `endpoint` is rewritten on every daemon startup so it always reflects the actual port the daemon is bound to.
6. At runtime, Codex (the user's separately-installed CLI) is what eventually executes that snippet under its own process tree — not AgentDeck. AgentDeck itself only receives HTTP POSTs.

The Settings panel offers a "Remove" button that strips AgentDeck's fenced block and revokes the bookmark; it leaves all user-authored TOML keys untouched. Reviewers without Codex installed see "Not configured"; the panel remains inert.

Device approvals are a separate, off-by-default option in the Codex Integrations
row. Enabling it adds a second `PermissionRequest` handler to AgentDeck's managed
hook block; Codex asks the user to review that hook. With a connected device and
a visible session, its local HTTP request can wait up to 25 seconds for a user
Allow/Deny choice. If unanswered, disconnected or no longer applicable, the hold
returns no decision and Codex continues its own prompt flow. The Swift app only
answers the local HTTP request; it never launches Codex or decides automatically.

Separately, the Codex Integrations row offers an optional **usage display** that mirrors the Antigravity `state.vscdb` pattern exactly: the user explicitly picks their `~/.codex` folder through an `NSOpenPanel` (`canChooseDirectories`, starting at `~/.codex` resolved via `getpwuid(getuid()).pw_dir`, no preselection, no enumeration before selection), AgentDeck stores an app-scoped security-scoped bookmark to that one folder, and reads are performed inside a `startAccessingSecurityScopedResource()` / `defer stop` pair under the existing `com.apple.security.files.user-selected.read-write` entitlement. From that folder AgentDeck reads only `auth.json` (ChatGPT plan + subscription expiry) and the trailing bytes of the newest `sessions/.../rollout-*.jsonl` file (the `rate_limits` snapshot Codex itself writes — a 5h/7d-style usage gauge). For live account quota, the access token and account ID from that same user-selected `auth.json` are used only for a read-only HTTPS GET to `https://chatgpt.com/backend-api/wham/usage`, the endpoint used by Codex itself. Native URLSession polls at most every 30 seconds automatically with an 8-second request/10-second resource timeout and failure backoff; redirects, disk HTTP caching and cookies are disabled. Credentials are not logged or copied to storage, and AgentDeck neither refreshes tokens nor redeems reset credits. Local rollout snapshots remain the fallback. There is no home-relative-path entitlement and no subprocess; when the user has not granted the folder the row simply shows the plan/usage region collapsed. A "Remove access" button revokes the bookmark.

AgentDeck observes Codex and OpenCode only through the opt-in Swift paths described above; users start their chosen agent independently.

## Hermes observation (1.7.0)

Hermes sessions render as a mermaid in the aquarium and previews. They are
read-only: no approval, prompt injection, voice target or installer is exposed.
The Swift receiver accepts observer hooks directly over loopback; it does not
require a Node daemon. Settings → Integrations → Hermes optionally lets the
user select an **existing** observer folder through NSOpenPanel. AgentDeck
stores a security-scoped bookmark and writes only its `connection.json` data
file when this Mac's receiver is ready, including after a port change or local
daemon handover. It checks the existing ownership marker and plugin files but
never installs, enables, loads or executes Python. No companion-install prompt,
new entitlement or home-relative-path exception is added. File access is scoped
to the user-selected folder. “Stop syncing” revokes that access; the last saved
port remains in place. Saved settings do not claim live activity: the row only
reports received activity when a live Hermes session is present. Standalone
review does not require Hermes; built-in previews work without it.

## APME evaluation module

AgentDeck can evaluate finished agent turns against configurable rubrics (and, on demand, run an independent "REVIEW" risk check). In the App Store build:
- Default backend is **Apple Intelligence (Foundation Models)** — on-device, zero-cost, no network.
- Alternatives are opt-in and clearly labeled in Settings, and all use only already-declared entitlements — **no subprocess, no bundled interpreter, no install nudge**:
  - **OpenAI-compatible** (`com.apple.security.network.client`): a single outbound-HTTP adapter that talks to any OpenAI-compatible chat server the user *already runs or subscribes to* — a local Ollama (`127.0.0.1:11434`), LM Studio (`127.0.0.1:1234`), vLLM/llama.cpp, or a cloud endpoint like OpenRouter (with the user's own API key). The user types the endpoint (and key, if the endpoint is remote) into Settings. AgentDeck never installs, prompts to install, or spawns any of these — it only sends `POST /v1/chat/completions`.
  - **Anthropic API** — the user's own key, disclosed as paid.
  - **MLX local server** — outbound HTTP to a server the user started.
- **Local-server detection is loopback HTTP only.** Settings offers a "Detect local servers" button (and the REVIEW setup panel offers the same) that issues HTTP GETs to the standard loopback ports (`127.0.0.1:11434/api/tags`, `:1234/v1/models`, `:8800/v1/models`) to notice a server the user already runs. This is a network read, **not** a subprocess — there is no `ollama list` / CLI invocation anywhere. If nothing is running, the probe returns an empty list within ~1.2s and nothing changes.
- The copy never tells the user to install anything: it says "point AgentDeck at a server you already run." REVIEW itself is opt-in and the on-device default works with zero setup, so the app is never broken without an external provider.
- Layer 1 deterministic checks (git/pnpm introspection) are **disabled** in the App Store build because they require subprocess access outside the sandbox. The UI surfaces this explicitly — users still get Layer 2 LLM-based scoring.
- The menu-bar popup includes a compact Activity pane (total active time, per-agent task count/time, and three recent task labels); its **Full report** button opens the detailed Activity tab. Both read the same small local projection of APME task/turn rows, while the full tab additionally shows project, time, tokens, and score. Duration sums agent turn intervals, so time spent by the user reading or typing is not counted as agent work.
- When an independently running same-user CLI daemon owns the local port, the Swift app periodically reads its authenticated loopback-only `/apme/activity` projection. Each tier retains its own SQLite database; the app never opens the CLI database, launches the CLI, scans another container, or rewrites source rows. The disposable JSON cache is deterministically deduplicated with the Swift projection when displayed.

## Timeline summary backend

The dashboard timeline shows a one-line topic under each completed turn (the `chat_end` row). To produce that label, the App Store build calls a chain of cost-free local backends:
- **Apple Intelligence (FoundationModels)** — on-device, zero-cost, no network. Used first when available (macOS 26+, Apple Silicon, Apple Intelligence enabled). Same framework call shape as APME.
- **MLX local server** — outbound HTTP to `127.0.0.1:8800`, only attempted when the user has independently started a local MLX server. AgentDeck does not install, prompt for, or spawn MLX; if the server isn't running, the call returns nil within ~2s and the chain falls through.
- **Heuristic** — pure-Swift first-line extractor. Always available; runs as the chain's floor.

No subprocess, no bundled interpreter, no third-party network call, no install nudge. Users can pick a specific backend (or stick with the default `Auto`) from Settings → Timeline summary. The same `verify-appstore-archive.sh` CI gate that covers APME also covers this path because both share `TimelineSummarizer.swift` / `ApmeJudgeFoundationModels.swift` and only use entitlements already declared (`com.apple.security.network.client` for outbound localhost).

## Stream Deck+ dependency

AgentDeck's Stream Deck+ integration renders session state on Stream Deck+ keys via Elgato's Stream Deck plugin SDK. This optional hardware path requires Elgato's Stream Deck software. If a user plugs in a Stream Deck+ without Elgato's software, AgentDeck shows that the integration is unavailable and links to Elgato's setup information. Reviewers testing without Elgato hardware can skip this integration entirely — the rest of the app does not depend on it.

## iOS companion

The iOS companion discovers Macs via Bonjour. For live LAN access, the user scans or imports a public TLS profile from a trusted Mac, verifies the certificate fingerprint and enters a separate six-digit code. The app exchanges the code over HTTPS and stores the resulting device credential in the Keychain. The Mac can revoke one device without disconnecting others. The iOS companion acts as a client and requires no network-server entitlement.

When no Mac is present, foreground discovery ends after approximately 10 seconds, and a hard deadline stops the activity indicator regardless of which discovery step is in flight. The screen then shows the stable terminal state **“No AgentDeck found on this network”** with no activity indicator and offers **Search Again**, **Enter URL Manually**, and **Explore without a Mac**. Stopping a connection attempt always lands on that same recoverable state. Bonjour remains active in the background, so a Mac that comes online later is discovered and connected automatically. “Explore without a Mac” opens the built-in synthetic Device Preview; it uses only local Swift rendering and requires no account, network server, agent session, or hardware.

## Review instructions — macOS

No account required. To see the app's features:

1. Launch the app. A first-run onboarding sheet walks the user through the value prop, available AI agents, and iPad pairing. Dismissing it opens the empty dashboard with a prompt to "Preview Devices".
2. Click "Preview Devices" from the menu bar to see how AgentDeck renders sessions on the built-in preview targets — no real hardware required.
3. After hooks are enabled, sessions the user starts independently appear automatically in the dashboard. AgentDeck never launches Terminal scripts or command-line tools itself.
4. Open Devices > Pair Device. On a Mac with a configured device TLS identity, the window shows a public profile and offers a separate pairing code.
5. Open Settings → ESP32 & Pixoo to see the in-app flows for ESP32 and Pixoo provisioning (no subprocess calls; the ESP32 sheet hands the Wi-Fi credentials to AgentDeck's own local service, which saves them and writes them to boards on USB serial).

## Review instructions — iPhone/iPad

No account or paired Mac is required to verify the submitted app's fixed launch path:

1. Install the new build as a clean install and complete the four onboarding panes.
2. Allow Local Network access when requested.
3. If no AgentDeck Mac is present on the review Wi-Fi, wait approximately 10 seconds. The activity indicator stops and the screen shows “No AgentDeck found on this network.”
4. Tap **Explore without a Mac**. The local Device Preview opens immediately. Use the Device, Agent, State, and Sessions controls to inspect the synthetic dashboard surfaces, then tap Done.
5. Tap **Search Again** to run another bounded search; it also stops on its own and returns to the same screen.
6. For optional live testing, scan the public profile QR on a configured Mac or import its profile file. Compare the fingerprint with the Mac and enter the separate pairing code.

## Standalone macOS review scope

Review on a clean Mac with only AgentDeck installed. The app starts its own Swift dashboard server and exposes the complete App Store experience described above. No external AgentDeck process, developer bridge, or terminal setup is part of the review instructions. The CI script `apple/scripts/verify-appstore-archive.sh` fails the build if the shipped app contains a subprocess spawn path, bundled helper executable, or home-relative-path entitlement.

## Resolution Center — Guideline 2.1(a) launch indicator reply

**Sent 2026-08-05 03:18 KST against iOS 1.0.2, build 4002** — the text below is that message as it actually went out, not a draft. This section previously staged the reply around build 4101 / version 1.0.3 on the assumption that both platforms would ship together under the next version; that is not what happened. iOS was answered as a `1.0.2` resubmission (a rejected version keeps its `MARKETING_VERSION`, and 4002 was already on TestFlight carrying the fix), while macOS went out separately as `1.0.3` / 4101. A stored reply naming a build the reviewer will not see is the exact failure this file exists to prevent, so it is kept in sync with the send:

```text
Thank you for identifying this issue. We reproduced the behavior shown in your
screenshot and found the cause.

Bonjour discovery is intentionally kept active in the background so the app can
notice a Mac that comes online later. Build 3901 incorrectly used that long-lived
browser state to drive the foreground activity indicator. The bounded connection
attempt had already finished after 10 seconds, but the screen continued to say
“Searching for AgentDeck…” and continued animating. This was a UI state bug, not
a stalled network request.

We corrected the issue in build 4002:
• The activity indicator is now tied only to the bounded foreground search or an
  active connection attempt.
• After approximately 10 seconds with no Mac found, the indicator stops and the
  app shows the stable “No AgentDeck found on this network” state. A deadline
  enforces this regardless of which discovery step is in flight, and cancelling a
  connection attempt lands on the same recoverable screen.
• Search Again, manual URL pairing, and QR pairing remain available, and a Mac
  that comes online after the search has finished is still connected
  automatically.
• “Explore without a Mac” now opens the built-in local Device Preview, so the app
  can be inspected on the review iPad without a paired Mac, account, or hardware.
• We added regression coverage for the searching, connecting, permission-denied,
  reconnecting, and completed-empty-search states, plus tests that drive the real
  connection state machine and assert the indicator always stops and always
  leaves the user an action. We verified the corrected no-Mac paths on an iPad Air
  11-inch (M4) simulator running iPadOS 26.5. Build 4002 was also installed and
  connected successfully on a physical iPad Air 11-inch (M2) running iPadOS 26.5.2.

To verify on a clean iPad: complete onboarding, allow Local Network access, and
wait approximately 10 seconds without an AgentDeck Mac on the same Wi-Fi. The
indicator stops. Tap “Explore without a Mac” to open the local preview and use
the Device, Agent, State, and Sessions controls.

We apologize for the incomplete empty-network behavior in the previous build and
appreciate the clear screenshot.
```

## Resolution Center — Guideline 2.4.5(i) entitlement reply

Sent 2026-07-20 in response to the review of 1.0.0 (3501), which asked where the app uses
`com.apple.security.device.bluetooth` and `com.apple.security.network.server`. Fill in the two demo
video links before sending. Guideline 5 (China) was resolved by deselecting the China mainland
storefront in Availability rather than stripping Codex/OpenAI functionality.

```text
Thank you for the review. Both entitlements are used by shipping functionality;
below is where each one is exercised in the app, plus demo videos showing it.

Demo videos (Guideline 2.1):
• Bluetooth / hardware pairing: <PASTE LINK>
• iPad companion pairing (network.server): <PASTE LINK>

--------------------------------------------------------------------------
com.apple.security.device.bluetooth
--------------------------------------------------------------------------
AgentDeck renders live coding-session status on optional Bluetooth LE pixel
displays, acting only as a BLE central via Apple's CoreBluetooth framework.

Where in the app — Settings → ESP32 & Pixoo, two separate pairing sheets:

1. "iDotMatrix LED display" → Pair…
   Tapping Scan runs a CoreBluetooth scan for peripherals advertising the
   iDotMatrix service UUID 000000fa-... or a known panel name family ("IDM-",
   "iPixel-"). The user selects one and taps Pair. AgentDeck stores the
   CBPeripheral.identifier and then writes 32x32 display frames over a GATT
   characteristic.

2. "Divoom Timebox Mini" → Pair…
   The same flow against the "TimeBox-mini-light" advertised name, writing
   11x11 frames.

Each sheet also has a brightness slider that changes the connected panel's
output live, and an unpair button that sends a farewell frame before dropping
the GATT link. The demo video shows the full sequence on real hardware: the
panel dark before pairing, Scan discovering the device, Pair, the panel
rendering session state, and the brightness slider changing it.

Please note these are BLE peripherals connected directly through CoreBluetooth
— they never appear in macOS System Settings → Bluetooth, so the in-app sheets
above are the only pairing UI. A reviewer without either display sees "No
device yet" and a Scan that finds nothing; the feature is inert and nothing
else in the app depends on it.

--------------------------------------------------------------------------
com.apple.security.network.server
--------------------------------------------------------------------------
The app runs a local-only HTTP + WebSocket dashboard hub built on
Network.framework NWListener (port 9120 by default, user-configurable in
Settings → Port). It must be a server because it accepts inbound connections
from three sources it cannot reach as a client:

1. The AgentDeck Dashboard iOS companion app (same bundle family). The user's
   own iPhone/iPad discovers the Mac over Bonjour (_agentdeck._tcp) on their
   Wi-Fi and opens a WebSocket connection TO the Mac to receive live session
   events. The iOS app is a pure client with no server entitlement, so this
   data path only exists if the Mac accepts inbound connections. The second
   demo video shows this: the iPad goes from "Disconnected" to "Connected" on
   ws://192.168.68.100:9120 after scanning the pairing QR shown on the Mac.

2. AI coding-agent lifecycle hooks. When the user opts in, Claude Code / Codex
   (their own separately-installed CLIs, running in their own terminal under
   their own process tree) POST session events to 127.0.0.1. AgentDeck is the
   HTTP server receiving those POSTs.

3. The optional Elgato Stream Deck and Ulanzi Studio plugins, which connect
   inbound over WebSocket to render session state on deck hardware.

Binding is limited to loopback and the local network interfaces. The app opens
no firewall rules, performs no port mapping or UPnP, and accepts no traffic
from the public internet. Endpoints are read-only dashboard reads plus the
local hook POST endpoint, and connections from outside the machine must be
paired via the QR/token flow shown in the video.

To verify in the app: Settings → Port shows the active listening port, and
"Pair iPad" in the menu bar shows the inbound pairing QR.

Without these two entitlements the BLE displays, the iOS companion, the agent
hooks, and the deck plugins all lose their only data path.
```

## App Store Connect — App Review Information → Notes

The Notes field is capped at 4,000 characters and persists across every submission, so it carries a
condensed version rather than this document in full. Paste the platform-specific block below; the
long-form sections above are for the Resolution Center reply, where length is not constrained.

### iOS / iPadOS Notes field

<!-- ios-notes-field:begin -->

```text
NO ACCOUNT REQUIRED. A paired Mac is optional for reviewing the offline Device Previews.

NEW IN 2.4.0
Choose Pixel Aquarium or Living Aquarium during setup. With a paired Mac, Dashboard shows the command and reason for OpenClaw approvals. The Remote tab and Watch remain read-only.

REMOTE MONITORING
Remote tab: a read-only summary the user's own Mac shares to the user's private CloudKit database (same Apple Account; no AgentDeck server). It needs no Local Network access. Optional alerts are content-free and only requested from the Remote tab. Included Apple Watch app: read-only glance, sessions, allowance and complications from the same summary; no listener, no push registration, cannot answer. Without a sharing Mac both show how to turn sharing on. Entitlements: iCloud (CloudKit, one container) and push for those alerts.

VERIFY ON A CLEAN IPAD OR IPHONE
1. Choose an aquarium appearance and continue to connection setup.
2. Explore Without Connecting opens synthetic Device Previews without an account, server, agent session or hardware. Change the device, agent and state controls to inspect the bundled renderers; Done returns to setup.
3. For optional live use, allow Local Network access. On a reachable Mac with a device TLS identity, open Devices > Pair Device. Scan the public profile QR or import the trusted profile file, compare fingerprints and enter the separate six-digit code.
4. If discovery finds no Mac, you can search again or open Device Previews.

The iOS app receives session and usage updates over a secure WebSocket. Paired devices can interrupt a session, dismiss a prompt, select an option or answer a permission request. It does not run agents, install hooks, query GitHub or evaluate sessions itself. Hermes rows are read-only. All aquarium assets are bundled. Pairing tokens are absent from Bonjour and unauthenticated health responses.

DOT EXCLUDED
All Dot setup, authentication, hosting, cloud connections and companion rendering are excluded from the submitted binary. No hidden or remote switch can enable them.

PRIVACY
No sign-in, analytics or advertising SDK. Local Network access is used for discovery/pairing. Apple's native review prompt is eligible only after all live sessions are idle on three distinct days; those dates and a 180-day cooldown stay local. No new permissions are required for background companions.
Contact: admin@foundby.kr
```

<!-- ios-notes-field:end -->

### macOS Notes field

<!-- notes-field:begin -->

```text
NO ACCOUNT REQUIRED. Review on a clean Mac with only AgentDeck installed.

NEW IN 2.4.1 — MACOS ONLY
Review settings clear the selected model and API key when the provider or endpoint changes. The Mac recognizes the Waveshare P4 4-inch display. Review requires neither a provider key nor a display.

In Settings > Dashboard > Try Session Island, answer a sample question without contacting a live agent. Recent Work lists completed tasks for 24 hours.

REMOTE MONITORING (INTRODUCED IN 2.2.0)
Settings > Remote monitoring: optional sharing of encrypted work counts and attention updates to the user's private CloudKit database for the iPhone, iPad and Watch apps (same Apple Account; no AgentDeck server). Session/allowance details are a separate switch. No prompts, project names, paths or credentials are uploaded. Stop sharing and Delete remote data are durable offline. Off by default.

WHAT IT DOES
The sandboxed Swift daemon monitors user-enabled agent integrations, serves Dashboard, pairs companions and evaluates turns. Users start agents independently. Work presents observed activity and keeps unidentified message peers separate.

REVIEW WITHOUT AGENTS OR HARDWARE
1. Choose an aquarium appearance. Skip integrations/devices and choose Open Dashboard.
2. Select Work in the Dashboard header. Open Device Preview from the menu bar for bundled synthetic sessions and renderers.
3. Devices > Pair Device opens optional secure pairing and device revocation. Settings > Dashboard > Set Up AgentDeck reopens setup.

SHORTCUTS / NOTIFICATIONS
In Shortcuts, add List Waiting Sessions and pass a result to Open Session. A fresh empty roster returns no items; unavailable data produces an error. A result or attention notification opens that session in Dashboard without answering its prompt or changing hardware focus. No new entitlement is added; notification permission is requested only by user action.

OPTIONAL AGENT INTEGRATIONS
With file access granted by the user, Claude's PermissionRequest hook shows approval requests. Status-line data serves diagnostics only. Codex device approvals require opt-in and hook trust review. The hook waits up to 25 seconds for a device response before returning to the usual prompt. Users start agents and decide approvals.

WEATHERKIT (Guideline 5.2.5)
Settings > Dashboard > Weather context > Use Current Location. After permission, Apple Weather attribution appears with WeatherKit data and links to Apple's legal page. Apple weather stays in-app/in-memory; portable displays use attributed MET Norway data.

NO SUBPROCESS (Guideline 2.5.2)
The app spawns no subprocess and bundles no helper executable. The signed-artifact gate checks forbidden paths, extra executables, Dot payloads and home-relative-path entitlements.

ENTITLEMENTS
network.server: Network.framework accepts HTTPS and secure WebSocket connections from paired companions. Local hooks and decks use the local dashboard server. No public cloud listener or router mapping.
Bonjour (_agentdeck._tcp): local discovery, with explained Local Network access; no token in discovery.
iCloud (CloudKit, one private container): optional Remote monitoring above.
device.bluetooth: optional paired CoreBluetooth displays. device.audio-input: optional voice. device.serial: optional USB displays. weatherkit: weather and attribution above.
files.user-selected.read-write + bookmarks.app-scope: users select integration files/folders in the system picker after an explanation. Removal undoes AgentDeck's entries. No home-relative-path exception or App Group.

PRIVACY / EVALUATION
Evaluation defaults to on-device Apple Intelligence. Only opt-in remote backends send turn content to a user-chosen endpoint, as disclosed in App Privacy. No analytics, ads or AgentDeck cloud backend. Review-prompt eligibility and cooldown remain local.

Hardware is optional. Review requires no purchase, plugin installation or API key.
Contact: admin@foundby.kr
```

<!-- notes-field:end -->

## Contact

For anything unclear: `admin@foundby.kr`.

## Dot is excluded from this submission

The submitted macOS and iOS Release builds do not contain Dot integration. Dot setup,
authentication, hosting, cloud connections, report displays and companion renderers are
excluded at build time, along with the dedicated MCP contract resource. Incoming Dot
fields from an external daemon cannot enable the feature. There is no hidden or remote
switch to activate it. AgentDeck's local session and device features work independently.

Dot development remains in separate local build configurations in the same repository.
Those artifacts are rejected by the App Store archive gate. A future Dot release will
be submitted as a new binary with its actual functionality and data handling documented.
