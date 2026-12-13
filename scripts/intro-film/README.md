# AgentDeck intro film

A 77-second introduction in English, Korean and Japanese.
1. A generic MacBook screen, then the camera moves into the notch. There the
   real Session Island takes a request and answers it, shows a done notice,
   opens Recent Work and changes its settings.
2. The camera pulls out to the states every agent shares.
3. Photographs of every surface on the desk.
4. A Stream Deck+ and a Ulanzi D200H answering from a key.

## Rebuild

There are two steps, both on macOS:

```bash
# 1. Film the island. This takes over the main display for about a minute, so
#    run it only when nobody is using the Mac.
xcodebuild -project apple/AgentDeck.xcodeproj -scheme AgentDeck_macOS -configuration Debug \
  -destination 'platform=macOS' -derivedDataPath <scratch>/dd build
bash scripts/intro-film/capture-island.sh <scratch>/dd/Build/Products/Debug/AgentDeck.app

# 2. Everything else (needs pnpm install && pnpm build).
bash scripts/intro-film/build.sh
```

| Output | Where |
|---|---|
| Web films, captions, poster, README GIF, promo stills | `docs/media/current/agentdeck-intro*`, `agentdeck-promo-*` |
| Store App Preview cuts (4.6–34.5 s, the recorded island chapter) | `apple/appstore-submission/macos-240/previews/<locale>/` |
| Store screenshots 05–07, frames of the same recording | `apple/appstore-submission/macos-240/screenshots/<locale>/macOS/` |

Intermediate files go to `dist/intro-film/` (set `INTRO_WORK` to move them).

## What is real and what is drawn

- **The island is a screen recording of the real app.** `capture-island.sh` does the following:
  - Quits the installed AgentDeck and launches a Debug build with
    `-AgentDeckScreenshotURL` (pinned to `island-feed.mjs`) and
    `AGENTDECK_NOTCH_SIMULATE=1`. The island then sits where a MacBook's camera
    housing would.
  - Covers the display and its menu bar with `make-backdrop.py`'s neutral
    wallpaper (`backdrop.swift`).
  - Records with `screencapture -v -C`, so the cursor in the film is the real one.
  - Presses the real buttons through Accessibility (`island-click.swift`):
    Allow once, open the island, Island Settings, Always Show, back.

  The app answers the feed itself (`select_option`), and the session resumes. It
  relaunches the installed app afterwards.
- **The feed is fictional.** There are seven example sessions, one request, one
  Antigravity turn that finishes, usage, and Recent Work served at
  `/apme/activity`. Debug builds read Recent Work from the pinned capture port
  (`NotchRecentWork.captureFeedPort`), so no task from this Mac reaches the frame.
- **The device scenes are photographs** already published in `docs/media/`
  (`prepare-photos.py` trims their letterboxing). The Mac card is the Dashboard
  capture `docs/media/current/macos-working.png`.
- **Keys and pixel matrices** in the states and Stream Deck scenes come from the
  renderers the devices use (`bake-devices.mts`).
- **Drawn by `render.mjs`:** the laptop body, camera moves, the amber wave,
  transitions and captions, styled from `design/tokens.css`.

The app UI is English only. The Korean and Japanese films translate the captions,
not the app.

## Notes

- **Display names:** the island settings page lists this Mac's real display names.
- **Done notice:** it opens only for a turn whose end is known. Over a plain feed
  only Antigravity reports that: working for 15 s or more, starting after the
  app's first roster, then idle.
- **Stale feed:** the app treats a feed that is silent for about 25 s as stale, so
  the feed repeats itself every 5 s.
- **Renderer:** native `@resvg/resvg-js` (from `bridge/`) is required. Don't wrap
  the recording in a nested `<svg>`: resvg mis-clips one several thousand pixels
  wide at close zoom.
- **Timings:** if you retake, check the event times. `render.mjs` maps film time to
  recording time in `SEGS`, so adjust `SEGS`, `camKeys` and the cue table in
  `captions.mjs` together.
