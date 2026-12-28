---
id: spec.streamdeck-layout
title: Stream Deck+ Layout
description: The current session-per-button keypad, the four encoder assignments, and the immutable action UUID mapping.
category: Specs
locale: en
canonical: true
status: stable
owner: Plugin maintainers
reviewed: 2026-12-28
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

덱에서 세션을 누르면 상세 화면이 열린다. 현재 상태에서 쓸 수 있는 명령을 선택하고 **BACK**으로 목록에 돌아온다. 개인 에이전트에는 **AGENT** 표시가 붙는다. 연결한 서비스에 따라 키를 누르면 대화가 열리거나 미리 지정한 작업이 실행된다.

| 개인 에이전트 | 덱에서 할 수 있는 일 | 모델 선택 |
|---|---|---|
| [OpenClaw](#openclaw-on-three-decks) | 선택한 대화에 음성으로 지시하고 지원되는 작업을 중지한다. | Gateway가 제공하는 **MODEL**과 **THINKING**을 사용한다. |
| [Hermes](hermes-agent.md#openclaw-and-hermes-have-different-observation-contracts) | 대화의 상태를 확인한다. 입력 요청을 지원하는 수신기에서는 대기 상태도 보인다. 응답은 원래 대화에서 입력한다. | Hermes에서 선택한다. |
| [Gemini와 Claude Duet](#linked-tabs-and-copilot-cli) | 짧게 누르면 연결한 탭이 열린다. 응답 중이 아닐 때 **HOLD TO WRITE** 키를 0.6초 이상 누르면 Chrome에서 메시지를 작성하고 전송을 확인할 수 있다. | 원래 탭의 설정을 유지한다. |
| [Dot](#dot-integration-key) | Mac에서 기본 Dot을 열거나 설정한 작업을 실행한다. | ChatGPT의 설정을 유지한다. |
| [Muse와 Pickle](#agent-connector-preview-for-macos) | Mac에서 앱을 열거나 저장한 작업을 실행한다. | 각 앱의 설정을 유지한다. |

탭 작성은 누르기와 떼기를 모두 감지하는 키에서 지원한다. Mac Dashboard에서는 같은 대화 옆의 연필을 누른다. 모바일과 전자종이 화면은 탭의 상태를 표시한다. **Turn ended**는 브라우저에서 응답 표시가 사라졌다는 뜻이다. 실제 작업 결과는 원래 대화에서 확인한다.

### Stream Deck / Keypad-only

- 목록의 아이콘과 상태 링으로 작업 중인 에이전트를 찾는다. 같은 서비스에 여러 탭을 연결하면 상태 옆의 짧은 코드로 구분한다.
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

On macOS 26 or newer, turn on **Show in menu bar** for your primary dot in ChatGPT. Check **Settings → Keyboard shortcuts → Dots → Open your dot**. In either plugin’s property inspector, enable the Dot launcher, match the shortcut and save. These settings apply to the Stream Deck and Ulanzi plugins on this Mac. See [OpenAI’s menu bar instructions](https://learn.chatgpt.com/docs/dots/channels).

The launcher is off by default. The first available list key works even when the daemon is offline. Sparse layouts keep sessions and navigation reachable. Detail pages keep their controls. On Stream Deck + the E4 Dot entry always opens the panel without sending a task.

Choose a **Tap** action and press **Save**. Only a physical tap on the Dot key or a Studio run event triggers the saved action. Keep ChatGPT running, enable Accessibility for the deck app and leave the Dot conversation open until a result appears. F13 is a dedicated alternative to Command-period, which can cancel an operation in the foreground app if the shortcut is misconfigured.

| Tap action | Idle label | What one tap does |
|---|---|---|
| Open only | OPEN | Send the selected shortcut. |
| Run calculation test | TEST | Ask the primary dot to calculate 37 + 48 + 26. Check its reply for the new request ID and 111. |
| Send saved task | RUN TASK | Send the saved task and look for the request ID in the final completion line. |

When ChatGPT omits the Dot title from Accessibility, run **TEST** first. Check that the visible conversation is your primary Dot before selecting **Confirm Dot and test** in the Mac dialog. After a correct reply, the plugins remember the request ID locally and look for that completion line in the conversation before sending the next task. The ID updates on success. If the line scrolls out of the accessible history, repeat **TEST**. Turning off the launcher or changing the shortcut clears this association.

Use a single line of up to 500 characters. The saved task is stored as plain text in the local Mac settings file. Avoid secrets. The plugins use macOS Accessibility to identify the Dot composer, write the request and submit it. When the editor exposes its hint as the value, the plugins insert at the caret and check the complete request. They wait up to 1.8 seconds for each text event and can fill in a missing suffix once if the text is still an exact, stable prefix. If **TEST** stopped during typing with **INPUT**, the next tap on the same device within an hour can finish the unsent calculation. Settings must be unchanged and any remaining text must match the beginning of the request, including its full ID. If the ID is missing or text differs, the plugin leaves the draft alone. For a multiline editor, the plugins direct a single Return to the ChatGPT process after verifying focus and the exact text. A disabled or ambiguous Send button blocks submission. They do not use the clipboard or send global Return. At submission, a missing Accessibility reading can be checked again for up to one second. An unrelated draft, ambiguous target or lost focus stops submission.

If **RUN TASK** stops at **FOCUS** after verifying the entire message but before attempting submission, leave the draft intact. The next short tap on that same deck within one hour can send it once if the settings are unchanged. The plugin checks the Dot conversation, the complete draft and request ID, and any visible prior submission or reply. It never fills in a missing portion of a saved task. This depends on ChatGPT’s accessible UI and can break when the app changes.

**Follow up without repeating a task.** Tap **ANSWERED** during its three-second display to open your primary Dot. After **RUN TASK** returns, hold it for at least 600 ms and release to open the same chat. Type your next request there. Neither gesture sends the saved task. A short press on **RUN TASK** sends it again. Both decks capture the action, settings revision and request at key-down. A result expiring before release cannot turn the press into a submission.

The two plugins share a lock and show the same status. Presses during **OPENING** and **WAITING** are ignored. **OPENING** indicates an attempt. **WAITING** means a submission was attempted or a previous result is being checked. It does not prove delivery. **ANSWERED** means the expected completion line appeared. **BLOCKED** means the dot reported a blocker. This checks a reply, not the quality or effects of its work. **TIMEOUT** after three minutes or **UNKNOWN** means the outcome could not be confirmed. Check the conversation before deciding to send again. After the composer clears, the plugins look for the exact reply in the current, original and main ChatGPT windows. If a launched **TEST** loses sight of the Dot conversation or request for several checks, the plugin can use the same shortcut once to reveal the reply. This requires the original ChatGPT window in front, an empty focused editor and a pause in typing and clicking. A still-pending request can switch to a fresh read-only process after 12 seconds. It keeps the original three-minute deadline. They never resend automatically. After a submission with an uncertain outcome, either deck can check the original request. A short press on **UNKNOWN** or **TIMEOUT** reads the previous reply without submitting anything. To abandon that check, hold the key and confirm the request ID on the Mac. Clearing the local warning does not cancel an external task. A new task requires a separate press. Each host retains the latest status, timestamp, process ID and request ID in its local runtime file. Each host also keeps the five most recent final results and step timestamps locally. Neither file contains conversation text.

Choose **More actions** in the property inspector to open the menu in any mode. Holding **OPEN** or **TEST** for at least 600 ms also opens this menu. On versions of Ulanzi Studio that only deliver a run event, pressing an unconfirmed key offers **Check reply** or **Stop checking…** on the Mac. Stopping still requires confirmation for that request.

- **Open primary dot** opens the panel without sending. **Run calculation test** and **Run saved task** start their respective one-shot actions.
- **Ask about a session** lets you review the project, agent, state and elapsed time. Confirm to send those fields to the primary dot.
- **Share front window via Appshots** requires assigning F14 under ChatGPT’s Appshots settings and enabling the option here. Check the window and destination before confirming. The destination can be a different chat. AgentDeck checks the front app process again before sending F14. It cannot detect a window change inside the same app. See [Appshots](https://learn.chatgpt.com/docs/appshots).

With the optional CLI, use `agentdeck dot panel launcher --shortcut F13`. Disable with `agentdeck dot panel off`. Each mode command replaces the options. Read them with `agentdeck dot panel`. Run `agentdeck dot panel-check` for a non-posting check in the terminal’s permission context and `agentdeck dot open` to try the shortcut.

For an IPS10 connected by USB to the Node daemon, use `agentdeck dot panel launcher --shortcut F13 --usb`. Add `--appshots` to keep the Stream Deck window action enabled. Tap the Dot seat in the IPS10 workspace. Only a freshly identified USB IPS10 can request the fixed F13 action. Wireless peers cannot trigger it. The daemon has its own macOS input permissions. Turning off USB removes the shortcut capability while any existing read-only report remains available.


## Agent Connector preview for macOS

In a session key’s settings, choose **Open only** or **Send saved task** for Muse or Pickle, then select **Save agents**. Both are off by default. Stream Deck and Ulanzi Studio share the settings on this Mac. Enabled keys follow Dot on the session list when space permits. The plugins read the portrait from the verified local app bundle when available. A missing portrait leaves the label and action intact. They also work while the daemon is offline.

Install the official app in Applications and sign in. Open the conversation with your own AI assistant. **Check apps** checks the installation and chat without sending anything. **Run Muse task** and **Run Pickle task** send the saved task from the settings panel. The receipt records whether a physical key or the settings panel started the request.

Tap **RUN TASK** to send the saved task. When the plugin recognizes the primary chat or finds the last confirmed reply, it sends automatically. Otherwise it asks you to verify the destination. Cancel in a group or contact chat. Keep the conversation visible. Hold **RUN TASK** for 600 ms or tap **ANSWERED** within three seconds to open the app without starting a new task.

The plugin uses macOS Accessibility. It checks the app signature, a single chat field, an empty draft, and the exact text before pressing Send. **ANSWERED** means the field cleared and a matching success line appeared. It does not independently verify external work. **UNKNOWN** keeps the original request ID. Tap to check again without sending. Changing settings for one app preserves the other app’s pending request. Hold the key and confirm on the Mac to clear an uncertain result. Check the original conversation first. A press that spans a configuration change cannot submit the new task. If the app or chat layout is unsupported, use **Open only**.

Tasks are stored in plain text in the local AgentDeck data directory. Avoid secrets. Only the saved task and reporting instructions are sent to the selected app. The plugins keep five local receipts per agent with timestamps and IDs. They do not store the reply text.

## Linked tabs and Copilot CLI

[Connect a Chrome tab or Copilot CLI hook](cli.md#external-tasks). Each source is optional. Personal agents carry the **AGENT** label. A Claude Duet tab and a Claude Code session have separate controls. The **CLI** label identifies a Copilot CLI observation.

Tap a Gemini or Claude Duet key to bring the same tab forward. The key shows a code only when you link multiple conversations with the same service. Match the code to the extension badge. If two codes have the same four characters, check the full label in the extension tooltip. If you switch tabs or windows during the check, your selection takes priority.

**HOLD TO WRITE** means that a hold of at least 600 ms opens an empty editor in Chrome. This also works when a second tab’s code occupies the hint line. Enter a single message and choose **Send** in that window. Pressing a key alone cannot send a message. A host that supplies only a run event can bring the tab forward. Use the Dashboard pencil for the editor. While a turn is running, only tab return is available. **Turn ended** means the visible generation or typing signal has stopped. Check the conversation for the outcome.

**READ ONLY** keys show status. For a Copilot **Input request**, answer in the original terminal. These keys cannot grant approvals.

Stream Deck and the LCD keys on Ulanzi D200H and D200X reserve space for sessions and paging. If the grid is full, some external tasks may be hidden. Each Stream Deck remembers its own page. When a tab disconnects, the page adjusts to the available keys.
