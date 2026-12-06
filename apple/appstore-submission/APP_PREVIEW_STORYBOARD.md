# App Preview capture record

The files in `previews/<platform>/` are **2.0 development candidates prepared locally**.
They have not been uploaded or approved for a Store release. The older September
1.5.0 captures and their delivery record remain in git history and
[the 1.5.0 record](macos-1.5.0.md).

## macOS 2.3.0 previews and web video (prepared 2026-12-06)

Two localized 29.9-second Store previews and a 60-second web video were cut from
actual Mac Studio recordings with the virtual island on an external
display and a simulated MacBook notch in the web introduction (see the [submission README](README.md#macos-230-selected-set-notch-island-and-refreshed-aquarium-prepared-2026-12-06)).
The first submission used callout rings. The replacement previews guide the viewer with
camera moves and captions. They omit version numbers and cut directly between
screens so text stays legible. A 2.1× zoom on the 4096 × 2304 captures keeps at
least 1920 × 1080 source pixels in view. The menu bar remains masked for privacy.

| Preview | Beats |
| --- | --- |
| `01-notch` | Push from the whole Dashboard into the island as session marks appear · expanded island with Codex usage and sessions · question badge on the waiting creature · the island opens by itself with **Needs you** · the panel lists the waiting session first · Work opens on its request, which then resumes · refreshed aquarium · end card |
| `02-aquarium` | Whole Dashboard · pan across the creatures · question badge · session list, then Usage & Services with devices · localized Work captures (wide, compact) · end card |

The web video (`docs/media/current/agentdeck-230-mac.mp4`) uses a take with
`--relay-usage`, so the island shows Claude and Codex rows, and ends with the
existing iPad 3D showcase and desk photographs. A Control Tower shot from that
take was discarded because the activity report showed this Mac's real projects.

The following optional iTerm2 scene is separate from the external-display demo.

## Notch mode for the next macOS release

Use this 12-second opening in the web introduction. It also works as a
standalone community clip. Capture on a MacBook with a built-in notch using the
signed macOS candidate, its built-in daemon and a fictional local Claude Code
session in iTerm2 3.7 or later. Keep **Session island** set to **Automatic** and use the updated local hook to identify the original tab.

| Time | Shot | Caption (EN / KO) |
| --- | --- | --- |
| 00–03 | With another app in front, hold on both sides of the camera: session marks on the left, Claude and Codex usage rows on the right. Let the session start waiting so the island opens by itself with its question. | See when an agent needs you. / 응답을 기다리는 세션을 노치 옆에서 확인하세요. |
| 03–07 | Click either side of the notch. Show the island springing open from the screen’s top edge to reveal both usage cards, the waiting session and its **Go to session** action. | Find the session that’s waiting. / 응답을 기다리는 세션부터 확인하세요. |
| 07–12 | Click **Go to session**. In the same take, widen the framing as the existing iTerm2 tab comes forward. Hold on the matching demo session and its pending prompt. | Go straight back to the iTerm2 tab. / 작업하던 iTerm2 탭으로 바로 돌아가세요. |

Review the muted cut at mobile width. The wait should be legible within three
seconds. Keep the session label visible through the transition so viewers can
follow the same session. Retain the original take and record the build and
iTerm2 version before adding a new media manifest entry.

For the Mac App Store preview, use AgentDeck screen capture of the expanded
panel. Secondary-click the waiting session, choose **View in Dashboard** and
end on the matching session in the Dashboard. The web and community clip can
show the iTerm2 handoff. See
[App Review Guideline 2.3.4](https://developer.apple.com/app-store/review/guidelines/#accurate-metadata).

This is a storyboard for a new capture. The existing preview assets still
contain the previously recorded overviews below.

## November 2, 2026 platform overviews

Frozen app source `4100e0ca` passed the complete local integration gate before
capture; app code is unchanged at the media base `2a1ab86a`. The
[media manifest](../../docs/media/current/manifest.json) owns binary/raw/output
hashes, exact cuts, streams and evidence boundaries.

| Platform | Duration | Native overview before the control journey |
| --- | ---: | --- |
| iPhone | 28.43s | Multiple sessions, then System with reported usage windows |
| iPad | 28.33s | Landscape dashboard with roster, activity timeline and usage |
| macOS | 28.00s | Native dashboard, session context, observed Collaboration Beta and expanded graph |

The mobile previews end with their own real native question → original choice → one-time
permission → resumed result. These are original-speed editorial cuts of full
native frames, aspect-fit to the platform canvas. The earlier complete control
takes remain the feature-detail evidence rather than the whole product introduction.
Native simulator footage is not physical-device verification.

Overview sessions, messages and quota are fictional presentation samples. The
`Local Demo` control workspace and loopback model produce an original OpenCode
question; native UI input selects `Local demo`, reviews `bash: node --test`, and
permits that command once. The real standalone OpenCode SDK executes the harmless
test and returns one passing `demo total` result. No replacement UI or accelerated
playback is used.

This shows a compatible connected controller path. It does not establish that the
Mac app's observation-only OpenCode installer can answer questions, and must not
advertise a Swift-only reply path. Check the eventual submitted build's host/control
combination against the [feature matrix](../../docs/appstore-feature-matrix.md).
The sample quota is not a live account measurement. No CloudKit PoC, remote
approval or guaranteed Watch delivery is shown. Debug capture connections do not
ship in Release builds.

The broader Pages/README introduction is a separate **2 min 24 sec product tour**.
Its fourteen chapters cover sessions/CI, collaboration, usage, real responses,
controller/voice/native settings, evaluation/evidence, e-ink, compact/LED devices
and the terminal. Historical photographs and production-renderer frames are
explicitly labeled there; they are not included in the native-only Store cuts.

Rebuild candidates with `node scripts/assemble-store-product-previews.mjs
<new-capture-diagnostics> <original-control-capture-root>`. The native-only input
list and original-speed cuts are retained in the media manifest. Keep raw takes
outside git under `diagnostics/media-2.0/product-tour-4100e0ca/`.

## Encoding and review

- Original speed, full native frames aspect-fit on each platform's accepted canvas.
- H.264 High Profile Level 4.0, progressive, 30 fps, CBR HRD at 11 Mbps.
- Silent stereo AAC-LC, 44.1 kHz, encoder setting 256 kbps.
- iPhone 886 × 1920; iPad 1600 × 1200; macOS 1920 × 1080; 15–30 seconds.
- Validate actual streams with `apple/scripts/validate-appstore-submission.sh`.
- Choose a poster showing the original choices, then inspect it after Store processing.
- Recheck current Apple requirements, accessibility, localized metadata and submitted
  build parity during release preparation. Local encoding validation is not Store acceptance.

Pages leads with the whole-product tour and retains a labeled phone close-up
as a feature detail, with full phone and Mac control views linked. Store candidate files retain full app
frames. Historical photos and older public recordings remain intact.
