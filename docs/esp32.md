---
id: spec.esp32
title: ESP32 Firmware
description: Supported boards, flash safety rules, WiFi provisioning, OTA, and disconnect recovery for the ESP32 surfaces.
category: Specs
locale: en
canonical: true
status: stable
owner: Firmware maintainers
reviewed: 2026-09-23
revision: 2026-12-19
source_of_truth: docs/esp32.md
validators: [bash esp32/robot/run.sh build]
---
# ESP32 Firmware

PlatformIO Arduino firmware for LVGL touch displays (ESP32-S3: 86Box 480×480, IPS 3.5" 480×320 landscape / 320×480 portrait, Round AMOLED 360×360; ESP32-P4: Guition JC8012P4A1C 10.1" IPS 800×1280 portrait native + ESP32-C6 co-processor), three e-ink surfaces (TRMNL 7.5" 800×480, RockBase NM-EPD-420 400×300 tri-color, LilyGo EPD47 960×540 grayscale), SPI TFT displays (ESP32 classic: LilyGO TTGO T-Display 1.14" 135×240 with a 160px terrarium viewport + 80px metric strip), and a WS2812B LED matrix (ESP32 classic: Ulanzi TC001 8×32). Board-specific `#ifdef`, per-board partition tables, FastLED matrix renderer bypasses LVGL entirely. IPS 3.5" supports runtime portrait↔landscape switching via `set_orientation` protocol command or Settings toggle (NVS persistent, `g_screenW`/`g_screenH` runtime globals).

## Host simulator (no-hardware preview)

`esp32/sim/` renders **real** board screens on the host — no board, no flashing.
It compiles the firmware's render surfaces against a native toolchain into a
headless framebuffer, dumped to PNG. Sources are pulled in verbatim with each
board's build defines (`BOARD_*`/`SCREEN_W/H`), so output is **pixel-exact** —
that board's firmware minus hardware I/O, not an approximation. This is the ESP32
counterpart to the Node preview tools (`bridge/scripts/pixoo-preview.ts`) and
removes the drift risk of the hand-mirrored Swift Device Preview ESP32 tiles.

```bash
pnpm esp32:sim                 # all 11 first-party board UIs, all scenes → esp32/sim/sim-out/
pnpm esp32:sim box_86 working  # one board, one scene
```

Covers all board classes: LCD terrarium + HUD (`box_86` 480×480, `ips35` 480×320,
`amoled` 360×360 round, `ttgo` 135×240 compact overlay), the IPS10 task workspace (`ips10` 1280×800, also tested at 800×1280), the two companion render trees
(`t_embed` 320×170 encoder knob, `t_display_pro` 480×222 focus strip), the TC001
8×32 LED matrix (`led8x32`, usage/agents pages), and the three paper-face layouts
(`trmnl_75` 800×480, `nm_epd_420_preview` 400×300, and
`lilygo_epd47_preview` 960×540). LCD boards render the **real** composed screen via
the board's own builder — `Screens::aquariumCreate()`, `Knob::create()` or
`Ticker::create()`. Two further envs (`xteink_x3`, `xteink_x4`) are layout
diagnostics rather than board previews: they render the AgentDeck e-ink tree at
the community fork's panel sizes to inspect the shared geometry SSOT, and are
excluded from the default set and the Pages demo because that fork's own
renderer draws its glyphs. A thin hardware shim layer (`sim/shims/`)
stubs the surface the render code touches (millis/Serial/heap/mutex/FastLED/
GxEPD2/Print/net-status); the e-ink text uses the vendored real Adafruit GFX
fonts for pixel-exact glyphs. Named scenes populate the same `g_state` the
firmware fills from the daemon's `state_update`, exercising the real session →
creature/card derivation. Frames are deterministic (virtual clock + re-seeded
PRNG) for golden tests. Adding a board = one `platformio.ini` env block.
Standalone PlatformIO project (does not inherit `esp32/platformio.ini`), so
WiFi/WebSockets/LovyanGFX never enter the native build. IPS10 renders the real
Korean fonts. Hardware flush timing and physical touch accuracy are not modeled;
e-ink is a single full-buffer pass (no partial-refresh ghosting). See [esp32/sim/README.md](../esp32/sim/README.md).

## Compact session labels

Small displays are progress monitors first; the session list is a task picker,
not a directory browser. Both daemons send an optional `displayName` for ESP32
frames. A verified auto-generated linked-worktree name becomes the repository
name; duplicate labels get ID-sorted `#N` suffixes before roster capping or
paging, so activity reordering cannot renumber them. Membership changes can
renumber the suffix; it is a display hint, never an identity. Explicit project
names remain intact. The original `projectName`, session ID and control target
are preserved. Old firmware ignores the new field; old daemons use the original
name. Optional labels use only spare serial-frame budget. TTGO uses a 12-byte
base before numbering to fit its 20-byte field; other boards use a 32-byte base
in a 40-byte field. Recolor-enabled HUD rows render hash marks as spaces.

Focus Strip and Pocket lists show waiting questions first, live activity/tool
while processing, and the last reported event while idle. Idle never means
completed. Fixed-height list captions use ellipses and cannot overlap the next
row. TTGO and TC001 retain their usage-first roles; this does not turn their
primary page into a full session list.

## IPS10 task workspace

IPS10 defaults to an English ambient aquarium: current work, recent received activity, and attention remain visible without touch. Session detail is available on demand. The installed P4 display driver is currently fixed to 1280×800 landscape; `set_orientation` does not rotate this board. The 800×1280 layout is validated in the native simulator, not as a physical rotation feature. The fixed layout is:

- A conditional attention strip names the first waiting project and its question, including when that project is on another page. State filters remain in detail mode.
- Two equal-width project spaces (one in the portrait preview) per page group canonical creatures by exact reported project name. Short display labels never change this grouping or session control IDs. Project ordering and creature numbers follow identities; attention takes priority when choosing visible creatures. Additional spaces appear every 12 seconds; tapping the page caption pauses/resumes rotation. Narrow spaces show up to two agents, while a single wide space shows three side by side. Extra peers rotate every 8 seconds, reserving a slot for fair access even when many agents need attention. A compact creature/status header is followed by the reported task title (when distinct) and current activity across the full card width. Whole-line heights and ellipses prevent clipped final lines; full received detail remains inspectable. The latest attributable event is a separate, dimmer footer. Unknown project names remain separate. Grouping means co-presence, not a measured delegation relationship.
- **USAGE** persists in both modes and groups Claude/Codex/z.ai quota windows with confirmed subscription plans and reported dates. Antigravity is plan/date only, never raw credits or a fabricated percentage. Missing windows remain absent, including plans without 5h quotas; zero is valid. Luna uses a crescent and remaining allowance only while a regular Codex limit is exhausted, returning to normal windows after reset. A plan-only row can keep USAGE visible. The rail is content-sized, with bounded scrolling when all providers are present. Unknown/unlinked providers have no placeholder.
- A scrollable session rail in detail mode, with attention first and selection retained by session ID when the daemon reorders its roster. Task names use reported milestones when available.
- A detail surface that collapses unknown collaboration cards and sizes the activity/history regions to content with the canonical agent glyph, current activity or permission question, reported child/background counts, and two recent events. **History** expands to the eight newest events retained on the device; it is not a complete archive. Long questions and history rows scroll instead of losing their ending.
- A bottom voice dock replaces token/tool/cost counters and the old top ready label. It shows wake availability, muted/listening/recognizing/processing/speaking/error states, the recognized sentence, processing owner and reply. The header contains only the product mark and a graphical two-segment Aquarium/Details switch. A separate voice drawer retains hold-to-talk, wake toggle, stop and volume controls.
- A connection banner retains inspectable last-known data during reconnects. Unknown usage is omitted in the aquarium and remains explicit in on-demand details; idle never claims that a task completed. Permission prompts direct the user to the agent terminal, preserving the existing attention-only policy.

