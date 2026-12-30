---
id: design.foundation
title: AgentDeck Design System
description: Visual principles, tokens, components, assets, motion, and copy rules.
category: Design
locale: en
canonical: true
status: stable
owner: Design system maintainers
reviewed: 2026-12-28
revision: 2026-12-19
source_of_truth: DESIGN.md
validators: [python3 design/verify-tokens-sync.py, bash design/lint.sh]
---

# AgentDeck — Design System

> A glanceable command surface for AI coding agents.
> The aesthetic is **"aquarium tide"**: warm sand on deep ink, with kelp greens for the calm signal and coral for the developer's edge.

This document is the source of truth for the AgentDeck visual language. All landing page options, the menubar popup, the iPad/desktop dashboards, the e‑ink screens, and the CLI/print materials should derive from the tokens and patterns described here.

---

## 1. Design principles

### 1.1 Calm by default, urgent on demand
The agent is doing work in the background; the UI should not act like it's the main attraction. Idle states are quiet — warm sand, deep ink, no movement. The amber pulse only appears when an agent is actually waiting on you. Resist adding decoration that competes with the signal.

### 1.2 Two tiers, one surface
AgentDeck serves two audiences: **App Store users** (paid, polished, plug‑and‑play) and **developers** (open‑source, npx, hardware‑hackable). Visually we distinguish them with **kelp / ink** for App Store and **coral / cream** for developer, but they share the same underlying type, spacing, and grid. They are siblings, not estranged cousins.

### 1.3 Hardware respect
The product runs on real, physical surfaces — a 1.91" round AMOLED, a 280×240 e‑ink panel, a Lenovo Tab, a TC001 LED matrix. Treat each one as a constraint to celebrate, not work around. Build for the panel's actual pixel grid; don't pretend it's a generic web canvas.

### 1.4 Type as instrument
Two faces only: **IBM Plex Sans** for everything human, **JetBrains Mono** for everything the machine emits. Mono is also the kicker, the tier badge, the timestamp, the command. Do not introduce a third face.

### 1.5 Asia‑first multilingual
KO/EN/JA all live on the same page; the type stack must render all three at the same optical weight. We use IBM Plex Sans / Plex Sans KR / Plex Sans JP as a unified family. Never set Korean in a Latin‑only face.

**Language selection uses full native names: English, 한국어, 日本語.** The
public `.ad-language-control` opens the styled `.ad-language-menu`; the native
select is a no-JavaScript fallback. The closed control uses a globe, a full name,
a 44px target and a visible focus ring, without a decorative chevron. It stays
outside the scrolling navigation links. Markup, translations, interaction and
styles are owned by `scripts/pages-nav.html` / `scripts/pages-nav.css`; the
locale options are authored once and generate the menu rows. The design viewer
clones the real closed control and open list as its component specimen.

**The open list is part of the component contract.** Use Tide 50 for the panel,
Tide 200 for its border, a 14px radius, the shared card shadow and 8px inner
padding. The panel is 18rem wide, clamped to 16px viewport gutters, with an 8px
gap from its trigger. Rows grow from a 56px minimum, with 10×12px padding and a
10px radius. Each row has a full native name, a localized explanatory line and
an explicit selected check. Tide 100 marks selection, Tide 200 marks hover,
and the Kelp 700 focus outline remains visible independently of selection.
Use Sans for all these human-facing labels; do not substitute language codes
or flags. Longer rows wrap rather than ellipsize. The list scrolls within the
viewport when more languages are admitted.

**Interaction is defined with the visuals.** Opening focuses the selected row;
Arrow Up/Down, Home/End and letter search move focus. Enter/Space select. Escape
closes and restores trigger focus; Tab closes and continues through the page.
Outside pointer/focus closes without stealing focus. Menu focus must not scroll
the underlying page. Position the portal within the viewport, and measure the
actual wrapped navigation height for fragment clearance. Navigation labels and
accessible names use the same shared locale copy on every public surface.

**Translate into fluid space, not fixed text boxes.** Cards and actions may grow
vertically; grid children must be able to shrink, and long labels wrap without
ellipsis. At narrow widths the navigation becomes two rows, while the links
scroll within their own row. Tables, code and device frames may keep their own
scroll area or aspect ratio; the page itself must not acquire horizontal scroll.
Check English, Korean and Japanese at 320, 390, 768, 1024 and 1440 CSS pixels,
plus expanded pseudo-localized labels. A new locale is admitted with its full
native name, translation/fallback coverage and these layout checks, rather than
an abbreviation or an unreviewed automatically translated page. Keep the
catalog locale list and navigation options aligned behind the Pages checks.

### 1.6 Honest placeholders
When an asset (a real screenshot, a hardware shot, an icon) is not ready, ship a **placeholder pattern** — diagonal hatch on warm sand, monospace label inside — rather than a stretched stock photo or a hand‑drawn SVG that pretends to be the real thing.

---

## 2. Color system

All colors are warm‑sided. Whites lean toward sand (`#f5f3ec`), blacks lean toward deep aquarium green (`#0e1f1f`). Pure `#fff` and `#000` are forbidden.

### 2.1 Tide (sand / paper)

| Token       | Hex       | Use                                         |
|-------------|-----------|---------------------------------------------|
| `--tide-50` | `#f5f3ec` | App background, light surfaces              |
| `--tide-100`| `#ebe6d6` | Muted card, hairline section background     |
| `--tide-200`| `#d8cfb6` | Disabled / placeholder fill                 |
| `--tide-300`| `#a8b09a` | Tide on dark inversions                     |

### 2.2 Ink (deep aquarium)

| Token       | Hex       | Use                                         |
|-------------|-----------|---------------------------------------------|
| `--ink-900` | `#0e1f1f` | Primary text, dark hero, primary button     |
| `--ink-800` | `#15302f` | Dark surface variant                        |
| `--ink-700` | `#1f4544` | Body copy on light, secondary text          |
| `--ink-500` | `#426664` | Tertiary text, captions                     |
| `--ink-300` | `#7c9694` | Muted text on dark, dividers                |

### 2.3 Kelp (App Store / running / OK)

| Token         | Hex       | Use                                       |
|---------------|-----------|-------------------------------------------|
| `--kelp-700`  | `#1f6157` | Kicker label, link hover                  |
| `--kelp-500`  | `#2f8a7c` | "Processing" status, App Store badge fill |
| `--kelp-300`  | `#6fb6a8` | Kelp on dark, accent on ink-900           |

### 2.4 Coral (Developer / build / warning‑warm)

| Token          | Hex       | Use                                       |
|----------------|-----------|-------------------------------------------|
| `--coral-500`  | `#c0573a` | Developer tier badge, dev card border     |
| `--coral-700`  | `#8c3a23` | Developer kicker, link on cream           |

### 2.5 Amber (attention only)

