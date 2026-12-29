#!/bin/bash
# Builds a signed, notarised and stapled Counterphase release: dist/Counterphase-<version>.dmg and .zip, the dSYMs and
# SHA-256 sums; signs the zip for Sparkle and adds it to site/appcast.xml. Plan: docs/distribution.md ("Releasing").
#
#   scripts/release.sh            the real thing: needs a "Developer ID Application" identity for the team, the
#                                 notarytool keychain profile and the Sparkle key below; refuses a dirty working tree
#   scripts/release.sh --dry-run  every step it can with the identity there is (Apple Development is enough), no
#                                 notarisation or stapling, the appcast written to dist/; lists what is missing
#
# Environment: VERSION file (CFBundleShortVersionString), BUILD_NUMBER (default: the commit count of HEAD),
# NOTARY_PROFILE (default: counterphase-notary; or NOTARY_APPLE_ID + NOTARY_PASSWORD), RELEASE_HOST=github|site (default github: a GitHub Release on RELEASE_REPO; site: the zip and dmg are staged in
# site/downloads/ for Netlify), RELEASE_REPO (default
# counterphase-app/counterphase), PUBLISH=1 uploads and deploys (never by default; never in a dry run), NETLIFY_SITE (the
# Netlify site name or ID, for PUBLISH=1), SPARKLE_ACCOUNT (default ed25519), SPARKLE_BIN, KEEP_WORK=1 keeps
# .build/release afterwards.
#
# Signing: the archive is built unsigned, then every piece of code is signed inside-out here with the hardened runtime,
# a secure timestamp and CounterphaseApp/Counterphase.entitlements (the same file Xcode uses). One code path for the
# dry run and the real run, so the dry run proves the signing. --deep is used only to verify, never to sign.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(pwd)

PROJECT=Topline.xcodeproj
SCHEME=Counterphase
APP_NAME=Counterphase
TEAM=J5JYPLBT6Z
ENTITLEMENTS=CounterphaseApp/Counterphase.entitlements
NOTARY_PROFILE=${NOTARY_PROFILE:-counterphase-notary}
# NOTARY_APPLE_ID and NOTARY_PASSWORD (an app-specific password), when both are set, are used instead of the keychain
# profile: notarytool's profile lives in a part of the keychain that cannot be read while the Mac is locked.
if [ -n "${NOTARY_APPLE_ID:-}" ] && [ -n "${NOTARY_PASSWORD:-}" ]; then
    NOTARY_AUTH=(--apple-id "$NOTARY_APPLE_ID" --team-id "$TEAM" --password "$NOTARY_PASSWORD")
    NOTARY_NAME="credentials from NOTARY_APPLE_ID and NOTARY_PASSWORD"
else
    NOTARY_AUTH=(--keychain-profile "$NOTARY_PROFILE")
    NOTARY_NAME="profile \"$NOTARY_PROFILE\""
fi
WORK=$ROOT/.build/release
DIST=$ROOT/dist
SITE=$ROOT/site
RELEASE_HOST=${RELEASE_HOST:-github}
RELEASE_REPO=${RELEASE_REPO:-counterphase-app/counterphase}
PUBLISH=${PUBLISH:-0}
SPARKLE_ACCOUNT=${SPARKLE_ACCOUNT:-ed25519}
# shellcheck source=scripts/sparkle-tools.sh
source "$ROOT/scripts/sparkle-tools.sh"

DRY_RUN=0
for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=1 ;;
        -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
    esac
done
case "$RELEASE_HOST" in site|github) ;; *) echo "RELEASE_HOST must be site or github (got \"$RELEASE_HOST\")." >&2; exit 2 ;; esac
case "$PUBLISH" in 0|1) ;; *) echo "PUBLISH must be 0 or 1 (got \"$PUBLISH\")." >&2; exit 2 ;; esac
if [ "$PUBLISH" = 1 ] && [ $DRY_RUN = 1 ]; then echo "A dry run never publishes: drop PUBLISH=1 or --dry-run." >&2; exit 2; fi

