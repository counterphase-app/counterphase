#!/bin/zsh
# Retakes the website's screenshots (site/img/{brief,mail,feeds,podcast,reading,agents,agenda,settings}.webp) from
# synthetic fixtures: SiteSnapshotTests draws each page as a 1320 × 888 window at 2x (Settings as its own 1080 × 760
# window), then this scales it to 2000 wide and writes WebP. Fails if any image is missing or empty.
# Needs cwebp and ImageMagick (brew install webp imagemagick). Look at every image before committing.
set -euo pipefail

root=${0:A:h:h}
raw=$(mktemp -d "${TMPDIR:-/tmp}/counterphase-site-shots.XXXXXX")
trap 'rm -rf -- "$raw"' EXIT

(cd "$root/Packages/ToplineKit" && COUNTERPHASE_SITE_SNAPSHOTS="$raw" swift test --filter SiteSnapshotTests)

for name in brief mail feeds podcast reading agents agenda settings; do
  [[ -s "$raw/$name.png" ]] || { print -u2 "missing $name.png"; exit 1 }
  if [[ $name == settings ]]; then size='2000x1407!'; else size='2000x1345!'; fi
  magick "$raw/$name.png" -filter Lanczos -resize "$size" "$raw/$name-2000.png"
  cwebp -quiet -q 82 -m 6 -sharp_yuv -alpha_q 100 "$raw/$name-2000.png" -o "$root/site/img/$name.webp"
  [[ -s "$root/site/img/$name.webp" ]] || { print -u2 "empty $name.webp"; exit 1 }
  print "site/img/$name.webp  $(stat -f %z "$root/site/img/$name.webp") bytes"
done
