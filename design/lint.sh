#!/usr/bin/env bash
# AgentDeck — Design system lint
# Scans the project for violations of DESIGN.md rules.
# Usage:  bash design/lint.sh           # human-readable report
#         bash design/lint.sh --json    # machine-readable
#
# Exit code = total violation count capped at 255 (0 = clean).

set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Git selects tracked and new, non-ignored files before grep opens them.
# Keep the same exclusions for every rule, including the marketing check.
matches=$(mktemp) || exit 1
records=$(mktemp) || { rm -f "$matches"; exit 1; }
trap 'rm -f "$matches" "$records"' EXIT
scope=('*.html' '*.css' '*.jsx' '*.js'
  ':!.github/**' ':!**/node_modules/**' ':!**/dist/**' ':!**/coverage/**'
  ':!**/generated/**' ':!**/.zig-cache/**' ':!**/.zig-global-cache/**'
  ':!**/build/**' ':!**/bin/**' ':!**/agentdeck-runtime/**' ':!**/.pio/**'
  ':!esp32/robot/results/**' ':!tools/creature-simulator/**' ':!docs/design-mockups/**'
  ':!docs/design/tenin/**' ':!docs/design/AgentDeck Tide Bento (D1).html'
  ':!**/sdpi-components.js' ':!plugin-ulanzi/*/libs/css/uspi.css' ':!plugin-ulanzi/*/libs/js/**')

# Token-defining files are allowed to declare hex; everything else must use vars.
# `creatures.jsx` carries inlined upstream brand SVGs (single #CFCECD belongs to
# the OpenCode mark) — DESIGN.md §6.1 forbids redrawing brand SVGs, so the
# embedded hex is canonical and stays in the allowlist.
# `apme-dashboard.html` ships as a single embedded HTML resource — its :root
# block manually mirrors design/tokens.css since WKWebView can't <link> the
# canonical file. The token verifier checks this mirror directly.
# `docs/hardware/index.html` is the published Devices catalog (GitHub Pages
# /hardware/). It must stay a single self-contained file (no external <link>) so
# the same file renders on Pages and from file://; its :root mirrors the warm
# token subset. Same token-defining treatment as apme-dashboard.html.
# `scripts/pages-index.html`, `docs/site/index.html`, `docs/gallery/index.html`
# are the other published GitHub Pages surfaces (overview / docs hub / legacy
# gallery redirect). Each is self-contained with the same :root warm-token mirror, so
# they get the same token-defining treatment as the hardware sheet.
TOKEN_FILES='design/tokens\.css|design/tokens\.js|design/icons\.jsx|design/components\.css|design/patterns\.css|docs/design/creatures\.jsx|apple/AgentDeck/Resources/apme-dashboard\.html|docs/hardware/index\.html|scripts/pages-index\.html|docs/site/index\.html|docs/gallery/index\.html|plugin/bound\.serendipity\.agentdeck\.sdPlugin/ui/design-tokens\.css'

# Vendored upstream code we ship verbatim and must not restyle: the Ulanzi SDK's
# Property Inspector libraries (libs/js/*.js), companions to the already-excluded
# libs/css/uspi.css. Their hex belongs to Ulanzi's own host chrome — editing it
# would fork the SDK. Matched on the full path, never on the bare filenames
# (utils.js, constants.js), which are far too common to exclude repo-wide.
VENDORED='plugin-ulanzi/[^/]*/libs/js/'

scan() {
  local rule="$1" pattern="$2" exclude="${3:-__never__}" file line text
  # -z keeps colons, tabs and non-ASCII file names intact. R6 matches bytes.
  LC_ALL=C git grep --no-color --untracked --exclude-standard -InzE -e "$pattern" -- "${scope[@]}" >"$matches" || {
    [[ $? == 1 ]] || exit 2
  }
  while IFS= read -r -d '' file && IFS= read -r -d '' line && IFS= read -r text; do
    [[ "$file" =~ $exclude ]] && continue
    if [[ "$rule" == R8_marketing_uses_ui_token && ! "$file" =~ option-.*-site|landing|index\.html ]]; then continue; fi
    printf '%s\0%s\0%s\0%s\0' "$rule" "$file" "$line" "$text"
  done < "$matches"
}

{
# ── Rule R1: pure white / black ────────────────────────────────────────
scan "R1_pure_white_black" \
  '#(fff|FFF|ffffff|FFFFFF|000|000000)([^0-9a-fA-F]|$)' \
  "$TOKEN_FILES|$VENDORED"

# ── Rule R2: hardcoded hex outside token files ─────────────────────────
scan "R2_hardcoded_hex" \
  '#[0-9a-fA-F]{3,8}([^[:alnum:]_]|$)' \
  "$TOKEN_FILES|design/icons\.jsx|$VENDORED"

# ── Rule R3: forbidden typefaces ───────────────────────────────────────
scan "R3_forbidden_font" \
  "(font-family:|fontFamily:).*('|\")?(Inter|Roboto|Arial|Helvetica Neue|Fraunces)('|\")?" \
  "$TOKEN_FILES"

# ── Rule R4: animating non-amber signal colors ─────────────────────────
scan "R4_animated_kelp_or_coral" \
  '(kelp|coral)[^;]*animation' \
  "$TOKEN_FILES"

# ── Rule R5: non-warm shadows (pure black rgba) ────────────────────────
scan "R5_non_warm_shadow" \
  'box-shadow:[^;]*rgba\([[:space:]]*0[[:space:]]*,[[:space:]]*0[[:space:]]*,[[:space:]]*0[[:space:]]*,' \
  "$TOKEN_FILES"

# ── Rule R6: emoji in product UI ───────────────────────────────────────
# One alternative per UTF-8 lead byte, NOT one bracket set spanning all of
# them. The previous form — [\xE2\x98-\xE2\x9F\xE2\xAD\xF0\x9F] — is a single
# byte set holding one range, \x98-\xE2, so it stood for "almost every high
# byte": in a C locale it flagged every em dash, ellipsis and curly quote as an
# emoji, and in a UTF-8 locale grep rejected the pattern as an illegal byte
# sequence and matched nothing at all. Either way it never did its job.
#
# Ranges, as bytes (see the boundary cases in design/__tests__/lint-r6.sh):
#   U+2600–U+27BF  misc symbols + dingbats   \xE2[\x98-\x9E][\x80-\xBF]
#   U+2B00–U+2B7F  stars and arrows          \xE2[\xAC-\xAD][\x80-\xBF]
#   U+1F300–U+1FAFF  pictographs + supplement  \xF0\x9F[\x8C-\xAB][\x80-\xBF]
#
# Deliberately excludes General Punctuation (U+2000–U+206F): an em dash is
# typography, not slop. Opt out per-element via data-allow-emoji="".
scan "R6_emoji_in_ui" \
  $'(\xE2[\x98-\x9E][\x80-\xBF]|\xE2[\xAC-\xAD][\x80-\xBF]|\xF0\x9F[\x8C-\xAB][\x80-\xBF])' \
  "$TOKEN_FILES"

# ── Rule R7: non-token border-radius ───────────────────────────────────
# Allowed numeric values: 0, 4, 8, 10, 12, 14, 16, 18, 999
scan "R7_arbitrary_radius" \
  'border-radius:[[:space:]]*([0-9]+)(px)?' \
  "$TOKEN_FILES"

scan "R8_marketing_uses_ui_token" '--ui-[a-z-]+'
} > "$records"
node design/lint-report.mjs "$@" < "$records"
