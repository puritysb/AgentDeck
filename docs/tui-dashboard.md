---
id: spec.tui-dashboard
title: TUI Dashboard
description: The terminal dashboard surface — reef rendering, agent behaviour, frame output, and adaptive layout breakpoints.
category: Specs
locale: en
canonical: true
status: stable
owner: Bridge maintainers
reviewed: 2026-12-06
revision: 2026-12-06
source_of_truth: docs/tui-dashboard.md
validators: [pnpm test]
---
# TUI Dashboard

`agentdeck dashboard` — zero-dependency TUI monitoring via raw ANSI escape codes. WS client connects to running Daemon via `findDaemonPort()` (`daemon.json` → `sessions.json` fallback).

## Files (`bridge/src/tui/`)

- `ansi.ts` — ANSI helpers
- `gauge.ts` — Unicode block gauge
- `screen.ts` — alternate buffer, raw stdin
- `reef-canvas.ts` — the aquarium framebuffer: two truecolor pixels per cell (`▀`), one glyph layer, body ownership
- `terrarium.ts` — reef simulation and scene (water, light, plants, sand, shoal, agents)
- `frame-diff.ts` — cell-level frame differ with synchronized output
- `renderer.ts` — adaptive layout
- `dashboard.ts` — WS client + state + render loop

## Responsive layouts

Three responsive layouts: wide (120+), standard (80-119), narrow (60-79).
`z` toggles the **reef view**, where the aquarium fills the body between the
header and the footer at any width.

## Render loop and output

One loop advances the simulation by real elapsed seconds and draws the whole
dashboard: 20 fps locally, 10 fps over SSH (`SSH_CONNECTION`/`SSH_TTY`), and
`AGENTDECK_TUI_FPS` (1-60) overrides both. `frame-diff.ts` parses each row into
cells and writes only the changed runs, each from a reset style, inside DEC
mode 2026 synchronized output, so static panels cost nothing per frame. Panels
keep a 10 Hz `frame` tick for their spinner and the amber pulse.

Ambient layers move on a coarse clock (surface, caustics and plants at 6 Hz,
light shafts at 2 Hz, marine snow at 6 Hz) because each cell they touch is
streamed again. Measured on a 158×41 full-screen reef: a full frame is about
75 KB, the average diffed frame about 11 KB.

## Reef (terrarium)

The tank is `cols × rows*2` pixels. Back to front: water gradient with a moving
surface line, three drifting light shafts, a far rock ridge, swaying kelp and an
anemone, rippled sand with lit crests and caustics, a rock, a neon-tetra shoal
(boids: cohesion, alignment, separation, avoiding bodies), then the agents,
then marine snow, silt and bubbles as glyphs, then name tags. Without truecolor
the canvas falls back to the xterm-256 colour cube.

### Agents

Every agent is its canonical mark (`OFFICIAL_DOT_GLYPHS` with its feature
layers), area-sampled to a square sized from the tank (`H×0.3`, 4-16 px, and
narrower when many share the tank); the gateway crayfish is 1.3× that. Marks
are never redrawn by hand, and an unknown `agentType` gets no creature.

| State | Behaviour |
|---|---|
| idle | rests on the sand over its own shadow; every 9-25 s a short hop that puffs silt |
| working | slow patrol in open water, cyan glow, cyan orbiting `✦✧` spark, bubble trail; the shoal is drawn toward it |
| needs you | rises to mid-water, amber halo breathing (the only pulse), solid amber `!` |
| disconnected | rests on the sand, grey and dim |

All agents share one even spread of floor homes left of
`TERRARIUM_RULES.crayfish.clearMaxX` (the whole width when no gateway is
shown), with horizontal separation so bodies do not stack. The crayfish keeps
`TERRARIUM_RULES.crayfish.homeX`; routing lifts it with expanding signal rings
and orbiting cyan `✦`, a sick gateway is grey with `⚠` in its tag.

### Name tags

Drawn after everything else, most urgent first (needs you, working, quiet), on
a dark pill above the body (below it when there is no room), led by a state
mark (`◆` needs you, `●` working, `○` quiet). A tag never covers a body or
another tag; in tanks under 12 rows only working and waiting agents are tagged.
A body drawn later clears sparks and tags under it; the `!` badge stays.
Same-project sessions are numbered `#1 #2`.

### Native preview

`TUITerrariumRenderer.swift` (Device Preview) is a deliberately simplified
mirror; it keeps the canonical cell sprites generated from
`canonicalTerminalSprite` (`scripts/generate-tui-creatures.mjs`) and does not
draw the reef environment.

## Sessions & status

- **Roster order** (2026-11-13): sessions that need the operator come first,
  then working, then idle, each under a caption (`NEEDS YOU · 1`) when more
  than one group is present. The cursor opens on the first of them. Hotkeys
  `1-9` keep the daemon's stable order, so a number does not move when a
  session's state does.
- Cards are detailed (model, activity, context) whenever the column has the
  rows for it, not only for six sessions or fewer. A compact roster still
  gives a waiting session a second line with its question.
- `n` jumps to the next session that needs the operator and opens its detail.
  The footer shows the key only while one is waiting.
- A task whose title is its first prompt is one activity row, not two.

- Session list from daemon `sessions_list`; virtual OpenClaw entry when `gatewayAvailable`
- Half-block pixel font logo (4×6→4×3)
- Status split: LIMITS|MODELS (E-ink style)
- Downstream summary from daemon `moduleHealth` (Serial/ESP32, Pixoo, D200H, ADB)
- Local timeline generation from `state_update` events (`receivingBridgeTimeline` flag for bridge event dedup)
