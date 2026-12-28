---
id: design.resources
title: Design Resource Map
description: Where every design asset lives, which copy is canonical, and which gate stops drift.
category: Design
locale: en
canonical: true
status: stable
owner: Design system maintainers
reviewed: 2026-12-28
revision: 2026-12-19
source_of_truth: design/RESOURCES.md
validators: [node scripts/build-design-system-viewer.mjs --check, python3 design/verify-tokens-sync.py]
---

# Design Resource Map

Design material is spread across several top-level directories on purpose —
each has one job — but only one copy of anything is canonical. This map is the
index. If a location or gate changes, update this file in the same commit.

## Canonical sources (SSOT)

The public navigation and its complete language picker (trigger, styled list,
locale copy, focus/keyboard behavior and viewport placement) are owned by
`scripts/pages-nav.html` and `scripts/pages-nav.css`. `sync-pages-nav.mjs` mirrors
them across the authored Pages surfaces; Build Health consumes the same sources.
The design viewer clones the actual closed control and open list for its
specimen. `DESIGN.md` §1.5 defines the component's dimensions and interaction
states; `.ad-lang` in `design/components.css` remains the legacy segmented
variant used by older design studies.

| Resource | Canonical location | Enforced by |
|---|---|---|
| Visual language spec | `DESIGN.md` | `design/lint.sh` (R1–R8, CI baseline in `docs/design-lint-baseline.md`) |
| Quota severity and display palette | `shared/src/usage-severity.ts`, bound to `design/tokens.css` | `pnpm generate-usage-severity`; shared boundary/contrast/mirror tests |
| Session state colour and words (every product surface) | `shared/src/session-state-presentation.ts`, bound to the `--session-*` tokens | `pnpm generate-session-state` (Swift, Kotlin, ESP32 C++ + the C++ token mirror); `session-state-presentation.test.ts` |
| Raw colours in native and renderer code (whole Apple app, Android/ESP32 Dashboards, TS key/Pixoo/TUI renderers) | `design/native-palette-baseline.json` | `node scripts/check-native-palette.mjs` / `scripts/__tests__/native-palette.test.ts` — the count may only go down |
| Color/type/spacing tokens | `design/tokens.css` | `design/verify-tokens-sync.py` (7 mirrors) |
| Component & pattern CSS | `design/components.css`, `design/patterns.css` | consumed verbatim by generators |
| Icons | `design/icons.jsx` | `scripts/design-sync-gen.mjs` transform |
| Product app icon | `design/brand/agentdeck-icon.png` (1254² transparent master; generation prompts and input identity in adjacent `agentdeck-icon.recipe.json`) | `pnpm generate-app-icons` (also called by `generate-icons`); `app-icons.test.ts` checks every active Apple, Android, web and plugin export, dimensions, pixels and alpha policy |
| Brand marks (agents) | `design/brand/*.svg` | `pnpm generate-creature-glyphs` / `generate-micro-glyphs` regression tests |
| Creature feature materials | `shared/src/brand-features.ts` selects exact contours from unchanged `design/brand/*.svg`; `scripts/generate-brand-features.mjs` emits JSON selectors and Swift/Kotlin feature data; creature/micro-glyph generators emit browser and cropped A8 layers | Source hashes, generated-data drift and two-background pixel checks distinguish opaque black eyes, teal highlights and white prompts from OpenCode’s true opening; shared monochrome policy preserves black eyes on light outlined creature bodies |
| Terminal creature cells | Canonical feature masks/materials → `bridge/src/tui/terrarium.ts` area sampler → `pnpm generate-tui-creatures` → Swift Device Preview cells | Generated-data drift and actual Swift/Node sample parity; same footprint and scale thresholds, bounded by terminal resolution |
| Brand type (Latin) | `bridge/assets/fonts/` (IBM Plex Sans, JetBrains Mono) | first consumer: bridge renderers |
| Brand type (CJK) | `design/fonts/` (IBM Plex Sans KR/JP, OFL) | `design/fonts/README.md` records origin |
| IPS10 underwater background | `design/ips10/ocean.png` (image generation; prompt in adjacent README) | `python3 design/ips10/encode_ocean.py --check` verifies the RGB565 flash consumer; native IPS10 previews verify live overlays |
| IPS10 creature reliefs | Canonical native `3d-residents.blend` plus `design/creatures/brand-features.generated.json` → `design/ips10/creatures.py` → three `*-relief.png` images and RGB565+A8 headers | `python3 design/ips10/encode_creatures.py --check`; baked feature pixels, native geometry and interaction checks |
| GitHub CI companion | Official Octodex original `assets/terrarium/ci-companion-source.png` → `build-ci-companion.py` / `ci-companion.blend` → Apple USDZ, Android GLB and Canvas sprite; official `design/brand/github.svg` feeds compact glyph generation; `shared/src/terrarium-rules.ts` owns session-bound orbit geometry | CI visual/micro-glyph drift, lifecycle/accounting vectors and native builds; actual visual acceptance remains separate |
| Real photography / captures | `assets/` (sources: `assets/hardware-photos/`) | `scripts/crop-hardware-images.mjs` crop table |
| Android LCD aquarium habitat | `assets/terrarium/aquarium-habitat.blend` | `assets/terrarium/export-habitat.py`; manual Blender export and on-device visual review |
| Native 3D aquarium study / TRMNL plate | `assets/terrarium/living-aquarium.blend` | `export-living-aquarium.py` / `export-paper-aquarium.py` in the same directory; native preview and panel review |
| Dot fallback | OpenAI’s [Blossie](https://chatgpt.com/dots/) [transparent portrait](https://images.ctfassets.net/8su2tbn87fck/3rbiYW92skiqHDD1vCpFgQ/855e637ffb8a0366eacefa9f11b671bd/blossie-portrait-3d.png?w=240&fm=png) in `design/brand/dot-blossie.png` | `scripts/generate-dot-portrait.mjs` derives the small portrait, contours and compact pixels. `assets/terrarium/build-dot-pearl.py` uses the contour for Android’s bundled mesh. A manually imported portrait has priority. OpenAI retains the rights to its artwork. |
| Personal agent portraits | OpenClaw, Hermes, Gemini and Claude Duet in `design/brand/` | On macOS the connectors can crop Hatch and Pieup from the verified local Muse and Pickle installations. No local application assets are bundled. `shared/src/assistant-portrait-mac.ts` falls back to the app icon when a character is absent. |
| Personal agent 3D residents | `apple/AgentDeck/Terrarium/PersonalSwimmer.swift` builds the RealityKit meshes in code; `assets/terrarium/build-personal-swimmers.mjs` writes the matching Android `gemini.glb`, `claude-duet.glb`, `muse.glb` and `pickle.glb` | Original geometry that depicts characters owned by Google, Anthropic and the makers of Muse and Pickle. No file from those apps is included. Gemini reuses the color badge from `external-task-art.generated.ts` as its texture. Confirm that each likeness may ship before a store submission. Run the Node builder after changing either file and review both renderers. |
| Dot companion surface contract | [docs/dot-creature-surfaces.md](../docs/dot-creature-surfaces.md); native references `DotCompanionView.swift` / `DotAquariumResident.swift` | Docs/catalog checks; `DotDirectHostingTests` checks current native behavior. Shared vector/pixel/paper assets and native/remote renderers are implemented; per-surface acceptance is recorded in the creature audit linked below. |
| Background jar buddies | Apple `BackgroundWorkPresentation` / `BuddyPaths` in `AquariumResidents.swift` / `TerrariumRenderer.swift` | `generate-background-presentation.mjs` exports dimensions and Canvas paths to Kotlin; `assets/terrarium/export-android-background-buddies.py` mirrors native meshes, with source and GLB digest checks in the generator. `BackgroundWorkTest` verifies lifecycle and orbit behavior. |
| Native 3D agent residents | `assets/terrarium/3d-residents.blend`, built from `design/brand/*.svg` | `build-3d-residents.py` + `export-android-residents.py`; Apple import and Android asset tests |
| Hermes mermaid adaptation | `assets/terrarium/hermes-mermaid.blend` + `build-hermes-mermaid.py` | USDZ for Apple; the Android skinned GLB is committed under `android/app/src/main/assets/residents/`. The portable export is a build output. `HermesAquariumTests` verifies import, articulation and lifecycle. Original Nous girl brand geometry stays in `design/brand/hermes.svg`. |
| Hermes hinged scallop home | `assets/terrarium/build-hermes-shell.py` → `hermes-shell.blend`, Apple USDZ and portable GLB | `HermesAquariumTests` verifies the imported hinge, fixed basin, sequential emergence/return, paused pose and closed-shell inspection. Apple and Android consume the sealed, bedded shared shell. Blender renders are geometry evidence; device review remains separate. |
| Hermes 2D mermaid (terrariums without 3D) | `scripts/generate-hermes-mermaid-2d.mjs` → `assets/terrarium/hermes-mermaid-2d.svg` | The official Nous girl head (paths unchanged, crop faded) over a generated kelp tail. One geometry generates the TS/Kotlin path data, the ESP32 42×60 and Pixoo 28×40 layer masks; `--check` gate in `hermes-mermaid-2d.test.ts`. Non-terrarium surfaces keep the plain mark. |
| Hermes Android aquarium resident | `export-android-hermes.py` → `android/app/src/main/assets/residents/hermes.glb` | The bundled mermaid in its rest pose, heavy meshes decimated (~13k vertices, ~1.8 MB), normalized into the residents' 1-unit frame. Skinned articulated template animated by `AquariumResidents.kt`; `AquariumResidentsTest` checks its root and size. |
| Hermes connected character candidate | `build-hermes-character.py` → `assets/terrarium/hermes-character.blend` (build output, not committed; reviewed copy in the `assets-hermes-character-candidate` prerelease) | Editable CC0-topology adaptation, USDZ/GLB and RealityKit import/snapshot tools. Review candidate only; original-face and surface-quality gates remain incomplete in `docs/hermes-agent.md`, #428. |
| Hermes reconstruction study | `assets/terrarium/reconstruct-hermes.py` + `evaluate-hermes-reconstruction.py` | Pinned TripoSR method comparison only; ignored diagnostic GLB/renders. No app asset replacement. Research and rejection criteria: `docs/hermes-agent.md`, #428. |
| Published image crops | `docs/media/` | regenerated from `assets/`, never hand-edited |
| Current habitat captures and labeled composites | `docs/media/current/manifest.json` | Per-asset source revision, evidence type, input hashes and transformations; original photos remain intact. Composite images are presentation previews, not physical-device verification. |
| Doc-to-viewer binding | `agentdeck-design-system/catalog.json` | `pnpm design-system:check` |
| Documentation coverage | `catalog.json` → `coverage.scan` / `coverage.exclusions` | `pnpm design-system:check` — a `docs/*.md` that is neither cataloged nor excluded-with-a-reason fails the build |
| Pages global nav (GNB) | `scripts/pages-nav.html` | `scripts/sync-pages-nav.mjs --check` (CI: design-system.yml) |

## Token mirrors (never edit without the CSS)

`design/tokens.js` (browser) · `shared/src/design-tokens.ts` (TS) ·
`apple/AgentDeck/UI/Common/DesignTokens.swift` · Kotlin `DesignTokens.kt` ·
embedded copies in the APME dashboard HTML, the Stream Deck PI CSS, and the
Build Health generator's `:root` (`scripts/generate-html-report.py`).
`python3 design/verify-tokens-sync.py` diffs all seven against `tokens.css`.
It also checks shared `:root` declarations on the overview, Devices, site and
gallery pages and in the web flasher. Page-local names are independent. The
Devices page uses the smaller `--s-4` gutter at widths up to 640px.
ESP32 has no hand binding: `esp32/src/ui/product_palette.generated.h` is
generated from the TS mirror by `pnpm generate-session-state`, and its drift is
gated by that generator's test instead.

## Third-party brand provenance

Agent marks identify compatible third-party tools; they do not imply sponsorship
or endorsement. Preserve the exact upstream geometry and the source record below
when regenerating constrained-device masks.

The original six monochrome SVG marks in `design/brand/` come from one upstream package —
`@lobehub/icons-static-svg@1.94.0` (MIT), npm integrity
`sha512-Inx1TYkjLH6YeHOIHeVW9+OM/xxRnk8TmcQVKquFUDBmE3X9sUuRGt7kALrrDBNNAbrWz7Qq6fAiFj9E9Mmw9Q==`.
This table used to hold Kiro alone, which read as though Kiro were the one mark
with a licensing question; the other five were simply undocumented. They stand
or fall together, and they stand: the path geometry of the original six is byte-identical
to upstream (verified 2026-08-16 against the packed tarball; `kiro.svg` differs
only by a trailing newline and `antigravity.svg` only by a self-closing `<path/>`).

The Gemini and Copilot CLI badges use unmodified SVGs from that same package.
The [MIT notice](LobeHub-LICENSE.txt) identifies the [upstream release](https://github.com/lobehub/lobe-icons/blob/v1.94.0/LICENSE).
Run `pnpm generate-external-tasks` to update the device assets. The generator
renders 96-pixel PNGs for app and key displays, 32-pixel LCD artwork stored
in firmware flash, 16-pixel portraits and 8-pixel matrix tiles. The monochrome
Copilot mark uses Tide 50. Each display shows state separately from the mark.

[Claude Duet](https://apps.apple.com/us/app/claude-duet-by-anthropic/id6803276000)
uses two linked loops on orange. The file `claude-duet.svg` preserves the
[Android adaptive foreground](https://techdevnotes.com/api/app-icons/file?store=google&app=com.anthropic.aibo&version=1.261217.17&file=adaptive_foreground-76eb5956.svg)
from Anthropic’s `com.anthropic.aibo` version 1.261217.17, retrieved on 2026-12-28
(SHA-256 `a39ac43cc7cb42f93bbd21c2d017f93242b4a573ca741b236684d3480887d947`).
Anthropic retains the rights to the artwork. The generator trims the launcher
padding, omits the separate background and preserves both paths. Android
paper displays, the native preview and ESP32 use the same 32-pixel mask,
which leaves both dark loops clear of ink.

The trademark column is a *statement of whose mark it is*, not an open question
per row. Nominative use — naming a tool AgentDeck interoperates with — is the
posture for all of them equally, and none of the holders has granted or been
asked for anything beyond that.

| Mark | Upstream file | Trademark holder |
|---|---|---|
| Claude Code | `icons/claudecode.svg` | Anthropic |
| Claude Duet | Android adaptive foreground in `claude-duet.svg` | Anthropic |
| Gemini | `icons/gemini-color.svg` | Google |
| GitHub Copilot CLI | `icons/githubcopilot.svg` | GitHub, Inc. |
| Codex | `icons/codex.svg` | OpenAI |
| Antigravity | `icons/antigravity.svg` | Google |
| Antigravity full-color texture | [Official press PNG](https://antigravity.google/assets/image/brand/antigravity-icon__full-color.png), captured 2026-09-23; `antigravity-color.png` is byte-identical | Google |
| Kiro ghost | `icons/kiro.svg` | Amazon.com, Inc. or its affiliates |
| opencode | `icons/opencode.svg` | the opencode project |
| OpenClaw | `icons/openclaw.svg`; full-color `icons/openclaw-color.svg` pins teal pupil color (`#00E5CC`) while the monochrome file remains the geometry source | the OpenClaw project |
| z.ai | `https://z-cdn.chatglm.cn/z-ai/static/logo.svg` (captured 2026-09-20; `zai.svg` stores the Z strokes verbatim, mark without the upstream app-icon plate) | Z.ai / Zhipu AI |
| Hermes Agent / Nous girl | `icons/hermesagent.svg` | Nous Research |
| GitHub CI helper / Invertocat | [Official logo archive](https://brand.github.com/GitHub_Logos.zip), `GitHub Logos/SVG/GitHub_Invertocat_Black.svg`, captured 2026-10-05; `design/brand/github.svg` is byte-identical | GitHub, Inc. |

The GitHub source is the current Invertocat integration mark linked from the
[GitHub Brand Toolkit](https://brand.github.com/foundations/logo). Its SHA-256 is
`693d7abe6f899646cc2e96856723b45e95f71885a54910b2749f6decdf7e1ee1`;
the downloaded archive is
`e2a67d6cc51d990a52c46c1cf6bcab688db4830982174bca50e0be7a5c2f3194`.
Keep the source geometry and aspect ratio intact when generating compact CI
helper masks. The helper represents GitHub CI associated with an existing
session; it is not an agent or a separately controllable session.

Hermes was verified against the same pinned tarball on 2026-09-30. The
current upstream desktop brand component and icon generator use the Nous girl
(`NousResearch/hermes-agent@16c59d0e`, `assets/nous-girl-{black,white}.svg`).
The CLI also uses a caduceus; the repository's older winged-messenger sprite
has no confirmed current UI caller. Those are research references, not
alternative generated masks. Preserve the official face geometry in
`shared/src/svg-renderers/hermes-brand.ts`; its regression test compares every
path against `design/brand/hermes.svg`. Native/matrix rollout is tracked in #423.

Re-verify a mark against upstream with:

```bash
npm pack @lobehub/icons-static-svg@1.94.0 && tar xzf lobehub-icons-static-svg-1.94.0.tgz
diff package/icons/<name>.svg design/brand/<name>.svg   # path data must match
```

## Derived / consumer surfaces (safe to regenerate, never edit)

| Surface | Built from | By |
|---|---|---|
| GitHub Pages **Design System viewer** | `catalog.json` + bound Markdown + `design/tokens.css` | `pnpm design-system:build` |
| `.design-sync/` + `_ds_gen/` | `design/*.css`, `design/icons.jsx` | `scripts/design-sync-gen.mjs`, `design-sync-previews.mjs` (see `.design-sync/NOTES.md`) |
| App Store screenshots `apple/appstore-submission/screenshots/{en,ko,ja}/` | `screenshots-raw/` captures + captions | `scripts/compose-appstore-screenshots.py` |
| App Store previews | demo feed (`scripts/appstore-demo-orchestrator.mjs`) | `scripts/record-appstore-previews.sh` |
| Marketplace listing assets | plugin renderers (`SessionSlotManager` → `renderSlotConfig`, dial renderers) | `pnpm exec tsx scripts/generate-elgato-marketplace-assets.mts` |
| GitHub Pages **`/flash/`** (browser ESP32 flasher) | `tools/web-flasher/` (Vite app) + the release's `manifest.json` and merged images | `pnpm flash:build`, then the Pages workflow's *Fetch firmware for the flasher* step (`scripts/fetch-flash-firmware.mjs`) |
| `dist/flash/THIRD-PARTY.txt` | the installed `esptool-js` / `pako` / `atob-lite` / `tslib` licence + NOTICE files | `scripts/generate-flash-third-party.mjs` |

## Reference-only surfaces (historical, superseded for publication)

`docs/design/Design System.html` and `docs/design/Design Audit.html` are the
original hand-built visual references. They remain linked from `DESIGN.md` as
mockup references, but the **published** design-system surface is the Pages
viewer (`/design-system/`), which renders the cataloged Markdown against the
live tokens. Do not extend the HTML files with new canonical content — bind new
documents through `catalog.json` instead.

## What the viewer indexes automatically

The Asset library page is built from the real files, not from a hand-written list —
so a regenerated mask or a new brand SVG changes the page without anyone editing
it. Eight groups: brand marks, generated dot-matrix masks, creatures, icons, brand
type, product marks and captures, hardware photography, and reference surfaces.

Two rules keep it honest. Images at or under **1 MiB** are copied into the published
build and render inline; anything larger becomes a pointer card that links to the
source, so the Pages artifact never turns into an image host (`assets/` and
`docs/media/` together are ~80 MB). Directories are summarised with a real file
count and byte total read at build time, never a number typed into a doc.

### `/flash/` — gates it is already inside

The flasher is a **Vite app, not a self-contained HTML file**: esptool-js is an
npm package with runtime dependencies, and the CDN ban means something has to
bundle it. `tools/creature-simulator/` is the same shape and the same precedent.

Two consequences worth stating, because both are easy to get wrong:

- **`design/lint.sh` prunes `./tools/creature-simulator` but NOT
  `./tools/web-flasher`.** The flasher is inside the lint scope, so it must stay
  token-clean — no raw hex, no `#fff`/`#000`, IBM Plex and JetBrains Mono only.
  Written clean rather than added to the prune list.
- **Its GNB is generated**, like every other Pages surface: markup markers in
  `tools/web-flasher/index.html`, CSS markers in `tools/web-flasher/style.css`
  (a linked stylesheet, so the two markers live in different files — same split
  as the design-system viewer). `node scripts/sync-pages-nav.mjs --check` gates
  it. Editing either marked region by hand is what the checker exists to catch.

Because the flasher owns nothing under `docs/`, it adds no `catalog.json`
coverage decision. `docs/esp32.md` (already cataloged) carries its documentation.

## Rules of thumb

1. New numeric/visual truth starts in a canonical file above, then mirrors
   outward behind a gate — never as a per-surface literal (AGENTS.md
   "Cross-platform rules are SSOT-first").
2. New design documentation gets YAML frontmatter and a `catalog.json` entry so
   the viewer publishes it; `docs/design/` HTML is frozen.
3. Anything under a "Derived" row is disposable output: fixes go to its source.

`shared/src/dot-appearance.ts` defines the user portrait format and budgets.
`shared/src/dot-portrait.generated.ts` holds the bundled fallback.
Run `pnpm generate-dot-contract` to regenerate the native copies.
See [Dot Creature Surface Design](../docs/dot-creature-surfaces.md) for the display rules.

Creature coverage and panel-specific acceptance: [surface acceptance](../docs/devices.md#creature-surface-acceptance). Local captures remain diagnostics, not published assets.
