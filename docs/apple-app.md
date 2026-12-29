# Apple Dashboard

SwiftUI for iOS, iPadOS, and macOS. What ships in the App Store build versus the
terminal-managed daemon is tracked in
[appstore-feature-matrix.md](appstore-feature-matrix.md).

Monitor and control your AI agents from iPhone, iPad, or Mac — a native SwiftUI experience.

<p align="center">
  <img src="media/ipad.jpg" width="720" alt="iPad photographed running AgentDeck with the native 3D aquarium, session roster, and usage rail on September 28, 2026">
</p>

The Apple app is a SwiftUI multiplatform app that connects to the dashboard hub on iOS/iPadOS, and **on macOS ships with a standalone in-process Swift daemon** — mDNS, device modules (serial/Pixoo/Timebox/iDotMatrix), Gateway proxy, hook ingestion, and WebSocket server — so the macOS build monitors sessions without Node.js. You can still use the `agentdeck` CLI alongside it for Claude Code / Codex / OpenCode PTY sessions and CLI-only integrations; the app's daemon auto-detects and defers to a running CLI daemon on the same port.

## Choose your dashboard

In **Settings → Dashboard**, choose **Pixel Aquarium** or **Living Aquarium**.
New installations start in Living Aquarium on Apple GPU family 7 or newer with
iOS/iPadOS 18 or macOS 15 or later. Other devices start in Pixel Aquarium.
Your saved choice is preserved across updates. The native 3D view uses the same
session data, usage information, and activity panels as Pixel Aquarium.
On iOS 17, only Pixel Aquarium is available.

Both aquariums follow the device’s local clock. Seasonal colors follow the
calendar month, with seasons reversed for a configured location south of the
equator. The Moon follows its current phase even when the weather feed is
unavailable. A configured southern location also reverses the bright side.
The Sun and Moon follow an illustrative path, so their positions do not give
local rise and set times.

On Mac, the aquarium follows the dashboard’s weather source, including
Apple Weather when available. iPhone and iPad use the paired daemon’s MET Norway
data. Reduce Motion keeps precipitation still. Without fresh weather, the light
still changes through the day and the surface shows no precipitation.

On iPhone and iPad, tap empty water to enter viewing mode: panels and labels fade
away while the camera moves closer. Tap again to return. Reduce Motion removes
the camera transition. Up to eight foreground residents keep crowded scenes
readable; every session remains accessible in the roster. Decorative fish are
not additional agent sessions.

<p align="center">
  <img src="media/aquarium-ipad.jpg" width="880" alt="Native 3D aquarium on iPad, showing sample agent sessions and the activity panels">
</p>

## macOS Dashboard Window

One window holds the whole desk: the session roster, the habitat, the timeline, and the
`UPSTREAM` / `DOWNSTREAM` rail that names every provider and every connected surface.

<p align="center">
  <img src="media/macos-dashboard.png" width="880" alt="AgentDeck macOS Dashboard — session roster, habitat with per-project creatures, UPSTREAM provider rail with Claude and Codex usage gauges, DOWNSTREAM surface list, and the timeline">
</p>

<p align="center">
  <a href="media/macos-desk.jpg"><img src="media/macos-desk.jpg" width="720" alt="AgentDeck macOS dashboard photographed on a desktop monitor on September 28, 2026"></a>
</p>

<a id="collaboration-beta"></a>