| Token          | Hex       | Use                                       |
|----------------|-----------|-------------------------------------------|
| `--amber-500`  | `#c8923a` | "Awaiting" / needs‑attention states       |

> Amber is the **only** color that is allowed to animate (pulse). If you find yourself animating kelp or coral, stop — they are static signals.

### 2.6 Two surfaces, two palettes (deliberate)

The tokens above are the **marketing / editorial** surface — landing pages, docs, print, the Design System guide. They are warm, calm, high‑touch.

Inside the product itself — menubar popup, e‑ink panels, terminal/CLI surface, hardware screens — we run a **brighter signal palette** so status reads at a glance from 16px on a glossy macOS chrome:

| Role            | Marketing token   | Product UI hex  | Why it changes               |
|-----------------|-------------------|-----------------|------------------------------|
| OK / healthy    | `--kelp-500` `#2f8a7c` | `#52D988`  | Saturated to read at 6px dot |
| Awaiting        | `--amber-500` `#c8923a` | `#FFA93D` | Hotter for menubar pulse     |
| Error           | `--coral-500` `#c0573a` | `#FF6B6B` | Brighter on near‑black       |
| Activity / hub / link | `--kelp-700` `#1f6157`  | `#3ED6E8` | Electric cyan = product chrome and "an agent is working" |
| Idle text       | `--ink-300` `#7c9694`   | `#7a8a9c` / `#9a9aa2` | Cooler grey on neutral OS chrome |
| Dark surface    | `--ink-900` `#0e1f1f`   | `#0a1a2a` (popup) / `#0c0d10` (terminal) | Native macOS / TTY feel |
| Aquarium water  | `--ink-900` `#0e1f1f`   | `#0A1628` / `#0F2744` / `#163B5C` (`--ui-water-*`) | The terrarium ground every Dashboard shares |
| HUD text        | `--tide-50` / `--ink-300` | `#E2E8F0` / `#94A3B8` / `#64748B` (`--ui-hud-*`) | Cool greys that sit on blue water |
| Light surface   | `--tide-50` `#f5f3ec`   | `#f6f3ee` (popup-light) | Closer to macOS Big Sur cream |

**One meaning per hue.** Inside the product each bright has exactly one job: green is health (link up, quota normal, a passing check), cyan is activity and the product chrome (an agent is working, the AgentDeck mark, focus), amber is "needs you" and the only hue that pulses, red is failure, grey is quiet or unknown. A surface that paints work green makes health and activity indistinguishable; one that paints it blue makes it read as the Codex brand beside a Codex mark.

Rule: **product UI may borrow marketing tokens, but marketing surfaces must never use product brights.** A press shot or hero illustration that mixes `#FFA93D` against `#f5f3ec` will look like a different brand.

The product brights are exposed in `design/tokens.css` under the `--ui-*` namespace (e.g. `--ui-ok`, `--ui-attn`, `--ui-cyan`, `--ui-popup-bg`). Use those — never inline the hex.

### 2.7 Status semantics

Marketing and editorial surfaces (`--status-*`):

| State        | Color    | Animation        | Meaning                          |
|--------------|----------|------------------|----------------------------------|
| `idle`       | ink‑300  | none             | Session exists, nothing happening |
| `processing` | kelp‑500 | none (steady)    | Agent is actively working        |
| `awaiting`   | amber‑500 | pulse 1.1s       | Agent needs YES/NO from you      |
| `error`      | coral‑500 | none             | Failed run, attention required   |

Product surfaces — every Dashboard, the menubar, the TUI, hardware — use the
`--session-*` tokens, and every one of them shows a given session state the same
way. The mapping, the paper variant and the words live in one place,
`shared/src/session-state-presentation.ts`, and `pnpm generate-session-state`
emits the Swift, Kotlin and ESP32 mirrors; no surface keeps its own
state→colour switch.

| Wire state | Tone | Dark screen | Paper | Label | Short (≤7) | Tiny (≤4) |
|---|---|---|---|---|---|---|
| `idle` | idle | `--session-idle` → `--ui-idle` | ×0.5 | Idle | `IDLE` | `IDLE` |
| `processing` | working | `--session-working` → `--ui-cyan` | ×0.5 | Working | `WORKING` | `WORK` |
| `awaiting_permission` | awaiting | `--session-awaiting` → `--ui-attn`, pulses | ×0.5 | Needs approval | `APPROVE` | `PERM` |
| `awaiting_option` | awaiting | same | ×0.5 | Needs a choice | `CHOOSE` | `OPT` |
| `awaiting_diff` | awaiting | same | ×0.5 | Review diff | `REVIEW` | `DIFF` |
| `disconnected` | offline | `--session-offline` → `--ui-idle-dark` | ×0.5 | Offline | `OFFLINE` | `OFF` |

A missing state is offline; an unknown state from a newer peer is a live, quiet
session (idle), never an error. The three awaiting states share one tone because
they are equally urgent; the words say what the person must do. Paper colours
use the same ×0.5 rule as quota severity (§2.8), so small text keeps 4.5:1 on
`--ui-popup-bg-light`. Shape stays redundant with colour (§6.4): rows prefix the
short label with ● ◉ ⚠ ◇ □ ○ so the states survive a monochrome panel.

---

### 2.8 Subscription quota severity

Every dashboard classifies the **consumed percentage of the same quota window**.
The printed quantity may be “used” or “left”; color always follows **used**.
For example, **82% used = 18% left = warning**, for every provider and device.

| Used | Remaining equivalent | Meaning | Dark-screen token |
|---|---|---|---|
| below 70% | above 30% | Normal | `--ui-ok` (green) |
| 70% to below 90% | above 10% through 30% | Warning | `--ui-attn` (amber) |
| 90% or more | 10% or less | Critical | `--ui-error` (red) |
| missing, invalid, stale or aged | unknown / last known | Not current | `--ui-idle-dark` (grey) |
| known, non-binding model cap | informational | Inactive cap | `--ui-cyan` |

Unknown/stale takes precedence over inactive. A quota is not a session state:
all quota colors are **steady**, including exhausted quotas. Do not pulse red
or wash the whole dashboard red because a window is near its limit.

Provider identity stays on its logo/header. Put severity on the percentage and
its gauge; keep the window label and reset time neutral. Full-bleed encoder
tiles may retain a high-contrast neutral number over a severity-tinted fill.
Always show the quantity/window and the number: color is supplemental. A
monochrome panel keeps that text and proportional fill; a black/white/red panel
uses red only for critical. Do not invent a different threshold for its palette.

On paper/light backgrounds, use the shared paper palette (each RGB channel of
the corresponding product token scaled by 0.5, rounded down). It preserves the
semantic hue while meeting 4.5:1 text contrast against `--ui-popup-bg-light`.
Bright values are for dark screens, not colored body text on white. Device
brightness settings remain independent of severity.