Dashboard labels are English: IBM Plex Sans KR Bold 20px headings and 28px wordmark and 20px quota values, Regular 20px activity text and Regular 16px metadata, with Korean fallback for received content. User and agent text retain their original language; large detail counts use a compact 36px digit subset. The generated fonts are IPS10-only and the full Hangul face uses uncompressed 2bpp to bound flash and avoid decompression during drawing.

The former full-frame pixel-office/mosaic renderer remains unused. Project decks now use reusable LVGL widgets, existing creature masks, and fixed text/session/event stores. Three Blender-baked canonical creature reliefs add depth without a live 3D renderer (110.25 KiB shared RGB565+A8 flash data). Equal project columns use 16px gutters/insets and share heading baselines with the quota rail. A subdued generated underwater background adds spatial context with a single 500 KiB RGB565 flash image; `design/ips10/ocean.png` and `encode_ocean.py` are its source and conversion gate. Live canonical glyphs and text remain independent of that static image. Ten project containers and ten creature seats are allocated at initialization and reused; no canvas allocation or per-frame growing container is needed. Other boards retain their existing render trees. `workspace_diag` is a read-only firmware-local serial command returning a UI-core snapshot (layout, session counts, update count and processing time); it does not access LVGL from the network task and its timings exclude the later display flush.

Both daemons send at most ten detailed sessions per frame. For larger rosters, up to three attention sessions stay pinned while every remaining alive session rotates through the other slots every 60 seconds. Even excess attention sessions eventually appear; no unbounded firmware roster is allocated. `bridge/src/ips10-roster.ts` owns the selection policy and generates the Swift kernel via `node bridge/generate-ips10-roster.mjs`; parity and full-coverage tests gate both. The additive IPS10-local `rosterRotating` Boolean distinguishes new paging hosts from legacy priority-only hosts (missing means false), and `total` reports the alive roster size. Project pages rotate every 12 seconds; peers every 8 seconds. A selected detail that leaves the received page remains explicitly marked as a saved detail, rather than switching silently to another agent. Deleted selections disappear when the host is no longer oversubscribed. Empty activity, event and reset fields do not reserve placeholder rows.

The voice dock distinguishes local wake readiness from gateway availability. `Say OpenClaw` requires a ready/enabled detector, daemon connection and healthy gateway; muted/unavailable/offline states remain explicit. `shared/src/collaboration-presentation.ts` generates the live-census vocabulary and waiting-on-work predicate used by both IPS10 Details and macOS Collaboration. Task-scoped history remains separate from these live counts; no relationship is inferred from shared projects.

The native simulator's `ips10 --verify-interactions` covers closed-drawer voice states, identity-stable placement, automatic project paging, provider units and reset sentinels, pointer press/release, creature-seat navigation, project grouping (including ten peers, ten distinct projects, and unnamed projects), zero/missing/stale quota handling, priority selection, same-project session attribution, ring wrap, roster reorder/removal, empty filters, voice drawer bounds, offline state, and empty state. Run it in both default landscape and `--portrait` modes. These previews validate actual firmware widgets; they do not establish physical touch accuracy or microphone recognition quality. Speech recognition revalidation and front-camera vision remain separate work.

## P4 and C6 compatibility

**Check both ESP-Hosted versions before a USB or WiFi update** on the IPS 10.1″
(`ips_10`) and Waveshare P4 86 Box (`waveshare_p4_86`). The P4 runs AgentDeck.
The C6 has its own radio firmware. Writing a P4 image leaves the C6 unchanged.
The AgentDeck release number, a successful USB write and the detected flash
size tell you nothing about the C6 version.

| ESP-Hosted on P4 | ESP-Hosted on C6 | Before installing |
|---|---|---|
| 2.x | 2.x | Confirm the exact pair with the board supplier or a known working build. |
| 2.x | 3.x | Stop. Espressif does not support this combination. |
| 3.x | 2.x | Espressif lists backward compatibility. Board verification is pending. |
| 3.x | 3.x | Espressif supports this pair. Board verification is pending. |
| Either version unknown | — | Check the P4 build record and the supplier's C6 image or serial log first. |

