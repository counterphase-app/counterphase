#!/bin/sh
# Renders the app icon's fallback PNGs (macOS 15) and the design previews from the Liquid Glass sources.
#   CounterphaseApp/Counterphase.icon                 the icon (macOS 26+, iOS 26+)
#   scripts/icon/Counterphase-small.icon              simplified drawing, used for 16 and 32 px only
#   scripts/icon/preview.html                         side-by-side page, copied to docs/design/ with its pictures
# docs/design/ is not in Git (owner decision, 2 December 2026), so the preview is rebuilt here, never committed.
# Needs Xcode's Icon Composer (ictool). Run from the repository root: scripts/make-app-icon.sh
set -eu
ICTOOL="$(xcode-select -p)/../Applications/Icon Composer.app/Contents/Executables/ictool"
FULL=CounterphaseApp/Counterphase.icon
SMALL=scripts/icon/Counterphase-small.icon
PREVIOUS_COMMIT=09c92766 # the icon before the 7 December refinement
SET=CounterphaseApp/Assets.xcassets/Counterphase.appiconset
OUT=docs/design/icon/renders

render() { # document platform rendition pixels file
  "$ICTOOL" "$1" --export-image --output-file "$5" --platform "$2" --rendition "$3" \
    --width "$4" --height "$4" --scale 1 >/dev/null
}

mkdir -p "$SET" "$OUT"
for px in 16 32; do render "$SMALL" macOS Default $px "$SET/icon_$px.png"; done
for px in 64 128 256 512 1024; do render "$FULL" macOS Default $px "$SET/icon_$px.png"; done

# Previews for docs/design/liquid-glass-icon-preview.html (WebP keeps them small; needs ImageMagick).
cp scripts/icon/preview.html docs/design/liquid-glass-icon-preview.html
OLD="$(mktemp -d)"
git archive "$PREVIOUS_COMMIT" "$FULL" | tar -x -C "$OLD"
# ictool draws the same picture for --platform iOS, since the icon shares one square shape.
for r in Default Dark ClearLight ClearDark TintedLight TintedDark; do
  render "$FULL" macOS $r 512 "$OUT/mac-$r.png"
  render "$OLD/$FULL" macOS $r 512 "$OUT/previous-mac-$r.png"
  for f in "$OUT/mac-$r" "$OUT/previous-mac-$r"; do
    magick "$f.png" -quality 94 -define webp:alpha-quality=100 "$f.webp" && rm "$f.png"
  done
done
for px in 16 32; do
  render "$SMALL" macOS Default $((px * 2)) "$OUT/small-$px@2x.png"
  render "$FULL" macOS Default $((px * 2)) "$OUT/full-$px@2x.png"
  render "$OLD/$FULL" macOS Default $((px * 2)) "$OUT/previous-$px@2x.png"
done
rm -rf "$OLD"
echo "Rendered $SET and docs/design/liquid-glass-icon-preview.html"
