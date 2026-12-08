// Signposts on the archive path, for Instruments' Points of Interest (3 December 2026: "archiving and moving to the
// next mail is laggy"). Intervals: `mail.action` (key press → the row gone and the selection moved), `mail.write`
// (the mailbox change, off the main actor), `mail.reload` (a full rebuild from the store) and `mail.refreshItems`
// (one or a few mails rebuilt). Names and counts only, never mail content.

import os

enum MailSignposts {
    static let signposter = OSSignposter(subsystem: "dev.mpuricelli.counterphase", category: .pointsOfInterest)

    /// Runs `body` inside a named interval.
    @inline(__always)
    static func interval<T>(_ name: StaticString, _ body: () throws -> T) rethrows -> T {
        let state = signposter.beginInterval(name)
        defer { signposter.endInterval(name, state) }
        return try body()
    }
}
