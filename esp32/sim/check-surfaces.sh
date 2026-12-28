#!/usr/bin/env bash
# Run already-built real render trees. No hardware, daemon or network I/O.
set -euo pipefail
cd "$(dirname "$0")"
audit_out=${1:-sim-out/verification}
for board in box_86 ips35 amoled ttgo; do
  mkdir -p "$audit_out/$board"
  ".pio/build/$board/program" --verify-habitat --page terrarium --outdir "$audit_out/$board"
done
for board in trmnl_75 nm_epd_420_preview lilygo_epd47_notouch_preview lilygo_epd47_preview; do
  mkdir -p "$audit_out/$board"
  ".pio/build/$board/program" --scene pairing-required --out "$audit_out/$board/pairing-required.png"
  # The frame log used to claim 800x480 on every panel. Read the actual
  # dimensions from the PNG IHDR, independent of the board configuration.
  image="$audit_out/$board/task-input.png"
  ".pio/build/$board/program" --scene task-input --out "$image" 2>&1 | python3 -c '
from pathlib import Path
import struct, sys
log = sys.stdin.read()
sys.stderr.write(log)
with Path(sys.argv[1]).open("rb") as png:
    width, height = struct.unpack(">II", png.read(24)[16:])
if f"({width}x{height} e-ink) ok" not in log:
    sys.exit(f"{sys.argv[1]}: expected a {width}x{height} e-ink frame")
' "$image"
done
".pio/build/trmnl_75/program" --scene question-compact --out "$audit_out/trmnl_75/question-compact.png"
for board in ips10 t_embed t_display_pro; do
  mkdir -p "$audit_out/$board"
  ".pio/build/$board/program" --verify-interactions --outdir "$audit_out/$board"
done
