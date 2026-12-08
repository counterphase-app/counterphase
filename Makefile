DERIVED ?= .build/xcode
# bash, with `set -o pipefail` in the build recipes: a failed xcodebuild fails the target even though its output is
# filtered through grep. (make 3.81 on macOS ignores .SHELLFLAGS.)
SHELL := /bin/bash

.PHONY: test build run clean counterphase counterphase-run mobile mobile-test release release-dry-run sparkle-keys migrate-from-antiphase antiphase antiphase-run

test:
	cd Packages/ToplineKit && swift test

clean:
	rm -rf $(DERIVED) Packages/ToplineKit/.build

# ---- Counterphase (called Antiphase until 2 December 2026; docs/rename-counterphase.md) ----
COUNTERPHASE_APP = $(DERIVED)/Build/Products/Debug/Counterphase.app
COUNTERPHASE_INSTALLED = $(HOME)/Applications/Counterphase.app
LSREGISTER = /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

# Versions (docs/distribution.md → Versioning): CFBundleShortVersionString from the VERSION file, CFBundleVersion the
# commit count of HEAD, as make release sets them. Builds from the Xcode window use the project's MARKETING_VERSION,
# which a test keeps equal to VERSION.
HASH := \#
APP_VERSION := $(shell awk 'NF && $$1 !~ /^$(HASH)/ { print $$1; exit }' VERSION 2>/dev/null)
APP_BUILD := $(shell git rev-list --count HEAD 2>/dev/null || echo 1)

counterphase:
	set -o pipefail; xcodebuild -project Topline.xcodeproj -scheme Counterphase -configuration Debug -destination 'platform=macOS,arch=arm64' -derivedDataPath $(DERIVED) MARKETING_VERSION=$(APP_VERSION) CURRENT_PROJECT_VERSION=$(APP_BUILD) build | { grep -E "error|warning:|BUILD" || true; }

# The iPhone companion (docs/ios-companion.md), phase 0: built for the iOS Simulator only, unsigned, sample data only.
# A device build or TestFlight needs the owner's App ID, iCloud container and profiles first.
mobile:
	set -o pipefail; xcodebuild -project Topline.xcodeproj -scheme CounterphaseMobile -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath $(DERIVED) CODE_SIGNING_ALLOWED=NO build | { grep -E "error|warning:|BUILD" || true; }

# The phone's own package (Packages/CounterphaseMobileKit): Core, Services and the screens, run on the Mac. Kept apart
# from ToplineKit's `swift test` so the Mac's gates never compile an iOS 26 API.
mobile-test:
	cd Packages/CounterphaseMobileKit && swift test

# Location Services and other privacy services need a registered app at a stable path. Builds in worktrees and
# temporary folders register the same bundle ID and confuse them, so install to ~/Applications and run from there.
counterphase-run: counterphase
	scripts/install-app.sh "$(COUNTERPHASE_APP)" "$(COUNTERPHASE_INSTALLED)" Counterphase
	$(LSREGISTER) -f "$(COUNTERPHASE_INSTALLED)"
	# Opened through Finder, not `open`: an app an agent session opens with `open` closes when that session ends
	# (seen three times on 7 December 2026).
	osascript -e 'tell application "Finder" to open POSIX file "$(COUNTERPHASE_INSTALLED)"' || open "$(COUNTERPHASE_INSTALLED)"

# Signed, notarised and stapled dmg and zip in dist/, the zip signed for Sparkle and site/appcast.xml updated
# (scripts/release.sh; docs/distribution.md → Releasing). Nothing is uploaded unless PUBLISH=1; RELEASE_HOST=site (the
# default: files under site/downloads/ for Netlify) or github (a GitHub Release on RELEASE_REPO).
# The dry run does every step the current signing identity allows and lists what a real release still needs.
release:
	scripts/release.sh

release-dry-run:
	scripts/release.sh --dry-run

# The Sparkle EdDSA key: made in the login Keychain if missing (never printed, never in Git), its public half written to
# Config/Sparkle.xcconfig. Back the private key up to a password manager by hand (docs/distribution.md → Updates).
sparkle-keys:
	scripts/sparkle-keys.sh

# The old Topline app was retired on 2 December 2026; build and run mean Counterphase.
build: counterphase

run: counterphase-run

# One time, for an install from before the rename: copies the old app's data into Counterphase's container.
# Never deletes the old container. See docs/rename-counterphase.md.
migrate-from-antiphase:
	scripts/migrate-from-antiphase.sh

# Names from before the rename, kept for a while.
antiphase:
	@echo "make antiphase is deprecated; use make counterphase"
	@$(MAKE) --no-print-directory counterphase

antiphase-run:
	@echo "make antiphase-run is deprecated; use make counterphase-run"
	@$(MAKE) --no-print-directory counterphase-run
