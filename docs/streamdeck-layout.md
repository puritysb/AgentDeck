---
id: spec.streamdeck-layout
title: Stream Deck+ Layout
description: The current session-per-button keypad, the four encoder assignments, and the immutable action UUID mapping.
category: Specs
locale: en
canonical: true
status: stable
owner: Plugin maintainers
reviewed: 2026-12-05
revision: 2026-12-05
source_of_truth: docs/streamdeck-layout.md
validators: [pnpm test]
---
# Stream Deck+ Layout

**Manifest actions** (6 total): `session-slot` + `limit-key` (Keypad; the latter a placeable gauge for the tightest per-model Claude cap) + 4 encoders on Stream Deck+.
The earlier mode-dial keypad and the capabilities dropped on the way here are recorded in
[Retired and Experimental Surfaces](retired-surfaces.md).

UUIDs are immutable post-distribution, so several no longer describe their role. Current mapping:

| UUID | Display name | Role |
|---|---|---|
| `session-slot` | Session Slot | Keypad, device-grid aware |
| `limit-key` | Model Limit | Keypad (optional, opt-in) — worst per-model scoped Claude cap (e.g. weekly "Fable"); critical ramp only when the cap is the active/binding limit, muted otherwise. Placeable but not in any bundled profile — never displaces a `session-slot` |
| `utility-dial` | Volume | E1 — macOS output volume |
| `option-dial` | Usage Dial | E2 — plan usage gauge for any provider, Claude by default (rotate on the Claude page: triple 5H/7D/scoped → zooms → session) |
| `iterm-dial` | Usage Dial 2 | E3 — the same gauge, Codex by default |
| `launcher` | Launcher | E4 — open an agent |

**Action names and icons never borrow a provider's name or mark.** An action is named for what it does, and
its action-list icon is a product glyph. Anthropic's Claude Code legal page asks that the Claude Code and
Anthropic names and logos not be used "as part of your own product, feature, or company name"
([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)), and the plugin holds every
provider to the same rule. Provider names appear as plain text in each action's tooltip. A usage dial's LCD
still draws the official mark of the provider it is showing, because there the mark identifies whose numbers
are on screen. `plugin/src/__tests__/manifest-platform.test.ts` rejects a provider name in an action or state
name. Until 2026-10-18 the three usage actions were called Claude Limit, Claude Usage and Codex Usage, and
the two dials used the Claude Code and Codex marks as their icons.

## macOS app-data access

When the App Store app serves the daemon, macOS can separately deny the deck
host access to AgentDeck's sandbox data, including the daemon location file.
The plugin can then report that the daemon is missing even while the app is
running. In **System Settings → Privacy & Security → Files and Folders**, expand
**Elgato Stream Deck** and enable only its **AgentDeck** entry. For the D200H
plugin, do the same under **Ulanzi Studio**. These are separate host grants;
AgentDeck's own Bluetooth grant does not supply them.

This grants each selected host access to AgentDeck's saved app data. Leave
unrelated app entries unchanged; Full Disk Access is not required. Allow the
plugin's next connection retry, and reopen the host if macOS requests it.

## Keypad

All keypad buttons are `session-slot`; the plugin reads the physical device grid from Stream Deck and maps `slot = row * columns + column`.

| Device | List View | Detail View |
|--------|-----------|-------------|
| Stream Deck+ (4×2) | 8 sessions, or 7 + NEXT | 0 BACK, 1 INFO, 2/3/4/5 content, 6 MORE, 7 ESC/STOP |
| Stream Deck + XL (9×4) | 36 sessions, or 35 + NEXT | 0 BACK, 1 INFO, last ESC/STOP, penultimate MORE, remaining content |
| Stream Deck (5×3) | 15 sessions, or 14 + NEXT | 0 BACK, 1 INFO, 2-12 content, 13 MORE, 14 ESC/STOP |
| Stream Deck XL (8×4) | 32 sessions, or 31 + NEXT | 0 BACK, 1 INFO, last ESC/STOP, penultimate MORE, remaining content |
| Other key grids | `keyCount` sessions, or `keyCount - 1` + NEXT | 0 BACK, 1 INFO, last ESC/STOP, penultimate MORE, remaining content |

