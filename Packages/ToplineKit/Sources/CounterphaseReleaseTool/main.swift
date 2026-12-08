// counterphase-release: the release script's helper (versions, release notes, the Sparkle appcast). Not shipped in the
// app. Everything is in CounterphaseRelease (ReleaseCLI); see docs/distribution.md.

import Foundation
import CounterphaseRelease

exit(ReleaseCLI().run(Array(CommandLine.arguments.dropFirst())))
