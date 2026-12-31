---
id: policy.releasing
title: Releasing and Versioning
description: Shared compatibility major and feature milestones, target-specific patches, release decisions, and delivery evidence.
category: Engineering
locale: en
canonical: true
status: required
owner: Release maintainers
reviewed: 2026-10-13
revision: 2026-10-13
source_of_truth: RELEASING.md
validators: [node scripts/build-design-system-viewer.mjs --check, pnpm verify-version]
---

# Releasing & Versioning

AgentDeck uses one compatibility major across every maintained surface. Two numeric
`X.Y.Z` product versions are mutually compatible if and only if their first
component matches. Minor and patch values are ignored in both directions for
compatibility: for example, `1.0.9` and `1.3.0` are compatible regardless of which
side is newer.

## Track changes by channel

1. Before merging a user-facing change, put a bullet under the matching
   `### Apple`, `### Android`, `### ESP32`, `### npm`, `### Stream Deck` or
   `### Ulanzi` heading in [Unreleased](CHANGELOG.md#unreleased). Use the
   original PR number, issue and contributor, for example
   `- The display reconnects after sleep (#123, PR #456). Thanks to @author.`
   A maintainer can add this for a fork. Repeat a shared change under each
   affected channel and name the platform when only one Apple app changes.
2. Run `pnpm release:status` to review source versions, local tags and pending
   PRs. The CI scope job also lists unclassified PRs on master. It scans
   merge and squash subjects since #917, including nested merges. Inspect
   direct commits, rebases, reverts and earlier history separately. For
   integration or internal PRs with no separate user note, record the number
   and reason in [the review log](scripts/release-review.json).
3. Open a [release ticket](https://github.com/puritysb/AgentDeck/issues/new?template=release.yml)
   per channel and version. Before cutting, refresh tags and run `pnpm release:status --strict` with
   the history since #917 available. Resolve unclassified PRs. Check each
   issue against the actual diff and destination. Keep delivery tickets open
   through the intended store or registry state and link the build and tag.
   A merged fix can close a code issue while delivery remains pending.
4. Move only included bullets above the tracking boundary into a separate
   `## YYYY-MM-DD — Channel X.Y.Z` section per target, newest first. Remove
   empty channel headings. Keep `## Unreleased` for the remaining work.
   Run `pnpm verify-version` and preview each body with
   `node scripts/release-notes.mjs npm-vX.Y.Z`. Check public versions and
   reserved builds independently before choosing a number.

## Store preparation for Personal agents (2026-12-31 KST)

The release candidate keeps 2.x pairing and adds a way to see linked personal
agents alongside sessions. Their activity does not increase session counts
or grant approval rights. This is the 2.5.0 minor milestone on each channel.

| Target | Last verified live | Uploaded or reserved | Candidate |
| --- | --- | --- | --- |
| Mac App Store (#945) | 2.4.1 (14109) | No 2.5.0 version or build seen in App Store Connect | 2.5.0, CI assigns the build |
| iPhone and iPad (#958) | 2.4.0 (14001) | 2.4.1 (14105) processed, no 2.5.0 seen | 2.5.0 with the existing read-only Watch companion, CI assigns the build |
| Android (#957) | GitHub and Play production 2.4.1 (35) | Play internal 2.1.1 (32). Highest uploaded code 35 on December 31 | 2.5.0 (36) |
| Stream Deck (#946) | Marketplace 2.3, GitHub 2.5.0 | Maker Console reservations unverified | Reuse the GitHub plugin with manifest 2.5.0.0 |
| Ulanzi (#947) | Workshop 2.1.1 at the December 28 check, GitHub 2.5.0 | Pending submissions unverified | Reuse the GitHub 2.5.0 package |

The [Play notes](marketplace/play/2.5.0/release-notes.json),
[Elgato listing](marketplace/elgato/2.5.0/listing.json) and
[Ulanzi listing](marketplace/ulanzi/2.5.0/listing.json) are drafts. The deck
listings reuse the 2.3.0 media. Check those examples against the 2.5.0 keys
before upload. Leave Dial off after selecting the Ulanzi ZIP.

Build and verify without uploading. Before publishing, recheck every Play track
and draft, use the same free code for the APK and AAB, and read back both Apple
builds independently. Check the artwork uses in design/RESOURCES.md, retain
the existing Watch targets for the candidate, and verify each store's delivery
checks below. The published npm and ESP32 packages are unchanged.

## 2.5.0 candidate decision (2026-12-28)

**Personal agents** is the next minor milestone. People can link a Gemini or
Claude Duet tab and Copilot CLI, then follow them beside OpenClaw, Hermes,
Dot, Muse and Pickle on every maintained display. Older 2.x peers omit the
new rows and keep their sessions, approvals and pairing.

This milestone absorbs the unshipped 2.4.2 candidates for npm, Mac and ESP32,
Stream Deck 2.4.1 and Ulanzi 2.3.1. Do not publish those numbers.

| Channel | Last public version | Candidate | Added since that version |
| --- | --- | --- | --- |
| npm | 2.4.1 on all four packages, read 2026-12-28 | 2.5.0 | Task observers, daemon handover, account checks and private log files |
| Mac | 2.4.1 tagged. Read App Store Connect before upload. | 2.5.0, new CI build | Personal agents in both aquariums, lighter Session Island and daemon recovery |
| iPhone and iPad | 2.4.1 tagged. Read App Store Connect before upload. | 2.5.0, new CI build | Read-only personal agents and Moon phases |
| Android on GitHub and Play | 2.4.1 (35) on GitHub. Read every Play track. | 2.5.0 (36 if available) | Read-only personal agents, Moon phases and refused pairing redirects |
| ESP32 | 2.4.1 | 2.5.0 | Personal agent status, P4 radio start-up, rotation and touch fixes |
| Stream Deck | 2.4.0 on GitHub. Read Maker Console. | 2.5.0.0 | Agent keys, Dot entry and less volume polling |
| Ulanzi | 2.1.1 in Ulanzi Studio, read 2026-12-28 | 2.5.0 | Everything since 2.1.1, including the secured Mac connection |

Manifests keep their current numbers until the store readbacks are recorded
in each release ticket. Vobot Mini Dock follows its own package.

### 2.5.0 delivery decision (2026-12-31 KST)

Release the personal agent observers and displays as a shared minor update.
Use 2.5.0 for npm (#944), ESP32 (#943) and Ulanzi (#947), and 2.5.0.0
for the Stream Deck manifest (#946). The GitHub packages and firmware
are separate from Marketplace and Workshop submissions. The owner waived
the 96-hour board run for this release. The heap census shipped on all boards and #939 is closed.
Apple and Android retain their existing versions pending separate delivery
checks. The iPad Air passed portrait and landscape checks in both aquarium
modes on the development build from `1f562aba3`.

### 2.5.0 integration and delivery plan (2026-12-31 KST)

Start from `master` at `db2a8c957` plus the Android JSON dependency update
(#962) and the pinned GitHub release action update (#963). The tickets below
started from #956. Use the following scope when reconciling later changes
with each ticket. No version or build number is reserved by this plan.

On December 31 KST, npm served 2.4.1 for all four packages.
[App Store Connect](https://github.com/puritysb/AgentDeck/actions/runs/52776247335)
reported Mac 2.4.1 and iOS 2.4.0 as `READY_FOR_SALE`. The latest valid
uploads were Mac 2.4.1 (14109) and iOS 2.4.1 (14105). Compare iPhone and
iPad changes against 2.4.0, including any applicable changes from the shared
2.4.1 tag. A valid upload alone does not establish which build is live.

1. **Check availability and freeze the source.** Read public and reserved
   versions at each destination. Record them in the corresponding ticket
   before changing manifests. Confirm distribution rights for the four new
   likenesses on each affected surface. Reconcile the Unreleased notes,
   including the original PRs and contributors, against the last delivered
   build for that route.
2. **Verify the release commit.** Refresh tags and run
   `pnpm release:status --strict`, `pnpm verify-version` and
   `pnpm verify:full --record`. Preview each channel's release notes.
   Attach the receipt and link separate CI, platform and hardware evidence
   for skipped or manual checks. The earlier run on `d34a40e2f` was incomplete.
3. **Deliver in stages after approval.** Start with the npm daemon so users
   can connect the new sources. Prepare the apps and plugins in parallel.
   Submit each independently when its checks pass. Hold the firmware and
   OTA manifest together until the board checks pass. Keep the previous
   compatible builds available if any route stalls.

| Ticket | Scope and checks before delivery |
| --- | --- |
| [npm #944](https://github.com/puritysb/AgentDeck/issues/944) | Exercise the packed CLI on Node 22, 24 and 26, including live browser tabs, account checks and the three-mode daemon soak. Verify shared and hooks, then bridge, then setup on the registry. |
| [Mac #945](https://github.com/puritysb/AgentDeck/issues/945) | Include iTerm2 navigation (#964) and the updated aquarium (#965). Check tab focus after restart, idle use on a notched Mac, port handover and the signed Release archive. |
| [iPhone and iPad #958](https://github.com/puritysb/AgentDeck/issues/958) | Measure #965 on both devices. Verify the App Store archive and record the build separately from Mac. Decide Watch inclusion before submission. |
| [Android #957](https://github.com/puritysb/AgentDeck/issues/957) | Retest decoding with #962 and rendering with #965 on a phone, tablet and e-paper reader. Check every Play track before choosing a version code. Verify APK and Play availability separately. |
| [Stream Deck #946](https://github.com/puritysb/AgentDeck/issues/946) | Test agent keys, changing prompts, optional Dot controls and volume polling on supported hosts. Verify DRM-processed encoders and the four-part version in Maker Console. |
| [Ulanzi #947](https://github.com/puritysb/AgentDeck/issues/947) | Reconcile Studio's last observed 2.1.1 with GitHub 2.3.0 and the 2.3.1 source. Check pending submissions, WASM, fonts and physical LCD keys. Exclude D200X encoders. |
| [ESP32 #943](https://github.com/puritysb/AgentDeck/issues/943) | Propose #960 alongside #950 for #939 and include the TC001 serial fix (#967). Verify clean pinned builds after #968, all images and the OTA manifest. The multi-day run was waived. Check TC001 LEDs and independent USB, and verify P4 startup, fallback and rotation on hardware. |

Full hardware coverage was not verified. The P4 fixes do not add
ESP-Hosted 3.x support (#920). Verify publishing recovery on two Macs and a
receiver separately (#862). Revisit coordinator reporting (#966) after
2.5.0. Keep the incompatible pairing draft (#959) for the next major version.

For each route, record the source SHA, tag, CI result, artifact, upload,
submission and dated live version in its ticket. Mark inapplicable stages
explicitly. Confirm that `master` contains the shipped fixes before closing.

### What each app can show on its own

Gemini and Claude Duet need the npm CLI and the Chrome extension. Muse and
Pickle come from a deck plugin on the Mac. The Mac App Store app alone shows
OpenClaw and Hermes. Dot stays excluded from App Store builds. Store text and
screenshots must not promise all seven from one download.

### Deferred to the next major version

Pinned TLS pairing refuses every existing Wi-Fi client, and updated apps
refuse older daemons. Stores finish review on different days, so shipping it
inside 2.x would disconnect paired devices. It also needs an in-app way to
create the server identity. Two compatible hardening changes from that work,
private daemon files and refused Android redirects, are included here.

### Checks before distribution

- Confirm that the Muse, Pickle, Gemini and Claude Duet likenesses may ship.
- Link and unlink a real tab for each service on Node and Swift. Check that
  no linked tab adds a session, a voice target or an approval.
- Compare the 3D residents on a phone and a tablet. Emulator captures and
  simulated state do not cover device frame rates.
- Check paper, LED and small LCD displays with seven agents and one waiting
  approval. The approval must stay visible.
- Open the island on a Mac with a camera notch. Check grouping and idle use.
- Run `pnpm verify:full --record` on the release commit and attach the receipt.

## 2.4.1 patch decision (2026-12-16)

This patch extends existing P4 display support to another panel and fixes
discovery, rendering and provider selection. It preserves the 2.x protocol.
The December 16 readback found no newer reserved versions.

| Channel | Public version and consumed build | Candidate | User impact |
| --- | --- | --- | --- |
| ESP32 | 2.4.0 | 2.4.1 | Waveshare P4 panel support and Wi-Fi credential retention |
| npm | 2.4.0 on all four packages | 2.4.1 | Faster Pixoo rendering and the Waveshare board profile |
| Android on Play and GitHub | 2.4.0 (34) | 2.4.1 (35) | Discovery can continue when a service disappears on Android 14 or later |
| Mac | 2.4.0 (14001) | 2.4.1, new CI build | Review keys stay with their provider and endpoint. The daemon recognizes the new panel. |

The Apple tag builds both platforms. Keep iOS on the public 2.4.0 (14001)
until it has a separate user-facing change. Leave the deck plugins and
Mini Dock unchanged. Publish firmware before the CLI reads its manifest.

## 2.4.0 candidate decision (2026-12-12)

Session Island and Living Aquarium form one minor milestone. The Mac can
follow individual requests across sessions. Displays can show time and
weather without displacing approvals. Older peers can omit the optional sky
and request details. The compatibility anchor stays at 2.0.0.

The [December 11 App Store Connect readback](https://github.com/puritysb/AgentDeck/actions/runs/48806287360)
listed 2.3.0 as ready for sale on both Apple platforms.

| Target | Last verified public version | Pending or reserved | Proposed version and scope |
| --- | --- | --- | --- |
| Mac | 2.3.0 | [2.3.1 build run](https://github.com/puritysb/AgentDeck/actions/runs/48799670324), archive 13801, upload skipped | 2.4.0, new CI build for Session Island and both aquariums |
| iPhone and iPad | 2.3.0 | Check for newer builds | 2.4.0, new CI build for both aquariums and approval details, with embedded Watch app |
| Android on GitHub and Play | 2.3.0 (33) on GitHub | Check all Play tracks | 2.4.0 (34 if available) for both aquariums and approval details |
| npm | 2.3.3 | Recheck registry before publishing | 2.4.0 for request handling, terminal reef and display updates |
| Stream Deck | 2.3.0.0 | 2.3.1.0 desktop patch | 2.4.0.0 for individual decisions |
| ESP32 | 2.1.1 | Check tags and artifacts | 2.4.0 for ambient cues on supported boards |

Keep Ulanzi on the separate 2.3.1 patch and Vobot unchanged. Recheck each
store's consumed versions and builds before upload. The historical 36a542a
receipt covers the desktop patch only. Run `pnpm verify:full --record` on
the combined source and verify the signed Apple archives before submission.

### Recent Work acceptance (2026-12-13)

Include Recent Work on macOS and the matching npm daemon changes in the
2.4.0 Session Island milestone. Keep the other channel versions unchanged.

- Run multi-turn edits with passing and failing tests on each daemon and
  with both installed. Switch owners during a turn. Compare token totals
  with the transcript and check for one row per task with its final reply.
- Check partial and missed goals against the test evidence. Verify that
  existing evaluations and user-defined rubrics survive the update.
- On a small display, expand both lists and confirm the controls stay
  on screen. Check that tasks age out after 24 hours.

### Recovery and task evidence acceptance

- [#862](https://github.com/puritysb/AgentDeck/issues/862) On two Macs, check
  that a fresh install cannot replace a recently active publisher. Test
  explicit recovery after stopping or 24 hours of inactivity, account changes,
  delayed writes, pending deletion and receiver notification rebinding.
- [#875](https://github.com/puritysb/AgentDeck/issues/875) Declare an exact
  CI step on an active task. Check the Mac timeline and Session Island after
  a rerun, PR head change and reconnect. A reply or CI receipt must never
  close the task automatically.

### Checks before distribution

| Target | Check on the combined candidate |
| --- | --- |
| macOS | Verify the island on screens with and without a notch. Open the Dashboard from a waiting session, answer once, then check that the island and both aquarium views agree. Repeat with Swift and Node as the daemon. |
| iOS and Android | Check the default on a fresh install and the saved view after an upgrade. Verify that expired weather clears without hiding an approval. |
| npm and connected displays | Check the terminal reef, Pixoo loop and smaller matrices. Compare a current daemon with an older peer that omits `aquariumSky`. |
| ESP32 and e-ink | Check USB and Wi-Fi clock sync, reconnect after a missed update, and confirm paper refresh and LED dimming on hardware. |

## Close out a release branch

When a release ships from a branch, verify that the next build from `master` will include the shipped fixes. Record the channel, version, build or artifact identifier, and the full source commit from the build that produced it. Link the build run or provenance record. If a submission was replaced, use the build that actually shipped. Platforms sharing a version can ship from different commits.

Set `shipped_sha` to the recorded commit. Run the ancestry check only after the fetch succeeds.

```sh
git fetch origin && git merge-base --is-ancestor "$shipped_sha" origin/master
```

- If the ancestry check exits **0**, remote `master` contains the shipped commit. Record the verified `master` SHA in the release record or merge PR.
- If it exits **1**, inspect the changes through the shipped commit. If fixes are missing, open or continue a PR into `master` within the current authorization. Prefer a merge commit that preserves the shipped history. Review any later branch work separately. After the PR merges, fetch again and repeat the check.
- If the fetch fails or the ancestry check reports another error, keep the integration status unverified until the remote history and both commits are available.

If the project intentionally used a squash, cherry-pick or selective backport, record the integration commit, compare each shipped fix and its tests against current `origin/master`, and explain any intentional differences. Keep a durable reference to the exact shipped source. Before deleting the release branch or its worktree, account for later commits, local changes and any active owner. If integration is pending at handoff, include the shipped SHA, the open PR or missing fixes, and the next action.

## Choosing a version

**Version scope follows the user-visible contract, not implementation effort,
the number of commits, or the number of release attempts.** Classify the delta
from the last delivered version of each channel before editing manifests.

| Component | Meaning across every distribution channel | Examples |
| --- | --- | --- |
| Major (`X`) | A protocol compatibility break or backward-incompatible coordinated product migration; maintained targets move together | A wire contract that older same-major peers cannot use |
| Minor (`Y`) | A named product feature milestone with a substantial new, usable capability | A new end-to-end control workflow or supported device family |
| Patch (`Z`) | Restores, completes or improves an existing promised capability without a compatibility break; patch numbers may differ by target | Broken/incomplete rollout, crash, frame pacing, performance, onboarding repair, rendering parity, signing or packaging fix |
| Build / artifact identity | Identifies a rebuild or submission attempt of the same unreleased product version | Android `versionCode`, Apple `CFBundleVersion`, source SHA and artifact hash |

A large rewrite that fixes an existing feature is still a patch. Completing
an incomplete 1.9 experience is a 1.9.x correction, even if it finally becomes
usable. A first-time substantial capability is a minor only when the release
plan can state what users can newly accomplish. When the distinction is unclear,
default to patch; do not manufacture a feature milestone to justify a number.

### Keep channel meanings aligned

- Allocate new **minor milestones product-wide**, with a name and concrete
  acceptance scope. Channels shipping that milestone use the same `X.Y`;
  minor is not a separate per-store release counter. Allocate the next milestone
  above already published/reserved minors so historical numbers are not reused.
- Each channel can deliver patches and reach a milestone on its own schedule.
  Publish only changed, verified targets; do not ship an empty update merely to
  make numbers match. Delayed targets can skip unused minor numbers when they
  deliver a later milestone. Do not rename an already promised feature's late
  repair as a new minor feature.
- Record applicability and missing capabilities per target in the release plan.
  Shared `X.Y` means the same product milestone, not identical hardware features
  or simultaneous Store approval. A device's capability is established by its
  feature matrix/protocol, not inferred from its minor version.
- GitHub APK and Google Play are delivery routes for **one Android product
  version**, not separately numbered products. The same applies to Store/direct
  routes of any target. Distinguish source, artifact hash, signing identity,
  build number and delivered state when packaging differs.
- Keep historical published versions. Never delete/reassign a public tag,
  relabel a released binary, downgrade a channel, or reuse a consumed store build
  number to make a table look aligned. Reconcile historical differences at the
  next real shared milestone, not with cosmetic releases.

Root [`VERSION`](VERSION) is the compatibility-major anchor, not the latest
product release and not a runtime negotiation value. It currently reads
**2.0.0**, so maintained targets stay on major **2**. Same-major minor/patch
versions remain compatible in both directions. A target-specific patch does
not force root or other targets to change.

### Record the decision before release work

Before changing version manifests, creating a tag or uploading a binary, put a
release decision in the release PR (or the existing release record):

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| Example Android / Play + GitHub | 1.9.0 | 1.9.0 / 26 | 1.9.1 / 27 | Patch: complete the promised background display and remove frame stalls | Existing 1.9 scope; no new milestone |

State the previous→new behavior and tests, plus targets that are unchanged or
still pending. Treat unshipped manifest values as candidates, not permission to
publish those numbers. Recheck the portal's consumed version/build floor before
upload. A metadata-only correction or rebuild of an unreleased version keeps
its product version when the destination permits it; increment the required
build identifier instead. Once a product version is public, changed executable
content needs a new patch or a justified feature milestone. A portal constraint
can force a higher patch/build; it never makes a bug fix a minor feature.

`pnpm verify-version` enforces manifest consistency and the compatibility major;
release CI also checks the exact channel tag and CHANGELOG entry. These checks
**do not judge whether a change deserves minor or patch**. The release decision
above and PR review own that judgment. After delivery, update the
[README release table](README.md#releases) and the per-channel receipt from
observed portal/artifact state; do not present a candidate as public.

### 2.3.1 desktop store patch decision (2026-12-11)

| Target / route | Last verified public version | Uploaded or reserved version and build | Candidate | Reason |
| --- | --- | --- | --- | --- |
| [Mac App Store](https://apps.apple.com/us/app/agentdeck-dashboard/id6784822497?platform=mac) | 2.3.0 | Confirm the App Store Connect floor before upload. | 2.3.1, macOS-only CI build | Restrict local daemon control to the account that owns the daemon while retaining Codex hooks, telemetry, and local deck connections. |
| [Elgato Marketplace](https://marketplace.elgato.com/product/agentdeck-dce3806b-176e-40f2-be7d-e029bec0f464) | 2.3 (package 2.3.0.0) | Confirm the Maker Console floor before upload. | 2.3.1.0 | Keep Stream Deck connected to the secured standalone Mac daemon. |
| [Ulanzi Workshop](https://ugc.ulanzistudio.com/contentView/1239890184745660416) | 2.1.1 | 2.3.0 was previously submitted. Confirm its review state before replacing it. | 2.3.1 | Include the 2.3.0 keypad improvements and keep Ulanzi Studio connected to the secured standalone Mac daemon. |

This is a patch to the 2.3 desktop integrations. The Apple project shares its
version mirrors across platforms. Build macOS only for this candidate.

On the installed, sandboxed macOS app from
[#886](https://github.com/puritysb/AgentDeck/pull/886), Swift alone owned
port 9120. Codex reported all ten AgentDeck hooks as trusted and a real turn
automatically delivered session-start, prompt-submit, tool-start, tool-end, and
stop events. Stream Deck and Ulanzi Studio both registered with Swift. Recheck
the four physical Stream Deck+ dials on the DRM-processed package and the
Ulanzi Studio keypad on the packaged build before publication.

### npm 2.3.2 release decision (2026-12-07)

Move shared, hooks, bridge and setup together from 2.3.1 to 2.3.2. This patch
completes local session navigation for the existing Mac island when Node owns
the connection. Older daemons keep the Dashboard fallback. Verify a Swift
owner, a Node owner with and without the Mac client, and same-port handoff.
The pending macOS version remains 2.3.0 with a new build. No mobile, firmware
or deck plugin update is required.

### npm 2.3.1 release decision (2026-12-06)

The four npm packages move together from 2.3.0 to 2.3.1. This patch improves
the existing terminal aquarium and limits redraws on slow connections.
Verify a local terminal and the SSH frame budget, including resize, help,
full-screen mode and terminal restoration. The Swift preview retains its
simplified background. No Apple, Android or firmware rebuild is needed for this patch.

### Mobile and Mini Dock follow-up decision (2026-12-06)

This follow-up extends the 2.3.0 aquarium milestone to iPhone and iPad (from 2.2.1, build 13301, with the embedded Watch app) and Android (from 2.1.1, code 32, to code 33). Use an iOS-only upload to keep the Mac review intact. Verify portrait and landscape on both Apple form factors and check the signed Android upgrade and Play path separately. Vobot moves from Gallery 0.3.0 to 2.3.0 for display state, attention and a complete TLS client bundle. Require a Mini Dock run before Gallery submission. These decisions supersede the mobile and Vobot holds below. ESP32 stays unchanged.

### 2.3.0 release decision — session navigation and deck control (2026-12-06)

A user can identify a waiting session at the MacBook notch or on the deck, select its workspace and keep track of successive OpenClaw voice replies. This shared feature milestone includes the final notch island (`a222df3b3`) and the Mac aquarium composition (`9169cc331`). The two deck listings stay free and retain their existing IDs. This decision supersedes the unsubmitted 2.1.2 deck candidates and the proposed separate host patches. Root compatibility remains 2.0.0.

| Delivery channel | Last public release | Candidate and scope |
| --- | --- | --- |
| macOS App Store | 2.2.4 (13201) | **2.3.0**. The replacement for pending macOS build 13501 keeps 2.3.0 and uses a new CI build number. It adds an optional session island on a selected external display to the existing notch, workspace navigation, aquarium and native Swift Gateway changes. Use a macOS-only archive and a fresh CI build number. |
| npm CLI and Node daemon | 2.1.6, all four packages | **2.3.0** for shared, hooks, bridge and setup together. Includes Gateway turn matching, observed Claude peer routing and updated terminal identity hooks. All four 2.3.0 registry lookups returned 404 at preparation. |
| Elgato Marketplace | 2.1.1 (2.1.1.0 package) | **2.3.0.0**. Five profiles, voice routing disclosure, window focus, idle return and brighter OpenClaw detail. [Listing and media](marketplace/elgato/LISTING.md) |
| Ulanzi Workshop | 2.1.1 | **2.3.0**. Shared LCD controls plus D200H GATEWAY. [Listing and media](marketplace/ulanzi/LISTING.md) |
| iPhone, iPad and embedded Watch | 2.2.1 (13301) | Keep the public mobile train. The Apple project uses shared version mirrors on a delivery ref. Dispatch only the macOS workflow for this candidate. |
| Android / Play and APK | 2.1.1 (Play 32) | Keep both routes on 2.1.1. The pending CI-wait display correction has a separate hardware check. |
| ESP32 and TRMNL | 2.1.1 | Keep the existing firmware and flasher manifest. |
| Vobot Mini Dock | 0.3.0 last Gallery approval | Keep the Gallery package. Display-state and alert changes have a separate acceptance scope. |

Verify consecutive utterances on the installed Node host and on the signed standalone Mac host independently. Record which host receives each run and plays its final reply. The native Mac app uses its queued directive for observed Claude. The Node host can use the peer inbox. Exercise the notch on a physical MacBook, including display removal, switching the setting off, opening Control Tower and returning to an identified iTerm tab. Recheck Windows keypad controls and the four encoders in Elgato's DRM-processed package before public release. Make the supported hosts downloadable before promoting dependent deck features.

[App Store Connect inventory](https://github.com/puritysb/AgentDeck/actions/runs/47536803691) · [npm baseline](https://github.com/puritysb/AgentDeck/releases/tag/npm-v2.1.6) · [firmware baseline](https://github.com/puritysb/AgentDeck/releases/tag/esp32-v2.1.1) · [Vobot approval](integrations/vobot/README.md#gallery-release)

### iOS and ESP32 patch release decision (2026-12-04)

| Target | Public baseline | Existing candidate | Release candidate | Reason |
| --- | --- | --- | --- | --- |
| iOS/iPadOS and embedded watchOS | 2.2.0 | 2.2.1 TestFlight, build 12601 | 2.2.1, next iOS-only CI-assigned build | Patch for the existing Dashboard and Watch remote monitoring. Includes the iPhone Duo layout and Watch presentation changes. |
| ESP32 firmware | 2.1.0 | Development firmware from `a4e98501b` | 2.1.1 | Patch for readability and display navigation on existing boards. T-Embed and T-Display-S3-Pro layouts remain experimental. |

The [December 4 App Store Connect inventory](https://github.com/puritysb/AgentDeck/actions/runs/47164451139) confirms iOS 2.2.0 is the public version and macOS 2.2.4 is ready for sale. Use an iOS-only release ref for 2.2.1 because the Apple archive workflow matches its marketing version to the ref. The macOS public version remains 2.2.4.

A development-signed build from `a4e98501b` received a Production CloudKit observation on an iPhone 14 Pro Max and Apple Watch Series 10. The iOS simulator passed 17 fold-layout and Watch-model tests. Physical Duo folding, Watch complication links, Smart Stack, offline recovery and the WatchConnectivity forwarding path were outside that result. ESP32 state transitions passed on TRMNL 7.5-inch, TTGO, NM-EPD-420, T-Embed and T-Display-S3-Pro. TRMNL and TTGO updated via OTA. The T-Embed and T-Display-S3-Pro lab OTA attempts failed and both booted the same candidate over USB. Panel refresh counters advanced on the two e-ink boards. Those counters do not establish visual legibility. TC001 was not part of the December 4 firmware update.

### Next macOS release scope

Schedule the on-by-default notch island and session navigation for the next Mac App
Store release after 2.2.4. The proposed milestone adds a workflow from
waiting-session status to the existing workspace on Mac. The December 6 release decision assigns this workflow to macOS 2.3.0. Before delivery, check the signed Release archive and exercise
notch placement, the hidden status item and its return when the setting is off
or the notch display is gone, the Control Tower from the island, an exact iTerm2 tab jump, app activation, and
the Dashboard fallback on a Mac with a notch.

A locally signed App Sandbox probe using the production destination code
switched between two temporary tabs in iTerm2 3.7.9 and activated the running
app when given only process evidence. The universal macOS Release build passed
the App Store archive checks with a local verification signature. The validation
Mac had external displays only. Physical notch placement still needs a MacBook
check.

#### macOS 2.3.0 introduction and delivery

The web introduction follows a waiting session from the island to Work.
The [12-second iTerm2 sequence](apple/appstore-submission/APP_PREVIEW_STORYBOARD.md#notch-mode-for-the-next-macos-release)
is a separate storyboard awaiting a MacBook capture. The
[localized What's New draft](docs/appstore-metadata-draft.md#prepared-macos-230-update-text)
covers the setting, supported tab navigation and the menu-bar option.

The [2.3.0 media selection](apple/appstore-submission/README.md#macos-230-selected-set-notch-island-and-refreshed-aquarium-prepared-2026-12-06)
includes ten screenshots and three previews for each of English, Korean and
Japanese. The Store captures show standalone Codex usage. The 60-second web
video also shows relayed Claude usage. Compare the simulated notch with a
physical MacBook before uploading and replace any frames that differ.

[Signing run 47589478234](https://github.com/puritysb/AgentDeck/actions/runs/47589478234)
exported macOS 2.3.0 build 13401 from `ddfb51a14` with upload disabled.
Commit `20171408f` adds the media captured from that candidate. For delivery,
run the macOS-only archive and upload from the final media-inclusive revision.
Use that same revision, its new build number and its successful upload run for
the App Store Connect preparation and submission checks.

### Next release scope and introduction storyboard (2026-11-29 draft)

Compare each channel with its last delivered artifact. The
[November 29 App Store Connect readback](https://github.com/puritysb/AgentDeck/actions/runs/46208106460)
shows macOS 2.2.3 and iOS 2.2.0 ready for sale. The latest valid builds
observed for their respective trains are macOS 13001 and iOS 2.2.1 TestFlight
12601. The four public npm packages report 2.1.5 as `latest`, with 2.1.6 unused
at the November 29 registry readback.

| Channel | Candidate decision | Evidence before delivery |
| --- | --- | --- |
| macOS / Mac App Store | **2.2.4 patch**, after public 2.2.3 build 13001 from `45bac7eca`. Adds the optional permission-wait sound and improves OpenClaw health and Antigravity state reporting. | Export and check the exact Xcode 27 Release candidate. Exercise the sound setting on and off with normally launched Claude Code. Check the localized notes and inherited media against that Store build. |
| npm / CLI and Node daemon | **2.1.6 patch**, after npm 2.1.5 from `45bac7eca`. Improves OpenClaw health and Antigravity state reporting and updates the native SQLite dependency. | Pack all four packages. Check clean installation and native Node compatibility, then run the three-mode daemon soak with the installed candidate and a real agent turn. |
| iOS/iPadOS + embedded watchOS | Prepare separately after public iOS 2.2.0 and TestFlight 2.2.1. The scope is the iPhone Duo fold layout and #845 Watch changes. Choose the Store version after device verification and a fresh App Store Connect readback. | On iPhone Duo, verify book and tabletop layouts. Test paired iPhone-to-Watch updates, foreground sync, offline recovery, complication links and Smart Stack on a paired Watch. |
| Android | Defer the CI wait display patch until a signed candidate shows the corrected state on hardware. | Verify the release APK/AAB, the aquarium's WAIT label and the passage out of waiting when CI finishes. |
| ESP32 firmware | Defer the display changes while physical tests are pending. The T-Embed knob and T-Display-S3-Pro strip remain experimental. | Check TRMNL, TTGO, 4.2-inch e-ink and the TC001 glyph on the affected boards. Verify the release matrix and artifact manifest when cutting firmware. |
| Stream Deck / Ulanzi / Vobot | Compare against the delivered package for each channel before proposing a version. | Verify a user-visible package delta, then exercise the DRM-processed Stream Deck dials, Ulanzi Studio LCD keys, or Vobot Mini Dock attention and recovery as applicable. |

The npm and macOS baselines already contain the changes to the terminal
Dashboard, CI wait verdicts, command activity text, macOS Work layout and
Codex answers in Timeline where those changes apply. The Node pixel glyph
fix is also in the npm 2.1.5 source. The Android wait display and the TC001
firmware still have their own delivery gates.

The dated npm and macOS changelog entries are candidate copy. Confirm the
delivery date, exact build and runtime evidence before tagging or submitting.
App uploads, tags, public package publication and the web video remain on hold.

#### Introduction video storyboard

Use the November 28 App Motion Kit scene fields (`source`, `start`, `sec`,
`title`, `tag` and optional web `crop`) with fresh AgentDeck captures and
AgentDeck branding. Record original-speed takes with a fictional workspace;
label the example sessions. Capture an actual supported request and response
and retain the on-screen result from the same session. If the Store candidate
only supports reading the selected request, end that cut on the request and
its context. Capture a supported response using its own verified app/host
combination for the web and community cuts.

The November 29 web draft uses a Mac Dashboard capture with a connected
local Node daemon and a disposable OpenCode session named `Local Demo`. It
labels the example sessions throughout.

| Time in web cut | Shot | On-screen evidence |
| --- | --- | --- |
| 00–04 | Show three example sessions in the Mac Dashboard. | `Local Demo` changes to `APPROVE`. |
| 04–13 | Open `Local Demo` from the Dashboard. | The session name and its `node --test` request appear in Work. |
| 13–23 | Click `Allow once` in the Mac Work tab. | The approval buttons disappear and the session starts working. |
| 23–30 | Follow `Local Demo` back to the Dashboard Timeline. | The same session reports `One test passed`. |
| 30–43 | Keep the Mac Work tab footage. Show where pending requests appear and where to find the session after approval, then return to Dashboard. | Work shows `Local Demo` before and after approval. |
| 43–52 | Show the Dashboard result again, then the live preview call to action. | The Timeline retains the result and the closing caption points to the live preview. |

This release omits the Vobot hardware shot. The 52-second draft is a
1920 × 1080 H.264 MP4 at 30 fps with no audio track. The muted review at
430 px confirmed that the approval state is visible within three seconds
and that the request, one-time approval and test result are readable.

When the web cut is published, place it in the first introduction slot on
the [product page](https://puritysb.github.io/AgentDeck/). Keep the existing
2:24 product tour available for detail and place device and marketplace
links in setup.

| Cut | Timing and edit |
| --- | --- |
| Community, 35 s | 00–04 wait appears, 04–12 read the request, 12–22 respond, 22–31 show the result, 31–35 close on the original question of how to notice a waiting session. |
| App Store, 28 s | 00–04 wait appears, 04–12 open the request, 12–22 show the supported action or request context, 22–28 show the corresponding result or stay on the readable request. Use the waiting session as the poster frame. |

Use platform-specific app captures for the Store cut. Export Mac at
1920 × 1080 landscape and each iPhone/iPad cut at the accepted size for its
target display.

For future edits, recheck the cut at mobile size with sound muted. The wait
should be legible within three seconds and the action understandable within
ten seconds. Keep captions clear of controls, remove private session details
from capture, and verify the poster and captions for each release locale. See the
[feature matrix](docs/appstore-feature-matrix.md) and
[Apple preview specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/app-preview-specifications/).
App upload and public deployment remain on hold.

### npm 2.1.5 and macOS 2.2.3 release decision (2026-11-25)

| Target / routes | Last verified public version | Proposed version | Class and user-visible reason |
| --- | --- | --- | --- |
| CLI and Node daemon / npm | 2.1.4 for bridge, hooks, shared and setup | 2.1.5 | Patch: observe OpenCode 2.x again (#832); count OpenCode 2.x and Antigravity background work (#832); name Antigravity conversations by workspace and fix two-session deck labels (#834); color the Antigravity mark and keep an off-duty Dot pearl on pixel displays (#833); Android USB reverse ownership (#824); Vobot TLS display state (#820). |
| macOS / Mac App Store | 2.2.2 / 12901 (`READY_FOR_SALE` at the 2026-11-25 ASC readback) | 2.2.3, next CI-assigned macOS build | Patch: the same observation fixes in the Mac daemon (#832, #833, #834), and the app upgrades an unedited OpenCode observer it installed (#836), so an update reaches OpenCode 2.x users. |

Previous behavior: OpenCode 2.4 rejected the 1.x observer at load, so a 2.x
session was never observed and the process scan showed the shared
`opencode serve --service` as an idle session named after the home folder.
New behavior and tests: plugin v8 exports `{id, server, setup}` and maps the
2.x event stream (`opencode-install.test.ts`, live 2.4.1 capture in the
2026-11-24 devlog). The Swift app's launch upgrade is covered by
`OpenCodeObserverSetupTests`.

Unchanged: iOS (no daemon), Android, ESP32, Stream Deck and Ulanzi. The deck
label fix (#834) reaches Stream Deck and Ulanzi with their next round; the
IPS10 color fix (#833) with the next ESP32 round.

macOS 2.2.2 was recorded above as a withdrawn draft; ASC shows it public on
build 12901 (source `2696f6915c`). Mac changes since that source are only
#832–#834 and #836.

Delivery receipt (read back 2026-11-25):

- npm 2.1.5: tag `npm-v2.1.5` at `45bac7eca`; `npm-release.yml` run
  45486137926 published `@agentdeck/shared`, `hooks`, `bridge` and `setup`
  2.1.5 (registry readback, setup readme present) and the GitHub release.
  Packed from the same commit, installed globally on the maintainer Mac and
  soaked in all three daemon modes (CLI only, Swift only, both with takeover and
  Swift reclaim) with real Codex and OpenCode turns before tagging.
- macOS 2.2.3: `apple-release.yml` run 45487700964 (macOS only, no tag)
  uploaded build 13001 from `45bac7eca`; ASC processed it `VALID`, prepared it
  on version 2.2.3 and submitted it at 2026-11-24T22:25Z. State:
  `WAITING_FOR_REVIEW`. The 2.2.2 media carries over. Not public until ASC
  shows `READY_FOR_SALE`.

### macOS 2.2.2 draft decision (2026-11-21)

| Target / route | Last verified public build | Draft | Proposed build | User-visible reason |
| --- | --- | --- | --- | --- |
| macOS / Mac App Store | 2.2.0 / 11901 | 2.2.2, replacement under the same version | Next CI-assigned macOS build | Keep session creatures visible while 3D starts or resumes. Patch for existing 2.2 device support. Compatible devices with an opted-in TLS connection can receive display power and dimming state when authorized. The Store listing regains the aquarium preview and ordered screenshots. |

The [public macOS build](https://github.com/puritysb/AgentDeck/actions/runs/43679291879)
came from `f9dd73e21424`. Use a macOS-only Xcode 27 workflow dispatch for
2.2.2. The [verified draft media](https://github.com/puritysb/AgentDeck/issues/806#issuecomment-7063659448)
contains seven screenshots and one preview per locale. Release automatically after App Review approval. The separate iOS 2.2.1 TestFlight delivery remains
on its own build.

**App Store Connect readback (2026-11-21 23:56 KST).** The [macOS-only upload run](https://github.com/puritysb/AgentDeck/actions/runs/44911991871)
used Xcode 27.1 to archive and verify the exported PKG from `8e67e3ef7925`.
Apple processed build **12801** as `VALID`, and the build is attached to macOS
2.2.2. English (US), Korean and Japanese What's New text matches the
[prepared copy](docs/appstore-metadata-draft.md#prepared-macos-222-update-text).
Each locale retains the verified seven screenshots and one processed preview.
That readback showed `PREPARE_FOR_SUBMISSION` with manual release selected.

**App Store Connect readback (2026-11-22 13:45 KST).** Build 12801 was submitted
at 11:14 KST and withdrawn after the local macOS Dashboard showed an empty 3D
aquarium after the window returned. The submitted source switches to 3D as
soon as its assets load, before the renderer confirms its first update. The
review submission is `COMPLETE`, the version is `DEVELOPER_REJECTED` and
there is no active macOS review. Build 12801 remains attached while the
replacement is verified. The version is set to `AFTER_APPROVAL`.

The [pre-release verification receipt](verification/receipts/2026-11-21-8e67e3e.json)
records the passing automated run, including the macOS Release build,
XCTest and App Store submission bundle checks. Physical lab checks were
unattested in that run.

### Apple 2.2.1 release decision (2026-11-20)

Readback first: App Store Connect (`asc-certificates.yml store-status`, run
44664584186, 2026-11-20) reports **iOS 2.2.0 and macOS 2.2.0 both
`READY_FOR_SALE`**, from review submissions of 2026-11-15 (iOS 11:20Z, macOS
11:11Z, both `COMPLETE`). The latest processed build at that readback was 12101. No
`apple-v2.2.0` tag exists; the 2.2.0 decision below remains the scope record.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| iOS + iPadOS + embedded watchOS / TestFlight external, then App Store | 2.2.0 (build per ASC; highest processed 12101) | None for 2.2.1 | 2.2.1 / next CI-assigned build above 12101 | Patch: the Dashboard follows the iPhone Duo's fold (book and propped-half-open layouts) instead of placing the attention card on the crease; completes the form-factor-readable Dashboard. | Existing 2.2 scope; no new milestone. |

macOS is not delivered: it compiles the fold layout but never receives a display
division, so its behavior is unchanged. Delivery is a manual iOS-only
`apple-release.yml` dispatch (`platform=ios`, `upload=true`), not an Apple tag,
which would build and upload both platforms. The build goes to an external
TestFlight group so the #799 reporter can verify it on hardware before App Store
submission. Evidence so far is the iPhone Duo simulator (iOS 27.1) and
`DashboardFoldLayoutTests`.

Delivery readback on November 21: iOS 2.2.1 build 12601 was uploaded at
11:15 KST ([CI log](https://github.com/puritysb/AgentDeck/actions/runs/44852515661)).
The public version on both Apple storefronts remained 2.2.0. External tester
assignment for build 12601 was not confirmed in that readback.

### Stream Deck and Ulanzi 2.1.1 marketplace submissions

Both packages were submitted on 2026-11-16 from the source tree recorded in
[fbcbc33f16d94c93efdf709aacf8369b8ab8812f](https://github.com/puritysb/AgentDeck/commit/fbcbc33f16d94c93efdf709aacf8369b8ab8812f).
The saved submission files matched the following SHA-256 digests on 2026-11-21.

| Channel | Submitted file SHA-256 | Marketplace readback on 2026-11-21 |
| --- | --- | --- |
| Stream Deck 2.1.1.0 | `ad29851c0564c0c790dd776158c2e297f0ebac52297cb024e4bf4b3d6b48e250` | 2.1.1 in review, 2.1 public. Automatic publication was off at submission. [Elgato receipt](marketplace/elgato/LISTING.md) |
| Ulanzi 2.1.1 | `dbbdf6e14fd996e697c5ddf78814d7188450c165139491b8f73511108bb32e6c` | 2.1.1 public for D200, D200H and D200X. [Workshop receipt](marketplace/ulanzi/LISTING.md) |

The latest GitHub Release for each plugin was 2.1.0 at readback. The hashes
identify the submitted files. Future builds use the dependencies on their own
source commit. Check the four assigned dials on the DRM-processed Elgato build
before publishing it.

### Apple 2.2.0 release decision (2026-11-14)

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| iOS + iPadOS + embedded watchOS / App Store | 2.1.0 / 10301 | No iOS 2.2.0 version in this record; recheck the ASC inventory before upload | 2.2.0 / next CI-assigned build above the highest consumed build | Minor: users can newly follow their Mac's agents away from its network (Remote tab over private iCloud, content-free alerts) and from an included Apple Watch app with complications. | **2.2 Remote monitoring** milestone; first Watch delivery. |
| macOS / Mac App Store | 2.1.1 per the 2026-11-10 CHANGELOG entry; read back ASC before upload | Private macOS TestFlight 2.2.0 / 11201 (earlier CloudKit candidate, not submitted) | 2.2.0 / next CI-assigned build above 11201 | Minor: the Mac can share encrypted work counts, attention updates and optional session/allowance details to the user's private iCloud. Also ships the Unreleased Dashboard, timeline and CI-wait fixes. | **2.2 Remote monitoring** milestone (publisher side). |

Unchanged targets: npm, Android, ESP32, Stream Deck and Ulanzi have no 2.2
scope in this decision. Root `VERSION` stays 2.0.0. The milestone ships only
after the Production gates in
[apple-remote-observation.md](docs/apple-remote-observation.md) and the
[2.2.0 media selection](apple/appstore-submission/media-2.2.0-selection.json):
a Production CloudKit read and forwarded alert on physical iPhone and Watch, a
signed iOS archive with the two Watch profiles passing
`verify-appstore-archive.sh`, the Mac publisher on a signed Production build,
and a complication capture from a real face. The device TLS listener included
in the macOS build stays opt-in and unadvertised; its review note describes it.

### npm 2.1.4 release decision (2026-11-20)

| Target / routes | Last verified public version | Proposed version | User-visible reason |
| --- | --- | --- | --- |
| CLI and Node daemon / npm | 2.1.3 for bridge, hooks, shared and setup | 2.1.4 | Patch: list a managed `agentdeck claude` session once (#802, user report), accept bleak 3.1 in the managed BLE runtime, update `ws`. |

Previous behavior: with the CLI daemon running, the managed session also showed
as an `observed:claude:` row after its first prompt, because the observer
deduplicated only inside a scan started by a caller with no managed list. New
behavior and test: `collect()` applies the caller's managed list to every read
(`passive-observer.test.ts`, regression case fails on 2.1.3). bleak 3.1 was
exercised live: both configured panels (iDotMatrix, Timebox) reconnected under
it. The four npm packages ship together.

Unchanged: Android, ESP32, Stream Deck and Ulanzi. Apple 2.2.0 follows its own
decision above and goes to external TestFlight before App Store submission.


#### npm 2.1.4 pre-tag acceptance (2026-11-20)

Candidate `8f0fb2a7` passed `verify:full --record`
([receipt](verification/receipts/2026-11-20-71c010c.json); e2e and the Windows
runtime run in CI) and the isolated packaged-daemon acceptance with a 30-second
soak. The four tarballs were then installed globally over the maintainer's
`agentdeck` command (Node 26.5.0, `diag native` ready, daemon build
`e9e43cb3dce4`). The counterpart was a local macOS 2.2.0 build 5, not the Store
build.

- **Upgrade finding:** the BLE requirements digest changed with #797, so the
  installed candidate reported the existing environment "not prepared" and both
  BLE panels stayed off. `agentdeck ble setup` rewrote the marker (bleak 3.1.0),
  and a daemon restart was needed before the workers started. The CHANGELOG
  entry now tells upgrading users to run it, as 2.1.2 did for cryptography.
  iDotMatrix then connected. Timebox reported "device not found" because it
  was powered off; once switched on it connected under the same bleak 3.1.0
  environment (restored daemon, same BLE code as the candidate).
- **Both, Node first:** Node held the only 9120 listener and the app was its
  client; a headless Codex turn was ingested.
- **CLI only:** after quitting the app, a Codex turn was ingested; Pixoo online
  with a frame, 12 serial ports, iDotMatrix connected.
- **Swift only:** after `daemon stop`, the app bound 9120 in 160 s; a Codex turn
  appeared in its timeline (completed, 6 s).
- **Both, takeover:** `daemon start` over the Swift daemon took 9120 in 46 s;
  the app reconnected as a client and a further Codex turn was ingested.
- **#802:** the maintainer's `agentdeck claude` session (bridge pid 67365,
  claude pid 67374) appeared once in the roster, with no observed duplicate.

The previous mode (CLI linked to the source checkout, Node daemon build
`884cbfaed924`, app as client) was restored.

### npm 2.1.3 release decision (2026-11-16)

| Target / routes | Last verified public version | Proposed version | User-visible reason |
| --- | --- | --- | --- |
| CLI and Node daemon / npm | 2.1.2 for bridge, hooks, shared and setup | 2.1.3 | Preserve opted-in device TLS custody across macOS app and CLI handovers, and deliver the terminal dashboard, session activity and CI status fixes. |

The patch keeps device TLS opt-in. Existing device pairing continues on its
current transport until an operator provisions the secure listener and device
credentials. The four npm packages ship together.

Before tagging, verify the packaged CLI through the installed command, run the
three-mode daemon soak, and exercise TLS credential continuity through both
ownership directions with a compatible signed macOS app. Include the case
where Swift serves the daemon port with a TLS replica and Node retains the
owner credentials. Verify the published package versions and setup installer
after the registry finishes processing all four uploads.

### npm 2.1.2 release decision (2026-11-11)

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| CLI + Node daemon / npm | 2.1.1 | None for 2.1.2 | 2.1.2 | Patch. Update `ws` for the WebSocket memory exhaustion advisory and enforce the BLE cryptography minimum before reusing Python environments. | Existing CLI, daemon and optional BLE support. |

The npm candidate includes [#747](https://github.com/puritysb/AgentDeck/pull/747)
and [#757](https://github.com/puritysb/AgentDeck/pull/757). The BLE regression
tests exercise managed and legacy virtual environments and `AGENTDECK_BLE_PYTHON`.
Release verification also checks the installed packages and daemon handoff.

#### npm 2.1.2 pre-tag acceptance (2026-11-11)

Candidate `893fa8c2` passed all 27 automatic release checks. The
run passed 7,645 Vitest tests, 39 daemon end-to-end tests and clean npm package acceptance
with a 60-second soak. See the [verification receipt](verification/receipts/2026-11-11-893fa8c.json). The first run used macOS Bash 3 for design lint. The
rerun used Homebrew Bash and passed.

The installed candidate reported 2.1.2 on Node 26.5.0, loaded the native SQLite
binding and reported BLE ready with cryptography 50.0.2. The App Store
counterpart was macOS 2.1.1 build 11401. A directly launched Codex turn
completed under each daemon in isolation. The Swift app showed the turn, and
both daemons produced changing Pixoo frames with the display online. The
Claude CLI returned an authentication error, so Codex supplied the live turns.

With both processes running, Node owned the only listener on 9120 and the app
showed its roster. Swift recovered 9120 within four minutes after Node stopped.
The app showed the recovered roster, Pixoo and 12 serial connections. The
previous Node-only operating mode was restored.

#### npm 2.1.2 delivery checkpoint (2026-11-11)

[PR #761](https://github.com/puritysb/AgentDeck/pull/761) merged as `67aee161`.
The [npm Release run](https://github.com/puritysb/AgentDeck/actions/runs/42947773379)
published all four packages. The [GitHub Release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v2.1.2)
became public on 2026-11-11 at 11:51 KST.

Registry readback verified `latest` at 2.1.2 and `gitHead` at
`67aee1616174d7a5742f442bb19f2d3901f84b80` for `@agentdeck/hooks`,
`@agentdeck/shared`, `@agentdeck/bridge` and `@agentdeck/setup`. The setup
package had a registry README.

After installing the public packages globally, the CLI reported 2.1.2.
`agentdeck ble status` reported the existing environment ready. The installed
bridge resolved ws 8.22.2, and the BLE Python loaded cryptography 50.0.2.
The native SQLite check passed under Node 26.5.0.

### Apple macOS 2.1.1 release decision — 2026-11-10

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| macOS / Mac App Store | 2.1.0 / 10301 | No 2.1.1 version or build in the ASC inventory. Private macOS TestFlight 2.2.0 / 11201 is valid. | 2.1.1 / next CI-assigned build above 11201 | Patch: open Work in its own Dashboard screen and keep the selected task and access to Usage & Services as the window resizes. | Improves the existing local macOS Dashboard. |

[ASC inventory](https://github.com/puritysb/AgentDeck/actions/runs/42680239547)
and [PR #748](https://github.com/puritysb/AgentDeck/pull/748) establish the
candidate scope. The private 2.2.0 candidate included additional CloudKit code.
This patch starts at the merged Work source on master and requires a new signed
macOS build and runtime acceptance. Use the single-platform manual upload workflow.
The public iPhone/iPad version remains 2.1.0.

The Mac draft selects two native Work captures per locale from the synthetic
compact and split layout tests. The [2.1.1 media selection](apple/appstore-submission/media-2.1.1-selection.json)
pins the six screenshots. The old Collaboration video shows controls and reply
indicators that are no longer part of this release. The 2.1.1 draft removes that
preview and verifies the new screenshots after Apple processes them.

### npm 2.1.1 release decision — 2026-11-08

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| npm / hooks, shared, bridge, setup | 2.1.0, registry read back November 8 | None; all four 2.1.1 versions checked unused | 2.1.1, four packages in lockstep | Patch: keep authenticated device-photo uploads inside the photo directory (#740) | Completes the existing photo-upload boundary; no new milestone |

The owner authorized npm-only publication on November 8. Only the four public
npm manifests and the daemon version mirror advance. Apple, Android, ESP32,
Stream Deck and Ulanzi remain on their delivered versions; root `VERSION` remains
2.0.0. Full pre-release verification, packaged acceptance and the pre-tag
three-mode daemon soak remain required. This decision is not a delivery receipt.

#### npm 2.1.1 pre-tag acceptance — 2026-11-08

Clean candidate `e01bfd6b` passed `pnpm verify:full --record --allow-keychain`:
27 automatic gates passed, including 7,622 Vitest tests (42 skips), macOS/iOS
and optimized DotPreview builds, CloudKit fixtures, ESP32 builds and 12 clean
npm package checks with a 60-second daemon soak. The
[recorded receipt](verification/receipts/2026-11-08-e01bfd6.json) distinguishes the
Windows host skip and four unperformed channel-specific labs from passes.
The initial run lacked the x86_64 Rust standard library; a task-scoped Rust
1.97.0 toolchain supplied it, and the clean candidate's full rerun passed.

The four candidate tarballs were installed through the maintainer's real CLI
command path on Node 26.5.0; native ABI and the installed photo-path boundary
passed. The counterpart was the public Mac App Store app 2.1.0 / 10301, with its
Store receipt verified. Swift-only and CLI-only modes each completed a directly
launched synthetic Claude turn; the app, rendered Pixoo frame and live downstream
transport were observed. With both processes running, Node held the sole 9120
listener and the app read its roster. After CLI shutdown, Swift recovered 9120
without intervention in 177.2 seconds and restored Pixoo, D200H and eleven serial
connections. A 120-second observation was too short for the existing macOS bind
retry/failure-memory policy; the repeated 300-second observation captured recovery.
No manual hook reinstall or token rotation was needed. Optical measurements and
new Bluetooth permissions were not attested. Private screenshots remain local.
The prior manual Node operating mode was restored with the installed candidate.
At this pre-tag checkpoint, publication remained pending the release PR, exact
tag and registry readback. Completed delivery is recorded below.

#### npm 2.1.1 delivery checkpoint — 2026-11-08

[PR #743](https://github.com/puritysb/AgentDeck/pull/743) merged as `b7246c33`.
Only `npm-v2.1.1` was tagged, at that exact merge commit. The
[npm Release run](https://github.com/puritysb/AgentDeck/actions/runs/42476618100)
completed successfully and the
[GitHub Release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v2.1.1)
became public at **2026-11-08 11:43:54 UTC** (20:43:54 KST).

Public registry readback verified all four exact versions, `latest` tags and
`gitHead` values at 11:44 UTC. Each `gitHead` matches the full tagged merge SHA
`b7246c33d59a27022960389d3d2a0d7439177cdd`.

| Package | Exact version | `latest` |
| --- | --- | --- |
| `@agentdeck/shared` | 2.1.1 | 2.1.1 |
| `@agentdeck/hooks` | 2.1.1 | 2.1.1 |
| `@agentdeck/bridge` | 2.1.1 | 2.1.1 |
| `@agentdeck/setup` | 2.1.1 | 2.1.1 |

The setup registry README was non-empty (4,189 characters returned by
`npm view @agentdeck/setup readme`). Hosted release-PR checks finished with
30 passes and two conditional skips; all eight CodeQL categories succeeded.
The [download transport recovery](docs/security-scanning.md#github-release-download-recovery)
passed fifteen offline regressions and a fresh isolated ips35 inventory, followed
by successful full hosted inventory and Rust/Java scans. Local quick and
changed-area verification passed; the full npm candidate receipt and three-mode
acceptance above remain the product verification evidence.

All four public archives were downloaded with npm and their SHA-512 integrity
values matched registry metadata. The publisher retained the license-copy
`prepack` entry that pnpm's candidate archives omitted. The linked local
dependency layout also produced 146 different module-label prefixes in
`dot-runtime.mjs`; normalizing only that dependency-root prefix made the bundle
identical. Every other payload file matched byte for byte. These are packaging
metadata/location-label differences, with unchanged program logic.

The global CLI was then installed from the four exact public npm versions.
Its public bundle matched the downloaded archive, native ABI probes passed,
and the supported `daemon restart --no-build` completed on port 9120.
Runtime and installed build digests both read `7443cb52437e`; the Node daemon
retained manual operation without registering a service.

Apple, Android, ESP32, Stream Deck and Ulanzi delivery versions were unchanged;
root `VERSION` remains 2.0.0. No other channel was tagged or uploaded in this
delivery.

### Android 2.1.1 delivery 2026-11-11

Android 2.1.1 (build 32) is a patch for USB reconnect after an automatically
selected Wi-Fi endpoint refuses authentication. Both artifacts use the Android
source from `358dd683`, which merged [PR #760](https://github.com/puritysb/AgentDeck/pull/760),
with the version set to 2.1.1 (32). The GitHub tag points to release commit
`986adc64`. Subsequent changes on master are outside these published binaries.

| Channel | Verified delivery |
| --- | --- |
| Google Play | Build 32 was published to internal testing at 09:14 KST. The same AAB was promoted to production at 23:24 KST, with a 100% rollout across 178 countries and regions. The Korean [public listing](https://play.google.com/store/apps/details?id=dev.agentdeck&gl=KR) showed 2.1.1 and the USB reconnect notes. AAB SHA-256 `fcf71e48fa462c4e6b61337f9cc8052634ea41f759937944ab1a6da020416e36`. |
| GitHub APK | [Release](https://github.com/puritysb/AgentDeck/releases/tag/android-v2.1.1) published at 23:56 KST after [release CI](https://github.com/puritysb/AgentDeck/actions/runs/43042327581) built and verified the signed APK. Downloaded APK SHA-256 `746fc855e7773e298a0c33a11fd139fc29850894208d1d0a1a42ff179141c12d`. |

- **Lenovo Tab** updated in place through Google Play internal testing. The app
  kept its existing data and pairing. A temporary proxy returned HTTP 401 to
  its Wi-Fi WebSocket request. After restoring USB, the same app process
  reconnected in 30 seconds.
- **Crema S and Pantone 6** updated in place using the published GitHub APK.
  Each installed APK matched the published SHA-256. Their original install
  times and app data directory identifiers matched the pre-update values, as
  did the daemon's pairing generation and approvals.
- **Pantone 6 follow-up, November 12.** On build 32, a temporary proxy returned
  HTTP 401 to the running app's Wi-Fi WebSocket request. The app recorded the
  refusal and retried USB. A separate command restored the USB tunnel, and
  the same app process was observed connected over USB four seconds after
  that command. The app data directory and daemon pairing approvals matched
  their pre-test values.
- **Lenovo Tab follow-up, November 12.** On build 32, a temporary proxy returned
  HTTP 401 to the running app's Wi-Fi WebSocket request. After the USB tunnel
  was restored, the app reconnected over USB in 27 seconds without restarting.
  Existing settings and pairing were preserved. The app data directory and
  daemon pairing approvals matched their pre-test values.
- **All three** reported 2.1.1 (32) and were registered with the Mac daemon
  after installation. Crema S and Pantone 6 used USB. Lenovo Tab used Wi-Fi
  at the final check.

### 2.1.0 delivery checkpoint 2026-11-06

All six `*-v2.1.0` tags point at merge commit `285a57d1` (PR #733). The table records each
channel's state, using this document's five-state model. Submission is not publication.

**Public storefront readback updated 2026-11-07 (UTC / KST).** Apple US storefronts,
Google Play's Korean listing and Elgato Marketplace now show the versions below.
The November 6 submission receipts are retained as history, not current review states.
A public listing does not establish every region's rollout or an installed device's version.

| Channel | Latest verified state | Evidence |
| --- | --- | --- |
| npm (`hooks`, `shared`, `bridge`, `setup`) | **Public 2.1.0** | Registry readback of all four packages; [release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v2.1.0) published after the ESP32 manifest |
| ESP32 (12 boards) | **Public 2.1.0** on GitHub | [Release](https://github.com/puritysb/AgentDeck/releases/tag/esp32-v2.1.0) manifest read back before the npm tag; installed boards are not updated by the release |
| Apple macOS / iOS | **Public 2.1.0** on both storefronts, read back 2026-11-07 | [Mac App Store](https://apps.apple.com/us/app/agentdeck-dashboard/id6784822497?platform=mac) and [iPhone/iPad App Store](https://apps.apple.com/us/app/agentdeck-dashboard/id6784822497) each show Version 2.1.0 and platform-specific release notes. Historical build 10301 submissions: [42120903436](https://github.com/puritysb/AgentDeck/actions/runs/42120903436) (macOS), [42120909299](https://github.com/puritysb/AgentDeck/actions/runs/42120909299) (iOS); [November 6 store-status](https://github.com/puritysb/AgentDeck/actions/runs/42156605122) predates this public readback |
| Android GitHub APK | **Public 2.1.0 (31)** | [Release](https://github.com/puritysb/AgentDeck/releases/tag/android-v2.1.0); APK SHA-256 `f221690cd79e9af1a90b12897052709e1474e4545f303ede83849cfbc2bcfb4f`, signer certificate SHA-256 `10603af8ec7b76237f6372106dc8b73f597576fb5f8b82ed28ce6aad31b08923` |
| Google Play | **Public listing 2.1.0**, read back 2026-11-07 | [Store listing](https://play.google.com/store/apps/details?id=dev.agentdeck): App info shows Version 2.1.0 and Updated on November 6, 2026; What's new describes 2.1 reconnection and pairing. Historical production submission: 2.1.0 (31), full rollout requested November 6, managed publishing off; AAB SHA-256 `c7de4d3d8d3d223d5190290a2549dbcb9da7347b364ea83db481b35fdfe24997`. Public readback does not attest rollout percentage or the installed Lenovo version; keep Play-installed devices on their matching signing channel |
| Stream Deck / Elgato Marketplace | **Public 2.1**, read back 2026-11-07 | [Marketplace](https://marketplace.elgato.com/product/agentdeck-dce3806b-176e-40f2-be7d-e029bec0f464) shows Version 2.1, macOS/Windows, Stream Deck 6.9 or later, 810.3 KB, and 2.1 peer-inbox release notes. Historical submitted package: 2.1.0.0, SDK 3, DRM Yes, dials Yes, default profiles Yes; SHA-256 `b2b19fa3f6f15c7869bfaefbf9256a42361ab9fe9011f9bd0b8d34951e3d146f`. Listing availability does not attest physical encoder operation in the DRM-processed build |
| Ulanzi Workshop | **Submitted 2.1.0** on November 6; current public version **unverified** | Saved Workshop ZIP is byte-identical to the public [2.1.0 GitHub release](https://github.com/puritysb/AgentDeck/releases/tag/ulanzi-v2.1.0) ZIP (SHA-256 `60d2500933947f1584e8e95856b070803f017697fd81bcd5fcd455f8a1430855`); seven locales restored, Dial/AU05 excluded. Includes the QA fixes from #730 (#731, #732). The [public listing](https://ugc.ulanzistudio.com/contentView/1239890184745660416) rendered blank in the November 7 readback; its last readable 1.8.1 observation was October 28, not a claim about today |

The Mac app includes its own native daemon. iPhone/iPad, Android and deck plugins
are companion surfaces; their available controls depend on a reachable daemon
and integration. The 2.1 peer-inbox dictation feature requires the **npm/Node daemon
2.1 on macOS** and a compatible Claude Code version; it is not a claim about the native
Mac App Store daemon. Ulanzi support covers D200H and D200X LCD keys, not D200X encoders.
No client installation, firmware flash or new release was performed for this documentation readback.

Issue disposition at the November 6 delivery checkpoint (historical):

- #730 is closed with the Workshop receipt.
- #544 is closed after the D200X receipt and the 2.1.0 delivery.
- #673 is folded into #674, which tracks store publication, Lenovo and installed boards.
- #675 was open for physical held/refused status at this checkpoint; the [November 8 closeout](#claude-inbox-acceptance-closeout-2026-11-08) makes that follow-up optional.
- #551 and #635 are unchanged.
- The two draft advisories fixed by this release now list 2.1.0 as patched. Their publication is still pending coordination.

### Claude inbox acceptance closeout — 2026-11-08

[#675](https://github.com/puritysb/AgentDeck/issues/675) meets its completion
conditions: terminal ownership guards and receipt-correlated peer delivery are
merged in [#709](https://github.com/puritysb/AgentDeck/pull/709) and shipped since
npm 2.1.0, retained in npm 2.1.1. Stream Deck and Ulanzi 2.1.0 carry the status
wording. The [D200X receipt](https://github.com/puritysb/AgentDeck/issues/675#issuecomment-6665010780)
confirms Ghostty and cmux delivery to the intended recipient, `received by Claude`
and no terminal fallback duplicate. Isolated real-Claude protocol checks cover
accept/hold/refuse; automated tests cover receipt correlation and deck rendering.

**Optional physical follow-up, not a closure or release gate:** held/refused VOICE
display and transitions after approval, decline or recipient exit remain
unverified on a physical deck. The D200X receipt did not reproduce denied,
expired, dropped or submitted/receipt-pending either. No physical acceptance is
claimed for these states. This follows the [maintainer's optional-check disposition](https://github.com/puritysb/AgentDeck/issues/675#issuecomment-6681640620)
and the owner's November 8 closeout decision; it does not require further testing
from the reporter. The [disposable-settings recipe](https://github.com/puritysb/AgentDeck/issues/675#issuecomment-6680600133)
is a proposed procedure, not a completed device run. Standalone Swift and Windows
peer inbox support remain outside this Node macOS/Linux delivery scope.

### 2.1.0 candidate collection — 2026-11-04

The owner requested **2.1.0** as the next collection bucket. It was a
planning label until the 2.1.0 tags; delivery is recorded in the checkpoint above.
Most of the delta repairs existing 2.0 promises; the minor milestone is
justified by one new capability, recorded in the release decision below. Keep
manifests and consumed Store build numbers unchanged until the final version
and channel decision is recorded before packaging.

| Scope | Candidate content | Source / boundary |
| --- | --- | --- |
| Apple / Android connectivity | Recover the selected host after bounded retries; preserve explicit Disconnect, authentication cooldown and stale-attempt fencing | [#680](https://github.com/puritysb/AgentDeck/pull/680); old installed Play clients still need a correctly signed update |
| Node / Swift ownership and pairing | Bounded CLI rotation readback; single foreground Swift custody handoff | [#722](https://github.com/puritysb/AgentDeck/pull/722); does not silently approve new devices |
| Node / Swift device reliability | Bounded macOS USB registry discovery; current BLE dependency installation and installed app identity | [#678](https://github.com/puritysb/AgentDeck/pull/678), [#717](https://github.com/puritysb/AgentDeck/pull/717) |
| Runtime security and CI | Input/transport boundaries, credential custody, retained inbox resources and reviewed dependency updates; native CodeQL and scan freshness checks | [#690](https://github.com/puritysb/AgentDeck/pull/690), [#707](https://github.com/puritysb/AgentDeck/pull/707), [#709](https://github.com/puritysb/AgentDeck/pull/709), [#711](https://github.com/puritysb/AgentDeck/pull/711), [#712](https://github.com/puritysb/AgentDeck/pull/712), [#721](https://github.com/puritysb/AgentDeck/pull/721); includes native key storage and Android credential-backup exclusion; keep private report details private |
| Pixoo64 | Restore the panel-specific Tide scene on this desk, reserve readable Dot space, preserve the bottom provider usage rows, and preview the selected scene | [#724](https://github.com/puritysb/AgentDeck/pull/724), merged; verification and deployment evidence recorded with its PR. Dot remains Node/development-preview only; ordinary Apple Store builds exclude Dot |
| Node / Swift re-pair feedback | Re-pair requests remain visible after an old credential generation is retired | [#723](https://github.com/puritysb/AgentDeck/pull/723), merged and integrated; retired grants still require explicit approval |
| Node observed sessions | Live cmux workspace/surface titles and receipt-correlated Claude peer dictation, with terminal ownership checks and bounded inbox resources | [#709](https://github.com/puritysb/AgentDeck/pull/709); delivery and controller acceptance were tracked on [#544](https://github.com/puritysb/AgentDeck/issues/544) / [#675](https://github.com/puritysb/AgentDeck/issues/675); see the [November 8 closeout](#claude-inbox-acceptance-closeout-2026-11-08) for completed scope and optional physical status checks; standalone Swift peer inbox support is not claimed |
| ESP32 trust and recovery | Persist the selected endpoint and credential together; refuse ambiguous discovery and confirmed authentication failures until trusted provisioning; repaint re-pair guidance | [#709](https://github.com/puritysb/AgentDeck/pull/709) and [#722](https://github.com/puritysb/AgentDeck/pull/722); firmware artifacts and installed builds have separate evidence in [#674](https://github.com/puritysb/AgentDeck/issues/674) |
| Stream Deck / Ulanzi | Present correlated peer-delivery status and refresh the selected VOICE tile; retain the recipient identity | [#709](https://github.com/puritysb/AgentDeck/pull/709); these are controller source changes since the public 2.0 tags, not host-only changes |
| Development dependencies | Remove unused deepmerge from the Rollup resolver with an exact-consumer patch and removal override | [#725](https://github.com/puritysb/AgentDeck/pull/725), integrated into the candidate; consumer regressions and the dated removal receipt remain authoritative |

All six immutable 2.0 tags remain the comparison baseline. Store-submission
metadata fixes (#668–#671), Korean terminology documentation (#706), and security
verification receipts are retained in history rather than presented as newly
shipped user features. The separate `codex/dot-native-local-wip` experiment is
listed for 2.1 scope review, with its local work preserved; it is not included
as a verified delivery or a Store-ready feature.
ESP32, Stream Deck and Ulanzi receive no cosmetic version bump for changes that
only affect their host daemon. Re-evaluate channel applicability from the final
diff before cutting any artifacts. Full release/archive gates and portal build
floor readback remain required for an actual release.

#### 2.1.0 release decision — 2026-11-05

**Milestone: dictation reaches Claude Code in any terminal.** Before 2.1 a
dictated prompt reached an idle observed Claude session only through a
per-terminal scripting rung (tmux, cmux, iTerm2, Terminal.app); every other
terminal failed with `no reachable terminal`. The receipt-correlated peer inbox
(#709) is a new end-to-end workflow users could not accomplish in 2.0, so the
collection is a minor milestone rather than a patch. Every other row in the
collection table is a 2.0 repair and is described as such in the notes.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| npm (`hooks`, `shared`, `bridge`, `setup`) | 2.0.0 | 2.0.0 | 2.1.0 | Minor: peer-inbox dictation, live cmux titles, active-owner token rotation; daemon/device repairs | Carries the milestone |
| Apple macOS / App Store | 2.0.0 / 10201 | 2.0.0 / 10201 | 2.1.0 / CI-assigned (> 10201) | Shares 2.1: pairing-token renewal UI, retired-approval re-pair, custody handover, USB discovery, Keychain API keys; peer inbox is Node-only and not claimed | Milestone not delivered natively; 2.1 names the shared collection |
| Apple iOS / App Store | 2.0.0 / 10201 | 2.0.0 / 10201 | 2.1.0 / CI-assigned (> 10201) | Shares 2.1: reconnect after daemon change, re-pair after renewal | Client of the milestone |
| Android / Play + GitHub APK | 2.0.0 / 30 | 2.0.0 / 30 | 2.1.0 / 31 | Shares 2.1: reconnect recovery, re-pair after retirement, credential-backup exclusion | Lenovo needs the Play route; recheck the Play versionCode floor before upload |
| ESP32 / GitHub firmware | 2.0.0 | 2.0.0 | 2.1.0 | Shares 2.1: endpoint/credential binding, refuse ambiguous discovery, portal hardening | Firmware text changes only; no new board |
| Stream Deck / Maker Console | 2.0.0 (2.0.0.0) | 2.0.0.0 | 2.1.0 (2.1.0.0) | Shares 2.1: VOICE delivery status for the milestone | Controller surface of the milestone |
| Ulanzi / Marketplace | 2.0.0 | 2.0.0 | 2.1.0 | Shares 2.1: VOICE delivery status; reconnect endpoint and raster recovery (#731) | Controller surface of the milestone |

Root `VERSION` stays **2.0.0** (compatibility major 2; no wire break).
Store copy: [metadata-2.1.0.json](apple/appstore-submission/metadata-2.1.0.json),
`docs/appstore-metadata-draft.md` 2.1.0 sections and the `NEW IN 2.1.0` review
fields; Play [release notes](marketplace/play/2.1.0/release-notes.json); Elgato
[listing](marketplace/elgato/2.1.0/listing.json). Media are unchanged from 2.0.0.
Delivery conditions below remain separate: this decision approves numbers and
copy, not uploads, tags or submissions.

#### Pre-release disposition — 2026-11-04

The candidate is [#724](https://github.com/puritysb/AgentDeck/pull/724). Its
November 4 review includes the latest master security dependency correction
(#725); earlier CI/receipts describe their own heads, not this integration.
No product version/build manifest has been advanced. The final per-channel
version decision, exact-head verification and release artifacts remain release
conditions; the collection name alone does not satisfy them.

Clean integrated source `1cba9230` passed **26 automated full gates in
31m34s**, including coverage, Android, all ordinary/preview/CloudKit Apple
configurations, ESP32 host/simulator/TTGO and clean npm package acceptance.
The [committed receipt](verification/receipts/2026-11-04-1cba923.json) binds
that source. Native builds used a temporary ARM64 xcconfig; product configuration
is unchanged. Local Keychain E2E and Windows-host checks are skipped, and four
manual lab gates are unattested. A successful local run does not establish a
signed universal archive, current-head hosted CI or physical-device acceptance.
The following receipt/README reconciliation changes no executable input.

| Remaining item | Disposition before delivery | Tracking |
| --- | --- | --- |
| Exact candidate checks and review | Run clean full verification after integration; resolve current-head CI and review before source merge. A local ARM64 native run does not replace universal signed archives or hosted Windows acceptance | #724; release workflows and this document's channel procedures |
| Public corrected clients/packages | Publish only channels with changed executable content. Rebuild each changed controller/firmware channel from its final diff; host-only fixes do not require empty device releases | [#673](https://github.com/puritysb/AgentDeck/issues/673), [#674](https://github.com/puritysb/AgentDeck/issues/674) |
| Client signing and recovery matrix | Lenovo's Play signer requires the matching Play route; preserve app data. Retain iPhone's explicitly deferred final post-handover check as unverified, alongside its earlier successful dashboard receipt | #673 / #674; no forced uninstall or token rotation to clear a checklist |
| D200X labels / INFO / VOICE | Pending at this historical checkpoint; subsequent D200X recipient acceptance and public delivery are recorded above. Physical held/refused status is an optional, unverified follow-up under the [November 8 closeout](#claude-inbox-acceptance-closeout-2026-11-08) | [#544](https://github.com/puritysb/AgentDeck/issues/544), [#675](https://github.com/puritysb/AgentDeck/issues/675) |
| E-ink optical measurements | Operator-deferred camera latency/ghosting checks remain open for all three panels. Prior release waivers do not automatically waive this candidate's lab gates | [#551](https://github.com/puritysb/AgentDeck/issues/551) |
| Private security coordination | Original macOS 2.0 Store delivery condition is met; finish coordination in the private channel separately. Do not publish report details in candidate notes | [#635](https://github.com/puritysb/AgentDeck/issues/635) |
| Security maintenance | deepmerge removal is complete. Scheduled-scan acceptance, renderer/Rust migrations, custom token-pattern coverage and firmware/dependency inventory retain their recorded owners and deadlines; new actionable advisories take priority | [#713](https://github.com/puritysb/AgentDeck/issues/713); this is not a list of unresolved confirmed vulnerabilities |
| Native Dot experiment | Preserve `codex/dot-native-local-wip` outside the candidate; it is neither reviewed release scope nor a Store feature | #724; ordinary Apple builds continue to exclude Dot |

The local 67-file staged integration prototype was preserved with its base,
binary patch, index snapshot and SHA-256 manifest. Forty-eight staged files
match current master; the remaining differences include older inbox admission,
teardown, credential binding and repaint behavior superseded by merged fixes.
They are archived review material, not additional candidate changes to replay.
The original dirty worktree is retained until its owner can retire it; no shared
index was reset. The extra #723 verification receipt has an identical preserved
diagnostics copy. Clean completed branches and missing worktree registrations
may be retired only after preservation and an active-owner check.

#### Apple delivery evidence — 2026-11-04

The completed [read-only ASC run 41700029816](https://github.com/puritysb/AgentDeck/actions/runs/41700029816)
observed at **04:09 KST on November 4** reports both **macOS and iOS 2.0.0
READY_FOR_SALE**, their submissions COMPLETE, and matching **10201** builds
VALID/unexpired. This supersedes the older macOS waiting-for-review checkpoints
below. It establishes delivery of the submitted 2.0 artifacts, not inclusion of
later #709/#721/#722/#723 or this candidate's changes. The remaining condition
on #635 is private coordination. No new upload or submission was made during
this review.

### README delivery history 2026-10-12 to 2026-11-04

These status paragraphs were in the README's Releases section until 2026-11-06. They
were moved here unchanged so that the README shows only the current delivery.
Later entries supersede earlier ones, as each paragraph notes.

**2.0 delivery, updated 2026-11-04:** [npm 2.0.0](https://github.com/puritysb/AgentDeck/releases/tag/npm-v2.0.0)
is public for all four packages and includes the integration-command hardening.
The complete [ESP32 firmware set](https://github.com/puritysb/AgentDeck/releases/tag/esp32-v2.0.0)
covers all twelve shipping boards.
Google Play **2.0.0 / 30** is public at 100% rollout. The November 4 ASC
readback reports both macOS and iPhone/iPad **2.0.0 READY_FOR_SALE**, with
their existing review submissions COMPLETE. Elgato/Ulanzi submission
receipts remain separate from Marketplace approval and public availability. The 1.9.7 / macOS 1.9.5 preparation numbers were
superseded by this coordinated 2.0 release. After corrected installers are
available, update the ones you use, refresh enabled integrations and review
Codex hook trust when prompted. See the
[Apple delivery evidence](RELEASING.md#apple-delivery-evidence-2026-11-04) and
[2.0 delivery record](RELEASING.md#20-delivery-checkpoint-2026-11-02).
Later corrections shipped in 2.1.0 (above).

**Delivery, 2026-10-29:** [npm 1.9.6 is public](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.6).
A late update to a timeline row (summary, evaluation score, approval result) now
survives a restart. macOS **1.9.4 / 10001** reached **READY_FOR_SALE** with
automatic release after approval in the [October 30 19:47 UTC ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/41118096845).
It replaces the withdrawn 1.9.3 submission and carries its changes. The proposed
1.9.5 correction is a subsequent candidate, not a replacement of a pending review.
Android 1.10.2 (29) is live on Google Play. Stream Deck 1.8.2 and Ulanzi 1.8.2
are still in marketplace review. See the
[delivery checkpoint](RELEASING.md#2026-10-29-delivery-checkpoint).

**npm and deck plugins, 2026-10-28:** [npm 1.9.5 is public](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.5)
for all four packages. Long-running background work now goes on standby instead
of holding a session at "working". Stream Deck 1.8.2 is pending Elgato review,
and Ulanzi 1.8.2 is in Ulanzi's review queue. Both marketplaces still serve
1.8.1. See the
[delivery checkpoint](RELEASING.md#2026-10-28-npm-stream-deck-and-ulanzi-delivery-checkpoint).

**Android delivery, checked 2026-10-26 (superseded: live on Google Play
on October 29):** the signed
[1.10.2 (29) APK](https://github.com/puritysb/AgentDeck/releases/tag/android-v1.10.2)
is public on GitHub. Google Play 1.10.2 (29) is **in review** for a 100% rollout
across the existing 178 countries after approval; its current public version
remains 1.10.1 (28). The public APK passed a data-preserving Pantone upgrade and
live dashboard check. See the
[delivery receipt](RELEASING.md#2026-10-26-non-dot-delivery-checkpoint).

**Previous npm delivery, 2026-10-27:** [1.9.4 was public](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.4)
for all four packages. Their downloaded payloads match the accepted source,
include the root LICENSE and pass an isolated installation with native dependencies.
The Codex terminal-error correction is retained. See the
[delivery checkpoint](RELEASING.md#2026-10-27-follow-up-delivery-checkpoint).
The October 28 entry above supersedes it.

**Apple checkpoint, 2026-10-27 (superseded: withdrawn October 29 for
1.9.4):** macOS **1.9.3 / 9801** passed final artifact
and three-mode runtime acceptance, replaced the previous 9501 submission and was
**in review** at the October 28 readback, with automatic release after approval. The verified public
macOS version remains **1.9.2 / 9401**; this is submission, not public availability.
See the [delivery checkpoint](RELEASING.md#2026-10-27-follow-up-delivery-checkpoint)
and its measured recovery limits. Dot remains excluded from standard Store builds.

**Apple delivery, 2026-10-24:** macOS **1.9.2 / 9401 is public** in the
[Mac App Store](https://apps.apple.com/kr/app/agentdeck/id6784822497?platform=mac),
with Dashboard and Settings responsiveness corrections. Apple reports
`READY_FOR_SALE` and the review submission is complete; the public listing's
release time is **07:07:56 KST on October 24**, independently confirmed at
09:26 KST. iOS/iPadOS remains **1.9.1**. On October 25 the actual Store build
passed 15 Swift live assertions; the operator confirmed Settings/3D restoration,
Stream Deck+/D200H buttons and sleep/wake recovery. See the scoped results in the
[public release receipt](RELEASING.md#2026-10-24-macos-192-9401-public-release).

**Historical delivery, 2026-10-14:** npm 1.9.2 was public, with clearer creature-led
iDotMatrix status and counts verified on hardware. macOS 1.9.1 / 8601 passed the
Store artifact checks and was submitted with automatic release after approval;
iOS 1.9.1 / 8501 was also awaiting review. Apple 1.9.0 was the verified public
Store version at that readback; the October 24 status above supersedes it.
Stream Deck and Ulanzi 1.8.1 were public on GitHub and awaiting marketplace
review; ESP32 1.9.2 was public.
See the [release delivery record](RELEASING.md#2026-10-14-idotmatrix-readability-correction).

**Previous delivery, 2026-10-12:** Android 1.9.0 (26) is public on Google Play
(100% rollout across 178 countries/regions) and as a signed GitHub APK. Its
three-step setup covers appearance, computer connection and readiness on LCD
and e-ink, while preserving existing settings and paired hosts on upgrade.
All four npm packages and their `latest` tags are public at 1.9.0. ESP32 1.9.0
firmware is public for twelve boards; all 60 binaries match the release manifest.

At that October 12 readback, Apple 1.9.0 / 7901 was Waiting for Review; the
October 23 Apple check above supersedes that status. Elgato
1.8 is public (Marketplace read October 11). Ulanzi 1.8.0 remains submitted,
with 1.6.0 the last verified public version. Neither deck plugin was republished
in this round. The October 28 entry above supersedes both deck-plugin statuses. See the [additional-channel delivery readback](RELEASING.md#additional-190-delivery-readback-2026-10-12)
for verification and remaining hardware limitations.

### Native delivery readback 2026-11-03

The [read-only ASC run 41560313213](https://github.com/puritysb/AgentDeck/actions/runs/41560313213)
observed at **10:32 KST on November 3** reports **iOS 2.0.0 READY_FOR_SALE**
and submission `ef54a1aa-eb2b-4565-946e-1e271807fa5a` **COMPLETE**.
The matching iOS 10201 build remains VALID and unexpired. This is the observed
public-delivery state, not a reconstructed approval or publication timestamp.

**macOS 2.0.0** and submission `d8b96f46-070d-4d51-b424-18fa2a21b8f8`
remain **WAITING_FOR_REVIEW**, with release type AFTER_APPROVAL and build 10201
VALID and unexpired. The iOS result does not establish macOS availability.
For [#635](https://github.com/puritysb/AgentDeck/issues/635), the reporter's npm
2.0.0 reproductions are now confirmed resolved; macOS public availability and
coordinated private-report disclosure remain open. For
[#674](https://github.com/puritysb/AgentDeck/issues/674), iOS delivery of the
connection/discovery token-log correction is confirmed. No upload, submission,
certificate change or release mutation was performed by this readback.

The published npm **2.0.0** token-rotation command changes its CLI profile's
stored token and accepted ring; its running Node daemon needs a restart.
That artifact does not rotate a Swift owner or establish complete revocation
across daemon handover. Active-owner retirement and explicit incomplete-global
status are tracked separately in [#673](https://github.com/puritysb/AgentDeck/issues/673);
source fixes must not be presented as already delivered in npm 2.0.0.

### 2.0 delivery checkpoint 2026-11-02

All six immutable channel tags point to release source
`cde6a8cd48b6f071efa86603ca9fc5ea2101d13d`. Its application/runtime inputs
match the fully verified `6c11fc8f` candidate; the intervening receipt and
Elgato-copy commits did not rebuild application behavior.

| Channel | Exact version / build | Measured delivery state |
| --- | --- | --- |
| npm | 2.0.0 | [Public release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v2.0.0); registry readback confirms all four packages and their `latest` tags at 2.0.0 |
| Apple macOS | 2.0.0 / 10201 | Signed/exported artifact passed Store archive invariants; ASC build VALID; [WAITING_FOR_REVIEW](https://github.com/puritysb/AgentDeck/actions/runs/41441844357), automatic release after approval |
| Apple iPhone / iPad | 2.0.0 / 10201 | Independently verified signed/exported IPA; ASC build VALID; [WAITING_FOR_REVIEW](https://github.com/puritysb/AgentDeck/actions/runs/41443853672), automatic release after approval |
| Android GitHub / Play | 2.0.0 / 30 | [Signed APK public](https://github.com/puritysb/AgentDeck/releases/tag/android-v2.0.0); [Google Play public](https://play.google.com/store/apps/details?id=dev.agentdeck), production 30 at **100% rollout**, managed publishing off |
| Stream Deck GitHub / Marketplace | 2.0.0.0 | [Official package public](https://github.com/puritysb/AgentDeck/releases/tag/streamdeck-v2.0.0); Maker Console **Pending review · 2**, auto-publish off |
| Ulanzi GitHub / Marketplace | 2.0.0 | [Official WASM package public](https://github.com/puritysb/AgentDeck/releases/tag/ulanzi-v2.0.0); existing 1.8.2 review record updated to **2.0.0 / Works under review** after account sign-in |
| ESP32 | 2.0.0 | [Complete firmware release public](https://github.com/puritysb/AgentDeck/releases/tag/esp32-v2.0.0), all twelve shipping boards and 62 assets |

[Apple upload run 41436144306](https://github.com/puritysb/AgentDeck/actions/runs/41436144306)
succeeded for both platforms. Build **10201** comes from run 102, attempt 1.
The macOS submission was read back at **12:06 UTC**, submission
`d8b96f46-070d-4d51-b424-18fa2a21b8f8`. All twelve selected macOS screenshots
and three localized preview associations are COMPLETE with matching checksums.
The iOS submission was read back at **12:21 UTC**, submission
`ef54a1aa-eb2b-4565-946e-1e271807fa5a`. All twenty-four selected iPhone/iPad
screenshots and six preview associations are COMPLETE with matching checksums.
[Independent final ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/41444119832)
confirms both versions and their exact submission IDs **WAITING_FOR_REVIEW**,
and all **36 screenshots / 9 preview associations COMPLETE** across the three locales.
Preparation and submission use that original upload/artifact provenance. The
delivery-only repair in [#669](https://github.com/puritysb/AgentDeck/pull/669)
accepts only a bounded descendant changing the two ASC scripts and their tests;
application, media, copy and workflow changes are refused. It preserves Apple's
POST upload instructions and waits for processing assets before requiring their
final checksums. Completed asset checksums read back equal to the selected files.
Apple also returned transient 500s/timeouts across unrelated read endpoints.
Read retries are capped at three attempts with a 30-second deadline each;
mutations are attempted once. The final delivery tools passed **116 ASC
regressions**, quick verification (**7,336 pass / 42 intentional skips**) and
changed-area gates. These delivery-only changes do not alter the already
verified signed applications or selected media/copy.

Play received the signed AAB and all three locale release notes, plus six
listing changes: English description/short description, canonical icon, feature
graphic, and complete Korean/Japanese listings. Google pre-checks completed and
the seven changes moved to **in review**. Existing approved Android screenshots
remain selected; development-only Dot QA captures were excluded.
The final signed-in readback then confirmed **30 (2.0.0)** as the latest public
production release at **100% rollout**, with no unpublished changes and a
November 2 publication notification. This is the observed publication date,
not a reconstructed approval timestamp.

The owner explicitly approved deleting only the old Elgato **1.8.2 pending
submission** at its permanent-delete confirmation. Public **1.8.1** remains.
The replacement package parsed as **2.0.0.0, SDK 3, DRM Yes, dials Yes, bundled
profiles Yes**. The new icon, thumbnail, three production-renderer gallery images
and retained recent **144.033-second / 6,132,346-byte** whole-product tour were
uploaded before submission. Approval, DRM-processed package review and manual
publication remain separate from submission.

The public Android APK was downloaded and verified against the unchanged
signing certificate `10603af8ec7b76237f6372106dc8b73f597576fb5f8b82ed28ce6aad31b08923`.
Public APK SHA-256: `c43387cb3739fd570b52ea1514141350453401e4704e30e504ac4b16b536643c`.
Play AAB SHA-256: `8e8bd9ceca60d568b304ea94a19051a682057d45d63b6dc584b311792de84b37`.
Stream Deck SHA-256: `f59015c4dafb160555bb883cf24e33392fb5c983714eb3f12a351beb8b8f0ab8`.
Ulanzi ZIP SHA-256: `66cb4ca236a744666581ad03307cc24291cb99aa0354696c1101ad3bc397a83d`.
The Ulanzi portal update is now submitted. Reopening the saved review confirms
**2.0.0**, all seven locale pairs, AI category, all three existing OS variants,
and **D200/D200H/D200X with Dial/AU05 excluded**. The saved CDN ZIP was downloaded
and hashes exactly to the official package above. The new cover and three
banners are saved; the portal's mandatory crop/export produces a 400×400 cover
and 366×244 banners, matching its previous banner size. The 1,223-character
prepared English description was shortened to **904 characters** for the form's
1,000-character detail limit; every locale's summary/detail is within 300/1,000.
See the [Ulanzi receipt](marketplace/ulanzi/LISTING.md).
The [ESP32 release run](https://github.com/puritysb/AgentDeck/actions/runs/41436161314)
passed all twelve builds and published the complete set. Downloaded manifest
and SHA256SUMS match their GitHub asset digests. Board identities/geometry agree
with the SSOT; all **60 binary asset sizes and digests** agree between the
manifest, SHA256SUMS and GitHub upload metadata. All twelve merged factory images
write at **0x0**. This is artifact verification, with no new physical flashing.
Portal screenshots, upload receipts and local/public Android artifact digests
are retained privately under `diagnostics/release-2.0.0-6c11fc8f/`.

The #635 security correction is included in npm 2.0.0 and the uploaded native
builds. The issue remains open through native public availability and reporter
confirmation. The private report is formally accepted as a private draft, with
first fixed npm version 2.0.0 and coordinated validation instructions recorded;
its technical contents remain private. Update every installer in use (native app and/or CLI), then
refresh enabled integrations and review Codex hook trust when prompted. Native
users must distinguish an uploaded/submitted build from an available Store update.
The physical-device waiver applies to this release only; #544's cmux title
producer and #551's optical latency/ghosting measurements remain open follow-ups.

### 2.0.0 integration target (2026-11-02)

#### 2.0.0 submission decision 2026-11-02

The owner explicitly authorized completion **through Store submission**, including
the new introduction, images and video. Cut all six maintained targets as
**2.0.0** and move the root compatibility-major anchor with them. This is the
owner-selected coordinated product migration, an explicit exception to the
default patch/minor classification above; it does not manufacture a wire break.
The v1 wire/capability contracts, pairing credentials, on-disk formats and all
maintained managed CLI commands remain intact. The version consistency gate
stays strict; maintained 2.x targets must share major 2. Do not claim universal
1.x/2.x support merely because unchanged wire paths can interoperate.

| Target / routes | Verified public / reserved baseline | Selected version / build | Scope |
| --- | --- | --- | --- |
| npm / four public packages | Registry 1.9.6; 2.0.0 queried unused November 2 | 2.0.0, four packages in lockstep | Integrated requests, Attention, labels, continuity, relay v1 and security correction |
| Apple macOS + iOS/iPadOS | macOS 1.9.4 / 10001; iOS 1.9.1; fresh ASC readback before upload | 2.0.0; per-platform CI-owned build, read back after upload | Platform-scoped notes, new native previews and reviewed screenshots; standard Store artifact excludes Dot |
| Android / Play + GitHub | Production 1.10.2 / 29; all-bundle view lists 16 uploads, highest 29 | 2.0.0 / 30 | Same product version for both routes, existing signing/data preserved |
| Stream Deck | Marketplace 1.8.1, 1.8.2 review artifact | 2.0.0.0 | Existing immutable actions/profiles and SDK 3; no new encoder family |
| Ulanzi | Marketplace 1.8.1, 1.8.2 review artifact | 2.0.0 | Keypad only; WASM/fonts, no D200X encoder promise |
| ESP32 | Public 1.9.2 | 2.0.0 | Complete shipping-board artifact set, including the reviewed e-ink reply correction |

Upgrade order: update the daemon/installer used on each Mac first, retain
pairing/settings/history, refresh enabled integrations and review Codex hook
trust, then update controllers/plugins/firmware. During staggered Store approval,
use advertised capabilities and the supported observation fallback; do not reset
credentials or force an older peer off the network. Relay remains opt-in.
Preserve the previous signed artifacts and local configuration archives for
recovery. Never uninstall Android to downgrade; any forward repair uses a higher
versionCode. Published tags, npm versions and consumed Store builds are immutable.

Non-automatable physical checks use the owner's code-review acceptance below.
Run a new clean full-tier receipt on the final release source with those lab
gates explicitly skipped for this cut. Then build/sign/upload and submit,
recording each channel's exact uploaded and review state separately. A submitted
build is not a public release, and the #635 reporter follow-up waits for exact
public corrected-build links.

#### 2.0.0 final software verification 2026-11-02

Frozen application source `6c11fc8fe071abd915061d76bfbfcf295f05ce78` passed the
[clean full-tier receipt](verification/receipts/2026-11-02-6c11fc8.json) in
**24 min 23 s** (`dirty: false`). This includes the coverage floor, isolated
Daemon E2E, Android, seven Apple configurations, Store media limits, ESP32 host,
simulator and TTGO builds, and clean npm package acceptance. Quick verification
passed 7,318 tests with 42 intentional skips; ASC delivery regressions passed 98.
Windows is not available on the local host; the PR's Node 22/24/26 Windows jobs
passed. Hosted CI completed 14 checks successfully. The optimized DotPreview
job hit its 30-minute execution limit after its log recorded 1,534 tests,
12 skips, zero failures, `Test Succeeded`, and a verified compiled boundary.
Its check remains CANCELLED, not a green result. The exact configuration also
passed both local native and final full runs. Infrastructure follow-up
[#668](https://github.com/puritysb/AgentDeck/pull/668) expanded only that job's
budget to 45 minutes. Its [complete Apple run](https://github.com/puritysb/AgentDeck/actions/runs/41437497966)
passed all six jobs; the cold optimized job completed in **30 min 50 s**.
The identical-tree post-merge duplicate was canceled after this successful run,
not counted as another pass. The four physical/live lab gates explicitly record the owner's 2.0
code-review waiver and are not physical-device passes.

The recent #644/#658 native captures/product tour and #661 canonical icon are
retained. The clean media/product-tour/icon worktrees contain no newer uncommitted
submission assets; the product-tour and icon branches were squash-merged, and
their published binary assets match master. The selected mobile previews are
unchanged; the Mac preview uses native overview/context/Collaboration only.
Source logs, raw capture references, signed Android artifacts and the report are
preserved privately under `diagnostics/release-2.0.0-6c11fc8f/`.

The receipt follow-up changes no application/runtime inputs or Apple submission
copy/media. It aligns the Elgato description to the official 1,500-character
limit (1,384 characters with AI-assistance disclosure) and selects the existing
6.13 MB product tour within the Maker Console's observed **50 MB** video limit
(the public guideline still says 250 MB). See the
[Elgato selection](marketplace/elgato/2.0.0/media-selection.json) and
[official product guidelines](https://docs.elgato.com/guidelines/products/).

Build, upload, submission and public availability are recorded separately in the
2.0 delivery checkpoint above; this subsection preserves the software-verification evidence.

At the initial November 2 collection checkpoint, the owner selected **2.0.0 as
the next coordinated product release**. Completed improvements were collected
on `master`, the candidate was frozen, and whole-product software acceptance
passed before submission. The scope records below preserve that preparation;
the delivery checkpoint above records subsequent channel availability.

The November 2 issue pass also collects #648–#657: focus-relay teardown, serial
poll cancellation, explicit Apple connection stops, Android custom-port discovery,
busy NSD retry and malformed-address handling, observed OpenCode option paging,
Ulanzi name refresh, and Apple upload artifact selection. These are source fixes
for the 2.0 candidate; their inclusion does not publish any channel.

Keep current manifests, published tags, consumed build numbers and Store states
unchanged during collection. The owner-directed major target does not prove a
wire incompatibility: before changing `VERSION` or channel manifests, review the
compatibility-major checks, mixed 1.x/2.x peers, update order and rollback. Preserve
managed CLI compatibility; do not use the major target as permission to delete
maintained commands or erase pairing/cache data.

#### Collection checkpoint

This collection pass combines local `2d9f3389` with upstream `0d721829` and the completed `codex/swift-capability-audit` history through `76d19ec2`; record the verified combined SHA before recording final media.
A clean branch or an old passing receipt alone does not establish readiness of a
new combination. Keep work owned by active sessions in their isolated checkouts.

| Workstream | Current evidence | Integration gate |
| --- | --- | --- |
| Native request control, CloudKit observation and readable device controls | Integrated through `d78e9f34`; physical iPhone choice/approval/cache and Stream Deck key paths recorded; larger key rendering checked | Repeat the combined journeys on the frozen candidate, including stale/replaced requests and reconnect |
| Attention lifetimes, OpenCode cleanup and creature surfaces | Integrated predecessors on `master`; source/build/device evidence is in their dated devlogs | Verify the combined roster, completed-session cleanup and device presentation, not only each patch separately |
| CLI 터미널 파싱 코드 점검 | `b8ef9272` integrated; 7,078 tests passed, 42 skipped in that session | Preserve managed approval labels, cursor, Shift+Tab/mode and state lines in combined acceptance |
| dot 크리처 배치와 표기 개선 | Completed Pages/navigation and native habitat work through PR #640 and #642 (`0d721829`), including a physical-tablet development recording | Included in the combined candidate; activity and response value leads the introduction in English, Korean and Japanese |
| `codex/mcp-auto-review-attention` | Behavioral fixes were already present; merged remaining history/receipts while retaining later Blender and process-exit regression cases | Repeat confirmed-human versus automatic-review semantics in combined daemon tests |
| `codex/swift-capability-audit` | Completed through `76d19ec2`: native observation/setup, CI/calendar/Glance/Pocket/Pixoo, recovery/handover and display wake work | Included for integration verification; preserve newer CloudKit opt-in, actual choice controls, observation-only native plugin boundaries and current versions |
| Post-collection P1 corrections (#646, #647) | Preserve Android installations on failed updates; contain malformed WebSocket URL input within its connection | Fake-adb data-retention regressions and isolated WsServer auth/parser regressions, followed by quick and applicable CI gates; include in the frozen 2.0 candidate |
| `codex/dot-native-local-wip` | Explicit native/local-route experiments | Retain as WIP until availability/security decisions and its own acceptance; not an implicit Store promise |

CloudKit remains a development experiment until its production account,
entitlements, privacy, offline/account-change and delivery gates are explicitly
completed. Its current Watch path is notification mirroring, and its snapshots
cannot approve commands. Widgets, direct Watch controls and experimental Dot
routes are not made public features merely by naming this release 2.0.

#### 2.0 release scope audit 2026-11-02

The owner requested a cross-check of release-note claims and all remaining
registered tickets before release preparation. Source base: `12a3af19` (icons
#661), including the integration/media work and #645/#659/#660. No open PR was
found at this audit. Other worktrees are retained; the single unmerged native
Dot/local experiment stays excluded. This audit prepares the maximum supported
scope without turning component tests or dated delivery candidates into public
availability.

| Release-note item | Implementation / strongest recorded evidence | Channel scope and allowed claim |
| --- | --- | --- |
| Actual choices and one-time approvals | [Steering contract](docs/appstore-feature-matrix.md#steering-invariant), [OpenCode question contract](.claude/rules/observed-sessions.md#opencode-structured-device-questions), integration #643 and NEXT fix #655/#660 | Supported daemon/agent/controller combinations only. Native-installed OpenCode observers remain observation-only; multi-question, multi-select and custom-text questions stay in OpenCode. No claim that every agent is steerable. |
| Human Attention and stale-request cleanup | Confirmed reviewer evidence (`1d78a6ad`, `45dfaa39`); OpenCode cleanup (`643c8fdf`, `1e6cd03f`) | Shared observation behavior on Node/Swift and consuming dashboards. Already delivered channel corrections remain improvements, not newly invented features. |
| Friendly labels and safe recipients | `09e7c3d6`, [name-source contract](docs/daemon.md#same-project-display-names), #656/#660 render invalidation and `ec5095dc` addressed routing | Node Claude observer supplies verified names/branch hints; native standalone retains its documented fallback. No cmux live-title producer or physical D200X acceptance claim. |
| Native Mac capability expansion | [Canonical tier matrix](docs/appstore-feature-matrix.md): native CI, Antigravity observation, consented ICS, Pixoo loops and APME retention; dated signed-app receipts | macOS implementation, with each source/credential grant retained. Do not advertise full CLI/PTY parity, standalone Claude account quota, or new physical Pocket/Glance device acceptance. |
| Continuity and recovery | `408b5f92`, `98432f22`, `cc020a4d`, `74569389`, `582a43c1`; [three-mode boundaries](docs/appstore-feature-matrix.md#revised-parity-priorities) | Preserve supported state/settings across ownership changes; cold recovery remains opt-in. No automatic secret/grant migration or certification of every sleep/network-partition scenario. |
| Habitat and device reliability | Shared-shell/compact work #640/#642/#643, wake propagation `210da160`, USB #641/#645 and connection/data fixes #646–#657 | Apply to the changed native, plugin and firmware targets. E-ink standby/Wi-Fi/RAM work waits for its target's own delivery; no unmeasured optical latency, ghosting or universal battery-life claim. |
| Icons and product introduction | #658 whole-product tour and #661 canonical icon/19-export checks; [media provenance](docs/media/current/manifest.json) | Reuse accepted, accurately labelled media. Historical/fictional/simulator captures remain labelled. Final Store previews must match the submitted channel artifact. |
| Daemon relay v1 | [Mixed contract and signed two-Mac receipts](docs/appstore-feature-matrix.md#mixed-nodeswift-daemon-relay-contract) | Experimental, explicit opt-in on a trusted network/tunnel. Observed rows and supported controls only; no full remote terminal, timeline/APME/history sync, automatic target migration or real-agent long-run acceptance claim. |
| Integration security correction | #636 merged; #635 reporter awaits the coordinated public builds; #647 parser containment included via #659 | Release corrected npm/native installers together, document integration refresh and existing user-owned Codex trust. Keep report specifics private and post exact release links after publication. |

The [candidate highlights](CHANGELOG.md#20-highlights) are the editorial
source for this scope. They do not replace channel-specific tag headings,
artifact hashes or observed five-state delivery receipts.

**Ticket disposition and feasible inclusion**

| Ticket | Included now | What remains / release treatment |
| --- | --- | --- |
| #662 native relay question rendering | Keep held-question correlation private; preserve original remote choices and ordinary permission IDs; real Swift uplink → Node hub → Stream Deck manager regression | Merged via #663 and included in the verified candidate. Existing two-Mac/real-agent limits remain; direct-command tests alone did not establish rendered-button behavior. |
| #635 security report | Merged integration-command hardening plus public reporting channel; regression and scoped installation evidence | Coordinated public npm/macOS delivery, exact upgrade/refresh links and reporter confirmation. Keep open through that follow-up; a source merge is not a public fix receipt. |
| #544 friendly session names | Verified producer/fallback contract, ID-preserving labels and name-only redraw fix | Physical D200X key/INFO/VOICE acceptance is replaced by the code-review decision below for 2.0. The unimplemented cmux live-title producer remains a separate non-blocking follow-up; no physical recipient acceptance or live-title capability is claimed. |
| #551 e-ink measurement | Existing refresh-completion telemetry and supported display behavior; additional request-routing correction from this code review | Physical camera/traffic measurement is deferred and does not block 2.0 under the owner's decision below. No optical latency or ghosting result is claimed; the measurement ticket remains follow-up work. |

**Publication baseline cross-check (November 2)**

- The [npm registry](https://www.npmjs.com/package/@agentdeck/bridge) and
  [public GitHub release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.6) agree on **1.9.6**. The dated
  npm 1.9.7/macOS 1.9.5 CHANGELOG section is explicitly a preparation entry.
- Apple's [public iPhone/iPad listing](https://apps.apple.com/app/id6784822497) reports **1.9.1**.
  The fresh [read-only ASC status run 41389453342](https://github.com/puritysb/AgentDeck/actions/runs/41389453342)
  independently confirms **macOS 1.9.4 READY_FOR_SALE**, latest valid uploaded
  macOS build **10001**, and **iOS 1.9.1 READY_FOR_SALE**. It does not allocate a
  delivery build or prove that all historical iOS build numbers fit the recent
  20-build window. Recheck the final CI-derived build before upload.
- Android's public GitHub APK and the signed-in Play production release agree
  on **1.10.2 / versionCode 29**, shown as available on Google Play. The current
  overview shows 100% rollout, internal testing **1.10.1 / 28**, no open/closed
  testing release and no unpublished changes. This is a production/track read,
  not proof that an unused uploaded bundle has no higher consumed code; recheck
  the complete upload inventory when assigning the delivery `versionCode`.
  Play's edge-to-edge/deprecated-API notices refer to released build 29; the
  current source already calls `enableEdgeToEdge()`. Keep next-candidate inset
  acceptance separate from claiming that all Store notices are resolved.
- Elgato's [public listing](https://marketplace.elgato.com/product/agentdeck-dce3806b-176e-40f2-be7d-e029bec0f464) reports **1.8.1**, while the public GitHub plugin
  artifact is **1.8.2**. A fresh public-page payload read returned 1.8.2
  `status: review` with no publication date; 1.8.1 is `published`. Marketplace
  and GitHub availability remain separate.
- Ulanzi's public GitHub artifact is **1.8.2**; a fresh browser read of its
  [dynamic Marketplace listing](https://ugc.ulanzistudio.com/contentView/1239890184745660416)
  reports **1.8.1**. The review queue was not inspected in this pass.
- ESP32's latest public GitHub firmware tag is **1.9.2**. Release only the board
  images actually built and accepted; partial board coverage must be explicit.

**Channel-specific copy and delivery gates**

| Channel | Candidate notes to carry forward | Gate before that channel is called ready to publish |
| --- | --- | --- |
| npm / CLI | Accurate observed requests/Attention, friendly-name hints, addressed control, daemon continuity/relay v1, integration/WS/serial hardening | Four public packages in lockstep; clean packaged install/soak, native ABI on maintained Node 22/24/26, reviewed upgrade/integration-refresh instructions and tarball hashes. |
| Apple macOS | Native observation/CI/calendar/APME/Pixoo, supported request controls, continuity, connection/security/USB fixes, icon; relay v1 explicitly experimental | Correct Store-excluded Dot artifact, distribution signing/archive check, source/credential consent and selected physical-controller journeys; fresh ASC version/build floor. |
| Apple iPhone/iPad | Readable actual choices and one-time approvals from supported producers, Attention/history/habitat/connection improvements and icon | Pair with the chosen daemon candidate; do not promote observation-only producers to controls. Verify reconnect/stale requests and final screenshots/previews; independent iOS version/build state. No CloudKit/Watch production claim. |
| Android / Play + GitHub | Controller/habitat/e-ink presentation, background standby where implemented, discovery/address/retry improvements, icon; safe developer installation | One product version across Play/APK; fresh Play versionCode floor and preserved signing identities/data. Exercise one LCD and one e-ink controller; no optical-performance certification from screenshots. |
| Stream Deck | Actual readable options, NEXT on small grids, recipient-preserving labels, Attention/standby and icon | Immutable action UUIDs, SDKVersion 3, correct package/profile behavior and real encoders on the DRM-processed Marketplace build. Public 1.8.1 and GitHub 1.8.2 are distinct baselines. |
| Ulanzi | Request/recipient labels, name-only invalidation, Attention/standby and icon | WASM rasterizer/fonts packaged without native binaries; verify Studio/runtime and D200H keys. D200X friendly-name/INFO/VOICE acceptance remains #544; do not imply encoder support. Public 1.8.1 and GitHub 1.8.2 are distinct baselines; recheck pending submissions before delivery. |
| ESP32 | Supported compact labels/controls and e-ink standby; Wi-Fi provision identity/acknowledgement, radio recovery and board-scoped memory corrections | Build the selected board images and merged factory artifacts, validate manifest/hash/board identity, and record actual flash/boot/protocol acceptance. Full-tier TTGO/simulator checks alone do not certify every board or #551 optics. |

**Remaining cut gates**

1. The frozen-source automated receipt is recorded below. Repeat it after any
   executable/version-manifest change and run hosted Windows/Linux checks for
   the final executable tree. Record unavailable lab gates as un-attested/skip,
   never pass; a documentation-only receipt follow-up does not change the code.
2. Before manifest changes, reconcile the owner-directed 2.0 product target with
   the compatibility-major policy, the still-v1 wire/capability contracts,
   mixed 1.x/2.x acceptance, upgrade order and rollback. This audit does not
   manufacture a protocol break or bypass the existing version gate.
3. Read fresh portal/package floors; record the exact 2.0 channel version/build
   decision. Keep manifests, tags and portal state unchanged until that decision.
4. Apply the code-review acceptance below to non-automatable physical journeys;
   they do not block this release. Keep automated artifact/signing checks,
   including the distribution archive check, and the declared feature boundaries.
5. Finalize channel-specific notes, Store metadata/previews and package hashes.
   Then perform the separately recorded publish/upload/submit/live actions and
   read back each result. This preparation pass does not create a release tag,
   upload an artifact or close a ticket whose public/device evidence is pending.

#### 2.0 frozen-source verification checkpoint 2026-11-02

[PR #663](https://github.com/puritysb/AgentDeck/pull/663) merged the claim audit
and the additional native-relay question correction, closing #662. Its merge
`5ddd4f77` has the identical tracked tree to verified commit
`4fdf507ad5a392ffe3340bdcab778a7ee6e43519`. The
[clean full-tier receipt](verification/receipts/2026-11-02-4fdf507.json) records
**27 automated passes**, one local Windows skip and **four un-attested lab gates**
in **26 minutes 31 seconds**. All hosted PR checks passed, including Linux,
Windows native runtime on Node 22/24/26 and mixed macOS Swift/Node parity.

The full run covers 7,311 Vitest passes (42 skips) with the coverage floor,
39 real-daemon E2E passes, Android compile/JUnit/Robolectric, five Apple
configurations, deterministic CloudKit PoC checks, App Store submission limits,
ESP32 host policies/14 simulator configurations/TTGO target compilation, and
clean npm package installation with a 60-second daemon soak. CloudKit test
success does not establish its production account/entitlement or release gates.

The four lab gates were **not performed on this frozen candidate**:
`esp32-robot`, `device-deploy`, `swift-codex-live` and `daemon-lifecycle-live`.
Earlier signed/device receipts remain dated evidence; neither they nor the
automated result certify a final signed 2.0 artifact, all shipping board images,
real-agent two-Mac long-run use, D200X INFO/VOICE acceptance or e-ink optics.
Those boundaries and the #635/#544/#551 follow-ups remain as listed above.

The final local-work inventory found no additional completed implementation to
import. Icon/product-tour branches were squash-integrated; the older dirty
OpenCode checkout contains the integrated repair and predates later refinements.
Its files and old untracked receipts were preserved. The separate Dot/local WIP
is still excluded. Version manifests, tags and Store state remain unchanged;
this checkpoint prepares release scope and source evidence, not public delivery.

#### 2.0 code-review acceptance instead of physical checks 2026-11-02

The owner explicitly directed: **replace non-automatable physical verification
with code-level review and proceed**. For this 2.0 release, this decision
supersedes the physical-journey clauses in the channel table and earlier
checkpoints: D200X INFO/VOICE, physical deck keys/DRM encoders, e-ink camera and
panel timing, physical flash/boot/performance, signed live-agent journeys and
real OS sleep/wake or multi-Mac long-run observation are not release blockers.
This is a release acceptance decision, not a report that hardware tests passed.
Automatable tests, selected-board builds, package/manifest/hash checks,
distribution signing/archive checks and Store state readback remain required.

| Reviewed area | Code-level evidence and conclusion |
| --- | --- |
| E-ink request selection | Review found that the Decision face paired the first waiting row with global focused options and omitted the question echo. Correct it to capture that row's own bounded original options/indices, question and permission ID. Reply only to an exactly displayed request; larger or non-answerable requests remain observation-only. Reject overflow instead of queueing truncated JSON. Host regression covers original indices, escaping, replaced requests, permission decisions and overflow. |
| E-ink refresh and memory | `eink_display.cpp`, `epd47_diff.h`, `epd47_refresh_policy.h`, `nm_refresh_policy.h`: one-time checked PSRAM frames, optional-buffer fallback, fixed completion queue, content coalescing, strip residue and tri-color full-cycle policy. Existing host assertions execute these policies. New Decision snapshots are fixed/reused storage (no per-frame heap); replies reuse the queue-sized buffer. Optical timing/ghosting stays unmeasured. |
| Deck labels, INFO and VOICE | `shared/src/d200h-layout.ts`, `session-labels.ts`, `voice-ptt.ts`, Ulanzi `app.ts`/`deck-signature.ts`: selected ID drives detail labels and commands; the hold retains its initial recipient; name-only changes invalidate rendering. Existing session-label/hold/signature tests cover these paths. SDK/action identity and WASM/font package checks remain; no D200X encoder capability is added. |
| Native Codex approval | `DaemonServer.swift`, `ObservedSteering.swift`, generated hold rules: confirmed human review, bounded read/hold budget, exact request resolution, expiry on press and owner/turn teardown. `CodexApprovalHoldTests` covers replacement, peer/owner expiry and decision bodies. A live signed Codex run is waived for this cut, not fabricated. |
| Ownership, handover and wake | `DaemonService.swift`, `LocalPortProbe`, Node `requestDaemonStandDown`, checkpoint stores: generations/ownership epochs reject late callbacks; unknown liveness retains the peer; exact checkpoint persistence precedes commit; stopped attempts cannot silently restart. Existing retry/topology/checkpoint/wake tests cover these boundaries. OS/driver-specific physical cycles are accepted by review for this release. |
| Two-Mac relay | Both hub/worker implementations retain auth, outbound-only connection, typed limits, stale expiry and local-identity precedence. Native private question IDs remain off the public wire and in the private freshness check (#663). Existing mixed-socket/controller tests supply the automated evidence. Relay remains experimental, without a remote-terminal or production-history-sync promise. |

The full receipt above remains an immutable measurement of `4fdf507a`. This
additional firmware correction passed the quick tier (7,311 Vitest passes,
42 skips; 39 E2E passes), host regression assertions and all **14 simulator
configurations** plus resident/input checks. The Apple change is only the
preview's synchronization hash/comment; its default dashboard and Swift
executable code are unchanged. The four physical/live lab entries in the full
receipt remain un-attested.
On the next final-version full run, record waived lab checks as
`--attest <id>=skip:"owner accepted code review for 2.0"`, never `pass`.
#544/#551 remain non-blocking follow-ups for the unimplemented/live-measurement
scope; #635 still needs actual public corrected build links and reporter follow-up.

#### Integration and release sequence

1. Collect completed, reviewed commits without resetting other work. Record
   included SHAs, pending work and any deliberately deferred capability.
2. Freeze a candidate after the remaining selected workstreams finish. Rebuild
   from that SHA and run `PATH=/opt/homebrew/bin:$PATH pnpm verify:full --record`
   on the Mac, plus the supported Windows/Linux checks and applicable hardware
   gates. The explicit PATH selects the Bash version used by design lint.
3. Run real request journeys using bounded, isolated fixtures: original option
   labels/index/question identity, native one-time permission IDs, replaced
   requests, disconnect/reconnect and pending-result handling. Cover Stream Deck,
   iPhone, one Android LCD and one e-ink controller. Glance devices must remain
   useful and read-only at their declared ceiling.
4. Verify local-first operation: Mac-to-private-CloudKit-to-iPhone/Watch delivery,
   source timestamps, persistent cache after relaunch, offline historical state,
   outbox retry/deduplication and account/consent changes. A delivery timeout must
   not become an approval or a claim of live state. Keep the experiment excluded
   from channels whose production gates are still incomplete.
5. Capture the media below from the accepted binaries. Then reconcile release
   notes, feature matrices, Store availability and the version/build decision.
   Only the later release phase creates release tags, uploads or submissions.

Earlier implementation receipts are checkpoints, **not the final 2.0 integration
sign-off**. The native matrix at `9de8dc4f` passed its Apple/CloudKit/Android/ESP32
steps; its design-lint failure used macOS Bash 3 and passed when rerun with the
Homebrew PATH. The TypeScript-only label follow-up at `d78e9f34` passed its scoped
full check, including coverage and clean npm package acceptance. Neither receipt
includes the later parser cleanup or unfinished Pages work.

The local controller install is also not a release deployment: Stream Deck
runtime hash `ea60b48d94ad` and daemon build `061f55ca55f0` were verified;
Pantone 6 and Crema S retained data and matched the new APK hash. Lenovo's
Google Play-signed installation was preserved because its certificate differs
from the sideload key; test it with a matching Play candidate later.

#### 2.0 integration checkpoint

Candidate `4100e0ca` passed `pnpm verify:full --record --allow-keychain` in a clean,
frozen checkout (26m11s). The committed
[receipt](verification/receipts/2026-11-01-4100e0c.json) records native configurations,
package acceptance and un-attested lab gates. Coverage ran 7,265 passing tests
(42 skipped); real daemon E2E ran 39 passing tests. All five PR workflows passed,
including Windows CI, before [PR #643](https://github.com/puritysb/AgentDeck/pull/643)
merged into master as `35ec15b4`. No manifest/version bump, release tag or Store
upload was performed. The optional Dot native/local WIP stays excluded.

New media uses this candidate's actual native binaries. Simulator UI tests and
Mac UI control each sent the original answer and one-time approval into a real
standalone OpenCode SDK session, which executed one harmless `node --test` in a
fictional workspace and returned a passing result. This is distinct from physical
Deck/iPhone/Watch acceptance and from Production CloudKit readiness. The local
fixture models the provider only; capture-only discovery suppression and a pinned
loopback receiver keep unrelated sessions and usage off the public recordings.

#### 2.0 media refresh

Re-record/re-generate the introduction after the candidate is stable, rather
than relabeling the dated 1.x footage. Keep raw takes, source SHA, binary hash,
platform/configuration, device or simulator, locale, fixture recipe, timing and
crop/encode metadata under `diagnostics/media-2.0/<sha>/` for review.

| Destination | New material | Acceptance |
| --- | --- | --- |
| Pages overview / guide | A new native-app introduction, current habitat frames and real hardware excerpts; poster and EN/KO/JA captions | Player controls, no autoplay, `preload="none"`, responsive layout, translated menu/keyboard behavior, correct copied assets and no dead links |
| GitHub README | A short GIF excerpt and poster linked to the same 2.0 player; current hardware stills where the controls changed | Same source take, readable text at README size, accurate alt text and capture provenance; retain historical photos/footage as dated material |
| App Store previews | Separate Mac, iPhone and iPad native captures of features actually available in each submitted build | Check current Apple requirements at release-preparation time; validate frame size, timing/audio/encoding and actual Store feature boundaries; no PoC-only screens or composited replacement UI |

The primary introduction is a whole-product tour: **parallel sessions and CI →
collaboration and history → usage and freshness → original choice/one-time approval
→ controller-native controls → task evaluation and evidence → device-specific
views and the local hub**. The 25-second execution take is a feature detail.
The [chapter source](scripts/product-tour-story.json) and
[Pages media procedure](docs/pages-site.md#20-capture-checkpoint) own the current
coverage and evidence labels. No CloudKit/Watch PoC is promoted into a released
remote-control promise.

The existing recording entry points are
[`record-feature-demo.sh`](scripts/record-feature-demo.sh) and
[`record-appstore-previews.sh`](scripts/record-appstore-previews.sh); the former's
current canned feed is a rehearsal, not evidence of an executed response. For a
real control take use the bounded [OpenCode device acceptance fixture](apple/DeviceAcceptance/README.md).
Regenerate renderer/firmware frames through the [Pages media pipeline](docs/pages-site.md).
Plan new `agentdeck-200-*` public filenames, update the README/player/caption
links together, and run the public-media checks before promoting the takes.
Keep the current published assets until the replacement passes review.

### 2026-10-30 integration hardening preparation decision

The maintainer authorized the focused correction, public source integration and
npm/macOS release preparation on October 30. Publication remains subject to the
existing verification and runtime acceptance gates.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| npm / four public packages | 1.9.6 (registry read October 30) | None | 1.9.7 / release SHA and four tarball hashes | Patch: harden generated observer commands and receiver selection, refresh existing commands, preserve custom handlers in shared matcher groups | Existing 1.9 scope; no new milestone |
| macOS / App Store | 1.9.4 / 10001, READY_FOR_SALE (October 30 19:47 UTC) | No 1.9.5 version or build in that ASC readback | 1.9.5 / next accepted CI-derived build above 10001 | Patch: apply the same integration correction in the native installer, building on released 1.9.4 | Existing 1.9 scope; macOS only, Dot excluded |

The [October 30 19:47 UTC ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/41118096845)
confirmed 1.9.4 READY_FOR_SALE with AFTER_APPROVAL and its review submission
COMPLETE. The earlier 17:31 readback is historical. Version 1.9.5 is a normal
subsequent delivery: do not cancel the completed submission or renumber released
1.9.4. Preparation alone does not upload, submit or release 1.9.5.
The four npm versions were read back as 1.9.6. iOS, Android, ESP32 and the deck
plugin releases are unchanged.

Keep the native app and CLI installers current together: an older consenting
app can rewrite the same integration file. After the coordinated update, refresh
user-enabled integrations and review the changed Codex command trust entries.
Existing custom commands and trust records are retained; trust is never granted
automatically. Do not roll either installer back to a superseded command set.

### 2026-10-31 candidate acceptance checkpoint

Candidate `cbe81a09` completed the [automatic pre-release receipt](verification/receipts/2026-10-31-cbe81a0.json):
24 checks passed, with local macOS daemon E2E (Keychain opt-in) and Windows
execution explicitly skipped. Hosted [main CI](https://github.com/puritysb/AgentDeck/actions/runs/41152745924)
passed Linux E2E and the Windows Node 22/24/26 matrix; [Apple CI](https://github.com/puritysb/AgentDeck/actions/runs/41152745921)
also passed. The original automatic receipt retains its three unattested lab
rows; the separate [sanitized manual receipt](verification/receipts/2026-10-31-cbe81a0-manual.json)
omits the device brand and subscription plan and records the subsequently
completed scoped lab checks, without rerunning or replacing automatic results. The manual-only invocation saw the untracked
automatic receipt and truthfully records a dirty worktree; product sources were
unchanged.

The four exact npm 1.9.7 candidate archives were installed and checked against
all 1,424 packaged files. The signed macOS 1.9.5 / 10101 Development derivative
was installed through normal authentication and launched on the registered Mac;
its native product code matches the preserved Store artifact. An existing
authenticated Claude login supplied real CLI-only and Swift-only turns, with
the current reply seen on an existing physical downstream device. Takeover,
reclaim, normal restart and retained explicit device consent passed. The official Swift Codex fixture gate passed
all 15 checks; it is synthetic and does not attest real Codex CLI emission or
interactive command trust. Firmware hardware tests are out of scope because no
firmware is delivered. No other existing device was reconfigured.

Current controlled CLI restoration and native restart/reclaim preserved bytes
outside the managed Codex block; current TOML parses and installer regression
checks pass. An earlier cross-session digest differs, and the original content
was not retained, so its exact changed fields and writer cannot be established.
This evidence limitation is retained rather than claiming historical semantic
equality, restoring user settings or changing the baseline. It is not a new
merge gate or a waiver of any catalogued check.

Installation, restart and existing-certificate Development signing were
explicitly authorized. A master push also builds, signs, installs and launches
a development app and restarts the CLI; track that deployment and its receipt
rather than equating a merge with deployment success. This checkpoint records
local acceptance, not public npm publication, Apple upload, review submission
or Store availability. Read back each delivery state after its own action.
Public package publication, Apple uploads/submissions and release tags remain
on hold for a coordinated release round. Source merge and the authorized local
deployment are separate from that public delivery.
No release or runtime gate is waived.

### 2026-10-29 delivery checkpoint

**npm 1.9.6 is public. macOS 1.9.4 / 10001 is submitted and `IN_REVIEW`,
replacing the withdrawn 1.9.3 / 9801. Android 1.10.2 (29) is live on Google
Play.** Stream Deck 1.8.2 and Ulanzi 1.8.2 are still in marketplace review;
both public listings remain 1.8.1.

**macOS.** The maintainer chose to stop waiting on 1.9.3 / 9801 (decision
below).

1. [PR #627](https://github.com/puritysb/AgentDeck/pull/627) added
   `release-supersede-prepare` and merged as `2ee0cdef`.
2. [Upload run 40793010842](https://github.com/puritysb/AgentDeck/actions/runs/40793010842)
   built and uploaded 1.9.4 / 10001 from that commit. The Release archive check
   ran in the upload job. Artifact digest:
   `sha256:3145df80b2f0284817f8766ea2daaf6a75c1105c8cbf354ff3769825b124cff1`.
   The [readback](https://github.com/puritysb/AgentDeck/actions/runs/40795663008)
   showed 10001 `VALID` at 00:41 UTC.
3. [Supersede run 40795744869](https://github.com/puritysb/AgentDeck/actions/runs/40795744869)
   canceled submission `ab8d4712`. It renumbered version record `149df956` from
   1.9.3 to 1.9.4, attached build 10001 and wrote the 1.9.4 copy. Result:
   `prepared`.
4. The first [submit run](https://github.com/puritysb/AgentDeck/actions/runs/40795875032)
   stopped at "Version is not READY_FOR_REVIEW". It had created draft
   `06372a4f` holding exactly 1.9.4, and the version turned `READY_FOR_REVIEW`
   a moment later. [PR #629](https://github.com/puritysb/AgentDeck/pull/629)
   makes the submit step wait for that transition.
5. The [re-run](https://github.com/puritysb/AgentDeck/actions/runs/40796075807)
   submitted the draft at 00:45:45 UTC.
6. At 04:11 UTC the [readback](https://github.com/puritysb/AgentDeck/actions/runs/40816317068)
   showed 1.9.4 and submission `06372a4f` `IN_REVIEW`. Public macOS remains
   1.9.2 / 9401.

The submission went in without the runtime soak; it ran afterwards on the
submitted artifact. Build 10001 was added to the internal TestFlight group
"App Review QA" and installed over App Store 1.9.2 (`/Applications/AgentDeck.app`
1.9.4 / 10001, TestFlight receipt). The development app shares the bundle ID and
was not running, so 10001 was the only Swift candidate. The npm 1.9.6 CLI (build
`96a98a532508`) and this Claude Code session were live throughout.

- **CLI only (10:24Z):** Node PID 1709 owned 9120 (`isSwift: false`), session
  `processing`, D200H through `ulanzi-plugin`, 11 serial and 2 Wi-Fi ESP32
  boards, Pixoo64, Timebox, iDotMatrix and 3 ADB devices.
- **Swift only:** after `agentdeck daemon stop` at 10:25Z, the app (PID 74756)
  bound fallback 9121, then reclaimed 9120 at 10:28:06Z with no abort. It turned
  `processing` from this session's hooks and saw the same D200H, ESP32, Pixoo,
  Timebox and iDotMatrix set.
- **Both:** `agentdeck daemon start` at 10:29:10Z asked the app to stand down;
  it yielded at 10:29:42Z and Node PID 90321 was the only listener by 10:29:47Z,
  with the app attached as a client. `agentdeck daemon stop` at 10:30:16Z;
  Swift reclaimed 9120 by 10:30:52Z and was alive at 10:32:29Z with the
  six-session roster, timeline and devices recovered.

No AgentDeck crash report was written. The 9401 reclaim abort (#622) did not
recur on either reclaim. The CLI was then restored as the 9120 owner.

**npm.** [PR #628](https://github.com/puritysb/AgentDeck/pull/628) merged as
`38136cd5438851d6ba090f69ab237a66437ba6ae`. It has the same tree as the
full-tier receipt `verification/receipts/2026-10-29-da2a483.json` (32 min 42 s;
e2e and Windows runtime skipped locally; Windows runs in PR CI).

The pre-tag three-mode daemon soak used four tarballs packed from that commit,
installed globally (`agentdeck --version` 1.9.6, build `96a98a532508`), with
this Claude Code session as the live agent. App Store 1.9.2 / 9401 was the
installed app.

- **CLI only:** the launchd unit owned 9120 (`isSwift: false`). The session was
  `processing`, the D200H was connected through `ulanzi-plugin`, the Pixoo64 was
  receiving pushes, and 3 ADB devices were attached.
- **Swift only:** the app owned 9120 (`isSwift: true`). The same session was
  `processing`, with the D200H, 11 serial ESP32 boards and 3 Wi-Fi boards
  connected.
- **Both:** the CLI started at 01:38:07Z and held the only listener by
  01:39:09Z. The app stayed attached as a client, and there was one AgentDeck
  session row. The CLI stopped at 01:39:28Z. Swift reclaimed 9120 at
  01:40:02Z, and the app was still alive 30 s later with the roster and D200H
  recovered.

The 9401 reclaim abort fixed in 1.9.4 did not recur in this run.

The tag `npm-v1.9.6` was pushed to that merge.
[Release run 40801942701](https://github.com/puritysb/AgentDeck/actions/runs/40801942701)
published all four packages. The registry reads back `shared`, `hooks`,
`bridge` and `setup` at 1.9.6, with `latest` at 1.9.6, `gitHead` `38136cd5` and
a non-empty `setup` readme. The
[GitHub Release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.6)
was published at 01:53:33 UTC.

**Android.** Play Console's production track shows release **29 (1.10.2)**
active in 178 countries, read on October 29. This supersedes the "in review"
state of October 26.

**Marketplaces.** Maker Console lists the product as Published, with
"Pending review ∙ 1.8.2". The public Ulanzi listing shows Version 1.8.1. The
Ulanzi portal session had expired, so the review queue itself was not read.

**Local state after delivery.** The global `agentdeck` is the public npm 1.9.6
installation (build `96a98a532508`). The Node daemon owns 9120 under launchd,
and App Store 1.9.2 is attached as a client.

### 2026-10-29 npm 1.9.6 release decision

On October 29 the maintainer authorized every pending delivery that does not
wait on a store review. These are candidates until the delivery receipt is
recorded.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| npm / four public packages | 1.9.5 (registry read October 28) | None | 1.9.6 / release SHA and four tarball hashes | Patch: a late update to a timeline row already on disk (LLM summary, evaluation score, approval result) is saved too, so a restart no longer reverts it (#625) | Existing 1.9 scope; no new milestone |

The pre-tag three-mode daemon soak runs against the installed App Store app,
as for 1.9.5. Stream Deck, Ulanzi, Android, ESP32 and iOS are unchanged; macOS is
the separate 1.9.4 supersede below.

### 2026-10-29 macOS 1.9.4 preparation decision

On October 28 the maintainer chose to keep the 1.9.3 / 9801 review running and
to **prepare** the next macOS patch without submitting it. The 14:13 UTC
[ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/40703436712)
showed 1.9.3 and submission `ab8d4712` as `IN_REVIEW`. Replacing it would cancel
an active review and restart the queue for a fix to a crash that public 9401
also carries.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| macOS / App Store | 1.9.2 / 9401 | 1.9.3 / 9801, `IN_REVIEW` | 1.9.4 / next CI-derived build above 9801 | Patch: no quit after the built-in daemon reclaims 9120 (#622); background-work standby (#616); OpenCode device commands survive a dropped long-poll, and an approval that cannot be queued keeps its prompt (#617, #618); APME task review and corrected comparisons | Existing 1.9 scope; standard Store build excludes Dot |

Scope: archive and upload a macOS-only build, then read it back as `VALID`.
Do not prepare an App Store version or submit it while 1.9.3 is in review.
Before submitting:

- If 1.9.3 is approved, submit 1.9.4 as the next version.
- If 1.9.3 is rejected, decide whether 1.9.4 replaces it.

Acceptance before submission:

- the Release archive check;
- the CLI-only, Swift-only and both-daemons runtime soak on the actual artifact,
  including at least one Swift reclaim from 9121 to 9120 with no abort.

iOS, Android, ESP32, npm and the deck plugins are unchanged.

**Superseded on October 29.** The maintainer chose to stop waiting: 1.9.3 / 9801
had been `IN_REVIEW` since October 28 (the 23:36 UTC
[readback](https://github.com/puritysb/AgentDeck/actions/runs/40788454601)
still showed it). The decision was to cancel submission `ab8d4712`, renumber that
version to 1.9.4, and submit a new 1.9.4 build uploaded from the commit that
adds `release-supersede-prepare`; build 9901 cannot be used, because its
upload commit predates the action. The runtime soak listed above was deferred to
get the submission out and ran on build 10001 afterwards (see the delivery
record above). The Release archive check still runs in the
upload job. 1.9.4 contains everything 1.9.3 did, so nothing from 1.9.3 is lost.

### 2026-10-28 npm, Stream Deck and Ulanzi release decision

The maintainer authorized this round on October 28 after a channel audit. These
are **candidates until each delivery receipt is recorded**. Store review of
macOS 1.9.3 / 9801 is in progress (`IN_REVIEW`, ASC read 00:43 UTC) and is not
touched; iOS, Android and ESP32 are unchanged in this round.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| npm / four public packages | 1.9.4 (registry read October 28) | None | 1.9.5 / release SHA and four tarball hashes | Patch: long-running background work goes on standby instead of holding sessions "working" (#616); APME task review and corrected comparisons; OpenCode device commands survive a dropped long-poll (#617); corrected Ulanzi Marketplace link in setup | Existing 1.9 scope; no new milestone |
| Stream Deck / Elgato Marketplace | 1.8.1 (published 2026-10-14, product payload read October 28) | None above 1.8.1 | 1.8.2.0 | Patch: selected profile survives plugin restart; same-project sessions get a short id tag (#544); Allow/Deny keys answer the opt-in Codex approval hold; standby display; clearer usage action names (IDs unchanged) | Existing 1.8 plugin scope |
| Ulanzi / Ulanzi Studio Marketplace | 1.8.1 (public listing read October 28; listing id moved) | None observed | 1.8.2 | Patch: Ulanzi QA's 1.8.1 findings — blank/duplicate keys on replace and page switch, stable session order, setup panel session count and per-platform guidance (#593–#595); #544 tags; standby display | Existing 1.8 plugin scope; D200X encoders still unsupported |

APME task review is classified as completing the existing APME review surface,
not a new product milestone. The Ulanzi Studio QA reply (their 10-14 list and
10-19 reminder) is answered with the submitted 1.8.2 build. Physical acceptance
is required before each marketplace submission: Stream Deck+ encoders on the
DRM-processed Maker Console build, and D200H keys in Ulanzi Studio. Windows
Ulanzi Studio is not available on this desk and remains unverified.

### 2026-10-28 npm, Stream Deck and Ulanzi delivery checkpoint

**npm 1.9.5 is public. Stream Deck 1.8.2 is pending Elgato review, with
automatic publication off. Ulanzi 1.8.2 is submitted as a new review version.**
Public Stream Deck and Ulanzi remain 1.8.1. Apple, Android and ESP32 were not
touched; macOS 1.9.3 / 9801 is still in review.

[PR #621](https://github.com/puritysb/AgentDeck/pull/621) merged as
`122b4c9c342656dfb48b2d05801205024c7a189a`, with the same tree as the full-tier
receipt `verification/receipts/2026-10-28-cabc69c.json`. All three tags point
at that merge.

**Pre-tag three-mode daemon soak.** The four candidate tarballs were installed
globally (`agentdeck --version` 1.9.5, build `2ba300efb57d`). Each row was
checked against a live Claude session and the D200H:

- **CLI only:** the Node daemon owned 9120 under launchd. The session was
  observed as processing, and the D200H showed its running key.
- **Swift only:** App Store 1.9.2 / 9401 owned 9120 (`isSwift: true`). The
  session, the app dashboard and the D200H key all agreed.
- **Both:** at takeover, the last Swift response was 12:33:01Z and Node answered
  by about 12:33:29Z, with one listener throughout. The app stayed attached as a
  client.
  - The CLI stopped at 12:34:21Z.
  - Swift fell back to 9121, then reclaimed 9120 at 12:36:44Z, 2 min 23 s later,
    without two owners at any point.
  - The roster and D200H recovered.

**One crash during the soak, explained, not in the npm artifact.** In the first
Swift-only attempt, the 9401 app fell back to 9121 because 9120 was still held.
It reclaimed the port at 11:59:34Z and aborted at 11:59:35.7Z.

- **Cause:** step 11 of `DaemonServer.startServices` wrote `@Published
  AppPreferences.hooksInstalled` from `@DaemonActor`. That drove the
  `MenuBarExtra` update off the main thread, and AppKit aborts on that.
- **It is a race:** the same process survived the row 3 reclaim.
- **Affected builds:** 9401, 9801 and master carry it. The npm packages do not
  contain Swift code.
- **Fix:** [PR #622](https://github.com/puritysb/AgentDeck/pull/622).
  It adds a devlog entry with the crash evidence.

The tag went ahead on that explanation.

**npm.** [Release run 40691972402](https://github.com/puritysb/AgentDeck/actions/runs/40691972402)
published `@agentdeck/shared`, `hooks`, `bridge` and `setup` 1.9.5. At
13:11:42 UTC the registry read back all four at 1.9.5, with `latest` at 1.9.5
and `gitHead` `122b4c9c`. The
[GitHub Release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.5)
was published at 13:02:58 UTC.

**Stream Deck.** [Run 40691971970](https://github.com/puritysb/AgentDeck/actions/runs/40691971970)
built the
[1.8.2 package](https://github.com/puritysb/AgentDeck/releases/tag/streamdeck-v1.8.2)
(published 12:57:18 UTC). The downloaded package SHA-256 is
`c8a0c3e71ceff02566dd89283a836e2f689777255d5082d5667036397254aca7`.

In Maker Console it was uploaded as a new version. The parsed details showed
1.8.2.0, SDK 3, DRM on, Stream Deck+ dials and default profiles. Release notes
were entered and "Automatically publish after being approved" was turned off.
After a reload, Versions showed **1.8.2 Pending review**, with 1.8.1 still
Published.

After approval, two steps remain separate: checking the encoders on the
DRM-processed package, and the manual publish.

**Ulanzi.** The
[1.8.2 package](https://github.com/puritysb/AgentDeck/releases/tag/ulanzi-v1.8.2)
(ZIP SHA-256
`6afd42fa38ca829e6c6b62d074e853781c95599b5ebdd572920378c193631760`) was
accepted beforehand on a D200H in Ulanzi Studio 3.4.4 on macOS. The details are
in the CHANGELOG. It was submitted as a new review version from the published
work. The portal API (`myList`) reads back main file
`2026/10/28/038ebe389a32cf097d45216a46a258e2.zip`, whose downloaded bytes match
that hash. Devices read back as D200/D200H/D200X. The
[marketplace record](marketplace/ulanzi/LISTING.md) covers the re-upload this
needed. Windows Ulanzi Studio remains unverified.

**Local state after delivery.** The global `agentdeck` is the public npm 1.9.5
installation, not the repository link. The Node daemon owns 9120 and the
Development app is attached as a client.

### 2026-10-27 handover and package follow-up decision

The maintainer requested completion and delivery of the two remaining improvements.
This is a correction within the existing 1.9 contract; no new product milestone.
This historical decision precedes the
[completed delivery checkpoint](#2026-10-27-follow-up-delivery-checkpoint) below.
The October 27 KST [ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/40353160014)
confirmed macOS 1.9.3 / 9501 still `WAITING_FOR_REVIEW`, with automatic release
after approval. npm 1.9.4 and its tag were not present at the version checkpoint.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| npm / four public packages | 1.9.3 | None at 1.9.4 | 1.9.4 / verified source and tarball hashes | Patch: include the repository LICENSE in every installed package and enforce it before publication | Existing 1.9 packaging contract |
| macOS / App Store | 1.9.2 / 9401 | 1.9.3 / 9501, Waiting for Review | 1.9.3 / next CI-derived build above 9501 | Patch rebuild: shorten recovery from a transient canonical-port reservation after CLI shutdown while preserving bounded fallback | Existing 1.9 daemon ownership contract; standard Store build excludes Dot |

Keep submission `7dd4ca01-37ff-4a13-97fd-51dbefe57795` intact until the replacement
artifact passes source, Release archive and actual handover checks. Re-read the
Store state before replacement. If 1.9.3 has become public, record a new patch
decision before changing the Apple product version or uploading another build.
Replacing the pending build requires removing that exact submission from review;
resubmission restarts Apple's review queue. No other submission is in scope.
Android, iOS, Stream Deck, Ulanzi, firmware and root `VERSION` are unchanged.

Acceptance requires exact LICENSE bytes in all four npm and pnpm tarballs,
installed-package acceptance, the full verification tier, bounded listener retry
and cancellation tests, and a measured real CLI/Swift handover with one owner,
preserved settings/credentials and downstream state. The previous 146.185-second
CLI-to-Swift observation is a baseline, not a guaranteed improvement target.
Delivery and measured results will be recorded after those checks.

The first follow-up candidate (`cf235e35`, macOS 1.9.3 / 9601) exposed another
startup gap during the locked, off-console Mac test. The last Node response to
first Swift response took **38.060 seconds**, compared with the earlier
146.185-second observation. That first response did not establish readiness:
from listener-ready at 19:19:25 UTC to all services wired at 19:25:50 UTC on
October 26, initialization took **385 seconds**, with repeated five-second health
timeouts. The existing activity that prevents App Nap was acquired only at the
end of startup; sustained health responses resumed immediately afterward. This
correlation motivates an earlier activity lifetime with balanced failure,
cancellation and shutdown cleanup; it does not by itself prove the scheduler
cause. The correction required a fresh controlled runtime comparison.

Build 9601 is uploaded and VALID, but is not accepted or submitted for review.
The first Swift live-fixture attempt timed out before creating any fixtures;
Swift real-turn and visible-screen acceptance remain incomplete. The existing
9501 review submission is preserved, and npm 1.9.4 is not tagged or published at
this checkpoint. Screen recording permission was granted, but the locked login
session reported no attached display to the capture API. Keep that observation
separate from daemon responsiveness and do not waive either acceptance gate.

A local signed Release comparison (1.9.3 / build 5, source-equivalent to
`e0813649`) then passed in the locked session. Last Node response to first Swift
response was **38.027 seconds**; listener-ready to all services wired decreased
from 385 to **3 seconds** (one-second log resolution). Swift returned **106/106**
health responses over **210.174 seconds**, with no unknown observations. The
unchanged five-second Swift live-fixture gate passed **15/15** checks with **40**
WebSocket frames. Return to Node took **32.667 seconds** between the last Swift
and first Node responses, followed by **64/64** successful health and single-owner
observations. These are one local comparison's measurements under differing
observed loads, not a universal startup deadline or proof of a final CI artifact.

No actual Swift model turn or Mac pixels were captured in that comparison.
Final CI artifact acceptance still requires those checks, physical downstream
evidence and persistence of new real-turn events through return to Node. A later
readback confirmed the same eight fixture events in both Node and Swift caches
and timelines after documented timestamp and display-time normalization. This
bounded sample does not establish full-history transfer.
No upload, review replacement or publication is implied by these local results.

The final CI candidate (`9034c5f9`, macOS 1.9.3 / 9701) passed its first
CLI→Swift→CLI cycle, but a second CLI→Swift cycle exposed an incomplete automatic
transition after slow cleanup. In the first reverse transition, stand-down began
at 21:15:07 UTC; the local startup/shutdown wait exceeded its eight-second budget
at 21:15:16, and shutdown completed at 21:15:17. The timeout returned before
`connectToExternalDaemon` and its health monitor were installed. The service had
already cleared its port to zero, so its remaining health loop could not recover.
The dashboard's separate WebSocket client did reconnect; that transport evidence
did not prove that ownership monitoring had resumed.

After the Mac was unlocked and the actual 9701 Dashboard was visible, the second
CLI stop produced **224.224 seconds** of observation with **113** unknown canonical
health samples and no Swift response. The candidate was not restarted to disguise
that failure. A supported CLI start explicitly restored availability; this was
recovery after a failed test, not a successful automatic handover. The same app
process was kept for diagnosis. First-cycle measurements and the original raw
receipts remain valid only for their recorded scope.

**9701 is uploaded and VALID, but is blocked for release and must not replace the
9501 submission.** The follow-up remains macOS 1.9.3 while that version is
unreleased, with a new CI-derived build above 9701. Resume an automatic ownership
transition after its actual teardown completes only when its generation and
connection intent are still current. Explicit stop and a timed-out Settings
restart must retain their existing behavior. The same timeout can discard automatic
recovery after a listener startup failure or a later listener failure; those paths
must retain their failure reason and attempted port until cleanup finishes.
These two additional cases were found in source review, not observed on the
installed candidate. Acceptance now includes fake regressions with delayed
teardown crossing its injected caller budget, two successive actual automatic
ownership cycles, and Mac WORKING pixels and signed Shortcuts navigation.
No npm tag or public package publication has occurred at this checkpoint.
The October 26 22:10 UTC store read (run `40410273766`) found the existing 9501
submission **IN_REVIEW**, with macOS 1.9.2 still public. Re-read before the next
upload: if 1.9.3 becomes public, record a new patch-version decision first.

### 2026-10-27 follow-up verification checkpoint

The artifact source is fixed at `775b8768cf7da7db884c45bf7c685582f59e2b5f`
(S4). The [clean full receipt](verification/receipts/2026-10-26-775b876.json)
finished at **2026-10-26 23:08:39 UTC** with **25 automatic gates passed**.
Windows runtime was skipped on this Mac. The source-matched hosted CI passed
on Node 22, 24 and 26; Apple Tests, ESP32 Sim Compile and Design System also
passed. Those results are separate from the local receipt.
The three lab gates are unattested in that receipt. Preserve it byte-for-byte;
a later manual-only receipt records its selected gates separately and is not
another complete full-suite run. Evidence and delivery documentation belong in
a separate commit; the artifact source and publication refs stay at S4.

A Development-signed local Release **1.9.3 / build 5** matches the captured
source patch and has a separate clean-source equivalence record for S4. Its
whole non-signature Mach-O payloads and 21 resources matched the preserved local
original after the narrowly checked signing changes. It is a local diagnostic,
not the final CI/Store artifact.

The same app PID **97558** completed two automatic CLI→Swift→CLI cycles, including
two actual external-client attachments and a second automatic Swift promotion.
No app restart or manual repair occurred between cycles. The intervals below are
last recognized old-owner HTTP response to first recognized new-owner response;
they are observations, not startup deadlines.

| Transition | Interval | Unknown canonical samples | Subsequent healthy single-owner samples |
| --- | --- | --- | --- |
| Cycle 1, CLI→Swift | 36.040 s | 17 | 22 |
| Cycle 1, Swift→CLI | 80.288 s | 39 | 33 |
| Cycle 2, CLI→Swift | 38.033 s | 18 | 31 |
| Cycle 2, Swift→CLI | 34.008 s | 16 | 44 |

The steady windows had no unknown health samples or duplicate owners. The first
reverse CLI command took **83.908 seconds** and reported fallback intent before
the final owner bound 9120; this delay remains part of the result. Both app
shutdowns reached their bounded stopped event in approximately four seconds,
but the module/relay teardown stage exceeded its four-second wait budget.
Those events do not prove every module finished cleanup. Neither runtime cycle
crossed the outer eight-second wait; delayed continuation is covered by the
59 focused tests using an injected 0.05-second wait budget.

Nine settings, credential, hook and preference files remained byte-identical.
Each new owner's WebSocket served a nonempty 100-event history sample. Within
the bounded persisted histories, Node retained 200/200 baseline identities and
Swift retained 162/200; this is not a full-history preservation claim. Store
9401 and the previous 9701 app backups were preserved. The owned observer exited
normally; no model jobs or synthetic sessions were created for this comparison.
Private captures, raw logs, credentials and account data stay outside Git.

The final artifact **macOS 1.9.3 / 9801** was built and uploaded by
[run 40417745611](https://github.com/puritysb/AgentDeck/actions/runs/40417745611)
from S4. Retained artifact `12697705903` passed source/digest, strict package and
code signatures, Store archive and Dot-exclusion checks. The separate
Development-signed derivative matched both architectures' complete non-signature
Mach-O payloads and 21 resources, with the canonical entitlements preserved.

**Final artifact runtime acceptance passed on October 27.** The
[manual receipt](verification/receipts/2026-10-27-775b876-manual.json) records only
`device-deploy` and `swift-codex-live` against clean S4; it supplements the
25-gate automatic receipt above and is not another full-suite run. Its scope is
macOS 9801, the installed npm 1.9.4 candidate and the existing Crema client;
no new Android or ESP32 delivery is attested.

- Both Swift-only and CLI-only modes completed one actual Codex turn, reached
  idle and displayed the owned working session on Crema. The Swift turn also
  appeared in the actual Mac window. The official sandboxed Swift live gate
  passed 15 checks over 43 frames; HTTP/WebSocket boundaries passed 14 checks
  across the two daemon modes.
- Signed Shortcuts returned the two owned attention sessions and opened the
  selected B session in the exact 9801 app, including its sidebar, attention card
  and timeline filter. Before/after process checks pinned the candidate binary.
  The first operator navigation attempt timed out and remains separate evidence;
  the successful second attempt does not erase it.
- The same 9801 process (PID 26066) completed two automatic CLI→Swift→CLI cycles
  without app restart or manual repair. Both true internal client attachments
  resumed. A later normal quit was required for CLI-only testing; the final
  acceptance baseline was Node 67773 and the relaunched 9801 client 3247.

| Final CI transition | Recognized-response interval | Unknown canonical samples | Healthy steady samples |
| --- | --- | --- | --- |
| Cycle 1, CLI→Swift | 38.006 s | 18 | 403/403 |
| Cycle 1, Swift→CLI | 32.454 s | 15 | 65/65 |
| Cycle 2, CLI→Swift | 33.767 s | 16 | 33/33 |
| Cycle 2, Swift→CLI | 116.063 s | 57 | 54/54 |

No foreign or multiple canonical owner was observed. The second reverse CLI
command took **119.229 seconds**, including a fallback notice. These measurements
were made under substantial host load and do not establish a fast-handover SLA
or the cause of the delay. Both reverse shutdowns logged the four-second
module/relay-stage limit; neither exercised the outer eight-second timeout.
The warnings do not prove that every device module completed cleanup.

Eight settings, credential and hook files remained byte-identical. The macOS
preference difference was solely `NSWindow Frame dashboard`, changed by the
actual window-navigation test; product preferences were unchanged. Five new
real Swift-turn events matched across both owners' served/global histories and
all four persistence/cache files. The existing 200-entry windows retained
154 Node and 158 Swift baseline identities; no whole-history preservation claim
is made. Other worktrees' XCTest hosts appeared intermittently; none was observed
owning the canonical port, and none was stopped. Final client restoration waited for their
natural exit. Both owned model jobs, three observers and the attention keeper
were removed or finished normally. Store 9401 and prior candidate backups remain
preserved. Raw captures and account data stay private. The final runtime evidence
digest is `df5f2458c7f07693c17a841c0842b077888d2d71a7567f563bd8e4791fa9c29a`.

At the **October 26 23:57:38 UTC** readback, macOS 1.9.3 / 9501 remained
**IN_REVIEW**, public macOS remained 1.9.2, and 9801 was `VALID`. Build 9701 remains
blocked. npm 1.9.4 and its tag were unused at 23:55:43 UTC. Acceptance is complete;
publication and guarded review replacement were the next actions at that
checkpoint. Their later readbacks are recorded separately below.

### 2026-10-27 follow-up delivery checkpoint

**npm 1.9.4 is public; macOS 1.9.3 / 9801 is submitted and Waiting for Review.**
Public macOS remains 1.9.2 / 9401 and iOS remains 1.9.1. Store approval and public
availability are not claimed. Dot remains excluded from standard Apple builds;
this follow-up does not change the other distribution channels.

[PR #614](https://github.com/puritysb/AgentDeck/pull/614) merged the accepted S4
source as `0a4257fbf960a5945e11c434cd285e249b37f92e`. The artifact branch and
annotated `npm-v1.9.4` tag remain at the verified source
`775b8768cf7da7db884c45bf7c685582f59e2b5f`; evidence-only commits do not alter that
identity or rebuild the accepted artifact.

**npm publication and public installation passed.**
[Release run 40425429062](https://github.com/puritysb/AgentDeck/actions/runs/40425429062)
published `@agentdeck/shared`, `hooks`, `bridge` and `setup` 1.9.4. At
**00:27:27 UTC**, the registry readback confirmed all four versions and `latest`
tags at 1.9.4, the exact S4 `gitHead`, registry integrity and exact root LICENSE
bytes. The 1,373 downloaded dist files matched the accepted candidate. npm and
pnpm archives have documented prepack-manifest and declared-bin mode differences;
the archives themselves are not claimed byte-identical.

A fresh isolated prefix installed the four public tarballs, adding 191 packages
in total.
Both CLI entry points had executable mode 0755; `node-pty`, `sharp`,
`@serialport/bindings-cpp` and `better-sqlite3` loaded from that prefix. Native
diagnostics reported SQLite ready on arm64 Node 26.5.0 / ABI 147, with bridge
build identity `aa8ce35819ff`. This installation did not run setup automatically
or change the global installation, daemon or app. The
[public GitHub Release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.4)
was published at **00:24:38 UTC**; its title and complete body matched the
CHANGELOG-rendered notes. Private public-delivery proof SHA-256:
`ceb9baf64fc9fd6688f6d7c3d28ae4ea2aae95d5b83f289e187c25cfcc5bdc22`.

**Apple review replacement and submission passed.**
[Preparation run 40425543091](https://github.com/puritysb/AgentDeck/actions/runs/40425543091)
replaced only the expected 9501 submission after the source, retained artifact,
Store state, metadata and media guards passed. At **00:21:30 UTC**,
[submission run 40425810430](https://github.com/puritysb/AgentDeck/actions/runs/40425810430)
confirmed build 9801 (`408bef18-995e-42e5-a040-fab50212b11a`) under new submission
`ab8d4712-8913-4e7e-a54f-1883698298f2`. The independent
[00:27:21 UTC readback](https://github.com/puritysb/AgentDeck/actions/runs/40426471966)
confirmed both macOS 1.9.3 and that exact submission as `WAITING_FOR_REVIEW`,
with release type `AFTER_APPROVAL`. Public macOS remained 1.9.2 and iOS 1.9.1.
Builds 9601 and 9701 were not selected for review.

**Local main deployment passed.**
[Run 40425267456](https://github.com/puritysb/AgentDeck/actions/runs/40425267456)
deployed the merged source and completed at **00:20:08 UTC**. Readback confirmed
the main-checkout CLI, a single Node owner on port 9120 with build identity
`aa8ce35819ff`, and the installed/running Stream Deck plugin identity
`02c5316e459c`. The separate Development 9801 client reattached after the restart;
the installed App Store 1.9.2 / 9401 app was preserved. Eight protected settings,
credential and hook files remained unchanged. This is local deployment evidence,
not an Elgato Marketplace release. Private deployment proof SHA-256:
`078ba833a60f9a819270d79386e5db0e66321c2d0c1788ab1ee48600b3e37c9a`.

The [automatic and manual verification checkpoint](#2026-10-27-follow-up-verification-checkpoint)
above retains the actual scope and limitations, including the 119.229-second
reverse CLI command observed under host load. Successful automatic recovery does
not establish a fast-handover SLA.

### 2026-10-26 non-Dot stability release decision

The maintainer authorized verification and release on October 26. These are
**candidates until each delivery receipt is recorded**. The isolated release
branch starts at `582856785cbba5b8efc0d16bdb4f4d7650ba40a8`; the separate Dot
investigation checkout is excluded. The table and portal observations below
are the pre-upload checkpoint; the [delivery receipt](#2026-10-26-non-dot-delivery-checkpoint)
records subsequent outcomes without rewriting that version decision.

| Target / routes | Last verified public version | Uploaded/reserved version + build | Proposed version + build | Class and user-visible reason | Product milestone / applicability |
| --- | --- | --- | --- | --- | --- |
| npm / four public packages | 1.9.2 (registry checked October 26) | 1.9.3 exists only as unpublished candidate artifacts | 1.9.3 / final source SHA and four tarball hashes | Patch: daemon lifecycle, pairing/security and reliable agent observation | Existing 1.9 scope; no new milestone |
| macOS / App Store | 1.9.2 / 9401 | No 1.9.3 reservation or pending review observed | 1.9.3 / CI `run_number * 100 + run_attempt` | Patch: show genuine human attention, preserve independent Codex sessions and correct quota renewal | Existing 1.9 scope; Dot excluded from Store build |
| Android / GitHub APK + Google Play | 1.10.1 / 28, production 100% in 178 countries | Maximum uploaded code 28; no draft or unpublished change | 1.10.2 / 29 | Patch: improve existing e-ink board readability and session presentation | Existing Android 1.10 scope; no new milestone |

Apple state was read from [ASC run 40313393200](https://github.com/puritysb/AgentDeck/actions/runs/40313393200)
at 20:13 KST: macOS 1.9.2 and iOS 1.9.1 are `READY_FOR_SALE`, recent
macOS 9401 and iOS 8501 builds are `VALID`, and no active submission was observed.
Google Play's production, internal-test and all-bundles pages were read directly;
both tracks contain 1.10.1 / 28 and the previous "in review" record is stale.
Recheck consumed build floors before uploading.

Acceptance requires the full recorded verification tier, exact package and
Release archive checks, and real installation/runtime evidence. The coordinated
npm/macOS candidate must complete Swift-only, CLI-only and coexistence/handover
soaks with the new Apple candidate and the four exact npm tarballs before the npm
tag. Android requires signed APK/AAB validation and connected-device checks.
Store submission, approval and public delivery are separate states.

iOS, Stream Deck, Ulanzi and ESP32 are unchanged in this release batch. Their
remaining changes require separate channel-specific artifact and hardware gates.
Root `VERSION` stays 1.0.2. No API key, hosted relay or Dot integration is advertised
as a released capability.

### 2026-10-26 non-Dot delivery checkpoint

At this October 26 checkpoint, **npm 1.9.3 and Android 1.10.2's GitHub APK were
public. Google Play 1.10.2 was in review; macOS 1.9.3 / 9501 was Waiting for
Review.** Later npm/macOS delivery is recorded in the
[October 27 checkpoint](#2026-10-27-follow-up-delivery-checkpoint). The last verified public
Store versions remain Android 1.10.1 / 28 and macOS 1.9.2 / 9401; iOS remains
1.9.1. Store submission is not approval or public delivery.

Android and Apple use frozen source
`dc18028aa6e919cfaed4817760cb3381a8020d35`, merged in
[PR #611](https://github.com/puritysb/AgentDeck/pull/611). Its source parent
`7006ed2e33ff974c8cb80f491a65825476f371d9` passed all 25 automatic gates in the
[clean full verification](verification/receipts/2026-10-26-7006ed2.json); the final
commit adds only that receipt. The final source passed 14 CI checks, including
Windows native runtime on Node 22/24/26; the CI TTGO compile was skipped, while
its local full-verification gate passed.

The [separate manual receipt](verification/receipts/2026-10-26-dc18028.json)
records **two attested gates**, `device-deploy` and `swift-codex-live`, scoped to
Android 1.10.2 and Apple 9501. It does not rerun or replace the 25 automatic gates
and does not approve the old-source npm candidate. Its manual-only command
recorded both gates as passed; the subsequent Build Health image generation
failed because that invocation had no test results to render. This is a report
image failure, not a failed manual gate or a new full-suite pass.

**Apple 9501 runtime acceptance passed.** A sandboxed, Development-signed
equivalent copy of the exported macOS candidate completed two independently
launched real Codex CLI turns: 19 observed frames showed both working
simultaneously, then both returned to idle. Reviewed Mac and Crema framebuffer
captures showed distinct working rows. The separate synthetic Swift replay
passed 15 assertions across 44 WebSocket frames; all seven browser-boundary
checks passed. A no-tool start/prompt followed by silence settled to idle within
the **52.353-second observed upper bound**, without a terminal hook or
intermediate refresh. That synthetic case is not a real provider-429 test.

Swift-to-CLI takeover had a **28.025-second response gap** and completed its
command in **32.32 seconds**. CLI-to-Swift recovery took **142.121 seconds** with
no manual repair or overlapping listeners. After Node disappeared, promotion
hit `NWListener` `EADDRINUSE` at 13:26:04 UTC and selected port 9121. The existing
120-second failed-bind memory deliberately deferred reclaim; the log recorded
reclaim at 13:28:06 and listening on 9120 at 13:28:10. This explains the measured
delay rather than a settings error or permanent failure; the 142-second
canonical-endpoint interruption remains a measured limitation. The lower-level
cause of the transient bind refusal was not independently established.

Shortcuts List returned two fixture sessions and Open selected the intended
second session in the actual 1.9.3 / 9501 app. The Store installation was not
launched and fixtures executed no commands. Pairing-token and settings hashes
were retained. The exact nonempty 200-event timeline files stayed byte-identical
across CLI stop/reclaim, and earlier history remained visible. A later UI-fixture
interval retained only 174 of 199 unique baseline identities; it is **not**
counted as whole-dataset preservation. Its changes are not diagnosed by this
receipt.

The final cleanup confirmed empty test rosters, exited owned model processes,
removed test launchd jobs and a cleared UI filter. Earlier claims based on a
missing Node `/status.sessions` field and a timeline helper using nonexistent
identity fields are invalidated. Actual WebSocket evidence instead exposed the
old Node runtime's missing-terminal 429 latch. Initial harness ancestry folding,
a KeepAlive rerun and expired first Shortcuts fixtures are excluded from product
acceptance; the independent-process and fresh-fixture reruns provide the results
above.

**npm has a separate source and gate.**
[PR #612](https://github.com/puritysb/AgentDeck/pull/612), source
`bd0c78d2e565b82eb0c79cba85f2cc04930c1e8b`, corrects the Node hook-fallback terminal
handling found by the real 429 run. The installed-package synthetic terminal
check passed all seven assertions with the default disk resolver: explicit
429 completion reached idle in **9.001 seconds** without a Stop hook, a late
tool-end did not reopen it, and a new prompt rejected the previous terminal.
The temporary daemon and port were cleaned up normally. This was a synthetic
rollout replay with no provider/model call. Separately, the globally installed
candidate completed two real Codex turns with nine simultaneous working frames,
then both returned to idle; the reviewed Crema capture showed both working.
Exact package acceptance also passed 12 checks, including a 60-second health
soak with 60 responses and a worst measured response of 3 ms.

The final candidate's Swift-to-CLI and CLI-to-Swift gaps were **27.465 seconds**
and **146.185 seconds**, respectively, with no overlapping listeners, duplicate
roster rows or manual repair. Swift 9501 recovered port 9120 automatically and
showed both real-turn completion markers in its wire data and dashboard. The
same 120-second failed-bind protection explains the slow return; the earlier
142.121-second measurement remains a separate run. Pairing token, settings and
Codex configuration were retained. Timeline comparisons used validated nonempty
schemas and interval-specific hashes/subsets, without claiming that all 200
identities survived every bounded-history merge.

The [clean npm-source full verification](verification/receipts/2026-10-26-bd0c78d.json)
passed 25 automatic gates in **36m 11.959s**. Windows execution is delegated to
CI; the ESP32 physical gate is explicitly skipped because no firmware ships in
this batch. Its two manual gates remain unattested in that automatic receipt. The
[separate final manual receipt](verification/receipts/2026-10-26-4b09b06.json)
attests them at receipt-only head `4b09b066`, explicitly binding the npm runtime
to source `bd0c78d2` and the unchanged Apple runtime to source `dc18028` / build
9501. It supplements the automatic results and preserves the earlier R-only
manual receipt; it is not another full-suite run. The final PR #612 head passed
seven CI checks, with the TTGO CI compile skipped after its local gate passed.

**npm 1.9.3 is public.** The
[release workflow](https://github.com/puritysb/AgentDeck/actions/runs/40338813813)
published the non-draft, non-prerelease
[`npm-v1.9.3` release](https://github.com/puritysb/AgentDeck/releases/tag/npm-v1.9.3)
at **23:29:50 KST on October 26** from `bd0c78d2`. It verified all four public
registry versions: `@agentdeck/shared`, `@agentdeck/hooks`, `@agentdeck/bridge`
and `@agentdeck/setup` at 1.9.3. The later receipt-only commit is preserved in
PR #612; it does not change the published product payload. The post-merge check
of the actual global CLI target, build and healthy owner is a separate local
deployment follow-up, pending at this checkpoint. The earlier `dc18028` npm
candidate was superseded by the terminal-fix source.

**macOS 1.9.3 / 9501 was submitted for review; it is not public.** The
[submission workflow](https://github.com/puritysb/AgentDeck/actions/runs/40334183738)
succeeded at **23:01:51 KST on October 26**, retaining frozen source `dc18028`,
`AFTER_APPROVAL` and the prepared metadata digest. It submitted review
`7dd4ca01-37ff-4a13-97fd-51dbefe57795`, version
`149df956-fb57-45de-8f2f-87a57dfb7162`, build
`a442d2df-6460-4624-820a-084dce8a0ccf`. The successful
[read-only follow-up](https://github.com/puritysb/AgentDeck/actions/runs/40336419441)
confirmed **`WAITING_FOR_REVIEW` for both the version and submission**, with
`submittedDate` **2026-10-26T14:01:40.681Z** and `AFTER_APPROVAL`. It also
confirmed 1.9.2 remains `READY_FOR_SALE`; the last verified public macOS release
is 1.9.2 / 9401.

Detailed runtime evidence remains private under
`diagnostics/non-dot-release-oct26-soak/final-runtime-9501/` and
`diagnostics/non-dot-release-oct26-soak/final-runtime-bd0c78d2/`, with separate
`apple-9501-runtime-acceptance.json`, `packaged-terminal-bd0c78d2.json` and
`asc-submit-receipt.json` receipts. Raw logs, private captures and account data
are excluded from this public record.

**Android GitHub APK is public.** The
[release workflow](https://github.com/puritysb/AgentDeck/actions/runs/40324175587)
published [1.10.2 / code 29](https://github.com/puritysb/AgentDeck/releases/tag/android-v1.10.2)
at **21:44:42 KST on October 26** from that frozen source. The downloaded APK's
signature is valid and its certificate matches the prior public 1.10.1 APK.
Public APK SHA-256:
`f276f31a87c134141082c7c4f8609e3be353b93e13fd4bcb4acb20e0382957d2`.
Its only byte differences from the accepted local APK are within the APK Signing
Block; all executable and resource bytes are identical. A data-preserving
Pantone upgrade installed that exact public hash and passed cold launch and a
live Swift-host dashboard check, including two independent Codex sessions,
completion history and usage. No AndroidRuntime/EinkAnim error appeared for the
new process. Crema retains the accepted local artifact; Lenovo's Play install
was unchanged. These framebuffer checks do not measure physical-panel ghosting
or latency.

**Google Play 1.10.2 / code 29 is submitted and in review; it is not yet public.**
The refreshed production release list at **22:59 KST** showed 29 in review and
28 (1.10.1) available on Google Play. The submitted scope is 100% of the existing
178 countries, with managed publishing off, so approval releases it automatically.
English, Korean and Japanese notes were saved and read back; Google's quick
checks completed before submission. There were no blocking errors or
supported-device changes; the missing native-debug-symbol warning remains
non-blocking. Uploaded AAB SHA-256:
`36a557afc67b734760fda0536aa1d4d9cece4c7f1edda3f5f9904f578186ae1b`.
The repository variable `ANDROID_PLAY_ENABLED` was absent and the tag workflow's
optional Play upload steps were skipped, so code 29 was uploaded once through
the production portal. See [Play delivery details](marketplace/play/LISTING.md#1102-github-public-and-play-submitted-2026-10-26).

This supersedes the October 26 pre-upload Android observation above and the
preparation-only Play entry. It does not change the historical observations at
their stated times. Sanitized receipts are retained locally as
`diagnostics/android-1.10.2-play-submitted.json` and
`diagnostics/android-1.10.2-public-artifact-validation.json`. Portal screenshots
and device captures remain private, gitignored evidence; do not commit or upload
them with this public delivery record.

### 2026-10-24 macOS 1.9.2 / 9401 public release

**macOS 1.9.2 / 9401 is released.** The
[read-only ASC run 40044777874](https://github.com/puritysb/AgentDeck/actions/runs/40044777874)
confirmed version `cbac8056-fffe-4efa-b5c3-0b1becb2ba71` as `MAC_OS`,
`1.9.2`, `READY_FOR_SALE`, with `AFTER_APPROVAL`; submission
`ab60c632-4870-4b07-b22e-8b367a2d13a8` is `COMPLETE`. Build
`b2a048ef-fdb2-4d8f-ba87-a34dbd4d377a` remains `9401`, `VALID` and unexpired.
The exact version/build association was verified at submission below; this
status workflow reads those resources separately.

The [official Korean Mac App Store listing](https://apps.apple.com/kr/app/agentdeck/id6784822497?platform=mac)
independently showed **version 1.9.2 for macOS 26.0+** at **09:26 KST on
October 24**. Its current-release timestamp is **2026-10-23T22:07:56Z
(October 24, 07:07:56 KST)**. This confirms public availability as well as
approval; the timestamp is the public release time, not a measured approval
time. The universal app's iOS 1.9.1 lookup result is not macOS release evidence.
The review/release monitor was stopped after this confirmation. No further
upload, replacement submission or manual release action is pending for 9401.

| Related PR | Final state and scope |
| --- | --- |
| [#597](https://github.com/puritysb/AgentDeck/pull/597) | Merged; release preparation, startup/lifecycle corrections and earlier candidate delivery |
| [#598](https://github.com/puritysb/AgentDeck/pull/598) | Merged; standalone Swift no longer promotes unverified Claude status-line receipts into account quota; superseded 9301 delivery |
| [#599](https://github.com/puritysb/AgentDeck/pull/599) | Merged; removes the unused synchronous dashboard Keychain read |
| [#600](https://github.com/puritysb/AgentDeck/pull/600) | Merged; Settings/hidden/minimized rendering suspension and verified 3D restoration, shipped in 9401 |
| [#601](https://github.com/puritysb/AgentDeck/pull/601) | Merged; records the exact 9401 artifact, runtime scope and replacement submission |

**Post-release acceptance, October 25:** the actual App Store installation
(`1.9.2 / 9401`, with its Store receipt) passed the signed/sandboxed Swift replay:
**15 assertions, 71 WebSocket roster frames**, including terminal expiry and
synthetic-row cleanup. Its executable SHA-256 is
`b730880f02ae9a1397beaef267ccfdd7922a2119bd457ba74d8f10584cbdcac5`.
This supersedes the earlier Development-signed runtime scope for these checks;
the original full source receipt remains unchanged.

The operator also reported normal Settings navigation/3D restoration,
Stream Deck+ and D200H physical buttons, and sleep/wake recovery. These are
operator attestations, separate from the automated replay and health samples.
No related release PR remains open.

| Verification | Final result and evidence boundary |
| --- | --- |
| Physical deck-button input | Operator reports Stream Deck+ and D200H session/detail/BACK operation passed. This does not attest a new physical Allow/Deny round |
| Mac sleep/wake recovery | Operator reports the requested sleep/wake and app/deck recovery passed. The captured observer/power log did not independently establish OS suspension or a recovery duration |
| Settings and 3D restoration | Operator reports normal tab switching and 3D restoration. Numerical input-to-paint latency remains unmeasured; earlier AX/tool timings are not that measurement |
| `swift-codex-live` | Passed on the original Store-signed 9401 installation after local Keychain consent; 15 assertions and own-row cleanup passed |
| `device-deploy` | Scoped macOS/Stream Deck/D200H acceptance complete. iDotMatrix and 11 serial boards were connected. Timebox Mini timed out during Swift acceptance and connected after Node restoration; it is outside the passed Store device scope. Mobile targets were not redeployed |
| `esp32-robot` | Not run; this macOS delivery contains no firmware change. The original full receipt's three manual-gate fields are historical and were not rewritten |

First-run Keychain consent initially blocked HTTP progress; after the operator
handled it, health answered in 0.100 s and later 0.028 s. Bluetooth consent
restored iDotMatrix. Stream Deck discovery resumed after the operator enabled
only **Elgato Stream Deck → AgentDeck** and **Ulanzi Studio → AgentDeck** under
macOS Files and Folders. No Full Disk Access grant or source repair was needed.
The permission and signing distinction is recorded in the
[Store acceptance incident](docs/devlog/entries/2026-10-25-store-9401-live-acceptance.md);
the reusable setup path is in the [Stream Deck guide](docs/streamdeck-layout.md#macos-app-data-access).
The bounded observer was stopped, and the original launchd-managed Node daemon
was restored on 9120 with build `84a9de8e009e` after Swift-only testing.

The local public-release receipt, ASC output and runtime evidence are retained
with the release diagnostics, including `swift-codex-live-9401-post-consent.json`
and `acceptance-progress.json`. The records below are historical checkpoints;
their Waiting for Review and older public-version observations are superseded
by this release receipt.

### 2026-10-23 macOS Settings responsiveness replacement

**At the October 23 checkpoint, build 9401 was submitted at 23:26:58 KST and
was Waiting for Review, with automatic release after approval.** Its artifact
and scoped local runtime checks were complete. The October 24 receipt above
confirms its subsequent public release. The source is merge
`24be55d2fa41462d1ab6106a2006e73876573fb6` from
[PR #600](https://github.com/puritysb/AgentDeck/pull/600), whose tree matches verified
`e0757488f439f9b8c0dadb719c8a5c5e89596302`. It includes the dashboard Keychain
correction in [PR #599](https://github.com/puritysb/AgentDeck/pull/599) and the
Settings/rendering correction measured below.

The [read-only ASC run](https://github.com/puritysb/AgentDeck/actions/runs/39950220874)
on **October 23 at 21:01 KST** reported macOS 1.9.2 and submission
`5e08427d-e1dc-4657-933e-609e9e6cbf1f` as `WAITING_FOR_REVIEW`, with
`AFTER_APPROVAL`. Build 9301 (`c39ded43-0bd9-4868-9a2e-15485a34ea52`) was
`VALID` and unexpired. The subsequent read of the
[macOS version page](https://appstoreconnect.apple.com/apps/6784822497/distribution/macos/version/inflight)
also confirmed that 9301 was the exact attached build before replacement. Its original
submission is recorded in the
[earlier 9301 delivery](#macos-192-replacement-delivery-2026-10-23).
At that pre-replacement checkpoint, the verified public versions were macOS
1.9.0 and iOS 1.9.1. The portal
subsequently confirmed withdrawal of 9301 and exact association of 9401;
preparation and submission readbacks are recorded below.
Sanitized pre-replacement readback is retained under
`diagnostics/release599-asc-status-39950220874/`.

| Target / routes | Last verified public | Uploaded / reserved | Proposed | Class and previous → new behavior | Applicability |
| --- | --- | --- | --- | --- | --- |
| Apple / macOS App Store | 1.9.0 | 1.9.2 / 9401 Valid; 9301 submission withdrawn | 1.9.2 / 9401 Waiting for Review | Existing 1.9 correction: remove an unused synchronous Keychain read from dashboard rendering and suspend the optional aquarium renderer while editing Settings | Replaced the unreleased macOS build; automatic release after approval retained |
| Apple / iOS and other channels | Existing delivery identities | Unchanged | No delivery | No new product milestone or coordinated version bump | No Apple tag, iOS upload, npm or device/plugin publication |

The user requested a corrected macOS submission before release. Retaining the
unreleased 1.9.2 product version follows the [version policy](#choosing-a-version);
the new artifact received a new build number. Replacing 9301 required withdrawing
its pending submission and starting a new review queue entry. The version was
still unreleased at replacement; once public, changed executable content will
need a new patch and a revised delivery decision.

The Keychain issue and its limited attribution are documented in the
[PR #599 investigation](docs/devlog/entries/2026-10-23-settings-main-thread-keychain.md).
After that correction, a same-process 3D → 2D → 3D comparison reproduced a
Settings navigation difference: six tab changes took about **24 seconds with
3D**, versus **5 seconds with 2D**. These are observed interaction/automation
durations, not input-to-paint measurements. They support removing the background
RealityView while Settings is frontmost; they do not establish the cause of every
historical AX timeout. The correction also suspends rendering when the
dashboard is minimized or fully hidden, then restores the aquarium when eligible.
The suspended view uses a static 2D aquarium; restoration retains the scene
entities, camera pose/component state, user's 3D preference and session state.
Each renderer receives a fresh camera object: retaining the old camera left
earlier candidates blank even when frame callbacks and scene association resumed.
The failed candidates and measurement limits are recorded in the
[rendering investigation](docs/devlog/entries/2026-10-23-settings-aquarium-rendering.md).

**Local v5 runtime evidence:** Debug **1.9.2/5, PID 10511**, built from the
uncommitted correction above `06926684`, restored the habitat, fish and residents
visually after two Settings-close cycles, with eight live sessions present.
The debug dylib SHA-256 is
`11c1383e43dac8e184e57b4d1ec696cec2427d9c5bc21afc05b995e17545900b`.
The final six Settings clicks plus AX reads totalled **7.121 seconds**, compared
with the same-process baseline's **23.421 seconds**; the earlier v2 5.520-second
result belongs to a candidate that failed 3D restoration. The v5 30-second
Settings sample recorded **2,240** main-thread sightings and zero DisplayLinkClock
or frame-pacing sightings. A 10-second minimized sample recorded **738**
main-thread sightings and zero for both rendering branches; Raise visibly
restored 3D in the same process. Mount diagnostics showed active, anchored,
enabled roots with finite transforms, and asset import/assembly each ran once.

One combined AX-read/close/screenshot call exceeded its 30-second budget after
Settings had already closed; later separate captures showed the restored scene.
This is not a measured 30-second close delay. Interaction measurements include
automation/AX overhead; input-to-paint latency remains unmeasured. The raw receipt
is `diagnostics/settings-rendering-v5.json`, alongside the v5 samples and lifecycle
log in the main checkout.

**Source verification complete:** the required quick/changed checks passed, and
the clean [full receipt](verification/receipts/2026-10-23-e075748.json) records
`dirty=false` with all **25 automatic gates passing in 26 min 3 s**. PR #600
passed 13 CI checks; the TTGO PR check was skipped. Windows runtime was skipped
locally and passed in CI on Node 22/24/26. Three lab gates remain unattested; physical deck input and actual system
sleep/wake remain unverified.

**9401 artifact:** the macOS-only
[release run 39964340470](https://github.com/puritysb/AgentDeck/actions/runs/39964340470)
succeeded at source `24be55d2`. The package's actual identity is **1.9.2 / 9401**.
Artifact `12507216675`, named `apple-macos-1.9.2-94-1`, has SHA-256
`72ba5b40015d373f65b07d40c555f02134c6d4ab0292ad8b22ee9f8730dbf2b8`;
the package SHA-256 is
`80cdf75579a2d62f4b9759a80fce6970dc09d562a0f81828ccbb3b6e93875c2f`.
The original Store artifact passed strict code-signature, package-signing and
App Store/Dot exclusion checks. The
[ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39967776397)
confirmed build `b2a048ef-fdb2-4d8f-ba87-a34dbd4d377a` as macOS 1.9.2 / 9401,
`VALID`, unexpired, uploaded at **2026-10-23T14:08:50Z**. This processing result
does not establish that 9401 is attached or submitted for review.

**9401 runtime scope:** a Development-signed derivative for the provisioned
Mac Studio preserved the original entitlements, with all code and resources
verified equivalent to the Store export. In installed **PID 79713**, two Settings
close cycles and a minimize/restore cycle visually restored the complete 3D
scene, with seven live sessions present. Six Settings clicks plus AX reads took
**6.485 seconds**. The 30-second Settings sample had **2,561** main-thread
sightings and zero DisplayLinkClock/frame-pacing sightings; the 10-second
minimized sample had **858** main-thread sightings and zero for both branches.
Scene assembly occurred once and first-frame diagnostics appeared four times.
This verifies the Store code/resources under Development signing; it is not
execution under the original distribution signature.

A combined AX/Raise/AX operation took **34.530 seconds**, followed by a
**3.554-second** screenshot that showed restored 3D. These tool durations include
automation and AX work; input-to-paint latency remains unmeasured. Receipts are
retained in `diagnostics/release600-runtime/`: `artifact-receipt.json`,
`runtime-acceptance.json` and `asc-status-39967776397.json`.

**9401 submission:** the portal withdrew the old 9301 submission and attached
9401 before the guarded API workflow ran. The
[preparation run 39969347034](https://github.com/puritysb/AgentDeck/actions/runs/39969347034)
confirmed the exact build, EN/KO/JA What's New, macOS reviewer notes and
`AFTER_APPROVAL`. The initial submission attempt created the intended draft/item
but stopped before submission while the version's Ready for Review state was
still propagating. After portal confirmation, the
[resumed run 39969655330](https://github.com/puritysb/AgentDeck/actions/runs/39969655330)
reused that draft and confirmed submission at **2026-10-23T14:27:02.393Z**
(23:27 KST). Submission ID: `ab60c632-4870-4b07-b22e-8b367a2d13a8`;
version ID: `cbac8056-fffe-4efa-b5c3-0b1becb2ba71`; build ID:
`b2a048ef-fdb2-4d8f-ba87-a34dbd4d377a`.

The [final readback 39969780932](https://github.com/puritysb/AgentDeck/actions/runs/39969780932)
succeeded at **14:27:42 UTC**. It confirmed version and new submission as
`WAITING_FOR_REVIEW`, `AFTER_APPROVAL`, and 9401 `VALID` and unexpired. Apple's
actual `submittedDate` is **2026-10-23T14:26:58.418Z (23:26:58 KST)**; this
differs from the helper's success timestamp above. The old 9301 submission
`5e08427d-e1dc-4657-933e-609e9e6cbf1f` is `COMPLETE`. The portal independently
showed 1.9.2 Waiting for Review with build 9401. At that submission readback,
public macOS was still 1.9.0 and iOS was 1.9.1; public availability was confirmed
separately in the October 24 receipt above.

The submitted `{whatsNew, notes}` JSON retains SHA-256
`53c224bbb3c8dfeedf54fdfe321aa7a37b4e8cebdcf0076cd1329171beeb2bac`.
EN/KO/JA What's New lengths are 1,272 / 714 / 641 characters; macOS review notes
are 3,931 characters. The preparation/submission logs, final status JSON and
portal receipt `asc-9401-submitted.png` are retained under
`diagnostics/release600-runtime/`. No Apple tag, iOS upload or other-channel
publication was performed. The earlier 9301 delivery below remains historical
evidence for its own artifact.

### 2026-10-22 browser trust security patch preparation

This is a preparation record, not a delivery receipt. The candidate starts at
master `4b839281177c66b07a6ad125788059db5b6bd968`, including
[#583](https://github.com/puritysb/AgentDeck/pull/583) and the accumulated fixes
merged since each channel's previous release. It is not a security-only
cherry-pick. Version decisions were recorded before editing the manifests.

The first signed-candidate run exposed an existing Xcode 26.3 type-checking
timeout in the communication graph's position expression, despite passing
local Xcode 27.1 builds. [Run 39790524243](https://github.com/puritysb/AgentDeck/actions/runs/39790524243)
stopped before export: its attempted build 8701 is not an exported or uploaded
artifact. The candidate separates that expression into explicitly typed
intermediate calculations without changing its geometry. The corrected source
passed the signed archive on Xcode 26.3, as recorded below.

| Target / routes | Last verified public | Uploaded / reserved | Proposed | Class and previous → new behavior | Applicability |
| --- | --- | --- | --- | --- | --- |
| npm / four public packages | 1.9.2, all four registry latest tags re-read October 22 | 1.9.2 | 1.9.3 | Patch: enforce browser Host/Origin trust, close reflected-script and cross-origin data paths, and complete existing observation/control workflows | Node daemon, managed session bridges, hooks and setup |
| Apple / macOS | 1.9.0 READY_FOR_SALE | 1.9.1 / 8601 VALID, IN_REVIEW, AFTER_APPROVAL | 1.9.2; build assigned by CI above 8601 | Patch: enforce the same browser boundary and include the accumulated daemon, timeline and attention-navigation corrections | macOS-only signed candidate; preserve the existing 1.9.1 review |
| Apple / iOS | 1.9.1 READY_FOR_SALE | 1.9.1 / 8501 VALID | No delivery in this round | No iOS daemon exposure to repair | Shared Apple version mirrors become 1.9.2 for candidate builds; no iOS upload or Apple tag |
| Android, ESP32, Stream Deck, Ulanzi | Existing delivery identities | Unchanged | Unchanged | Existing same-major clients remain supported | No new target artifact or physical acceptance is claimed |

Apple state and consumed builds were read from
[ASC store-status run 39786791116](https://github.com/puritysb/AgentDeck/actions/runs/39786791116)
on October 22. Recheck that floor and the in-review version before any upload.
Use a manual `apple-release.yml` run on the reviewed candidate with
`release_version=1.9.2`, `platform=macos`, `upload=false` to prepare the signed
archive/export. CI assigns the build number; the local default is unchanged.
Do not push an Apple tag for this macOS-only delivery, since tags upload both
platforms. npm publication is a later `npm-v1.9.3` tag after acceptance.

Acceptance must include the full verification receipt, clean four-package
installation/soak, Node and Swift browser-trust regressions, and the exported
macOS package's App Store/Dot/signature checks. Record skips and unattested
hardware/live gates explicitly. No credentials are rotated during preparation;
the patch blocks new browser access but does not itself revoke an already-read
pairing token. Existing token custody/accepted-ring behavior must be considered
before claiming revocation across Node/Swift handover.

Historical candidate evidence, October 22 (all executable artifacts below use
clean source `e21b817b3b5497089086b1bbb6312a1c41ccbb16`). This source predates
the Swift startup correction described in the Mac Studio handoff below. Its
macOS package and checks do not establish acceptance of the corrected source;
the exact four npm tarballs are unchanged by that Swift-only correction.

- The [full verification receipt](verification/receipts/2026-10-22-e21b817.json)
  records **25 automated gates passed**, including build/typecheck, coverage,
  protocol and design drift, Node/Swift trust regressions, native builds and
  packaged daemon acceptance. Vitest passed 6,777 tests (17 skipped), daemon E2E
  passed 29, and Android passed 505. Windows is locally skipped because this is
  a macOS host; final PR Windows CI remains a separate check.
- The exact four npm **1.9.3** tarballs passed all 12 clean-package acceptance
  checks, including native ABI, hooks, reconnect/history and the isolated
  60-second soak (60 health responses, worst 5 ms, no JSON parse errors).
  The accepted tarballs and acceptance report were retained without repacking.
- [Signed macOS candidate run 39795413564](https://github.com/puritysb/AgentDeck/actions/runs/39795413564)
  succeeded with `platform=macos`, `upload=false`. The actual universal package
  is **1.9.2 / 8801**, bundle `bound.serendipity.agent.deck`; package/app signature,
  Sandbox and exported Store/Dot checks passed. Its SHA-256 is
  `871a31858cafaeb4d04dac54890995b5762648227aa7d97586a766a71cd46b0e`.
  It was neither installed nor uploaded, submitted or released.

| Accepted npm tarball | SHA-256 |
| --- | --- |
| `agentdeck-bridge-1.9.3.tgz` | `acb8ab2a129ae438a7f1accc46567c9357bdd4f48e78261157e98606208b7b93` |
| `agentdeck-hooks-1.9.3.tgz` | `3ed469fec6bbb8bc1d524bd72f9d570c4eb53ef6f014e4fde9e337e496686cd1` |
| `agentdeck-setup-1.9.3.tgz` | `2da21addd2b56dbae292e6fb82e4fe92bb01300950958d58970135415943c410` |
| `agentdeck-shared-1.9.3.tgz` | `f541eaf071a00dfa66b177049ec7e329ea2e6f9111631822dbdc83b9ff8951dc` |

Before publication, complete acceptance of the installed CLI-only, Swift-only
and coexistence/handover modes, a live Swift Codex turn and relevant connected
device output. The receipt leaves `device-deploy` and `swift-codex-live`
unattested; its `esp32-robot` hardware gate is also unattested, and this candidate
does not deliver firmware. Isolated package tests and archive validation do not
stand in for those runtime observations. Recheck registry/ASC state and final
PR CI before delivery; this record authorizes no publication or review-state
change by itself.

#### Mac Studio acceptance handoff — 2026-10-23

At 00:24 KST, all checks for PR #597 head
`dbb458c32986eaa7d713cc36e7e9dfa14a2f76ac` had completed: **13 jobs passed** and
the path-conditional TTGO job was skipped. [Main CI](https://github.com/puritysb/AgentDeck/actions/runs/39799283895)
includes Windows Node 22/24/26 and macOS native parity;
[Apple Tests](https://github.com/puritysb/AgentDeck/actions/runs/39799283953),
[Design System](https://github.com/puritysb/AgentDeck/actions/runs/39799283905)
and [ESP32 simulator](https://github.com/puritysb/AgentDeck/actions/runs/39799284039)
also passed. The PR remains draft; no merge or public delivery is recorded.
Those results cover the earlier candidate, before the subsequent Swift startup
correction. Local validation of that correction is recorded below; its pushed
source SHA and CI results are tracked separately on
[PR #597](https://github.com/puritysb/AgentDeck/pull/597).

The exact four npm tarballs, macOS package, full receipt and portable hash
manifest are retained in the authenticated
[draft acceptance bundle](https://github.com/puritysb/AgentDeck/releases/tag/untagged-d2cf0fb6e763f9af54cb).
This is artifact storage, not an npm/App Store release. Its retrieval identifier
is `candidate-security-patch-e21b817`; no delivery tag is needed. This also avoids
depending on the original Apple Actions artifact's seven-day retention.
All eight assets were downloaded again into an empty directory: API digests,
local source bytes and all seven entries in `SHA256SUMS` matched. The release
remains `draft=true`, `published_at=null`, with no corresponding Git tag.
The stored **macOS 1.9.2 / 8801** package does not contain the startup correction.
Keep it as historical artifact/signature evidence. Runtime comparison requires
a separately Development-signed app from its recorded source; do not reuse the
Store package or its archive/signature results as approval or deployment
acceptance for the corrected app. The four accepted **npm 1.9.3** tarballs and
their hashes remain unchanged. The draft bundle's original manifest and receipt
continue to identify its original source; do not relabel them as a newer build.

On Mac Studio, use a clean, dedicated checkout of the reviewed
`codex/security-patch-release` head. Retrieve the preserved npm packages and old
macOS comparison baseline, verifying their identity before any installation:

```bash
mkdir -p diagnostics/security-patch-candidate
gh release download candidate-security-patch-e21b817 --repo puritysb/AgentDeck --dir diagnostics/security-patch-candidate
(cd diagnostics/security-patch-candidate && shasum -a 256 -c SHA256SUMS)
```

The first corrected Store candidate was **macOS 1.9.2 / 8901**, archived and exported
from `2121b3345c3ea12c7c20f12b0f33d4fba64e8dcd` on Xcode 26.3 by
[run 39812413109](https://github.com/puritysb/AgentDeck/actions/runs/39812413109),
which completed successfully with `platform=macos`, `upload=false`. Artifact
`apple-macos-1.9.2-89-1` was downloaded and its ZIP digest matched GitHub. The
package SHA-256 is
`4770b062aa10559515c98e47c4a02a99565239c1bd0f741d40b12a6d3dd3a6c5`.
The extracted universal arm64/x86_64 app has bundle
`bound.serendipity.agent.deck`; strict/deep signature verification, Sandbox and
App Store/Dot-exclusion checks passed. Its app signer is **Apple Distribution:
Serendipity Bound (QF36NDHYHD)** and package signer is **3rd Party Mac Developer
Installer: Serendipity Bound (QF36NDHYHD)**. The App Store upload step, iOS build and
public-release job were skipped. This verifies the exported artifact, not its installed
runtime behavior. Recheck ASC's build floor and current review state before any
later upload; the earlier 8801 package remains only a comparison baseline.

Complete the [three-mode soak](#pre-tag-three-mode-daemon-soak) on Mac Studio
with the Development-signed acceptance app identified below and the retained
npm packages, using supported
lifecycle commands and the deploy skill's privacy preflight. Record the previous
installed CLI/app identities and rollback path first. The candidate CLI must be
the installed command's actual target, not a source-tree binary that happens to
report 1.9.3. Verify the corrected app's installed and running build/signing
identity; the old 8801 baseline does not satisfy this acceptance.

| Stage | Evidence to record on Mac Studio |
| --- | --- |
| Swift only | CLI stopped, exactly one expected 9120 owner, `isSwift: true`, a real directly launched agent turn, app and physical downstream updates |
| CLI only | App quit, installed CLI 1.9.3 and native ABI identity, `isSwift: false`, a real turn, downstream update and release-relevant CLI action |
| Coexistence and both handovers | Swift → CLI takeover, one listener and no duplicate roster; CLI stop → automatic Swift reclaim; measured recovery time, retained timeline/credentials and hooks working without reinstall |
| Browser boundary | Rebinding Host and cross-origin HTTP/WS requests remain rejected by each owner; trusted native clients still work after handover |
| Live app checks | Signed Shortcuts navigation, connected-device output and the opt-in Swift Codex replay; also run a real Codex turn because the replay uses synthetic events |

Static lifecycle review found a startup/restart race in the old candidate:
[`DaemonService.start()`](apple/AgentDeck/Daemon/DaemonService.swift) launched an
unretained task and captured the port/posture before awaited startup; `stop()`
did not invalidate that local startup. A Settings restart while `isStarting`
was true could be dropped, after which the old task could publish its old
configuration. This remains a source-review finding, not a measured Mac Studio
failure.

The correction retains and cancels local startup, invalidates its generation
before actor hops, and waits for started services and their teardown before a
replacement starts. Generation and instance checks reject obsolete readiness,
errors, owner callbacks and delayed retries; a newer stop supersedes a pending
restart. Health/fallback/reclaim decisions and delayed Dashboard connection work
must also preserve the latest lifecycle intent. Production startup checks
cancellation between stages, and registry removal matches the owning instance
so a retired daemon cannot erase its replacement's record.

The new [service regressions](apple/AgentDeckTests/LocalDaemonStartupTests.swift)
cover seven interleavings: stop during factory creation, restart with newer
port/posture, stop during service startup, restart waiting for startup and
shutdown, stop superseding that restart, callbacks from a replaced daemon, and
bounded teardown timeout followed by recovery after cleanup actually finishes.
The [production helper regressions](apple/AgentDeckTests/DaemonStartupCancellationTests.swift)
cover instance-matched registry removal, cancellation between device modules,
shutdown permission between modules without task cancellation, and cancellation
before listener creation. These tests exercise controlled suspensions without
using the shared daemon port or live credentials.

Local source validation on October 23: `pnpm verify:quick` passed all 13 selected
automated gates (Vitest **6,777 passed / 17 skipped**); the opt-in macOS daemon
E2E was skipped, not counted as passing. macOS Debug executed **1,325 tests with
3 skipped and no failures**. After the final lifecycle refinements, a focused
Debug run passed **36 tests**, including all **7 service + 4 helper regressions**,
external-attach retries, topology and port fallback. The final macOS
DotPreviewRelease suite executed **1,345 tests with 8 skipped and no failures**.
`pnpm verify:changed --base HEAD --skip apple-macos` passed all 10 selected gates:
macOS Release, iOS Release/DotPreviewRelease, macOS DotPreviewRelease and their
artifact boundaries, plus the relevant fast checks. The separately completed
Debug checks above account for that explicit skip. App Store submission package
validation also passed. These are source/build checks; the corrected signed
export is recorded above and partial Mac Studio observations below. These
earlier test counts are retained separately from the clean-source full run.

The final [full verification receipt](verification/receipts/2026-10-22-2121b33.json)
covers clean source `2121b3345c3ea12c7c20f12b0f33d4fba64e8dcd` on arm64
Node 26.5.0: **25 automated gates passed** in 44 minutes 14 seconds, including
coverage (6,777 passed / 17 skipped), daemon E2E (29 passed), native builds,
App Store submission limits, all ESP32 simulator variants, the TTGO target
build and clean npm package acceptance (12/12, including its 60-second soak).
macOS Debug executed 1,326 tests (1,322 passed / 4 skipped); DotPreview executed
1,345 (1,336 passed / 9 skipped), with no failures. The receipt explicitly skips
Windows on this Mac and attests an ESP32 Robot skip because this candidate
delivers no firmware. Its `device-deploy` and `swift-codex-live` manual gates
remain unattested; the scoped runtime observations below do not rewrite those
receipt states.

All checks on the same pushed source completed: **13 jobs passed**, with the
path-conditional TTGO job skipped. [Main CI](https://github.com/puritysb/AgentDeck/actions/runs/39811583046)
includes Windows Node 22/24/26 and macOS native parity;
[Apple Tests](https://github.com/puritysb/AgentDeck/actions/runs/39811583083),
[Design System](https://github.com/puritysb/AgentDeck/actions/runs/39811583245)
and [ESP32 simulator](https://github.com/puritysb/AgentDeck/actions/runs/39811583008)
also passed.

#### Current Mac Studio evidence 2026-10-23

**Partially verified; not accepted for release.** The final full-verification
receipt and corrected signed export passed; the remaining runtime checks below
are open.
The following table records the earlier `2121b334` observations. Replacement
build 9101 and its current acceptance scope are recorded in the
[later evidence section](#store-9101-verification-and-local-acceptance-2026-10-23).
There has been no merge, delivery tag, npm publication, App Store upload or
submission, or public release. The existing macOS 1.9.1 review and iOS delivery
remain unchanged.

Runtime observations used the canonical installed **Development-signed** app
from `2121b3345c3ea12c7c20f12b0f33d4fba64e8dcd`, version **1.9.2 / 2026102301**
(recorded PIDs 34806, then 60939 after the fixture relaunch). They do not establish
runtime acceptance of the exported Store package **1.9.2 / 8901**. The installed
CLI resolves to the retained **npm 1.9.3** candidate, build `84a9de8e009e`
(recorded PIDs 17441, then 59132), rather than a source-tree CLI.

| Check | Measured result and limit |
| --- | --- |
| CLI and Swift observations | CLI-first coexistence snapshot passed. The initial Node soak had 2 health probes time out at 5 seconds out of 27 (slowest successful probe 3,954.89 ms); a later recovery soak passed 27/27 (worst 127.57 ms). Swift passed a 130-second soak, 27/27 (worst 37.2 ms). Both owners passed the browser-boundary probe. Retain the initial failure alongside the recovery. |
| CLI stop → Swift reclaim | Automatic 9120 recovery took **145.394 seconds** between the last Node response at 16:32:08.399Z and first Swift response at 16:34:33.793Z. The path included fallback port 9121 and a 120-second cooldown. All 245 listener samples were readable; none showed two owners of 9120. This records eventual recovery, not a seamless handover. |
| Swift → CLI takeover | Supported CLI start completed with both processes present. The last Swift response at 16:44:26.950Z and first Node response at 16:45:35.745Z were **68.795 seconds** apart. No two owners of 9120 were observed; 2 of 41 listener samples were unreadable and remain unknown. A subsequent 130-second Node soak passed 27/27 (median 154.23 ms, worst 1,903.45 ms). |
| Timeline continuity | After both handovers, the Node owner's WebSocket history contained the earlier Node Allow turn and the Swift real-turn and Allow replies. The app had also displayed the earlier Node turns while Swift owned the hub. This verifies those observed rows; it is not a fingerprint comparison of credential stores. |
| Real agent and downstream delivery | A directly launched Codex turn produced `AGENTDECK_RELEASE597_SWIFT_OK`; the app accessibility tree and a Lenovo display screenshot showed the turn. Earlier Node-driven display evidence is retained separately. Swift synthetic replay also passed, but is separate from this real turn. |
| Optional Codex approval | Codex 0.163 in its normal, user-trusted hook flow exercised Allow, Deny and unanswered fallback under both owners. Fallback elapsed **25,003 ms (Node)** and **25,027 ms (Swift)**; Codex's native confirmation appeared and was cancelled with Escape. Answers came from a native WebSocket controller, not a physical deck button. |
| Settings and startup intent | Rapid UI changes through ports 19681 → 19682 → 19681 → 9120 ended on the latest requested port; old listeners closed. Device-module disable/enable restored the expected posture. No trace proves that these UI changes landed while `isStarting` was true: the deterministic race evidence remains the 7 service and 4 helper tests. A temporary LLDB logpoint pause was excluded from acceptance measurements. |
| Attention navigation and usage | Warm Shortcuts UI listed the two controlled A/B sessions and Open selected B correctly, with zero fixture mutations. Claude usage was available in the app and visible on Lenovo gauges; this does not directly verify freshness from the optional live status-line integration. |

The existing four-second module-teardown budget expired during handover and
late Serial cleanup was observed. This is a remaining lifecycle caveat: the
observations above do not prove that every device module completed teardown
before the next phase. The long handover intervals and this cleanup behavior
remain subject to the three-mode soak criteria; no waiver is recorded here.

Remaining acceptance at that checkpoint: continue the outstanding runtime cases
with the recorded Development-signed app, recording any replacement's source/build/signing identity
separately. Store-package runtime acceptance remains unclaimed. Complete cold, stale-session,
no-target and unavailable-daemon Shortcuts cases, notification navigation, and
direct live Claude status-line freshness. A saved-reference Shortcuts invocation
for a terminated session had not returned a verified result when the Mac locked;
it was cancelled, and remaining UI work awaits unlock. Physical deck-button
approvals, sleep/wake recovery and credential-store identity across both
handovers are not established by the measurements above. Do not change the
submission notes' acceptance status to complete on the strength of the warm
fixture alone.

Local evidence is retained under `diagnostics/release597-*`, with Store package
identity/signature records under `diagnostics/apple-candidate-39812413109/`.
These private diagnostics are not committed. Rollback material remains in
`diagnostics/release597-baseline/`: `AgentDeck-before.zip`, the prior app bundle,
`identity.json`, `apple-preferences.plist`, `node-settings.json`,
`daemon-launchagent.plist` and `codex-config.toml`. Use the recorded previous
CLI target and supported daemon lifecycle when restoring; preserve the current
user data and do not publish private absolute paths or credential files.

After the screen locked, the fixture-pinned QA app, local fixture server and
Codex test terminal were closed. The installed Development-signed candidate
and rollback bundle remain available; the CLI candidate continues serving 9120
as PID 59132, build `84a9de8e009e`. Reopen the app normally for further testing;
the synthetic endpoint was supplied only as a launch argument. No test
notification or unanswered approval was intentionally left active.

The final document-only follow-up passed the changed-area documentation,
catalog, mirror and submission checks, plus all 12 release-note tests. Its three
macOS What's New blocks contain 1,023 English, 596 Korean and 540 Japanese
characters; the copy-ready macOS Review Notes block contains 3,712 characters.
All are below the 4,000-character field limit. Native executable checks above
belong to clean source `2121b334`; only documentation and its receipt were
changed afterward.

#### Additional Store export and MacBook verification — 2026-10-23

A separate macOS-only export from the same source
`2121b3345c3ea12c7c20f12b0f33d4fba64e8dcd` succeeded in
[run 39816233165](https://github.com/puritysb/AgentDeck/actions/runs/39816233165),
using Xcode 26.3 (17C529), `platform=macos`, `upload=false`.
The universal arm64/x86_64 Store package is **1.9.2 / 9001**, SHA-256
`27a98e8c006761405f5e7f451bf9cba8f30aad582c2693e4a709e539265d7847`.
Its Apple Distribution app and 3rd Party Mac Developer Installer package
signatures use Serendipity Bound team QF36NDHYHD. Local strict signature,
Sandbox, Store-invariant and Dot-exclusion checks passed. ASC upload, iOS and
public-release jobs were skipped. This additional export has its own identity;
separate 8901 Store and 2026102301 development-app records do not establish
runtime acceptance of 9001.

The [MacBook full receipt](verification/receipts/2026-10-22-2121b33-macbook.json)
covers the same clean source on arm64 Node 26.8.1: 25 automated gates passed,
Windows was locally skipped, and all three lab gates remain unattested.
Final CI for source 2121b334 passed 13 jobs with one conditional TTGO skip;
the Windows Node 26 job passed its isolated retry after two Git Bash timeouts.
[Fresh ASC status](https://github.com/puritysb/AgentDeck/actions/runs/39813543247)
still showed macOS 1.9.0 public, macOS 1.9.1 / 8601 VALID and IN_REVIEW with
AFTER_APPROVAL, and iOS 1.9.1 / 8501 public; no review state was changed.

An SSH attempt to create a Development-signed derivative of 9001 failed despite
matching valid profile, certificate and target registration: codesign returned
`errSecInternalComponent`, keychain inspection returned `User interaction is
not allowed`, and `launchctl asuser` returned `Operation not permitted`.
This attempt produced no development archive and installed or launched no app.
It does not invalidate the separately installed Development build 2026102301 or
its recorded observations. Creating the additional 9001-derived execution
artifact required local logged-in keychain access and the bundled
signing/comparison helpers; that step subsequently succeeded as recorded below.
Machine-specific input paths are in its README.
The user chose to hand off this signing step for execution on Mac Studio;
the inputs, helpers and README have been copied there and their hashes checked.

The [new draft bundle](https://github.com/puritysb/AgentDeck/releases/tag/untagged-68b66024d9a137399dc9),
retrieval identifier `candidate-security-patch-2121b334`, preserves 16 assets:
the original 9001 Store package, extracted Store app, four retained npm tarballs,
new and historical receipts, manifest/checksums, README, signing/comparison
helpers and evidence. All 16 assets were downloaded again into an empty
directory: GitHub API digests and original bytes matched, and all 15 entries
in `SHA256SUMS` passed. The release remains `draft=true`, `published_at=null`,
with no corresponding Git tag. Keep the original Store package and extracted
Store-signed app unchanged; local execution requires the separately
Development-signed copy. The earlier npm tarballs retain their e21b817 source
and accepted hashes; they were not repacked.

#### Store 9001 local execution and timeline responsiveness — 2026-10-23

Mac Studio successfully created and installed a separate Development-signed
derivative of Store build **1.9.2 / 9001** using the retained signing helper.
The original Store app remains unchanged and passes its distribution archive
gate. The derivative uses the registered Mac Studio provisioning profile and
Apple Development certificate, preserves Sandbox and all executable entitlements,
and does not enable `get-task-allow`. Strict/deep code-signature verification
passed. The comparison helper found no differences in 21 regular resource files
or either architecture's non-signature Mach-O sections. Its ZIP SHA-256 is
`c9d3d53c372618b1865835aa05148975acd9c2aae9edbfa0737a04ea85113d36`.
The previous Development app was preserved as a verified ZIP before replacement.

The installed canonical app launched, connected to the existing Node owner and
displayed live sessions, usage and the Integrations settings. Subsequent automated
UI reads and input attempts repeatedly exceeded 30 seconds, including after a fresh launch. Two
process samples placed approximately half of the main-thread samples in the
timeline's lazy-row rendering path. Disassembly of the exact stripped 9001
binary identified `TimelineStripView.swift`'s row closure; each row re-read a
computed property that regrouped and classified the complete timeline. Host
load was high, but this repeated app work is independently evidenced. The QA
app was stopped after capture; the Node owner and connected hardware were kept
running. These observations establish failed automated UI access; they do not
establish its cause, manual input latency or a deadlock.

The correction computes one immutable timeline snapshot per body evaluation
and shares it with deferred rows, detail panels and scroll callbacks. It retains
pre-display-filter task closures and refreshes on same-count response updates.
The local Debug build passed the new regression tests, and a new process sample
showed that the repeated grouping path was no longer a leading cost. Automated
UI access initially still timed out. After unlock, navigation through the
Settings gear, Dashboard and Connection UI succeeded in Debug. Manual dashboard
and Settings latency has not been measured. The Release and Debug samples differ
in build mode and host load and do not establish a speed improvement percentage or resolution
of the UI access failure.
The replacement source verification and signed candidate are recorded below;
8901 and 9001 remain evidence for their original source only.
Local signing, equivalence, installation and failure diagnostics are retained
under `diagnostics/release597-candidate-9001/` and
`diagnostics/apple-xcode/20261023-073946/`.

#### Store 9101 verification and local acceptance 2026-10-23

The timeline snapshot correction is committed as
`5c87f1a5e8eb22b1d5dd0d1cb928c3d1bc4cdee2`. Its clean-source
[full verification receipt](verification/receipts/2026-10-22-5c87f1a.json)
records **25 automated gates passed** on arm64 Node 26.5.0 in 28 minutes
22 seconds. Windows is a local platform skip; ESP32 Robot is explicitly skipped
because this candidate delivers no firmware. The `device-deploy` and
`swift-codex-live` manual gates remain unattested. Source CI also passed:
5 Main CI jobs, 6 Apple jobs, Design System and ESP32 simulator. These source
checks do not complete the runtime cases below.

The macOS-only, `upload=false`
[release run 39870567655](https://github.com/puritysb/AgentDeck/actions/runs/39870567655)
produced **1.9.2 / 9101**, artifact `apple-macos-1.9.2-91-1`. Its downloaded ZIP
matched GitHub's digest. The original PKG SHA-256 is
`a1c7e7d3d0d003cedcac95f3e1aa9fb5447ecc63ec269a2acbd990e94c89102c`;
the extracted Store app ZIP SHA-256 is
`16b2b37affcc4372f6281349852eb4dae400e418d6b9340650a65cbef7686e61`.
The original Apple Distribution app passed strict/deep signature verification,
the Store archive gate and Dot exclusion. The separate Mac Studio
Development-signed derivative preserved Sandbox, full entitlements and
`get-task-allow=false`; its registered device/profile/certificate checks passed.
All 21 regular resource files and both architectures' normalized non-signature
Mach-O bytes matched. The derivative ZIP SHA-256 is
`598743c53a2e63567094b2d9063142e2f8f70ce2ea8e404906f6b7229ffdc671`.
The original Store artifacts remain unchanged. Installation at the canonical
app path matched the prepared derivative; the previous Debug app was backed up
and the existing Node daemon PID remained unchanged.

| 9101 runtime check | Measured result and limit |
| --- | --- |
| Ordinary launch and UI access | The installed derivative connected to the existing Node owner and its dashboard was read successfully once. Subsequent automated AgentDeck accessibility reads and input attempts repeatedly timed out at 30 seconds, while Shortcuts and System Settings access completed promptly. Later, the 9101 Settings gear, Dashboard and Connection UI were operated successfully several times while Swift owned the daemon. The earlier Node-owner timeouts are intermittent observations of unresolved cause; neither the later success nor RealityKit frame-pacing waits in process samples establish their cause or a deadlock. |
| Initial cold Shortcuts attempt | The CLI watchdog expired at 25.09 seconds, but framework logs show List Waiting Sessions and Count completed successfully after 2.36 seconds. A subsequent warm run waited at the output security prompt and completed after Allow Always. That phase sequence supports an output-permission wait for the first cold attempt; the watchdog result is not evidence of an AgentDeck snapshot timeout. |
| Authorized cold Shortcuts | With no AgentDeck app process running beforehand, List Waiting Sessions plus Count exited successfully in **2.92 seconds**, returned **0** for the empty waiting-session list and launched the canonical 9101 app as new PID **99417**. The Node owner remained PID 59132. This verifies cold List/Count and process launch, not Open Session, dashboard navigation or a nonempty waiting roster. |
| Saved reference after session termination | With the third-round fixture, selecting B and running the saved shortcut first displayed `TIMELINE · QA Attention B`. After B terminated, running the same saved shortcut opened the OS Shortcuts Session picker with an empty list and Done disabled; it was cancelled. A was not selected automatically. At that saved-reference checkpoint, the fixture had recorded zero mutations and hardware focus was A. This verifies Open with no selectable live target in that fixture. |
| Stale and missing roster | After fixture roster updates were paused for 21 seconds, List Waiting Sessions plus Count returned the expected exit 1 in **8.56 seconds**, with an explicit unavailable/out-of-date error and no output. Disconnecting the app to produce a nil roster returned the same error, exit 1 and no output in **8.46 seconds**. Neither case became a successful count of zero. These exercise stale and absent roster handling; the production daemon was not stopped. |
| Direct Swift Claude status line | The canonical 9101 app, PID **99417**, initially used fallback port 9121 and then reclaimed 9120. A real interactive Claude TTY turn completed, and its prompt and reply appeared in the Dashboard timeline. The post-response receipt recorded a fresh, live `statusline` source, a matching session ID and receipt after the turn started. It captured `/health.claudeUsage` source and freshness metadata, which omits numeric windows. A live status-line reading establishes that at least one valid numeric `rate_limits` window was accepted; the individual 5-hour/7-day values and their display were not captured. |
| Notification permission and delivery | Notifications were enabled and the app displayed “Notifications are on”. They remain enabled at the user's request. OS logs confirmed registration and delivery to Notification Center history; banners and sound were suppressed with `resolutionReason: display shared`. Posting and history delivery succeeded despite that presentation suppression. |
| System notification click | The user clicked the actual macOS `QA Attention B` notification. The app accessibility tree changed from `TIMELINE · QA Attention A` to `TIMELINE · QA Attention B`; OS logs recorded the default response at **09:11:45 KST** and app activation. The fixture recorded **zero incoming commands only within the callback window [09:11:44, 09:11:47) KST**. The complete round contained **16 `focus_session` commands** from the user's separate in-app card interactions, so the round as a whole was not command-free. |
| Return to Node ownership | Supported `agentdeck daemon start --no-build` exited 0. After Swift stood down at **2026-10-23T00:00:19.770Z**, the 00:00:41.177Z health receipt confirmed Node PID **42253**, build `84a9de8e009e`, on port **9120**, with `isSwift=false`, `loopbackOnly=false` and `noDeviceModules=false`. This records restored ownership and posture; the earlier handover timing and continuity limits remain as recorded. |

At this checkpoint, acceptance remained partial. The requested Shortcuts cases and actual system
notification click passed within the measured scope above: fresh waiting-empty
is covered by cold List/Count, Open with no selectable target by terminated B,
and unavailable results by the stale and nil-roster cases. Direct Swift
status-line freshness and the observed Settings/Dashboard/Connection
interactions also passed. At least one valid numeric Claude usage window was
accepted, but the receipt captured only source and freshness metadata, so the
individual 5-hour/7-day values and their display were still unverified. The earlier
intermittent Node-owner accessibility timeouts remain unresolved and separate
from the resolved Shortcuts output prompt.
Earlier physical deck-button, sleep/wake and credential-store continuity gaps
remain open; the new observations do not close them.

After the fixture reset, the app reconnected to Node on 9120 and the cleanup
readback showed eight real sessions, the QA timeline filter cleared and the
fixture shut down. Node PID **42253**, build `84a9de8e009e`, remained the owner.
Notifications stayed enabled at the user's request.

The read-only ASC check at **08:28 KST on October 23** found the prior state
unchanged: macOS 1.9.1 / 8601 remained in review and iOS 1.9.1 remained released.
No 1.9.2 upload, submission or public release occurred. Candidate provenance,
signing, comparison and installation receipts, plus
`cold-shortcuts-authorized-probe.json`, `shortcuts-framework-findings.json`,
`claude-statusline-tty-after-response.json`, `owner-restore-current.json`,
`runtime-acceptance.json`, `stale-roster-shortcut.json` and
`missing-roster-shortcut.json`,
are retained under `diagnostics/release597-candidate-5c87f1a5/`. The local
diagnostics are not committed. Release/Debug and host-load differences prevent
treating the process samples as a measured performance improvement percentage.

#### macOS 1.9.2 authorization and acceptance follow-up 2026-10-23

The user authorized uploading **macOS 1.9.2**, replacing the existing macOS
**1.9.1** review submission with it, and releasing automatically after Apple
approval. This retains the already allocated 1.9.2 patch version; it allocates
no new version and includes neither iOS submission nor npm publication.
Authorization is recorded separately from delivery: **no 1.9.2 upload or
submission had occurred at this checkpoint**.

The **09:27 KST** [ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39878219953)
still reported macOS **1.9.1 IN_REVIEW**, with build **8601 VALID**. The portal's
review details showed the October 14 submission still in review and displayed
no reviewer message. The existing review had not yet been replaced.

The follow-up at **2026-10-23T00:38:08Z** captured numeric Claude usage directly
from the Swift owner, PID **99417**, on port **9120**. A health → usage → health
probe matched the test session at both ends, reported the same fresh, live
status-line snapshot, and recorded **5-hour usage 33%** and **7-day usage 9%**.
This closes the numeric-receipt gap above. The earlier receipt contained only
health metadata; its missing numeric fields did not establish an upstream
omission. Dashboard gauge rendering remains unverified: Claude was unchecked
in the user's existing **Displayed providers** selection. The user asked about
the status-line integration's terms; the display preference remains unchanged.
That hidden row is consistent with the
saved display preference, not evidence of a quota-ingestion failure.

After Node stopped, the same Swift app automatically moved from fallback port
9121 to 9120 in approximately **142 seconds**, including the existing
**120-second bind cooldown**. This is eventual recovery, not seamless handover;
the earlier four-second module-teardown timeout remains a separate caveat.
The runtime pairing-token comparison matched between Node and Swift, without
publishing the token or its fingerprint. A read-only follow-up at
**2026-10-23T00:46:33Z** also verified that the Node and sandboxed Swift
`auth-token` files, normalized according to their production readers, matched
each other, the pre-handover runtime value and the restored Node owner's value.
Neither process used a data-directory override. This closes the disk continuity
gap for that handover; cold launch, reboot, sleep/wake and other credential
stores remain outside this measurement. The sanitized receipt is
`diagnostics/release597-candidate-5c87f1a5/credential-store-continuity.json`.

The earlier 30-second accessibility timeouts still have no established cause.
Later automated operations with the same app PID while connected to Node
completed in **2–6 seconds**; those are tool-operation durations, not measured
UI input latency or proof that the intermittent issue is resolved. Physical
deck-button and sleep/wake checks were **skipped** because the user could not
perform those actions at the time. They remain unverified, not passed or
waived, and release authorization does not change that evidence status.

The sanitized numeric receipt is
`diagnostics/release597-candidate-5c87f1a5/swift-numeric-usage-followup-matched.json`.
The existing source, archive and signed-derivative checks remain applicable;
this follow-up adds runtime observations and authorization without changing
the candidate's executable source.

#### macOS 1.9.2 delivery 2026-10-23

**Historical 9201 submission, superseded by the accuracy reassessment below:** at **10:13 KST**, the portal confirmed
**macOS 1.9.2 / 9201 Waiting for Review**, submission
`f8ec7cb8-636e-4c1c-8026-f67a8fe4c582`. The previous macOS 1.9.1 / 8601
submission was withdrawn after 9201 had become **VALID**. English, Korean and
Japanese What's New and the macOS review Notes were saved and read back after
a page reload, exactly matching their copy-ready source blocks. Automatic
release after approval, immediate availability to all users and existing
ratings were retained. iOS 1.9.1 remains public; no iOS, npm, firmware or plugin
delivery was performed. Apple has not provided a reason for the old review's
delay in the observed portal; the replacement does not establish a faster
review schedule.

The [post-submission ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39882876721)
at **10:14:52 KST** independently confirmed version 1.9.2
`WAITING_FOR_REVIEW` / `AFTER_APPROVAL`, the new submission's timestamp
**10:13:16.561 KST**, and build 9201 `VALID`. This readback lists versions and
builds separately; the submitted version's attachment to 9201 was verified in
the portal. Public macOS remains 1.9.0 and public iOS remains 1.9.1.

The macOS-only [upload run](https://github.com/puritysb/AgentDeck/actions/runs/39879934528)
archived source `6d1b3238be656b49c45c8c8823f9c59ae3cfa4f0` and succeeded.
Artifact `apple-macos-1.9.2-92-1` matched GitHub's downloaded ZIP digest. Package
and app signatures, both architectures' strict checks, sandbox/entitlements,
the final App Store archive gate and Dot exclusion passed. The
[pre-submission ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39881726973)
confirmed build `db8a35ec-9f44-4df5-861b-361bb24bf79d` as **VALID**; upload was
recorded at **01:01:32 UTC**. No Apple tag or GitHub Release was created for
this single-platform delivery.

The retained Store package SHA-256 is
`3b4a230eb9321daea4f98dd96a595cc1d5939ecfe6667618af36032cf860283d`;
the GitHub artifact ZIP SHA-256 is
`d33419c17b27d5d26d5d593b1cb0fa7ef89d565a306966709f471dc03c636dee`.

Executable source/build inputs match the full-verified `5c87f1a5` candidate,
but **9101 and 9201 are not identical binaries**. Eighteen of 21 regular
non-signing files are byte-identical; the remaining changes are the build
number and equivalent AppIntents JSON serialization. The only function whose
length changed on either architecture is `ApmeStore.getSampleDict(_:)`
(arm64 +16 bytes, x86_64 +48 bytes). Its compiled register/branch layout differs;
whole-program semantic equivalence was not proven. Matching source and toolchain
are consistent with compiler layout variation, not proof of its precise cause.

For separate **9201** runtime evidence, a Development-signed copy retained
the Store artifact's entitlements and passed the signing-only byte-equivalence
check on both architectures. Installed at `/Applications/AgentDeck.app`, it
passed cold Shortcuts **List Waiting Sessions + Count** in **3.56 seconds**,
returning **0** and starting app PID **23875** while Node owner **69242** stayed
on 9120. Dashboard, Settings, its Dashboard pane and return to the dashboard
also completed. Display preferences were preserved. This is additional smoke
coverage of 9201, not a rerun of every 9101 acceptance case. Physical buttons,
sleep/wake and the unexplained intermittent UI-access timeout remain recorded
limitations.

Retained local evidence: `diagnostics/release597-delivery-9201/` contains
artifact/ASC validation, binary analysis and the submission screenshot;
`diagnostics/release597-delivery-9201-runtime/` contains the derivative comparison,
installation, cold-Shortcuts and UI smoke receipts, plus the previous 9101 backup.

#### macOS 1.9.2 Claude accuracy reassessment 2026-10-23

The owner requested an accuracy decision before release, recalling why Claude
usage had previously been hidden. The September 13 decision removed stale
quota instead of showing it with a stale badge and preserved an explicit
Claude provider-hide preference; it did not remove Claude session observation.
The October 16 status-line relay and October 18 cross-source precision repair
are real improvements over `apple-v1.9.1`, but a received **33% / 9%** snapshot
proves delivery, not current-account accuracy. The preceding submission's
acceptance must not be read as proof of the stronger claim.

**Decision: do not publish status-line documents as standalone Swift account
quota.** Keep receipt diagnostics and Claude sessions, prompts, timelines and
approval controls. A status-line POST must not update account percentages,
resets, fetch timestamps, billing classification or subscription metadata, and
must not claim a live account source. Valid existing external-daemon relay data
is separate; this change does not certify or modify Node's OAuth policy.
The user's display preference remains unchanged.

This is a correction to the existing 1.9 promise, not a new feature milestone.
Record the version decision before the replacement upload:

| Target / routes | Last verified public | Uploaded / reserved | Proposed | Class and previous → new behavior | Applicability |
| --- | --- | --- | --- | --- | --- |
| Apple / macOS | 1.9.0 | 1.9.2 / 9201, submission withdrawn | 1.9.2, new CI build above 9201 | Same unreleased version: stop promoting unverified status-line receipts into current account quota | macOS-only replacement; full verification and signed archive required |
| iOS, npm, Android, firmware and deck plugins | Existing delivery identities | Unchanged | No publication | No unrelated channel delivery or new direct OAuth access | Existing session observation and external-daemon paths retained |

The read-only audit executed the production TypeScript rules from `a4b4fc29`
with synthetic inputs; it did not use an account, change user settings or
inject values into the shared daemon. Seven cases are retained with source
hashes under `diagnostics/release597-claude-accuracy-20261023/`:

- An identical remembered idle document is rejected, as intended.
- Removing an expired 5h window while keeping the unchanged weekly value and
  API/token counters can renew the weekly reading's timestamp.
- Lowering context/API counters with unchanged quota can be accepted as a
  fresh reading although rebaselining is not a quota observation.
- A first-seen or delayed document containing 20-minute-old quota and future
  resets can be marked fresh on receipt. The payload has no source observation
  timestamp with which to distinguish it from a new response.
- Different sessions cannot be bound to the same account from this payload;
  rejecting a lower same-window reading is not an account-identity check.
- After the last window disappears, parsing returns no reading and leaves the
  prior cache. The producer's reset adjustment can then synthesize **0%** from
  an **80%** cached reading without any new quota observation. High percentages
  have a separate five-minute sticky interval; this is not a claim that every
  reading remains visible for the entire ten-minute cache bound.

The [official status-line contract](https://code.claude.com/docs/en/statusline#available-data)
documents percentages and reset times, but no quota observation timestamp or
account identifier. It also runs on resume, compaction, timer and expiry events;
receipt is therefore not itself an API observation. These are information and
presentation limits, not a claim that Anthropic's reported percentages are
incorrect.

Alternatives considered: shortening the TTL or strengthening counter heuristics
still cannot identify an old first document or its account; presenting a
session-scoped last report with explicit unknown age/account is a different UI
and wire contract; a supported account-bound, timestamped source could support
the original account-gauge promise. The release uses omission until that
contract is established. Reintroduction must prove restart/resume/eviction,
expiry-only updates, account separation, no inferred zero after reset and
explicit retirement across state, WebSocket and device snapshots. It also
needs a source-to-display comparison distinct from mere receipt success.

**9201 withdrawal confirmed:** the portal showed macOS 1.9.2 as Developer
Rejected and its 10:13 submission as removed. The independent
[ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39886718986)
at **10:55:45 KST** confirmed `DEVELOPER_REJECTED`; 9201 remains a valid uploaded
artifact, but is no longer under review. The replacement must use a later build.

Replacement delivery and exact-build validation follow below. The earlier
physical-button/sleep-wake gaps and intermittent UI-access timeouts remain
unverified; this correction does not change their status.

#### macOS 1.9.2 replacement delivery 2026-10-23

The correction follows merged [PR #597](https://github.com/puritysb/AgentDeck/pull/597)
in [PR #598](https://github.com/puritysb/AgentDeck/pull/598). Executable source is
`7e3d3033c5966a31c973e17274cecc7096af1dd1`. The clean-tree
[full verification receipt](verification/receipts/2026-10-23-7e3d303.json)
passed all **25 automated gates in 21 min 56 s**. It was committed before upload;
the remote delivery ref remained fixed to that verified source. Coverage tests
passed **6,805** with 17 skips, daemon E2E **29**, macOS XCTest **1,328**
with 4 skips, and optimized DotPreview XCTest **1,342** with 9 skips. The new
ASC preparation/submission mock suite passed 28 tests, and independent review
found no remaining actionable issue. Source CI passed 13 checks; the unrelated
TTGO PR check was skipped. The local full tier also compiled TTGO.

The [macOS-only release run 39892713289](https://github.com/puritysb/AgentDeck/actions/runs/39892713289)
archived with Xcode 26.3 and uploaded successfully at **12:15:06 KST**. The
downloaded package's Info.plist confirms **1.9.2 / 9301**, bundle
`bound.serendipity.agent.deck`, and `AgentDeckDotSupport=excluded`. Its strict
code-signature check confirms **Apple Distribution: Serendipity Bound
(QF36NDHYHD)**; the installer is signed by **3rd Party Mac Developer Installer**
for the same team. Both CI and the downloaded Store app passed
`verify-appstore-archive.sh`, including the Dot exclusion check.

The package SHA-256 is
`f71d5424841abce42306d2bff67ef5bf42211fbb748251cbdbae4abe9e06f01d`;
the retained artifact ZIP digest is
`64f2a669a7c6df9472e5abfd7b8d50727fdc941e0a62117e6e8f655737393346`.
Artifact name: `apple-macos-1.9.2-93-1`, ID `12476230832`. Local package, signatures,
verifier output and delivery logs are retained under
`diagnostics/release598-delivery-39892713289/`.

**Delivery state: submitted, Waiting for Review; automatic release after
approval.** The [preparation run](https://github.com/puritysb/AgentDeck/actions/runs/39894326306)
confirmed 9301 as `VALID`, attached the exact build and read back the repository
copy at **12:19:05 KST**. The
[submission run](https://github.com/puritysb/AgentDeck/actions/runs/39894729567)
succeeded, and the independent
[ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39894803126)
confirmed macOS 1.9.2 and submission
`5e08427d-e1dc-4657-933e-609e9e6cbf1f` as `WAITING_FOR_REVIEW`, with Apple
`submittedDate` **2026-10-23T03:23:33.303Z (12:23:33 KST)** and
`releaseType=AFTER_APPROVAL`. Build
`c39ded43-0bd9-4868-9a2e-15485a34ea52` is 9301, `VALID`, not expired and belongs
to macOS 1.9.2. Public macOS remains 1.9.0 and iOS remains 1.9.1. No Apple tag,
iOS upload, npm publication, firmware or deck-plugin publication was performed.

The exact repository submission copy has SHA-256
`2ba1f4c4bcf35a0ee95db7ed3d46b608e458ba553a8490490213a24a81f971b3`
over the API helper's `{whatsNew, notes}` JSON. EN/KO/JA What's New lengths are
1,121 / 637 / 583 characters, and the macOS reviewer field is 3,908 characters.
Both preparation and submission read these fields, the exact attached 9301
build and `AFTER_APPROVAL` back successfully. The delivery logs and JSON receipts
are retained beside the downloaded package.

This candidate's `device-deploy` and `swift-codex-live` manual gates remain
unattested; ESP32 Robot was skipped because there is no firmware delivery.
Windows runtime was skipped locally and passed in source CI on Node 22/24/26.
Physical deck input and sleep/wake remain unverified, and intermittent AX
timeouts remain unexplained. Earlier 9101/9201 runtime receipts keep their
original build scope; the new quota policy is covered by actual loopback HTTP
handler tests, not a claim of new physical-device acceptance.

### 2026-10-14 iDotMatrix readability correction

Version decision recorded before manifest edits. App Store Connect's app list
still shows iOS and macOS 1.9.1 **Waiting for Review** on October 14 KST. This
repairs the existing device display contract; it allocates no new milestone.

| Target / routes | Last verified public | Uploaded / reserved | Proposed | Class and previous → new behavior | Applicability |
| --- | --- | --- | --- | --- | --- |
| npm / four public packages | 1.9.1 | 1.9.1 | 1.9.2 | Patch: replace the four-row matrix summary with a permanent creature and readable live status/count | Node daemon's iDotMatrix renderer |
| Apple / macOS | 1.9.0 | 1.9.1 / 8501, Waiting for Review | 1.9.1, new CI build above 8501 | Same unreleased version: replace the pending macOS build with the matching native renderer | macOS-only workflow dispatch; recheck public/build floor before upload |
| Apple / iOS, Android, ESP32, deck plugins | Existing delivery identities | Unchanged | Unchanged | No executable device-display change on these targets | Preserve the iOS review submission; no unrelated tags |

Release remains conditional on Node/Swift pixel and state parity, the full
verification tier, real iDotMatrix transport and optical acceptance, packaged
three-mode daemon acceptance, and the macOS Release archive gate.

Delivery readback, October 14 KST ([tracking issue #535](https://github.com/puritysb/AgentDeck/issues/535)):

- **npm 1.9.2 is public**: all four registry versions and `latest` tags read back
  as 1.9.2; [release run](https://github.com/puritysb/AgentDeck/actions/runs/38444911796)
  succeeded at exact merge `a10ee4ab`. Published runtime files match the accepted
  tarballs byte-for-byte; package JSON ordering and npm/pnpm license-file packing differ.
- **macOS 1.9.1 / 8601 submitted; Waiting for Review**, observed October 14
  at 03:26 KST. The [macOS-only run](https://github.com/puritysb/AgentDeck/actions/runs/38443024001)
  passed archive, export, final Store/Dot artifact checks and upload. The pending
  macOS 8501 submission was withdrawn and replaced with 8601; review notes and
  English release notes now describe the creature/status correction. Submission
  `97f6a9c3-39ba-4d6d-9bb2-404220fa1c5d` contains only macOS 1.9.1/8601. Automatic
  release after approval remains selected; **not yet public**. iOS 1.9.1/8501
  remains in its existing Waiting for Review submission.
- **Physical acceptance passed**: actual iDotMatrix displayed production-renderer
  WORK/JOBS/WAIT/ERR/CI/IDLE frames. The owner confirmed readable creatures/counts
  and distinct states. The sequence used an isolated fixture, without inserting
  synthetic sessions into the production timeline.
- The [full receipt](verification/receipts/2026-10-13-fa7874d.json) passed on clean
  `fa7874d`, whose complete tree matches merge `a10ee4ab`. All PR CI passed,
  including Windows Node 22/24/26. Real installed CLI-only and Swift-only Codex
  turns, coexistence and both handover directions retained activity history and
  resumed BLE output. Swift canonical recovery took 136 seconds; no recovery-speed
  improvement is claimed. The original Swift preview probe sampled Pixoo's 64×64
  endpoint, so native successful-upload telemetry and pixel parity supplied the
  corrected iDotMatrix evidence.
- Local main was fast-forwarded and built, retaining the unrelated Timebox mute
  workaround. The persistent CLI link now runs Node build `e8b20896c730` on 9120;
  iDotMatrix reports connected, has a frame and no error. A final handover attempt
  encountered a lingering closed socket; a supported daemon stop/start with the
  installed app closed recovered, and the app was reopened. No firmware reflash
  or unrelated channel upload was performed.

### 2026-10-13 remaining release decision

Checked before changing manifests: [ASC status run](https://github.com/puritysb/AgentDeck/actions/runs/38322073839),
npm registry, GitHub release tags, Maker Console Versions and Ulanzi published/review records.
No new product milestone is allocated. Android 1.10.0 / 27 remains immutable.
The subsequent dashboard-inspection repair is Android 1.10.1 / 28: Play's bundle
list was checked on 2026-10-13 and its latest uploaded code was 27. This fixes the
existing selection/filter contract rather than introducing a new minor milestone.

| Target / routes | Last verified public | Uploaded / reserved | Proposed | Class and previous → new behavior | Applicability |
| --- | --- | --- | --- | --- | --- |
| Android / Play + GitHub | 1.10.0 / 27 | 27 is the latest uploaded bundle | 1.10.1 / 28 | Patch: isolate dashboard history selection, restore Codex member filtering and add the missing native 3D tap route | Existing dashboard interaction; retain delivered 1.10.0 identity |
| Apple / iOS + macOS | 1.9.0 on both platforms | 1.9.0 / 7901; no 1.10 upload | 1.9.1; CI build above 7901 | Patch: repair setup/connection flows, preserve partial APME costs, complete background display counts and isolate dashboard history selection | Existing dashboard and device behavior; Dot remains excluded |
| npm / four public packages | 1.9.0 | 1.9.0 | 1.9.1 | Patch: complete existing background-work propagation and live matrix counts | Existing daemon/device contract |
| ESP32 / firmware assets | 1.9.0 | esp32-v1.9.0 | 1.9.1 + source build identity | Patch: complete LCD/e-ink background indicators and replace TC001 window labels with reset countdowns | Existing shipping boards; panel-appropriate presentation |
| Stream Deck / GitHub + Marketplace | 1.8 (package 1.8.0) | 1.8 published; no newer row | 1.8.1 (manifest 1.8.1.0) | Patch: retain background counts across partial updates and complete session-key rendering | Existing keys/encoders; no new device capability |
| Ulanzi / GitHub + Marketplace | 1.6.0 Marketplace; 1.8.0 GitHub | 1.8.0 under review | 1.8.1 | Patch: complete background state rendering and expire stale Dot state | Existing D200H/D200X keypad behavior; no Dial support |

Delivery update, 2026-10-13 (PR #526 at `0acb96c4`; handover repair #527 at `88e31aa0`):

- Apple iOS/macOS **1.9.1 / 8501 submitted; Waiting for Review**, observed in
  App Store Connect on October 13 at 22:02 / 22:10 KST. Both signed archive/export
  checks and uploads passed ([run 38399345348](https://github.com/puritysb/AgentDeck/actions/runs/38399345348)).
  Native iPhone/iPad XCUITest exposed timeline rows intercepting the clear button;
  [#529](https://github.com/puritysb/AgentDeck/pull/529) fixes the hit bounds and
  adds the standalone acceptance runner. Both devices passed select, replace and
  clear after the fix. The earlier macOS 8401 submission was withdrawn; 8501
  supersedes it without changing the marketing version. Full verification passed
  ([receipt](verification/receipts/2026-10-13-f517fcb.json)). Submission IDs:
  iOS `4d92fb05-f234-42ef-affc-709a99afe436`, macOS
  `2c7e560d-3d42-49b5-be3d-caaa4e1603ba`. Both auto-release after approval;
  neither is confirmed live. Local deployment of merged `d0e9f06d` also passed.
- Android **1.10.1 / 28 submitted to production Play; in review**, with managed
  publishing off and a full rollout to the existing 178 countries after approval.
  The Play-signed Lenovo build passed native 3D Codex/OpenClaw selection and clear;
  the Mac's independent filter remained unchanged. The
  [GitHub APK](https://github.com/puritysb/AgentDeck/releases/tag/android-v1.10.1)
  is public and its downloaded SHA-256 matches the published artifact.
- Stream Deck **1.8.1 is public on GitHub and Pending review in Maker Console**;
  auto-publish is off for DRM encoder acceptance. The submitted CI package SHA-256
  is `a90a870b8ed6f0b6c991515355ac055b30885c96315484f751df46e533c75a9e`.
- Ulanzi **1.8.1 is public on GitHub and under Marketplace review**, replacing the
  pending 1.8.0. All seven listing locales were restored after ZIP upload;
  unsupported Dial/AU05 remain unchecked. The installed Studio process was
  restarted and verified against bundle SHA-256
  `4f4bdca407965ad9d1ef6c7e497c08469c075f9b699d66d74c9edeb79cd8bb55`.
- npm **1.9.1 is public**, with all four exact versions and `latest` tags read
  back after [release run 38384949327](https://github.com/puritysb/AgentDeck/actions/runs/38384949327).
  Registry integrity checks pass for all four tarballs; all 320 runtime JS files
  match the verified candidate. The setup registry README is nonempty.
  Installed-package acceptance exposed missing timeline handover in both
  directions; #527 fixes it. Real CLI-only and Swift-only turns reached Mac and
  Lenovo, both histories survived takeover, and Swift recovered port 9120 in
  138.772 seconds. Dashboard readiness now precedes device discovery.
  The persistent main CLI link is restored, and automatic local deployment of
  `88e31aa0` passed with daemon build `b9bb2770bf62` and verified Stream Deck runtime.
- ESP32 **1.9.1 is public at `0acb96c4`**, with 12 boards and 62 release assets
  ([run 38379792242](https://github.com/puritysb/AgentDeck/actions/runs/38379792242)).
  All 60 binary sizes and SHA-256 hashes match the public manifest/checksums.
  A later TC001 report shows an almost fully lit cyan/white panel despite fresh
  serial telemetry and a running display loop. A target-only reset reinitialized
  the LED matrix, but the user confirmed the all-on output persisted, including
  after installing the official CI image. A comparison build with FastLED 3.7.0
  restored readable glyphs (user-confirmed); the 3.10.7 driver selected by the
  floating dependency is implicated, though its precise defect is not isolated.
  **[ESP32 1.9.2 is public](https://github.com/puritysb/AgentDeck/releases/tag/esp32-v1.9.2)**
  at `c0f0c5e4`, with the exact driver pin, frame diagnostics and readable reset
  countdowns. [Release run 38422996543](https://github.com/puritysb/AgentDeck/actions/runs/38422996543)
  built all 12 boards; all 60 binary sizes and SHA-256 hashes in the 62 public
  assets match the manifest and checksums.
  The release decision remains a patch from public 1.9.1: it repairs existing
  TC001 output and countdown usability, with no new compatibility milestone.
  The countdown retains its window label, removes `R` and scrolling, and holds
  each time reading for four seconds. Other channels do not change version.
  The 1.9.2 candidate from `e53ab697` passed OTA and fresh boot
  telemetry checks. The user confirmed that time is readable and the center button
  holds the reading for at least 15 seconds and resumes cycling normally.
  The candidate SHA-256 is
  `1ac67eef00e965357749f250632b9388171f564dc936f04007d0c1fc7c2f12b7`.
  TC001 now runs the official CI image from `c0f0c5e4`, SHA-256
  `de70afe9f4861ed7125b53411d786beeed909e68f928d846c53c76940d1dda9c`,
  identical to the published application binary. Post-OTA readback confirms
  1.9.2, fresh data and 691 seconds of uptime; frame diagnostics report
  FastLED 3.7.0 and changing partial pixel counts. Physical optical acceptance
  belongs to the source-equivalent candidate, not a second visual check of CI.
  NM serial and T-Embed WiFi readbacks remain at 1.9.1; this patch does not
  change their display behavior.
  The [full-tier receipt](verification/receipts/2026-10-13-e53ab69.json)
  preserves one local TTGO framework-resolution failure; all other automated
  gates passed. pioarduino's cleanup removed the Arduino 3 package installed
  under a version-suffixed directory alongside Arduino 2. Restoring Arduino 3
  to the base package path fixed the build, and the
  [same-source TTGO retry](verification/receipts/2026-10-13-e53ab69-ttgo-retry.json)
  passed in 64 seconds. The original failed receipt is not relabeled as a pass.
  A subsequent [complete clean full-tier run](verification/receipts/2026-10-13-f47e4e3.json)
  passed in 16m51s at `f47e4e39`, whose tree matches release merge `c0f0c5e4`.
  PR #531's complete CI matrix, including TTGO, also passes. Broad lab gates in
  the receipts remain unattested; the TC001 optical acceptance above is separate.

The [clean final full-tier receipt](verification/receipts/2026-10-13-cc0d21a.json)
passes in 14m11s and covers the bidirectional handover candidate; its tree matches
merge `88e31aa0`. Windows Node 22/24/26 and all Apple CI configurations pass. The
first Windows 26 hook check exceeded 10 seconds; the same-commit retry passed.
The earlier full tier at `d98ee6e` passed before PR #526 and does not attest the
later fix. Automated verification does not establish physical optical acceptance
or store publication.

### October 2026 correction

Android 1.10.0 has already been published to GitHub and internal Play and
submitted for production. Its main purpose was completing and polishing the
1.9 experience, so **1.9.1 would have been the appropriate classification**.
Keep the delivered 1.10.0 identity; the next fix-only Android release is 1.10.1,
not 1.11.0. The current unshipped Apple/npm/ESP32 1.10.0 and deck-plugin 1.9.0
manifest values must be classified against each channel's actual delivered
scope before their next upload/tag. Do not mechanically copy Android's number
or publish those candidates just to align the fleet. New substantial features
will receive a shared named minor milestone under the rules above.

Three portal facts worth keeping from the recent Android delivery:

- **Android developer verification covers apps you ship OUTSIDE Play too.** The Play release was blocked by "이 출시를 진행하려면 모든 키를 등록하여…" even though the Play app-signing key was registered. The missing key was the **upload key** (`10:60:3A:F8…`), which is what `scripts/build-android-release.sh` signs the GitHub APK with. Registering it cleared the error immediately. Diagnose by comparing the fingerprints on the app-signing page against the registered list — a package showing `등록됨` is not proof that every key it ships under is there. Deleting an unrelated stale package entry does **not** help; that was tried first and changed nothing.
- **Saving a Play release does NOT submit it.** With managed publishing disabled, the release still lands as `아직 검토를 위해 전송되지 않음` on the track's 출시 tab, and the publishing overview reads `변경사항이 아직 검토를 위해 제출되지 않음` with a `검토를 위해 변경사항 N개 제출` button that must be pressed. The track summary says `최신 출시 버전: 12 (1.0.10)` either way, so that line cannot distinguish saved from submitted — read the per-release status, and confirm the summary flips to `출시 버전 12 (1.0.10) 검토 중`. Checking the publishing overview immediately after saving is also unreliable: it reported no pending changes while the save was still settling.
- **Play's release-notes field silently drops every language but the first on each save.** All three (`en-US`, `ko-KR`, `ja-JP`) must be re-pasted immediately before the final save, and the "N개의 언어로 출시 노트 제공됨" counter is the only confirmation that they took.

Run `pnpm verify-version` before every build or release. CI rejects a compatibility-major split or a target-internal mismatch. Release CI additionally requires a channel tag's full `X.Y.Z` to equal that target's own declared version; it does not compare the tag's minor or patch with root `VERSION`.

## 1.8.0 preparation evidence — CI waits and outstanding acceptance

Preparation branch: `codex/release-ci-wait`, based on `b6fa21bf` (2026-10-05).
The six channel manifests and prepared changelog entry target backward-compatible
1.8.0; the root compatibility-major anchor remains 1.0.2. These historical preparation receipts do not prove publication.
The owner authorized distribution on 2026-10-06 after #460 merged as
`4168e57239b825c101c61b337c8602a8e3b748ec`; every 1.8.0 channel tag targets
that commit unless the channel-specific delivery readback records a follow-up. Current channel delivery is recorded in the
[delivery readback](#delivery-readback-2026-10-06).

The owner explicitly waived iPhone reinstall verification and physical deck
operation on 2026-10-06. Deck acceptance for this candidate uses code tests and
simulator scenarios; these waivers are not claims that hardware was tested.
The final deck acceptance uses production controllers and loopback WebSocket
peers on Classic (15 keys), XL (32), SD+ keypad (8) and D200H (14). Eight new
integration cases plus existing timeout/correlation tests pass (199 focused
checks); twenty production-renderer frames were inspected. Catalog paging,
stale-target refusals, explicit-default retry, BACK/late replies and observed
NOW/readout updates are covered. This is headless controller simulation, not an
official host/device simulator. The final full suite passes 5,423 tests (8 skipped),
with build/typecheck and protocol/token drift checks passing. Test-only additions
do not change the installed executable inputs.

| Work | Prepared 1.8.0 scope | Separate or external acceptance |
| --- | --- | --- |
| [#463](https://github.com/puritysb/AgentDeck/issues/463) deck settings | #464–#466: per-session model/effort/mode, OpenClaw setting pickers and observed NOW cards, with final-review corrections | Integrated in #460 with target binding, strict validation, correlated replies, bounded waits and visible errors; OpenCode steering remains separate; the owner accepts code/simulator verification instead of physical deck operation for 1.8.0 (2026-10-06) |
| [#433](https://github.com/puritysb/AgentDeck/issues/433) CI waits | Claude/Codex/OpenCode/Hermes lifecycle, explicit clearing, bounded Node evidence/counts, session-bound GitHub companion orbit/result cues, readable Canvas/native cues, firmware activity, foreground APME accounting | Physical fleet/phone acceptance remains distinct from source and fixture tests; unknown evidence never claims a provider verdict |
| [#449](https://github.com/puritysb/AgentDeck/issues/449) delivery | #451, #452, #459 plus clean installed-tarball acceptance, versioned plugin packages and unsigned Android artifacts | Distribution signing, upload, store review/publication and DRM-processed encoder acceptance are outside this preparation |
| [#423](https://github.com/puritysb/AgentDeck/issues/423) Hermes umbrella | Observer-only support retained; pinned upstream CLI callbacks and real read-only GitHub watcher captured | Remains open while child acceptance is incomplete |
| [#425](https://github.com/puritysb/AgentDeck/issues/425) Hermes surfaces | Actual macOS 3D, Lenovo Canvas/Filament CI rendering, iPad native rendering, crowded-profile and package tests | iPhone 14 Pro Max passed the prior appearance build; latest-candidate reinstall verification is explicitly waived by the owner (2026-10-06); physical matrix/firmware optical acceptance is not inferred from compiled images |
| [#426](https://github.com/puritysb/AgentDeck/issues/426) Hermes lifecycle | Pinned CLI tool/Stop/finalization, private CI intent, independent sessions and Swift model attribution | A test-only messaging Gateway channel and permission to send test messages are still needed for real `/new`/reset capture |
| [#428](https://github.com/puritysb/AgentDeck/issues/428) Hermes model | Existing renderer retained without claiming visual approval; no replacement asset is bundled | Replacement face/rig/export and owner visual acceptance remain a separate artwork task |
| [#273](https://github.com/puritysb/AgentDeck/issues/273) managed replacement | All managed contracts retained; no PTY removal in 1.8.0 | Remote relay/two-machine and terminal-only replacement gates apply to future removal work |
| [#272](https://github.com/puritysb/AgentDeck/issues/272) e-ink | Existing readable CI activity retained | Repaint/optical measurements, audio hardware and Swift pull-path decisions remain research; no redesign is claimed |

Candidate checks include
`pnpm test:packaged --soak-seconds 60 --keep-artifacts --report diagnostics/release-180/packaged-daemon.json`. It packs all four npm
packages, installs them outside the workspace and proves native bindings,
installed hooks, failed-to-repaired CI evidence, twelve independent conversations,
compact device frames, reconnects, soak health and restart persistence. Its GitHub
responses are fixtures; the separate pinned Hermes CLI receipt uses a real `gh`
watch against completed PR CI, with a deterministic local model provider.
Neither receipt proves a messaging-platform Gateway session. The installed 1.8.0
CLI also passed Swift-to-Node takeover, Node-only operation, app relaunch as a
Node client and automatic Swift recovery on an isolated port, with production
listeners unchanged.

Native QA found and fixed canceled asset loads being shown as permanent failure,
macOS selectable Timeline text flipping over the Metal scene, stale sibling
frames overriding permission priority, and missing Hermes model attribution in
Swift runs/turns/tasks. Accepted CI timeline annotations now broadcast live,
while deduplicated rows stay suppressed. Explicit QA data directories no longer import the real
daemon registry or credentials. CLI lifecycle commands also verify installed
service data scope before controlling launchd/systemd/Scheduled Task units. Device QA uses development execution only; it
is not distribution signing or App Store sandbox acceptance. The superseded
station candidate compiled all twelve firmware targets and packaged 62 assets.
Its IPS10 image had 68,544 bytes of app-partition headroom; that receipt is
superseded. The final appearance/orbit candidate passed all twelve board builds
and packaged 62 files. Six targets were rebuilt for the TTGO memo change; actual
compiler dependencies prove the six retained outputs had unchanged inputs.
All merged headers, artifact hashes and partition bounds passed. The final padded
IPS10 application uses 6,225,408 of 6,291,456 bytes, leaving 66,048 bytes (98.95%
used). Per-board source stamps and compiler-input receipts retain this distinction.

The current appearance pass distinguishes Claude’s black eyes, OpenClaw’s black
eyes and original teal pupils, Codex’s filled white prompt and OpenCode’s actual central
opening. It covers both 2D and 3D rendering, including generated device glyphs
and canonical terminal cells. Very small LED/terminal samples can average away
fine details; terminal hues require true-color support.
The prior candidate `41803e5c` passed all ten GitHub checks, 5,363 Vitest tests,
473 Android tests and 82 focused Swift tests. The integrated #463 stack and final
Ulanzi pagination correction are now executable candidate `9d0ccf2c` (all ten
GitHub checks pass): build and
typecheck pass, with 5,415 Vitest tests (8 skipped), 14 real-daemon E2E tests and
16 focused Swift tests. Protocol, generated settings rules, tokens and design
lint remain in sync. Android and ESP32 tracked sources and all 225 measured
firmware compiler inputs are unchanged, so their prior artifact receipts remain
applicable. Fresh macOS/iOS archives pass invariant checks; four clean-installed npm
tarballs pass all ten acceptance checks and a 60-second soak. Affected runtime
installations are recorded separately below.
Archive invariant checks use local verification signatures only; no distribution
signing or store delivery is part of this preparation.

The final fixes include #462/#461 Timeline grouping and Android recency/selection,
natural Android HUD leading, resolved npm dependency build identity, and bounded
Codex subagent filtering in Node and Swift. Re-running the previously misclassified
child did not recreate the phantom project. These are candidate/runtime receipts,
not public deployment evidence.

TTGO's CI memo preserves ten owners in 160 bytes rather than 240, fixing the
48-byte static DRAM overflow. The linked image has only 32 bytes of static
region slack; that is not runtime heap headroom. The installed board observed
69–72 KB internal free heap and a 37 KB largest block over 63 seconds without
reboot. Longer performance and physical panel/touch acceptance remain separate.

The local delivery inventory is `dist/RELEASE-1.8.0-PREFLIGHT.txt`; the matching
hash manifest is `dist/RELEASE-1.8.0-ARTIFACTS.json`. It identifies 75 current
artifact records, including 62 firmware files and both current archive trees.
Use `apple-1.8.0-pr463-final/` for Apple source verification; the preserved
`apple-1.8.0-preflight/` archives are superseded.

Previously built archives/packages are superseded wherever their inputs change.
The deployment audit separately records source changes, package contents and
installed/runtime identity for ESP32, Stream Deck and D200H; compilation alone
does not update a connected device.

The completed local deployment audit on 2026-10-06 records the following.
These are local test-fleet installations, not public release versions:

| Target | Verified candidate installation | Remaining boundary |
| --- | --- | --- |
| Node daemon | Four fresh 1.8.0 npm packages; restarted runtime content identity `f698eb52c5e1`; real target-bound catalog query succeeds without broadcasting to other clients | No npm publication or release tag |
| Apple | Fresh #463 macOS 1.8.0/build 5 and iPad Air M2 app installed/launched; both new Release archives pass invariant checks | iPhone 14 Pro Max retains the prior 1.8.0 candidate; the owner waived latest-candidate reinstall verification on 2026-10-06, so it is not a release-preparation blocker. Distribution signing/store delivery excluded |
| Android | Lenovo and Crema 1.8.0/code 25 installed in place with final Timeline/typography fixes | Pantone unavailable; Play upload excluded |
| ESP32 | All eleven connected ESP32/TC001 boards updated; twelve-target artifacts prepared | C6 unavailable; final 225 firmware inputs unchanged, so later fixes need no reflash |
| Stream Deck | 1.8.0.0 rebuilt with #463, installed and restarted; loaded runtime hash matches validated package | Physical button-operation acceptance is waived in favor of code/simulator checks; DRM-processed artifact review remains a later marketplace step |
| D200H | Ulanzi 1.8.0 rebuilt with #463 and later-page refusal fix; WASM/fonts validated, installed and restarted | Fresh process launches matching installed bytes; no in-process hash attestation. Code/simulator acceptance replaces physical deck operation for this release; long-term hardware-link behavior remains unmeasured |

A retained Stream Deck host preview showed an old extra Codex row even though
the live daemon roster contained four expected rows. Restarting the host cleared
that image and restored matching live usage values; no source regression was
confirmed.

User data and device preferences were preserved. Five USB firmware updates also
verified identical NVS before and after installation. The local receipts are
kept under `diagnostics/release-463-integration/`, `diagnostics/pr463-integration/`,
`diagnostics/pr462-fix/` and `diagnostics/release-180/`; private captures
and credentials are not public release media.

D200H uses the Studio plugin; TC001 uses ESP32 firmware. Pixoo, Timebox and
iDotMatrix receive daemon-rendered pixels and use the updated Node/Swift renderer.
The public web flasher still selects ESP32 1.7.0; update it to the eventual 1.8.0
manifest and images only after publication. Existing public 1.7 delivery and local
1.8 candidate installation must be reported separately.

Existing aquarium/key gallery images depict the prior creature treatment.
Representative final synthetic-session native captures and generated deck-key
assets are prepared separately for release media review. Preserve unchanged
setup/pairing and real hardware-shell photographs; historical screenshots are
not proof of the 1.8.0 appearance, and generated key assets are not device photos.
The live preview uses canonical renderer frames, including terminal background
colors and exact half cells, with explicit placeholders if frame data is absent.
The earlier 39-image store gallery and aquarium movie/GIF are historical media,
not proof of current 1.8.0 appearance. The new 36-second native iPad introduction
and three full-frame screenshots show fictional Hermes and GitHub CI scenarios.
Twelve localized supplement images (English/Korean/Japanese; two iPad and two
Mac views per locale) use verified native captures. The iPad views show Hermes
and GitHub CI; the earlier Mac QA views show four agents with permission/unknown
CI context, without Hermes. Source and channel limits must be followed when
selecting submission images; see the
[media readiness manifest](apple/appstore-submission/media-1.8.0-readiness.json).
The failed new iPhone
captures are excluded, and no complete recapture of every store gallery is claimed.

Other follow-ups: IPS10 wake-word 3-to-5-frame candidate needs a new controlled
false-positive/missed-trigger/latency comparison before firmware inclusion;
GitHub removal of historical exposed PR artifacts remains an external cleanup
request after credential incident containment. Neither historical installation
state nor a passing source test is a fresh runtime receipt.

Unavailable hardware does not hold unrelated channels. A confirmed regression
holds the affected artifact. Missing visual approval does not authorize replacing
the Hermes model. Record source, artifact, upload, submission and public state
separately; the existing public 1.7 builds do not contain later source changes.

## A release has five states, and only one of them is "released"

CI going green is the first of five, not the last. Keep them apart in your head and in anything you write down:

1. **CI succeeded** — the workflow exited 0. This alone still proves only the workflow, not the destination. Before 2026-08-10 npm publishing was gated on an unset variable, so two tags produced green runs and published nothing; the current workflow makes publishing mandatory and verifies the registry before creating the GitHub Release.
2. **Artifact exists** — a GitHub Release carries the APK / `.streamDeckPlugin` / firmware.
3. **Uploaded to the store** — the binary reached ASC / Play / a marketplace portal. Nobody outside can install it yet.
4. **Submitted for review** — a human pressed a button in a portal. No tag, no workflow, and no repository artifact records this.
5. **Live** — the store distributes it.

**Never report a state you did not measure.** Each has its own instrument: the workflow log for 1, `gh release list` for 2, the portal or `npm view <pkg> version` for 3, and the portal for 4 and 5. Deriving one from another is how "released" gets claimed for a build sitting in a portal — it happened on 2026-08-09, when CI upload was reported as a completed Stream Deck and Ulanzi release while neither had been submitted.

### Android 1.10.0 delivery readback, 2026-10-13

[PR #524](https://github.com/puritysb/AgentDeck/pull/524) merged after all CI
checks passed. The clean implementation at `31b7c06b` passed
[`verify:full --record`](verification/receipts/2026-10-12-31b7c06.json) in
14m43s, including 501 Android tests and the Store/Dot artifact boundaries.
`android-v1.10.0` points to `a7fc56d2` (the implementation plus documentation
and the verification receipt). No other channel tag was pushed in this delivery.

| Channel / device | Verified state |
| --- | --- |
| GitHub Android | Signed 1.10.0 APK public; downloaded version/signature/SHA-256 verified |
| Play internal | 27 (1.10.0) available; enrolled Lenovo installed the actual Play update |
| Play production | 27 (1.10.0) submitted for full rollout; overview says Changes in review; approval publishes automatically |
| Lenovo | Play installer and Google signing certificate verified; 3D view and USB connection retained after 1.9 → 1.10 update |
| Crema / Pantone | Public GitHub APK upgraded in place; live static background counts verified |

On Lenovo at thermal status 3, the Play build's native SurfaceView presented
29.620 FPS with eight sessions / twelve jobs each (733 frames, zero drops).
The startup-inclusive live sample was 29.806 FPS (707 frames, two drops).
After restoration to the real host and warm-up, the Play build presented
30.269 FPS / 749 frames / zero drops.
Earlier signed-candidate samples were 30.176 FPS live and 29.855 FPS crowded,
both with zero drops; the pre-fix baseline was 13.238 FPS. These measurements
prove the thermally constrained 30 Hz path, not unthrottled 60 FPS parity.
Artifact hashes and store state are recorded in the
[Play receipt](marketplace/play/LISTING.md#1100-submitted-2026-10-13).

### Additional 1.9.0 delivery readback, 2026-10-12

The owner authorized the additional channels and Android onboarding audit.
[PR #514](https://github.com/puritysb/AgentDeck/pull/514) adds appearance,
computer connection and readiness steps shared by LCD and e-ink, with a real
empty-habitat preview, skipping, persistent completion and Settings re-entry.
Upgrades retain existing settings and paired hosts. Pairing codes require an
unambiguous or explicitly selected host.

| Channel | Verified destination | Source |
|---|---|---|
| Android | Google Play **26 (1.9.0)** available, published October 12 at **13:10 KST**, 100% rollout across 178 countries/regions; signed GitHub APK public | `android-v1.9.0` → `79061799` |
| ESP32 | Twelve-board release with 62 assets; all 60 binaries match manifest sizes and SHA-256 values | `esp32-v1.9.0` → `79061799` |
| npm | All four public packages and `latest` tags read back as 1.9.0; registry integrity and nonempty setup README verified | `npm-v1.9.0` → `8869a73e` |

The downloaded public Android APK's SHA-256 is
`f3f2cab17f11f2f79f492d1d10493768ee27956e14ffb1c42e06282d0faa8632`;
its signing certificate matches the established release identity. That exact
APK is installed on Lenovo Tab, Crema S and Pantone 6, with settings and guide
completion preserved. LCD and e-ink onboarding were exercised, including
explicit-host pairing and Wi-Fi reconnect. Three release-note languages remain
attached in Play, with unchanged supported-device coverage.

Official ESP32 CI images installed on LilyGo EPD47 and T-Display-S3-Pro both
passed write verification and directly reported **1.9.0 / 79061799** after boot.
All 15 downloaded CI binaries match their final public counterparts. This is a
boot/transport receipt, not a claim of full physical visual or touch coverage.
NM-EPD-420 returned no fresh serial identity; it was not flashed. Its connection
recovery and update are tracked in [#518](https://github.com/puritysb/AgentDeck/issues/518).
The Pages flasher deployment is tracked in [#515](https://github.com/puritysb/AgentDeck/issues/515).
Flash geometry is unchanged from 1.8.0, so the Pages refresh and npm publication
overlap after the complete firmware release becomes public.

[PR #516](https://github.com/puritysb/AgentDeck/pull/516) repairs repeated APME
startup backfills and synchronous macOS display polling. The npm tag's tree is
identical to merge `4f00b28f`; its [clean full receipt](verification/receipts/2026-10-12-8869a73.json)
records **25 automated passes in 15m16s**, with Windows Node 22/24/26 covered
by hosted CI. The three broad manual lab gates remain unattested. The published
packages' **1297 code, type and asset files** byte-match the installed candidate.

Installed build `ee3f46e3890b` answered **90/90** health probes under concurrent
full build load (median **4 ms**, maximum **1,810 ms**, 5 s deadline). Real work
reached tablets and the Mac in CLI-only and Node-owner/Mac-client modes. After
CLI shutdown, TestFlight 7901 reclaimed 9120 in **145.2 s**, including the macOS
bind cooldown on 9121; all three tablets displayed the subsequent real Swift
reply without hook reinstallation or ADB repair. Swift-only Timebox/iDotMatrix
powered-on timeouts remain [#517](https://github.com/puritysb/AgentDeck/issues/517).
Those BLE sources are unchanged from Apple 1.8.0, so a new regression is not
established. The Swift APME follow-up is not in immutable submitted build 7901.

[Local main deployment](https://github.com/puritysb/AgentDeck/actions/runs/38205823630)
was restored at `4f00b28f`: installed Mac app, supervised daemon with the measured
build identity, and Stream Deck runtime verified. The older staged app was
preserved in diagnostics/backups before retry, and the CLI was relinked to the
persistent main checkout after installed-package acceptance. Stream Deck and
Ulanzi have no new release in this round. The release workflows are
[Android](https://github.com/puritysb/AgentDeck/actions/runs/38201953480),
[ESP32](https://github.com/puritysb/AgentDeck/actions/runs/38202033639) and
[npm](https://github.com/puritysb/AgentDeck/actions/runs/38206633050).

### Hardware recovery acceptance, 2026-10-12 evening

After the user unlocked the Mac, power-cycled Timebox and reconnected NM USB,
the two outstanding hardware checks were repeated. Actual TestFlight **1.9.0
(7901)** reported `allowedAlways` / `poweredOn`; Timebox and iDotMatrix both
connected and completed new frame uploads. Swift first served on 9121, then
reclaimed 9120 after the existing bind cooldown and reconnected both displays.
The reverse Swift → Node handoff also completed with both displays connected,
fresh upload timestamps and no BLE errors. No privacy grant or BLE identity was
changed by the agent. This resolves [#517](https://github.com/puritysb/AgentDeck/issues/517).

NM answered a fresh leased serial identity probe as `nm_epd_420` before the
official `esp32-v1.9.0` merged image was written. The supported CLI passed chip /
flash preflight, verified the write, and read back **1.9.0 / 79061799** after
boot. A bounded serial `display_state` off/on exercise remained responsive.
After restoring the daemon feed, a direct read without toggling USB control
lines reported 8 sessions, 12 timeline entries and 3 completed panel refreshes.
This resolves [#518](https://github.com/puritysb/AgentDeck/issues/518). The exercise
proves protocol recovery and completed panel I/O, not photographic color quality,
button coverage or a full Mac suspend/resume qualification. The three broad
manual lab gates remain unattested.

The normal supervised Node owner (`ee3f46e3890b`) and development Mac app client
were restored, with the serial lease released. This acceptance uses the existing
TestFlight build; it does not add the later APME/permission-diagnostic changes to
immutable submitted Apple build 7901 or claim a new Store submission.

### Apple 1.9.0 delivery readback, 2026-10-12

[PR #512](https://github.com/puritysb/AgentDeck/pull/512) merged as
`105cca546266a087774f058628875ed73b854f74`; `apple-v1.9.0` points to that commit.
The [distribution workflow](https://github.com/puritysb/AgentDeck/actions/runs/38191573875)
passed both signed exports, both App Store archive/Dot-exclusion checks and both
uploads. The [GitHub release](https://github.com/puritysb/AgentDeck/releases/tag/apple-v1.9.0)
exists with CHANGELOG-rendered notes.

The following values were read independently from each platform in App Store
Connect, then confirmed in its App Review submission list:

| Platform | Version / build | Submitted (KST) | Verified state |
| --- | --- | --- | --- |
| iOS | 1.9.0 / 7901 | October 12, 10:35 | Waiting for Review |
| macOS | 1.9.0 / 7901 | October 12, 10:44 | Waiting for Review |

Both retain automatic release after approval, immediate rollout to all users and
existing ratings. Approval and public availability are **not** claimed; 1.8.0
remains the last verified live Store version. English/Korean/Japanese release
copy and the platform-specific review notes were saved before submission.

The merge also passed the owner's local-main deployment. The installed, running
Mac development app reports 1.9.0/build 5 and passes the compiled Dot-exclusion
check. That local build is distinct from the submitted distribution build 7901;
it does not replace the outstanding physical iPad or live Swift/Codex acceptance.
Other delivery channels were not republished.

### Apple 1.9.0 candidate audit, 2026-10-12

At the initial audit, App Store Connect listed both iOS and macOS **1.8.0 as
Ready for Distribution**. The subsequent 1.9.0 delivery is recorded above.

The candidate includes first-use setup and pairing recovery (#492, #494, #503),
session attribution and duplicate-event fixes (#490, #500, #504, #505), background
work tracking and orbiting companions (#507, #510, #511), and native pixel-display
improvements. Dot is excluded from both Store artifacts; preview development is
retained. Other delivery channels keep their existing versions.

No open PR remained at the initial audit. Master `15b6dc5e` had successful Apple,
main CI, design, Pages and local-deploy workflows. Open issues #423/#425/#426/#428
retain Hermes messaging-platform, physical-device and replacement-model acceptance;
#463 retains further deck-control capabilities and physical acceptance. These are
not newly completed capabilities of 1.9.0. #272/#273 remain research/migration work,
and #449 is the preceding multi-channel delivery tracker. This candidate does not
claim replacement-model approval, new Hermes messaging support or new deck switches.

The full local run at `76b06c4b` passed Store/preview native builds and tests,
coverage, daemon E2E, Android and ESP32 checks. Its retained receipt records a
packaged-daemon assertion failure: the captured Hermes fixture has three explicit
cancelled Stops **plus** an open turn closed by SessionEnd, while the script
incorrectly required exactly three Interrupted rows across all sessions. A second
isolated replay reproduced all four correct closures. The assertion now checks
each explicitly cancelled session independently. The scoped
`pnpm verify:full --only npm-packaged --record` rerun at `d12e9fd9` passed all ten
package checks, including 60-second health/JSON soak and isolated restart. Keep
the [original full receipt](verification/receipts/2026-10-12-76b06c4.json) and
[package rerun receipt](verification/receipts/2026-10-12-d12e9fd.json) together:
the latter is partial verification, not a replacement claim for the full run.
Final quick and changed-area checks passed; the Apple source is unchanged since
the recorded native run.

Five native first-use page captures were inspected. An iPad Air Release candidate
was built, passed the Dot-exclusion artifact check and installed; launch was
refused while the device was locked. This is not physical runtime acceptance.
The Windows Node 22/24/26 checks passed in hosted PR CI; they were not run on this
Mac. Hardware, live Swift/Codex and replacement-model acceptance remain separate.

Both 1.9.0 App Store Connect drafts have saved English, Korean and Japanese
What's New/promotional text and platform-specific review notes. English pairing
copy now states network reachability, rather than implying QR bypasses subnet
reachability. Metadata preparation is not an upload or review submission.

### Delivery readback, 2026-10-06

All six channels target **1.8.0**, from #460's merge commit
`4168e57239b825c101c61b337c8602a8e3b748ec`. ESP32 uses the firmware-only
follow-up `1940f44eb5a91836e2ec81c02b14c2f38e57164b` (#468). Distribution is authorized;
store submission and public availability remain distinct.

| Channel | Verified delivery state | Remaining external step |
| --- | --- | --- |
| Apple | Distribution CI and both uploads passed; iOS and macOS 7801 are Waiting for Review | Platform review/automatic publication |
| Android | Signed GitHub APK and Play 25 (1.8.0) public; full rollout across 178 countries/regions, published October 6 at 14:52 KST | None for publication |
| Stream Deck | Official CI package public on GitHub; Elgato 1.8 (package 1.8.0.0, SDK 3, DRM enabled) went Pending review on 2026-10-06 after the owner-authorized deletion of pending 1.7, and the public Marketplace page shows Version 1.8 released 2026-10-08 (read 2026-10-11) | None for publication; whether DRM-processed encoder acceptance ran before the manual publish is not recorded |
| Ulanzi | 1.8.0 submitted and portal readback verified; GitHub package public | Store review; last verified public version 1.6.0 |
| ESP32 | Twelve-board release public with 62 assets; all 60 binaries match manifest/checksum sizes and SHA-256 values; Pages selects 1.8.0 and all five offered merged images match | None for publication; no additional physical reflashes claimed |
| npm | All four packages public at 1.8.0; all `latest` tags and nonempty setup registry README verified; release CI passed | None for publication |

The first ESP32 release run `37416793515` failed TTGO linking with 152 bytes
of static DRAM overflow. Fresh range resolution selected LVGL 9.6.0 and
LovyanGFX 1.2.32 instead of TTGO's validated 9.5.0/1.2.21. #468 pins all five
TTGO libraries to their measured versions and adds a fresh Linux TTGO PR compile
gate. Clean local and Linux links pass; prior 32-byte linker slack is restored,
not a claim of runtime heap margin. No firmware had been published, so the
unpublished `esp32-v1.8.0` tag was moved from `4168e572` to `1940f44e` with an
explicit expected-old-reference lease. The original failed run remains available;
replacement run `37422033801` passed all twelve board builds and publication;
its 62 public assets include the manifest, checksum list and 60 verified binaries. Other channels'
already submitted binaries are unchanged.

npm publication runs alongside the firmware retry. The board geometry SSOT is
byte-identical between `esp32-v1.7.0` and npm's `4168e572` source, so the existing
public manifest remains compatible. This round has no flash-size migration that
would make firmware-first ordering mandatory; the web flasher still advances
only after the new firmware manifest and merged images are public.

Pages run `37422008719`, attempt 2 at `1940f44e`, passed after firmware publication.
The public `/flash/fw/index.json` selects `esp32-v1.8.0`; its manifest is
byte-identical to the release manifest. All five offered merged images were
read back from public same-origin URLs and match their expected sizes/hashes.
This verifies public delivery, separately from earlier local device installations.

Production port 9120 acceptance uses the installed Node build `f698eb52c5e1`
and macOS 1.8.0/build 5 development candidate. Real direct Claude turns reached
the Mac timeline and downstream WebSocket frames in CLI-only, Swift-only and
coexistence modes. On supported CLI stop, Swift automatically recovered 9120
in about 169 seconds after fallback to 9121 and its existing 120-second
failed-bind memory; no hook reinstall or manual port repair was needed.
The separate #451 reverse-order check kept Mac open: supported CLI start
acquired 9120 as Node in 35.789 seconds, and a new completed turn appeared in
the Mac timeline. Exactly one canonical listener remained. The original
Node-owner/Mac-client configuration was restored. This local runtime receipt
does not claim that the submitted App Store build was installed. All four public
npm tarballs pass registry SHA-512 integrity verification; their 295 runtime
JavaScript files and package manifests match the installed candidate exactly.

The official Stream Deck CI package's SHA-256 is
`ec0814da259c8ce8dbecb11d60e23299d84dbe8ad87cf537514db32c1daa3575`;
its embedded runtime is byte-identical to the tested installed runtime.
Ulanzi's local submitted ZIP and public CI ZIP differ only in build-path labels
inside `app.js` and archive metadata; normalizing those labels produces identical
JavaScript. Seven localized listings and D200/D200H/D200X keypad scope were
preserved; Dial/AU05 and encoder support are not claimed.

### Store readback, 2026-10-05

- **Apple iOS and macOS 1.7.0 (7701) are public.** App Store Connect reports
  Ready for Distribution for each platform, with automatic release selected.
  The [public Mac page](https://apps.apple.com/us/app/agentdeck-dashboard/id6784822497?platform=mac)
  serves Version 1.7.0 and its Mac-specific release notes. Apple's iOS lookup
  reports 1.7.0 in both US and KR, released `2026-10-04T16:52:31Z`.
  Existing preview videos and screenshot galleries remain attached to both
  approved platform records; no replacement build or resubmission was needed.
- **Google Play 24 (1.7.0) is available.** The production release row says
  Available on Google Play, published October 4 at 09:34 in the console.
  The [public listing](https://play.google.com/store/apps/details?id=dev.agentdeck&hl=en)
  serves the Hermes/credits/session-ordering notes and an October 4 update date.
  The public Crema pair and four tablet images visually match the retained
  submission files in `marketplace/play/1.6.1/`; the gallery acceptance in
  #449 is complete. This is a visual comparison, not a byte-identity claim.
- **Elgato 1.7 remains Pending review; Ulanzi 1.7.0 remains under review.**
  Their last measured public versions remain 1.6 and 1.6.0 respectively.
  Elgato still needs DRM-processed encoder acceptance after approval and before
  publication. The remaining store and community hardware gates live in
  [#449](https://github.com/puritysb/AgentDeck/issues/449).

This readback concerns the existing 1.7 deliveries. Later fixes merged in
#451–#455 require future versioned artifacts; they are not included merely
because 1.7 is now public.

### Every instrument above is keyed from a tag, so audit the tag surface too

`gh release list`, `git log <tag>..HEAD`, and the gap calculation all start from a
tag, so a version that shipped **without** one is invisible to every one of them —
it does not read as late or as broken, it does not read at all. Three cheap checks
close that blind spot, and they are the audit's own fourth leg beside tag / source /
external:

- **Local and remote tag sets are identical.** `git ls-remote --tags origin` against
  `git tag -l`; a tag that exists only locally has published nothing.
- **Every tag is reachable from `master`,** and tags and GitHub Releases pair 1:1
  with no drafts on either side.
- **Read the registry's whole version list, not just `latest`.**
  `npm view @agentdeck/bridge versions` is what surfaces a published-but-untagged
  version; `npm view … version` cannot, because it answers with the newest one.

**Push release tags one at a time, never in one batch.** GitHub creates no
workflow event for a push carrying more than three tags — documented behavior,
measured here on 2026-09-02: all six `*-v1.2.0` tags pushed in one command
landed on the remote and fired **zero** release workflows, silently. Nothing
was red; the newest run of every release workflow was simply last month's. The
recovery is to delete the remote tags and re-push each one in its own
`git push origin <tag>` — re-pushing an *existing* tag fires nothing, so the
delete is required, and it is safe exactly while no run has consumed the tag
(check `gh run list --workflow=<wf>` first). A coordinated round is six pushes,
not one.

That last check found `npm 1.0.14` on 2026-08-23 — live on the registry, no tag, no
Release, superseded six minutes later by 1.0.15, which is why the tag step never ran.
See CHANGELOG.md § Known gaps for the commit that is now its record.

**Do not backfill such a tag.** Since npm publishing became mandatory (state 1 above),
pushing `npm-v1.0.14` is not a bookkeeping fix — it is a publish attempt against a
version the registry already holds, and its first gate would fail anyway because
CHANGELOG.md forbids reconstructing the notes. Record the commit instead.

**Deleting a stale tag is also a content decision.** `verification-streamdeck-v1.0.3-windows.1`
looks like leftover scaffolding and is kept: a comment in the closed issue #88 links
to its release as the evidence of that Windows verification round, it is flagged
prerelease so it never reads as latest, and `verification-*` does not match the
`streamdeck-v*` workflow trigger. Check for inbound links before removing any tag.

### "Manual" means a separate delivery action, not "only a human"

Several steps here are marked _manual_ or _a separate App Store Connect action_.
That separates delivery from building and uploading; it does not make the action
user-only. App Store Connect now supports
[review-submission APIs](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-app).
Prefer an
available authorized API; otherwise use the signed-in portal and browser tools.

So an agent must not answer "I have no API access, so you'll have to do it." Before claiming a release step is impossible:

- discover the service's supported API or connector and its existing authentication path; if that path lacks the required capability, discover the available browser tools;
- **read state freely** — Play Console review status, ASC build list and submission readiness, Maker Console and Ulanzi submission status. Reading changes nothing and is never worth blocking on;
- follow the task's existing authorization for review submission, public release or replacement of a pending build; ask only if the specific action has not been authorized;
- read back the exact platform, version, attached build and submission state. A successful mutation request alone is not confirmation of delivery.

On 2026-08-09 an agent with those tools loaded from the first turn never invoked one, concluded from the word "manual" that portal work was user-only, and reported CI uploads as finished releases. The tools were not missing; they were not looked for.

### Apple build numbers are per-platform — read them, do not compute them

`CURRENT_PROJECT_VERSION` comes from `run_number * 100 + run_attempt`, so it is tempting to derive. Do not: **`build-macos` and `build-ios` are separate jobs, and a rerun of one advances only that one.** `apple-v1.0.5` shipped macOS as **4701** (attempt 1) and iOS as **4702** (attempt 2, after the iOS archive was rerun past a certificate cap). One number reported for both is wrong for one of them. Read each platform's build from App Store Connect.

### Reaching state 5 leaves a doc set behind, and no gate covers it

Going live changes what the repository should say, and nothing in CI notices when it doesn't. Google Play served AgentDeck from 2026-08-15; six days later `docs/roadmap.md` still carried `- [ ] Play Store distribution` unchecked and still described the iPhone/iPad companion as unreleased and awaiting resubmission, `marketplace/play/LISTING.md` was pinned at *"1.0.9 submitted; 1.0.6 live"*, and `.github/release-notes/android.md` — the install text appended to **every** Android GitHub Release — routed every visitor to sideloading with no Play link at all. `docs:check` and `design-system:check` were green the whole time: they verify links, anchors, and catalog coverage, never whether a sentence is still true.

So when a channel first goes live, sweep the surfaces that state its status: the landing page and `README.md` first, then `docs/roadmap.md`, then `marketplace/<channel>/LISTING.md`, then `.github/release-notes/<channel>.md`. The last one is the easiest to forget and the only one that shapes what a user does next.

**Play's live state reads without a console login.** `curl "https://play.google.com/store/apps/details?id=dev.agentdeck&hl=en"` returns the download bucket, the content rating, `Updated on`, and the localized *What's new* — so the notes a store is actually serving can be transcribed instead of reconstructed from the changelog — and `store/search?q=<term>&c=apps` measures whether the listing surfaces for anything besides its own name. Only the exact install count and the acquisition funnel (listing views versus installs) need the owner's login; that pair is what separates "nobody arrived" from "arrived and did not install".

## Shared major, aligned milestones and independent delivery

| Surface                                                   | Target version                               | Independent monotonic value                                                | Tag / delivery                             |
| --------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------ |
| **Apple** (iOS+macOS)                                     | `apple/project.yml` `MARKETING_VERSION`      | `CURRENT_PROJECT_VERSION` (CI-owned)                                       | `apple-v*` → TestFlight / App Store        |
| **Android**                                               | `android/app/build.gradle.kts` `versionName` | `versionCode` (candidate 25; public 1.7.0 used 24)                                               | `android-v*` → APK Release / optional Play |
| **npm** (`@agentdeck/hooks`, `shared`, `bridge`, `setup`) | public `package.json` files                  | npm registry version floor                                                 | `npm-v*` → OIDC publish                  |
| **ESP32**                                                 | `esp32/src/config.h` `FIRMWARE_VERSION`      | build hash / epoch in firmware metadata                                    | `esp32-v*` → firmware Release              |
| **Stream Deck**                                           | plugin manifest `Version` as `X.Y.Z.0`       | fourth component if a same-product-version plugin rebuild is ever required | `streamdeck-v*` → Elgato Maker portal      |
| **Ulanzi**                                                | Ulanzi manifest `Version`                    | marketplace submission record                                              | `ulanzi-v*` → Ulanzi Studio Marketplace    |
| **Private JS workspaces**                                 | their `package.json` files                   | not published                                                              | no independent delivery                    |

Tag prefixes remain because channels ship independently and may point to different commits. A minor or patch bump updates only the target being delivered. A channel is considered shipped only when its prefixed tag and external release/submission exist. Do not claim an unsubmitted marketplace artifact as released merely because another target advanced.

## Version rules

1. All targets must share root `VERSION`'s major. Changing it is a coordinated compatibility release.
2. Minor milestones follow the product-wide allocation above; patch versions and delivery timing may differ by target. `A.B.C` and `A.D.E` are mutually compatible for any numeric `B`–`E`; bump only the target being delivered.
3. Never reuse, delete-and-recreate, or lower a version that reached an external registry/store. Git tags do not reset external version floors.
4. Apple build number and Android versionCode increase only when those targets are actually built for delivery.
5. Public npm packages stay in lockstep and publish in dependency order: `hooks` + `shared` → `bridge` → `setup`.
6. Keep prefixed tags; there is no unprefixed repo-wide release tag.
7. Every release tag must exactly match its own target source (`apple-v1.0.3` requires Apple `MARKETING_VERSION` `1.0.3`, for example), even when root or another target has a different minor or patch.
8. The only valid version reset is a genuinely new external identity (for example a new Apple bundle ID or npm package name). Document that migration before changing source versions.

## Hard external constraints

- **Apple / App Store Connect**: `CFBundleVersion` must increase. A lower marketing/build sequence is only possible with a new bundle ID and ASC record.
- **Android**: `versionCode` must increase for in-place upgrades and Play submission.
- **npm**: published versions are immutable. At convergence, registry floors were hooks `0.2.0`, shared `0.2.0`, bridge `0.2.2`, setup `0.2.0`, so the unified train begins at `0.2.3`.
- **Marketplaces**: plugin identifiers are immutable after distribution; only their versions advance.

## Preparing a target release

1. Choose the next SemVer for the target, preserving the shared compatibility major. Apply the classification and decision record above: minor for a named new product capability, patch for completing or improving an existing capability.
2. Update that target's internal mirrors. Do not bump unrelated targets merely to align minor or patch values.
3. Increment Android `versionCode` when releasing Android. Apple CI owns `CURRENT_PROJECT_VERSION` (run number × 100 + attempt); its source value is a local default.
4. **Write the `CHANGELOG.md` entry, and the delivery table in `README.md`.** The
   changelog is not a courtesy copy — `scripts/release-notes.mjs` renders the
   GitHub Release body from it, so an unwritten entry is a release page with an
   install blurb where its notes should be. Heading format is
   `## <YYYY-MM-DD> — <Channel> <version>`. Follow [channel tracking](#track-changes-by-channel)
   for simultaneous releases.
   Verify before tagging: `pnpm verify-release-version <target> <X.Y.Z>`.
5. Run `pnpm verify:full --record` (the pre-release verification tier; attest the lab gates you ran with `--attest`), commit the receipt it writes under `verification/receipts/`, and confirm the relevant platform workflows are green.
6. Commit the synchronized release state. Create only the channel tags that are actually being delivered, using the exact target version.

Step 4 used to say "update user-facing release notes" and was skipped without
consequence, because every workflow hardcoded its release body: the 2026-08-18
round shipped a whole new observed agent across five channels with no line about
it anywhere a user could read. Each release workflow now fails at its
`verify-release-version` step when the entry is missing — before anything is
built, published, or tagged.

Back-filling an **already published** body needs one correction to the rendered
output: `release-notes.mjs` pins its `Full changelog` link to the tag, which is
right at cut time and wrong retroactively. `android-v1.0.10` was cut on 08-17
and the entry describing it was written on 08-18, so that tag's tree holds a
`CHANGELOG.md` without this release's own notes — keep the link on `master`
when editing a published body.

## Channel release steps

### npm (`@agentdeck/*`)

`hooks`, `shared`, `bridge`, and `setup` are public; root, plugin, and plugin-ulanzi are private. `bridge` has a runtime dependency on both `hooks` and `shared`, so all four must exist at the same product version. CI publishing authenticates with npm Trusted Publishing (OIDC); interactive maintenance still requires the maintainer's npm 2FA.

**The tarballs are machine-independent — keep them that way.** Publishing from an arm64 Mac, an Intel Mac, or CI Linux must produce byte-equivalent package contents. The one thing that used to violate this was the Foundation Models voice/judge helper: a `prepack` hook baked `assets/fm-helper/agentdeck-fm-helper` (a gitignored, arch-specific, ad-hoc-signed Mach-O) into whatever the publishing machine could build — so 1.0.13 shipped arm64-only from a dev Mac, and a CI publish would have silently shipped nothing. Since 1.0.14 the tarball carries only the helper's Swift source plus `scripts/build-fm-helper.mjs`, and the daemon compiles it on demand into `~/.agentdeck/fm-helper/` (macOS 26+, needs Xcode CLT; `bridge/src/foundation-models-helper.ts` also arch-checks any present binary so an Intel Mac never spawns an arm64 leftover). Never reintroduce a `prepack` that emits machine-built artifacts — `bridge/src/__tests__/fm-helper-arch.test.ts` gates this.

The only public-package `prepack` is the platform-independent LICENSE copier.
It refreshes ignored package copies from root `LICENSE`; both npm and pnpm
archives must contain the exact source bytes. Pack from the release source
checkout, where `../scripts/package-license.mjs` exists. Ordinary npm installation
does not run this hook. Candidate verification checks both packers; publication
checks the actual npm tarball before upload.

1. Verify all four public npm manifests match each other and that the target version is unused on npm.
2. Run `pnpm build` and tests.
3. Pack all four packages from the exact release commit, install that candidate through
   the maintainer's real `agentdeck` command path, and complete the **three-mode
   daemon soak** below. A temporary-prefix smoke is useful but does not replace this
   gate: it does not exercise upgrades, the installed hook configuration, port 9120
   ownership, or the macOS app's hand-off behavior.
4. Tag the exact release commit as `npm-v<TARGET_VERSION>` and push it. CI runs `node scripts/publish-npm.mjs`, which enforces the dependency order (`shared`+`hooks` → `bridge` → `setup`) and rewrites `workspace:*` around each publish. Do **not** substitute `pnpm publish`: pnpm (verified 11.5.2) uploads README.md inside the tarball but never attaches the readme to the registry packument, and npmjs.com renders the package page from the packument — that is why every @agentdeck page was blank through 1.0.14.
5. Confirm the workflow read all four exact versions back from npm, each package's `latest` dist-tag matches the target, and `npm view @agentdeck/setup readme` is non-empty.
   **If the run is red at `Publish packages` with `registry verification failed`, read the log before touching the tag.** The read-back after publishing is bounded (12 × 5 s); on 1.3.1 every package had been published within 25 s and `@agentdeck/shared@1.3.1` was still not visible to `npm view` 84 s after its publish started, so the first attempt exited 1 with nothing left to publish. The fix is **re-run the failed job**: `publish-npm.mjs` skips versions already on the registry, so the rerun only verifies, renders notes, and creates the GitHub Release. Do not delete and re-push the tag and do not bump the version — the version is already immutable on npm and a re-tag is a publish attempt that fails its first gate (see *A release has five states* above).

**A successful upload can remain unavailable while npm scans it.** On 2026-09-21,
all four 1.4.0 uploads were accepted, but a retry while `bridge` was still being
processed returned `E409 Cannot publish over previously staged version`.
That response is not permission to replace the tag, unpublish, or bump versions.
Wait for each exact version to become readable before rerunning the failed job;
already visible packages are skipped. `npm stage list <package> --json` can
distinguish an explicit maintainer-approval queue from an empty queue, but an
empty queue does not prove public availability. npm's [publish-time scanning
notice](https://github.blog/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/)
describes typical delays around five minutes, sometimes 15 minutes or longer.
Record a held/blocked notification separately if one appears; do not label a
package live just because `npm publish` returned success.

#### Pre-tag three-mode daemon soak

Run this from a clean checkout of the commit that will receive the tag. Record the
previous installed CLI version and a rollback command before replacing it. Also
record the macOS app's exact version and build: an npm-only release must test
against the currently delivered app, while a coordinated Apple+npm round uses the
Apple release candidate. Put the measured results in the release issue. All three
rows are required:

1. **Swift daemon only** — stop the CLI daemon, launch the recorded macOS app, and
   confirm port 9120 is owned by `AgentDeck` with `/health` reporting `isSwift:
   true`. Use at least one real directly launched agent turn and confirm that its
   state reaches the app plus at least one connected downstream surface. Do not
   run two copies with the same bundle identifier to stand in for this row.
2. **CLI daemon only** — quit the macOS app, start the installed release-candidate
   `agentdeck` daemon, and confirm the installed binary reports the target version
   and `/health` reports `isSwift: false`. Repeat a real agent turn and downstream
   surface update; also exercise one release-relevant CLI diagnostic or action.
3. **Both processes running** — launch the macOS app and the CLI daemon together.
   Confirm there is exactly one listener on 9120, the app defers to or attaches to
   the CLI daemon without a duplicate roster, and connected surfaces stay live.
   Stop the CLI daemon while leaving the app open and confirm the Swift daemon
   reclaims 9120 and the roster/surfaces recover without reinstalling hooks.

Do not tag on a launch-only observation. Each single-daemon row needs a real agent
turn and visible downstream delivery, and the coexistence row needs both takeover
and recovery. Any crash, duplicate session/device, stale state, lost hook, failed
port hand-off, or required manual repair blocks the tag until it is explained and
either fixed or explicitly waived in the release issue.

`npm-release.yml` runs on the tag: it re-verifies the version, builds, tests, publishes in dependency order, reads all four exact versions back from the npm registry, and only then creates the GitHub Release. npmjs.com must configure a GitHub Actions **Trusted Publisher** for each public package with owner `puritysb`, repository `AgentDeck`, and workflow `npm-release.yml` (`npm publish` allowed). The workflow uses OIDC (`id-token: write`) and intentionally has no long-lived `NPM_TOKEN` or opt-in variable. Missing or drifted trust fails the release instead of producing a green no-op.

`scripts/publish-npm.mjs` is retry-safe across a partial four-package delivery: an exact immutable version already visible on npm is skipped, the missing packages continue in dependency order, and every package is verified again at the end. This does not make the registry optional — a tag is complete only when all four exact versions are readable there. The same skip path is what makes a rerun after a registry-propagation timeout safe (1.3.1, 2026-09-12); the visibility window lives in `scripts/npm-registry-visibility.mjs` and is deliberately short so a genuine auth or trust failure still turns red quickly — widen it only if the propagation timeout recurs or a rerun also misses the window.

### Apple (TestFlight / App Store)

**Current state** is in the dated checkpoints at the top of this file, not here.
At the October 28 readback, public macOS was 1.9.2 / 9401, macOS 1.9.3 / 9801 was
in review, and iOS/iPadOS was 1.9.1. See the
[2026-10-29 decision](#2026-10-29-macos-194-preparation-decision). The table
below is the historical 1.0.x platform split from August 2026.

macOS has been publicly available since 2026-07-21 at [AgentDeck Dashboard on the Mac App Store](https://apps.apple.com/app/id6784822497), first as `1.0.0` and — since the 2026-07-24 approval of build 3901 — as `1.0.2`. The iPhone/iPad companion's first release (also `1.0.2`, build 3901) was **rejected on 2026-08-04 under Guideline 2.1(a)**.

**The two platforms diverged for four days, then reconverged.** `1.0.5` was submitted on 2026-08-10 with platform-specific CI build numbers; it and the two releases after it are now live on both platforms:

| Platform    | Version record | Build | State                                                                                                                                                                                  |
| ----------- | -------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS       | `1.0.5`        | 4701  | **Live**; the public App Store page's Mac platform reports `1.0.5`. Builds 4301 and 4401 were withdrawn rather than shipped — each predated a fix that landed the same day |
| iPhone/iPad | `1.0.5`        | 4702  | **Live**; Apple's lookup API reports `1.0.5`, released 2026-08-10T19:35:58Z                                                                    |
| macOS       | `1.0.6`        | 5101  | **Live**; the public App Store page with `platform=mac` reports `Version 1.0.6` and the submitted release notes.                                |
| iPhone/iPad | `1.0.6`        | 5101  | **Live**; the public App Store default iPhone/iPad page reports `Version 1.0.6` and the submitted release notes.                                |
| macOS       | `1.0.7`        | 5201  | **Live**; the public App Store page with `platform=mac` reports `Version 1.0.7`, released 2026-08-19T22:11Z.                                    |
| iPhone/iPad | `1.0.7`        | 5201  | **Live**; Apple's lookup API reports `1.0.7`, released 2026-08-18T17:06Z.                                                                       |

`1.0.6` was submitted for both platforms on 2026-08-13 with **build 5101**, approved, and automatically released. Build 4901 was the initial upload from tag commit `9165ef98`. After the review-prompt timing fix landed in PR #180, workflow-dispatch run `31606319424` uploaded build 5001 from merge commit `6de6a408`. PR #182 then fixed concurrent Codex usage-snapshot freshness in the Swift app; workflow-dispatch run `31608454704` uploaded build 5101 for both platforms from merge commit `7ee2039d`. The released build is 5101, not 4901 or 5001, with the English, Korean, and Japanese `What's New` copy plus the platform-specific review notes. Public iPhone/iPad and Mac platform pages both report `Version 1.0.6`.

`1.0.7` went out for both platforms on **build 5201** and was approved and automatically released. **The two platforms did not go live together:** iOS was released 2026-08-18T17:06Z and macOS only 2026-08-19T22:11Z — 29 hours later, from that one submission. During that gap App Store Connect showed iOS at `배포 준비됨` while macOS was still in review — which is the concrete reason the per-platform state has to be read per platform, and why an approval mail for one says nothing about the other.

`1.0.8` (build 5301) went live on both platforms on 2026-08-22. `1.2.0` (build 5801, one submission per platform on 2026-09-02) **split again, this time on outcome rather than timing**: iPhone/iPad was approved and released the same day (lookup API: `1.2.0`, `2026-09-02T07:12:52Z`), while macOS was rejected under 2.3.10 (What's New named Android) and 5.2.5 (proof of the WeatherKit mark on a physical Mac — see the WeatherKit bullet under *Identity and signing* for the root cause, which was account state, not the binary). Both were fixed without a new build; the version was resubmitted on 2026-09-03 (`심사 대기 중` → `심사 중` on 2026-09-04) and **macOS 1.2.0 was approved and released on 2026-09-04** — the public Mac page read `Version 1.2.0 · 5h ago` at 2026-09-05T01:41Z, two days after the iPhone page's own 1.2.0 date, so the same build's two platform release dates differ by two days and a per-platform read is again the only honest one. **A Resolution Center reply does not resubmit.** After a metadata-only rejection the submission stays at `해결되지 않은 문제` until the version page's `심사 업데이트` is pressed (the item flips to `심사 준비됨`) and then `앱 심사에 다시 제출` on the submission page — that second button is disabled until the first is pressed, which reads as "nothing to press".

Approval mail alone cannot tell the platforms apart: three "eligible for distribution" messages arrived between 2026-08-05 and 2026-08-07 (iOS, macOS, iOS again) with a 2.1(a) rejection in between, and only the `(iOS)` / `(macOS)` in the subject distinguishes them. Read the state from App Store Connect.

iOS was answered as a `1.0.2` resubmission rather than moved up to `1.0.3`: a rejected version keeps its `MARKETING_VERSION`, and attaching the already-uploaded 4002 kept the reply and the binary consistent. macOS had no such constraint, so it went out at `1.0.3` with the newer 4101. **Do not describe an Apple release state from the tag or from the repository's own version numbers** — a single `apple-v*` tag can produce two builds whose store-side version records differ, as it did here. Read App Store Connect → 앱 심사 / App Review, whose submission table gives version, build and state per platform in one place.

**The iTunes lookup shortcut stopped answering for macOS the day the companion shipped.** While the app was Mac-only, `curl -s "https://itunes.apple.com/lookup?id=6784822497&entity=macSoftware"` returned a `mac-software` record whose `version` was the live Mac version — the fastest login-free release check there is. Once the iPhone/iPad companion went live, that id resolves to a single unified `software` record instead, and its `version`, `minimumOsVersion` (`17.0`) and `fileSizeBytes` all describe the **iOS** app; `entity=macSoftware`, `entity=iPadSoftware` and a store search all return that same record. The endpoint can also lag the public product page during release propagation: when both public platform pages already showed 1.0.6 on 2026-08-13, lookup still returned iOS 1.0.5. Use it as a convenient iOS signal, not the sole release authority; the Mac version is not readable from it.

**The replacement Mac check is the receipt on the installed app, and it is better evidence than the lookup ever was.** A Mac App Store delivery leaves `Contents/_MASReceipt/` inside the bundle; a locally-built or notarized-outside-the-store copy does not. So on any Mac running the store build:

```bash
/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" /Applications/AgentDeck.app/Contents/Info.plist
/usr/libexec/PlistBuddy -c "Print :CFBundleVersion"            /Applications/AgentDeck.app/Contents/Info.plist
ls -d /Applications/AgentDeck.app/Contents/_MASReceipt && stat -f "installed: %Sm" /Applications/AgentDeck.app
```

The receipt proves the App Store _distributed_ that exact version-and-build, which is a stronger statement than "approved" — it is what confirmed macOS `1.0.4` (4501) was public on 2026-08-09, delivered to this machine at 11:49 local. Two limits: it reports what this Mac has, so a machine with auto-update off can lag the store, and it says nothing about a version still in review. On 2026-08-12 this Mac still had the `1.0.4` (4501) receipt while the public Mac product page already reported `1.0.5`, a concrete example of that lag. For anything the receipt cannot answer — queue position, review state, a version you have not received — read App Store Connect or the platform-specific public product page.

A successful CI upload reaches App Store Connect/TestFlight; public App Store release remains a separate App Store Connect action.

While a version sits in **Waiting for Review**, preserve its queue position by
default. An explicitly authorized correction before public release may replace
that unreleased version with a new build: record the reason and review-queue
reset in the version decision, withdraw the pending submission, then verify the
exact replacement association and resubmission. Unrelated follow-up work belongs
in a later patch. Once the version is public, changed executable content requires
a new patch under [Choosing a version](#choosing-a-version).

**A rejection is the opposite case, and it moves the tag.** A rejected version keeps its `MARKETING_VERSION`, so the replacement ships under the same Apple version — and rule 6 below requires the tag to match that version exactly. Re-pointing `apple-v<VERSION>` at the fix commit and force-pushing is therefore the intended path (CI derives the build number from `run_number * 100 + run_attempt`, so it stays monotonic across re-tags). The cost is that the tag no longer identifies the commit that produced the build already in the store: after a re-tag, that commit is recoverable only from the earlier workflow run for the same tag (`gh run list --workflow=apple-release.yml`). Record it in the changelog entry rather than relying on the tag.

**Submitting is per platform, and the portal will not tell you that.** `심사에 추가`
on the iOS version creates an *iOS* submission draft; doing it on macOS creates a
*second, separate* draft. The panel's back link shows both ("iOS 제출 초안(1개)",
"macOS 제출 초안(1개)") and each needs its own `심사를 위해 제출`. Submitting one and
walking away leaves the other sitting in `제출 준비 중` looking done — which is the
same trap as reading an approval mail without its `(iOS)` / `(macOS)` suffix.

**An App Store Connect session expires mid-edit and the UI does not say so.** The
save button turns red with an error glyph and nothing explains why; the requests
behind it are `401` on `PATCH /iris/v1/appStoreVersionLocalizations/…`. It looks
exactly like a validation failure on the field you just typed. Check the network
panel before hunting for a bad field, sign in again in the same tab, and press
save once more — unsaved edits survive the re-auth, so nothing has to be retyped.
Then reload and re-read every locale: a save that failed this way leaves the form
looking correct while the server still holds the previous text.

1. Confirm Apple `MARKETING_VERSION` matches between `apple/project.yml` and the Xcode project mirror (`pnpm verify-version` checks this).
2. Run the Release build and App Store archive verifier described in `AGENTS.md`.
3. For a coordinated iOS + macOS delivery, tag and push `apple-v<APPLE_VERSION>`; CI archives and uploads both to TestFlight. For a macOS-only delivery, dispatch `apple-release.yml` on the reviewed commit with `release_version=<APPLE_VERSION>`, `platform=macos`, and `upload=false` to prepare the signed candidate. Use `upload=true` only for the authorized App Store Connect delivery. A manual run does not publish a GitHub Release; do not push an Apple tag for a single-platform delivery because tags still build and upload both platforms.

CI owns `CURRENT_PROJECT_VERSION` — `apple-release.yml` injects `github.run_number * 100 + github.run_attempt` into both archive steps, so the build number rises on every run and ASC never sees a duplicate `(version, build)` pair. Do not bump it by hand; the value in `apple/project.yml` is only a local-build default.

#### Apple release toolchain (ITMS-90725)

iOS 2.2.1 build 12201 (2026-11-20) was archived on `macos-15` with Xcode 26.3
and App Store Connect flagged ITMS-90725: from April 2027 iOS and iPadOS
uploads and submissions must be built with the iOS 27 SDK (Xcode 27+).
The iOS and macOS release jobs and the Apple product CI builds now use
GitHub's hosted [Xcode 27 image](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md).
Both tag and manual release archives check the selected Xcode and the SDKs
before importing signing assets. A manual iOS dispatch can still select
`ios_runner: self-hosted-xcode27` for the fallback. Register that runner for
exactly one job, with the label `agentdeck-xcode27`, and let it deregister when
the job ends.

The fallback job runs as the maintainer's user, so it must not touch that user's state:
Xcode is chosen with `DEVELOPER_DIR` (no `sudo xcode-select`), the signing
keychain is prepended to the saved search list and the list is restored by
`apple/scripts/cleanup-ci-signing-assets.sh`, only provisioning profiles the
job added are removed, and the ASC key lives in `$RUNNER_TEMP/private_keys`
(`API_PRIVATE_KEYS_DIR`), never `~/private_keys`. The step fails unless the
selected Xcode and SDKs meet the minimum. [#811](https://github.com/puritysb/AgentDeck/issues/811)
tracks the migration. Apple’s April 2027 notice specifies the iOS, iPadOS and
watchOS 27 SDKs. The macOS archive uses the same Xcode toolchain.

#### Store media keeps its richness

**Replace only the media that has gone stale; never leave a listing poorer than
the version before it.** macOS 2.1.1 dropped the 28-second preview because its
second half showed the removed Collaboration panel, and replaced four
aquarium screenshots with two synthetic Work captures. Both reasons were
correct, but the result shipped through 2.2.0: no video and a text-heavy first
screenshot on the Mac App Store, while the still-accurate aquarium captures and
the accurate first half of the video sat unused in
`apple/appstore-submission/`. A media selection therefore starts from the
previous version's set and the full asset inventory (`screenshots/<locale>/<platform>/`,
`previews/<platform>/`), removes each item only for a stated reason (it shows a
removed or changed feature), and replaces it in the same selection — a removed
preview is re-recorded from the current build (`RECORDING_RUNBOOK.md`, demo
feed `scripts/appstore-demo-orchestrator.mjs`), not dropped. Lead with the live
aquarium and the attention flow; feature captures such as Work follow it. Record
the before/after counts per platform and locale in the release decision.

The [next macOS media selection](apple/appstore-submission/macos-next/selection.json)
contains the re-recorded aquarium preview and seven ordered screenshots per
locale. It starts with the current Aquarium, attention, connected devices,
CI context and native Work attention captures, then reuses the wide and compact
Work captures. The public macOS 2.2.0 listing has two screenshots and zero
previews in each of English, Korean and Japanese. This candidate adds five
screenshots and one preview to each locale.

When the next macOS version is decided, bind this selection to its exact
version in the guarded release workflow. After uploading to that editable
version, run `asc-certificates.yml` with `store-status` and verify the order,
counts, processing state and five-second preview poster before submitting
for review.

#### Guarded Apple review delivery

The `asc-certificates.yml` maintenance workflow supports authorized Apple review
delivery through Apple's official API. Credentials remain in GitHub Actions.
The app (`6784822497`) is fixed; `release_platform` is allow-listed to `MAC_OS`
or `IOS` (default `MAC_OS`). New iOS mutations are scoped to the 2.0.0 prepare/submit
operation and never inherit the legacy macOS replacement exception. The caller supplies an
exact supported product version, processed build greater than `9201`, and
successful upload run. The workflow verifies that the upload run, CI-derived
build number and retained artifact all belong to the same reviewed source
commit. A prepared repository copy section for that exact version is required.
The legacy 1.9.2/build-9201 replacement exception does not authorize replacing
another candidate or modifying an active unrelated submission.

1. Complete the source, exported-artifact and runtime checks, upload the selected platform
   candidate, and read its actual CI build number and ASC processing state.
   An upload alone does not submit it for review.
2. Dispatch `asc-certificates.yml` on the same reviewed source with
   `action=release-prepare`, `release_platform=MAC_OS|IOS`, `release_version=<exact version>`,
   `release_build=<actual build number>`, and `release_run=<successful upload run ID>`.
   Preparation reads the exact version's English, Korean and Japanese What's New
   fields from `docs/appstore-metadata-draft.md` and the marked platform-specific Notes field
   from `apple/APP_REVIEW_NOTES.md`. For a new version, it carries required text
   and review-contact metadata from the latest released version of that platform, only when
   no other version or submission of that platform is in flight. For 2.0.0 it
   uploads the exact selected, checksummed screenshots and previews from
   `apple/appstore-submission/media-2.0.0-selection.json`, replaces only that draft
   display set, and verifies processing is COMPLETE, identities, checksums and order.
   The version-specific JSON supplies full descriptions and promotional text.
   Other versions verify inherited screenshot/preview coverage. It associates
   the exact valid build and selects automatic release after approval. Missing
   media or asynchronous processing must be resolved before continuing. It refuses an unexpected build association and reads the result back.
3. After successful preparation, dispatch the same source and all three target
   inputs with `action=release-submit`. It rechecks provenance, copy, build, media
   and release setting, accepts only a draft containing exactly that version,
   then submits and reads back the state. Other submissions are never cancelled
   or edited. Re-reading an already submitted matching target does not resubmit it.
4. Record the workflow, source, version, build, submission identity and measured
   review state. `WAITING_FOR_REVIEW` or `IN_REVIEW` is submitted, not public;
   confirm `READY_FOR_SALE` separately before reporting a live release.

For a maintainer-authorized replacement of a pending build, use
`action=release-replace-prepare` instead of step 2, with the same new-build inputs
plus `previous_build=<exact old build>` and
`previous_submission=<exact old submission UUID>`. Finish the new artifact's
acceptance before dispatch. The operation verifies its upload provenance,
processed build, required metadata and media before touching the old submission.
It requires the old submission to contain only the same macOS version and still
reference the specified older build. It cancels only that submission through
[Apple's review-submission API](https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-reviewsubmissions-_id_),
waits for `COMPLETE` and `DEVELOPER_REJECTED`, rechecks the association, and attaches
the new build before preparing the current copy. Resubmit using step 3; this
restarts the review queue. Other active submissions, changed associations,
public versions and uncertain cancellation outcomes stop the operation. Re-run
only after reading back the same target; an already attached new build does not
cancel a new submission.

To replace a pending version with a **newer version number**, use
`action=release-supersede-prepare` with the same inputs plus
`previous_version=<exact pending version>`. App Store Connect keeps one
unreleased macOS version per platform. Therefore, after the same checks and the
same bounded cancellation, the canceled version record is renumbered and given the
new build in one PATCH. The operation then prepares the new version's copy. It
refuses when the only unreleased version is neither the pending version nor the
target version, and when the old build association has changed. A re-run after
the renumbering checks only the result. Resubmit using step 3.

A missing response is an unknown outcome: read back the state before retrying.
Do not overlap dispatches or create a second submission to work around an
uncertain response. An authorization error means this API key lacks the needed
access; use the already authorized signed-in portal rather than broadening key
permissions as part of a routine delivery.

#### Dot development and Store builds

Both Apple targets use one source tree. Standard `Debug` and `Release` configurations
exclude Dot entirely; the default `AgentDeck_macOS` / `AgentDeck_iOS` schemes archive
`Release`. `AGENTDECK_APP_STORE` remains the macOS safety invariant in every configuration,
including previews; it is not a feature switch and never licenses a helper/subprocess.

| Configuration | Dot | Purpose |
|---|---|---|
| `Debug` / `Release` | Excluded | Normal development / App Store candidate |
| `DotPreviewDebug` / `DotPreviewRelease` | Compiled in | Explicit local Dot development, including optimized verification |

Select `AgentDeck_DotPreview_macOS` or `AgentDeck_DotPreview_iOS` in Xcode for Dot work.
They use the same targets, sandbox rules and bundle identity; these are development
configurations, not a second distributed app. Installing a preview can replace the
ordinary local app, so use isolated verification output rather than installing it
alongside the Store app. No Cloudflare backend is created by these configurations.

`apple/project.yml` owns `AGENTDECK_DOT_CONDITION`, `AGENTDECK_DOT_SUPPORT` and source/resource
exclusions. Only preview configurations define `AGENTDECK_DOT_PREVIEW`; default builds
exclude `Dot*.swift` and `dot-mcp-contract.json`. Dot integration boundaries in shared
Swift files compile conditionally. Incoming Dot fields from an external daemon are
ignored by Store clients; the Store daemon emits `dot: null` to clear old companion
state. Old Dot configuration/Keychain data is neither read nor resumed by that build.

Keep new native Dot code (including a future Cloudflare client) in `Dot*.swift` files,
with call sites behind `AGENTDECK_DOT_PREVIEW`. Add any new Dot-only resources to the
same exclusion and artifact check. Do not enable Dot through remote configuration,
UserDefaults, environment variables or a hidden menu in a Store artifact.

```bash
# Run from the repository root. Unsigned builds stay in apple/build/verification/.
bash apple/scripts/verify-build.sh macOS Debug
bash apple/scripts/verify-build.sh macOS Release
bash apple/scripts/verify-build.sh macOS DotPreviewRelease
bash apple/scripts/verify-build.sh iOS Release
bash apple/scripts/verify-build.sh iOS DotPreviewRelease
```

`pnpm verify:changed` runs all of these when build settings or Dot files change, and macOS Debug
(plus iOS where reached) for other Apple edits. `--with-hosted` runs every variant. Apple CI tests
Store and preview macOS builds, builds macOS Release, and builds both optimized iOS variants. Each app is
checked by `apple/scripts/verify-dot-build.py`: build identity, compiled Dot markers
(including Xcode's Debug dylib), and the MCP resource must match the selected variant.
The release archive verifier always requires **excluded**, so a preview archive cannot
pass the upload gate even if it has valid distribution signing. Release commands also
pin `-configuration Release`. Enabling Dot for public distribution requires an explicit
source/configuration change, complete acceptance and a newly reviewed app release.

**Local builds**

```bash
bash scripts/build-apple-release.sh --ios     # local iOS build
bash scripts/build-apple-release.sh --macos   # local macOS build
bash scripts/build-apple-release.sh --all     # both + TestFlight upload
```

**Identity and signing**

- **Bundle ID**: `bound.serendipity.agent.deck` (App Store Connect 앱명: "AgentDeck Dashboard"). The Stream Deck **plugin UUID** `bound.serendipity.agentdeck` (no suffix) is a separate, immutable identifier and is unrelated to the app bundle ID.
- **Team**: 조직 `QF36NDHYHD` (Serendipity Bound) — 2026-07-10 개인 팀(R22679GY5Z)에서 이관. 2026-08-10부터 archive/export는 조직 전용 Distribution `.p12`와 명시적 App Store profiles를 쓰는 **manual signing**이다. ephemeral runner의 automatic signing이 release job마다 DEVELOPMENT 인증서를 새로 만들어 계정 상한을 세 차례 소진했기 때문이다. ASC API key는 업로드, 인증서 관리, 상태 조회와 위의 제한된 심사 제출에 사용하며 runner 밖으로 복사하지 않는다.
- **CI**: `.github/workflows/apple-release.yml` — `apple-v*` 태그 → macOS-15 runner → archive → TestFlight 업로드.
- **WeatherKit is enabled on the App ID in TWO places, and the entitlement proves only one of them.** In the developer portal, `bound.serendipity.agent.deck` carries WeatherKit under **Capabilities** (what the provisioning profile and the `com.apple.developer.weatherkit` entitlement reflect) and, separately, under **App Services** (what actually authorizes the JWT the framework mints at request time). With only the first, every build — dev or App Store, entitlement present, profile correct — has `WeatherService.weather(for:)` throw, and the Dashboard silently falls back to the MET Norway feed with *that* provider's attribution. That is what App Review saw on macOS 1.2.0 (5801) and why it asked, under Guideline 5.2.5, for proof of the ` Weather` mark: the mark is drawn only from a successful WeatherKit response, so it was on no screen anywhere, ours included (measured 2026-09-02 on a Debug build whose embedded profile carried `weatherkit=true`). The App Services toggle is account state, not binary state — flipping it needs no new build, and no profile regeneration — but it is also invisible from the repository, so check it first whenever the pill reads `MET Norway` on a Mac with a location set. `refreshNativeWeather` now logs the thrown error to `swift-daemon.log`.
- **Secrets**: `APPLE_DISTRIBUTION_CERTIFICATE_BASE64`, `APPLE_INSTALLER_CERTIFICATE_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, iOS/macOS profile secrets, plus `ASC_API_KEY_ID` / `ASC_ISSUER_ID` / `ASC_API_KEY_BASE64` for the bounded ASC operations above. Step-by-step setup and no-upload dry-run: [docs/asc-cert-setup.md](docs/asc-cert-setup.md).

**Privacy-preserving usage analytics**

AgentDeck does not ship an analytics SDK or send product events to an AgentDeck server. Use Apple's opt-in, privacy-thresholded aggregate reports instead. Creating either kind of analytics report request (`init` or `snapshot`) requires an **Admin** API key. After a request exists, Admin, Finance, or Sales and Reports access can download its reports. The script accepts the release-secret names above or the shorter `ASC_KEY_ID` / `ASC_KEY_BASE64` aliases used by other maintenance scripts.

```bash
pnpm analytics:apple -- status                         # read-only: show requests
pnpm analytics:apple -- init                           # Admin: ongoing reports
pnpm analytics:apple -- snapshot                       # Admin: all available history
pnpm analytics:apple -- fetch --request REQUEST_ID --days 30
```

Run `snapshot` once when onboarding an existing app, save the returned request id, and fetch that id to capture all historical data Apple makes available. Keep the `ONGOING` request for new daily batches. Apple normally needs 1–2 days to produce a new request. `--days` filters **report processing dates**, not the event dates inside the downloaded rows, so it does not limit a snapshot to the last 30 days. Exports land under the gitignored `reports/app-store-connect/` directory. Usage rows represent only users who enabled sharing with Apple and developers, and low-volume rows can be absent because Apple applies privacy thresholds; treat these as directional retention signals, not a census. Re-run `fetch` regularly because Apple can add late-arriving or corrected batches.

### Android (Google Play + APK)

1. Confirm the Android `versionName` remains on the shared compatibility major and increment `versionCode`. Play refuses any upload whose `versionCode` is not strictly higher than the live one.
2. Follow `.agents/workflows/build-android.md` for the signed release APK.
3. Tag and push `android-v<ANDROID_VERSION>` to create the GitHub Release. CI's Play upload stays gated by `ANDROID_PLAY_ENABLED` and its service-account secret, so in practice the AAB is built locally (`./gradlew bundleRelease`) and uploaded through the console — see [marketplace/play/LISTING.md](marketplace/play/LISTING.md) for the runbook, including that saving a release is not submitting it and that release notes keep only the first language across a save.

### ESP32 firmware

1. Confirm `FIRMWARE_VERSION` remains on the shared compatibility major and run the relevant PlatformIO/hardware verification.
2. Confirm the `esp32-release.yml` build matrix still covers **every board marked Shipping** in the ESP32 board table of [docs/hardware-compatibility.md](docs/hardware-compatibility.md). A Shipping board absent from the matrix ships no firmware at all, and nothing else fails — the release simply comes out short, which is how `t_embed`, `t_display_pro` and `esp32_c6_147` had no binaries in `1.0.1`.
3. Tag and push `esp32-v<ESP32_VERSION>`.

**Ordering is forced when a round also ships the flasher or the CLI.** Both
consume the release's `manifest.json` and merged images, so those must exist
first:

1. `esp32-v<next>` — publishes `agentdeck-<board>-merged.bin` and `manifest.json`.
2. Push to `master` — `test-report.yml` resolves that tag, downloads the
   `webFlash` boards' merged images into `_site/flash/fw/<tag>/`, verifies each
   sha256 against the manifest, and deploys `/flash/`. Before an esp32 release
   with a manifest exists, this step states that the release predates the
   merged-image pipeline and the page deploys with no firmware — it says so in
   the user's own language rather than failing the whole site.
3. `npm-v<next>` — `agentdeck esp32 flash`, which reads the manifest from the
   **Release**, not from Pages (it is not in a browser, so CORS does not apply,
   and Pages can lag a firmware cut by a whole master push).

**A flash-size change in `shared/src/esp32-boards.ts` makes that order mandatory
rather than merely preferable.** The write-time preflight compares the release
manifest's geometry against the board SSOT with **strict equality**, in both
directions — because the two are descriptions of the same board from sources
that are supposed to agree, and because it is the only size check left on a
board whose flash id cannot be read (a stubless TTGO answers `0xffffff`). So
between an SSOT flash-size edit and the Pages redeploy that carries the matching
manifest, the browser flasher refuses that board with `image-geometry-mismatch`.
That is the guard working, not a regression: cut the `esp32-v*` release first,
then push master.

Assets are named by the board's **canonical id** (`agentdeck-<board>.bin`) — the string the firmware reports as `device_info.board` and the one `agentdeck esp32-ota <target>` resolves, so a downloaded file is directly the OTA target. The PlatformIO env is a separate namespace and appears only in the notes table. The release notes are rendered from the built artifacts rather than a second hand-written list, so a board that built cannot be missing from the table describing it. `fail-fast` plus the release job's `needs: build` mean a partial firmware set never publishes.

### Stream Deck plugin

**Current verified delivery, 2026-10-03: 1.6 is public.** Maker Console's approved
1.6 was released after the recorded physical acceptance, and the public listing
reports Version 1.6 (Oct 3, 2026), 758.41 KB. See the
[current listing receipt](marketplace/elgato/LISTING.md#16-published-and-public-2026-10-03).
The older 1.4 review entry was not published. The following records are historical.

`1.0.2` was approved and published on 2026-07-28, `1.0.3` — the Windows compatibility correction — on 2026-07-31, and `1.0.4` on 2026-08-05. `1.0.5` was published on 2026-08-10T18:03:56Z. **`1.0.6` was published on 2026-08-18T16:46Z** and was then the latest public version at [AgentDeck on the Elgato Marketplace](https://marketplace.elgato.com/product/agentdeck-dce3806b-176e-40f2-be7d-e029bec0f464) — the product page's `versions` payload reports `status: published` and `latest_version_number: 1.0.6`. For `1.0.5` the uploaded CI artifact was the `streamdeck-v1.0.5` GitHub Release asset (`SHA-256 5cde49b7f79a2551c04113d1662b59720de3caa7929e2e8072dbcb3e458f6528`), not a locally rebuilt package; the same rule applies to every submission. The Marketplace's **monotonic-version rule applies** — every subsequent submission needs a version above the latest published version, and same-version resubmission (which pre-publication review revisions allowed) is unavailable once that version is published. **`1.2` was approved on 2026-09-02T09:31Z and published at 2026-09-02T21:39:41Z** (2026-09-03 KST) from Maker Console's Versions tab (`Release` on the *Ready to publish* row — one press, no confirmation dialog; the row reads *Published* immediately and the public payload follows). It had been uploaded with auto-publish off so the DRM-processed build could go through the encoder review loop (docs/streamdeck-layout.md) first; that loop was skipped on the owner's instruction, so any encoder regression reported against 1.2 should be checked on the Marketplace-served build before anything else.

The live version is verifiable without signing in to the Maker Console: the product page is a client-rendered SPA, but its Next.js payload carries the version array verbatim, so `curl -s <product-url> | grep -oE '\\"versions\\":\[.{0,1200}'` reports `version_number`, `status`, and `publish_date` for every submission. Check it there before writing a release-status claim into this file — a portal upload that succeeds leaves no trace in the repository, which is exactly how these paragraphs fell a version behind between 2026-07-31 and 2026-08-06.

1. Confirm the main manifest and embedded profile snapshots match the Stream Deck package version as `X.Y.Z.0`.
2. Follow `.agents/workflows/build-plugin.md`, then run `pnpm package` — this validates with Elgato's official CLI (pinned as the `@elgato/cli` devDependency) before packing, so a local failure is a submission the Marketplace would have rejected.
3. Upload to the Elgato Maker portal and tag `streamdeck-v<STREAMDECK_VERSION>` when actually submitted/released.

`streamdeck-release.yml` runs on the tag: it validates, packs, attaches the `.streamDeckPlugin` to a GitHub Release, and uploads it as a build artifact. The Maker-portal upload itself stays manual — Elgato has no submission API.

**2026-09-15 follow-up:** Maker Console approved 1.3 and the authorized Release
action changed its row to Published. Public-page propagation was not immediate;
see [the current listing receipt](marketplace/elgato/LISTING.md). Apple 1.3.2
is independently READY_FOR_SALE on both platforms in
[ASC status run 34909305043](https://github.com/puritysb/AgentDeck/actions/runs/34909305043).

### Ulanzi plugin

**Current verified delivery, 2026-10-03: 1.6.0 is public.** The published-work
record and normal public listing both show 1.6.0, D200/D200H/D200X, without Dial.
No further upload was needed. See the
[current listing receipt](marketplace/ulanzi/LISTING.md#160-public-listing-verification-2026-10-03).
The following records are historical.

`1.0.3` was uploaded on 2026-08-07 and **published on or before 2026-08-24** — the first AgentDeck version ever live on this Marketplace. `1.0.4` was **submitted the same day** as a *Create review version* (D200X keypad, the three agents the published build predates, three new locales, `AI` sub-category, restored seven-language copy, refreshed media); 1.0.3 keeps serving while it is reviewed, verified on the public page after the press. **`1.0.5` replaced that review record in place on 2026-08-25**, so 1.0.4 never reached a user: the Ulanzi Studio team reported macOS Gatekeeper flagging `resvgjs.darwin-arm64.node` on Apple Silicon, and 1.0.5 removes every native binary by moving the rasterizer to `@resvg/resvg-wasm`. Replacing rather than stacking a second review version is the path Ulanzi confirmed on 2026-08-08 ("it's also possible to re-edit and update the file"), and it is the right one here because the reviewer was testing the very build that was wrong. 1.0.5 was in turn replaced in place by **1.2.0 on 2026-09-02**, and **1.2.0 was published within a day**: on 2026-09-03 the public listing reads `Version：1.2.0`. Note the Ulanzi page is client-rendered — `curl` returns no version string at all, so this one is read in a browser (or with the extension's DOM tools), unlike the Elgato payload above.

**An update is a new review version, not an edit of the live listing.** The portal was rebuilt some time between 2026-08-08 and 2026-08-24: the published card's pencil now opens *Create review version*, which states that "the published version stays unchanged and remains available until the new version is approved". That retires the old rule that a version under review must not be touched — it applied when the record under review *was* the only record. The live 1.0.3 listing keeps serving downloads while 1.0.4 is reviewed.

The rebuilt form also changed what a submission carries. Recorded here because the portal is the only place these constraints exist: cover **1:1**, banners **3:2** (1 required, up to 3), main file ≤50 MB, `Name` 40 / `Summary` **300** / `Detailed introduction` **1000** characters **per language across all seven** (中文 · English · German · Japanese · Korean · Portuguese · Spanish, with a *Copy English to current* button), plus category, unique ID, update note, supported languages/devices (D200 · D200H · D200X · Dial) and systems (Windows · macOS Apple Silicon · macOS Intel).

Two facts about the live record, read from that form on 2026-08-24 and both worth fixing in the 1.0.4 submission: its sub-category is **Office** (the AI-agent plugins next to it — Codex Micro, Claude Code Usage — sit under **AI**), and every one of the seven `Summary`/`Detailed introduction` pairs holds the same single sentence (English: 51 of 300 and 51 of 1000 characters). The full seven-language copy this repository already carries in [marketplace/ulanzi/LISTING.md](marketplace/ulanzi/LISTING.md) is not what is published.

1. Confirm both Ulanzi package and marketplace manifests match each other.
2. Run `pnpm --filter @agentdeck/plugin-ulanzi package`, upload the artifact, and tag `ulanzi-v<ULANZI_VERSION>` when actually submitted/released. **The tag follows the submission, and that ordering is deliberate** — state 4 above is the one nothing in this repository records, so the tag is what records it; tagging first creates a tag for a version that may never be submitted.
3. **Uploading the ZIP re-enables every Supported device, `Dial` included.** The form parses the manifest and fills `Version` correctly (verified 1.0.5), then silently turns the whole device set back on. We do not implement the Dial's encoders, so it must be switched off by hand — and selected/unselected are only weakly distinguishable on screen, so read `document.querySelectorAll('button.toggle')` and check `className.includes('selected')` rather than trusting the screenshot.
4. **A toast is not a server write.** Re-open the dialog afterwards and read the values back: the main file must show a *new* CDN hash (`<32-hex>.zip`), never a local filename and never the previous version's hash.

`ulanzi-release.yml` runs on the tag and produces/attaches
`dist/com.ulanzi.ulanzistudio.agentdeck.ulanziPlugin.zip` the same way. The
archive basename deliberately matches its single top-level `.ulanziPlugin`
folder because the Marketplace rejects any other filename/root pairing. The
Marketplace upload stays manual.

The plugin declares **one** dynamic action; its keys reflow by agent state. Every localization file's `Actions` array is index-mapped onto `manifest.json`'s, so adding entries silently mislabels the action in the palette — `plugin-ulanzi/src/__tests__/manifest-localization.test.ts` gates that alignment.

## Marketplace plugins are thin clients

Stream Deck and Ulanzi plugins connect to the AgentDeck daemon on port 9120; they do not embed or spawn it. Marketplace listings must state that AgentDeck must be available through `npx @agentdeck/setup` or the macOS app. Do not bundle the daemon into a plugin or silently modify shell configuration from a marketplace install.

## Historical Apple identity change

The Apple app moved from the retired `bound.serendipity.agentdeck.dashboard` record to `bound.serendipity.agent.deck` in 2026-06. That new identity legitimately restarted App Store version/build numbering. It did not reset npm, Android installs, or any other existing external identity. Preserve this distinction in future migrations.
