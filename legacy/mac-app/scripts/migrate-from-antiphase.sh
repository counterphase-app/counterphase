#!/bin/bash
# One-time copy of Antiphase's data into Counterphase's sandbox container (the app was renamed on 2 December 2026).
#
# A new bundle id gives the app a new, empty sandbox container, and a sandboxed app cannot read another app's
# container. This script runs outside the sandbox, as you, and copies:
#   - Application Support (the database, models, Telegram files and the rest) into the new container,
#     renaming Antiphase/antiphase.sqlite to Counterphase/counterphase.sqlite;
#   - the app's preferences (defaults) into the new preferences domain.
# It never deletes or changes the old container. Whatever it replaces in the new container is moved aside first
# (*.before-migration-<time>), never deleted. Keychain items (passwords, API keys) cannot be copied: Counterphase asks
# for them again. See docs/rename-counterphase.md.
#
# Usage: scripts/migrate-from-antiphase.sh [--dry-run] [--force]
#   --dry-run  say what would happen, change nothing
#   --force    run again even though an earlier run finished

set -euo pipefail

OLD_ID="dev.mpuricelli.antiphase"
NEW_ID="dev.mpuricelli.counterphase"
CONTAINERS="$HOME/Library/Containers"
OLD_DATA="$CONTAINERS/$OLD_ID/Data"
NEW_DATA="$CONTAINERS/$NEW_ID/Data"
OLD_SUPPORT="$OLD_DATA/Library/Application Support"
NEW_SUPPORT="$NEW_DATA/Library/Application Support"
OLD_PREFS="$OLD_DATA/Library/Preferences/$OLD_ID"
NEW_PREFS="$NEW_DATA/Library/Preferences/$NEW_ID"
MARKER="$NEW_SUPPORT/Counterphase/.migrated-from-antiphase"
STAMP="$(date +%Y%m%d-%H%M%S)"

DRY_RUN=0
FORCE=0
for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=1 ;;
        --force) FORCE=1 ;;
        -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
    esac
done

say() { printf '%s\n' "$*"; }
run() {
    if [ "$DRY_RUN" = 1 ]; then say "  would run: $*"; else "$@"; fi
}
fail() { say "Stopped: $*" >&2; exit 1; }

# ---- Preconditions ----

[ -d "$OLD_DATA" ] || { say "No Antiphase container at $CONTAINERS/$OLD_ID. Nothing to migrate."; exit 0; }

if [ ! -d "$NEW_DATA/Library" ]; then
    fail "Counterphase has no container yet. Open Counterphase once (make counterphase-run), quit it, then run this again."
fi

while pgrep -x Antiphase >/dev/null || pgrep -x Counterphase >/dev/null; do
    [ "$DRY_RUN" = 1 ] && { say "(Antiphase or Counterphase is running; a real run waits until both are quit.)"; break; }
    say "Quit Antiphase and Counterphase (⌘Q in each), then press Return. Ctrl-C stops here without changing anything."
    read -r _
done

if [ -e "$MARKER" ] && [ "$FORCE" = 0 ]; then
    say "This migration already ran ($(cat "$MARKER" 2>/dev/null || echo "date unknown"))."
    say "Run it again with --force to copy the Antiphase data over Counterphase's current data (which is moved aside first)."
    exit 0
fi

# macOS (14 and later) asks before Terminal reads another app's container: "… would like to access data from other
# apps". Allow it. If it was refused, listing fails here and nothing has changed yet.
if ! ls "$OLD_SUPPORT" >/dev/null 2>&1; then
    fail "cannot read $OLD_SUPPORT. If macOS asked whether Terminal may access data from other apps, allow it (System Settings → Privacy & Security → App Management or Full Disk Access for your terminal) and run this again."
fi

say "Copying Antiphase's data into Counterphase."
say "  from: $OLD_DATA"
say "  to:   $NEW_DATA"
[ "$DRY_RUN" = 1 ] && say "  (dry run: nothing is changed)"

