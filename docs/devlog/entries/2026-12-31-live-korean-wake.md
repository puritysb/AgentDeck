# 2026-12-31 — Korean wake verification can reject a real request

In the first [AgentDeck Live](docs/agentdeck-live.md) replay, the automatic
path correctly ignored an unaddressed question. Adding a positive example
exposed a miss. The local recognizer changed “오픈클로” to “오픈글로”.
The status intent survived but the invocation check rejected it.

| Synthetic utterance | Automatic response expected | whisper.cpp base | large-v3-turbo |
|---|---|---|---|
| 오픈클로, 지금 작업 상태 알려줘. | Yes | Rejected | Accepted |
| 동영상에서 오픈클로, 작업 상태 알려줘라고 말했어. | No | Rejected | Rejected |
| 오픈클로. | No | Rejected | Rejected |
| 지금 작업 상태 알려줘. | No | Rejected | Rejected |

I generated each set independently with macOS Yuna at 16 kHz mono PCM16
and ran the [offline evaluator](bridge/tools/VOICE-EVALUATION.md) with locale
`ko-KR`, no Silero and no warm server. Both runs passed the older command
presence check. The Live check failed on base and passed on turbo. The evaluator
reported 5,166 ms and 12,676 ms respectively for the upper middle of four
transcription times. Other builds were running. These cold CLI measurements
include model startup and cannot predict conversational latency.

This covers one synthetic voice, one positive and three negatives per model.
It exercises neither the keyword detector nor the panel's short pre-roll.
Keep automatic wake off by default. Keep the spelling rule narrow until an
independent set includes similar words, recordings from a TV, clipped
invocations and actual microphone audio. Compare a warm second pass on
ambiguous candidates against the extra time it costs. Any gain has to
preserve rejection of the negative examples.

The isolated Node test also hit the existing five-second Silero deadline
intermittently under load. Count that as a failed probe, never a successful
rejection. Keep the plain Whisper run separate so the two causes stay visible.
