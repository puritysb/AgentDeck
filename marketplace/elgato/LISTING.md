# AgentDeck — Elgato Marketplace listing

> **Live since 2026-07-28.** The product page is at
> <https://marketplace.elgato.com/product/agentdeck-dce3806b-176e-40f2-be7d-e029bec0f464>,
> and lists **2.1.1**, published 2026-11-24 and checked 2026-12-06. Earlier: `1.8.1`
> (2026-10-13), `1.8`
> (released 2026-10-08 per the public product page, read 2026-10-11), `1.6`
> (2026-10-03, 758.41 KB), `1.3`, `1.2` and `1.0.6`
> (2026-08-18), `1.0.5` (2026-08-10), `1.0.4` (2026-08-05), `1.0.3` (2026-07-31)
> and `1.0.2` (2026-07-28).
> This file stays the source of the listing copy and asset inventory for future revisions.

## 2.1.2 — prepared locally for review (2026-12-06)

Use the existing product in Maker Console. In Versions, upload
`bound.serendipity.agentdeck.streamDeckPlugin`, paste the release notes and
leave automatic publication off. In the product listing, apply the description,
links, icon, thumbnail and three gallery images in the supplied order.
[Listing fields](2.1.2/listing.json) · [Image order, dimensions and package SHA-256](2.1.2/media-selection.json)

The second gallery image pairs photos of the three devices with renders of the same
OpenClaw turn. D200H uses the Ulanzi plugin. The third image shows the Stream Deck +
touch strip. On review, check all four encoders on the DRM-processed build
before manual publication. Spoken replies for consecutive turns require a Mac
daemon with per-run playback and spoken replies enabled.

## 2.1.1 — submitted 2026-11-16

