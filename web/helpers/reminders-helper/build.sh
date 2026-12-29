#!/usr/bin/env bash
# Builds a universal (arm64 + x86_64) CounterphaseReminders.app bundle and signs it ad hoc.
# Does NOT use, read or look for any Developer ID key or notarisation credential.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEFAULT_OUT="$(cd "$SCRIPT_DIR/.." && pwd)/CounterphaseReminders.app"
OUT_BUNDLE="${1:-$DEFAULT_OUT}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "CounterphaseReminders.app can only be built on macOS." >&2
  exit 1
fi

cd "$SCRIPT_DIR"

swift build -c release --arch arm64 --scratch-path "$SCRIPT_DIR/.build/universal-arm64"
ARM_DIR="$(swift build -c release --arch arm64 --scratch-path "$SCRIPT_DIR/.build/universal-arm64" --show-bin-path)"
swift build -c release --arch x86_64 --scratch-path "$SCRIPT_DIR/.build/universal-x86_64"
X64_DIR="$(swift build -c release --arch x86_64 --scratch-path "$SCRIPT_DIR/.build/universal-x86_64" --show-bin-path)"

ARM_BIN="$ARM_DIR/counterphase-reminders"
X64_BIN="$X64_DIR/counterphase-reminders"

if [[ ! -x "$ARM_BIN" || ! -x "$X64_BIN" ]]; then
  echo "Expected arm64 ($ARM_BIN) and x86_64 ($X64_BIN) binaries were not produced." >&2
  exit 1
fi

rm -rf "$OUT_BUNDLE"
mkdir -p "$OUT_BUNDLE/Contents/MacOS"

lipo -create "$ARM_BIN" "$X64_BIN" -output "$OUT_BUNDLE/Contents/MacOS/counterphase-reminders"
chmod 0755 "$OUT_BUNDLE/Contents/MacOS/counterphase-reminders"
cp "$SCRIPT_DIR/Info.plist.template" "$OUT_BUNDLE/Contents/Info.plist"

# Ad hoc sign only (no Developer ID key or notarisation).
codesign --force --sign - "$OUT_BUNDLE"

echo "Built universal ad-hoc signed bundle: $OUT_BUNDLE"
lipo -info "$OUT_BUNDLE/Contents/MacOS/counterphase-reminders"
