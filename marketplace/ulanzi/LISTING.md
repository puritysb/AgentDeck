# AgentDeck — Ulanzi Studio Marketplace listing

Submission target: **https://ugc.ulanzistudio.com** → `작품 업로드` (Upload work).
The original **1.0.0** entry #1064 was rejected/removed by Ulanzi support on
2026-07-22. The corrected **1.0.1** form, ZIP, and media were submitted after
the portal's main-file uploader began working later that day. AgentDeck now
appeared under `Works under review` with a generated `/contentView/32` link that
displayed an unrelated Chinese Profile work, `Douyin Live Studio` v1.0.0 — a
content-record mismatch reported in the original support thread with the
reproduction URL and AgentDeck UUID/category. **Resolved:** the published record
is `/contentView/1141` and resolves to AgentDeck.

**2026-10-28:** `/contentView/1141` now returns *Resource not found*. The public
listing moved to `/contentView/1239890184745660416` (found by searching the
Workshop for AgentDeck), which shows Version 1.8.1, D200/D200H/D200X, Category AI.
Links in the README, install guide, roadmap, Pages index and `@agentdeck/setup`
point to the new id; dated records below keep the id they observed.

## 2.3.0 — prepared locally for review (2026-12-06)

Open the existing AgentDeck work in the Workshop and upload
`com.ulanzi.ulanzistudio.agentdeck.ulanziPlugin.zip` as the main file. After
upload, set category AI, select D200, D200H and D200X LCD keys, and select
Windows and both Mac options. The uploader has reset these fields before.
Set the seven localized descriptions and the update note, then attach the square
cover and three 3:2 banners in order.
[Form fields and update note](2.3.0/listing.json) · [Seven listing translations](2.3.0/listing-locales.json) · [Image order, dimensions and ZIP SHA-256](2.3.0/media-selection.json)

The second banner compares the D200H with the two Elgato decks. The third shows
the Claude peer-inbox notice and the Antigravity locate key on the D200H.
Spoken replies for consecutive turns require a Mac daemon with per-run playback
and spoken replies enabled.

## 2.1.1 — public listing verified 2026-12-06