MORE occupies the penultimate key only when the options or picker need another page. Otherwise that key can show content.

Encoder/dial families: the **Stream Deck+** (4 dials) and **Stream Deck + XL** (6 dials) carry usage on their dials, so the keypad reserves no usage keys. E1–E4 map to Volume / Usage Dial / Usage Dial 2 / Launcher; on the + XL, E5–E6 are intentionally unassigned. The **Stream Deck XL** has no dials and pins usage to its last keypad keys, like the classic deck. Device→family is resolved from the Elgato `DeviceType` (2 = XL, 7 = Plus, 13 = + XL); bundled profiles, including `agentdeck-sdxl` (DeviceType 2) and `agentdeck-sdplusxl` (DeviceType 13), AutoInstall and activate when first installed. Plugin startup and reconnects do not replace the user's active profile.

**The keypad usage strip uses up to the full bottom row: five keys on Classic, eight on XL.**
Only reported windows reserve keys. Claude, its scoped cap, Codex, and z.ai are seated in that order; inactive scoped caps keep their position with Claude. With Claude 5H/7D, one Codex window, and two z.ai windows, Classic shows all five readings without MORE. Overflow reserves the last key for paging. Plus-family devices use their encoder screens instead.

No daemon: single recovery hero. The geometric center key (`floor(rows/2) * columns + floor(columns/2)` — SD+ 4×2 → slot 6, SD MK2 5×3 → slot 7, SD XL 8×4 → slot 20, SD Mini 3×2 → slot 4) shows **OFFLINE / Open AgentDeck** and launches the AgentDeck Dashboard app on press; every other key is intentionally dark and inert. Auto-reconnect handles re-discovery so no manual RETRY affordance is exposed.

No session while daemon is connected: healthy idle dashboard, not recovery UI. Slot 0 = **HUB READY / CONNECTED**, slot 1 = **NO SESSION / WAITING**, slot 2 = **AgentDeck / IDLE**, rest intentionally dark. These are icon-rich image cards; they must not fall back to text-only `Empty` buttons.

### OpenClaw on three decks

The first key is BACK. Immediately to its right, the OpenClaw key shows the red creature and session state. During a turn it shows ROUTING or the current tool. GATEWAY opens the local dashboard in the host browser. MODEL and THINKING open settings for the selected Gateway conversation.

| Profile | Top row, left to right | VOICE | STOP during a turn |
|---|---|---|---|
| Stream Deck · 15 keys | BACK, OpenClaw, MODEL, GATEWAY, THINKING | Row 2, key 1 | Row 3, key 5 |
| Stream Deck+ · 8 keys | BACK, OpenClaw, MODEL, GATEWAY | Row 2, key 2, next to THINKING | Row 2, key 4 |
| D200H · 13 plugin keys and clock | BACK, OpenClaw, MODEL, GATEWAY, THINKING | Row 2, key 1 | Row 3, key 3, beside the clock |

These positions apply to idle and processing detail with voice input available. A question requiring a response or an open settings picker uses the content keys for its choices. On the six-key Stream Deck Mini, VOICE uses the bottom-right key when idle and moves one key left while processing to leave room for STOP.

In the December 5, 2026 hardware check, the operator confirmed the creature was large and bright enough on both Elgato displays. The D200H GATEWAY key opened the dashboard on the Mac. The [reference manifest](../marketplace/references/2026-12-05-deck-controls/manifest.json) identifies the hardware photo, host previews and production key renders.

