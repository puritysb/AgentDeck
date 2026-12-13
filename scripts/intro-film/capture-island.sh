#!/bin/bash
# Films the real Session Island on this Mac's main display for the intro film.
#
#   bash scripts/intro-film/capture-island.sh <debug AgentDeck.app> [out.mov]
#
# What it does, in order. It takes over the main display for about a minute, so
# run it only when nobody is using the Mac:
#   1. Quits the installed AgentDeck (two islands would overlap), remembering to relaunch it.
#   2. Starts island-feed.mjs: fictional sessions, usage and Recent Work only.
#   3. Launches the Debug app pinned to that feed with AGENTDECK_NOTCH_SIMULATE=1,
#      so the island sits where a MacBook's camera housing would be.
#   4. Covers the display, menu bar included, with the neutral wallpaper (backdrop).
#   5. Records the display with the cursor and drives the real buttons through
#      Accessibility: Allow once, open the island, Island Settings, Always Show, back.
#   6. Quits the Debug app, removes the backdrop, relaunches the installed app.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
APP=${1:?debug AgentDeck.app}
WORK=${INTRO_WORK:-$ROOT/dist/intro-film}
OUT=${2:-$WORK/island-take.mov}
PORT=${INTRO_FEED_PORT:-9236}
LEAD=10          # seconds between launch and the feed's epoch
LENGTH=44        # recorded seconds, starting one second before the epoch
mkdir -p "$WORK"
cd "$ROOT"

bash scripts/macos-preflight.sh --accessibility --screen-recording
[ -x "$WORK/island-click" ] || swiftc -O scripts/intro-film/island-click.swift -o "$WORK/island-click"
[ -x "$WORK/backdrop" ] || swiftc -O scripts/intro-film/backdrop.swift -o "$WORK/backdrop"
[ -f "$WORK/backdrop.png" ] || python3 scripts/intro-film/make-backdrop.py "$WORK/backdrop.png"
if lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi

INSTALLED_ARGS=$(ps -axo args= | sed -n 's#^/Applications/AgentDeck.app/Contents/MacOS/AgentDeck ##p' | head -1 || true)
INSTALLED_RUNNING=$(pgrep -f '^/Applications/AgentDeck.app/Contents/MacOS/AgentDeck' >/dev/null && echo 1 || echo 0)
FEED=""; DEBUG=""; BACK=""; REC=""
restore() {
  [ -n "$REC" ] && kill -INT "$REC" 2>/dev/null || true
  [ -n "$DEBUG" ] && kill "$DEBUG" 2>/dev/null || true
  [ -n "$BACK" ] && kill "$BACK" 2>/dev/null || true
  [ -n "$FEED" ] && kill "$FEED" 2>/dev/null || true
  if [ "$INSTALLED_RUNNING" = 1 ]; then
    sleep 1
    # shellcheck disable=SC2086
    open -a /Applications/AgentDeck.app --args $INSTALLED_ARGS || true
    echo "relaunched the installed AgentDeck"
  fi
}
trap restore EXIT

if [ "$INSTALLED_RUNNING" = 1 ]; then
  osascript -e 'tell application "/Applications/AgentDeck.app" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 20); do pgrep -f '^/Applications/AgentDeck.app/Contents/MacOS/AgentDeck' >/dev/null || break; sleep 0.5; done
fi

EPOCH=$(( $(python3 -c 'import time;print(int(time.time()*1000))') + LEAD * 1000 ))
node scripts/intro-film/island-feed.mjs --port $PORT --epoch-ms $EPOCH > "$WORK/island-feed.log" 2>&1 & FEED=$!
sleep 0.5
AGENTDECK_NOTCH_SIMULATE=1 "$APP/Contents/MacOS/AgentDeck" -AgentDeckScreenshotURL "ws://127.0.0.1:$PORT" \
  -AppleLanguages '("en")' -AppleLocale en_US > "$WORK/island-app.log" 2>&1 & DEBUG=$!
"$WORK/backdrop" "$WORK/backdrop.png" $(( LEAD + LENGTH + 10 )) > "$WORK/backdrop.log" 2>&1 & BACK=$!
"$WORK/island-click" $DEBUG point 1280 1180 300 || true

at() {  # wait until <seconds> after the epoch
  python3 -c "import time;time.sleep(max(0,($EPOCH+$1*1000)/1000-time.time()))"
}
at -1
screencapture -v -C -D1 -V $LENGTH "$OUT" > "$WORK/screencapture.log" 2>&1 & REC=$!
C="$WORK/island-click"
at 8.6;  $C $DEBUG click "Allow once" 900      | tee -a "$WORK/clicks.log"
at 13.2; $C $DEBUG point 1280 900 900          | tee -a "$WORK/clicks.log"
at 20.0; $C $DEBUG click "AgentDeck session status" 1000 | tee -a "$WORK/clicks.log"
at 27.0; $C $DEBUG click "Island Settings" 900 | tee -a "$WORK/clicks.log"
at 30.2; $C $DEBUG click "Always Show" 800     | tee -a "$WORK/clicks.log"
at 34.0; $C $DEBUG click "Back to sessions" 800 | tee -a "$WORK/clicks.log"
at 37.2; $C $DEBUG point 1280 1180 1100        | tee -a "$WORK/clicks.log"
$C $DEBUG dump > "$WORK/ax-end.txt" 2>&1 || true
wait $REC || true; REC=""
echo "epoch $EPOCH" > "$WORK/island-take.json.txt"
ls -la "$OUT"