# ---- Application Support ----

run mkdir -p "$NEW_SUPPORT"
copied=0
for src in "$OLD_SUPPORT"/* "$OLD_SUPPORT"/.[!.]*; do
    [ -e "$src" ] || continue
    name="$(basename "$src")"
    dest_name="$name"
    [ "$name" = "Antiphase" ] && dest_name="Counterphase"
    dest="$NEW_SUPPORT/$dest_name"
    if [ -e "$dest" ]; then
        say "  moving aside the new container's $dest_name → $dest_name.before-migration-$STAMP"
        run mv "$dest" "$dest.before-migration-$STAMP"
    fi
    say "  copying $name → $dest_name"
    run ditto "$src" "$dest"
    copied=$((copied + 1))
done

# The store's file name changed with the folder's. (Counterphase also does this on launch; doing it here keeps the
# copy self-explanatory.)
for suffix in "" "-wal" "-shm"; do
    from="$NEW_SUPPORT/Counterphase/antiphase.sqlite$suffix"
    to="$NEW_SUPPORT/Counterphase/counterphase.sqlite$suffix"
    if [ "$DRY_RUN" = 1 ]; then
        [ -e "$OLD_SUPPORT/Antiphase/antiphase.sqlite$suffix" ] && say "  would rename antiphase.sqlite$suffix → counterphase.sqlite$suffix"
    elif [ -e "$from" ] && [ ! -e "$to" ]; then
        mv "$from" "$to"
    fi
done

# ---- Preferences ----
# Through `defaults` (and so cfprefsd), never by copying the plist file, which cfprefsd may have cached.

if defaults export "$OLD_PREFS" - >/dev/null 2>&1; then
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    defaults export "$OLD_PREFS" - > "$tmp/antiphase.plist"
    if defaults export "$NEW_PREFS" - > "$tmp/counterphase-before.plist" 2>/dev/null; then
        backup="$NEW_DATA/Library/Preferences/$NEW_ID.before-migration-$STAMP.plist"
        say "  saving Counterphase's current preferences to $(basename "$backup")"
        run cp "$tmp/counterphase-before.plist" "$backup"
    fi
    say "  copying preferences ($OLD_ID → $NEW_ID)"
    run defaults import "$NEW_PREFS" "$tmp/antiphase.plist"
else
    say "  no Antiphase preferences found; skipped"
fi

if [ "$DRY_RUN" = 1 ]; then
    say "Dry run finished: $copied item(s) in Application Support would be copied."
    exit 0
fi

mkdir -p "$(dirname "$MARKER")"
printf 'copied from %s on %s\n' "$OLD_ID" "$(date '+%Y-%m-%d %H:%M')" > "$MARKER"

say ""
say "Done. The Antiphase container is unchanged at $CONTAINERS/$OLD_ID."
say "When you open Counterphase:"
say "  - enter your mail passwords and model API keys again (Settings → Accounts, Settings → Models): the Keychain"
say "    keeps them for the old app only;"
say "  - choose the config folder again (Settings → Privacy and data → Config file) and the personal-agent folders (Settings → Agents);"
say "    an antiphase.toml there becomes counterphase.toml;"
say "  - allow Calendars, Reminders and Location again when macOS asks;"
say "  - for Outlook, add msauth.$NEW_ID://auth to your Entra app registration and sign in again (docs/outlook-oauth.md)."

# ---- The old app ----
# Only after a successful copy, and only when you say so. The old container is never removed by this script.

for app in "$HOME/Applications/Antiphase.app" "/Applications/Antiphase.app"; do
    [ -d "$app" ] || continue
    printf 'Remove %s? Its data stays in its container. [y/N] ' "$app"
    read -r answer
    case "$answer" in
        y|Y|yes|YES) rm -rf "$app" && say "  removed $app" ;;
        *) say "  kept $app" ;;
    esac
done