**Agent-native setting picker** ([#463](https://github.com/puritysb/AgentDeck/issues/463)): MODEL and THINKING open a picker page instead of typing `/model`. The deck sends `query_session_settings`; the daemon reads the Gateway session the deck talks to (`currentSessionKey`) — its own `thinkingLevels` / `thinkingDefault` and the `models.list` catalog — and answers `session_settings`. Each value is one key (MORE pages), marked `current` / `default`; a leading DEFAULT key clears the override (`null`), and BACK leaves the picker, not the session. A choice is sent as `set_session_setting` and applied with Gateway `sessions.patch`; a refusal comes back as `error` and renders as REFUSED. Option lists stay off `sessions_list` (every board receives that frame). The D200H shows the same picker from MODEL / THINKING tiles in the OpenClaw detail view. Claude Code and Codex answer an empty list — their running sessions have no external switch, so the deck shows their model · effort · mode as a readout only; OpenCode offers only per-prompt overrides, so it is not offered as a session switch either.

Each query and mutation has a unique `requestId`; a query returns the concrete
`targetSessionKey`, which the deck echoes on mutation. A changed active Gateway
conversation is refused instead of applying the old choice to a different chat.
Only an explicit `null` clears an override; unknown keys and missing, non-string
or overlong values are refused. The picker remains open while applying and on
refusal. Stale responses cannot overwrite a newer request. A bounded request
deadline makes old or silent daemons show UNAVAILABLE, with BACK still usable.
Settings replies go only to the authenticated requesting WebSocket; catalogs
are never broadcast to other dashboards or firmware/serial sinks. The shared
settings policy generates the Swift bounds. Activity-only changes
also invalidate the D200H NOW card, even when the session's state is unchanged.


## Agent Session UX Scenarios

목표는 모든 하드웨어에서 같은 mental model 을 유지하는 것이다: **세션 버튼은 들어가기, 상세 화면은 상태 기반 명령, BACK 은 빠져나가기**. 다만 화면/입력 장치 특성에 따라 정보 밀도와 조작 깊이를 다르게 둔다.

### Stream Deck / Keypad-only

- **List**: 각 키는 하나의 세션이다. AgentDeck terrarium creature mark + 상태 링으로 빠르게 훑는다.
- **Dashboard separation**: the deck's detail selection is a control target on that deck. It does not filter macOS/iOS/Android history; their inspection state is local. The relay can still emit `focusedSessionId` for legacy controls. BACK leaves the deck detail view and does not clear a dashboard's inspection.
- **Press session**: 먼저 선택 세션의 list-state 로 상세 화면을 즉시 표시하고, daemon focus relay 가 도착하면 tool/options/current model 을 갱신한다. 사용자는 빈 화면이나 다른 세션 옵션을 보지 않는다.
- **INFO readout** (Stream Deck·D200H 공통): 프로젝트, `model · effort`, permission mode, 상태. 값은 세션 row 의 `modelName`/`effortLevel`/`permissionMode` 를 **에이전트 고유 단어 그대로** 표시한다 — Claude hook 의 `model`·`effort.level`·`permission_mode`, Codex rollout `turn_context` 의 `effort` 와 `plan` 또는 `sandbox_policy.type`. 레벨 집합과 기본값은 에이전트·모델마다 다르므로 덱이 단계나 기본값을 만들지 않고, 리터럴 `default` 만 생략한다. 다른 세션이나 daemon-global 값을 빌려 오지 않는다 ([#463](https://github.com/puritysb/AgentDeck/issues/463)).
- **NOW card** (observed 세션, Stream Deck·D200H 공통): "지금 무엇을 하는지"를 row 사실로만 보여준다 — 라벨은 진행 중 subagent 수(`2 SUBAGENTS`) 또는 `NOW`, 부제는 idle 에선 공유 `activity`(없으면 `goal`), 처리 중에는 RUNNING 카드가 이미 도구를 말하므로 `goal` 우선, 상세는 `context N%`. row 에 아무 사실이 없으면 카드를 만들지 않고 기존 OBSERVED 카드를 둔다 ([#463](https://github.com/puritysb/AgentDeck/issues/463)).
- **Detail idle**: 실제 상태와 사용자 입력만 제공한다. GO ON / REVIEW / COMMIT / CLEAR 및 자동 추천 문장 전송은 기본 키에서 제거한다. 전달 가능한 세션의 VOICE, Gateway가 제공하는 MODEL/THINKING 설정, 현재 상태를 표시한다. 대기 요청이 없으면 승인·ESC·STOP 키는 실행되지 않는다.
- **OpenClaw 음성 입력**. VOICE를 누른 채 Mac 마이크에 말하고 놓으면 데몬이 전사한 내용을 선택한 Gateway 대화에 보낸다. 전사가 끝나면 첫 답변이 도착하기 전에도 다음 발화를 녹음할 수 있다. [발화별 전송과 답변 재생](voice-setup.md#openclaw-from-a-deck-key)을 참고한다.
- **Claude 음성 경로**. 관찰 중인 Claude에서 `PEER VOICE / inbox first`는 Node 데몬이 Claude 수신함을 먼저 시도한다는 뜻이다. Claude는 녹취를 피어 메시지로 표시한다. `to terminal`은 터미널 입력, Swift 데몬의 `at turn end`는 턴이 끝날 때 전달할 지시를 뜻한다. 예전 데몬은 `may use inbox`로 표시한다.
- **관찰 세션 창 이동(macOS)**. 상태만 보는 세션을 누르면 덱이 상세 화면을 열고 Mac에서 그 세션을 찾는다. 다른 관찰 세션에서는 INFO나 LOCATE를 누른다. iTerm2·Terminal은 TTY가 일치하는 탭을 선택한다. tmux는 외부 클라이언트가 하나일 때 그 탭과 패인을 선택한다. OpenCode 2.x의 TUI 관찰 플러그인은 그 터미널에 현재 열린 세션 ID를 보고한다. 같은 폴더에 TUI가 두 개 있어도 ID가 일치하는 탭을 찾는다. Codex 앱과 OpenCode Desktop 2.4.4 이상은 대화 링크를 지원한다. Claude Desktop은 CLI ID에 대응하는 앱 대화를 찾으면 그 링크를 사용한다. `Claude app only`는 앱만 앞으로 왔다는 뜻이다. Antigravity 데스크톱 대화 기록만 확인된 경우도 앱 단위로 이동한다. `Window unknown`은 대상을 특정하지 못했음을 나타낸다.

- **Detail awaiting**: 실제 parser options 를 아이콘이 붙은 선택 카드로 노출한다. overflow 는 MORE 로 페이지 전환한다.
- **처리 중**. OpenClaw는 BACK 옆 키에 작업 상태를 표시하고 MODEL, GATEWAY, THINKING, VOICE를 위 표의 위치에 유지한다. 중단할 수 있는 작업은 마지막 키에 STOP이 켜진다.
- **목록 자동 복귀**. 선택한 세션이 살아 있고 목록과 상세 양쪽에서 60초 연속 유휴 상태이면 덱이 목록으로 돌아간다. 키 조작, 설정 선택, 녹음·전사, 보류된 음성 메시지, 미응답 요청·선택지, 중단 요청, 리뷰, 대기 중인 지시, 실행 중인 하위 에이전트나 백그라운드 작업이 있으면 시간을 다시 센다. 상세에서 BACK을 누르면 바로 목록을 열 수 있다.

### Stream Deck+

- Keypad UX 는 Stream Deck 과 동일하지만, encoder 가 상세 화면의 보조 조작면이다.
- E1 은 볼륨, E2/E3 는 usage 게이지(기본 Claude/Codex, LCD 탭으로 provider 전환), E4 는 에이전트 런처다.
- Session detail 에 들어가면 keypad 는 "결정 버튼", encoder LCD 는 기존 볼륨·사용량·런처를 유지한다. 선택지 키는 144 단위 캔버스에서 22 단위 글씨와 최대 세 줄을 사용한다. 긴 질문은 대상이 보이는 요약과 말줄임표로 표시하고 전체 내용은 연결된 큰 화면에서 확인한다.

### Ulanzi D200H

- 실물 확인에 사용한 D200H 프로필은 세 줄에 플러그인 키를 5개, 5개, 3개 배치하고 오른쪽 아래 두 칸을 Studio 시계에 쓴다. 목록에서는 사용량 게이지가 마지막 줄의 빈자리를 사용한다.
- D200H는 상태가 바뀌면 먼저 정지 PNG를 표시하고, 처리 중이거나 응답을 기다리는 세션 키에는 Studio가 재생하는 GIF를 보낸다. 세션 키의 크리처는 에이전트를, 링은 상태를 나타낸다. [D200H 애니메이션 검증](../plugin-ulanzi/VERIFY.md#animation)을 참고한다.
- D200H no-session/detail action 텍스트는 native label 에만 맡기지 않고 PNG 에 직접 굽는다. `HUB READY / NO SESSION / AgentDeck`, native controls, STOP/ESC/MORE/BACK 은 모두 icon + baked label 구성을 유지한다.
- 상세 화면은 활성 플러그인 키를 줄 순서로 사용한다. 첫 키는 BACK, 둘째는 INFO, 마지막은 지원하는 상태에서 STOP 또는 ESC다. LOCATE가 가능한 세션은 비활성 STOP/ESC 자리에 LOCATE를 표시할 수 있다. 선택지가 넘칠 때는 마지막 콘텐츠 키가 MORE가 된다.
- 버튼 명령은 선택된 sessionId 를 기준으로 전달한다. 포커스 전환 지연 때문에 다른 세션으로 STOP/option 이 가는 일을 막는다.

## Encoders (4 slots)

| E# | Action | Rotate | Push |
|----|--------|--------|------|
| E1 | Volume | Adjust output volume | Toggle mute |
| E2 | Usage Dial | Cycle view (both/5h/7d/session) | Refresh usage data |
| E3 | Usage Dial 2 | Cycle view (both/5h/7d/session) | Refresh usage data |
| E4 | Launcher | Select agent | Open agent |

E2 and E3 LCD touch-taps cycle through every available provider (Claude, Codex, z.ai,
Antigravity). The dials select independently, so both may show the same provider.
An explicit choice stays on that provider across plugin restarts and temporary usage-data
gaps; its page shows an empty state until data returns. E2 defaults to Claude and a
long touch switches it to automatic mode, which follows current activity and may
select E3's provider. A tap pins E2 to the selected provider again.
Rotation chooses a view within the selected provider; pressing refreshes usage.

**Usage encoders rotate only through the windows the provider actually reports.**
A window's zoom stop exists while that window does, so E3 is `both → 7d → session`
whenever Codex reports the weekly cap alone — which it has since 2026-07-12, when
the 5h rolling window disappeared upstream (permanently, not the transient
post-reset slot flip `normalizeCodexRateLimits` already absorbs). In the `both`
view a lone gauge keeps its half-width geometry rather than stretching across the
full 200px LCD, **stays in its canonical column — 5H left, 7D right — and keeps
printing its own reset countdown**, so a Codex `7D` panel is structurally
identical to the `7D` panel E2 draws beside a live `5H`.

The freed column carries a side card set one type step below the gauge (18px vs
26px), so it reads as context rather than a second instrument. It never restates
the gauge: best-available is the **subscription** behind the quota
(`CHATGPT / PLUS / Renews Aug 6`, preserving a future reported end from Codex's
`auth.json`, otherwise estimating monthly from its old end date with
`resolveChatGptRenewalDate`), then the bare plan
tier, then the window's **absolute** reset instant (`Sat 18:02` — the one fact the
gauge's relative countdown does not carry). Nothing knowable means no card, which
drops the encoder back to the two-panel layout. Providers still reporting both
windows render unchanged.

When the daemon is down, all four LCDs render one 800px OFFLINE banner and a press
opens the AgentDeck app.

## Marketplace submission constraints

**Published 2026-07-28:** version 1.0.2 is live at
[marketplace.elgato.com/product/agentdeck-…](https://marketplace.elgato.com/product/agentdeck-dce3806b-176e-40f2-be7d-e029bec0f464).
The constraints below stay binding for every subsequent revision.

Decided for the 2026-07-19 submission and still binding. The capabilities that were
dropped to get here — the voice dial, the multi-mode utility dial, the project picker —
are in [Retired and Experimental Surfaces](retired-surfaces.md).

- **macOS + Windows.** Session keys and usage dials are platform-neutral. Volume and Launcher dispatch per-platform (`plugin/src/system/`): volume is `osascript` on macOS and a persistent PowerShell CoreAudio coprocess on Windows (N/A face if `Add-Type` is blocked); Windows URLs use `rundll32`, while desktop apps retain exact Start-menu resolution through `Get-StartApps` so a missing app rejects into the Launcher's `|url:` fallback. Browser-tab focus remains a macOS-only nicety — Windows opens a fresh tab. Keep both manifest OS entries covered by `manifest-platform.test.ts`.
- **`SDKVersion: 3` — required, not a choice.** We shipped 2 first on the reading that 3 is merely the opt-in flag for DRM (plugin encryption) rather than an API level. Maker Console refuted that on upload (2026-07-20): it flags 2 with *"Minimum Manifest SDK version must be 3 or later"* and disables Continue, so a `SDKVersion: 2` bundle cannot be submitted at all. DRM is not separately selectable either — the console's second flag reads *"DRM protection is not enabled due to SDK compatibility"*, i.e. DRM follows from the SDK version.

  The original concern is **still open**: DRM is applied server-side after upload, so a local `streamdeck pack` cannot prove the encrypted build still works, and Elgato does not document how encryption treats the custom encoder layout JSON the four encoders load by path. Since 3 is mandatory, the mitigation is the review loop, not the version choice — upload with "publish after review" unselected, download the processed build, and verify the encoders before going live.
- **OS floors:** `mac MinimumVersion: 26.0` matches the Swift daemon deployment
  target (`apple/project.yml`); `windows MinimumVersion: 10` follows Elgato's
  supported manifest form. The tested AgentDeck bridge baseline remains Windows
  11 as documented in [windows.md](windows.md).

## References

- **SDK Docs**: https://docs.elgato.com/streamdeck/sdk
  - [Actions](https://docs.elgato.com/streamdeck/sdk/plugin-guides/actions) · [Keys](https://docs.elgato.com/streamdeck/sdk/plugin-guides/keys) · [Dials & Touch Strip](https://docs.elgato.com/streamdeck/sdk/plugin-guides/dials-touch-strip)
  - [Manifest schema](https://docs.elgato.com/streamdeck/sdk/references/manifest) · [Touch Strip Layout](https://docs.elgato.com/streamdeck/sdk/references/touch-strip-layout) · [WebSocket API](https://docs.elgato.com/streamdeck/sdk/references/websocket-api)
- **Plugin Samples**: https://github.com/elgatosf/streamdeck-plugin-samples (layouts, cat-keys, hello-world, data-sources, lights-out)

## Dot integration key

A configured Dot integration reserves the first AgentDeck list key on every page. Hermes and OpenClaw retain their existing shared assistant rank and user-weight/project ordering behind it. Dot is separate from the session roster and counts; no action UUID or encoder assignment changes. Stopped hosting retains the key with explicit status. Missing/null daemon snapshots or disconnect clear it.

The shared renderer shows the orb, DOT, report/hosting status and provenance wording. The key is read-only and pressing it sends no command. Detail pages are unchanged. Pagination subtracts the reserved key; one/two-key partial layouts omit Dot when necessary to keep sessions/navigation reachable. Ulanzi uses the same renderer and reservation policy through its own layout engine. Source tests pass; installed-plugin and physical-key acceptance remain pending.
