// The XPC surface between Counterphase.app and CounterphaseRunner.xpc (invariants 2 and 3).
//
// Every argument is either JSON `Data` (a RunRequest or a RunCommand, decoded strictly and size-capped by RunWire) or
// a bare run UUID. Nothing carries an executable path, a flag, an environment variable or a CLI session id. Replies
// are JSON-encoded RunReply values; events go back to the app as JSON-encoded RunEventEnvelope values.

import Foundation
import Security

/// What the app may ask the runner.
@objc public protocol CounterphaseRunnerProtocol {
    /// Start a run. `request` is a JSON RunRequest.
    func start(_ request: Data, reply: @escaping @Sendable (Data) -> Void)
    /// Follow up on an earlier run. `command` is a JSON RunCommand; the session comes from the runner's ledger.
    func followUp(_ command: Data, reply: @escaping @Sendable (Data) -> Void)
    /// Stop a live run.
    func stop(_ run: UUID, reply: @escaping @Sendable (Data) -> Void)
    /// Write resume.command for a run and open it with the default handler for .command files.
    func openInTerminal(_ run: UUID, reply: @escaping @Sendable (Data) -> Void)
    /// Which CLIs the runner found: JSON `[String: String]`, agent raw value → resolved real path.
    func availability(reply: @escaping @Sendable (Data) -> Void)
    /// Revoke persisted grants for a project folder path removed by the owner.
    func revokeFolder(_ path: String, reply: @escaping @Sendable (Data) -> Void)
}

/// What the runner calls back on the app.
@objc public protocol CounterphaseRunnerClientProtocol {
    /// One JSON RunEventEnvelope.
    func runEvent(_ envelope: Data)
}

public extension NSXPCInterface {
    static func counterphaseRunner() -> NSXPCInterface { NSXPCInterface(with: CounterphaseRunnerProtocol.self) }
    static func counterphaseRunnerClient() -> NSXPCInterface { NSXPCInterface(with: CounterphaseRunnerClientProtocol.self) }
}

/// Build configuration: who may connect, and where the runner keeps its files.
public enum RunnerConfiguration: Sendable {
    case release
    case debug

    public static let teamIdentifier = "J5JYPLBT6Z"
    public static let appIdentifier = "dev.mpuricelli.counterphase"

    /// The code-signing requirement a connecting process must satisfy.
    ///
    /// Release: signed with a Developer ID Application certificate (the Developer ID intermediate,
    /// 1.2.840.113635.100.6.2.6, and the Developer ID leaf marker, 1.2.840.113635.100.6.1.13) of team J5JYPLBT6Z,
    /// with the app's bundle identifier. Debug: any Apple-issued certificate of that team with that identifier, so
    /// "Apple Development" builds can talk to their own Debug runner, which keeps its files in a separate directory.
    public var codeSigningRequirement: String {
        switch self {
        case .release:
            "identifier \"\(Self.appIdentifier)\" and anchor apple generic"
                + " and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13]"
                + " and certificate leaf[subject.OU] = \"\(Self.teamIdentifier)\""
        case .debug:
            "identifier \"\(Self.appIdentifier)\" and anchor apple generic and certificate leaf[subject.OU] = \"\(Self.teamIdentifier)\""
        }
    }

    public var isDebug: Bool { self == .debug }

    /// True when the requirement text compiles (checked by a unit test, and by the service at start-up).
    public var requirementCompiles: Bool {
        var requirement: SecRequirement?
        return SecRequirementCreateWithString(codeSigningRequirement as CFString, [], &requirement) == errSecSuccess && requirement != nil
    }
}
