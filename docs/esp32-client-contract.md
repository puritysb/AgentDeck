---
id: spec.esp32-client
title: ESP32 Client Contract
description: The wire contract an external or forked display-only ESP32 client must honour — inbound events and device_info frames.
category: Specs
locale: en
canonical: true
status: stable
owner: Firmware maintainers
reviewed: 2026-08-30
revision: 2026-10-30
source_of_truth: docs/esp32-client-contract.md
validators: [bash scripts/sync-xteink-eink-dashboard.sh --check]
---
# AgentDeck ESP32 Client Contract

The wire contract a **display-only AgentDeck client** must honour to render live agent
state and (optionally) steer sessions. This is the human-readable subset of the protocol
that a board firmware implements; the machine-readable source of truth is
[`shared/src/protocol.ts`](../shared/src/protocol.ts), and the reference first-party
implementation is [`esp32/src/net/protocol.cpp`](../esp32/src/net/protocol.cpp).

**Who this is for.** First-party `esp32/` boards already implement the full contract. This
doc exists so a third-party firmware — today the independent **Pocket Daily Reader**
for **XTeink X3/X4** (canonical repository `pocket-daily-reader`; see
[hardware-compatibility.md](hardware-compatibility.md) footnote ⁷) — can port a minimal,
correct client without reading the whole 39KB reference parser. Pocket Daily's `src/agentdeck/`
is explicitly a *"TRIMMED port of AgentDeck esp32/src/net/protocol"*; this is the contract
it ports **from**. When the events or `device_info` fields below change, that port must be
re-synced — see [esp32.md § Downstream client port sync](esp32.md#downstream-client-port-sync).

For external product governance, this constrained implementation maps to the
[`display-only/v1`](surface-protocol.md#display-onlyv1) and
[`portable-reader/v1`](surface-protocol.md#portable-readerv1) profiles of AgentDeck
Surface Protocol v1. In particular, Pocket Daily Reader is an independent product:
`productId` names Pocket, `board` names XTeink hardware, and OTA routing must also
match its `updateChannel`. The board string alone is not product ownership.

There is **no C/C++ codegen** for this contract. `pnpm generate-protocol` emits Swift and
Kotlin only; quicktype's C++ output (exceptions, `std::string`, nlohmann/json) is unusable
on a no-PSRAM RISC-V target that parses with ArduinoJson. Even the first-party `esp32/`
firmware hand-writes its parser. Codegen is not the drift guard — this doc plus the
port-sync discipline is.

## Transport

- **WiFi WebSocket** to the daemon on **port 9120** (`BRIDGE_WS_PORT`), discovered via mDNS
  `_agentdeck._tcp`. Reconnect with backoff (`RECONNECT_BACKOFF_MS` ladder 1→2→4→8s). Also
  the fallback UDP-broadcast discovery on 9121 that the X3 port carries. The UDP beacon is
  discovery-only (`v`, `ip`, `port`, `project`, `agent`, `authRequired`) and never contains a pairing token;
  the client must already hold one from an explicit provisioning flow.
- **USB Serial JSON** (115200, newline-framed) is the other first-party transport. A
  WiFi-only client (X3/X4, TRMNL 7.5") can skip serial, but then it is only registrable once it
  emits `device_info` over WS (see below).
- Frames are single-line JSON. Reject anything larger than `PROTOCOL_MAX_MSG_BYTES` before
  feeding an elastic JSON document — an unbounded `sessions_list`/`timeline_history` will
  otherwise fragment/exhaust the heap on no-PSRAM boards.

## Inbound — messages the client parses

Dispatch on the top-level `"type"`. The forwarded sets are defined in `protocol.ts`
(`DISPLAY_FORWARDED_EVENTS` ⊂ `SERIAL_FORWARDED_EVENTS`).

**Minimum viable client (the X3's "M2" subset):**

| `type` | Purpose |
|---|---|
| `state_update` | Per-session state (idle / processing / awaiting_* …). The primary render input. |
| `sessions_list` | Full session roster — id, agent type, state, label. Each session also carries `activity`: a clean one-liner ("Editing auth.ts") from the shared activity pipeline — **render this, not the raw `currentTool`** ("Bash"). Both the Node bridge and the in-process Swift daemon now populate it; fall back to `currentTool`/`currentTask`/`goal` only when `activity` is empty. A card with 2–3 available lines may compose the concise `activity/currentTask` with the richer `goal`, but must do so in a bounded buffer on no-PSRAM boards. Sessions with a recent milestone also carry the daemon-computed `lastEventText` (≤99 bytes, the newest chat/task row text), optional `lastEventTask` (≤39 bytes, resolved enclosing-task label) and `lastEventHm` ("HH:MM" host-local) — the TIMELINE-parity "what happened last" line; card-style surfaces should prefer `lastEventHm + lastEventTask + lastEventText` over reconstructing it from the on-device timeline ring (which starts empty after every reboot). Absent fields are omitted, never empty strings. |
| `usage_update` | Subscription / rate-limit gauges (Claude 5h, Codex, Antigravity, …). |
| `connection` / `connected` | Connect/disconnect ack. Actual link state is tracked by WS event callbacks; these are logged for diagnostics. |

**Fuller set — parse if you render it, otherwise accept-and-ignore is acceptable:**

| `type` | Purpose |
|---|---|
| `timeline_event` | Incremental activity-log row. `ts` is epoch-ms; entries also carry `localHm` = daemon host-local "HH:MM" (both daemons stamp it now) — RTC-less clients render `localHm` for the wall time rather than deriving from `ts` in UTC. Rows flagged `toolEvent` (Claude Code's per-tool hook rows) are opt-in through `timeline.tool-events.read`; the Node daemon never sends them to a board, over serial or WiFi. The macOS app's daemon writes none of its own and drops any it reads from a `timeline.json` the Node daemon wrote. |
| `timeline_history` | Backfill of recent timeline rows on (re)connect. A reply to `query_session_timeline` includes top-level `sessionId`. Both daemons give a board exactly the id it asked with (board ids arrive cut to 31 bytes, so a board can match the reply against the id it holds) and other clients the full session id. Constrained clients may replace their mixed live ring with that session-specific batch so unrelated busy sessions cannot evict the requested Detail rows. |
| `display_state` | Host display on/off + optional `dim {enabled, mode, level}`. Absent `dim` ⇒ legacy full-off. Level is percent 1–100 → scale to the board's backlight domain, floored at 1. Optional `hostHm`: the daemon's host-local `"HH:MM"` at send time — re-sent with every re-sync (5 s serial, 15 s WebSocket), it is the wall clock for a board without NTP or timezone. Absent ⇒ keep the last estimate. AgentDeck e-ink firmware prints it as the "as of" band (`esp32/src/util/host_clock.h`). Optional `aquariumSky` carries three ASCII digits in phase, season, weather order. They index `phases`, `seasonNames`, `weatherNames` in [terrarium rules](../shared/src/terrarium-rules.ts). For example, `014` means summer rain at night. Weather index zero means unavailable. Ignore malformed stamps. The firmware expires the last accepted stamp after 45 seconds, checked on the next ordinary render. |
| `wifi_provision` | Credentials pushed over serial (USB provisioning flow): `{ssid, password, bridgeIp, bridgePort, authToken, credId?}`. `credId` (2026-10-18, up to 16 lowercase hex) names these credentials. A client that wants the daemon to stop re-provisioning it while its radio is off stores the id beside the credentials it came with and reports it as `device_info.wifiCredId` — see below for the write order. Optional: a client that ignores it keeps the earlier behaviour. |
| `auth_provision` | Pairing token pushed over serial, on its own: `{authToken, bridgeIp?, bridgePort?}`. Store the token durably (NVS) and restore it at boot — a board that forgets its credential is closed 4001 on every dial (#145) and discovery no longer carries one (#149), so serial is the only way back. Do **not** join WiFi or reconnect from this message; the existing reconnect path picks the new token up under its own policy guards. An absent/empty `authToken` means "no information" — never clear a working credential. Reply `auth_provision_ack {success, changed?, error?}`. |
| `set_orientation` | `landscape` bool; portrait↔landscape toggle. |
| `device_info_request` | Reply with `device_info` (see below). X3/X4 already announce `device_info` on initial connect; request/reply parity remains recommended for host diagnostics. |

A display-only client may ignore the OTA frames (`esp32_ota_begin/chunk/end/abort`) unless
it opts into WiFi OTA with a dual-OTA partition table. The XTeink fork opted in as of its
build 88aaf098 (`src/agentdeck/ota_ws_receiver.*`): it consumes OTA frames *before* its
filtered protocol parser (an ArduinoJson filter would silently drop the base64 `data`
payload), streams chunks to an SD cache, and flashes via its raw-partition path instead of
the Arduino `Update` class.

## Outbound — messages the client emits

### `device_info` (identity + capability announcement)

Emitted on connect and in reply to `device_info_request`, over **both** transports
(`wifiCredId` alone stays on the serial copy).
`device_info.board` is the **SSOT match key** the daemon and `agentdeck esp32-ota` use to
route to a board; a client that never emits it never appears on the dashboard. Fields (from
`sendDeviceInfo`, `esp32/src/net/protocol.cpp`):

| Field | Notes |
|---|---|
| `board` | Canonical wire string, underscore convention. First-party: `ulanzi_tc001`, `trmnl_75`, `ttgo_t_display`, `esp32_c6_147`, `round_amoled`, `86box`, `ips_10`, `ips_35`, `t_embed`, `t_display_pro`. External CrossPoint fork: `xteink_x3`, `xteink_x4` (one firmware, runtime-detected). Registration accepts **any** board string (the Node daemon coerces only a *missing* field to `unknown`); a board needs an `ESP32_OTA_BOARDS` entry **only** to be OTA-targetable by a short *alias* — canonical board strings and IPs pass through unchanged, which is how the fork boards are targeted (`agentdeck esp32-ota xteink_x4 --firmware <bin>`; no `esp32/` pio env, so `--build` does not apply). |
| `version` | `FIRMWARE_VERSION`. |
| `buildHash` | `GIT_SHA` — the authoritative deploy-verification field (`version` alone can't distinguish a stale flash). |
| `buildEpoch` | Build timestamp (uint32). |
| `protocolRevision` | `PROTOCOL_REVISION`. |
| `wifiConfigured` / `wifiConnected` | Provisioning + link state. `ip` when connected. |
| `wifiCredId` | Optional, **serial copy only**: the `credId` of the provision the stored credentials came from, `""` when none. Absent means "this firmware does not know the field", and each daemon falls back to its earlier rule ([which boards get a provision](esp32.md#which-boards-get-a-wifi-provision)); so a client that supports it sends it on every serial `device_info`, `""` included. Never send it over WiFi: beside the pairing token in the WebSocket URL it is an offline test for WiFi password guesses. The record may be missing when the board does hold the credentials (that costs one redundant provision) but must never name credentials it does not hold, or the daemon will never send the ones it needs. So: forget the old id before writing different credentials and record the new one after; record none when the write fails or the provision carried no valid id; leave it alone when re-joining stored credentials; and clear it whenever credentials can change without a provision (captive portal, reset). Reference: `esp32/src/net/wifi_cred_id_store.h`. |
| `otaSupported`, `otaSlotCount`, `otaSlotSize`, `otaFreeSketchSpace`, `otaReason` | OTA capability. `otaReason` only when unsupported. |
| `timelineCount`, `sessionCount`, `usageFiveH`, `processingCount` | Debug aids — let a host-side probe (`daemon /devices`) distinguish "data never parsed" from "render gating" without stealing the serial port. |
| `repaintCount`, `fullRefreshCount` | Optional e-ink observability counters. Both are monotonic since boot; `repaintCount` advances only when physical panel I/O starts after content/rate gating, and `fullRefreshCount` is its full-window subset. Both daemons expose them through USB-serial and WiFi registrations. |
| `touchReady`, `touchDownSamples`, `touchGestures`, `touchLastX`, `touchLastY`, `touchMaxX`, `touchMaxY` | Optional touch initialization, activity, and coordinate-space diagnostics. A board adds `touch` to `capabilities` only when `touchReady` is true. |
| `touchAddress`, `touchI2cDeviceCount`, `touchRtcSeen` | Optional EPD47 boot-probe diagnostics. `touchAddress` is the responding supported controller (GT911 0x14/0x5D or legacy 0x5A), zero means none; device count and RTC presence distinguish a dead I2C bus from an absent touch controller. |

### Command frames (steering — optional)

A client with buttons must derive controls from the wire payload, never merely from an
`awaiting_*` state:

- **Device approval gate** (`requestId` present) → render exactly Allow/Deny and send
  `{"type":"permission_decision","requestId":"<id>","decision":"allow|deny"}`.
- **Managed PTY prompt** → first send `{"type":"focus_session","sessionId":"<sid>"}`.
  Render options only after a `state_update`/`prompt_options` whose `sessionId` (or stamped
  `focusedSessionId` for backward-compatible `prompt_options`) matches that session.
  `navigable:true` uses `{"type":"select_option","index":<wire-index>,"sessionId":"<sid>"}`;
  non-navigable options use `{"type":"respond","value":"<option.shortcut>"}`.
- **Observed prompt without `requestId`** → display-only “respond in terminal.” Hook
  observation does not expose the terminal's complete choice list, so clients must not
  synthesize Approve/Deny (or Yes/No/Always), emit `select_option`, or map Deny to a delayed
  `escape`.
- Keep the decision view open until a daemon event confirms the state transition; do not
  make a queued/no-op command appear successful optimistically.
- `{"type":"query_session_timeline","sessionId":"<sid>"}` requests a session's Detail
  timeline on demand (glance-surface backfill).

## Relationship to the reference implementation

- First-party boards: [`esp32/src/net/protocol.cpp`](../esp32/src/net/protocol.cpp) (full
  parser + `sendDeviceInfo` + OTA).
- X3/X4 port: Pocket Daily Reader `src/agentdeck/{ws_client,protocol,mdns_discovery,udp_discovery,agent_state,agent_commands}.*`.
  It emits `client_register` plus `device_info` on connect; `display_state`/`set_orientation`
  remain optional accept-and-ignore messages for this reader activity.
- XTeink fork and `credId` (2026-10-18): nothing to re-port. A client that never reports
  `wifiCredId` keeps the decision it had, and its WiFi `device_info` must not carry the
  field anyway. Port the store only if the fork accepts `wifi_provision` over USB and is
  re-provisioned while its radio is parked.
- Change discipline: edits to `DISPLAY_FORWARDED_EVENTS`/`SERIAL_FORWARDED_EVENTS` in
  `protocol.ts` or to the `device_info` field list must be reflected into both the
  first-party parser and the X3 port. See the port-sync sections in
  [esp32.md](esp32.md#downstream-client-port-sync) (AgentDeck side) and the fork's
  `.skills/SKILL.md` (fork side).

## Pull sync (optional, 2026-07-26) — wake-sync-sleep battery clients

The HTTP counterpart to the WS live mode, for clients that deep-sleep between
syncs (XTeink X3/X4 on battery). Types: `shared/src/protocol.ts` § Card Feed
Pull Sync; server: `bridge/src/card-feed.ts` + the daemon routes. Both Node and the
Swift in-process daemon implement the portable transport runtime: full identity,
conditional Feed, Outbox replay, telemetry, product-scoped persistent pull OTA,
bounded resume, negotiated 206, licensed offline learning-pack delivery, and install acknowledgement. Swift authors a bounded
THREAD digest plus MET Norway weather, adaptive Pocket cards and Glance Frame
pixels, all natively. Node retains separate ICS calendar ingestion. Neither daemon grants Inbox.
Always-powered clients keep using WS; a dual-mode client uses WS while docked
and pull while on battery.

The stable external contract for this subset is `portable-reader/v1`. The details
below remain the constrained C/C++ mapping and compatibility history for the current
Card Feed implementation.

- **`GET /feed`** (daemon port 9120) → `CardFeedResponse`: one `FeedCard` per
  session (`cardId: "session:<id>"`, body = the same `SessionInfo` shape as
  `sessions_list`), plus `serverTime`/`serverHm` (clock re-anchor for drifty
  RTCs), and `nextPullSec` — the daemon's suggested sleep interval (3600 idle /
  900 when any session is mid-turn or awaiting). Devices may clamp but should
  not poll faster on battery.
- **Pocket-reader projection:** a valid eight-header `portable-reader/v1` request,
  or legacy `GET /feed?surface=pocket-reader`, omits live
  session rows and returns only daemon-authored portable modules. Omitting the
  parameter preserves the legacy feed for other clients.
- **Per-card `actionClass`** decides offline behaviour: `live` (permission
  gates, awaiting prompts — grey out offline, `expiresAt` TTL, never answerable
  from a stale cache), `day` (M7 card modules — answers queue in the device
  outbox; Autonomous Pocket emits `nudge`/`quest` here), `info` (read-only rows;
  show sync age).
- **`POST /outbox`** → `OutboxPushRequest` (`{board, decisions[]}`), answered
  with per-decision results **in request order**. The device deletes every
  acknowledged decision regardless of status — `expired`/`rejected`/
  `unknown_card` are terminal, not retryable. Validity is checked against live
  state: a `permission_decision` applies only while its gate is still held; an
  option decision applies only while the session is still awaiting **and** the
  echoed `question` matches the current one (an hour-old index must never press
  a newer prompt).
- **Conditional pull (`deckSig`, 2026-07-31)**: every full response carries
  `deckSig` — a signature over `cards` + `glance` with **clock-derived fields
  excluded**: `FeedCard.expiresAt` (re-stamped every build) and
  `SessionInfo.elapsedSec` (ticks once a second). That exclusion is the whole
  feature: measured against a live daemon, a single ticking field regenerated
  the signature every second, so the short-circuit could never fire and the
  conditional pull silently did nothing. Any new field that is a function of
  the current clock rather than of content must join
  `VOLATILE_SESSION_FIELDS` in `bridge/src/card-feed.ts`. A *thread* that is
  mid-turn still moves its minute counter (`THREAD` renders "working 12m") —
  that is genuine content, and an actively-working desk correctly gets a full
  feed; the idle-night case, which is what the cadence exists for, stays
  stable. A client persists the
  sig with its deck cache and echoes it on the next pull as `GET /feed?sig=…`;
  on a match the daemon answers `{unchanged: true, cards: [], deckSig, serverTime,
  serverHm, nextPullSec}` — no glance, nothing to parse or persist, re-sleep
  immediately. Clients that never send `sig` always get the full feed. The
  clock re-anchor and the cadence hint remain per-pull, so an unchanged night
  still keeps the device clock honest.
- **Glance (sleep dashboard, 2026-07-31)**: full responses may carry
  `glance` — the daemon-authored summary a sleeping panel should hold:
  `weather` (current temp + WMO code/summary, today min/max, today's next rain
  window as absolute `HH:MM`, tomorrow outlook; produced only when the host's
  settings.json configures `weather: {lat, lon, place?}`), `usage` (provider
  quota rows — Claude/Codex 5h/7d used-percent integers, reset `HH:MM`,
  explicit `stale` boolean), and `wrapup` (≤4 pre-rendered work-summary lines,
  attention first, each ≤64 UTF-8 bytes). All strings arrive pre-trimmed;
  devices draw them verbatim. Times inside the glance are **absolute**
  (`HH:MM`), never relative ages — the frame persists on an unpowered panel and
  only absolute times stay true without a repaint. Types:
  `shared/src/protocol.ts` § Glance; producers: `buildGlance` in
  `bridge/src/card-feed.ts` + `bridge/src/weather.ts` (MET Norway by default,
  30 min/upstream-directed cache, bounded fetch and persisted fallback).
- **Seven-day weather cache and cues (2026-08-24)**: `glance.weather` may also
  carry provider attribution, `issuedAt`/`validUntil`, at most seven `days` and
  eight absolute-time `cues`. Persist them with the deck snapshot. Schedule a
  cue only from a trusted `serverTime`-anchored clock, deduplicate by
  `(id,revision)`, remove missing cues on a full replacement, and never display
  or notify after `expiresAt`; a `notifyAt` already in the past at ingest is
  missed, not replayed. After `validUntil`, keep the bytes only for
  diagnostics; do not present them as forecast. `probability` is optional;
  MET Norway may provide `amountMm` instead. A no-browser panel exposes the
  cached attribution URL through an About QR/text view; optional provider mark
  URLs are for capable color clients and need not be downloaded by constrained
  firmware. Legacy firmware ignores these optional fields, so the extension is
  additive.
- **Glance events (today's schedule, M9 stage 2, 2026-08-04)**: `glance` may
  additionally carry `events` — today's *remaining* schedule, ≤3 entries,
  all-day first then by start time: `{startHm?, endHm?, title}` where a
  missing `startHm` means all-day and `title` arrives pre-trimmed to ≤48
  UTF-8 bytes. Same absolute-`HH:MM` honesty rule as the rest of the glance.
  Produced only when the host's settings.json configures
  `calendar: {ics: <url | url[]>}` (secret-address ICS feeds — Google
  Calendar / iCloud both export one); absent otherwise, and older daemons
  simply never send it — devices must treat the field as optional. Producer:
  `bridge/src/calendar.ts` (dependency-free ICS subset parser: all-day /
  UTC / local times, RRULE DAILY/WEEKLY/MONTHLY/YEARLY with
  INTERVAL/UNTIL/COUNT, EXDATE, RECURRENCE-ID overrides; 30 min cache,
  bounded fetch, stale-serve up to 6 h).
- **Pull telemetry (2026-07-31)**: a `GET /feed` may append `batt` (percent
  0–100), `mv` (battery millivolts), and `rssi` (WiFi dBm, negative) to the
  query string — the only battery/link observability a wake-sync-sleep device
  has. Out-of-range values are dropped server-side. Reported per-client in the
  pull log line and `agentdeck devices` › `Card feed`. Newer firmware also
  appends `board=<id>` so the daemon can target board-specific adverts (Pull
  OTA below) without relying on its IP→board memory.
- **Licensed learning packs (2026-08-28)**: a Pocket Daily request negotiating
  `learning.pack.update` receives `learningPack: {id,version,format,size,md5,licenseSpdx}`
  on both full and unchanged Feed responses. An explicit foreground Sync then
  retrieves `GET /learning/pack?id=<id>&version=<version>` with the same Surface
  identity and pairing token; that route additionally requires
  `learning.pack.read`. Both Node and Swift providers validate the bundled
  manifest, approved SPDX licence, attribution/source ledger, transfer MD5,
  PDLP header checksum, and payload SHA-256 before advertising it. The reader
  repeats the format and integrity validation into a temporary SD file and
  atomically rotates the active pack. Cooperative clients append
  `from=<persistedBytes>&limit=<bytes>` (32–512 KiB; X3 uses 64 KiB), allowing
  buttons and e-ink status updates between bounded responses. Providers return
  status 200 for legacy compatibility and add `Content-Range` after byte zero.
  The advert is omitted while firmware OTA is staged so the firmware-first
  recovery path keeps priority.
- **Automatic reader font pack (2026-08-29)**: Pocket Daily requests negotiating
  `font.pack.update` receive `fontPack: {id,version,format,size,md5,licenseSpdx}`
  on full and unchanged Feed responses. Foreground Sync retrieves the immutable
  cpfont from `GET /fonts/pack?id=<id>&version=<version>` with `font.pack.read`.
  Both providers validate the OFL source ledger, transfer digests, and cpfont
  header; the X3 repeats size, MD5, format, and style validation before atomic
  SD installation. This route supports the same bounded `from` / `limit`
  contract as learning packs; X3 incrementally hashes each segment and never
  rereads the complete 11 MB font merely to calculate MD5. The advert is
  suppressed while firmware OTA is staged.
- **Pull OTA (feed-carried firmware, updated 2026-08-24)**: WS OTA needs a live
  socket, which a battery client on the pull cadence never holds. Instead the
  host stages a user-supplied build with `--manifest <agentdeck-surface.json>`
  or explicit `--product-id <id> --update-channel <channel>`. Every Surface
  `GET /feed` response (full AND `unchanged`) carries
  `fw: {productId, board, updateChannel, size, md5}` for that exact tuple. On
  its next pull the device: checks the
  md5 against its applied-marker (`/.crosspoint/agentdeck-fw-applied.txt` —
  written *before* flashing so a bad image can't re-download every pull),
  guards battery ≥30% and the OTA slot size, downloads `GET /esp32/fw` with
  the same tuple in query + Surface headers to the shared SD OTA cache, and
  resumes with `from=<persistedBytes>`. Foreground clients may add
  `limit=<bytes>` (32–512 KiB; Pocket Daily uses 128 KiB) to yield between
  bounded responses without discarding half of a server segment. It validates
  (whole-file MD5 + bootloader-mirror structural check), and flashes +
  restarts on that same wake. Staging persists across daemon restarts
  (`~/.agentdeck/staged-fw.json`); re-staging a rebuilt binary refreshes the
  md5. For Pocket images, the daemon reads the embedded `CrossPoint version`
  build identity and clears the stage once a subsequent product-aware Feed
  identifies that exact client version. The staged file's size, MD5, and
  embedded identity are refreshed before this acknowledgement, so a
  rebuilt-in-place image cannot be silently discarded. Product-aware requests
  never consult board-only stages; X3/X4 CLI staging
  without a full tuple is refused. Existing board-only state is retained only for
  headerless legacy AgentDeck requests. Device: Pocket Daily `src/agentdeck/ota_pull.*`;
  daemon: the versioned full-tuple staging store in `bridge/src/daemon-server.ts`.
- **Dual-homed Surface routing (2026-08-26, Node daemon)**: Feed, Glance Frame, and pull OTA
  can answer `307` when a Mac has Ethernet and Wi-Fi addresses on the device
  subnet. Outbox is served on the accepted interface so older Pocket builds do
  not stall before Feed; current clients nevertheless support safe replay of
  its idempotency-keyed POST. Portable clients promote the final redirected GET
  origin in their persisted endpoint candidates. This prevents a successful
  request from losing its response on the competing return interface after
  host wake without breaking the OTA bootstrap path for legacy clients.
  The Swift in-process daemon currently serves the accepted local interface
  directly; subnet-aware redirect is an optional Node reliability optimization,
  not a `portable-reader/v1` capability.
- **Glance Frame (M8, 2026-07-31)**: `GET /glance-frame?board=<id>` returns
  the daemon-**rendered** glance as packed 1bpp framebuffer rows (MSB-first,
  bit 1 = white) with `X-Frame-Width`/`X-Frame-Height`/`X-Frame-Sig` headers —
  for clients that display rather than lay out (rich typography, vector
  weather icons, dithered fills; ordered dithering keeps the bytes — and the
  sig — deterministic). `?sig=` echo → `304` with no body; `?format=png` →
  the SAME dithered pixels as a PNG; its decoded preview matches the packed
  panel pixels. Presets: `xteink_x3` 528×792 portrait,
  `xteink_x4`/`trmnl_75` 800×480 landscape; `?w=&h=` overrides. The
  device-side glance renderer stays as the offline fallback. Renderer:
  [Node renderer](../bridge/src/glance-frame.ts) and
  [Swift renderer](../apple/AgentDeck/Daemon/Server/GlanceFrame.swift), with a
  common pinned resvg engine and bundled fonts. Identical input produces
  identical packed bytes; renderer/font/policy/rotation identity participates
  in the content signature. The clock stamp alone does not invalidate it. X3
  response geometry is physical 792×528 after rotation. X4 physical acceptance
  is deferred to future companion-app integration.
- **Auth**: same as `/apme` — local connections free, LAN needs the pairing
  token as `?token=`. Devices must already hold it from explicit provisioning;
  unauthenticated `/health`, mDNS, and UDP discovery never expose it.
- **The daemon logs every pull**, because a sleeping client with an empty outbox
  sends nothing else: one line per `GET /feed` with the gap since that client's
  previous pull, measured against the `nextPullSec` it was handed last time.
  `agentdeck devices` shows the same under `Card feed`. That gap is how a timer
  wake is confirmed at all — and how far the device's internal clock drifted.
  Clients are keyed by IP; a board becomes named once an outbox push (or a live
  WS `device_info`) tells the daemon which board that IP is.

### Card modules (M7)

A card no longer has to be a projection of a session. A **module card** is
authored by the daemon — a checkpoint, a digest, a nudge, a commitment — and
carries its own body in `FeedCard.module` (`ModuleCard`) instead of
`FeedCard.session`. Types: `shared/src/protocol.ts` § Card modules; producers:
`bridge/src/card-modules.ts` and `bridge/src/pocket-autonomy.ts`.

- **Exactly one body per card.** A client that predates modules must skip cards
  whose `session` is absent rather than render a blank one. The current XTeink
  X3/X4 hand-port parses module bodies into a fixed three-card Pocket pool
  (`THREAD` plus at most two autonomous cards), persists them with its deck
  snapshot, and can open and answer them without WiFi.
- **`cardId` is `module:<moduleId>:<key>`** — that prefix is how a choice
  recorded hours ago finds the module that authored the card.
- **At most three choices.** Slot 1 of the four front buttons is the device's
  own *Later*, so a module binds at most `CARD_MAX_CHOICES` = 3, and at most
  `CARD_MAX_CONTEXT_LINES` = 4 supporting lines. The daemon clamps at its build
  chokepoint (`sealModuleCard`) — a client never has to decide what to do with
  a fifth button.
- **Text is trimmed to UTF-8 byte budgets** on code-point boundaries before it
  leaves the daemon, matched to the device's card buffers. Firmware should still
  defend its own `strncpy`. Choice IDs are capped at 31 bytes because they are
  durable protocol keys, not display copy.
- **Answering**: `POST /outbox` with `action: "card_choice"` and the
  `CardChoice.id` (not a position — a card answered from a stale cache must
  select what it displayed). The result is terminal like every other outbox
  status. Choices carry an optional `intent` (`affirm`/`deny`/`neutral`) that is
  a rendering hint only.
- **Reading lifecycle:** XTeink sends the reserved `choiceId: "later"` for its
  Later/Done action. The daemon suppresses that exact autonomous card without
  treating the action as positive or negative feedback; a newly fingerprinted
  card may still appear when the underlying fact changes.
- **Read-only modules take no choices.** `thread`, `pulse` and `dot` are `info`;
  `nudge` and `quest` are `day` — answerable offline and queued in the device
  outbox. XTeink owns slot 1 as *Later*; slots 2–4 map to stable choice IDs.

<a id="autonomous-pocket-node-daemon"></a>

### Autonomous Pocket (Node and Swift daemons)

Node's `AutonomousPocketEngine` and the native Swift `PocketAutonomy` implement
the same adaptive authoring and aggregate learning loop over Feed/Outbox.
Shared policy and cross-daemon vectors gate selection, fingerprints, feedback
and persistence. The Node engine is injected into the feed builder rather than
added to the pure default module list; Swift appends adaptive cards alongside
its existing THREAD digest. Parity assumes the same supplied context: this
increment does not port Node's ICS calendar provider or add a new quota source.
See [native software acceptance](appstore-feature-matrix.md#native-pocket-content-acceptance-2026-10-30).
Current X4 hardware verification remains deferred to future companion-app
integration; these software checks do not establish current firmware compatibility.

- **Inputs are already-resolved context.** It considers the live session roster
  plus the same `CardFeedGlance` snapshot used by the sleep screen: agenda,
  weather, usage, wrap-up, waiting work and resumable idle work. A producer never
  performs its own network fetch, so `/feed` has one bounded context snapshot.
- **Cold start asks instead of pretending to know.** With no history it can emit
  a `quest` asking which broad area to learn first. Thereafter candidates compete
  with a deterministic exploration/exploitation score using per-kind aggregate
  feedback, time-of-day affinity, recency cooldown and an unseen-kind bonus.
- **Feedback stays one press.** Autonomous `nudge` cards use stable
  `useful`/`more`/`less` choice IDs. `POST /outbox` is idempotent per card ID:
  the first answer updates aggregates, and a retry is acknowledged without
  counting twice. An unanswered delivered card becomes weak negative evidence
  after 24 hours; it is not treated as an explicit dislike.
- **Privacy boundary.** Persistent state contains aggregate counters, coarse
  hour buckets, opaque candidate fingerprints/card IDs and delivery timestamps.
  It never copies card prose, project/session names, calendar titles, weather
  text or usage-provider text into the learning file. State is bounded and
  pruned.
- **Configuration.** `settings.json` accepts
  `pocketAutonomy: { enabled, maxCards, exploration }`; defaults are enabled,
  two autonomous cards, and exploration `0.65`. `maxCards` is clamped to 1–3
  by the daemon; the legacy XTeink hand-port deliberately consumes at most two in
  addition to `THREAD` for its fixed-memory budget.
- **Storage and observability.** Node stores the bounded learning state at
  `$AGENTDECK_DATA_DIR/pocket-autonomy.json` or
  `~/.agentdeck/pocket-autonomy.json`. Swift uses `AgentDeckPaths` inside its
  app container. Node `/diag` and Swift `/devices`'s `card-feed.pocketAutonomy`
  report aggregate engine status, not authored card copy. A feed exposure is
  recorded only after a full card response; conditional `unchanged` pulls and
  OTA-first envelopes do not inflate it.

## Peripheral primitives (optional, 2026-07-25)

Boards with sensors beyond their panel may additionally:

- Advertise `capabilities?: string[]` in `device_info` (e.g. `"battery"`, `"nfc"`, `"audio"`) plus battery telemetry (`batteryPercent`/`batteryCharging`/`usbPowered`, and `batteryDiag` when the gauge fails). Display-only clients may omit all of these.
- Emit `peripheral_event` (device → daemon) for raw sensing: `{type:"peripheral_event", board, kind:"nfc_tag"|"ir_rx"|"subghz_rx", uid?|code?/protocol?|freq?/rssi?}`. The daemon logs and relays it to dashboard clients; meaning (tag → focus/approve) is daemon-side mapping config, never firmware policy. This frame is only deliverable over WiFi WS today — the daemon's serial path parses `device_info` only.

Neither is required for a display-only client; the XTeink fork ignores both.

## Voice (optional, 2026-07-26)

A board with a microphone and/or an amplifier may take part in the voice round
trip. Both halves are opt-in and gated on advertised capabilities: `"audio"` for
capture, `"audio_out"` for playback. A client that advertises neither is never
sent audio.

- **Capture (device → daemon)**: `{"type":"voice_begin","board","sampleRate":16000,"sessionId"}`, then the PCM16LE samples, then `{"type":"voice_end","durationMs","cancel"}`. The daemon transcribes the utterance on-device and routes the text to `sessionId` as a prompt, then answers `{"type":"voice_result","text","sessionId","delivered","via?","deliverReason?"}`. **Render `delivered:false` differently from success** — a transcript the daemon could not deliver must not look like one that arrived.
- **A turn can complete without text.** The daemon speaks on turn completion, and a completion sometimes carries no readable response because the agent's own record had not flushed yet; it retries from that record a couple of seconds later before sending `voice_reply_skipped`. Expect the reply to arrive a few seconds after the session looks finished.
- **Playback (daemon → device)**: `{"type":"audio_play_begin","sampleRate","durationMs","text"}`, then the PCM16LE samples, then `{"type":"audio_play_end"}`. Frames are paced at roughly playback speed, so a ring buffer of a couple of seconds is enough; the daemon never sends a whole reply at once. `{"type":"voice_reply_skipped"}` means the turn finished with nothing worth reading aloud.
- **How the samples travel depends on the transport.** Over WebSocket they are binary frames. Over serial — which is line-delimited JSON — the same samples are base64-encoded inside `{"type":"audio_chunk","d":"…"}` (device → daemon) and `{"type":"audio_play_chunk","d":"…"}` (daemon → device), because raw PCM contains newlines and would tear the framing for every other reader of that port. Do not mix the two forms on one connection.
- **`voice_end` must not overtake the audio.** If your client queues control frames and PCM on separate paths, the end frame can be delivered first and the daemon will finalize the utterance without its tail — measured as a lost final syllable ("안녕하세요" transcribed as "안녕하세"). Hold `voice_end` until the audio queue has drained, and keep reading the mic for a few hundred ms after the button is released so the DMA's last buffer is included.
- **The reply follows the board, not the socket.** A board that is USB-attached parks its radio and closes the WebSocket it dictated over; the daemon re-resolves the live transport (serial first) when the answer is ready, so a client may receive playback on a different link than it sent capture on. Advertise the same `board` string on both transports — that string is the identity the reply is routed by.
- **Serial audio needs RX headroom.** A 16 kHz mono reply is ~44 KB/s once base64-encoded, and a client whose network task blocks (an in-progress WebSocket reconnect is the usual cause) will overflow a small RX ring and lose whole lines — silently, if it discards lines that do not start with `{`. Size the ring for your worst stall, and park the radio while serial is the transport.

### Dot result cards

The optional direct MCP host adds `module:dot:<requestId>` cards to the authenticated pull feed. Each is `info`, has no session body or choices, and carries a bounded report summary, last-reported state, absolute timestamp and integration profile. Both Node and Swift include these cards in the conditional feed signature, so changed results invalidate the cached deck without changing the card ID. Only the latest three received reports within the seven-day retention window are projected. A `working` report in a cached card is historical evidence, not a claim of current cloud activity. Older readers may skip an unknown module; actual hardware acceptance remains separate from daemon projection tests.
