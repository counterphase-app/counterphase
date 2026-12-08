// What the phone shows at launch (docs/proposals/2026-12-06-iphone-architecture.md §7 slice 0, §10 amendment 6).
// Live data when the Mac's key is here; otherwise the honest waiting screen. The demo (invented sample data, also what
// App Review sees) runs only when the owner chooses it, and says so on every screen: it is never a silent fallback.

import Foundation

public enum CompanionMode: String, Sendable, Equatable, Codable {
    /// No key yet: "Waiting for the key from your Mac. Check that iCloud Keychain is on for both."
    case waitingForKey
    /// The owner chose Try the demo: sample data only, nothing sent anywhere.
    case demo
    /// The Mac's key is here: the mirror's sealed records, opened.
    case live

    /// The one rule: the key wins; without it, the demo only by choice.
    public static func decide(hasKey: Bool, demoChosen: Bool) -> CompanionMode {
        if hasKey { return .live }
        return demoChosen ? .demo : .waitingForKey
    }

    /// The sentence on the waiting screen and the badge in the demo.
    public var line: String {
        switch self {
        case .waitingForKey: "Waiting for the key from your Mac. Check that iCloud Keychain is on for both."
        case .demo: "Demo · sample data, nothing is sent"
        case .live: ""
        }
    }

    /// Only live mode sends anything; the demo's choices stay on the phone.
    public var sends: Bool { self == .live }
}