Maker Console accepted package 2.1.1.0 with automatic publication off. The
public version list still reported `review` on 2026-11-21.
[Submission source and package hash](../../RELEASING.md#stream-deck-and-ulanzi-211-marketplace-submissions)

## 2.1 — published (2026-11-06)

Created as a new version from the official
[2.1.0 package](https://github.com/puritysb/AgentDeck/releases/tag/streamdeck-v2.1.0),
SHA-256 `b2b19fa3f6f15c7869bfaefbf9256a42361ab9fe9011f9bd0b8d34951e3d146f`.
Maker Console parsed **2.1.0.0, SDK 3, DRM Yes, Stream Deck+ dials Yes, default
profiles Yes**. Versions shows **2.1 Pending review**, with **2** published.
Automatic publication is **off**. The release notes are in the
[2.1.0 listing](2.1.0/listing.json); listing media are unchanged from 2.0.
After approval, verify the DRM-processed package's encoders before publishing manually.

## 2.0 — published (submitted 2026-11-02)

The product page lists 2 as published, with the record created 2026-11-02T11:43Z.
The submission notes below are unchanged.


The owner approved the permanent deletion of the old **1.8.2 pending submission**
to unblock this replacement. Published **1.8.1** remains unchanged.

Uploaded the official [2.0 CI package](https://github.com/puritysb/AgentDeck/releases/tag/streamdeck-v2.0.0),
SHA-256 `f59015c4dafb160555bb883cf24e33392fb5c983714eb3f12a351beb8b8f0ab8`.
Maker Console parsed **2.0.0.0, SDK 3, DRM Yes, Stream Deck+ dials Yes, default
profiles Yes**. After submission, Versions shows **Pending review · 2**;
automatic publication is **off**.

The [2.0 copy](2.0.0/listing.json), canonical 288px icon, thumbnail and three
current production-renderer gallery images are saved. The gallery also contains
the recent 144.033-second, 6,132,346-byte product tour from #658, within the
portal's observed 50 MB limit. This is a whole-product introduction, not new
physical Stream Deck acceptance. See the [selected assets](2.0.0/media-selection.json).
After approval, verify the DRM-processed package before manual publication.

## 1.8.2 — submitted October 28; superseded November 2

Uploaded the official
[1.8.2 CI package](https://github.com/puritysb/AgentDeck/releases/tag/streamdeck-v1.8.2)
(source `122b4c9c`) through Versions → Create version. Its SHA-256 is
`c8a0c3e71ceff02566dd89283a836e2f689777255d5082d5667036397254aca7`.

Maker Console parsed it as package 1.8.2.0, SDK 3, DRM Yes, Stream Deck+ dials
Yes and default profiles Yes. "Automatically publish after being approved" is
**off**. After a reload, Versions shows **1.8.2 Pending review**, with 1.8.1
still Published.

After approval, check the encoders on the DRM-processed package before the
manual publish.

## 1.8.0 — public on the Marketplace (2026-10-08)

The official [1.8.0 CI package](https://github.com/puritysb/AgentDeck/releases/tag/streamdeck-v1.8.0)
is public (source `4168e572`, package 1.8.0.0, SDK 3). Downloaded package SHA-256:
`ec0814da259c8ce8dbecb11d60e23299d84dbe8ad87cf537514db32c1daa3575`.
The embedded runtime matches the locally tested and installed final candidate.

Maker Console confirms **1.8 Pending review** after the owner-authorized deletion
of pending 1.7 and upload of the exact official CI package on 2026-10-06.
Package 1.8.0.0 uses SDK 3 with DRM enabled; automatic publication is **off**.
A transient withdrawal error toast appeared, but reloading confirmed 1.7 was
deleted before creating 1.8. Public 1.6 and the unrelated historical 1.4 Ready to
publish record are unchanged. Physical deck operation remains waived for 1.8.0;
code/headless-controller checks passed. After approval, review of the DRM-processed
package through code/simulator checks and final publication remain separate steps.
The local receipt is `diagnostics/delivery-180/elgato-180-submitted.json`, with the
matching PNG capture retained alongside it.

The public product page shows **Version 1.8, released 2026-10-08** (read
2026-10-11). Automatic publication was off, so the release was a manual publish;
whether the DRM-processed encoder acceptance ran before it is not recorded here.

## 1.7.0 — submitted for review (2026-10-04)

Uploaded the exact package from successful
[Stream Deck release CI](https://github.com/puritysb/AgentDeck/actions/runs/37164391977),
source `2ee27840`, package version **1.7.0.0**, SDK 3 and DRM enabled.
Maker Console shows **Pending review · 1.7**. Automatic publication is off;
the processed-package encoder review loop remains required before publication.
Published 1.6 remains available, and the unrelated old 1.4 Ready to publish entry
was left untouched.

Release notes describe Hermes read-only sessions, Codex credits, compact z.ai
cards, Luna labels and persistence of manually selected usage providers.

## 1.6 published and public (2026-10-03)

Maker Console showed **Ready to publish · 1.6**. The processed-package checks
and subsequent owner confirmation of physical operation are recorded in the
[1.6 submission receipt](../../docs/devlog/entries/2026-09-28-store-submissions-160.md#follow-up-physical-confirmation-and-crema-captures).
The authorized Release action changed the 1.6 row to **Published**. The public
Marketplace immediately showed **Version 1.6 · Oct 3, 2026 · 758.41 KB** and the
1.6.0 release notes. The older 1.4 review entry was left untouched. No new binary
was uploaded or rebuilt for this publication.

## 1.4.0 ready to publish — processed-package check (2026-09-24)

Signed-in Maker Console shows **1.4 Ready to publish** and **1.3 Published**.
The official processed package was downloaded (774,880 bytes; SHA-256
`3f85af9d7619c8dcaa32af25c4f213f5fec8bc4c48a127ce7f138f80a1c9824f`)
and installed through Stream Deck, which launched version `1.4.0.0`.
The Stream Deck+ editor renders four encoder regions and z.ai 5h/MCP labels
with the Node development daemon.

With the delivered macOS 1.3.2 Swift daemon, E2 and E3 both rendered Codex 7d
usage. The `streamdeck-v1.4.0` source explicitly permits this when only one
usage provider is available; it is not evidence of a duplicate-selection bug.
Multi-provider selection/cycling and physical rotation/press/touch remain to
be verified. Keep publication held for
[#349](https://github.com/puritysb/AgentDeck/issues/349); installation and visual
rendering alone do not pass the four-encoder gate. No new upload or public
release was performed.

## 1.4.0 submitted for review (2026-09-21)

Uploaded the official [Stream Deck release](https://github.com/puritysb/AgentDeck/releases/tag/streamdeck-v1.4.0)
from CI run `35548111974`, SHA-256
`6f00b544cb4a25a3388ae7b6f7287b8d435228cf53469fd752e13c93478d33ce`.
Maker Console parsed `1.4.0.0`, SDK 3, DRM enabled, macOS 26+ and Windows 10+.
After submission, the version row reads **Pending review · 1.4**.
Automatic publication is off for the processed-package encoder verification.
The 1.3-specific waiver below is historical and is not a 1.4 verification receipt.

Submitted release notes:

> Adds optional z.ai Coding Plan usage to keys and usage dials, with reset countdowns and MCP tool-call usage where space permits. Improves provider selection and compact layouts. Fixes connection recovery when a daemon handshake stalls or a pending socket is replaced. Existing actions and profiles remain compatible. Requires the free AgentDeck daemon or macOS app; configure z.ai on the daemon that supplies usage.

## 1.3.0 publication (2026-09-15)

Maker Console showed `Ready to publish` for 1.3. Released under the existing
owner authorization; the version row then read `Published`. The public page
still served 1.2 immediately afterward, so public propagation remains a separate
check. That public check completed at 12:43 KST on 2026-09-15: Version 1.3,
748.66 KB. No artifact was replaced and no new build was uploaded.

### Submission history (2026-09-12)

Submitted the official artifact from GitHub Actions run `34679062629`.
Maker Console verified version `1.3.0.0`, SDK 3, DRM enabled, macOS 26+ and
Windows 10+, then displayed `Pending review · 1.3`. Automatically publish after
approval is **off**. The description below was saved in General before
submitting this version.

**Owner follow-up on 2026-09-12:** publication after approval is authorized
without waiting for a separate DRM encoder check. This overrides the earlier
pre-publication gate for this release. Opening the `1.3` version cell exposes
Edit version; `Download version` is now available there. The automatic-publish
switch can be toggled locally, but `Submit for review` remains disabled, there
is no Save/Update action, and reopening the dialog resets the switch to off.
The setting change therefore did **not** persist. Keep the submitted review;
once approval exposes `Release`, publication is authorized without another
permission prompt. Do not describe this as automatic publication being enabled.
See [delivery tracking](https://github.com/puritysb/AgentDeck/issues/314).

**2026-09-13 verification:** `1.3` remains Pending review. Retoggling automatic
publication and reopening the dialog again returned **off**, so the console
still does not persist the change. The downloaded DRM-processed package is
766,627 bytes, SHA-256
`ac0f9750b25a9fc73070cd3f4a2253bff3a0fa81db6c0c9cad74281e9b7b987e`.
Installed that package into Stream Deck: daemon connection, 23 keypad actions
and four encoder registrations succeeded, and the normal Stream Deck preview
rendered live sessions and usage. Physical encoder rotation and the Stream Deck+
touch-strip appearance were not verified; do not call this a complete encoder
review loop. The owner's publication authorization above remains applicable.

```
AgentDeck 1.3.0 improves session and agent identity across the dashboard, adds OpenClaw plugin approval requests alongside tool approvals, and makes collaboration and connection recovery more consistent. Usage windows now reflect only the quota data actually reported by each provider. Bundled profiles cover Stream Deck, Mini, XL, +, and + XL. Requires the free AgentDeck daemon on the same computer.
```

## 1.2.0 submission (2026-09-02, uploaded · approved 2026-09-02T09:31Z · **published 2026-09-03**)

Released from Maker Console → Versions → `Release` on 2026-09-03 KST; the row reads *Published* and the product-page payload stamps `publish_date: 2026-09-02T21:39:41Z`. The DRM encoder loop below was skipped for this release on the owner's call.

Manifest version `1.2.0.0`, artifact `bound.serendipity.agentdeck.streamDeckPlugin`
from the `streamdeck-v1.2.0` GitHub Release (same bytes as `pnpm package`).
Upload with "publish after review" unselected and verify the DRM-processed
build's four encoders through the review loop before going live
(docs/streamdeck-layout.md). Version-notes copy for the console:

```
1.2.0 — Codex usage dial follows the windows the account actually exposes: Plus shows 5h and 7d, Pro shows 7d alone, and a lone window fills the vacant half with the subscription name instead of a dim placeholder. Approval keys now summarize the question so the object of a shell command survives truncation, and show the reason approval was demanded.
```

Submission target: **https://maker.elgato.com** (Maker Console → Publish).

> Maker Console Draft description synced to this file on 2026-07-21 (the "Getting
> set up" copy now leads with the live Mac App Store app). The submitted
> "Pending review" version is a separate snapshot and was left untouched.

## Store asset requirements

Per [Product Guidelines](https://docs.elgato.com/guidelines/products/), checked
against our files on 2026-07-20.

| Slot | Spec | Our file | ✓ |
|---|---|---|---|
| App icon | 288×288 PNG | `marketplace/elgato/1.0.2/app-icon-288.png` | 288×288 |
| Thumbnail | 1920×960 PNG | `marketplace/elgato/1.0.2/thumbnail-1920x960.png` | 1920×960 |
| Gallery | 1920×960 PNG, **min 3**, max 10 | `gallery-01-overview.png` · `gallery-02-session-keys.png` · `gallery-03-dials.png` (real hardware) | 3 × 1920×960 |
| Gallery video (optional) | 1920×1080 MP4, <250 MB | `agentdeck-elgato-review-demo.mp4` (or `apple/.../agentdeck-preview.mp4`) | 1920×1080, 33s, 5.2 MB |
| Product name | ≤30 chars | `AgentDeck` | 9 |
| Description | 250–1,500 per guidelines; console field allows 4000 | below | see check |

Plugin package: `dist/bound.serendipity.agentdeck.streamDeckPlugin` — rebuild with
`pnpm package`, which runs Elgato's `streamdeck validate` before packing.

## Version

Current: `1.8.1.0` published; `1.8.2.0` pending review (2026-10-28). The
paragraph below is the historical 1.0.4 record, and the Release notes section
below it is 1.0.4 copy.

`1.0.4.0` (product version `1.0.4`) — **published 2026-08-05**. It adds
Stream Deck XL and Stream Deck + XL as their own device models, brings the
Windows host controls to parity with macOS, and adapts the Codex usage encoder
to a single live rate-limit window. It follows `1.0.3` (published 2026-07-31),
which corrected Windows compatibility after the 1.0.2 manifest (public since
2026-07-28) incorrectly restricted installation to macOS. Stream Deck requires
the 4-part form; `scripts/verify-version-sync.mjs` pins it to
`<plugin package version>.0`. Marketplace versions are monotonic once
published, so the next submission must carry a version above 1.0.4.

## Platform

**macOS 26.0+ and Windows 10+.** Session keys and usage dials are
platform-neutral. Volume and Launcher now use host-specific implementations:
`osascript` / `open` on macOS, and built-in Windows PowerShell media keys plus
Start Apps/browser launch on Windows. AgentDeck's tested CLI/bridge baseline is
Windows 11.

## Description

```
AgentDeck turns Stream Deck and Stream Deck + into a live control surface for AI coding agents.

Session keys show Claude Code, Codex, OpenCode, OpenClaw, Kiro, and Antigravity activity: who is working, who needs your attention, and the latest tool or prompt. Select a session, answer supported approval requests, change its mode, or stop it.

Usage dials follow the windows Claude and Codex actually report, with reset countdowns. The other dials control system volume and launch your agent apps. Session keys and usage work on macOS and Windows; browser-tab focusing is available on macOS.

Profiles for Stream Deck, Stream Deck Mini, Stream Deck XL, Stream Deck +, and Stream Deck + XL are bundled and install automatically. The + XL uses four assigned dials; its two extra dials remain unassigned.

Getting set up
AgentDeck is a thin client and needs the free AgentDeck daemon on the same computer. On macOS, use the free AgentDeck app from the Mac App Store. On macOS or Windows, you can instead run:

npx @agentdeck/setup

Enable the integrations you use, then launch your coding agents normally. Some observed sessions provide monitoring only; controls appear when the integration supports them.

The plugin bundles no daemon and collects no analytics.

AgentDeck is independent and is not affiliated with or endorsed by Elgato, Anthropic, OpenAI, or other third parties mentioned. All trademarks belong to their owners.
```

## Release notes

As submitted and published for `1.0.4`:

```
Stream Deck XL and Stream Deck + XL are now first-class: both are recognized as their own device models, and the bundled profiles install for them the way they already did for Stream Deck, Mini, and Stream Deck +.

Windows now reaches parity with macOS for the host controls: the volume encoder uses the system media keys, and the launcher opens Start-menu apps with a browser fallback.

The Codex usage encoder adapts when only one rate-limit window is live: the remaining window keeps a proper slot with its own countdown instead of a dead placeholder.

Fixed: a session's detail view could show the model name belonging to the previously focused session, and the hold-to-talk VOICE key now completes the round trip to the host microphone.
```

The `1.0.3` notes, for reference:

```
Restores Windows Marketplace support, including Windows volume/mute controls and Launcher app/URL handling. macOS behavior is unchanged.
```

## Links

- Product: https://puritysb.github.io/AgentDeck/
- Support: https://github.com/puritysb/AgentDeck/issues
- Privacy: https://puritysb.github.io/AgentDeck/#privacy

## Submission files (XL + Windows parity revision — 2026-08-05)

- Plugin: `dist/bound.serendipity.agentdeck.streamDeckPlugin` (v1.0.4.0, macOS + Windows)
- App icon: `marketplace/elgato/1.0.2/app-icon-288.png`
- Thumbnail: `marketplace/elgato/1.0.2/thumbnail-1920x960.png`
- Gallery: the three `marketplace/elgato/1.0.2/gallery-*.png` files
- Demo video for `maker@elgato.com`: `agentdeck-elgato-review-demo.mp4` (1920×1080, 33 s, 5.2 MB) — kept out of the repo; source in the editing folder
- Optional gallery video slot: same demo, or `apple/appstore-submission/previews/macOS/agentdeck-preview.mp4`

## Review response (2026-07-25)

Elgato's first review asked for three things. This revision addresses them:

1. **White in-app icons.** The category icon was resized from the full-colour
   brand PNG, so it showed the colour aquarium mark. It is now generated as the
   white AgentDeck mark, matching the (already white) action icons —
   `scripts/generate-icons.mjs`, commit `480a00b3`. The plugin/Marketplace icon
   stays full colour.
2. **Product-page media.** The gallery is rebuilt from real Stream Deck hardware
   shots (below) instead of the earlier renders/raw photo.
3. **Demo video.** A 33-second demo is emailed to `maker@elgato.com` so the
   reviewer can verify functionality before re-review.

## Gallery sources (2026-07-25 revision)

The gallery leads with a brand overview slide, then real Stream Deck hardware
running the plugin, on the aquarium-tide canvas. Sources are the edited captures
re-encoded losslessly (compressionLevel 9) into `marketplace/elgato/1.0.2/`:

| File | Content |
|---|---|
| `gallery-01-overview.png` | Brand title slide — "AgentDeck · Live control for AI coding agents" (same art as the thumbnail) |
| `gallery-02-session-keys.png` | Real Stream Deck 15-key running session keys — "Sessions at a glance" |
| `gallery-03-dials.png` | Real Stream Deck + keys, touch strip, and dials — "Four dials, four jobs" |

**Do not reuse `docs/media/hardware-d200h-tc001-closeup.png` for Stream Deck
imagery.** Its touch strip reads VOL / PROMPT / USAGE / VOICE, and the Voice and
Prompt dials were removed in `f20af561` — it advertises features that no longer
ship. The same applies to any capture predating that commit.