On 2026-11-16 the 2.1.1 ZIP replaced the previous review submission.
The [public Workshop listing](https://ugc.ulanzistudio.com/contentView/1239890184745660416)
shows version **2.1.1** for D200, D200H and D200X on Windows and Mac.
[Submission source and ZIP hash](../../RELEASING.md#stream-deck-and-ulanzi-211-marketplace-submissions)

## 2.1.0 — replaced the 2.0.0 review (2026-11-06)

Ulanzi QA reported missing key icons on 2.0.0 (#730). Their logs showed keys that
had no session drawing a near-black tile, not a rendering failure. 2.1.0 fixes that
with an OPEN SLOT card, bundles Japanese glyphs, and keeps Studio's launch
endpoint across reconnects (#731, #732).

After the owner signed in, **Edit review work** replaced the 2.0.0 main file with
the official [2.1.0 ZIP](https://github.com/puritysb/AgentDeck/releases/tag/ulanzi-v2.1.0).
The saved CDN file hashes to the release ZIP
(`60d2500933947f1584e8e95856b070803f017697fd81bcd5fcd455f8a1430855`).

The upload reset the form, so these were corrected before saving:
- All seven locales were restored to their 2.0.0 text.
- Dial and AU05 were deselected, leaving D200/D200H/D200X with Windows and both
  macOS options.

The update note describes 2.1. The QA thread received a reply-all asking for 2.1.0
to be reviewed instead. The public listing still serves the previously approved
version until approval.

## 2.0.0 — submitted for review (2026-11-02)

The [official 2.0 package](https://github.com/puritysb/AgentDeck/releases/tag/ulanzi-v2.0.0)
is public. Downloaded ZIP SHA-256:
`66cb4ca236a744666581ad03307cc24291cb99aa0354696c1101ad3bc397a83d`.
The package declares Version **2.0.0**, retains the immutable UUID, includes
WASM resvg and fonts, and contains no native runtime library.

After the owner signed in, **Edit review work** replaced the existing 1.8.2
review record with 2.0.0. The previous main file was removed before uploading
the official ZIP. **Save review changes → Confirm changes** returned one
**Works under review** record with the 2.0 update note.

The saved main file is
`/cdn/uploadPath/upload/2026/11/02/bba97392df6294468ad482c7957bea95.zip`.
Downloading that CDN file returns the exact official SHA-256 above. Reopening
the review form confirms **2.0.0**, immutable UUID, category **AI**, all seven
[locale pairs](2.0.0/listing-locales.json), D200/D200H/D200X and all three OS
variants. **Dial and AU05 are excluded**; D200X encoder support is not claimed.

The manifest import again reset every locale and selected unsupported devices;
these were corrected before submission and verified again from the saved
record. The new form caps summaries at 300 and details at 1,000 characters.
English was shortened from 1,223 to **904**; all seven locale pairs fit.

The new 2.0 cover and all three banners are saved. Mandatory portal crop/export
produces a **400×400 cover and 366×244 banners**; the previous banner has the
same 366×244 size. High-resolution source files and hashes remain in the
[media selection](2.0.0/media-selection.json). This is portal processing of the
approved artwork, not new physical 2.0 acceptance. The public baseline was
1.8.1; review submission does not establish 2.0 publication.

## 1.8.2 — submitted as a new review version (2026-10-28)

Created from the published 1.8.1 work with **Create review version**, using the
CI package from `ulanzi-v1.8.2` (source `122b4c9c`). Its ZIP SHA-256 is
`6afd42fa38ca829e6c6b62d074e853781c95599b5ebdd572920378c193631760`.

**The first submit saved the old main file.** The portal API
(`/api/api/myList?status=0`) still pointed at the previous ZIP. The fix was:
Edit review work → remove the main file → upload again → restore the locales →
Save review changes → Confirm.

The API then read back main file
`/cdn/uploadPath/upload/2026/10/28/038ebe389a32cf097d45216a46a258e2.zip`. The
downloaded bytes match the hash above, and devices read `D200,D200H,D200X`.

**The upload resets two things again.** It replaces every locale with the
manifest description, and it re-selects Dial and AU05. All seven locale pairs
were restored from the published copy, and Dial and AU05 were deselected again.
A success toast is not a server write; only the API readback counts.

Acceptance before submission was a D200H in Ulanzi Studio 3.4.4 on macOS. It
covered:

- keys on a new page;
- filling a row, adding to the next row, replacing a key and switching pages,
  with no blank or duplicate keys;
- plugin details showing 1.8.2.

Windows Studio remains unverified. Approval and publication are pending.

## 1.8.0 — submitted for review (2026-10-06)

Updated the existing 1.7.0 review record using **Edit review work**. Reopened it
and verified version 1.8.0, new CDN ZIP `50eb0d2bd061b72f368cdc58ea24d83b.zip`,
and all seven saved locale pairs against [1.7.0/listing-locales.json](1.7.0/listing-locales.json).
The upload again replaced localized copy and selected unsupported devices; both
were corrected before saving. D200/D200H/D200X and all three OS variants are
selected; Dial and AU05 remain excluded. Existing banner media is retained.

The update note covers per-session model/effort/mode, NOW cards, conversation-bound
OpenClaw MODEL/THINKING pickers, visible refusals and CI/creature improvements.
Claude, Codex and Hermes settings are explicitly read-only. Source is `4168e572`;
`ulanzi-v1.8.0` was pushed after the review record was verified, and its GitHub
package is public. Marketplace approval and publication remain pending.

## 1.7.0 — submitted for review (2026-10-04)

Created a new review version from published 1.6.0. The first submission was
interrupted by session expiry; after signing in again, one review record was
created and verified under **Works under review (1)**. All seven saved locale
pairs match [1.7.0/listing-locales.json](1.7.0/listing-locales.json). The uploader
replaced locale copy and selected unsupported devices; the final saved review
has D200/D200H/D200X selected and **Dial/AU05 excluded**. Hermes is explicitly
read-only. The existing banner and regenerated equivalent cover are retained.

Source `2ee27840`; tag `ulanzi-v1.7.0` was pushed after submission. The public
listing remains last verified at 1.6.0; review submission is not publication.

## 1.6.0 public — listing verification (2026-10-03)

The signed-in published-work record and the normal public listing at
<https://ugc.ulanzistudio.com/contentView/1239890184745660416> both show **Version 1.6.0**,
category **AI**, Windows/Mac and **D200, D200H, D200X**; Dial is not listed.
This confirms delivery of the [1.6.0 submission](../../docs/devlog/entries/2026-09-28-store-submissions-160.md).
No new upload or review replacement was needed. The exact approval time was not
exposed by the listing, so this is the verification date, not an approval date.
The older review receipts below are historical.

## 1.4.0 — existing review updated (2026-09-21)

Replaced the pending 1.3.0 review using **Edit review work**, then **Save review
changes** and **Confirm changes**. Reopened the record and verified version
`1.4.0`, ZIP `c323cd5e56288669ca0791917abcefa1.zip`, all seven canonical
Summary / Detailed introduction pairs, D200/D200H/D200X selected, Dial excluded,
and all three operating-system targets. Existing banners were retained.
The ZIP upload overwrote locale text and selected Dial; both were corrected
before confirmation. Approval remains pending; 1.2.0 is the last verified public
version. Tag `ulanzi-v1.4.0` was pushed after readback at `1c1f51b7`;
GitHub release run 35599883103 succeeded.

Update note:

```text
1.4.0 adds optional z.ai Coding Plan usage with reset countdowns and MCP tool-call usage, improves provider selection and compact layouts, and improves connection recovery. Includes the pending 1.3.0 agent identity, session-state and OpenClaw approval improvements. D200, D200H and D200X keypad support; encoder/Dial actions are not included. Requires the free AgentDeck daemon or macOS app. Configure z.ai on the daemon supplying usage.
```

## 1.3.0 — submitted for review (2026-09-12)

**2026-09-15 readback:** the public listing still reports 1.2.0. The private
portal session expired; its current approval state is unverified. The cached
review card and transient zero count before the login redirect are not evidence
of approval or rejection.

Created a review version from the published AgentDeck work. The portal confirmed
**Works under review (1)**; reopening that record showed version `1.3.0` and
UUID `com.ulanzi.ulanzistudio.agentdeck`. The public 1.2.0 listing remains the
delivered version until approval.

After uploading the ZIP, restored all seven Summary / Detailed introduction
pairs from the canonical locale sections below. Reopened the submitted record
and verified every pair exactly. D200, D200H and D200X are selected; **Dial is
off**. All seven languages and Windows, Mac ARM and Mac Intel are selected.
The signed-in owner's published-work list contained AgentDeck; the listing's
author display address is not evidence of a different owning account.

The submitted CDN ZIP `7ae4e162ad2441890dd6c84d758020c4.zip` was downloaded and
matched the locally packaged release byte for byte. SHA-256:
`eff83eaf05c101ea060567aa3b91096f71ac8d64183543c16ab5cfd4fcae55fc`.
The `ulanzi-v1.3.0` tag was pushed only after these submission checks, at
`04233b7223ede3c8f40ba2bcde9a0500828ea4e5`.

Update note:

```text
1.3.0 improves agent identity and session-state updates, supports OpenClaw plugin approval requests alongside tool approvals, shows only reported quota windows, and improves connection recovery. D200, D200H and D200X keypad support; encoder/Dial actions are not included. Requires the free AgentDeck daemon on the same computer.
```

## 1.2.0 — the aggregate resubmission (2026-09-02, submitted)

The store last saw 1.0.3, so this submission carries everything since: the
1.0.4 content (D200X keypad, Kiro/Kiro IDE/Antigravity marks, answerable
OpenClaw approval, de/es/pt locales, `AI` sub-category, refreshed media), the
1.0.5 packaging change (no native binary — the rasterizer is
`@resvg/resvg-wasm`, which removes the exact unsigned `.node` module the
Ulanzi Studio team reported Gatekeeper flagging on 2026-08-25, and shrinks the
archive from ~20 MB to ~1.4 MB), and the 1.2.0 behavior changes (OFFLINE
selected only on a real transport disconnect; usage keys compact same-provider
5H+7D windows instead of dropping a limit).

**What the portal actually held (measured 2026-09-02, against this file's
record):** the pending review record's update note was the *1.0.5* text — so
1.0.5 HAD been submitted at some point, replacing the 1.0.4 review version,
and this file's "1.0.4 under review" was one version stale. A review record is
edited in place, not withdrawn: the pencil on the *Works under review* card
opens **Edit review work** ("saving updates this review record"), which is the
supersede path — the trash next to it deletes, and is not how an update is
made.

**Submitted 2026-09-02 via Edit review work**, replacing the pending record
with 1.2.0: new ZIP (form prefilled Version `1.2.0` from the manifest and
confirmed "Plugin manifest parsed"), `Dial` deselected again (the form
re-selects every device on ZIP parse, exactly as it did for 1.0.4), all seven
language Summary / Detailed introduction pairs re-entered from this file's
canonical sections (the ZIP re-parse had reset them to one-line manifest
text), and the update note below (997/1000). Portal confirmed with a "Review
work updated" toast; the card now shows the 1.2.0 note. **Published on or before
2026-09-03**: the public listing now reads `Version：1.2.0` (read in a browser —
the page is client-rendered and `curl` sees no version), so 1.2.0 replaced 1.0.3
within a day of the in-place edit.

### Update note (portal field, one per submission)

```
1.2.0 replaces the 1.0.4 review submission and carries everything since 1.0.3.

New devices and agents: the D200X's 14 LCD keys run the same session UI as the D200H (its rotary encoders stay unclaimed — they need their own action). Kiro, Kiro IDE and Antigravity sessions draw with their own marks, and an OpenClaw permission prompt can be answered from the key, not just read.

No native binary any more: the SVG rasterizer is now WebAssembly, one file identical on every OS and CPU. This removes the unsigned .node module macOS Gatekeeper flagged in earlier archives, and shrinks the bundle from ~20 MB to ~1.4 MB.

OFFLINE now means only "the daemon is unreachable" — an idle daemon with no active session no longer draws the dark offline card. Usage keys follow the account's real limit windows: 5h+7d pairs share one key instead of dropping a limit.

German, Spanish and Portuguese localization added; Traditional Chinese corrected. Still a thin client: no bundled daemon, no USB HID access, no analytics.
```

## 1.0.4 — the catch-up submission (2026-08-24, submitted; superseded 2026-09-02)

**Superseded 2026-09-02**: review time outlasted two further versions, and the
portal shows the pending record had already been replaced in review by 1.0.5
at some point this file never recorded. On 2026-09-02 the pending record was
edited in place to 1.2.0 (see the 1.2.0 section above). Everything below
records the 1.0.4 submission as it was made — the form mechanics and field
limits applied unchanged to the 1.2.0 submission.

**Submitted 2026-08-24** as a *Create review version* against the published
1.0.3. Verified after the press, both halves: Personal Center reads
`Works under review: 1` (card shows the update note), and `contentView/1141`
still serves **Version 1.0.3 / Office / D200, D200H** — the published record is
untouched, exactly as the dialog promises. Portal-side values were read back
before submitting rather than assumed: all seven `Summary` / `Detailed
introduction` pairs matched this file's character counts exactly (中文 141/505,
English 260/988, German 260/982, Japanese 149/710, Korean 159/720, Portuguese
271/921, Spanish 270/943), and the update note measured 965/1000.

One thing the form does on its own and one it gets wrong: parsing the uploaded
ZIP prefills **Version `1.0.4`** from the manifest, and it pre-selects **every**
supported device — `Dial` included — so the device set has to be corrected by
hand on each submission. Deselecting it is not cosmetic: the plugin declares no
Dial support and the encoders are unimplemented. What it carries, and why each item is in a
storefront submission rather than only in a release:

- **`Devices: ["D200H", "D200X"]`** — the D200X keypad, requested in issue #174.
  Encoders stay unclaimed.
- **Kiro, Kiro IDE and Antigravity marks**, plus the OpenClaw approval that can
  actually be answered from the key. The published build predates all of it.
- **de_DE / es_ES / pt_PT locale files** — the listing has always demanded seven
  languages while the plugin shipped five, so German, Spanish and Portuguese
  users read an English palette entry and an English setup panel.
- **`zh_HK` corrected**: it still described a D200H-only plugin after the other
  four were updated in one edit.
- **Sub-category `Office` → `AI`**, and the seven-language Summary /
  Detailed introduction restored — the live record holds one sentence in every
  language, at 51 of 300 and 51 of 1000 characters in English.
- **New media** from `scripts/generate-ulanzi-marketplace-assets.mjs`
  (`marketplace/ulanzi/1.0.4/`): the deck face now spans all six agents on one
  page with no MORE key, the marks row shows six, and the hardware banner is
  cropped to the five *live* keys of the same photograph — the published one
  framed the whole face on a day when nine of fourteen keys were unassigned.

### Update note (portal field, one per submission)

```
1.0.4 adds the D200X. Its 14 LCD keys run the same session UI as the D200H — the layout sizes itself off the keys you actually placed — so both are now declared. The three rotary encoders are deliberately not claimed yet: they need their own action, and a plugin that half-supports a device is worse than one that supports fewer.

Also in this build:
• Kiro, Kiro IDE and Antigravity sessions now draw with their own marks
• An OpenClaw permission prompt can be answered from the key, not just read
• German, Spanish and Portuguese join the plugin's own localization (the palette entry, the setup panel and the H5 tutorial), and the Traditional Chinese description was corrected
• Listing copy and media refreshed: the deck shown now spans all six supported agents

Still a thin client: no bundled daemon, no USB HID access, no analytics. It needs the free AgentDeck daemon on the same computer — the Mac App Store app, or npx @agentdeck/setup on macOS and Windows.
```

## Published — 1.0.3 is live (measured 2026-08-24)

The listing is public at **<https://ugc.ulanzistudio.com/contentView/1239890184745660416>** and
carried in the Plugins category browse page. Personal Center reads
`Works under review: 0` / `Published works: 1`. Submitted 2026-08-07, so review
ran 17 days; the reviewer's 2026-08-14 "live next week" held.

**Updating is now a *new review version*, not an edit of the live record.** The
portal was rebuilt between 2026-08-08 and 2026-08-24. The published card's pencil
opens *Create review version*: "the published version stays unchanged and remains
available until the new version is approved." So the old rule — never touch a
record while it is in review — no longer applies to a published work: 1.0.3 keeps
serving while 1.0.4 is reviewed. The **delete** (trash) control sits next to that
pencil on the same card; there is no undo, and deleting is not how an update is
made.

The rebuilt form, field by field, because the portal is the only place these
constraints are written down:

| Section | Field | Constraint |
|---|---|---|
| 1. Upload assets | Main work file | compressed, ≤50 MB |
| | Cover image | **1:1** |
| | Banner 01 | required, **3:2** |
| | Banner 02 / 03 | optional, 3:2 |
| 2. Multilingual content | 中文 · English · German · Japanese · Korean · Portuguese · Spanish | submission writes **all seven**; *Copy English to current* seeds a tab |
| | Name | 40 |
| | Summary | **300** — card summary + search results |
| | Detailed introduction | **1000** — renders as *Overview* on the detail page |
| 3. Metadata | Category | Plugins |
| | Category (sub) | currently **Office** |
| | Version number / Unique ID / Additional link / Update note | update note 1000 |
| 4. Compatibility | Devices | D200 · D200H · D200X · Dial |
| | Systems | Windows · macOS (Apple Silicon) · macOS (Intel) |

Two gaps in the live record, read from that form rather than inferred:

- **Sub-category is `Office`.** The neighbouring AI-agent plugins — Ulanzi's own
  first-party *Codex Micro* (`github.com/UlanziTechnology/OpenCodexMicro`) and
  *Claude Code Usage* — are filed under **AI**.
- **All seven `Summary` / `Detailed introduction` pairs hold one sentence.**
  English measures **51 / 300** and **51 / 1000** characters ("Monitor and steer
  AI coding agents from your D200H."), Chinese 23. The full seven-language copy
  below was authored for the 1.0.0 form and is *not* what is published — the
  detail page's Overview is that one line, where Codex Micro's runs to features,
  environment, and installation steps. Restoring it costs no new writing.

Version drift to settle before the next upload: the published record declares
`D200, D200H` and ships the D200H-only manifest, while `plugin-ulanzi` in this
repository is three commits past `ulanzi-v1.0.3` with `Devices: ["D200H",
"D200X"]` at the **same version number**. The next submission is `1.0.4`.

## 1.0.3 — the setup tutorial lives in the panel, and it is live

Ulanzi's 2026-08-07 message asked for "an H5 setup tutorial added to the
plugin's configuration section so that new users can follow the instructions to
set up their environment and avoid getting stuck on the first step", and invited
a better suggestion. The better suggestion is that a picture of three steps
cannot tell a user *which* step they are stuck on. So the panel is a **live
stepper**: it probes the local daemon and marks each step done or current, which
turns "why are my keys OFFLINE?" into something the panel answers rather than
something the user has to infer.

- **Built on the SDK's own rails**, after reading the reference plugin: the
  inspector loads `libs/js/*` and calls `$UD.connect()`, and every string is a
  `data-localize` key resolved from the `Localization` map in `<language>.json`
  — the same files that localize the action in the palette, and the files your
  translators already know how to edit. Studio therefore owns the language.
  English stays in the markup so the panel is complete even if the socket never
  opens; `.uspi-wrapper` is deliberately not hidden-until-connected, because a
  configuration section that renders nothing is what opened this review.
- **The H5 page itself**: `property-inspector/tutorial.html`, opened from the
  panel with `$UD.openView('./property-inspector/tutorial.html', 900, 780)` —
  the same three steps with room to show macOS and Windows side by side, and the
  same live check. It closes itself with `window.close()`, per the SDK.
- Three illustrated steps — run the daemon, start an agent, fill the keys — with
  the real 5×3 D200H page drawn in step 3 so the payoff is visible before it
  happens. All artwork is inline SVG in the host's own colours; the package
  ships no image assets and the panel needs no network to render.
- **macOS / Windows tabs**, auto-selected from the webview's platform, and one
  click to copy `npx @agentdeck/setup`.
- **English, 简体中文, 繁體中文, 日本語, 한국어** — shipped as `en.json`, `zh_CN.json`,
  `zh_HK.json`, `ja_JP.json`, `ko_KR.json` in the SDK's own layout, covering the
  palette entry and both setup surfaces from one file per language.
- The check now works against **both** daemons. 1.0.2 claimed `/health` was
  readable cross-origin; that is true only of the macOS app's daemon — the Node
  CLI daemon sends no `Access-Control-Allow-Origin`, so the panel's fetch was
  blocked and it reported "no daemon" on exactly the setup Ulanzi tests on
  Windows. Fixed on both sides: the daemon gained a secret-free
  `GET /setup-status` that answers cross-origin (`/health` cannot — it carries
  the pairing token), and the panel falls back to a `no-cors` reachability probe
  for older daemons, which proves step 1 and says plainly that it cannot confirm
  step 2 rather than guessing.

The copy was then audited against the code rather than against intent, which
corrected three claims: the layout spreads over **the keys the user actually
placed** (`positions()` → `buildSessionDeck`), not over the whole page from one
drag; the Mac App Store app needs **macOS 26+** and is not offered on every
storefront, so the terminal path is presented as an equal path rather than a
fallback; and ChatGPT-desktop Codex sessions are picked up **once the Codex hooks
are registered** — automatic on the terminal path, a consent step in the
sandboxed App Store app.

Guarded by `plugin-ulanzi/src/__tests__/property-inspector.test.ts`: the manifest
must name a file that exists, the SDK libraries and the H5 page must be present
and referenced, every `data-localize` key and runtime lookup must resolve in
every shipped language, each language must stay key-aligned with English, every
localizable element must carry English text (so an unreachable Studio costs the
translation and nothing else), the `{port}` placeholder must survive
translation, and neither surface may read `pairingToken`.

## 1.0.2 — Property Inspector (the actual fix for the review feedback)

The tester screenshot attached to Ulanzi's 2026-08-05 message showed the real
shape of the problem, and it was not an empty deck: the bottom row already
rendered live session tiles (`IDLE / AgentDeck / opus-4.8`), so that machine had
a daemon and a Claude session. The six keys above showed Ulanzi Studio's own
placeholder — **"Setup … Click for guide"**, which is not our string — and
clicking it opened nothing.

Cause: the action declared no `PropertyInspectorPath`. Every plugin in the SDK
examples declares one; without it Studio has no panel to open. That is literally
"there are no instructions provided".

So 1.0.2 adds `property-inspector/inspector.html`: getting-started steps for both
daemons plus a live check against `/health` (which the panel could only read on
the macOS app's daemon — see 1.0.3 above for the CORS correction). It borrows the host's `uspi.css` so
it reads as part of Studio rather than painting our palette — that vendored file
is lint-excluded the same way the Stream Deck plugin's `sdpi-components.js` is.

`scripts/package-ulanzi-plugin.sh` now copies `property-inspector/` and `libs/`
**and fails the build** when the manifest names an inspector the archive does not
contain — shipping a manifest that points at a missing file would be worse than
shipping none.

## Getting-started guide (requested by Ulanzi review, 2026-08-05)

Ulanzi's internal testers reported that dragging the action onto a key left them
with nothing to follow, and asked for a guide. The plugin is a thin client, so an
empty deck is the correct rendering until a daemon runs — but nothing on the key
can say so in full: the OFFLINE hero's hint line truncates at 22 characters
(`shared/src/svg-renderers/session-slot-renderer.ts`), which fits
`npx @agentdeck/setup` and nothing more. The answer is therefore a document, not
key copy: **[GETTING-STARTED.md](GETTING-STARTED.md)**.

It covers both daemons now that the Mac App Store app has shipped — the app for
a no-terminal macOS install, `npx @agentdeck/setup` for macOS/Windows — and
states the one capability that differs (Claude 5h/7d quota is relay-only in the
sandboxed app). Send that page when answering the review thread.

## Upload-form requirements

Read off the portal's own form, not from documentation — Ulanzi publishes no
asset spec. Two things the form does NOT tell you up front are recorded below.

| Slot | Required | Ratio | Our file |
|---|---|---|---|
| Main file | yes | — (`.zip`, ≤50 MB/file) | `dist/com.ulanzi.ulanzistudio.agentdeck.ulanziPlugin.zip` (9.5 MB) |
| Cover image | yes | **1:1 for plugins** | `marketplace/ulanzi/1.0.1/cover-1024x1024.jpg` |
| Banner 01 | yes | 3:2 | `marketplace/ulanzi/1.0.1/banner-01-1920x1280.jpg` |
| Banner 02 | optional | 3:2 | `marketplace/ulanzi/1.0.1/banner-02-1920x1280.jpg` |
| Banner 03 | optional | 3:2 | `marketplace/ulanzi/1.0.1/banner-03-1920x1280.jpg` |

Regenerate with `node scripts/generate-ulanzi-marketplace-assets.mjs`.

### Gotcha 1 — the cover ratio is conditional

The form shows `2:1` until the main file is uploaded and recognised as a plugin,
then flips to `1:1`: "플러그인 커버는 UlanziStudio MarketPlace용으로 1:1 비율을
사용합니다." **Upload the zip first, then read the cover requirement.** Only the
1:1 file is generated; there is no 2:1 variant to pick up by mistake.

### Gotcha 2 — ZIP basename must match the root folder

The current portal validates that the ZIP basename (without `.zip`) exactly
matches the single top-level folder. Therefore the upload artifact must be
`com.ulanzi.ulanzistudio.agentdeck.ulanziPlugin.zip`, containing
`com.ulanzi.ulanzistudio.agentdeck.ulanziPlugin/` at its root. A versioned ZIP
filename is rejected even when its internal plugin structure is otherwise
valid.

If no cover is supplied the portal auto-fills one from the plugin's own
`resources/icons/plugin.png`, so an empty-looking slot is not actually empty.

### Gotcha 3 — upload assets ONE AT A TIME

Every image upload opens an 이미지 자르기 (crop) dialog, and the file is only sent
to the server when you press 확인 in that dialog. Queue four uploads back to back
and the crop dialogs stack: the ones you never confirm stay as **local `data:`
previews**. The slot renders a perfectly normal thumbnail either way, so there is
no visual difference between "saved" and "not saved" — the submit just fails.

Verify by checking that each thumbnail's `src` is a `/cdn/uploadPath/...` URL and
not a `data:` URI. A thumbnail is not evidence of an upload.

### Publishing is a MANUAL, email-gated step — my uploads is not the store

Ulanzi support (2026-07-20), on how an upload reaches the Marketplace:

> 업로드하신 콘텐츠를 Marketplace에 추가하려면 반드시 고객 지원팀에 문의해 주세요.
> 공식 이메일 주소(ustudioservice@ulanzi.com)로 [업로드한 파일 ID 또는 이름 / 공유를
> 원하는 이유 및 사용 사례]를 보내주시면 담당 팀에서 검토 후 반영합니다.
> 추후 Marketplace에 사용자 생성 콘텐츠를 직접 게시할 수 있는 기능이 추가될 예정입니다.

So there is **no automatic review pipeline**. Uploading through 작품 업로드 only
parks the entry in your own my-uploads list; a human at Ulanzi publishes it after
you email them. `status: 0` means "sitting in my uploads", NOT "queued for
review" — an earlier revision of this file read it as a queue position and
recommended waiting on that basis. That was wrong.

### Known blocker — 작품 업데이트 returns 404 (Ulanzi-side, 2026-07-20)

Editing an existing upload fails. The bundle's API map splits the update call
and the backend serves only one side:

| Action | Endpoint | Backend |
|---|---|---|
| edit (normal) | `/api/updateResources` | 200 |
| **edit (audit)** | `/api/updateAuditResources` | **404** |
| delete (normal) | `/api/removeResources` | 200 |
| **delete (audit)** | `/api/removeAuditResources` | **404** |
| register | `/api/saveResources` | 200 |

Our entry takes the audit branch, so it can be neither edited NOR deleted — the
delete button's confirm dialog appears but no request ever leaves. The whole
`*AuditResources` family is absent from the deployed backend, which reads as the
audit feature never having shipped server-side while the frontend still routes to
it. Consistent with user uploads never entering a real audit flow.

Evidence it is theirs, not ours: a pristine reload with zero edits still 404s;
the JS bundle is current (`index-7TL9tKSN.js` matches a fresh fetch); every
sibling route answers (`userInfo`, `myList`, `cateList`, `dictData`, `upload`,
`saveResources`, `updateResources`); the record itself is fine.

**There is no self-service workaround.** Delete-and-re-upload was the obvious
escape and it does not work either: deletion takes the same broken branch. The
entry is frozen with its first-draft media until Ulanzi removes it, so the only
path is the mail in `SUBMISSION_EMAIL.md`, which asks them to delete #1064 so the
final assets can be uploaded fresh. Registration (`saveResources`) does work, so
re-uploading is fine once the old entry is gone.

Do NOT hand-craft a POST to `updateResources` or `removeResources` to force it:
the payload contract is unverified and it would be writing to a live account.

### Gotcha 2 — the 1000-character cap truncates silently

`상세 소개` is capped at 1000 characters and the form **cuts the overflow without
warning**. On the 2026-07-20 pass the German (1169), Portuguese (1087) and
Spanish (1146) descriptions were all silently clipped mid-sentence, losing the
trademark disclaimer. The only visible symptom was a counter reading exactly
`1000 / 1000`. Measure every locale before pasting.

## Field limits

`이름` 40 · `요약` 1000 · `상세 소개` 1000 characters, per language.
All seven language tabs are required — an empty tab blocks submission.

## Metadata (1.0.4 submission)

- **Category**: `Plugins`
- **Version number**: `1.0.4`
- **Sub-category**: `AI` — changed from `Office`. The 1.0.0 form offered 直播 / 创作 / 灯光 / 办公 / 工具 with nothing closer than 工具, and that choice carried forward through every in-place update. The rebuilt portal has an `AI` bucket, which is where the neighbouring agent plugins (Ulanzi's own Codex Micro, Claude Code Usage) sit; a plugin whose entire subject is AI coding agents was filed away from the people looking for exactly that.
- **Unique ID**: `com.ulanzi.ulanzistudio.agentdeck`
- **Additional link**: `https://puritysb.github.io/AgentDeck/`
- **Update note**: see below

## Compatibility (1.0.4 submission)

- **Supported languages**: all seven — 中文 / English / Deutsch / 日本語 / 한국어 / Português / Español. The field controls "프론트엔드 표시 범위와 필터 태그", i.e. which localized listings surface, so it tracks the copy below rather than the plugin's UI language (the plugin ships only `en.json`).
- **Supported devices**: **D200H and D200X.** `manifest.json` declares `Devices: ["D200H", "D200X"]` — both present the same 14 LCD keys to Studio and the layout engine sizes itself off the keys the user placed, not off a model string. `Dial` stays deselected, and so do the D200X's three rotary encoders: they need their own action and UX (issue #174), and claiming a device the plugin half-supports is worse than claiming fewer. `D200` remains selected because the published record carries it and the D200H reports `DeviceType: "D200"`.
- **Supported systems**: Windows · macOS (Apple Silicon) · macOS (Intel). Since 1.0.5 the archive carries **no native binary**: the SVG rasterizer is `@resvg/resvg-wasm`, one file identical on every OS and CPU, so the OS matrix is a manifest declaration rather than a set of shipped per-architecture artifacts. (1.0.4 and earlier shipped five `.node` binaries, and macOS Gatekeeper flagged the arm64 one.) Note the manifest's own floor (mac 10.11 / Windows 10) is optimistic — the plugin would load but find no daemon; the real floor is the daemon's, macOS 15 / Windows 11.

---

## English

### Name

```
AgentDeck
```

### Summary

```
Turn the D200H or D200X into a live control surface for AI coding agents. Session keys reflow by agent state — Claude Code, Codex, OpenCode, OpenClaw, Kiro, and Antigravity activity, attention, prompt choices, modes, stop controls, and usage, all on your deck.
```

### Description

```
Stop Chatting. Start Steering.

AgentDeck brings your AI coding agents out of the terminal and onto the D200H or D200X. The plugin ships one dynamic action — fill your keys with it and each key reflows on its own as work happens.

Features
• Live session keys for Claude Code, Codex, OpenCode, OpenClaw, Kiro, and Antigravity
• Distinct attention state — see which agent is waiting on you
• Prompt steering, mode toggle, and stop from the key
• Token and quota gauges with reset countdowns
• Automatic reconnect and an explicit OFFLINE state

Getting set up
A thin client — it needs the free AgentDeck daemon on the same computer. On macOS, use the free AgentDeck app from the Mac App Store (no terminal needed). On macOS or Windows, you can instead run:

    npx @agentdeck/setup

That is the whole setup.

The plugin bundles no daemon, touches no USB HID, and collects no analytics.

Independent project, not affiliated with any third party mentioned. Trademarks belong to their owners.
```

---

## 한국어

### Name

```
AgentDeck
```

### Summary

```
D200H·D200X를 AI 코딩 에이전트 조종석으로. 키가 에이전트 상태에 따라 스스로 재배치됩니다 — Claude Code, Codex, OpenCode, OpenClaw, Kiro, Antigravity의 진행 상태·응답 대기·프롬프트 선택·모드·중단·사용량을 데크 위에서 바로.
```

### Description

```
AgentDeck은 AI 코딩 에이전트를 터미널 밖 D200H·D200X 위로 꺼내 놓습니다.

대화 말고 조종하세요.

플러그인이 제공하는 동적 액션은 하나입니다. 키를 이걸로 채워 두면 작업이 진행되는 대로 각 키가 알아서 바뀝니다 — 실행 중인 세션, 답을 기다리는 에이전트, 고를 프롬프트 선택지, 모드 전환, 중단 버튼, 사용량 게이지.

주요 기능
• Claude Code, Codex, OpenCode, OpenClaw, Kiro, Antigravity 실시간 세션 키
• 응답 대기 상태를 별도 표시 — 어떤 에이전트가 기다리는지 한눈에
• 프롬프트 조종 — 키에서 바로 선택지 고르기
• 포커스된 세션의 모드 전환 및 중단
• 토큰·쿼터 게이지와 리셋 카운트다운
• 자동 재연결 및 명시적 OFFLINE 상태 표시

설치 방법
얇은 클라이언트라 같은 컴퓨터에서 무료 AgentDeck 데몬이 실행 중이어야 합니다. macOS에서는 무료 Mac App Store 앱을 사용하면 터미널이 필요 없습니다. macOS 또는 Windows의 터미널에서는 다음을 실행할 수도 있습니다.

    npx @agentdeck/setup

이게 전부입니다.

플러그인은 데몬을 내장하지 않으며, USB HID에 직접 접근하거나 분석 데이터를 수집하지 않습니다.

AgentDeck은 독립적인 프로젝트이며 언급된 어떤 제3자와도 제휴 관계가 없습니다. 모든 상표는 각 소유자의 자산입니다.
```

---

## 日本語

### Name

```
AgentDeck
```

### Summary

```
D200H・D200XをAIコーディングエージェントの操縦席に。キーはエージェントの状態に応じて自動で組み替わります — Claude Code、Codex、OpenCode、OpenClaw、Kiro、Antigravityの進行状況・応答待ち・プロンプト選択・モード・停止・使用量をデッキ上で。
```

### Description

```
AgentDeckは、AIコーディングエージェントをターミナルの外、D200H・D200Xの上に引き出します。

会話ではなく、操縦を。

このプラグインが提供する動的アクションは1つだけです。キーをこれで埋めておけば、作業の進行に合わせて各キーが自動で切り替わります — 実行中のセッション、応答を待っているエージェント、選ぶべきプロンプトの選択肢、モード切替、停止ボタン、使用量ゲージ。

主な機能
• Claude Code、Codex、OpenCode、OpenClaw、Kiro、Antigravityのリアルタイムセッションキー
• 応答待ち状態を個別に表示 — どのエージェントが待っているか一目で
• プロンプト操作 — キーから直接選択肢を選ぶ
• フォーカス中セッションのモード切替と中断
• トークン・クォータゲージとリセットまでのカウントダウン
• 自動再接続と明示的なOFFLINE表示

セットアップ
シンクライアントのため、同じコンピュータ上で無料のAgentDeckデーモンが動作している必要があります。macOSでは、Mac App Storeの無料AgentDeckアプリを使えばターミナルは不要です。macOSまたはWindowsのターミナルでは、次を実行することもできます。

    npx @agentdeck/setup

これだけです。

プラグインはデーモンを同梱せず、USB HIDへの直接アクセスや解析データの収集も行いません。

AgentDeckは独立したプロジェクトであり、言及されたいかなる第三者とも提携関係はありません。すべての商標は各所有者に帰属します。
```

---

## 中文（简体）

### Name

```
AgentDeck
```

### Summary

```
把 D200H、D200X 变成 AI 编程助手的实时控制台。按键会随助手状态自动重排 —— Claude Code、Codex、OpenCode、OpenClaw、Kiro、Antigravity 的运行状态、待回复提醒、提示选项、模式、停止和用量，全部呈现在你的 Deck 上。
```

### Description

```
别只是聊天，直接操控。

AgentDeck 把 AI 编程助手从终端里搬到 D200H、D200X 上。插件只提供一个动态动作 —— 用它铺满按键，每个键都会随着工作进展自动切换。

主要功能
• Claude Code、Codex、OpenCode、OpenClaw、Kiro、Antigravity 的实时会话按键
• 单独标示待回复状态 —— 一眼看出哪个助手在等你
• 直接在按键上选择提示选项、切换模式、中断任务
• 令牌与配额仪表，并显示重置倒计时
• 自动重连，未连接时显示明确的 OFFLINE 状态

安装方法
本插件是瘦客户端，需要在同一台电脑上运行免费的 AgentDeck 守护进程。在 macOS 上，可使用 Mac App Store 中的免费 AgentDeck 应用，无需终端；也可在 macOS 或 Windows 的终端中运行：

    npx @agentdeck/setup

这样就完成了。

本插件不内置守护进程，不直接访问 USB HID，也不收集任何分析数据。

AgentDeck 是独立项目，与文中提及的任何第三方均无从属关系。所有商标归各自所有者所有。
```

---

## Deutsch

### Name

```
AgentDeck
```

### Summary

```
Machen Sie das D200H oder D200X zur Steuerzentrale für KI-Coding-Agents. Die Tasten ordnen sich je nach Agent-Status neu an — Aktivität, Wartezustände, Prompt-Optionen, Modi, Stopp und Verbrauch von Claude Code, Codex, OpenCode, OpenClaw, Kiro und Antigravity.
```

### Description

```
Schluss mit Chatten. Steuern Sie.

AgentDeck bringt Ihre KI-Coding-Agents aus dem Terminal auf das D200H oder D200X. Belegen Sie die Tasten mit der dynamischen Aktion; sie passen sich dem Arbeitsstatus automatisch an.

Funktionen
• Live-Tasten für Claude Code, Codex, OpenCode, OpenClaw, Kiro und Antigravity
• Klarer Wartezustand für Agents, die Ihre Antwort brauchen
• Prompt-Auswahl, Moduswechsel und Stopp auf der Taste
• Token- und Kontingentanzeigen mit Countdown
• Automatische Neuverbindung und klarer OFFLINE-Zustand

Einrichtung
Der Thin Client benötigt den kostenlosen AgentDeck-Daemon auf demselben Computer. Unter macOS gibt es die kostenlose Mac-App ohne Terminal. Unter macOS oder Windows können Sie alternativ ausführen:

    npx @agentdeck/setup

Mehr ist nicht nötig.

Das Plugin enthält keinen Daemon, greift nicht direkt auf USB HID zu und sammelt keine Analysedaten.

Unabhängiges Projekt ohne Verbindung zu den genannten Dritten. Marken gehören ihren Inhabern.
```

---

## Português

### Name

```
AgentDeck
```

### Summary

```
Transforme o D200H ou D200X em um painel de controle ao vivo para agentes de programação com IA. As teclas se reorganizam conforme o estado do agente — atividade, espera, opções de prompt, modos, parada e uso do Claude Code, Codex, OpenCode, OpenClaw, Kiro e Antigravity.
```

### Description

```
Pare de conversar. Comece a pilotar.

O AgentDeck leva seus agentes de programação com IA do terminal ao D200H ou D200X. Preencha as teclas com a ação dinâmica; elas se adaptam automaticamente ao estado do trabalho.

Recursos
• Teclas ao vivo para Claude Code, Codex, OpenCode, OpenClaw, Kiro e Antigravity
• Destaque para o agente que aguarda sua resposta
• Escolha de prompt, modo e parada direto da tecla
• Medidores de tokens e cota com contagem regressiva
• Reconexão automática e estado OFFLINE claro

Instalação
O cliente leve precisa do daemon gratuito no mesmo computador. No macOS, use o app gratuito da Mac App Store sem terminal. No macOS ou Windows, também pode executar:

    npx @agentdeck/setup

É só isso.

O plugin não inclui daemon, não acessa USB HID diretamente e não coleta dados de análise.

Projeto independente, sem afiliação com terceiros mencionados. As marcas pertencem aos seus proprietários.
```

---

## Español

### Name

```
AgentDeck
```

### Summary

```
Convierte el D200H o D200X en un panel de control en vivo para agentes de programación con IA. Las teclas se reorganizan según el estado del agente: actividad, espera, opciones de prompt, modos, parada y uso de Claude Code, Codex, OpenCode, OpenClaw, Kiro y Antigravity.
```

### Description

```
Deja de conversar. Empieza a pilotar.

AgentDeck lleva tus agentes de programación con IA de la terminal al D200H o D200X. Llena las teclas con la acción dinámica y se adaptarán automáticamente al estado del trabajo.

Funciones
• Teclas en vivo para Claude Code, Codex, OpenCode, OpenClaw, Kiro y Antigravity
• Estado claro para el agente que espera tu respuesta
• Elección de prompt, modo y parada desde la tecla
• Medidores de tokens y cuota con cuenta atrás
• Reconexión automática y estado OFFLINE claro

Instalación
El cliente ligero necesita el daemon gratuito en el mismo equipo. En macOS, usa la app gratuita de la Mac App Store sin terminal. En macOS o Windows, también puedes ejecutar:

    npx @agentdeck/setup

Eso es todo.

El plugin no incluye daemon, no accede directamente a USB HID y no recopila datos de análisis.

Proyecto independiente, sin afiliación con los terceros mencionados. Las marcas pertenecen a sus propietarios.
```

---

## Gallery sources

Nothing is upscaled. The deck face is not screenshotted at all — it is rendered
from the canonical `buildSessionDeck` slots, which are viewBox SVG and therefore
rasterise crisp at any size (DESIGN.md R7). That replaced the previous
`d200h-app.png` composite, a 964×590 capture drawn at 1020px — a 1.06× upscale
that also filled only 53% of the 1920 canvas, making it the soft one in the
carousel.

Current set: `marketplace/ulanzi/1.0.4/`, emitted by
`node scripts/generate-ulanzi-marketplace-assets.mjs`.

| File | Source |
|---|---|
| `cover-1024x1024.jpg` | Accurate D200H 5 + 5 + 3 + clock shell with `buildSessionDeck` @132px/key + `design/brand/agentdeck-icon.png` + the **six** upstream agent marks |
| `banner-01-1920x1280.jpg` | Accurate D200H shell with `buildSessionDeck` @250px/key |
| `banner-02-1920x1280.jpg` | `docs/media/d200h-hero.jpg` 4032×3024, cropped to the **live top row** (0.56× downscale), tone-corrected only |
| `banner-03-1920x1280.jpg` | `docs/media/macos-dashboard.png` 2362×1430, timeline pane cropped (0.71× downscale) |

**The deck fixture is part of the claim.** It now runs ten sessions spanning all
six agents the plugin renders — one page, no MORE key — so the deck, the marks
row under it, and the listing copy name the same set. At twelve sessions the two
Kiro rows sorted onto page 2 (`agentTypeRank` puts Kiro last), which is correct
product behaviour and a banner that silently omits two of the six agents.

**banner-02 is a photograph and stays one.** No key content is composited in.
The published 1.0.3 banner framed the entire face, and nine of the fourteen keys
were unassigned when the shot was taken, so the one asset that proves this is a
real device read as a mostly-dark deck with visible lint on the empty keys. The
crop is to the five lit keys and the device wordmark — the same frame, nothing
invented — with contrast and saturation corrected for the warm room light it was
shot under. Brightness is deliberately NOT lifted: on a dark, noisy frame that
raises the sensor grain with it and turns the deck body grey. A re-shoot with all
fourteen keys assigned is the only thing that beats this crop; re-run the
generator afterwards and the banner picks it up.

Photographic imagery is deliberately Ulanzi-only. Desk shots that also contain an
Elgato Stream Deck were tried and rejected — a competitor's device reading as the
most legible thing in frame does not belong on Ulanzi's own storefront.

**banner-03 privacy note.** The macOS capture's bottom quarter is the live
timeline, and at storefront size its rows are legible real project chatter. The
generator crops above the timeline and fades the cut, so the banner carries only
the terrarium, session list, and quota gauges. Do not re-crop it taller.

## Release notes (v1.0.1)

First public Marketplace candidate for the D200H, synchronized to AgentDeck
1.0.1. Dynamic session keys, multi-agent state and attention rendering, prompt
steering, stop and mode controls, usage views, reconnect behavior, and correct
host display sleep/wake handling through the official Ulanzi Studio runtime.

## Submission files

- Installable folder: `plugin-ulanzi/dist/com.ulanzi.ulanzistudio.agentdeck.ulanziPlugin/`
- Upload archive: `dist/com.ulanzi.ulanzistudio.agentdeck.ulanziPlugin.zip`
- Verification guide: `plugin-ulanzi/VERIFY.md`
