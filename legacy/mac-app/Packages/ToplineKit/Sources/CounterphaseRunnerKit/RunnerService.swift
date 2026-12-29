// The XPC side: the listener delegate and the object exported on each connection. Each accepted connection pins the
// caller's code signature via `NSXPCConnection.setCodeSigningRequirement` before `resume()` (invariant 2 — calling
// `NSXPCListener.setConnectionCodeSigningRequirement` on `NSXPCListener.service()` crashes with NULL xpc_connection_t
// dereference at 0xf0 because the service listener has no underlying xpc_connection_t). This delegate also adds the
// interfaces, routes events back over the same connection, and stops the connection's runs when it goes away.

import Foundation

public final class RunnerListenerDelegate: NSObject, NSXPCListenerDelegate, @unchecked Sendable {
    private let core: RunnerCore
    private let codeSigningRequirement: String?
    private let lock = NSLock()
    private var nextConnection = 0

    public init(core: RunnerCore, codeSigningRequirement: String? = nil) {
        self.core = core
        self.codeSigningRequirement = codeSigningRequirement
    }

    public func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        if let requirement = codeSigningRequirement {
            connection.setCodeSigningRequirement(requirement)
        }
        lock.lock()
        nextConnection += 1
        let id = nextConnection
        lock.unlock()

        connection.exportedInterface = .counterphaseRunner()
        connection.remoteObjectInterface = .counterphaseRunnerClient()
        let client = ClientProxy(connection)
        connection.exportedObject = RunnerConnection(core: core, connection: id, client: client)
        let core = core
        connection.invalidationHandler = { core.connectionClosed(id) }
        connection.interruptionHandler = { core.connectionClosed(id) }
        connection.resume()
        return true
    }
}

/// Sends events to the app; drops them once the connection is gone.
final class ClientProxy: @unchecked Sendable {
    private weak var connection: NSXPCConnection?
    init(_ connection: NSXPCConnection) { self.connection = connection }

    func send(_ envelope: Data) {
        guard let proxy = connection?.remoteObjectProxyWithErrorHandler({ _ in }) as? CounterphaseRunnerClientProtocol else { return }
        proxy.runEvent(envelope)
    }
}

final class RunnerConnection: NSObject, CounterphaseRunnerProtocol, @unchecked Sendable {
    private let core: RunnerCore
    private let connection: Int
    private let client: ClientProxy

    init(core: RunnerCore, connection: Int, client: ClientProxy) {
        self.core = core
        self.connection = connection
        self.client = client
    }

    private static func encode(_ reply: RunReply) -> Data { (try? JSONEncoder().encode(reply)) ?? Data() }

    func start(_ request: Data, reply: @escaping @Sendable (Data) -> Void) {
        let client = client
        core.start(request, connection: connection, sink: { client.send($0) }, reply: { reply(Self.encode($0)) })
    }

    func followUp(_ command: Data, reply: @escaping @Sendable (Data) -> Void) {
        let client = client
        core.followUp(command, connection: connection, sink: { client.send($0) }, reply: { reply(Self.encode($0)) })
    }

    func stop(_ run: UUID, reply: @escaping @Sendable (Data) -> Void) {
        core.stop(run) { reply(Self.encode($0)) }
    }

    func openInTerminal(_ run: UUID, reply: @escaping @Sendable (Data) -> Void) {
        core.openInTerminal(run) { reply(Self.encode($0)) }
    }

    func availability(reply: @escaping @Sendable (Data) -> Void) {
        reply((try? JSONEncoder().encode(core.availability())) ?? Data())
    }

    func revokeFolder(_ path: String, reply: @escaping @Sendable (Data) -> Void) {
        core.revokeFolder(path) { reply(Self.encode($0)) }
    }
}
