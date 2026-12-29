#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
out=${1:?Provide an absolute destination ending in Counterphase.zip}
case "$out" in /*/Counterphase.zip) ;; *) exit 2;; esac
[ ! -e "$out" ] || { echo "Choose an empty destination" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/Counterphase"
git archive HEAD:packaging/kit | tar -xf - -C "$tmp/Counterphase"
git archive HEAD:packaging plugin | tar -xf - -C "$tmp/Counterphase"
git archive HEAD LICENSE SECURITY.md | tar -xf - -C "$tmp/Counterphase"
git show HEAD:README.md | sed -E '/^<!-- website-install -->$/,/^<!-- \/website-install -->$/d; /^## Repository guide$/,/^## Make it yours$/ { /^## Make it yours$/!d; }; s@\]\((site|web)/@](https://github.com/counterphase-app/counterphase/blob/main/\1/@g; s@\]\(CONTRIBUTING.md\)@](https://github.com/counterphase-app/counterphase/blob/main/CONTRIBUTING.md)@g' > "$tmp/Counterphase/README.md"
cd "$tmp"
zip -qrX "$out" Counterphase
