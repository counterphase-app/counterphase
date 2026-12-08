#!/bin/bash
# Installs a freshly built app without ever leaving the owner with no app: copy to a staging bundle next to the
# destination, check it is a real app with the expected executable, then swap it in. The old copy is kept until the
# swap succeeds and restored if it fails. (Review 2 December 2026: a failed build used to delete the installed app.)
#
# Usage: scripts/install-app.sh <built.app> <installed.app> <ExecutableName>
set -euo pipefail
SRC="${1:?built app}"; DEST="${2:?installed app}"; EXE="${3:?executable name}"

[ -x "$SRC/Contents/MacOS/$EXE" ] || { echo "Stopped: no built $EXE at $SRC (did the build fail?). The installed app is unchanged." >&2; exit 1; }

mkdir -p "$(dirname "$DEST")"
STAGE="${DEST%.app}.installing.app"
OLD="${DEST%.app}.previous.app"
rm -rf "${STAGE:?}" "${OLD:?}"
ditto "$SRC" "$STAGE"
[ -x "$STAGE/Contents/MacOS/$EXE" ] || { rm -rf "${STAGE:?}"; echo "Stopped: the copy is incomplete. The installed app is unchanged." >&2; exit 1; }

pkill -x "$EXE" || true
if [ -e "$DEST" ]; then mv "$DEST" "$OLD"; fi
if mv "$STAGE" "$DEST"; then
    rm -rf "${OLD:?}"
else
    [ -e "$OLD" ] && mv "$OLD" "$DEST"
    echo "Stopped: could not move the new app into place; the previous one is restored." >&2
    exit 1
fi