TTGO's usage-first view places a fully opaque severity-colored percentage
on the dark card and a separate 3px bottom rail. A full-card tint must not
reduce the number's contrast. Its optional terrarium gauges separate period
and percentage into two rows.
TC001 keeps its brand mark, a neutral window label, and a severity-colored
percentage plus rail within the existing 32×8 footprint (`LU` abbreviates
Luna so even `100%` fits). A remaining-reserve
rail fills by remaining capacity, while its color follows consumed capacity.

Stream Deck and D200H keep Claude's weekly account quota and worst per-model
weekly cap (for example Fable) on **one key**, including when spare keys exist.
Pressing that key cycles **7D + cap → 7D → cap**; the selection persists locally.
If either reading is absent, show the available one without fabricating zero.
SD+ rotation offers both **5H + 7D** and **5H + 7D + cap**, plus individual-window
views. E2/E3 provider selections are independent, so selecting a subscription
never moves the other dial. Antigravity is selectable when a confirmed plan is
present, as a subscription card with no percentage or backend credit counter.

Implementation: `shared/src/usage-severity.ts` consumes the color-token bindings
and owns the boundaries. `pnpm generate-usage-severity` emits the C++, Swift and
Kotlin mirrors; the shared regression tests gate boundaries, contrast and
mirror drift. No dashboard should maintain its own threshold or RGB ramp.

---

## 3. Typography

### 3.1 Type stack

```css
/* Sans — everything human */
font-family: "IBM Plex Sans", "IBM Plex Sans KR", "IBM Plex Sans JP",
             -apple-system, BlinkMacSystemFont, system-ui, sans-serif;

/* Mono — everything machine, all kickers, tier badges, timestamps */
font-family: "JetBrains Mono", "IBM Plex Mono", ui-monospace, monospace;
```

### 3.2 Scale (display → caption)

| Role          | Size                | Weight | Tracking | Notes                                |
|---------------|---------------------|--------|----------|--------------------------------------|
| Hero display  | `clamp(54px,7vw,96px)` | 600 | -0.035em | Tight, italic accent for one phrase  |
| Editorial     | `clamp(56px,8vw,112px)` | 600 | -0.04em | Full‑bleed hero variant              |
| H2            | 44px / 1.08         | 600    | -0.02em  | Section heads                        |
| H3 (col / ed) | 26–32px / 1.15      | 600    | -0.02em  | Comparison cols, editorial rows      |
| Pillar / card | 19px                | 600    | -0.01em  | Mid‑density card titles              |
| Body          | 17px / 1.6          | 400    | normal   | Paragraph copy                       |
| Lede          | 18–19px             | 400    | normal   | Section intro paragraph              |
| Small / list  | 14.5px / 1.55       | 400    | normal   | Card body, list rows                 |
| Caption       | 13px                | 400    | normal   | Footnotes, dividers                  |
| **Kicker**    | 12px                | 600    | 0.18em UPPER | **Mono.** Section header tag.   |
| **Mono badge**| 11–12px             | 700    | 0.16em UPPER | **Mono.** Tier badges, command.|

### 3.3 Native product surfaces

Native apps and firmware keep the two *roles*, not necessarily the bundled files:
the sans role may resolve to the stack's system fallback (SF Pro on Apple,
the platform sans on Android) and the mono role to the platform monospace. They
never add a third design — no SF Rounded, no serif, no LVGL Montserrat where a
Plex font is already built for that board. ESP32 boards that render Korean use
the Plex-derived bitmap fonts in `esp32/src/ui/fonts/`.

Compact native HUD text derives line metrics from its selected font size,
rather than inheriting another role's fixed leading. Body tracking remains
normal; explicit mono kicker and tier-badge tracking keeps its own role.

### 3.4 Rules
- Use `font-feature-settings: "ss01", "cv11"` on sans body — Plex's stylistic alternates make Korean and Latin sit at consistent x‑height.
- Use `font-feature-settings: "zero", "ss01"` on mono — slashed zero, single‑story `a`.
- Italics: only on the **one** phrase of the hero that you want emphasized (in `--kelp-700`).
- Never letter‑space sans body. Always letter‑space mono kickers and tier badges.

---

## 4. Spacing & layout

### 4.1 Spacing scale (4px base)

`4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 · 48 · 56 · 64 · 80 · 96 · 120`

Section vertical padding is **96px** desktop, **64px** mobile. Container max‑width is **1240px** with **32px** gutters (20px on small).

### 4.2 Grid
- Hero: `1.05fr 1fr`, 48px gap
- Compare cols: `1fr 1fr`, 24px gap
- Pillars: `repeat(3, 1fr)` with 1px hairline gap (the gap IS the divider)
- Devices: `repeat(7, 1fr)`, 8px gap (collapses to 4/2 cols)

### 4.3 Radii

| Token | Value | Use                          |
|-------|-------|------------------------------|
| sm    | 4px   | Mono badges, tags            |
| md    | 8px   | Brand mark, small chips      |
| lg    | 10px  | Buttons, dev tiles           |
| xl    | 12px  | Buttons primary, dev cards   |
| 2xl   | 14px  | Pillar grid, dev callout     |
| 3xl   | 16–18px | Cards, splash images, cols |
| pill  | 999px | Lang switch, hero kicker chip |

### 4.4 Shadows

```css
--shadow-card:    0 6px 20px -8px rgba(14, 31, 31, 0.45);
--shadow-card-h:  0 10px 28px -8px rgba(14, 31, 31, 0.55);
--shadow-frame:   0 30px 80px -30px rgba(14, 31, 31, 0.4),
                  0 8px  30px -10px rgba(14, 31, 31, 0.18);
--shadow-canvas:  0 30px 80px -20px rgba(0, 0, 0, 0.6);
```

Shadows tilt warm and soft. Avoid pure neutral grey shadows; they look manufactured against the sand backgrounds.

---

## 5. Components

### 5.1 Buttons
- **Primary**: `--ink-900` fill, `--tide-50` text, 12px radius, 13×22 padding, +1px lift on hover.
- **Ghost**: transparent fill, 1px ink border, inverts on hover.
- Primary buttons may carry a small `--kelp-500` **badge** (e.g. `App Store`) — mono, uppercased, 10.5px.

### 5.2 Tier badges
Mono, 11.5px, 0.16em tracking, uppercase, 4×10 padding, 5px radius.
- App Store: `--ink-900` fill on `--tide-50`, OR `--kelp-500` fill on `--ink-900`.
- Developer: `--coral-500` fill, `--tide-50` text. Always solid, never outlined.

### 5.3 Kicker
Mono, 12px, 0.18em tracking, uppercase, `--kelp-700` (or `--coral-700` in dev sections, `--kelp-300` on dark). Sits 14px above the H2.

### 5.4 Hero kicker chip
Pill, `--tide-100` fill, mono 12.5px, 0.08em tracking, with a leading kelp dot (8px, with 4px ring at 18% opacity).

