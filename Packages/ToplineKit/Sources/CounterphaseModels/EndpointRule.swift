// The endpoint rule hosted models use, for other Counterphase targets (agent dispatch): HTTPS anywhere, plain http only
// to a loopback address. A LAN or tailnet address over plain http is refused.

import Foundation

extension Origin {
    /// HTTPS, or plain http to 127.0.0.0/8, ::1 or localhost. The same rule as a hosted model's base URL.
    public static func allowsEndpoint(_ url: URL) -> Bool { Endpoint.isAllowed(url) }
}
