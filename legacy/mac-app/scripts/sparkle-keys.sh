#!/bin/bash
# The Sparkle EdDSA signing key (docs/distribution.md → Updates).
#
# Makes the key in the login Keychain with Sparkle's generate_keys if there is none (macOS may ask to allow access),
# prints only the public key, and writes it to SPARKLE_PUBLIC_ED_KEY in Config/Sparkle.xcconfig. The private key never
# leaves the Keychain here: it is not printed, not written to a file and never goes into Git. Backing it up to
# a password manager is a separate, manual step (docs/distribution.md → "Back up the private key").
#
# Environment: SPARKLE_ACCOUNT (default ed25519, Sparkle's own default keychain account), SPARKLE_BIN.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(pwd)
# shellcheck source=scripts/sparkle-tools.sh
source scripts/sparkle-tools.sh
ACCOUNT=${SPARKLE_ACCOUNT:-ed25519}
XCCONFIG=Config/Sparkle.xcconfig

die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

GENERATE_KEYS=$(sparkle_tool generate_keys) || die "Sparkle's generate_keys was not found."

if PUBLIC=$("$GENERATE_KEYS" --account "$ACCOUNT" -p 2>/dev/null); then
    echo "Found the Sparkle key in the login Keychain (account \"$ACCOUNT\")."
else
    echo "No Sparkle key in the login Keychain (account \"$ACCOUNT\"): making one. macOS may ask to allow access."
    # Its own output only repeats the public key with Info.plist advice; it never prints the private key.
    "$GENERATE_KEYS" --account "$ACCOUNT" >/dev/null 2>&1 || die "generate_keys could not make the key."
    PUBLIC=$("$GENERATE_KEYS" --account "$ACCOUNT" -p 2>/dev/null) || die "the new key could not be read back."
    echo "Made a new key. Back up the private key to your password manager now (docs/distribution.md → Updates)."
fi
PUBLIC=$(tr -d '[:space:]' <<<"$PUBLIC")

TOOL=$(release_tool) || die "counterphase-release could not be built."
"$TOOL" set-setting --file "$XCCONFIG" --name SPARKLE_PUBLIC_ED_KEY --value "$PUBLIC" --public-key \
    || die "the public key could not be written to $XCCONFIG."

echo
echo "Public key: $PUBLIC"
echo "Written to $XCCONFIG (SPARKLE_PUBLIC_ED_KEY). Commit that file; the public key is not a secret."
