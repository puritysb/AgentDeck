# 2026-12-12 — An OpenClaw approval had no way to be answered

The daemon was right and every dashboard was wrong. A live capture of the `openclaw-gateway` row carried
`options`, `question` and `liveAnswerable: true`, while the Mac and Android dashboards offered no buttons: both
read a row's own options only when `controlMode` was `observed`, and this row is `managed`. The fallback
borrowed the focused session's prompt, and the Gateway is never the focused PTY. The Mac island never had buttons.

The same approval had been hidden while still live. AgentDeck closed one at 00:09 as "turn ended" because a chat
`final` from another run on the same link arrived; the Gateway kept it pending until its timeout denied it at 00:37.
Both daemons now ask `exec.approval.list` at that moment instead of assuming.

**Rejected: replacing `question` with a friendly sentence.** `question` is what a press echoes back so the daemon
can drop an answer aimed at a superseded prompt. Two commands can share one sentence, so matching on it could
approve the wrong command. The headline is the separate, display-only `questionSummary`.

**Trap:** `openclaw gateway call exec.approval.list` printed `[]` while an approval was pending. The list is
filtered by what the calling client may see, so an empty answer from the CLI is not evidence of absence.