The [Espressif MCU host table](https://github.com/espressif/esp-hosted-mcu/blob/main/docs/migration.md)
describes protocol support. [Issue #920](https://github.com/puritysb/AgentDeck/issues/920)
reports a boot loop on the IPS and WiFi startup failure on the Waveshare.
Firmware newer than 2.4.1 is meant to leave WiFi off and keep running over USB
when the C6 does not answer. That does not make the pair supported. One `ips_10`
with a 3.1.0 C6 stayed up and joined WiFi in three boots, but a C6 that does not
answer has only been covered by the host test.
If the board cannot stay online, keep its serial log and use the supplier's
USB recovery procedure with a known working pair. Repeating WiFi OTA or
erasing P4 settings cannot change the C6 firmware.

For each board and version pair above, record the board revision, both image
versions, cold boot, WiFi association, daemon connection, sustained operation
and USB recovery. Check Bluetooth separately if used. Keep the current
partition layout during verification. Bundling a C6 image or updating it
automatically needs a separate size, power-loss and rollback test.

## Flash over USB

For the IPS 10.1″ and Waveshare P4 86 Box, check [P4 and C6 compatibility](#p4-and-c6-compatibility)
before using the CLI. The web flasher does not offer these two boards.

Two paths, both writing the same file. The rest of this section is the reasoning;
the commands are the first two blocks.

**브라우저에서** — 설치할 것이 없습니다. Chrome 또는 Edge 데스크톱에서
[**puritysb.github.io/AgentDeck/flash/**](https://puritysb.github.io/AgentDeck/flash/)
를 열고, 보드를 고르고, 케이블을 꽂으세요. Safari·Firefox·모바일은 Web Serial API를
구현하지 않으므로 동작하지 않습니다(페이지가 먼저 그렇게 말하고 CLI 명령을 대신 줍니다).

**터미널에서** — 더 신뢰할 수 있는 쪽입니다. 데몬을 자동으로 비켜세우고, 쓴 뒤에
보드가 실제로 부팅했는지까지 확인합니다.

```bash
agentdeck esp32 flash 86box            # release image, auto-detected port
agentdeck esp32 flash trmnl_75 -p /dev/cu.usbmodem3111101
agentdeck esp32 flash ttgo --tag esp32-v1.0.7   # pin a release
agentdeck esp32 flash 86box -f .pio/build/box_86/firmware.bin   # local build
```

### One file, one offset, on every chip

A release publishes `agentdeck-<board>-merged.bin`, and **both tools write it at
`0x0` regardless of chip family**. `esptool merge-bin --target-offset 0x0` has
already put each board's bootloader where its ROM looks for it — classic ESP32 at
`0x1000` inside the image behind `0xFF` padding the ROM never reads, ESP32-P4 at
`0x2000`, S3/C6 at `0x0`. So no consumer branches on chip family, and
`bootloaderOffset` in the board SSOT is an audit field, not a runtime input.

이 파일이 존재하는 이유: 예전 릴리스 노트는 `esptool.py write_flash 0x10000
agentdeck-<board>.bin` 을 안내했는데 **그 길로는 보드가 살아나지 않습니다.**
`boot_app0.bin`(`0xe000`)이 릴리스에 아예 없었고, 과거 OTA로 app1을 가리키던 otadata가
남아 있으면 새 이미지를 써도 구버전으로 부팅합니다. 게다가 부트로더 오프셋은 칩마다
다르고 이 플릿은 **세 값에 걸쳐 있는데** 노트는 그것을 말하지 않았습니다.

### The guard has no override

Both tools identify the chip **before** writing and refuse on a mismatch:

| Check | Refuses when | Why |
|---|---|---|
| Chip family | the chip on the wire is not the board's family | an S3 image on a classic ESP32 bricks it |
| Flash size | the image declares **more** flash than the part reports | the header claims a geometry the chip cannot serve |

The size check is **directional** — declaring *less* is fine, and on TRMNL 7.5" it is
mandatory (the XIAO ESP32-S3 Plus is physically 16MB but its BSP bakes an 8MB
field). An unreadable flash id stays **unknown**: `detectFlashSize()` silently
answers `"4MB"` when it cannot decode the id, so trusting it would turn "no
answer" into a confident wrong number. When the size is unknown the guard
degrades to chip-family only and both surfaces say so.

There is deliberately no `--force` and no "flash anyway" button. The recovery
tool for a bricked board is the tool that refused. The rule lives once, in
`shared/src/esp32-boards.ts` (`esp32PreflightVerdict`), so the browser and the
CLI cannot disagree about which board may be written.

### macOS USB vendor discovery (Node daemon)

The Node daemon checks USB vendors before opening candidate serial ports. It
runs `ioreg` directly, with at most one registry process at a time. Callers stop
waiting after three seconds; a timed-out process keeps its slot until it closes,
including across serial module stop/start. A failed kill never permits another
registry process to stack behind it.

Successful results are reused for an unchanged candidate-port set for up to
five minutes. A changed set, including an observed unplug/replug, invalidates
that cache. Failures back off for 60, 120, 240, then 300 seconds; topology changes
cannot bypass that backoff. On failure, a previous vendor map is retained only
for the unchanged set. Otherwise the vendor remains unknown and the existing
pattern-based compatibility fallback applies. Known foreign vendors remain
excluded. This bounds discovery work; it does not fix a slow macOS USB driver.

### Freeing the serial port

Every serial open toggles DTR/RTS and **resets the board**, so a daemon holding
`/dev/cu.*` is the most common cause of a failed flash.

- `agentdeck esp32 flash` handles it: it POSTs `/esp32/serial/suspend`, which
  writes a lease to `~/.agentdeck/esp32-flash-lease.json` and drops every open
  port. The lease is a **file** because the daemon that stole the port was the
  *respawned* one — an in-process pause cannot span a respawn. Expiry is enforced
  when the lease is read, never by a timer, so a flasher killed mid-write
  recovers with nothing running. `--no-suspend` opts out.
- The **browser cannot do this**: an HTTPS page may not probe `http://127.0.0.1`,
  so the page asks you to confirm you stopped the daemon and quit the app. Verify
  with `lsof /dev/cu.*` — it should print nothing.
- 샌드박스된 Swift 데몬은 `~/.agentdeck` 를 읽지 못하므로 lease 가 덮지 못합니다.
  그래서 CLI 가 `lsof` 사전 점검을 하고, AgentDeck 이 아닌 프로세스가 포트를 잡고 있으면
  **시작을 거부**하며, 언제나 쓰기 후 검증을 합니다.

### Native-USB boards re-enumerate

Entering download mode gives a native-USB board a **different device node** from
the one it runs on (measured: TRMNL 7.5" failed on its original node and connected
on `usbmodem3111101`). Hold BOOT, tap RST, release BOOT — then pick the port that
*appears*, not the one you saw before.

### Verifying the write

**TC001 LED output also needs optical acceptance.** On 2026-10-13 both the local
and official CI 1.9.1 images received fresh data but drove an almost fully lit
cyan/white matrix; resetting the controller did not recover it. With the same
rendering code and FastLED 3.7.0, serial diagnostics reported sparse frames
(94/256 and 26/256 lit pixels), and the user confirmed readable glyphs returned.
The `led8x32` dependency is therefore pinned exactly to 3.7.0 instead of allowing
3.10.7 through `^3.7.0`. Future driver upgrades require real TC001 acceptance;
host simulations cannot verify the WS2812 output waveform. The precise upstream
driver defect has not been isolated. Frame diagnostics allocate no extra buffer.

**TC001 countdown reading (1.9.2):** each quota window has a two-second
provider-logo/usage introduction followed by a four-second stationary reset
countdown. The left label identifies the quota (`5H`, `7D`, or `MCP`); the brighter
right value is the time until reset (`2H48M`, `5D4H`). The time reading has no `R`,
scrolling, or usage rail. `--` means unknown, not zero; `NOW` preserves an explicit
reset-now report. A long value beside a three-letter label uses an explicit
lower bound such as `12H+`, never clipped digits. A provider page lasts twelve
seconds so both windows can be read. The center button freezes/resumes the
reading and page clocks together; live values still update. Left/right selects
another provider page at its introduction; resume rotation to advance its
readings. Creature animation remains independent of the held reading.

MD5 is checked against the chip inside `writeFlash`, so a bad write throws rather
than reporting success. That proves the bytes landed; it does not prove the board
boots them, so the CLI then reopens at 115200 and waits for `device_info`.

**`ulanzi_tc001` skips that step and must.** Its CH340 TX is broken in hardware,
so it never answers any serial probe — running the check would report a good
flash as a failure. Verify a TC001 by what the matrix renders and by the board
joining Wi-Fi (`agentdeck devices`).

### Which boards, and where

`webFlash` in `shared/src/esp32-boards.ts` means "measured on hardware and
offered in the browser" — **not** "may be written at all". The CLI writes every
board in the SSOT, which matters most for `esp32_c6_147`: it has no OTA slot, so
USB is its only update path. Unverified boards are still listed in the browser,
disabled, with the reason shown — a board missing from the picker reads as
"unsupported" and sends its owner to the wrong page.

## Flash Safety

The source flash helper's identity reader (`esp32/scripts/probe_serial_identity.py`)
bounds each port in a separate process (3 seconds plus at most 0.5 seconds for
teardown) and never calls PySerial `flush()`/`tcdrain()`: a write timeout does not
bound that operation on a stalled USB CDC endpoint. Explicit-port probes inspect
only that port. A timeout means no fresh identity; reconnect the board/cable and
identify it again, rather than treating a cached daemon entry as a response.
The reader does not acquire a serial lease by itself; release daemon ownership
before direct diagnostic use. Normal release installation uses
`agentdeck esp32 flash` and its managed serial lease.

- **절대 `usbmodem` 포트 번호만 보고 IPS 3.5"와 Round AMOLED를 구분하지 말 것.** Native USB JTAG 보드는 허브 위치, 재연결 순서, 복구 모드에 따라 `/dev/cu.usbmodem*` 번호가 계속 바뀐다.
- **정상 부팅 중인 보드는 반드시 `device_info_request`로 보드 식별 후 플래시한다.** 기대값은 `ips35`, `amoled`, `86box`, `led8x32`.
- **`esp32/scripts/flash.sh auto`는 `device_info_request` 성공 시에만 자동 선택한다.** 응답이 없으면 추정하지 말고 중단해야 한다.
- **Native USB 보드가 벽돌 상태일 때는 BOOT/RST로 먼저 ROM 다운로드 모드에 진입시킨 뒤, 그 다음에만 수동 업로드한다.** 복구 모드에서는 `device_info_request`가 동작하지 않으므로 환경(`ips35` 또는 `amoled`)을 사람이 명시해야 한다.
- **한 번이라도 잘못된 디스플레이 펌웨어를 Native USB 보드에 올리면 USB가 잠깐만 살아 있다가 끊길 수 있다.** 이 상태는 하드웨어 사망이 아니라 잘못된 앱이 USB PHY를 끊는 케이스일 수 있다.
- **복구 업로드는 bootloader + partitions + firmware 전체를 다시 쓰는 full flash를 기본으로 본다.**
- **복구 직후 화면이 안 켜져도 먼저 부트 상태를 확인한다.** 계속 `esptool`이 즉시 붙으면 GPIO0/BOOT가 눌린 상태로 남아 ROM 다운로드 모드에 머물러 있을 가능성이 높다.
- **플래시 전에 반드시 `lsof /dev/cu.*` 로 daemon 시리얼 점유를 확인한다.** Swift daemon(`AgentDeck`)이 시리얼 포트를 점유하면 esptool이 "chip stopped responding" 오류를 낸다. Daemon 중지 후 플래시.
- **`config.h`의 `MAX_*` 상수는 `constexpr uint8_t`이므로 `#if MAX_OPENCODE > 0` 전처리기 가드를 쓰면 안 된다.** 전처리기는 constexpr을 인식 못해 항상 0으로 평가. 런타임 `if (MAX_OPENCODE > 0)` 또는 가드 없이 for 루프 조건으로 처리.
- **IPS 3.5" full flash 시 `--flash_size 16MB` (또는 `--flash-size 16MB`)를 명시한다.** esptool이 부트루프 중 flash size를 8MB로 오감지하여 파티션 테이블 검증 실패 유발.
- **TTGO는 전체 135×240 테라리움 캔버스를 쓰지 않는다.** 이 보드는 PSRAM 없는 ESP32 classic이라 정적 DRAM 여유가 10KB대다. 테라리움은 135×160(세로) 또는 160×135(가로) 정적 버퍼로 제한하고, 남는 80px 영역에만 상태/활동 메트릭을 둔다. 전체 화면 반투명 검정 오버레이를 올리면 테라리움 배경이 검은 화면처럼 보이므로 금지한다.

## Diagnostic commands (firmware-local)

몇몇 진단은 **호스트를 거치지 않고 보드 펌웨어에만** 존재한다. 데몬은 이 타입들을 보내지 않으며 — `daemon-server.ts`의 `esp32WifiEvents` allowlist가 등록되지 않은 타입을 esp32 클라이언트로 보낼 때 조용히 드롭한다 — 그래서 `shared/src/protocol.ts`·codegen·Swift/Kotlin 미러·XTeink 포크 재포팅 의무가 전혀 발생하지 않는다. 대신 **시리얼 포트에 JSON 한 줄을 직접 써서** 트리거한다. `serial_client.cpp`가 `{`로 시작하는 모든 줄을 파싱하므로, `esp32/scripts/flash.sh`가 `device_info_request`를 보내는 것과 같은 메커니즘이다.

먼저 포트를 비운다(`agentdeck daemon stop` + `lsof /dev/cu.*`). 그 다음 `pio device monitor`에 직접 타이핑하거나 pyserial로 한 줄 쓴다.

| 명령 | 보드 | 하는 일 |
|---|---|---|
| `{"type":"device_info_request"}` | 전체 | 보드 식별 — 플래시 전 필수 |
| `{"type":"touch_diag"}` | `ips35`, `amoled` | Arduino `Wire` I2C 스윕 + 터치 컨트롤러 프로브 |
| `{"type":"i2c_diag"}` | `ips10` | 오디오 코덱 프로브 — 터치 버스 스윕 + ES8311 정체 확인 + 레지스터 덤프 + 후보 핀 레벨 |
| `{"type":"i2c_diag","sda":N,"scl":N}` | `ips10` | 2차 I2C 버스 후보 프로브(opt-in). P4↔C6 ESP-Hosted SDIO 핀(14·15·16·17·18·19·54)은 거부된다 |
| `{"type":"i2c_diag","dump":24}` | `ips10` | 해당 주소 레지스터 덤프(읽기 전용) |

`i2c_diag`는 ips10 부팅 시 자동으로 1회 돈다(`displayInit()`의 GSL3680 init 직후, uiTask에서 터치 폴링 시작 전 — 같은 버스 경합 회피). 이 보드는 USB 시리얼이 붙으면 WiFi STA를 파킹하므로 결과를 실어 보낼 소켓이 없어 **출력은 Serial 전용**이다. `[I2CDiag]` 접두어로 grep하면 된다.

## WiFi 독립 운용

ESP32 디스플레이는 **USB 시리얼** (기본) + **WiFi WebSocket** (독립 운용) 이중 경로 지원.

```bash
agentdeck wifi-setup --ssid "MyNetwork" --password "secret"
# → 실행 중인 daemon에 POST /esp32/wifi: daemon이 저장하고 USB의 ESP32에 바로 전송 (재시작 불필요)
# → 등록된 daemon이 없거나 응답이 없으면 데이터 디렉토리(~/.agentdeck, AGENTDECK_DATA_DIR 지정 시 그곳)의 wifi-config.json 에만 저장 (autoProvision: true)
```

macOS 앱에서는 Settings → ESP32 & Pixoo → ESP32 boards → **Set up…** 시트가 같은 경로를 쓴다(앱 안 daemon이든 앱이 클라이언트로 붙은 Node daemon이든, 포트를 잡은 daemon에 보낸다).

**USB 연결 시**: daemon이 시리얼로 `wifi_provision` 전송 → ESP32 WiFi 자동 연결. **USB 분리 후**: ESP32가 저장된 자격증명으로 WiFi 재연결 → mDNS로 daemon 발견 → WebSocket 접속. CLI는 SSID를 생략하면 WiFi 인터페이스에서 감지하고(`networksetup -listallhardwareports`), 비밀번호를 생략하면 macOS Keychain에서 조회한다. 프로비저닝은 시리얼을 여는 daemon(Node `daemon-server.ts`, macOS 앱의 Swift daemon)이 한다 — 세션 브리지는 하드웨어 모듈을 열지 않는다.

### Setting the credentials (/esp32/wifi)

Both daemons serve `GET /esp32/wifi` and `POST /esp32/wifi` in one wire shape, because the macOS app calls whichever daemon holds the port. `bridge/src/esp32-wifi-setup.ts` and `apple/AgentDeck/Daemon/Server/ESP32WifiSetup.swift` are the two implementations; `shared/esp32-wifi-setup-vectors.json` pins every field and both suites replay it.

- **Gate.** Loopback plus the pairing token as a bearer, the `/integrations/zai` rule. A LAN peer without the token gets 401 from the daemon's LAN gate before it reaches the route. A LAN peer holding the token, and a loopback caller without the bearer, get 403 `local-token-required` from the route. Loopback only, because every paired LAN device holds the token. The bearer keeps out a browser page on this machine, which reaches the port from 127.0.0.1 and is judged as a LAN peer. It does not keep out a local program, which can read the token from the daemon's loopback `/health`.
- **`GET`** answers `{ok, configured, ssid, autoProvision, serial, boards}`. Each row is `{port, board, wifiConnected, wifiRadioParked, holdsCredentials, provisionedAt, ack}`. `holdsCredentials` compares the board's `wifiCredId` with the id of the saved credentials, and it is null when that cannot be told. `provisionedAt` is when this daemon last wrote a provision on that connection, 0 for never. `ack` is the board's `wifi_provision_ack` to that provision. `serial: false` means the daemon runs no serial channel (`--local`), and lists no boards.
- **`POST {ssid, password, autoProvision?}`** takes at most 4 KiB of UTF-8 JSON. A body over that, bytes that are not UTF-8, a byte-order mark, half a surrogate pair, a key named twice in one object, or a comma before a closing bracket is a 400 `invalid-body`. The last two are refused because Foundation and `JSON.parse` read them differently (the `bodies` vectors). It checks the credentials with `wifiCredentialsProblem` (`shared/src/esp32-wifi-provision.ts`, generated into Swift). The SSID must be 1–32 UTF-8 bytes, the password 8–63 bytes or exactly 64 hex digits, and neither may contain a control character. A failure is a 400 carrying that word. The daemon then saves the credentials and sends them to every live serial board as an operator request (`manual`, below). It answers `{ok, saved, autoProvision, boards}`, where each board is `{port, board, sent, reason}`. `autoProvision` (default true) governs only the automatic sends that follow.
- **Never served:** the password, and a board's credential id, which with the token tests password guesses offline.
- **Applies without a restart.** Both daemons read the saved file again on every board's `device_info`, with no cache, so a hand edit applies too.
- **Acks.** Each connection keeps the board's `wifi_provision_ack` as `{success, joined, ip, error, at}` until the next provision replaces it. Only a JSON `true` is a success. `joined` is true when the board joined the network, and `ip` is then its address. It is false when the board only saved the credentials for when it leaves USB: the serial-primary boards keep their radio down while USB is up. It is null from firmware that predates the field, whose `success` may mean either and whose `ip` may be an earlier join's. A board answers provisions in order. Current firmware echoes the provision's `credId` in its ack, and when both carry an id an ack naming another provision answers an earlier one and is not kept. Firmware that names none falls back to a count: each connection counts the acks it is owed, an ack that arrives while a later provision is still owed one answers an earlier provision and is not kept, and a count left owed for 30 s (`WIFI_PROVISION_ACK_TIMEOUT_MS`) is presumed lost at the next write. The address is clipped to 45 UTF-16 units and the reason to 80, with control characters stripped and no surrogate pair split.

The macOS sheet takes the token from the target daemon's own loopback `/health`, as the z.ai settings do. After a send it re-reads the boards once a second for up to 30 s, the ack timeout, until each board it reached has answered. It says a board joined only when its ack says so. It never opens a serial port. Until 2026-10-19 it wrote a `{"type":"wifi.config"}` frame to the first USB port it found. No firmware parses that type, the daemon held that port, and nothing in the app saved credentials for its own daemon ([devlog](devlog/entries/2026-10-19-esp32-wifi-setup-through-the-daemon.md)).

### Which boards get a WiFi provision

On every serial `device_info`, both daemons decide each connection with one rule, `wifiProvisionDecision` in `shared/src/esp32-wifi-provision.ts` (the Swift copy is generated by `pnpm generate-esp32-wifi-provision-rules`; `shared/esp32-wifi-provision-vectors.json` pins both):

1. A connection whose board has not identified **over this connection** gets nothing — a record seeded from the Node device cache may describe a board that has since been wiped or swapped — and the decision sends no connection more than one provision. The pairing-token fallback sits outside it: a board that leaves an `auth_provision` unacknowledged gets a full `wifi_provision`, for firmware too old to know that message: at most one per token on a connection, and the Node daemon remembers the port until it restarts, while the Swift daemon sends it again on each serial reopen. Only a board that identified on the connection and reports no `wifiCredId` gets it, so only such old firmware can receive a second provision on one connection.
2. The Node daemon re-sends to an IPS10 whose radio is up, so the board re-learns the bridge endpoint it persists. The Swift daemon does not.
3. A board joined to WiFi is left alone.
4. Otherwise the board's `device_info.wifiCredId` decides: equal to the id of the provision about to be sent → skip; anything else, including `""` → send.
5. Firmware that predates `wifiCredId`, or a daemon with no id to offer, falls back to the daemon's old rule: Node skips a board reporting `wifiConfigured`; Swift sends once per port per credential set per app lifetime.

An operator's request (`POST /esp32/wifi`: the macOS sheet, `agentdeck wifi-setup` against a running daemon) gets past two of these rules, which stand in for a request and give way to one. The one-provision cap in rule 1 yields, because the provision already sent may have carried the credentials just replaced. Rule 5 yields too: the old firmware gets one send per request (reason `operator-request`). An unidentified board, a board joined to WiFi and a board whose id matches are still left alone, and a request never makes rule 2's IPS10 refresh: that would re-join the board's access point each time a request is made.

The id is the first 16 lowercase hex characters of HMAC-SHA256, keyed by the pairing token, over `agentdeck-wifi-cred-v1` NUL SSID NUL password (UTF-8). A provision carries none when the token, SSID or password is empty. It is keyed, not a bare hash, because a bare hash of the SSID and password lets anyone who sees it test password guesses offline. Firmware never computes one. It stores the provision's id in NVS `adwifi`/`cred_id` beside the credentials it came with: on most boards that means after the WiFi driver config is written by `WiFi.begin`, joined or not; on the boards that persist a provision (IPS10, T-Display-S3-Pro, NM-EPD-420, EPD47) it means only once the `adwifi` credentials are saved. The old id is forgotten before different credentials are written, so a reset between the two writes leaves no id rather than a stale one. When the old id cannot be cleared, the credentials it would describe are not written. A board that writes before it joins then acks `credentials not saved`; one that joins first (the IPS10, and another persisting board when no serial link is up) keeps its saved credentials and their id, and its ack reports the join. On most boards the id is recorded only if the running driver accepted flash storage and `WiFi.begin` did not fail. The captive portal clears it when it saves, before WiFiManager writes what was typed. At boot it is cleared only when nothing is saved, so a board that boots out of range of its AP keeps it. A WiFi reset clears it (`esp32/src/net/wifi_cred_id_store.h`, `esp32/src/net/wifi_manager.cpp`). One path still leaves a stale id: firmware that predates the id changes credentials without touching it. A board downgraded to such firmware, given other credentials there and upgraded again reports an id for credentials it no longer holds, until the daemon's credentials or token change, or the portal or a WiFi reset clears it. Boards report it on the **serial** `device_info` only, as `""` when none is stored. It never goes over WiFi, where it would travel beside the plaintext pairing token. The Node daemon keeps it off `/devices` and out of `esp32-device-cache.json`.

Before the id, the decision read `wifiConfigured`, which answers neither question. A parked board has its WiFi driver off, so `WiFi.SSID()` is empty and the board reported `false`. Every serial reopen, lease resume and daemon restart then re-provisioned it, which woke a radio the board's own parking policy had to put back to sleep. A board that persists a provision reported `true` from that store, so it never received changed credentials. Two consequences of the id: `agentdeck token rotate`, or a daemon adopting another token, re-provisions each board once; and changed credentials reach every board on USB that is not joined to WiFi — at once when they arrive through `POST /esp32/wifi`, otherwise on the board's next serial `device_info`.

## WiFi OTA v1

For P4 displays, check [P4 and C6 compatibility](#p4-and-c6-compatibility) first.

Wi-Fi firmware updates require a board connection with a configured AgentDeck
credential. Provision a factory-reset board before its first Wi-Fi update, or
install the firmware over USB. On the daemon, firmware paths are accepted only
from trusted local requests.

WiFi OTA는 **우리가 직접 AgentDeck 펌웨어를 플래싱하는 ESP32 계열** 중, WiFi WebSocket으로 daemon에 붙고 dual-OTA 파티션을 가진 보드만 대상이다. 상용 펌웨어/비-ESP32/직접 플래싱하지 않는 장치(Pixoo64, iDotMatrix, Timebox Mini 등)는 검토 대상이 아니다.

운영 흐름:

```bash
agentdeck devices                         # WiFi ESP32 연결 및 board 이름 확인
agentdeck esp32-ota trmnl_75 --build       # 해당 env 빌드 후 OTA 전송
agentdeck esp32-ota ips_10 --firmware esp32/.pio/build/ips10/firmware.bin
```

체크아웃 없이 업데이트하려면 `esp32-v*` GitHub Release 자산을 그대로 쓴다. 자산 이름은 **canonical board id** 기준(`agentdeck-<board>.bin`)이라 다운로드한 파일명이 곧 OTA target 이다:

```bash
agentdeck esp32-ota ips_10 --firmware agentdeck-ips_10.bin
```

릴리스는 `docs/hardware-compatibility.md`에서 Shipping 인 보드 전체를 빌드하며(현재 12종), 보드별로 `-partitions.bin`/`-bootloader.bin`과 `SHA256SUMS.txt`를 함께 첨부한다. 릴리스 노트의 보드 표는 빌드 산출물에서 렌더링되므로 손으로 관리하는 두 번째 목록이 아니다. 보드 행은 `shared/src/esp32-boards.ts`에서 workflow로 생성되며 `node scripts/generate-esp32-board-matrix.mjs --check`가 누락을 실패시킨다.

Daemon API는 `POST /esp32/ota` 이며 CLI는 이 엔드포인트를 호출한다. OTA 프로토콜은 daemon→firmware `esp32_ota_begin`, `esp32_ota_chunk`, `esp32_ota_end`, `esp32_ota_abort`, firmware→daemon `esp32_ota_ack`, `esp32_ota_error` 로 구성된다. Firmware는 `device_info`에 OTA capability(지원 여부, OTA 슬롯 수, 최소 슬롯 크기, free sketch space, 미지원 사유)를 실어 serial/WebSocket 양쪽에 보고한다. 전송은 WiFi WS socket에서 1KB base64 chunk 단위로 진행하고, `Update` + MD5 검증 성공 후 재부팅한다.

WiFi OTA v1 (device_info capability flags, `esp32_ota_begin/chunk/end/abort` over the board's WiFi WS socket, `POST /esp32/ota`) targets directly flashed AgentDeck ESP32 boards with WiFi connectivity and dual-OTA partition tables: `trmnl_75`, `ulanzi_tc001`, `ttgo`, `ips35`, `round_amoled`, `86box`, `ips10`, `ws_p4_86`, `t_embed`, `t_display_pro`. `86box` and `ips10` require a one-time USB full flash to migrate existing factory/NO_OTA layouts to their 16MB dual-OTA partition tables before subsequent WiFi OTA works; the current lab units were migrated and daemon-verified on 2026-07-05 (`86box` OTA 7.8MB, `ips_10` OTA 6.0MB). Non-AgentDeck or non-direct-flashed devices are out of OTA scope. **Both daemons implement OTA** — the Swift one since 2026-07-17 (`apple/AgentDeck/Daemon/Server/ESP32WifiOta.swift`, Node-parity), so OTA no longer requires swapping daemons. The sandboxed (App Store) daemon cannot read a `firmwarePath` outside its container, so `/esp32/ota` also accepts a base64-inlined `firmwareB64` and the CLI resends that way automatically on `firmware_unreadable`. Building firmware (`--build`, PlatformIO) stays CLI-only.

**A board the daemon drives over USB is woken onto WiFi for its OTA.** Every board except IPS10 and TC001 parks its WiFi radio while serial is the active transport (`esp32/src/main.cpp`, serial-primary radio parking; the decision is `esp32/src/net/radio_park_policy.h`) and restores it only after 30 s without serial JSON (`SERIAL_TIMEOUT_MS`). The decision reads the radio's real state: until 2026-10-07 the loop kept a private "parked" flag, so a `wifi_provision` that restarted WiFi behind its back (the daemon's legacy token re-arm) left two e-ink panels on WiFi and USB at once for a day. The NM-EPD-420 and EPD47 also boot with the radio parked and join only if serial stays silent for 10 s, and a `wifi_provision` that reaches them over serial is persisted for that later join rather than joined at once. An OTA to such a board used to fail with `No online WiFi ESP32 target matches …`. When the target has no live WiFi socket but is open on serial, both daemons now close **that board's port only** (`holdESP32SerialBoard` / `ESP32Serial.holdBoard`, unlike the flash lease, which releases every port), wait up to 120 s for the board to register over WiFi, transfer, and reopen the port. The hold outlasts the transfer, because a port reopened mid-OTA would park the radio again. A board that never joins fails with `… did not join WiFi …` — usually WiFi was never provisioned.

OTA 대상 SSOT. **`agentdeck esp32-ota <target>`의 `<target>`은 로컬 PlatformIO env뿐 아니라 daemon이 연결된 기기를 매칭하는 키(firmware의 `device_info.board` 문자열)로도 그대로 쓰인다 — 아래 굵게 표시한 별칭만 둘 다 만족한다.** 다른 별칭은 `--build`까지는 되어도 실제 보드가 그 이름으로 자신을 보고하지 않아 업로드 단계에서 `No online WiFi ESP32 target matches …`로 실패한다:

> 이 표의 **별칭과 env는 `shared/src/esp32-boards.ts`가 정본**이고, 운영 메모(오른쪽 열)만 사람이 쓴다. `node scripts/generate-esp32-board-matrix.mjs --check` 가 양쪽을 대조해 **문서에만 있고 CLI가 받지 않는 별칭**을 실패로 잡는다 — 실제로 `amoled_18` 이 그 상태였고(문서에는 있는데 CLI에는 없어 `No online WiFi ESP32 target matches` 로 실패), 이 게이트가 처음 잡아냈다.

| Target aliases | PlatformIO env | OTA slot size | 운영 메모 |
|---|---|---:|---|
| **`trmnl_75`**, `inkdeck` | `trmnl_75` | ~3.3MB | Seeed XIAO ESP32-S3 Plus BSP와 일치하도록 8MB layout 유지. `inkdeck` 은 1.2.1 이전 이름 — 그 펌웨어로 남아 있는 보드가 자신을 그렇게 보고하므로 계속 받는다 |
| **`lilygo_epd47`**, `epd47` | `lilygo_epd47` | ~6.25MB | T5 ePaper S3 N16R8; 4-bit 프레임버퍼는 PSRAM에 1회 할당 |
| `ulanzi_tc001`, `led8x32` | `led8x32` | ~3.0MB | FastLED matrix, LVGL 미사용 |
| **`ttgo_t_display`**, `ttgo` | `ttgo` | ~6.0MB | PSRAM 없는 classic ESP32, 작은 렌더 버퍼 유지 |
| **`ips_35`**, `ips35` | `ips35` | ~3.5MB | FAT 포함 dual-OTA layout |
| **`round_amoled`**, `amoled`, `amoled_18` | `amoled` | ~3.0MB | 8MB flash dual-OTA layout |
| **`86box`**, `box_86`, `box_40` | `box_86` | ~7.75MB | 실험실 유닛은 2026-07-05 USB 마이그레이션 완료; 이전 layout 유닛은 최초 1회 USB full flash 필요 |
| **`ips_10`**, `ips10`, `ips_101` | `ips10` | ~6.0MB | 실험실 유닛은 2026-07-05 USB 마이그레이션 완료; 이전 layout 유닛은 최초 1회 USB full flash 필요 |
| **`waveshare_p4_86`**, `ws_p4_86` | `ws_p4_86` | ~6.0MB | Waveshare ESP32-P4-WIFI6-Touch-LCD-4B (720×720 ST7703/JD9365DA auto-probe). 하단 USB-C 포트(UART0)로 플래시 및 시리얼 로그 확인 |
| **`t_embed`**, `tembed`, `knob` | `t_embed` | ~6.0MB | Companion Knob (인코더 조향); 2026-07-25 OTA 실기 검증 완료 |
| **`t_display_pro`**, `tdisplaypro`, `ticker`, `s3pro` | `t_display_pro` | ~6.0MB | Focus Strip (캡션 바 + 터치 승인); 공장 single-app 4MB → 최초 1회 USB 플래시로 dual-OTA 마이그레이션. USB CDC 고속 손상 → upload_speed 230400 고정. **카메라/무카메라 2대 동시 운용** — 아래 주의 참조 |

**같은 board 2대를 동시에 운용할 때 (현재 `t_display_pro`)**: WiFi registry 키는 `board:ip`라 유닛별 슬롯은 분리되지만, `agentdeck esp32-ota t_display_pro`처럼 **board 이름으로 지목하면 두 유닛이 모두 매칭돼 `Target ... is ambiguous`로 실패**한다(`findWifiOtaTarget`, `bridge/src/daemon-server.ts`). 한 대만 올릴 때는 **IP를 타깃으로** 주면 된다 — `agentdeck esp32-ota 192.168.0.78 --firmware <bin>`. 두 유닛은 같은 이미지를 쓰므로 순서만 다를 뿐 빌드는 한 번이면 된다. 또한 `serialActive`는 board 단위로 계산되므로 한 대가 USB에 물리면 WiFi 전용인 나머지 유닛 항목에도 serial 표시가 뜬다(표시 오염이며, OTA 대상 판정과는 별개).

최초 마이그레이션 주의:

- `86box`와 `ips10`은 2026-07-05 이전 펌웨어가 단일/factory 또는 NO_OTA 파티션일 수 있다. 이 상태에서는 WiFi OTA를 받을 다음 OTA 슬롯이 없으므로 `esp32/scripts/flash.sh` 또는 PlatformIO upload로 bootloader + partition table + app을 USB full flash 한 뒤부터 OTA 대상이 된다.
- USB flash 전에는 `agentdeck stop` 또는 macOS AgentDeck 앱 종료 후 `lsof /dev/cu.*` 로 포트 점유를 확인한다. Daemon이 CH340/CDC 포트를 잡고 있으면 esptool이 chip stopped responding 오류를 낼 수 있다.
- OTA 실패 시 보드는 기존 실행 슬롯을 유지해야 한다. 반복 실패하면 `agentdeck devices`의 OTA capability 미지원 사유(`no_ota_build`, `no_dual_ota_partition`, `no_next_ota_partition`)와 firmware size 대비 slot size를 먼저 확인한다.

실기 마이그레이션 검증(2026-07-05):

| Board | USB upload result | Daemon detection | 판정 |
|---|---|---|---|
| `86box` | `/dev/cu.wchusbserial21110`, dual-OTA firmware upload 100% 완료(1421KB compressed) | `86box v0.1.2 (f82f4616-dirty) OTA 7.8MB @ /dev/cu.wchusbserial21110` | 완료 |
| `ips_10` | `/dev/cu.wchusbserial201240`, clean build 후 dual-OTA firmware upload 100% 완료(1350KB compressed) | `ips_10 v0.1.2 (f82f4616-dirty) OTA 6.0MB @ /dev/cu.wchusbserial201240` | 완료 |

위 포트는 해당 검증 시점의 USB 스냅샷이다. 운영 판단은 포트명이 아니라 `device_info`/`agentdeck devices`에 표시되는 board 이름과 OTA slot size를 기준으로 한다.

## Disconnect 복구 (ESP32 firmware)

공장 초기 상태이거나 저장된 서버 주소·포트·토큰 중 하나라도 없는 보드는
USB로 먼저 페어링한다. 이 상태에서는 mDNS로 서버가 한 대만 검색돼도
Wi-Fi로 연결하지 않는다. 설정 메시지와 무선 펌웨어 업데이트(OTA)도
받지 않으므로 `pair --adopt`로 최초 페어링을 대신할 수 없다. 페어링 후에는
저장된 세 값이 모두 일치하는 연결에서만 Wi-Fi 명령을 처리한다.
이 검사는 서버 인증서나 펌웨어 서명을 검증하지 않는다.

시리얼 10초 timeout + WebSocket 지수 backoff (1→8s)를 사용한다. mDNS는 현재
기기에 설정된 서버 주소(IP와 포트)를 우선하며, 그 주소가 없거나 후보가 모호하면
다른 호스트에 토큰을 보내지 않는다. 주소가 바뀌면 신뢰할 수 있는 USB 설정
메시지로 갱신한다. 재시도 간격이 상한에 도달하면 기기 검색 캐시를 갱신하지만
인증 변경을 추측하지 않는다.

HTTP 401 또는 WebSocket 4001을 실제 관찰하면 `pairingRequired`를 유지하고
반복 재연결을 중단한다. 일반 연결 종료, 시간 초과, HTTP 403은 토큰 실패로
추측하지 않는다. LCD/e-ink/ticker는 USB 재페어링을 안내하고 TC001은 `USB PAIR`를
표시한다. 토큰을 지우거나 다른 데몬(백그라운드 서버)으로 자동 이동하지 않는다.
USB 또는 이미 인증된 연결에서 신뢰할 수 있는 `auth_provision`/`wifi_provision`
설정 메시지를 받아야 이 상태가 해제된다.

모든 보드는 서버 주소·포트·토큰을 하나의 NVS 레코드로 저장하고 재부팅 시 함께
복원한다. 이전 저장 형식은 완전한 주소가 있을 때만 이관한다. 이관 표시를 저장한
뒤 레코드가 없거나 읽을 수 없으면 이전 토큰으로 되돌아가지 않고 USB 재페어링을
요구한다. 주소 없이 토큰만 남아 있는 보드도 같은 안내를 표시한다. mDNS의 이전
`token` TXT 값은 사용하지 않는다. 저장소 전체 삭제나 임의 복원까지 막는 기능은 아니다.

현재 WebSockets 라이브러리는 종료 코드를 버리므로, PlatformIO 빌드 미들웨어가
빌드 디렉터리의 소스 사본에 기존 virtual callback 호출 한 줄을 추가한다.
다운로드한 외부 패키지는 수정하지 않으며 원본 처리 함수가 달라지면 빌드를 거부한다.
분류 코드는 [shared policy](../shared/transport-auth-policy.json)에서 생성한다.
실제 TTGO 빌드는 이 사본을 컴파일한다. 보드 설치·재페어링·USB 연결 시 무선
절전의 실물 검증은 별도이며, 시뮬레이터나 컴파일 성공이 그 증거를 대신하지 않는다.

**TC001 matrix disconnect UI**: stale 스프라이트 대신 상태 메시지 (`CONNECT WIFI` / `FINDING BRIDGE` / `DAEMON DOWN Xm` / `NO WIFI Xm`) + 우상단 깜빡이는 빨간 점.

## Downstream client port sync

`esp32/src/net/protocol.cpp` 는 first-party 보드의 **AgentDeck 와이어 계약** 참조 구현이다.
이 계약의 인간용 subset 은 [esp32-client-contract.md](esp32-client-contract.md) 에 문서화되어 있다.

외부 포크가 이 계약을 **손으로 포팅**해서 쓰는 경우가 있다 — 현재는 **XTeink X3/X4**
(CrossPoint Reader 포크 `crosspoint-agentdeck` 의 `src/agentdeck/*`, *"TRIMMED port of
AgentDeck esp32/src/net/protocol"*). C3(no-PSRAM/ArduinoJson)에는 C++ 코드젠을 쓸 수 없어
포크는 이 파서를 손으로 따라간다. 따라서 **드리프트는 규율로 막는다**:

- `shared/src/protocol.ts` 의 `DISPLAY_FORWARDED_EVENTS`/`SERIAL_FORWARDED_EVENTS` 를 바꾸거나
  `sendDeviceInfo` 의 `device_info` 필드 목록을 바꾸면, first-party 파서와 **X3/X4 포크의
  `src/agentdeck/protocol.*` 를 함께 재포팅**해야 한다.
- 렌더 API(GxEPD2/GfxRenderer)는 기기별로 유지하되, 카드 열/행·헤더·usage/activity/footer
  영역 계산은 `esp32/src/ui/eink/eink_dashboard_layout.h`가 정본이다. 변경 후
  `scripts/sync-xteink-eink-dashboard.sh`로 포크의 `src/agentdeck/eink_dashboard_layout.h`를
  갱신하고, `--check`로 byte-for-byte drift를 검사한다. 이 헤더는 고정 크기 구조체만 쓰며
  힙 할당이 없다.
- 포크 쪽 절차는 `crosspoint-agentdeck` 의 `.skills/SKILL.md`(upstream-sync 섹션의
  downstream 짝) 에 있다. AgentDeck 쪽은 이 노트가 그 절반이다.

## 기기별 펌웨어 사양 및 포트 매핑 정보 (2026-06-10 기준)

현재 연결된 디스플레이 기기의 **포트 매핑 스냅샷**(디버깅용)입니다. 포트는 USB 허브 위치/재연결에 따라 변경될 수 있으며 `device_info_request`로 실시간 확인 필요. **SoC·디스플레이 IC·터치 IC·Flash/PSRAM 등 전체 칩 사양은 [hardware-compatibility.md § ESP32 board specification sheet](hardware-compatibility.md#esp32-board-specification-sheet) 가 SSOT** 다.

| 기기 설명 | PlatformIO Env | 가로/세로 해상도 | 사용 칩셋 | 현재 포트 (2026-06-10) | 상태 |
|---|---|---|---|---|---|
| LilyGO TTGO T-Display 1.14" | `ttgo` | 135×240 (테라리움 135×160 / 160×135 + 80px 메트릭 스트립) | ESP32 | `/dev/cu.wchusbserial58A90021441` | ✅ 연결됨 |
| IPS 3.5" Display | `ips35` | 480×320 / 320×480 | ESP32-S3 | `/dev/cu.usbmodem834101` (Native USB) | ✅ 연결됨 |
| Round AMOLED | `amoled` | 360×360 | ESP32-S3 | `/dev/cu.usbmodem2111201` (Native USB) | ✅ 연결됨 |
| 86 Box | `box_86` | 480×480 | ESP32-S3 | `/dev/cu.wchusbserial2112320` (CH340) | ✅ 연결됨 |
| 10" IPS Display | `ips10` | 800×1280 | ESP32-P4 | `/dev/cu.wchusbserial211240` (CH340) | ✅ 연결됨 |
| LilyGO T-Embed CC1101 (Companion Knob) | `t_embed` | 320×170 + 8-LED ring | ESP32-S3 | `/dev/cu.usbmodem2101` (Native USB) | ✅ 연결됨 |
| LilyGO T-Display-S3-Pro (Focus Strip, 무카메라) | `t_display_pro` | 480×222 가로 (Ticker UI) | ESP32-S3 | `/dev/cu.usbmodem3111201` (Native USB) | ✅ 연결됨 |
| LilyGO T-Display-S3-Pro (Pocket, GC0308 카메라) | `t_display_pro` | 222×480 세로 (Pocket UI) | ESP32-S3 | WiFi 상주 (부팅 시 카메라 감지 → 세로 전환) | ✅ 연결됨 |
| Seeed TRMNL / TRMNL 7.5" | `trmnl_75` | 800×480 가로 | XIAO ESP32-S3 Plus | `/dev/cu.usbmodem1CDBD474F4D81` (runtime; download node 재열거) | ✅ 2026-08-30 확인 |
| RockBase NM-EPD-420 | `nm_epd_420` | 400×300 가로 | ESP32-S3 N16R8 | `/dev/cu.usbmodem83201` (Native USB) | ✅ 2026-08-30 확인 |
| LilyGo T5 ePaper S3 V2.4 | `lilygo_epd47` | 960×540 가로 | ESP32-S3 N16R8 | `/dev/cu.usbmodem21401` (Native USB) | ✅ 2026-08-30 확인 |