[Linked Gemini and Claude Duet tabs](cli.md#external-tasks) appear on the
Dashboard with the other personal agents. With multiple tabs from the same
service, match the short code beside the status to the Chrome icon’s tooltip.

On the same Mac, select the agent to return to its original tab. When the
pencil appears, select it to write one message in Chrome. Check the
conversation before pressing **Send** in the extension. **Turn ended** means
the visible reply signal stopped. Check the original tab for the result.

The **Personal agents** row groups connected tabs with OpenClaw and Hermes.
Select a single OpenClaw or Hermes session to inspect it. If the row shows
a count, use the session list to choose a session. A moving mark means the
agent is working or waiting for a reply. The text remains visible when
Reduce Motion is on.

Direct connections on iPhone and iPad show status only. The iCloud summary
omits these tasks.

## Work on Mac

Open **Work** from the Dashboard header or select a session. Work puts sessions
waiting for your input first. Select a task to see its history, reported
subagents, background jobs, and confirmed message deliveries. On a wide window
the list and detail sit side by side. In a compact window the task opens from the
list. Open **Usage & Services** from the Work header.

<a id="three-tab-navigation"></a>

## Navigation on iPhone and iPad

**Direct** opens the paired dashboard for live sessions, usage, and the
timeline. Open Settings from the dashboard's gear icon or menu.
**Remote** opens the read-only iCloud summary, even before local pairing.

## macOS Menu Bar Popup

When the notch island is unavailable or disabled, the app lives in the menu bar — one click reveals the full topology without taking over a window.

<p align="center">
  <img src="media/macos-menubar-popup.png" width="720" alt="AgentDeck macOS menu bar popup — session list, Jump To quick actions, and UPSTREAM/DOWNSTREAM topology over the Dashboard aquarium">
</p>

- **Sessions** — live session list with agent, state, and model; per-row Jump To buttons open the Pixoo view, the Stream Deck Code view, the full Dashboard window, or reveal the session data folder in Finder
- **Topology** — `UPSTREAM` (Claude Code hooks, OpenClaw Gateway, MLX, Ollama) and `DOWNSTREAM` (D200H, Pixoo, ESP32, Android) with LED dots driven by the shared `ProviderRailEvaluator`, so Settings / Dashboard / menu bar can never disagree about "is Claude connected?"
- **Settings menu** — use the gear to open Settings, toggle **Start at Login**, or choose **Quit AgentDeck**.

## Session status at the notch

In Settings, **Session island** defaults to **Automatic**. It uses the camera notch when available and otherwise keeps the menu bar icon. Choose **Always Show** to put the island at the top center of any display. Select **Main Display** to follow the system setting or choose a specific monitor. If that monitor disconnects, the island moves to the main display until it reconnects. The compact left wing shows up to four agents in two rows. With two agents, the icons lean toward each other and their live session counts stay in a separate column. Each icon bounces once when work starts and tilts while waiting for a response. The count pulses amber when a session needs your response, or stays amber with Reduce Motion enabled. Counts include idle sessions and combine app and terminal sessions for the same agent. A plus sign with a number indicates how many more agents are in the list. The right wing shows available Codex usage and adds a Claude row when the Node daemon supplies it. Hover for detail, click for the session list and all available usage windows, or right-click for Control Tower. Brief notices identify a session needing attention or completing a long turn.

Open any live session from the list, including Hermes, Antigravity, Kiro CLI and IDE, Codex CLI and App, and monitor sessions. If several agents share a project, the island uses their names to distinguish them. A new question can replace an earlier one even on a read-only row. Open the session for choices that its agent cannot receive from the island.

Session Island and Stream Deck address each held Claude question group, OpenCode observer question or permission, and OpenClaw execution or plugin approval separately. OpenCode controls require a recent poll by an observer capable of replying. “Recorded” means AgentDeck stored the choice. “Submitted” means AgentDeck started asynchronous delivery. Neither confirms that the agent completed the task. If a decision expires, is declined or remains unconfirmed, check the session. Older daemons retain their existing controls.

An explicit OpenCode execution failure appears separately from completed turns. Tool errors during a turn, interrupted turns and silence do not produce this alert.

First-run setup has a **Session island** step after the agent step. It shows a sample island with two fictional sessions. Click it and answer the sample question; nothing reaches a live agent. Choose **Automatic**, **Always Show** with a display, or **Off** on the same page. A change applies at once, so the live island appears or moves while setup is still open. If the island is visible when you choose **Get Started**, it opens once with a short introduction to where your sessions appear. To practice again later, choose **Try Session Island…** in Settings → Dashboard.

The gear in the expanded island opens the island's own settings in place of the session list: where to show it, which display, the global shortcut, detail hiding, no-progress notices and Presentation mode. Every control works with one click and does not take keyboard focus. Choosing **Off** or **Presentation mode** hides the island at once; turn it back on from the AgentDeck menu bar icon. A display change waits until you return to the session list or click elsewhere, so the island does not jump to another screen while you are using it. **All Settings** opens the Settings window, which keeps the same island options under Dashboard. The island menu offers both **Island Settings** and **Settings…**.

Clicking the island to browse leaves keyboard input with your current app. To use the keyboard, right-click the island and choose **Browse Sessions with Keyboard**, or choose a **Global island shortcut** in Settings → Dashboard. The shortcut is off by default. If the combination is unavailable, select a different one. Hiding the island also releases the shortcut.

| Key | Action in keyboard mode |
| --- | --- |
| ↑ or ↓ | Move between sessions, including older idle sessions. |
| 1–5 | Select one of the first five rows. This never answers a question. |
| Return | Open the selected session or its Dashboard fallback. |
| Tab or Shift-Tab | Move through the selected question’s choices. |
| Space | Send the highlighted choice. A changed request clears the highlight. |
| Esc or the global shortcut | Close the list and return keyboard input. |

When a session offers a short, single-choice question, the island can display the original options. Click the wings to keep one question above the list. **Review** switches to another question. If the selected request changes, review the new request before answering. The island checks the live session again before sending. If no update arrives within five seconds, open the session to check the result. The island does not automatically resend your answer.

In Settings, **Hide project and question details until expanded** limits hover and automatic previews to summary information. Right-click the island and choose **Presentation Mode** to hide it completely. Click the eye icon in the menu bar and choose **End Presentation Mode** to restore your previous display setting. This hides only the island and its menu details. Dashboard windows, system notifications and other apps can still appear in a screen share.

For working sessions, the expanded list shows how long ago the timeline last
recorded activity. Hover over the time to see its source. Turn on **Show when
no progress is reported** to see a notice after 15 minutes of continuous
observation without activity in an open turn. The island skips turns waiting
for a person or CI, turns with known work in progress, and periods when the
Mac is asleep or the connection is unavailable. The notice clears as soon as
progress is observed again.

The list puts what needs handling first: sessions waiting for you, then finished turns you have not opened (**DONE**), then working sessions, then idle ones with the latest first. **DONE** appears only when a turn of 15 seconds or more ended by itself; an interrupted or failed turn, or a session that stopped reporting, does not show it. It stays until you open the session, choose **Mark as Read**, or the session starts working again. Each row shows the project, your last request and, when resting, the time since it was last active. Idle sessions older than an hour fold into one line, with at least three always shown.

A session stays listed while its own terminal process runs, up to six hours while it waits for an answer, and otherwise for 30 minutes of silence (a finished Codex thread with no known process for one minute). The app's own daemon and the CLI daemon follow the same rules, and unopened results survive a handover between them. When a daemon starts it lists sessions that were already running as idle until each one reports again, so a wait in progress can read idle until then.

Select a session to return to a known Codex thread, Claude desktop chat or iTerm2 pane (**Go to session**). **Open** with an app name brings that running app forward without promising a particular tab. An OpenClaw Gateway session opens in its Control UI, at the session awaiting approval or the one the deck is steering, and a Hermes messaging conversation opens the Hermes dashboard's Sessions page (**Open in Browser**); a Hermes CLI conversation brings its terminal forward. A web page is offered only when it is served on this Mac and answers. A session with no verified destination shows no link, and clicking it does nothing; **View in Dashboard** in the row's context menu opens it in Work. A Claude desktop chat requires a unique mapping from its CLI session to its desktop record. Without that mapping the app can still activate a verified host.

The same policy applies when Swift serves the roster, when the Mac app connects to Node, and when both processes run. The app asks only the owner of the selected local connection. It discards responses after a handoff, checks the roster again on click and never searches a second daemon for a matching ID. Older Node versions without local lookup, remote sessions and ambiguous hosts show no link. The island itself requires the Mac app to be running.

Exact iTerm2 destinations require version 3.7 or later and an updated local Claude or Codex hook. Codex records the identity on session start and may prompt for hook trust. The menu-bar item returns when you choose **Off**.

## Connect to Bridge

- **mDNS** — automatic discovery of `_agentdeck._tcp` services on your local network
- **QR pairing** — scan with the in-app camera (`agentdeck qr` on your Mac)
- **Manual** — enter bridge IP and port

<a id="planned-remote-observation"></a>

## Remote monitoring via iCloud

Remote monitoring is available in AgentDeck 2.2.0 on the Mac, iPhone, and iPad.
The iPhone app includes AgentDeck for Apple Watch (watchOS 10 or later).
Enable iCloud and use the same Apple Account on the Mac and the devices you
want to use. Keep the Mac awake, online, and running AgentDeck to share new
observations. You can close the Dashboard window.

1. On the Mac, open **Settings → Remote monitoring** and select **Enable sharing**.
   The Mac shares encrypted counts of working and waiting sessions and attention
   updates to your private iCloud database.
2. On iPhone or iPad, open **Remote** and select **Enable remote monitoring**.
   Local network pairing is optional for this view. Use **Direct** when you
   want the paired dashboard and supported local controls.
3. For a session list and available account usage limits, turn on **Share
   session and usage details** on the Mac. Prompts, project and session names,
   paths, transcripts, and provider credentials stay on the Mac.
4. After the first summary appears, open **Remote settings → Enable
   notifications** and allow notifications if prompted. Apple may forward
   eligible alerts to your paired Watch. Open AgentDeck on the Watch for the
   attention ring, session roster, usage dials, and complications.

Remote and the Watch are read-only. Only the Direct dashboard can send
supported replies or approvals. When the Mac stops publishing, Remote keeps
the original observation time and shows older observations as historical.
Apple controls notification timing and forwarding.

On the Mac, use **Stop sharing** to stop publishing updates. To also remove
the summary, attention events, and notification subscriptions from iCloud,
choose **Delete remote data…**. If the Mac is offline, deletion stays pending
until it reconnects with the original Apple Account. Already delivered alerts
may remain on your devices. On iPhone or iPad, **Remote settings → Stop
receiving** clears that device's local summary and removes its notification
subscription when it reaches iCloud. The Mac can continue sharing with your
other devices.

### Recover an interrupted sharing change

Keep the original app data and open **Settings → Remote monitoring** on
the Mac that started sharing. Reconnect to iCloud with the original Apple
Account. **Stop sharing pending** means the Mac still needs to send the
stopped state. **Remote deletion pending** means the next retry will remove
the shared data and subscriptions. Retry the indicated operation only if
you still intend it. A pending deletion also retries automatically.

Reinstalling after moving local data aside can give the same Mac a new
publisher identity. If the original installation still works, use it to
finish the pending operation and stop sharing. If the original data is gone,
wait 24 hours after the last update. Choose **Enable sharing** on the new Mac.
If the old publisher has retired, review its last update and choose
**Recover sharing…** → **Use this Mac**. Enable sharing again and turn
notifications back on at the receiver. Keep your local session data.

See the [privacy policy](https://puritysb.github.io/AgentDeck/#privacy) and the
[technical description](apple-remote-observation.md) for data handling.

## iOS foreground recovery

When you return to the app, Direct reconnects to the paired daemon and
refreshes session state. Remote refreshes its iCloud summary independently.

## Two-tier product: App Store app alone vs +CLI

AgentDeck is deliberately a two-tier product:

- **Tier 1 — the App Store app alone** is a complete monitoring dashboard. It installs Claude Code / Codex hooks itself (explicit NSOpenPanel consent), shows live session state and tool activity, flips a session to **"needs attention" + a macOS notification** when the agent genuinely waits for your response (you answer in your own terminal), optionally monitors an OpenCode server you run (`opencode serve`, Settings → Integrations), and drives all sandbox-reachable hardware (D200H, Pixoo, Timebox, iDotMatrix, ESP32) plus iPad pairing, voice input, and APME LLM evaluation.
- **Tier 2 — install the `agentdeck` CLI** (`npx @agentdeck/setup`) and the same app gains the PTY-powered extras: **steering** (answer Claude's real multi-choice prompts from the dashboard, Stream Deck, or D200H), Claude subscription usage gauges (5h/7d) and Codex credits, passive discovery of already-running sessions, Android/e-ink devices over ADB, and ESP32 firmware flashing. The app detects the CLI daemon automatically on port 9120 — no configuration; quit the daemon and the app seamlessly takes back over.

The upgrade story lives here and in [appstore-feature-matrix.md](appstore-feature-matrix.md) — the app itself never prompts you to install the CLI (App Review 4.2.3).

## App Store Distribution

Install [AgentDeck Dashboard from the App Store](https://apps.apple.com/app/id6784822497) on Mac, iPhone, or iPad. The Mac app runs the local hub, and the iPhone app
includes the Watch app. Update through the App Store.

The macOS build ships as a **self-contained Swift daemon** gated by the `AGENTDECK_APP_STORE` compile flag — no bundled Node.js, no bundled `adb`, no subprocess spawn, no AppleScript. User data lives in the app sandbox container (`~/Library/Containers/bound.serendipity.agent.deck/Data/Library/Application Support/AgentDeck/`, not `~/.agentdeck/`) per Apple Review Guideline 2.5.2. D200H is reached only through the Ulanzi Studio WebSocket plugin, so AgentDeck requests no USB HID entitlement. The first-launch onboarding asks for Claude Code hook access via explicit NSOpenPanel consent. OpenClaw integration uses the Gateway-native WebSocket path (see §OpenClaw Gateway below), not a file-based identity. The app uses bundle ID `bound.serendipity.agent.deck`; see [RELEASING.md](../RELEASING.md) for independent channel delivery and build numbering.

## OpenClaw Gateway (Gateway-native pairing)

The native Mac app connects to the local OpenClaw Gateway at `wss://localhost:18789` as an operator client. The Node CLI uses its own connection settings. The two clients use different handshakes.

- **Mac App Store build (v3 self-generated identity)**: when the adapter first starts with a selected Gateway certificate, AgentDeck generates its own Ed25519 key pair and stores the private key in the macOS Keychain (`accessibleAfterFirstUnlockThisDeviceOnly`). `deviceId = sha256(raw 32-byte public key).hex`. The Gateway returns a `deviceToken` in `hello-ok.auth.deviceToken`; it's persisted and reused on reconnect. No file read of `~/.openclaw/identity/` — sandbox-safe per Apple 2.5.2. Default scopes: `operator.read`, `operator.write`, `operator.approvals`. To pair, run `openclaw devices approve <requestId>` (or use OpenClaw's Web UI) once; the dashboard flips from Pairing required → Connected.
- **CLI / Homebrew build (v2 file-based identity)**: reads `~/.openclaw/identity/device.json` created by `openclaw pair`, for historical parity with the Node bridge.

Both builds share the same RPC surface: `connect`, `health`, `models.list`, `logs.tail`, `sessions.list/subscribe`, `chat.send/abort`, `exec.approval.resolve`, `system-presence`. Events: `connect.challenge`, `health`, `sessions.changed`, `session.message/tool`, `chat`, `exec.approval.requested/resolved`, `presence`, `tick`, `shutdown`. All subprocess-based fallbacks (`openclaw doctor`, `openclaw logs --follow`, `openclaw models list`) are compile-out in the App Store build and replaced with Gateway RPCs. See [gateway-protocol.md](gateway-protocol.md) for wire format + parity fixtures.

Auth failures (`missing_token`, `pairing_required`, `token_mismatch`, `device_auth_invalid`) do **not** auto-loop; the Settings pairing-state UI surfaces each case so the user can resolve deliberately. The native adapter targets loopback.

The native adapter requires TLS, including on loopback. Enable [TLS on the OpenClaw Gateway](https://docs.openclaw.ai/gateway/config-gateway#gatewaytls)
and configure a certificate valid for `localhost`. In AgentDeck Settings →
Integrations → OpenClaw → Advanced, choose **Import Gateway certificate** and
select the Gateway's public leaf certificate in PEM or DER format. Verify its
source before importing it. AgentDeck checks the pinned certificate before
sending a shared or device token. If the certificate changes, verify the new
certificate and choose **Replace Gateway certificate** before reconnecting.
The native adapter never falls back to an unencrypted connection.

---
