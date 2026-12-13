#!/bin/bash
# Rebuilds the AgentDeck intro film, its store App Preview cuts, poster, GIF, promo
# stills and the 2.4.0 store screenshots from an island recording. macOS only.
#
#   bash scripts/intro-film/capture-island.sh <Debug AgentDeck.app>   # once; takes over the main display
#   bash scripts/intro-film/build.sh                                  # everything else
#
# Needs `pnpm install && pnpm build` (the key and matrix renderers) and ffmpeg.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
HERE="$ROOT/scripts/intro-film"
WORK=${INTRO_WORK:-$ROOT/dist/intro-film}
export INTRO_WORK=$WORK
TAKE=${INTRO_TAKE:-$WORK/island-take.mov}
M=$ROOT/docs/media/current
P=$ROOT/apple/appstore-submission/macos-240/previews
[ -f "$TAKE" ] || { echo "no recording at $TAKE: run capture-island.sh first" >&2; exit 1; }
mkdir -p "$WORK/assets" "$WORK/out" "$WORK/cap/full" "$WORK/cap/top"
cd "$ROOT"

# 1. The recording as frames: the whole laptop crop, and the band around the island
#    at full resolution for close-ups (2560x1440 pt recorded at 4096x2304).
rm -f "$WORK"/cap/full/*.jpg "$WORK"/cap/top/*.jpg
ffmpeg -v error -y -i "$TAKE" -filter_complex \
  "fps=30,split[a][b];[a]crop=3548:2304:274:0,scale=1664:1080:flags=lanczos[f];[b]crop=1440:1152:1328:0[t]" \
  -map "[f]" -q:v 3 "$WORK/cap/full/%05d.jpg" -map "[t]" -q:v 2 "$WORK/cap/top/%05d.jpg"
echo "recording frames: $(ls "$WORK/cap/full" | wc -l | tr -d ' ') (render.mjs CAP.frames must match)"

# 2. Published photographs and the Mac Dashboard capture.
python3 "$HERE/prepare-photos.py" "$WORK/photos"
ffmpeg -v error -y -i docs/media/current/macos-working.png -vf scale=1920:-1 -q:v 3 "$WORK/assets/aquarium.jpg"

# 3. Key, dial and pixel-matrix frames from the canonical renderers.
node_modules/.bin/tsx "$HERE/bake-devices.mts" "$ROOT" "$WORK/devices.json"

# 4. Compose: three locales x four segments in parallel, then join.
pids=()
for loc in en ko ja; do for seg in "0 20" "20 39" "39 58" "58 77"; do
  set -- $seg; node "$HERE/render.mjs" $loc $1 $2 "$WORK/out/$loc-$1.mp4" & pids+=($!)
done; done
for p in "${pids[@]}"; do wait $p; done

for loc in en ko ja; do
  for s in 0 20 39 58; do echo "file '$WORK/out/$loc-$s.mp4'"; done > "$WORK/out/$loc.txt"
  ffmpeg -v error -y -f concat -safe 0 -i "$WORK/out/$loc.txt" -c copy "$WORK/out/master-$loc.mp4"
  suffix=$([ $loc = en ] && echo "" || echo ".$loc")
  ffmpeg -v error -y -i "$WORK/out/master-$loc.mp4" -c:v libx264 -preset slow -crf 21 -pix_fmt yuv420p \
    -profile:v high -movflags +faststart -an "$M/agentdeck-intro$suffix.mp4"
  # Store App Preview: the island chapter only, 29.9 s, with the silent stereo track App Store Connect expects.
  mkdir -p "$P/$loc"
  ffmpeg -v error -y -ss 4.6 -t 29.9 -i "$WORK/out/master-$loc.mp4" -f lavfi -t 29.9 -i anullsrc=r=44100:cl=stereo \
    -vf "fade=t=out:st=29.3:d=0.6" -c:v libx264 -preset slow -crf 17 -pix_fmt yuv420p -profile:v high -r 30 \
    -c:a aac -b:a 128k -shortest -movflags +faststart "$P/$loc/03-island-tour.mp4"
done
node "$HERE/captions.mjs" "$M"

# 5. Poster, README excerpt and promotional stills.
ffmpeg -v error -y -ss 11.0 -i "$WORK/out/master-en.mp4" -frames:v 1 -vf scale=1280:-1 -q:v 3 "$M/agentdeck-intro-poster.jpg"
ffmpeg -v error -y -ss 7.6 -t 8 -i "$WORK/out/master-en.mp4" \
  -vf "fps=10,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160[p];[b][p]paletteuse=dither=sierra2_4a" \
  "$M/agentdeck-intro-preview.gif"
for t in 11.0:notch 23.0:recent-work 55.0:surfaces 61.5:stream-deck; do
  ffmpeg -v error -y -ss ${t%%:*} -i "$WORK/out/master-en.mp4" -frames:v 1 -q:v 2 "$M/agentdeck-promo-${t##*:}.jpg"
done

# 6. Store screenshots from the same recording, and the preview pins.
python3 scripts/frame-macos-240-screenshots.py "$TAKE"
python3 - "$P" <<'PY'
import hashlib, json, os, subprocess, sys
root = sys.argv[1]; out = []
for loc in ('en', 'ko', 'ja'):
    f = os.path.join(root, loc, '03-island-tour.mp4')
    probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height,r_frame_rate',
                                       '-of', 'json', f], capture_output=True, text=True).stdout)
    out.append({'file': f'previews/{loc}/03-island-tour.mp4', 'locale': loc, 'sha256': hashlib.sha256(open(f, 'rb').read()).hexdigest(),
                'bytes': os.path.getsize(f), 'durationSeconds': float(probe['format']['duration']), 'streams': probe['streams'],
                'source': 'intro film master, 4.6 s to 34.5 s (the recorded island chapter), 0.6 s fade out, silent AAC stereo'})
json.dump(out, open(os.path.join(os.path.dirname(root), 'preview-sources.json'), 'w'), indent=2); print('pinned', len(out))
PY