MISSING=()   # what a real release still needs (reported at the end of a dry run)
NOTES=()     # checks that passed or were skipped, for the summary
step() { printf '\n==> %s\n' "$*"; }
note() { NOTES+=("$*"); echo "    $*"; }
die()  { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
missing() { MISSING+=("$*"); echo "    MISSING: $*"; }

# ---------------------------------------------------------------------------------------------------------------------
step "Tools"
for tool in xcodebuild codesign hdiutil ditto spctl shasum security plutil swift; do
    command -v "$tool" >/dev/null || die "$tool is not installed."
done
if [ "$PUBLISH" = 1 ]; then
    command -v netlify >/dev/null || die "PUBLISH=1 deploys the site with the Netlify CLI (npm install -g netlify-cli), which is not installed."
    [ -n "${NETLIFY_SITE:-}" ] || die "PUBLISH=1 needs NETLIFY_SITE (the Netlify site's name or ID) to deploy site/."
    if [ "$RELEASE_HOST" = github ]; then
        command -v gh >/dev/null || die "RELEASE_HOST=github needs the GitHub CLI (gh)."
        gh auth status >/dev/null 2>&1 || die "gh is not signed in (gh auth login)."
    fi
fi
RELEASE_TOOL=$(release_tool) || die "counterphase-release (Packages/ToplineKit) could not be built."
note "counterphase-release built"

xcrun --find notarytool >/dev/null 2>&1 || die "notarytool is missing (install Xcode 13 or later)."
xcrun --find stapler >/dev/null 2>&1 || die "stapler is missing (install Xcode)."
note "Xcode: $(xcodebuild -version | head -1)"

# ---------------------------------------------------------------------------------------------------------------------
step "Working tree"
if [ -n "$(git status --porcelain)" ]; then
    if [ $DRY_RUN = 1 ]; then
        missing "a clean working tree (commit or set aside changes; the build number names a commit)"
    else
        die "the working tree has uncommitted changes. Commit them first, so the build number names a commit."
    fi
else
    note "clean at $(git rev-parse --short HEAD)"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Signing identity"
IDENTITIES=$(security find-identity -v -p codesigning)
DEVID=$(grep -E "\"Developer ID Application: .*\($TEAM\)\"" <<<"$IDENTITIES" | head -1 || true)
if [ -n "$DEVID" ]; then
    SIGN_HASH=$(awk '{print $2}' <<<"$DEVID")
    SIGN_KIND="Developer ID Application"
    note "Developer ID Application for team $TEAM (${SIGN_HASH:0:8}…)"
else
    HOW="Create one in Xcode → Settings → Accounts → (your Apple ID) → Manage Certificates → + → Developer ID Application.
       It needs the Account Holder role on team $TEAM. Then run this script again."
    if [ $DRY_RUN = 0 ]; then
        die "no \"Developer ID Application\" identity for team $TEAM in the keychain.
       $HOW"
    fi
    missing "a \"Developer ID Application\" identity for team $TEAM. $HOW"
    DEV=$(grep -E '"Apple Development: ' <<<"$IDENTITIES" | head -1 || true)
    [ -n "$DEV" ] || die "no signing identity at all, not even Apple Development. Sign in to Xcode with your Apple ID first."
    SIGN_HASH=$(awk '{print $2}' <<<"$DEV")
    SIGN_KIND="Apple Development"
    note "dry run signs with Apple Development (${SIGN_HASH:0:8}…) instead"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Notary $NOTARY_NAME"
STORE_HELP="xcrun notarytool store-credentials \"$NOTARY_PROFILE\" \\
           --apple-id \"<your Apple ID email>\" --team-id \"$TEAM\"
       (Make the app-specific password at account.apple.com → Sign-In and Security → App-Specific Passwords.)"
NOTARY_OK=0
if NOTARY_OUT=$(xcrun notarytool history "${NOTARY_AUTH[@]}" 2>&1); then
    NOTARY_OK=1
    note "profile found and accepted by Apple"
else
    if grep -qi "No Keychain password item found" <<<"$NOTARY_OUT"; then
        REASON="the keychain profile \"$NOTARY_PROFILE\" does not exist. Create it once with:
       $STORE_HELP"
    else
        REASON="notarytool could not use the profile \"$NOTARY_PROFILE\": $(tail -1 <<<"$NOTARY_OUT")
       If the profile is missing, create it with:
       $STORE_HELP"
    fi
    [ $DRY_RUN = 1 ] || die "$REASON"
    missing "$REASON"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Version"
# The app target only: the scheme also builds the helper, whose bundle ID would come first.
SETTINGS=$(xcodebuild -project "$PROJECT" -target "$SCHEME" -configuration Release -showBuildSettings 2>/dev/null)
setting() { awk -F' = ' -v k="$1" '$1 ~ "^ *"k"$" {print $2; exit}' <<<"$SETTINGS"; }
VERSION=$("$RELEASE_TOOL" version VERSION) || die "the VERSION file does not hold a version (one to three numbers, such as 0.2.0)."
BUILD=$("$RELEASE_TOOL" build "${BUILD_NUMBER:-$(git rev-list --count HEAD)}") || die "BUILD_NUMBER must be a whole number above 0."
SUFFIX=""; [ $DRY_RUN = 1 ] && SUFFIX="-dryrun"
# The build number is in the name: release files are cached as immutable, so a rebuilt version must never reuse a URL.
BASE="$APP_NAME-$VERSION-$BUILD$SUFFIX"
note "version $VERSION (VERSION file), build $BUILD (CFBundleVersion; the commit count of HEAD unless BUILD_NUMBER is set)"
if NOTES_MD=$("$RELEASE_TOOL" notes --changelog CHANGELOG.md --version "$VERSION" 2>/dev/null); then
    note "release notes: CHANGELOG.md has a section for $VERSION"
else
    [ $DRY_RUN = 1 ] || die "CHANGELOG.md has no section for $VERSION. Add \"## $VERSION\" with the release notes, commit, and run again."
    missing "release notes: a \"## $VERSION\" section in CHANGELOG.md"
    NOTES_MD="Release notes to follow."
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Updates (Sparkle)"
FEED_URL=$(setting SPARKLE_FEED_URL)
PUBLIC_KEY=$(setting SPARKLE_PUBLIC_ED_KEY)
BUNDLE_ID=$(setting PRODUCT_BUNDLE_IDENTIFIER)
[[ "$FEED_URL" =~ ^https://[^/]+/.+\.xml$ ]] || die "SPARKLE_FEED_URL in Config/Sparkle.xcconfig is not an https address of an .xml file (got \"$FEED_URL\")."
SITE_URL=${FEED_URL%/*}
note "feed $FEED_URL; release files from $RELEASE_HOST"
SIGN_UPDATE=$(sparkle_tool sign_update) || die "Sparkle's sign_update was not found."
GENERATE_KEYS=$(sparkle_tool generate_keys) || die "Sparkle's generate_keys was not found."
KEY_OK=0
if [ -z "$PUBLIC_KEY" ]; then
    REASON="SPARKLE_PUBLIC_ED_KEY is empty in Config/Sparkle.xcconfig, so the app would never update. Run make sparkle-keys and commit the file."
    [ $DRY_RUN = 1 ] || die "$REASON"
    missing "$REASON"
elif ! KEYCHAIN_KEY=$("$GENERATE_KEYS" --account "$SPARKLE_ACCOUNT" -p 2>/dev/null); then
    REASON="no Sparkle private key in the login Keychain (account \"$SPARKLE_ACCOUNT\"). Import the password-manager backup with generate_keys -f (docs/distribution.md → Updates)."
    [ $DRY_RUN = 1 ] || die "$REASON"
    missing "$REASON"
elif [ "$(tr -d '[:space:]' <<<"$KEYCHAIN_KEY")" != "$PUBLIC_KEY" ]; then
    REASON="the Keychain's Sparkle key does not match SPARKLE_PUBLIC_ED_KEY: installed copies would refuse the update. Use the key the app shipped with."
    [ $DRY_RUN = 1 ] || die "$REASON"
    missing "$REASON"
else
    KEY_OK=1
    note "the Keychain's Sparkle key matches SPARKLE_PUBLIC_ED_KEY"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Archive (Release, arm64, unsigned; signed below)"
# Derived data is kept between runs for speed; everything else starts clean.
rm -rf "$WORK/export" "$WORK/dmg" "$WORK"/*.xcarchive "$WORK"/*.zip; mkdir -p "$WORK" "$DIST"
ARCHIVE=$WORK/$APP_NAME.xcarchive
set -o pipefail
xcodebuild archive \
    -project "$PROJECT" -scheme "$SCHEME" -configuration Release \
    -destination 'generic/platform=macOS' -archivePath "$ARCHIVE" -derivedDataPath "$WORK/derived" \
    ARCHS=arm64 MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
    > "$WORK/archive.log" 2>&1 \
    || { grep -E "error:|BUILD|ARCHIVE" "$WORK/archive.log" | tail -20 >&2; die "the archive failed; full log: $WORK/archive.log"; }
grep -q "ARCHIVE SUCCEEDED" "$WORK/archive.log" || die "the archive did not report success; log: $WORK/archive.log"
SRC_APP=$ARCHIVE/Products/Applications/$APP_NAME.app
[ -d "$SRC_APP" ] || die "no $APP_NAME.app in the archive."
note "archive succeeded"

APP=$WORK/export/$APP_NAME.app
mkdir -p "$WORK/export"
ditto "$SRC_APP" "$APP"

PLIST=$APP/Contents/Info.plist
[ "$(plutil -extract CFBundleShortVersionString raw "$PLIST")" = "$VERSION" ] || die "Info.plist version does not match $VERSION."
[ "$(plutil -extract CFBundleVersion raw "$PLIST")" = "$BUILD" ] || die "Info.plist build number does not match $BUILD."
[ "$(plutil -extract CFBundleIdentifier raw "$PLIST")" = "$BUNDLE_ID" ] || die "Info.plist bundle ID is not $BUNDLE_ID."
[ "$(plutil -extract SUFeedURL raw "$PLIST")" = "$FEED_URL" ] || die "Info.plist SUFeedURL is not $FEED_URL."
[ "$(plutil -extract SUPublicEDKey raw "$PLIST" 2>/dev/null || true)" = "$PUBLIC_KEY" ] || die "Info.plist SUPublicEDKey does not match the build setting."
[ "$(plutil -extract SUEnableInstallerLauncherService raw "$PLIST")" = "true" ] || die "SUEnableInstallerLauncherService is not on: a sandboxed app cannot install updates without it."
MIN_SYSTEM=$(plutil -extract LSMinimumSystemVersion raw "$PLIST") || die "Info.plist has no LSMinimumSystemVersion."
[ -d "$APP/Contents/Frameworks/Sparkle.framework" ] || die "Sparkle.framework is not embedded in the app."
# "Sign in with Microsoft" needs the app's own client id, which comes from the untracked Config/Secrets.xcconfig
# (docs/outlook-oauth.md). A release built in a checkout or worktree without that file still succeeds, and every
# tester's Outlook then asks for "a one-time setup". Nothing else here would show it, so say it. Not fatal: a fork has none.
MS_ID=$(plutil -extract CounterphaseMicrosoftClientID raw "$PLIST" 2>/dev/null || true)
if [[ "$MS_ID" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] && [[ "$MS_ID" =~ [1-9a-fA-F] ]]; then
    note "Outlook: the built-in Microsoft client id is in Info.plist"
else
    note "WARNING: this build has no Microsoft client id (Config/Secrets.xcconfig is missing or empty here), so Outlook sign-in will ask for a one-time setup"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Size and contents"
EXE=$APP/Contents/MacOS/$APP_NAME
ARCHS_FOUND=$(lipo -archs "$EXE")
[ "$ARCHS_FOUND" = "arm64" ] || die "expected an arm64-only executable, found: $ARCHS_FOUND"
# Release must ship without debug symbols: no DWARF sections left in the executable, dSYMs kept separately.
if otool -l "$EXE" | grep -q "__DWARF"; then die "the executable still contains DWARF debug info."; fi
# (strip always keeps the linker's "OPT radr://5614542" marker; it is not debug info.)
STABS=$(nm -ap "$EXE" 2>/dev/null | grep -E '^[0-9a-f]+ - ' | grep -cv 'radr://5614542' || true)
[ "$STABS" -eq 0 ] || die "the executable still has $STABS debugger (stab) symbol entries: not stripped."
note "executable: arm64 only, stripped, no DWARF"
# Models are downloads (GLiNER, the built-in LLM); none may be bundled.
MODELS=$(find "$APP" \( -iname '*.safetensors' -o -iname '*.gguf' -o -iname '*.onnx' -o -iname '*.mlmodel' -o -iname '*.mlmodelc' \
                     -o -iname '*.mlpackage' -o -iname '*.npz' -o -iname '*.pt' -o -iname '*.bin' -o -iname 'tokenizer.json' \) -print)
[ -z "$MODELS" ] || die "model files are bundled in the app:
$MODELS"
# The executable links MLX, SwiftNIO, GRDB and the rest statically (about 50 MB); anything else that large is suspect.
BIG=$(find "$APP" -type f -size +40M -not -path "$EXE" -print)
[ -z "$BIG" ] || die "unexpectedly large files in the app (over 40 MB): $BIG"
EXE_MB=$(( $(stat -f %z "$EXE") / 1048576 ))
[ "$EXE_MB" -le 120 ] || die "the executable is $EXE_MB MB (over 120 MB): check for bundled data or debug info."
note "no model files; executable $EXE_MB MB; no other file over 40 MB"
# The bundled helper agents run (counterphase-agent, docs/proposals/2026-12-03-agent-setup.md): present, arm64 only.
HELPER=$APP/Contents/Helpers/counterphase-agent
[ -x "$HELPER" ] || die "the helper Contents/Helpers/counterphase-agent is missing."
[ "$(lipo -archs "$HELPER")" = "arm64" ] || die "the helper is not arm64 only: $(lipo -archs "$HELPER")"
note "helper: Contents/Helpers/counterphase-agent, arm64, $(( $(stat -f %z "$HELPER") / 1024 )) KB"
APP_SIZE=$(du -sh "$APP" | awk '{print $1}')
echo "    $APP_NAME.app: $APP_SIZE. Largest items:"
( cd "$APP/Contents" && du -sk MacOS/* Frameworks/* Resources/* 2>/dev/null | sort -rn | head -10 \
    | awk '{ printf "      %8.1f MB  %s\n", $1/1024, $2 }' )

# ---------------------------------------------------------------------------------------------------------------------
step "Sign ($SIGN_KIND, hardened runtime, secure timestamp)"
sign() { codesign --force --options runtime --timestamp --sign "$SIGN_HASH" "$@"; }
# Inside-out: loose dylibs and nested bundles with code first, deepest first, then the app with its entitlements.
# Sparkle's own helpers are in the list too: its Autoupdate tool, Updater.app and two XPC services. The Downloader
# service keeps the sandbox entitlements Sparkle ships it with (Sparkle's documentation: --preserve-metadata).
NESTED=$(find "$APP/Contents" -mindepth 2 \( -name '*.dylib' -o -name '*.framework' -o -name '*.xpc' -o -name '*.appex' -o -name '*.app' \
                                           -o \( -name Autoupdate -type f -path '*/Sparkle.framework/*' \) \) \
             -not -type l -not -path "*/Resources/*.bundle/*" -print | awk '{ print gsub("/","/"), $0 }' | sort -rn | cut -d' ' -f2-)
while IFS= read -r item; do
    [ -n "$item" ] || continue
    case "$item" in
        */Downloader.xpc) sign --preserve-metadata=entitlements "$item" >/dev/null 2>&1 || die "could not sign ${item#$APP/}" ;;
        *) sign "$item" >/dev/null 2>&1 || die "could not sign ${item#$APP/}" ;;
    esac
    echo "    signed ${item#$APP/}"
done <<<"$NESTED"
# Command-line helpers: hardened runtime, no entitlements and no sandbox (agents run them outside the app).
for helper in "$APP"/Contents/Helpers/*; do
    [ -f "$helper" ] || continue
    sign --identifier "dev.mpuricelli.counterphase.agent" "$helper" >/dev/null 2>&1 || die "could not sign ${helper#$APP/}"
    HINFO=$(codesign -dvv "$helper" 2>&1)       # captured first: grep -q closing a pipe early fails it under pipefail
    grep -q "flags=.*runtime" <<<"$HINFO" || die "${helper#$APP/} lacks the hardened runtime."
    echo "    signed ${helper#$APP/} (hardened runtime)"
done
# The headless CLI runner (docs/proposals/2026-12-09-agents-pane-redesign-fable.md §3.3): unsandboxed by design, so
# it must carry the hardened runtime and no entitlements at all (signed in the nested loop above).
RUNNER=$APP/Contents/XPCServices/CounterphaseRunner.xpc
[ -d "$RUNNER" ] || die "Contents/XPCServices/CounterphaseRunner.xpc is missing."
RINFO=$(codesign -dvv "$RUNNER" 2>&1)
grep -q "flags=.*runtime" <<<"$RINFO" || die "CounterphaseRunner.xpc lacks the hardened runtime."
RENTS=$(codesign -d --entitlements - --xml "$RUNNER" 2>/dev/null || true)
! grep -q "<key>" <<<"$RENTS" || die "CounterphaseRunner.xpc has entitlements; it must have none."
echo "    checked Contents/XPCServices/CounterphaseRunner.xpc (hardened runtime, no entitlements)"
# Xcode expands build settings in the entitlements file; codesign does not. Sparkle's mach-lookup exceptions name the
# bundle ID through $(PRODUCT_BUNDLE_IDENTIFIER), so sign with an expanded copy.
SIGN_ENTITLEMENTS=$WORK/entitlements.expanded.plist
sed "s/\$(PRODUCT_BUNDLE_IDENTIFIER)/$BUNDLE_ID/g" "$ENTITLEMENTS" > "$SIGN_ENTITLEMENTS"
! grep -q '\$(' "$SIGN_ENTITLEMENTS" || die "$ENTITLEMENTS has a build setting the script does not expand: $(grep -o '\$([A-Z_]*)' "$SIGN_ENTITLEMENTS" | head -1)"
plutil -lint "$SIGN_ENTITLEMENTS" >/dev/null || die "the expanded entitlements are not a valid plist."
sign --entitlements "$SIGN_ENTITLEMENTS" --generate-entitlement-der "$APP" 2>"$WORK/codesign.err" \
    || { cat "$WORK/codesign.err" >&2; die "could not sign the app."; }
note "signed $APP_NAME.app"

step "Verify the signature"
codesign --verify --deep --strict --verbose=2 "$APP" 2>&1 | sed 's/^/    /' || die "codesign --verify failed."
INFO=$(codesign -dvv "$APP" 2>&1)
grep -q "flags=.*runtime" <<<"$INFO" || die "the hardened runtime is not on."
grep -q "^Timestamp=" <<<"$INFO" || die "no secure timestamp (notarisation needs one; is the network up?)."
grep -q "^TeamIdentifier=$TEAM" <<<"$INFO" || die "signed for another team than $TEAM."
note "hardened runtime on, secure timestamp, team $TEAM"

# Hardened runtime and App Sandbox together: the sandbox must be on, the debugger entitlement must be gone, and every
# protected resource the app asks for (Info.plist usage strings) needs its entitlement, or the runtime denies it
# silently. No runtime exceptions (JIT, unsigned memory, library validation) are needed or allowed.
ENTS=$WORK/entitlements.plist
codesign -d --entitlements - --xml "$APP" 2>/dev/null > "$ENTS"
ent() { plutil -extract "$1" raw "$ENTS" 2>/dev/null || true; }
[ "$(ent com\\.apple\\.security\\.app-sandbox)" = "true" ] || die "the App Sandbox entitlement is missing."
[ -z "$(ent com\\.apple\\.security\\.get-task-allow)" ] || die "get-task-allow is present (notarisation rejects it)."
for pair in NSCalendarsFullAccessUsageDescription:com.apple.security.personal-information.calendars \
            NSRemindersFullAccessUsageDescription:com.apple.security.personal-information.reminders \
            NSLocationWhenInUseUsageDescription:com.apple.security.personal-information.location \
            NSAppleEventsUsageDescription:com.apple.security.automation.apple-events; do
    key=${pair%%:*}; entitlement=${pair#*:}
    if plutil -extract "$key" raw "$PLIST" >/dev/null 2>&1; then
        [ "$(ent "${entitlement//./\\.}")" = "true" ] || die "$key is in Info.plist but $entitlement is not granted."
    fi
done
for exception in cs.allow-jit cs.allow-unsigned-executable-memory cs.disable-library-validation cs.allow-dyld-environment-variables cs.disable-executable-page-protection; do
    [ -z "$(ent "com\\.apple\\.security\\.${exception//./\\.}")" ] || die "hardened-runtime exception com.apple.security.$exception is set."
done
note "sandbox on, no get-task-allow, privacy entitlements match Info.plist, no runtime exceptions"
# Sparkle in the sandbox: the app may reach its installer services by name, and Sparkle's pieces carry our signature.
for service in "$BUNDLE_ID-spks" "$BUNDLE_ID-spki"; do
    grep -q "<string>$service</string>" "$ENTS" || die "the mach-lookup exception for $service is missing: sandboxed updates would fail."
done
SPARKLE_INFO=$(codesign -dvv "$APP/Contents/Frameworks/Sparkle.framework" 2>&1)
grep -q "^TeamIdentifier=$TEAM" <<<"$SPARKLE_INFO" || die "Sparkle.framework is not signed for team $TEAM."
note "Sparkle: installer service on, mach-lookup exceptions for $BUNDLE_ID-spks/-spki, framework signed for $TEAM"

# ---------------------------------------------------------------------------------------------------------------------
notarise() {  # $1 = file to submit
    local file=$1 out id status
    echo "    submitting $(basename "$file") (this usually takes a few minutes)…"
    out=$(xcrun notarytool submit "$file" "${NOTARY_AUTH[@]}" --wait --output-format json 2>&1) \
        || { echo "$out" >&2; die "notarytool submit failed for $(basename "$file")."; }
    id=$(plutil -extract id raw - <<<"$out" 2>/dev/null || true)
    status=$(plutil -extract status raw - <<<"$out" 2>/dev/null || true)
    if [ "$status" != "Accepted" ]; then
        [ -n "$id" ] && xcrun notarytool log "$id" "${NOTARY_AUTH[@]}" "$DIST/notary-$id.json" >/dev/null 2>&1 || true
        die "Apple did not accept $(basename "$file") (status: ${status:-unknown}). Log: $DIST/notary-$id.json"
    fi
    note "notarised $(basename "$file") (submission $id)"
}

step "Notarise and staple the app"
ZIP=$DIST/$BASE.zip
rm -f "$DIST/$BASE".* "$DIST/$BASE-dSYMs.zip"
if [ $DRY_RUN = 1 ]; then
    note "skipped in a dry run"
else
    ditto -c -k --sequesterRsrc --keepParent "$APP" "$WORK/notarise-app.zip"
    notarise "$WORK/notarise-app.zip"
    xcrun stapler staple "$APP" >/dev/null || die "could not staple the app."
    xcrun stapler validate "$APP" >/dev/null || die "the app's staple does not validate."
    note "stapled the app"
fi
# The zip for Homebrew and updates holds the (stapled) app.
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
note "zip: $(basename "$ZIP")"

# ---------------------------------------------------------------------------------------------------------------------
step "Sign the update for Sparkle"
# sign_update reads the private key from the login Keychain and prints only the signature and length.
if [ $KEY_OK = 1 ]; then
    UPDATE_SIG=$("$SIGN_UPDATE" --account "$SPARKLE_ACCOUNT" "$ZIP") || die "sign_update could not sign $(basename "$ZIP")."
    SIGNATURE=$(sed -n 's/.*sparkle:edSignature="\([^"]*\)".*/\1/p' <<<"$UPDATE_SIG")
    "$SIGN_UPDATE" --account "$SPARKLE_ACCOUNT" --verify "$ZIP" "$SIGNATURE" >/dev/null 2>&1 \
        || die "the zip's Sparkle signature does not verify."
    note "signed and verified $(basename "$ZIP") for Sparkle (EdDSA)"
else
    # Dry run without the key: a placeholder signature, so the appcast step still runs. Never published.
    UPDATE_SIG="sparkle:edSignature=\"$(head -c 64 /dev/zero | base64)\" length=\"$(stat -f %z "$ZIP")\""
    note "no Sparkle key: placeholder signature in the dry-run appcast"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Disk image"
DMG=$DIST/$BASE.dmg
STAGE=$WORK/dmg
rm -rf "$STAGE"; mkdir -p "$STAGE"
ditto "$APP" "$STAGE/$APP_NAME.app"
ln -s /Applications "$STAGE/Applications"
# LZMA (ULMO, macOS 10.15 and later) rather than zlib: about a third smaller to download (final review, 3 December 2026).
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -fs HFS+ -format ULMO -ov "$DMG" 2>&1 >/dev/null \
    | { grep -v "is deprecated" >&2 || true; } \
    || die "hdiutil could not create the disk image."
codesign --force --timestamp --sign "$SIGN_HASH" "$DMG" || die "could not sign the disk image."
codesign --verify --strict --verbose=2 "$DMG" 2>&1 | sed 's/^/    /' || die "the disk image's signature does not verify."
note "dmg: $(basename "$DMG") (app + Applications link), signed"
if [ $DRY_RUN = 0 ]; then
    notarise "$DMG"
    xcrun stapler staple "$DMG" >/dev/null || die "could not staple the disk image."
    xcrun stapler validate "$DMG" >/dev/null || die "the disk image's staple does not validate."
    note "stapled the dmg"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Gatekeeper"
GK_APP=$(spctl -a -vv -t exec "$APP" 2>&1 || true)
GK_DMG=$(spctl -a -vv -t open --context context:primary-signature "$DMG" 2>&1 || true)
echo "$GK_APP" | sed 's/^/    app: /'
echo "$GK_DMG" | sed 's/^/    dmg: /'
if [ $DRY_RUN = 0 ]; then
    grep -q "accepted" <<<"$GK_APP" && grep -q "Notarized Developer ID" <<<"$GK_APP" || die "Gatekeeper does not accept the app."
    grep -q "accepted" <<<"$GK_DMG" || die "Gatekeeper does not accept the disk image."
    note "Gatekeeper accepts the app and the dmg (Notarized Developer ID)"
else
    note "Gatekeeper rejects this build, as expected in a dry run ($SIGN_KIND, not notarised)"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Debug symbols and checksums"
DSYMS=$DIST/$BASE-dSYMs.zip
if compgen -G "$ARCHIVE/dSYMs/*.dSYM" >/dev/null; then
    ( cd "$ARCHIVE/dSYMs" && ditto -c -k --keepParent . "$DSYMS" )
    note "dSYMs: $(basename "$DSYMS") ($(du -sh "$DSYMS" | awk '{print $1}')); keep it with the release, never ship it"
else
    die "the archive has no dSYMs (DEBUG_INFORMATION_FORMAT should be dwarf-with-dsym)."
fi
( cd "$DIST" && shasum -a 256 "$BASE.dmg" "$BASE.zip" "$BASE-dSYMs.zip" > "$BASE.sha256" )
sed 's/^/    /' "$DIST/$BASE.sha256"

# ---------------------------------------------------------------------------------------------------------------------
step "Appcast and downloads ($RELEASE_HOST)"
if [ "$RELEASE_HOST" = github ]; then
    DOWNLOAD_BASE="https://github.com/$RELEASE_REPO/releases/download/v$VERSION"
else
    DOWNLOAD_BASE="$SITE_URL/downloads"
fi
NOTES_FILE=$DIST/$BASE-notes.md
printf '%s\n' "$NOTES_MD" > "$NOTES_FILE"
if [ $DRY_RUN = 1 ]; then
    APPCAST_OUT=$DIST/appcast-dryrun.xml
    NOTES_FLAG=(--allow-missing-notes)
else
    APPCAST_OUT=$SITE/appcast.xml
    NOTES_FLAG=()
fi
"$RELEASE_TOOL" appcast --feed "$SITE/appcast.xml" --output "$APPCAST_OUT" --feed-url "$FEED_URL" --title "$APP_NAME" \
    --version "$VERSION" --build "$BUILD" --url "$DOWNLOAD_BASE/$BASE.zip" --signature "$UPDATE_SIG" \
    --minimum-system "$MIN_SYSTEM" --changelog CHANGELOG.md ${NOTES_FLAG[@]+"${NOTES_FLAG[@]}"} \
    | sed 's/^/    /' || die "the appcast could not be written."
note "appcast: ${APPCAST_OUT#$ROOT/} (minimum macOS $MIN_SYSTEM, enclosure $DOWNLOAD_BASE/$BASE.zip)"
if [ $DRY_RUN = 0 ]; then
    # The website's /download link always points at the newest disk image.
    printf '/download  %s  302\n' "$DOWNLOAD_BASE/$BASE.dmg" > "$SITE/_redirects"
    if [ "$RELEASE_HOST" = site ]; then
        mkdir -p "$SITE/downloads"
        cp "$ZIP" "$DMG" "$SITE/downloads/"
        note "staged $BASE.zip and $BASE.dmg in site/downloads/ (ignored by Git; deployed with the site)"
    fi
fi

[ "${KEEP_WORK:-0}" = 1 ] || rm -rf "$WORK/export" "$WORK/dmg" "$WORK/notarise-app.zip"

# ---------------------------------------------------------------------------------------------------------------------
PUBLISHED=0
if [ "$PUBLISH" = 1 ]; then
    step "Publish"
    if [ "$RELEASE_HOST" = github ]; then
        ! gh release view "v$VERSION" --repo "$RELEASE_REPO" >/dev/null 2>&1 \
            || die "a GitHub Release v$VERSION already exists on $RELEASE_REPO; it is not replaced. Raise VERSION or delete it yourself."
        gh release create "v$VERSION" "$DMG" "$ZIP" --repo "$RELEASE_REPO" --title "$APP_NAME $VERSION" --notes-file "$NOTES_FILE" \
            | sed 's/^/    /' || die "gh release create failed."
        note "GitHub Release v$VERSION on $RELEASE_REPO"
    fi
    # Files first (above, or in site/downloads/ in this same deploy), then the appcast that points at them.
    netlify deploy --dir "$SITE" --prod --site "$NETLIFY_SITE" --message "$APP_NAME $VERSION ($BUILD)" | sed 's/^/    /' \
        || die "netlify deploy failed; the GitHub Release (if any) is up but the appcast is not."
    # Check what Macs will see, not only that the commands succeeded.
    LIVE=$(curl -fsSL "$FEED_URL" 2>/dev/null || true)
    grep -q "<sparkle:version>$BUILD</sparkle:version>" <<<"$LIVE" || die "the live appcast at $FEED_URL does not list build $BUILD yet."
    LIVE_LEN=$(curl -fsSIL "$DOWNLOAD_BASE/$BASE.zip" 2>/dev/null | awk 'tolower($1)=="content-length:" {v=$2} END {print v+0}')
    [ "$LIVE_LEN" = "$(stat -f %z "$ZIP")" ] || die "$DOWNLOAD_BASE/$BASE.zip does not serve the zip (length ${LIVE_LEN:-none})."
    note "live: $FEED_URL lists build $BUILD and the zip downloads at its full length"
    PUBLISHED=1
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Summary"
ls -lh "$DIST/$BASE".* "$DSYMS" | awk '{ printf "    %6s  %s\n", $5, $NF }'
echo "    app size $APP_SIZE, version $VERSION ($BUILD), signed with $SIGN_KIND"
if [ $DRY_RUN = 1 ]; then
    if [ ${#MISSING[@]} -eq 0 ]; then
        echo "    Dry run complete. Nothing is missing: run scripts/release.sh (make release) for the real thing."
    else
        echo "    Dry run complete. Before a real release:"
        for m in "${MISSING[@]}"; do printf '      - %s\n' "$m"; done
    fi
elif [ $PUBLISHED = 1 ]; then
    echo "    Published. Commit site/appcast.xml and site/_redirects, then update the Homebrew tap (docs/distribution.md)."
else
    echo "    Release ready; nothing has been uploaded. Next:"
    echo "      1. Commit site/appcast.xml and site/_redirects (site/downloads/ stays out of Git)."
    if [ "$RELEASE_HOST" = github ]; then
        echo "      2. gh release create v$VERSION dist/$BASE.dmg dist/$BASE.zip --repo $RELEASE_REPO --title \"$APP_NAME $VERSION\" --notes-file dist/$BASE-notes.md"
        echo "      3. netlify deploy --dir site --prod --site <site>   (after the release files are up: the appcast points at them)"
    else
        echo "      2. netlify deploy --dir site --prod --site <site>   (uploads site/downloads/ and the appcast together)"
    fi
    echo "      Or run it again with PUBLISH=1 NETLIFY_SITE=<site> to do this and check the live feed."
fi
