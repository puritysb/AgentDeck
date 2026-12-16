# 2026-12-17 — Session Island idle cost and its missing design spec

A five-second `sample` of the installed app (a Debug build, `AgentDeck.debug.dylib`, at `9bc862672`) with one
working session put the island at about 45 of 1014 main-thread samples, roughly 4%. The aquarium was most of the
app's ~30% CPU. The island's own largest cost was not drawing. It was `CodexUsageFreshness.snapshotAge`, which
allocated two `ISO8601DateFormatter`s per call. `footnote` called it twice for an aged snapshot, once per quota
window, every second from the root `TimelineView` and again on every state push from `observeRoster`. That
function is generated, so the fix is in `scripts/generate-codex-freshness-rules.mjs`: the parse styles are now
built once and `footnote` parses once. Every Swift surface that shows a Codex footnote gets the change.

Three smaller costs went with it. The compact island has no relative time to print, so it now ticks every 5 s
instead of every second. Five seconds is still well inside the roster's 20-second freshness limit. The view reads
`Date()` at paint time instead of the tick's date, because a snapshot received after the last tick otherwise looked
as if it came from the future and failed `isFresh`. `observeRoster` sizes the island from `NotchQuotaSummary(layoutOf:)`,
which skips freshness entirely. The working-state spinner was a 30 fps `TimelineView` that ran for as long as any
agent worked. It is now a static cyan arc, as the island proposal and DESIGN.md §2.7 ("only amber moves") already
required. The awaiting pulse is the 1.1 s `--d-pulse` and no longer redraws a blurred glow every frame.

DESIGN.md had no Session Island entry at all, so its surface colour, per-mode radii, type sizes and springs lived
only in code. The surface was `Color.black`, which §10 forbids. It escaped the native palette ratchet because that
gate's system-colour list had no `black` or `white`. The black is deliberate: anything lighter shows a seam against
the camera housing. It is now `--ui-hardware-black`, documented as the one exception in §5.15. Adding `black|white`
to the ratchet raised its baseline from 572 to 733 literals in other files. That debt was already there and is now
counted; it was not introduced here.

**Rejected: rounding the island's radii and type sizes onto the shared scales.** The radii continue the hardware's
corners, and `NotchContentMetrics` row heights are measured against the current type sizes. The spec records them
instead.
