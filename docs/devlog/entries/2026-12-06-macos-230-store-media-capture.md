# 2026-12-06 — Capturing the macOS 2.3.0 notch and aquarium media

### A dev build's Control Tower shows this Mac's real activity

The web take ran the Debug app against the loopback demo feed with `--relay-usage`. A click meant for the island's waiting row opened the Control Tower instead, after the waiting state had ended and the rows had reordered. Its activity report ("32 completed", "Recently completed") did not come from the demo feed. It came from the app's own store on this Mac and named real projects and task titles. That segment was cut from every output. Before reusing a frame, check every panel a click can open against the feed's fictional data, not only the Dashboard.

### A click can land after the state it targets has passed

The demo cycle holds Sample Workspace in `awaiting_permission` from 18.0 s to 21.5 s. A click at 21.6 s reached the reordered panel and opened OpenClaw in Work, so the "Go straight to the request" caption described the wrong session. The retake clicks the island at 19.2 s and the row at 20.4 s. Work then shows the ATTENTION request and, a second later, the same session resuming. Schedule clicks against the phase table in `scripts/appstore-demo-orchestrator.mjs` with at least a second of margin. Then check the selected session in the resulting frame, not only that a view opened.

### Capture geometry on this desk

The main display is a 5K panel at 2560×1440 points. `screencapture -v` records it at 4096×2304, while stills come out at 5120×2880. The compositor works in normalized coordinates for that reason. The 30-point menu bar is 0.0215 of the height. The island, its notice and the expanded panel stay within x 0.40–0.60. The blur mask keeps that band and blurs the rest of the menu bar, which showed other apps' status items and the clock. The Mac Studio has no notch. `AGENTDECK_NOTCH_SIMULATE=1` places the island where a built-in notch would be. The frames therefore still need the MacBook check in RELEASING.md.

### Render time

Each 29.9-second Store preview is rendered frame by frame in PIL (crop, Lanczos resize, frosted caption plate, callouts) and encoded at 11 Mbps CBR. It took about 95 s on an idle M1 Max and 4–5 min at load average 36 from other processes.