### 5.5 Pillar grid
3 cards, 1px hairline gap on a `--ink-900 @ 10%` background — the gap is the divider. Each pillar: 32×28×36 padding, mono tag at top, H3, body, 220px min-height.

### 5.6 Compare columns (Option B)
Two cards stacked at 18px radius, 36×32 padding. Left card: `--ink-900` fill. Right card: `--tide-100` fill. Each opens with a tier badge, then H3, then a hairline‑separated checklist, then a CTA pinned to the bottom.

### 5.7 Dev callout
On `--tide-50`, 14px radius, 24×28 padding. Two columns: command + GitHub button. Command in mono on `--ink-900` with leading `$` in `--kelp-300`.

### 5.8 Device tile
`--tide-100` background, hairline border, 10px radius, 16×14 padding, 96px min-height. Mono tier badge top‑left (DEV / APP STORE), device name pinned bottom in 13px sans 500.

### 5.9 Status dot
6×6 circle, color from §2.6, 2px ring at the same color × 33% alpha. Awaiting state animates at 1.1s ease‑in‑out.

### 5.10 Placeholder
```css
background:
  linear-gradient(135deg,
    transparent 25%,
    rgba(14,31,31,0.04) 25%,
    rgba(14,31,31,0.04) 50%,
    transparent 50%,
    transparent 75%,
    rgba(14,31,31,0.04) 75%) 0 0 / 12px 12px,
  var(--tide-100);
```
Mono caption inside: 12px, `--ink-500`, 0.04em tracked, e.g. `// menubar popup — sessions list`.

### 5.11 Bounded collection summary

Glance surfaces never grow with collection size. Preserve urgent and active
items as rows, collapse passive repetition into a labeled count, and keep the
complete roster one action away on the owning detail surface. A summary must
retain three truths even at extreme scale: total count, semantic state, and the
number needing attention. Do not use an arbitrary “first N” list that silently
hides failures.

Use the same structure for session rosters, connected hardware, provider
limits, and any future repeated surface family. Small collections may stay
expanded; once collapsed, expansion happens inside a bounded scroll region and
must not resize its containing popup.

Use three stable density bands: detailed through 6 items, grouped from 7–15,
and summarized from 16 upward. Urgent, waiting, error, stale, and focused items
remain explicit at every density. A disclosure names the hidden category and
its exact count (`7 idle sessions hidden`, `12 surface details`); generic
`+N more` copy is forbidden because it hides what was omitted. Provider
identity uses the canonical agent mark plus its full name. Single-letter aliases
such as `C` and `X` are not user-facing labels.

When a glance card shares a canvas with an owned lower region, such as the
Dashboard session HUD above Timeline, that boundary is part of the card's
layout contract. First use available horizontal space within a surface-safe
cap, then compact repeated rows, then scroll the complete collection inside the
card. Never let natural content height paint over the neighboring region, and
never replace a scrollable full roster with an arbitrary first-N truncation.

### 5.12 Time-scoped activity glance

A glance metric must answer a current user question and name its time window.
For agent activity, prefer recent completed work, participating agents and
projects, the latest completion, and data freshness. The menu bar uses a fixed
24-hour completion window; live state belongs to the session roster and the
durable report owns full history.

Never headline an unbounded sum of task durations. Missed lifecycle events can
inflate a single task, and concurrent agents make summed wall-clock time
ambiguous even when every event is present. Duration may appear only when both
its period and confidence are explicit. If the recent window is empty, say so
and retain the latest completed item as context instead of showing a blank
surface. A bounded recent list names its limit (`Latest 2`) rather than using a
generic `+N more` disclosure.

### 5.13 Form-factor-readable Dashboard

The Dashboard keeps one information hierarchy across platforms, but it does
not keep one physical arrangement. Readability wins over showing every panel
simultaneously.

| Surface | HUD composition | Type and motion |
|---|---|---|
| Phone portrait | One near-full-width rail at a time, selected by an explicit `Sessions / System` control | Restore the normal body-text step; every rail scrolls inside the water-region budget |
| Phone landscape | Two compact side rails | Compact type is acceptable because line length grows; both rails remain above Timeline |
| Tablet / iPad / macOS | Two independent side rails with the terrarium retained as the visual centre | Regular or expanded type step; width grows only within a surface-safe cap |
| Android E-ink | Paper Board (§5.14) | Black-on-paper, no animated paging or moving history; padding and type scale with compact/regular/expanded reader size |
| Native E-ink firmware | Paper Board (§5.14) on the short-edge density SSOT | Preserve 1-bit hierarchy and refresh budget; orientation changes geometry, not density identity |

On compact portrait, the alternate rail must be named and directly reachable;
silently hiding topology is not adaptation. On larger screens, do not stretch
phone cards to fill space: spend extra room on line length, type, and breathing
room while preserving the terrarium. All rails share the Timeline boundary and
scroll internally when their content exceeds it.

### 5.14 Paper Board (every e-ink surface)

