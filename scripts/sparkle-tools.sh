# Shared by scripts/release.sh and scripts/sparkle-keys.sh (sourced, not run). Needs ROOT set to the repository root.
#
#   sparkle_tool NAME   the path of one of Sparkle's command-line tools (sign_update, generate_keys) from the Sparkle
#                       package the project pins, resolving the package once if no build has fetched it yet.
#                       SPARKLE_BIN=/path/to/Sparkle/bin overrides the search.
#   release_tool        the path of counterphase-release (Packages/ToplineKit), built in release configuration.

sparkle_tool() {
    local name=$1 dir tool
    if [ -n "${SPARKLE_BIN:-}" ]; then
        [ -x "$SPARKLE_BIN/$name" ] && { echo "$SPARKLE_BIN/$name"; return 0; }
        echo "SPARKLE_BIN is set but $SPARKLE_BIN/$name is not there." >&2
        return 1
    fi
    for dir in "$ROOT/.build/release/derived" "$ROOT/.build/xcode"; do
        tool=$dir/SourcePackages/artifacts/sparkle/Sparkle/bin/$name
        [ -x "$tool" ] && { echo "$tool"; return 0; }
    done
    # Not fetched yet: resolve the project's packages (the pinned Sparkle) into make's derived data.
    xcodebuild -resolvePackageDependencies -project "$ROOT/Topline.xcodeproj" -scheme Counterphase \
        -derivedDataPath "$ROOT/.build/xcode" >/dev/null 2>&1 || { echo "Could not resolve the Sparkle package." >&2; return 1; }
    tool=$ROOT/.build/xcode/SourcePackages/artifacts/sparkle/Sparkle/bin/$name
    [ -x "$tool" ] && { echo "$tool"; return 0; }
    echo "Sparkle's $name is missing from the resolved package." >&2
    return 1
}

release_tool() {
    local pkg=$ROOT/Packages/ToplineKit log
    log=$(swift build --package-path "$pkg" -c release --product counterphase-release 2>&1) \
        || { echo "$log" | grep -E "error:" | head -10 >&2; echo "Could not build counterphase-release." >&2; return 1; }
    echo "$(swift build --package-path "$pkg" -c release --show-bin-path)/counterphase-release"
}
