#!/bin/sh
# Renders the web app's icons in public/icons/ from the sources in design/ (npm run icons). Needs
# rsvg-convert (librsvg: brew install librsvg, or apt install librsvg2-bin). The PNGs are committed,
# so neither a build nor CI needs it; run it after changing a source.
set -eu
cd "$(dirname "$0")/.."
command -v rsvg-convert >/dev/null || { echo "rsvg-convert is missing: brew install librsvg" >&2; exit 1; }
out=public/icons
mkdir -p "$out"
cp design/icon.svg "$out/icon.svg"
rsvg-convert -w 192 -h 192 design/icon.svg -o "$out/icon-192.png"
rsvg-convert -w 512 -h 512 design/icon.svg -o "$out/icon-512.png"
rsvg-convert -w 512 -h 512 design/icon-maskable.svg -o "$out/icon-maskable-512.png"
rsvg-convert -w 180 -h 180 design/icon-maskable.svg -o "$out/apple-touch-icon.png"
ls -l "$out"