Paper is a different medium, not a dim tablet: it keeps its image without
power, has no backlight, and every change costs a refresh. Panels also differ
from each other, and the board uses what each one has instead of designing for
the weakest. Every e-ink Dashboard — Android readers (Crema, Pantone) and
native firmware (TRMNL 7.5", NM-EPD-420, LilyGo EPD47) — uses one board
grammar, laid out per panel:

| Zone | Content | Rule |
|---|---|---|
| Masthead | Mark · session count by state (`2 working · 3 idle`) · **as-of time** | A persisted image must say when it was true. Never a bare `S:5`. |
| Needs you | Only when a session awaits. **Inverted block**: who, what it asks, the options | Inversion is paper's amber: the one loud thing, and it does not move. |
| Working | One row per working session: brand mark · project (largest type) · live activity line | Real activity or nothing. No filler (`Working. Waiting for the next update.`). The zone heading names the state once; rows do not repeat it. |
| Quiet | Android: readable idle rows after working sessions. Compact firmware: wrapped mark + name; offline as a count | Keep quiet work subordinate to active work. The mark disambiguates same-named sessions. |
| Usage | Per provider: a line with mark · name · plan (`Codex  Pro · until Oct 10`), then its windows as aligned rows — window · bar · `42%` · `4h 37m`; captions `used` / `resets in` once | A plan belongs to its provider, never a loose note. Columns line up so the eye runs down the numbers; one bar width per zone. Absent providers are absent: one subscription is one group, a plan without metered windows is its line alone, none draws no zone. `!` at critical, `?` when stale. |
| Done | Latest finished agent work: time · mark · project · one line | A judged task's summary first, otherwise an answered turn's first sentence. A prompt still waiting for its answer, automated turns, abandoned tasks and tool noise are not "done". |
| Terrarium | Android: an explicitly selected Frame mode, separate from the work-and-usage dashboard | Show a living habitat with at most eight prioritized residents, readable state and motion cues, and an explicit population count when others are outside the scene; every session remains in the dashboard roster. The header mode control and attention remain visible outside the aquarium. Native firmware keeps its panel-specific scene budget and may omit the scene when space is insufficient. |

**Panel capabilities.** Tone, refresh and motion are properties of the panel,
and each is used where it exists:

| Capability | Native firmware (TRMNL 1-bit, NM-EPD-420 tri-colour, LilyGo EPD47 grey) | 16-level grey (Crema, Onyx) | Colour Kaleido (Pantone) |
|---|---|---|---|
| Tone | Black ink on white; no gradients or scenes. NM-EPD-420's red is spent only on what needs the reader; LilyGo's grey levels only on secondary ink | Terrarium in grey gradients; text zones stay black on white | Session hues (§2.7 paper palette) on the zone heading, the needs-you band and usage severity; brand marks in brand colour; colour terrarium |
| Refresh | Per panel: TRMNL paints partial windows with a full clean about every fifth; NM-EPD-420 has only ~10 s full tri-colour cycles, so repaints wait for a settled change; LilyGo follows its page refresh policy | Per zone: sessions A2 fast, usage and done DU slow, needs-you one GC16 clean | Same zones; colour layers skip the software layer so the CFA samples colour |
| Motion | None | Only Frame mounts the aquarium; its terrarium animates only while a creature is active, at ≤10 partial frames/s, and rests otherwise | Same as grey |
| Sound | NM-EPD-420 only (ES8311 codec): a two-note chime when a session starts waiting on the reader, since a ~10 s repaint cannot flash; spoken replies route to it as `audio_out` | None | None |

Judge a board by a human glance, not by data completeness: what a reader takes
in within a second or two must be the few facts they act on.

**Android layout.** One work-and-usage dashboard is the default. Portrait puts
work above a compact usage region; landscape puts work on the left and usage on
the right. Both regions stay on screen together. The full ranked roster lives
in the work region; it is not a three-session preview or a separate destination.
Finished work follows the roster. Each region scrolls independently within its
available space, with a visible scroll affordance when content overflows. A long
roster must not push usage offscreen, and expanded usage must not cover the
roster. There is no global pager or separate Sessions / Usage navigation.

Usage includes every available provider with its primary windows. Additional
provider limits expand inline, with their hidden count and any critical hidden
usage identified before expansion. Provider columns depend on the measured
content width and font scale, not orientation alone: use two compact columns
when readable, then one column or stacked numeric rows as needed. Labels wrap;
type never shrinks to fit. Reading positions and provider expansion survive
rotation. A header control explicitly switches to Frame and back to the
dashboard; Frame fills the remaining area and retains its mode across rotation.
Attention remains visible in both modes, and the dashboard reserves no space
for the scene.

Frame gives residents room to move through the habitat. Claude and OpenClaw
walk through its lower depths; other species swim through the water. Their
body direction and gaze follow travel with bounded turns. A sharp reversal
slows the resident before turning and accelerating again; a stopped resident
keeps its final direction instead of snapping back to face the viewer. Working
residents travel to a destination, finish braking, then begin task gestures.
Quiet residents alternate slow exploration and rest; quiet Hermes keeps a fixed
resting position. Waiting and CI waiting brake to a stop. Sleeping freezes
position and gait immediately. State updates retain the current location.

Use canonical silhouettes, with feet, claws and tails moving with actual
travel and separate gestures during work pauses. Walking and swimming strength
rises and falls with speed, settling to planted feet or quiet fins at rest;
small drift must not restart a gait or flip the resident's direction. Preserve
readable identifying glyphs, including terminal prompts, through body turns.
Small contact shadows and water wakes follow the resident. Residents steer
around each other, while upright names with a light text halo and attached CI
cues preserve identity without turning the scene into cards. Keep the shared
resident priority and population limit, leaving open habitat between bodies in
either orientation.

**Native firmware layout.** Retain each panel's fixed-zone composition and
refresh budget; Android's navigation does not imply pages or touch controls on
firmware. Where the panel includes a scene, portrait puts Usage beside Now, then
the terrarium, then Done; finished work can take about two fifths of the scene's
height. Landscape puts the text column beside the scene. Done shows as many items
as its height holds. Firmware that cannot afford a scene omits it.

Refresh only the affected zones. Type sizes step, never shrink to fit. Empty
states state facts (`No sessions`), never placeholders.

### 5.15 Session Island (macOS notch)

**The island is the camera housing growing, not a window beside it.** It hangs
from the top edge of the display, centred on the notch (or on a stand-in cutout
when **Always Show** places it on a display without one), and only grows down
and outward. Behaviour, settings and answer rules live in
[docs/apple-app.md](docs/apple-app.md#session-status-at-the-notch); this section
owns what it looks like. Source: `apple/AgentDeck/UI/MenuBar/NotchIslandView.swift`
(`IslandStyle`) and `NotchIslandModel.swift` (`NotchIslandGeometry`).

**Surface.** `--ui-hardware-black` (`#000000`), the one sanctioned pure black in
the product: anything lighter shows a seam against the physical housing. No
other surface may use it. Text is `--tide-50` at four fixed strengths: 100%,
62% for secondary text (including kickers, times and quota labels), 38% for
subdued icons and gauge fills, and 6% / 11% / 8% / 14% for card, card hover,
hairline and gauge track. Once the island is wider than the housing it gains a
1px hairline rim and an 18px drop shadow so it has an edge against a black
wallpaper; the compact island has neither.

**Colour means state, nothing else.** Session hues come from `--session-*`
(§2.7), quota bars from the §2.8 severity ramp, agent marks from
`design/brand/`. An unread reply uses `--ui-ok` and the label **Replied** across the summary,
alert and row. It says a turn ended. CI and goal status remain separate.
Failures use `--ui-error`.

**Four modes, one silhouette.** The window is sized once for the largest mode;
the shape animates inside it and the transparent remainder passes clicks to the
menu bar.

| Mode | Width | Height below the menu bar | Corner radii (top / bottom) | Opens on |
|---|---|---|---|---|
| Compact | housing + two wings of up to 48 pt each | 0 | 6 / 10 | always |
| Peek | ≥ 360, housing + 280 | 38 | 9 / 16 | 250 ms hover |
| Alert | ≥ 420, housing + 292 | 64, +128 with answers | 11 / 22 | a session change that matters |
| Expanded | ≥ 660, housing + 332 | content, capped at 680, then scrolls | 13 / 28 | click or shortcut |

The radii continue the housing's own corners and therefore sit outside the §4.3
card scale on purpose; do not reuse them elsewhere. Alerts close by themselves
after 20 s when they carry answers, 6 s when a session needs you and 3.5 s for a
completion, and never while the pointer is over them.

**Type.** The two roles of §3.3 at island scale: platform sans for everything
human, platform mono for kickers and counts, tabular digits for numbers.

| Role | Size (pt) | Weight |
|---|---|---|
| Kicker (mono, uppercase, `--tr-badge`) | 9.5 | bold |
| Micro: counts, badges, `+N` | 8–9 | bold |
| Caption: timestamps, footnotes, mono detail | 10–10.5 | medium |
| Body: rows, questions, gauge labels | 11–11.5 | medium / semibold |
| Title: session and alert headline | 12–13 | semibold |

Row heights in `NotchContentMetrics` are measured against these sizes; change
both together.

**Compact layout.** The left wing pairs each mark with its session count.
Two agents share a 23 × 24 pt area with diagonally staggered 13 pt marks
and a separate count column. Leave the marks on transparent backgrounds so
their contours stay visible. Other layouts use 10 pt marks.
Up to four agents fit in two rows. The count takes the state of the highest
priority session for that agent. The right wing pairs each provider mark with
its usage percentage. Hover to see the wider gauges.

**Motion.** Only amber pulses (§2.7, §10). An awaiting count, badge ring and session dot
pulse once per `--d-pulse` (1.1 s), opacity 1 → 0.55 → 1; a working session is a
static cyan arc around its mark and a short cyan bar in the dot row, never a
spinner. In the compact pair, the marks lean toward each other by 5°. A mark
dips and springs up once when work starts. It tilts gently in time with its
amber count while waiting for a response.
With Reduce Motion these signals stay steady. Shape changes use
the island's named springs (`IslandStyle.Motion`): open (response 0.42, damping
0.74), close (0.34, 0.9), content fill after 70 ms (0.38, 0.86), reorder (0.35,
0.8), row arrival (0.4, 0.85, staggered 30 ms), gauge (0.6, 0.85); hover and
removal fades use `--d-fast`, page crossfades `--d-base`.

**Idle cost.** At rest nothing on the island animates unless a session is
waiting. The compact island re-reads the clock every 5 s, only to drop a stale
roster; open modes tick every second because they print relative times.

---

## 6. Iconography

### 6.1 Brand marks
**Product mark** — the AgentDeck aquarium icon (`design/brand/agentdeck-icon.png`). A full-color illustration of an aquarium dome over a keyboard base. Used at 1024² for the App Store, 512/256/128 in the Dock and bundle, and as the splash on every hardware surface during pairing. **The aquarium icon IS the logo** — we do not have an abstract wordmark; the icon stands alone.

The 2.0 refinement keeps the two orange residents, aquarium/deck silhouette and
six-key layout. Fewer background pebbles and secondary details give the residents
and code key more separation. The transparent 1254² master is an image-tool edit
of the original 640² illustration; its prompt chain and input hash live in
`design/brand/agentdeck-icon.recipe.json`. Run `pnpm generate-app-icons` to export
all active app, web and full-colour plugin copies. Apple launcher exports are
opaque on `--ink-900`; Android's existing PNG launcher fallback stays transparent.
Fixed-point area reduction keeps decoded export pixels identical across build
hosts; transparent colours are averaged by alpha coverage.
The refinement does not add new adaptive, dark or tinted launcher modes. Historical
marketplace releases, hardware photographs and archived videos keep their original
artwork. Do not upsample a consumer copy to create a new master.

**Small-size product symbol** — when the full illustration would collapse below roughly 32pt, use the simplified aquarium-deck symbol implemented as `AgentDeckLogo`: dome outline + waterline + keyboard base/buttons. It must preserve the app icon silhouette and must not revert to abstract card-stack, router, hub, or generic deck metaphors. In product UI it is monochrome and inherits the local product chrome color (`DesignTokens.UI.cyan`, label color, or the surface accent).

**Agent marks** — the real upstream brand SVGs of each tool, kept verbatim:
- `claudecode.svg` — Claude Code robot · `#C07058`
- `codex.svg` — OpenAI Codex · `#6166E0`
- `openclaw.svg` — OpenClaw · `#FF4D4D`
- `opencode.svg` — OpenCode · `#3a3a3a`
- `antigravity.svg` — Antigravity · `#5F6368`, rainbow on color, monochrome on e-ink
- `kiro.svg` — Kiro CLI / Kiro IDE · `#7C3AED`. One mark for both ids: they are the same agent seen through two front ends

All six come from one upstream package and stand or fall together — the provenance, the npm integrity hash, and the trademark holder per mark are recorded once in [design/RESOURCES.md § Third-party brand provenance](design/RESOURCES.md#third-party-brand-provenance). Do not attribute one mark here and leave the rest silent: a lopsided record reads as though the named one is the mark with a licensing question.

The six SVGs live **only** in `design/brand/`, which is the canonical source. Runtime path constants and firmware bitmaps are generated or contract-tested mirrors; they are not alternate design sources. Full-vector surfaces preserve the exact path geometry. Pixel-constrained displays may use reviewed raster or hand-tuned reductions that preserve the identifying silhouette and cutouts. Do not substitute provider-company marks (for example the generic OpenAI or Anthropic logo), redraw the vector on capable surfaces, or add a second logo dump elsewhere.

> The earlier abstract logo explorations in `explore/logos.jsx` (Stacked Deck, Hub & Spokes, etc.) are kept for reference only and are not used in production.

### 6.2 Menubar icon
The menu bar uses the small-size aquarium-deck symbol, not the full app icon illustration and not an abstract stacked-card mark. It renders as a native monochrome glyph by default, with a 6px status badge using the product UI status palette from §2.6. The only allowed animation is the awaiting amber pulse. The compact "minimal" preference may show the status dot alone; it must use the same semantic colors.

### 6.3 UI icons
22px stroke icons, 1.6px stroke, square caps. Drawn from a 24px viewbox. Build new icons in this system; never grab from a generic icon font.

### 6.4 Creature marks

**Personal agents and coding sessions.** Give OpenClaw, Hermes, Dot, Muse,
Pickle, Gemini and Claude Duet the same portrait, name and status hierarchy.
Use the AGENT label on a deck. Group Copilot CLI with coding tools.
Use the linked loops for Claude Duet and the robot for Claude Code.
Preserve both loops in the shared one-bit mask on paper displays.
Only a live session can contribute a session count or a session action.
A reachable gateway alone cannot create a session row.

A single conversation shows the product name. If two conversations share
a service, place the four-character badge beside the status or action.
Calculate that badge before clipping or paging and remove it when the second
conversation leaves. A tab changing from working to ended keeps its place.
Small panels group by service and show the highest-priority observation.

In the Dashboard, every personal agent (OpenClaw, Hermes, Dot, Gemini, Claude
Duet, Muse and Pickle) inhabits the underwater aquarium directly — in both the
3D Living Aquarium and the 2D Pixel Aquarium across Apple and Android — rather
than duplicating OpenClaw or other residents in a floating badge strip over the
water. Only non-aquarium external tasks (such as Coding CLI hooks) remain in
the Dashboard HUD strip, while the Menu Bar popup keeps the full status strip.
OpenClaw, Hermes and Dot share the central scallop shell; Gemini descends from
the upper-right sunlit surface, Claude Duet glides from the right coral reef
alcove, Muse launches from the left driftwood perch, and Pickle emerges from
the lower-left kelp hollow at companion scale (`0.58`–`0.64`) with Aquarium-Tide
token colours. Each returns gracefully to its underwater home when retiring.
Reduce Motion and static paper preserve status through the mark and text
without relying on movement.

Hermes's aquarium resident is the user-directed exception: an AgentDeck-original
Nous girl mermaid adaptation, preserving the portrait's black bob, bangs and
pale face while adding a small articulated tail. Its compact brand icon remains
the exact upstream mark. In the native aquarium, Hermes, Dot and OpenClaw share
one fixed scallop over the substrate. The lid clears before a resident emerges;
a single entrance lease keeps simultaneous departures and returns apart. Travel
passes over the front lip, then follows a low depth lane below the occupied
swimming berths before rising into its own place. Depth-separated rows leave room
for the complete tail silhouette. Return follows that lane in reverse, rises above the front lip at the centre,
then the resident curls smaller
around its planted lowest point inside the basin. No visible tail or foot drops
through the sealed lower valve. The lid closes after the aperture clears, even
while residents work outside. Quiet Hermes stays home; observed work drives
swimming and working gestures. OpenClaw preserves its original silhouette and
adjacent rock: gateway availability owns its first emergence and final return,
while routing/idle only changes its behaviour outside. Proximity must never be
presented as task delegation. Reduced Motion resolves the live berth without
travel and keeps explicit status cues visible.

Each agent (Claude Code, Codex, OpenClaw, OpenCode, Antigravity, Kiro, Hermes) has a creature avatar derived from its canonical mark. Motion and state effects may surround or transform the mark, but must not replace its identifying geometry.

Creature status is a shape-and-contrast grammar, never a set of tiny letter
codes. Idle creatures are dim with no badge. They stay still on static surfaces;
Android Frame also permits slow exploration alternating with rest, except for quiet
Hermes, whose resting position stays fixed. Working creatures keep
their identity mark and add a cyan geometric spark or floor halo. Input-needed
creatures use a solid amber `!` badge; errors use the same high-salience badge
in coral. Colour is redundant with shape and motion so working, idle, and
attention remain distinguishable at a distance and under reduced saturation.
In dense spatial scenes, working and attention name tags remain explicit while
idle name tags collapse; the bounded roster summary carries the omitted count.

**A name tag never hides another resident.** In every aquarium view — the 3D
aquarium on macOS/iPad and the Android tablet, and the 2D habitat on
macOS/iPad and Android — tags resolve in priority order (focused, awaiting, working, idle;
nearer residents first) and the tag that matters most is drawn on top (a
RealityKit sort group in 3D, a single post-creature pass in 2D). Tag backings are
translucent water, never opaque cards. A tag lying over another resident's body
yields: its backing fades so the body shows through, and a WORKING badge fades
with it — the badge is the state signal, not a card. In a dense tank (five or more residents) an idle tag collapses to a
title-only chip low on its own body, and an idle chip that would collide with a
tag already placed drops out — the roster still lists it. Paper (Android e-ink)
uses upright text with a light halo, without a rectangular backing: priority names paint last and a colliding idle name drops out.
ESP32 boards draw tags per creature and apply the density half — idle tags
hide at the same resident count. Crowded round and IPS35 panels yield every name tag
to their bounded HUD; compact TTGO/C6 scenes also collapse body tags so the
small water area keeps readable bodies. Floor-standing residents (idle, waiting,
asleep) are also spread apart before they are drawn, so the band layout's
allowed half-overlap does not read as a pile (`floorSpacing`,
`spreadFloorResidents`). The thresholds and
opacities are `nativeLabel` in `shared/src/terrarium-rules.ts`, generated to
Swift, Kotlin and C++; both platforms implement the same resolver
(`ResidentLabelLayout`) and pin it with the same five tests.

### 6.5 Dot companion across surfaces

Use the personal portrait selected in AgentDeck first. Otherwise show
[Blossie](https://chatgpt.com/dots/), one of OpenAI’s Dot characters.
Keep the pale, lobed silhouette and two eyes on small displays. A shared
Dot report never increases session counts. The
[Dot Creature Surface Design](docs/dot-creature-surfaces.md) defines the adopted
3D, 2D, paper, LCD-key, TFT, LED-matrix and text adaptations, their implementation
status, and the shared relationship grammar. Direction, kind, stage, report age
and provenance must survive simplification. A Dot report is not target-side
acknowledgement, and an unverified target must not be attached to a real creature.


---

## 7. Hardware surfaces

Each panel has its own pixel grid, dynamic range, and refresh rate. Designs MUST respect them.

| Surface              | Resolution   | Constraints                         | Aesthetic                          |
|----------------------|--------------|-------------------------------------|------------------------------------|
| macOS menubar        | 22pt height  | 1px alignment, monochrome glyph     | Native, calm, identical to Apple   |
| macOS popup          | 360×520      | Vibrant blur, dark mode default     | Aquarium-deep, kelp accents        |
| macOS Session Island | Notch housing + wings, ≤ 680pt open | Hangs from the camera housing; one fixed window | Housing black, state colour only (§5.15) |
| iPad full UI         | 2160×1620    | Touch, 44pt min targets             | Sand background, full color        |
| Lenovo Tab dashboard | 1920×1200    | Always-on, slight burn-in risk      | Dark ink ground, calm motion       |
| Ulanzi D200H / D200X  | Logical 960×540 | LCD keys, vendor-plugin delivery | Compact identity + readable state |
| Pixoo64 LED          | 64×64        | LAN HTTP, fragile GIF buffer        | Terrarium + tiny device-side loop  |
| iDotMatrix LED       | 32×32        | BLE, diffuser, constrained detail   | Numeric fleet summary + event creatures |
| Timebox Mini LED     | 11×11        | 121 LEDs, 4-bit packed color        | Expressive robot face / eyes       |
| TC001 LED            | 32×8         | RGB matrix, blocky                  | Multi-mark status strip            |
| IPS 10.1 office      | 1280×800     | Many pods/cards, glance distance    | Shape-coded state + text-first cards |
| TRMNL 7.5" native       | 800×480      | 1-bit, fixed card capacity          | Priority grid + exact hidden-state counts |
| ESP32 round AMOLED   | 360×360      | Round mask, low brightness          | Single creature centered           |

Dot-matrix agent marks are generated from `design/brand/*.svg`; event scenes preserve their geometry. Timebox Mini is the agents' collective face: eye poses and expressions convey activity, attention (approval, choice and diff review each have their own amber face), responses, errors, delegated subagent work, CI waits and an empty desk; the bottom row stays clear instead of adding population-count dots. It is an original robot face, not a redrawn provider mark. iDotMatrix keeps a large official creature above a single readable status/count line. Activity categories (working sessions, background jobs, child agents, CI waits) hold for six seconds each, with a creature that actually owns that category. Human attention and errors preempt immediately; a concurrent error keeps a red corner cue. Background counts are separate from children and partial totals carry a plus sign. Conversation and arrival scenes last at most six seconds before live activity returns. Node and Swift share generated pixel frames and executable parity tests. These expressive displays permit eye blinks and event-driven movement; only amber attention modulates status brightness. The Timebox face may add small, fixed-intensity sand eye highlights and muted coral cheeks to quiet, working and conversational faces; eyes and mouth retain the semantic status hue. Message nods, greeting winks and speaking mouth shapes use paired poses so a 1.5-second BLE poll still sees their motion. There is no decorative species carousel: rotation is scoped to real owners of the displayed state. See [device semantics](docs/devices.md#idotmatrix-3232) for exact count and retention rules. Pixoo64 retains its existing renderer and transport policy.

---

## 8. Motion

- **Default ease**: `ease` (CSS native) for sub‑200ms; `cubic-bezier(0.2, 0.6, 0.2, 1)` for 200–500ms transitions.
- **Hover lift**: `transform: translateY(-1px)` over 120ms.
- **Pulse** (`mbPulse`): 1.1s ease‑in‑out infinite — opacity 1→0.55, scale 1→0.85.
- **Wiggle** (`mbWiggle`): 0.7s ease‑in‑out infinite, ±8° rotation, only on the creature when its session is awaiting.
- Page transitions, parallax, scroll‑hijacking: **disallowed**.

---

## 9. Voice & copy

- **Tone**: confident, slightly dry, no exclamation points. Speak like a senior dev who respects your time.
- **Tier labels**: `App Store` (always two words, capitalized) / `Developer` (capitalized) / `CLI` for the install path.
- **CTAs**: imperative, ≤4 words. "Get on App Store", "Run npx setup", "View on GitHub".
- **Korean**: 격식체 안 씁니다 — relaxed but precise. `~합니다` only for legal/footer. `~해요` and noun phrases everywhere else.
- **Japanese**: です/ます 体, but trim particles for kickers.
- **Numbers**: tabular nums in mono runs; never zero‑pad in display copy ("3 sessions", not "03").
- **Connection-state lexicon**: daemon-link status copy is fixed per device class — SSOT + full table in [`shared/src/connection-status.ts`](shared/src/connection-status.ts). Self-connecting clients (Apple/Android apps, ESP32 including TRMNL 7.5", TUI) name the phase they are actually in: `Searching for AgentDeck...` (compact `Searching...`) / `Connecting...` / `Reconnecting...` / `No WiFi`; retry button `Search Again`. Daemon-rendered passive displays (Stream Deck, D200H, Pixoo, Timebox, iDotMatrix) show only the terminal `OFFLINE` (+ `Open AgentDeck` CTA) — they never claim Connecting/Reconnecting they can't perform. Swift/Kotlin mirrors (`ConnectionLexicon`) must be updated with the TS SSOT in the same commit. The visual grammar is a near-black field on emissive/color displays (paper white on e-ink), muted cyan AgentDeck accent where color exists, one dominant status line, and at most one quiet supporting line; tiny pixel displays may reduce this to a static sparse badge. `OFFLINE` means the daemon transport is absent, while a live daemon with zero sessions remains a separate empty-roster state. Raw error detail appears only on a self-connecting screen after a concrete failed attempt, beside an actionable retry/manual-connect control; discovery without a target is status, not error.

---

## 10. Don'ts

- ❌ Pure `#000` or `#fff`. (The Session Island's `--ui-hardware-black` is the lone exception, §5.15.)
- ❌ A third typeface.
- ❌ Drop shadows on text.
- ❌ Gradients as backgrounds. (Radial glow under the hero visual is the lone exception.)
- ❌ Emoji in product UI.
- ❌ Animating kelp or coral. Only amber pulses.
- ❌ Hand-drawn SVG illustrations of hardware. Always use real photography or the placeholder pattern.
- ❌ Centering long-form copy. The lede is left-aligned, max 60ch.
- ❌ Borders on photos. Photos sit in a 16–18px radius frame with a 1px ink-at-10% rule, and that's it.

---

## 11. File map

```
DESIGN.md                                ← this file (spec)
design/
  tokens.css                             ← SSOT: all CSS custom properties
  tokens.js                              ← browser mirror of tokens.css (window.DT)
  components.css                         ← component rules (buttons, badges, kickers, …)
  patterns.css                           ← placeholder, hatch, divider patterns
  icons.jsx                              ← extended icon set
  brand/                                 ← AgentDeck app icon + 5 canonical agent SVGs
  lint.sh                                ← R1–R8 design rule checker
docs/design/
  Design System.html                     ← visual style guide
  Design Audit.html                      ← coverage matrix + parity grid
  data.js, creatures.jsx                 ← demo data for Design System.html
docs/design-mockups/
  Menubar Popup.html, E-ink *.html, …    ← interactive React prototypes
shared/src/design-tokens.ts              ← TS binding (mirror of tokens.css)
apple/AgentDeck/UI/Common/DesignTokens.swift   ← Swift binding
android/app/.../ui/theme/DesignTokens.kt       ← Compose binding
shared/src/session-state-presentation.ts ← session state → tone / colour / words (§2.7)
esp32/src/ui/product_palette.generated.h ← generated C++ token mirror (ESP32 has no hand binding)
esp32/src/ui/session_state.generated.h, apple/.../SessionStatePresentation.generated.swift,
android/.../util/SessionStatePresentation.kt   ← generated session-state mirrors
design/native-palette-baseline.json      ← ratchet: raw colours in native and renderer code may only go down
```

`design/tokens.css` is the **single source of truth.** Every other token file
(`tokens.js`, `design-tokens.ts`, `DesignTokens.swift`, `DesignTokens.kt`, plus
the embedded copies in the APME dashboard HTML, the Stream Deck PI
`design-tokens.css`, and the Build Health generator `scripts/generate-html-report.py`)
is a mirror — when CSS values change, all seven mirrors must be updated in the same
commit. Verify with `python3 design/verify-tokens-sync.py`; its footer prints the
count it actually checked, which is the number to trust over this sentence.

When adding a new component:
1. Define its tokens in `design/tokens.css` if you need new ones (rare).
2. Sync the new values into `tokens.js` + `design-tokens.ts` + `DesignTokens.swift` + `DesignTokens.kt` (and the embedded mirrors — `verify-tokens-sync.py` will catch misses).
3. Write the rule in `design/components.css`.
4. Add a specimen to the design-system viewer's Component lab (`agentdeck-design-system/viewer/`) so it renders on `/design-system/` for review. (`docs/design/Design System.html` is the legacy surface — do not extend it.)
5. Update this doc if it changes a principle.
