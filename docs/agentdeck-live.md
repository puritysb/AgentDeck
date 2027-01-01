# AgentDeck Live

[Project tracker #977](https://github.com/puritysb/AgentDeck/issues/977) · [Product roadmap](roadmap.md) · Research plan, 2026-12-31

**Help me when I ask, tell me when a decision matters, and otherwise let me work.**
Live extends the ability to observe and control coding agents with conversation,
a camera and coordination across a desk. The project starts with the Mac.
No extra board or provider account should be needed to keep using local voice,
session controls or the dashboard.

## One task, different desks

A developer investigating a blank panel asks, “Which run is waiting for me?”
They select the firmware task, show a photo and ask, “Does this match the board
configuration?” AgentDeck shows the recipient and what will be shared. After
confirmation, the selected agent receives the still once. The developer can
interrupt the spoken answer. A request to change a file stays on a readable
approval surface. A second agent finishing in the meantime need not interrupt.

The following are proposed experiences. Each board contributes only capabilities
it can actually use. Discovery must distinguish unavailable hardware from a
probe that could not tell.

| Setup | How the same task works |
|---|---|
| Mac alone | Start with a local control, speak into the Mac, attach a still if available, and read or hear the answer there. |
| T-Embed CC1101 | Select the session with the encoder. Talk and interrupt on the knob. Use the Mac for a photo or detailed approval. |
| IPS10 | Speak at the panel and inspect the selected project in the Aquarium. Use a Mac photo until panel capture is validated. |
| T-Display S3 Pro | Frame and confirm one still on the camera-equipped unit. The Mac handles conversation. A camera-less unit retains Focus and session controls. |
| Any pair | Combine the knob with the camera for a bench task, the knob with IPS10 for remote control, or the camera with IPS10 for a large preview. |
| All three | Ask on the knob, capture on T-Display and see the result on IPS10. One chosen speaker replies. Losing a device must never reopen a muted microphone. |

Keep push-to-talk and the existing dashboard available while testing a
voice-first knob, a camera-first Pocket and a quieter IPS10 workspace. Compare
completion time, wrong-target actions and preference against the current tasks
before changing defaults. An e-ink receipt is a later option. The NM-EPD-420
[leaves capture disabled](../esp32/boards/board_nm_epd_420.h) pending usable feedback.

## What works today

- **Mac and T-Embed.** The [local transcription path](../bridge/src/device-transcription.ts)
  offers Apple Speech and an explicitly configured local whisper.cpp backend.
  The [knob](../esp32/src/audio/mic_capture.cpp) can send 16 kHz mono PCM16
  during a hold. The [collector](../bridge/src/device-voice.ts) assembles an
  utterance. Continuous turn-taking, echo control and immediate interruption
  still need work.
- **IPS10.** The [panel](../esp32/src/audio/ips10_voice.cpp) buffers speech and
  uploads it after the utterance. A [historical streaming test](../esp32/boards/board_jc8012p4a1c.h)
  lost 89 of 191 frames. [Inbound streaming](../esp32/src/net/ws_client.h)
  also exhausted the hosted radio's receive pool. Recheck on named P4 and C6
  builds before switching transports. One [synthetic Korean request](devlog/entries/2026-09-29-personal-voice-summary-latency.md)
  took about 12.6 seconds from upload acceptance to playback, including 9.108
  seconds waiting for the agent. Measure the delay to a useful answer separately
  from the first sound.
- **Cameras.** The [GC0308 still workflow](devlog/entries/2026-07-27-07-focus-strip-show-and-tell.md)
  reached an agent on real hardware. The [IPS10 probe](wake-word.md#model-and-limits)
  read OV02C10 ID `0x5602`. Capturing an image while display and audio are
  running remains open. Start with an explicit still. Require evidence of
  additional value before considering continuous video.

## Run the Node preview

Build this checkout with `pnpm build`. To exercise the new paths without
changing a running installation, use the [isolated test](../bridge/tools/verify-live.mjs).

```sh
node bridge/tools/verify-live.mjs
node bridge/tools/verify-live.mjs --speech
node bridge/tools/verify-live.mjs --vad
```

The first command starts a temporary loopback daemon on a separate port,
checks its PID, denies a browser request, asks for the current session counts,
stages a synthetic camera upload and replays a pause change. The daemon may
observe running processes, so counts can vary. It deletes the temporary
profile on exit. It needs no provider, connected device or microphone.

The second run also synthesizes a Korean question with the macOS Yuna voice.
Whisper transcribes the same question for a deliberate request and an IPS10
automatic upload. Only the deliberate request should get an answer. The third
run adds the existing five-second Silero speech check. A timeout fails that
run. Set `LIVE_WHISPER_CLI`, `LIVE_WHISPER_MODEL`, `LIVE_VAD_CLI` and
`LIVE_VAD_MODEL` to absolute paths for nonstandard installations. The default
binaries live under `/opt/homebrew/bin` and the models under
`~/.local/share/whisper-cpp` (`ggml-base.bin`, `ggml-silero-v5.1.2.bin`).

### Local controls

Use a Node daemon built from this checkout for live status. The installed
Swift daemon does not implement this preview. The following examples use
the corresponding CLI.

```sh
agentdeck live status
agentdeck live ask "Which sessions are waiting?"
agentdeck live ask "오픈클로, 지금 작업 상태 알려줘" --shadow
agentdeck live ask --mic --speak
agentdeck live ask --pcm < turn.pcm
agentdeck live report --detail
agentdeck live reset mac
```

Press Enter to finish microphone capture on macOS. Audio files for `--wav`
must contain mono 16 kHz signed PCM16 of up to 30 seconds. Raw input to
`--pcm` uses the same format, little-endian, without a WAV header. A CLI
query is a single turn. The local desk answers status, working and waiting
questions in English and Korean. It never approves, types or runs a command.
`--shadow` evaluates an invocation locally without looking up a session.

Optional settings under `voice` in the Node profile take effect at daemon
startup. Both default to off. Check the actual modes with `live status`
before testing, especially on an older installation.

| Setting | What changes when enabled |
|---|---|
| `liveHostPtt` | Route existing host microphone push-to-talk controls to Live. |
| `liveBoards` | Route T-Embed and IPS10 voice turns to Live and hold T-Display Pro photos for review. |

Use `"shadow"` to count voice candidates without forwarding or speaking.
Use `"desk"` for local answers on the requesting speaker. Both modes replace
normal dictation on the selected controls. Remove the setting and restart
through the [daemon lifecycle](daemon.md) to restore the previous route.
A newer Live turn supersedes a pending answer. A follow-up such as “again”
can reuse the previous set of session IDs for 30 seconds if they remain active.

The IPS10 personal channel requires a transcribed “OpenClaw” or “오픈클로”
at the start and a supported question. The firmware may keep only the end
of the keyword. This check can miss real calls and cannot reliably distinguish
a recording from a live speaker. It does not enable wake detection, suppress
firmware cues or prevent the existing board-to-host upload. The silent
on-device evaluation described below remains future work.

### Daily use on a desk with existing controls

Set `voice.liveBoards` and, independently, `voice.liveHostPtt` to
`"daily"` to keep normal manual dictation and photo delivery. The daemon
counts transcribed turns and photo routing outcomes. A routed photo does
not prove that the agent saw it. Existing dictation logs and photo retention
still apply. The separate Live history contains measurements only.

For the IPS10 personal channel, daily mode defaults to silent evaluation on
the host. Set `voice.liveWake` to `"desk"` for local read-only answers.
`voice.liveWakeTranscription` optionally supplies separate local transcription
settings for automatic turns. To fail closed on an older Node build that
would otherwise forward a wake to the personal gateway, reserve
`voice.openclawSessionKey` as `"live:read-only"`. The legacy session validator
rejects this value. Turn wake off before removing this guard or switching to
a different daemon.

`agentdeck live wake status` reads fresh telemetry from one identified USB
panel. The explicit `on` and `off` commands change its persisted microphone
setting and wait for the board to report it. Reconnecting does not turn
the microphone back on. The panel still plays its own listening tone.
Use `agentdeck live status` for board observations. The counts in
`live-presence.json` cover at most 14 days of five-minute windows and combine
USB and WiFi sightings. They measure presence, not listening hours.

Set `voice.liveReviewUrl` to the warm local whisper.cpp worker, for example
`http://127.0.0.1:19121/inference`. Clear questions and unrelated speech
skip the second pass. A similar invocation such as “오픈글로” needs a full
invocation and matching status intent on review. The panel retains only
250 ms before a trigger. For a clipped invocation, a new serial detection
can qualify a short request such as “지금 작업 상태 알려줘”. Both local passes
must recognize a direct status request. Each detection is consumed once.
Disagreement, failure and confirmation are reported separately under
`wake.secondPass`. A failure never authorizes an agent action or a cloud call.

### What the feedback changes

The [local report](../bridge/src/live/evidence.ts) keeps the latest 128
outcomes per source in `live-<source>.json`. Each record contains an outcome,
elapsed milliseconds, an automatic-channel flag when applicable and, for eligible
holds, the longest internal pause. The IPS10 report breaks out automatic turns
under `wake` so a manual call cannot inflate that count. The history omits
media, transcripts, device and session identifiers. An answer means that
the desk produced text. It does not prove playback or user satisfaction.
Rejections alone cannot establish a false alarm rate.

After 16 eligible holds the [endpoint selector](../bridge/src/live/endpoint.ts)
reserves the latest four for validation. It proposes the shortest candidate
with 160 ms of margin on earlier pauses. A cut on a held-out example vetoes
a shorter wait. If 1,200 ms would also cut through speech, the selector tries
a longer wait up to 2,200 ms. Inspect `selectedCuts` for remaining misses.
Each new Mac `--pcm` turn reads the resulting policy. Completed Mac microphone
and host button releases can teach it. Automatically ended input cannot.
T-Embed results are advisory until the firmware can consume them. The host
loop leaves the wake model, provider choice, permissions and sharing
settings untouched. IPS10 learns its own classifier locally.

### Learning before the IPS10 chime

The [IPS10 detector](../esp32/src/audio/wake_gate.h) makes a decision before
it starts recording a turn or playing the cue. It keeps the original model
and starts with five consecutive scores of at least 128, one every 20 ms.
After each episode the panel compares two candidate rules against up to
32 recent observations. It needs at least 12 observations and reserves the
latest four for validation. Neither rule needs manual labels.

- **Possible false alarm.** The panel heard no follow-up speech and observed
  no retry for 12 seconds after the acoustic timeout. A weak crossing has a
  mean below 224 at the first five-frame crossing. The panel can hold such a crossing if at least
  three weak calls ended quietly and three strong calls got answers in the
  earlier group, with at least one of each in validation. A confirmed weak
  call or an ambiguous weak activation blocks promotion. The panel waits for 160 ms
  below threshold before considering another crossing. A second baseline
  crossing in the retry window can pass even if the speaker is quiet.
- **Possible miss.** A new call 1.2 to 10 seconds after a held crossing
  gets a local status answer. After a dip the new call must also be strong. The panel checks the request
  generation and accepts only a matching Live response within 30 seconds
  of upload submission. It counts the pair once. A confirmed retry after
  a held weak crossing immediately disables the stricter rule.
- **Recovering a brief dip.** Five scores of at least 194 surround a single
  internal score of 93 in six frames. The quantized model jumps directly
  from 93 to 128. At least three such near misses
  in the earlier group and two in validation must lead to confirmed retries.
  Any unexplained dip in the window vetoes promotion. Once enabled, a dip
  can start the usual local check. A failed, cancelled, silent or timed-out
  recovery restores the five-consecutive-score requirement.

Manual presses, playback, disconnection and uncorrelated results cannot
confirm a retry. The panel never uploads a shadow observation. A quiet
ending may be an abandoned request and a retry may be unrelated. These two rules miss words with no qualifying score pattern. The separate
observer below can find some of them. These counts
cannot establish the true false alarm rate or recall.

Serial diagnostics under `[WakeGate]` show cumulative outcomes since boot
or mute and the current `guard` and `rescue` flags. `held` and `rescued`
count decisions, regardless of subsequent recognition. The separate `faint`
counter records a strong, confirmed retry after three scores between 93
and 128 with a peak of 128. The panel keeps this count in RAM only. It
cannot open a turn or change either rule. A guard or rescue
expires after 24 hours without a matching Live answer. The device periodically
saves up to 64 bytes of score categories and outcomes in local flash.
Recent unsaved events can be lost on power loss. Reboot requires a new
confirmed answer before either rule can return. Turning wake off clears
the panel history. The CLI history reset below affects the Mac only.

### Finding calls with no primary score

When wake listening is enabled, the IPS10 also runs an independent
[causal convolutional network](../esp32/src/audio/wake_observer.h) on the
same frontend frames. It receives no primary scores. Both models share
microphone coverage, warmup, playback suppression and connectivity limits.
Neither can identify a call that both models missed.

1. A strong observer crossing can start a silent trial even if every
   primary score is zero. No trial audio is stored or sent for review.
   A strong primary call 1.2 to under 10 seconds later must receive a
   matching local status answer within 30 seconds. An earlier crossing
   is treated as the same word. Interruptions cancel the association.
2. The [local classifier](../esp32/src/audio/wake_student.h) pools the
   original model's 37 × 64 hidden activations into 256 features. Three
   corroborated retries and 12 background examples fit a linear classifier
   from the difference between the two class means. Background samples
   are spaced at least 20 seconds apart. A low observer score with no
   trigger in the next 1.5 seconds supplies weak negative evidence.
3. After fitting, the weights freeze. Two new corroborated retries and
   12 new background examples must all classify correctly. A proposed
   chime for an unexplained observer event vetoes the trial. Neither
   repeated speech nor silence proves user intent.
4. After promotion, **both** the observer and the learned classifier must
   agree to add a call. The normal cue, pre-roll, local Mac verification
   and status-only response rules apply. An added call never trains
   itself. A failed, silent, cancelled or timed-out addition restores
   the original gate. The learned path also expires after 24 hours
   without a corroborated retry or successful added call.

The observer, class means and transient features use at most 8 KiB of
PSRAM. The panel can keep one 260-byte classifier in flash alongside
the original 64-byte history. A restart requires prospective validation
again. Turning wake off clears both. The `[WakeLearn]` diagnostic counts
observer events, corroborated retries, fits, rejections, promotions,
extra calls and rollbacks. Its `active` flag reports permission to add
calls. The read-only `mic_test` diagnostic also reports whether the
observer is running. See [offline replay](wake-word.md#observer-replay).

### Hourly checks in daily mode

The Node daemon runs a [local replay](../bridge/src/live/loop.ts) on startup
and every hour while either daily mode is active. After sleep it checks on
the next device poll. No external scheduler or provider key is needed.
Inspect `adaptation` in `agentdeck live status`. The last replay shows Mac
and T-Embed pause estimates, camera routing counts, review outcomes and the
reason for the IPS10 decision. `activeReviewMs` shows the current limit.
An unavailable replay means the history could not be read safely.

The IPS10 records the duration and deadline of each attempted local second
pass. Older records without those fields cannot train the policy. The daemon
sets aside the last four timed reviews and requires at least 12 earlier
completed reviews. Both groups must include a confirmed request. A three-
or four-second limit must leave at least 500 ms of headroom for every
completed review, including disagreements. It must also have shortened a
previous failed wait at the default five-second limit in the earlier group.
Any failure in the last four vetoes the change. `replaySavedMs` estimates
the total wait avoided on those historical failures. It cannot predict how
often a future reply will arrive late.

If a shorter wait fails, the next ambiguous call uses five seconds again.
The daemon requires 16 more timed reviews before it can retry a shorter wait.
`agentdeck live reset ips_10` removes the evidence and restores the default
for the next call. The previous aggregate snapshot expires at the next check.
Restarts recompute the decision from the same bounded history. Repeated
checks add no samples. Neither the invocation rules nor the agreement
requirement can change through replay.

### Explicit provider sessions

`live connect openai` and `live connect gemini` use the host environment's
`OPENAI_API_KEY` and `GEMINI_API_KEY` respectively. They start a billable
WebSocket session only on an explicit call. Verify account access and budget
first. Each session lasts at most 30 seconds by default, configurable from
1 to 120 seconds with `--seconds`. This limits streaming time, not charges.
Ctrl-C stops the stream. There is no retry or automatic provider fallback.

```sh
agentdeck live connect openai --seconds 15 --wav question.wav > reply-16k.pcm
agentdeck live connect gemini --seconds 15 --wav question.wav > reply-24k.pcm
```

Raw stdin supports a continuous PCM source. Redirect stdout to a PCM player
or private file. The player owns buffered playback. Only `--share-status`
adds aggregate counts at connection time. Providers have no agent tools.
A socket test against a local peer cannot prove account access or audio quality.

With `liveBoards` enabled, use `agentdeck live photo` to inspect the latest
local file, ID and target. Check the image locally before adding
`--photo <id> --target <session>` to a Gemini connection. A matching live
target, the same file digest, a JPEG up to 1 MiB and a single-use grant within
60 seconds are required. The grant is consumed before connecting, even if
setup fails. The recipient is Gemini. The pinned coding session receives
nothing. Expiry leaves the file under the existing device photo retention
policy. There is no video stream.

## Architecture and the OpenAI SDK

Start with a Node daemon experiment on macOS. The daemon already knows paired
devices and agent sessions. It can mediate a live conversation without putting
a provider key on every board. Document native app availability separately in
the [feature matrix](appstore-feature-matrix.md) before any Apple implementation.

| Boundary | Responsibility |
|---|---|
| Device | Capture and playback, local mute, bounded buffers, hardware controls, capture indicators and capability reports. |
| AgentDeck daemon | Decide when to engage, select one input and output, pin the target, bind attachments to turns, enforce permissions, route results and discard stale work. |
| Provider adapter | Negotiate media and session lifecycle, normalize interruptions, report usage and translate delegation events. Declare unsupported features explicitly. |
| Evaluation | Replay the same task offline, compare providers and hardware, and attribute failures to the stage that caused them. |

For [OpenAI Live over WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets?api=live),
16 kHz mono PCM16 works in both directions. The adapter must still pace and
frame audio and own the playback queue. OpenAI recommends WebRTC for audio.
Measure both paths if network behavior warrants it. With
[client delegation](https://developers.openai.com/api/docs/guides/live-delegation?delegation-mode=client),
the daemon must assemble the request from the conversation and current task.
A delegation event carries metadata. Partial transcripts cannot authorize an
action. Compare [Gemini Live](https://aistudio.google.com/docs/live-api) with
the same tasks, recording differences in sample rates, turn boundaries, tools
and language performance. Never switch providers without user consent.

### When to use openai-live-esp32

[OpenAI's experimental SDK](https://github.com/openai/openai-live-esp32)
separates a portable C protocol core, an ESP-IDF adapter and a WebRTC transport.
Its [audio callbacks](https://github.com/openai/openai-live-esp32/blob/main/docs/core.md)
use 24 kHz PCM16. Its device examples do not establish compatibility with
our PlatformIO Arduino builds or the IPS10 P4/C6 pair.

1. **With a daemon**, keep the board on the AgentDeck link. This removes the
   need to embed OpenAI's SDK on that board. The host still needs a Live
   provider adapter. Preserve local operation when Live is off.
2. **Without a daemon**, a standalone voice device may benefit from direct
   WebRTC. Start with a supported upstream example pinned to a revision.
   Check [credential handling](https://github.com/openai/openai-live-esp32/blob/main/SECURITY.md),
   dependency licenses, memory, power and recovery before any distribution.
   Direct voice alone confers no access to local coding sessions.
3. **For reusable components**, first extract the smallest piece with two real
   consumers. Candidates include jitter tests, audio telemetry, activation
   replay and device handoff. Give each an interface, maintainer, test fixture
   and compatibility statement. Contribute portable fixes upstream when useful.
4. **For a replacement**, name the layer and the unmet need first. Compare the
   same hardware, network and task against a pinned upstream baseline. Include
   reconnects, mute and close, audio loss, security updates and maintenance cost.
   Keep an adapter unless a repeatable advantage justifies taking ownership of
   that layer. A daemon client cannot substitute for standalone WebRTC.

## When to listen and when to speak

The current [IPS10 detector](../esp32/src/audio/wake_word.cpp) requires five
consecutive 20 ms scores of at least 128 after warm-up. A hit currently starts
capture and feedback. The [speech test](devlog/entries/2026-09-24-ips10-voice-evaluation-pipeline.md)
reduced false command acceptance from 4/5 to 0/5 negative samples with a local
speech-presence check while retaining all seven positives. That small test
does not measure accidental wakes per hour or distinguish a TV from a person
addressing the desk.

1. Keep automatic wake opt-in. First evaluate candidates silently in a local
   shadow mode with no cue, upload or command. Preserve a bounded pre-roll so
   the start of a request survives verification. Discard rejected audio.
2. Compare local speech presence and a second check for speech addressed to
   the device. A manual control can skip keyword detection. Neither path
   bypasses cloud consent. For ambiguous calls, stay local and let the user
   confirm. Record even subtle unsolicited visual cues as activations.
3. After activation, show the active microphone, provider and stop control.
   Allow follow-ups until explicit stop or idle expiry. Stop local capture
   and forwarding immediately on mute. Close the provider session when done.
   Treat model standby as connected time, with possible audio transfer and cost.
4. Separate stopping speech from cancelling an agent run. Match each response
   to its conversation, turn, selected session and acknowledged run. On lost
   ownership or uncertain delivery, surface the uncertainty and prevent replay.
   Treat transcripts, images and model output as untrusted input. Retain explicit
   approval controls for consequential actions.
5. During focus or another conversation, defer routine news. Show a waiting
   decision once, coalesce duplicates and speak only under the chosen alert
   policy. A creature can signal listening while the actual agent state remains
   visible. Never infer success from the spoken acknowledgment.

## Phases and decisions

The windows below are rough planning estimates from project start and overlap.
Follow the linked issues for dependencies and progress. A phase can end with a
documented decision to revise or stop.

| Phase | Window | Evidence needed for the next decision |
|---|---|---|
| [0 · Baseline](https://github.com/puritysb/AgentDeck/issues/978) | Weeks 1–2 | Specify ownership, privacy and cost limits. Reproduce local behavior without external calls or dispatch. |
| [1 · Mac](https://github.com/puritysb/AgentDeck/issues/979) | Month 1 | Compare OpenAI and Gemini on read-only Korean and English follow-ups. Verify local fallback. |
| [2 · Voice](https://github.com/puritysb/AgentDeck/issues/980) | Months 1–2 | Measure IPS10 wake candidates independently of T-Embed controls. Decide whether hands-free use is ready. |
| [3 · Vision](https://github.com/puritysb/AgentDeck/issues/981) | Months 2–3 | Send one approved still to the intended turn. Measure whether it helps solve the task. |
| [4 · IPS10](https://github.com/puritysb/AgentDeck/issues/982) | Months 3–5 | Test streaming, echo, actual camera frames, resource contention and when to interrupt. Preserve working fallbacks. |
| [5 · Coordination](https://github.com/puritysb/AgentDeck/issues/983) | Months 5–8 | Demonstrate one conversation through device changes, failure and recovery. Run a 24-hour soak. |
| [6 · Reproduction and adoption](https://github.com/puritysb/AgentDeck/issues/984) | Months 8–12 | Reproduce on another setup. Decide what to maintain, contribute upstream, package or retire. |

## How to judge progress

Extend the [offline voice evaluation](../bridge/tools/VOICE-EVALUATION.md).
Label synthetic playback, acoustic captures and consenting human participants
separately. Include Korean and English, near and far speech, quiet and noisy
rooms, wake-only utterances, similar words, TV, keyboard, self-playback and
overlapping speakers. Separate calibration from evaluation. Record board and
firmware revisions, language, provider model, network conditions, sample sizes,
listening hours, errors, cold and warm runs, median and p95. Keep private
recordings, project data, credentials and billing details out of public reports.

| Measure | Initial research target or reporting rule |
|---|---|
| False detection | Count internal candidates per listening hour, even when suppressed. |
| False activation | Fewer than one unsolicited visible or audible response per eight listening hours. Report intentional calls detected / attempted alongside it, targeting at least 95%. |
| False transmission | Zero unintended external media transfers in test cases. Verify at the network boundary, including mute, cancellation and disabled Live. |
| False execution | Zero unauthorized, duplicate or wrong-session actions in the evaluated scenarios. Report ambiguous deliveries separately. |
| Response | For simple status questions, target a median of 1.5 seconds or less from end of speech to first audible reply. Also time the first correct task-specific answer. |
| Interruption | Target at most 300 ms from user interruption to audible stop. Report physical playback separately from server events. |
| Reliability | One audible reply across three devices. Target 24 hours without resets, report audio gaps, DMA starvation, allocation failures and power. Extend to 72 hours before broader claims. |
| Economics | No provider traffic or Live charges when disabled. Report active, idle, model and tool costs per completed task, including retries and failures, before credits. |

These are targets. Zero observed failures needs a denominator and does not
guarantee zero risk. Stop an experiment on unintended transmission or execution,
isolate the cause and add a replay case before resuming.

## What would make this worth maintaining?

Compare the same bench task with today's dashboard and manual photo workflow.
Track repeat use, setup time, time saved, unnecessary interruptions and whether
users can finish with no extra hardware. Test whether a second developer can
reproduce the result from a clean checkout with synthetic fixtures.

Use capped research credits where eligible. Price each task without subsidies
using current [OpenAI](https://developers.openai.com/api/docs/pricing) and
[Gemini](https://ai.google.dev/gemini-api/docs/pricing) terms. Keep local use
independent of subscriptions. Test demand for optional provider connections,
validated board kits, integration support and evaluation tools before committing
to paid offerings or manufacturing.

Publish methods, failures and working examples with comparable measurements.
A reproducible fix that another ESP32 project can adopt is evidence of impact.
Review the component and product decisions at each phase, even if a provider
adds a feature we previously expected to build.
