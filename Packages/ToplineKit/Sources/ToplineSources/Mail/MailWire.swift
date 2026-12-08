import Foundation
import Network
import NIOCore
import NIOTransportServices
import ToplineCore

/// Connection failures that a fresh connection can fix, as opposed to the server refusing a command.
package enum MailConnection {
    static let failed = SourceError.transient("Could not establish a secure mail connection.")
    static let unwritable = SourceError.transient("Could not write to the mail service.")
    static let dropped = SourceError.transient("The connection to the mail service closed or timed out.")
    static let closedByServer = SourceError.transient("The IMAP server closed the session.")

    static func isDropped(_ error: SourceError) -> Bool {
        [failed, unwritable, dropped, closedByServer].contains(error)
    }
}

package protocol MailWire: Sendable {
    func read() async throws -> ByteBuffer
    /// A read that may wait longer than a command's answer (IMAP IDLE): nil when nothing arrived within `limit`, and
    /// the connection stays open. Wires that cannot wait quietly read as usual.
    func read(within limit: Duration) async throws -> ByteBuffer?
    func write(_ bytes: ByteBuffer) async throws
    func close() async
}

extension MailWire {
    package func read(within limit: Duration) async throws -> ByteBuffer? { try await read() }
}

package struct NIOTSMailWire: MailWire {
    private let channel: any Channel
    private let reader: NIOLoopBound<Reader>

    package static func connect(host: String, port: Int, startTLS: Bool = false) async throws -> Self {
        let bootstrap = NIOTSConnectionBootstrap(group: .singleton)
            .connectTimeout(.seconds(20))
            .channelOption(ChannelOptions.autoRead, value: false)
        if startTLS {
            _ = bootstrap.configureNWParameters { parameters in
                parameters.defaultProtocolStack.applicationProtocols.insert(
                    SMTPStartTLS.options(host: host), at: 0
                )
            }
        } else {
            let tls = NWProtocolTLS.Options()
            sec_protocol_options_set_tls_server_name(tls.securityProtocolOptions, host)
            // No TLS older than 1.2 (RFC 8996 deprecates 1.0 and 1.1; RFC 8314 for mail).
            sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
            _ = bootstrap.tlsOptions(tls)
        }
        do {
            return try await bootstrap.connect(host: host, port: port) { channel in
                do {
                    let reader = Reader()
                    try channel.pipeline.syncOperations.addHandler(reader)
                    return channel.eventLoop.makeSucceededFuture(
                        Self(channel: channel, reader: NIOLoopBound(reader, eventLoop: channel.eventLoop))
                    )
                } catch {
                    return channel.eventLoop.makeFailedFuture(error)
                }
            }
        } catch {
            throw MailConnection.failed
        }
    }

    package func read() async throws -> ByteBuffer {
        try await withTaskCancellationHandler {
            try await channel.eventLoop.flatSubmit {
                reader.value.read(channel)
            }.get()
        } onCancel: {
            channel.close(promise: nil)
        }
    }

    /// IDLE: waits up to `limit` (not the 30 s command timeout); a quiet wait returns nil and keeps the channel open.
    package func read(within limit: Duration) async throws -> ByteBuffer? {
        let nanos = Int64(limit.components.seconds) * 1_000_000_000 + limit.components.attoseconds / 1_000_000_000
        return try await withTaskCancellationHandler {
            try await channel.eventLoop.flatSubmit {
                reader.value.read(channel, quietAfter: .nanoseconds(max(1, nanos)))
            }.get()
        } onCancel: {
            channel.close(promise: nil)
        }
    }

    package func write(_ bytes: ByteBuffer) async throws {
        do {
            try Task.checkCancellation()
            try await channel.writeAndFlush(bytes).get()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw MailConnection.unwritable
        }
    }

    package func close() async {
        try? await channel.close().get()
    }

    private final class Reader: ChannelInboundHandler {
        typealias InboundIn = ByteBuffer

        private var buffered = ByteBuffer()
        private var pending: EventLoopPromise<ByteBuffer>?
        private var timeout: Scheduled<Void>?
        private var finished = false

        /// A read whose wait ends quietly: after `limit` the promise gets an empty buffer and the channel stays open.
        func read(_ channel: any Channel, quietAfter limit: TimeAmount) -> EventLoopFuture<ByteBuffer?> {
            let loop = channel.eventLoop
            if buffered.readableBytes > 0 {
                let bytes = buffered
                buffered = ByteBuffer()
                return loop.makeSucceededFuture(bytes)
            }
            guard !finished, pending == nil else { return loop.makeFailedFuture(Self.disconnected) }
            let promise = loop.makePromise(of: ByteBuffer.self)
            pending = promise
            let bound = NIOLoopBound(self, eventLoop: loop)
            timeout = loop.scheduleTask(in: limit) {
                bound.value.quiet()
            }
            channel.read()
            return promise.futureResult.map { $0.readableBytes == 0 ? nil : $0 }
        }

        /// The quiet wait ended: the pending read answers "nothing yet"; bytes that arrive later are buffered.
        private func quiet() {
            timeout = nil
            pending?.succeed(ByteBuffer())
            pending = nil
        }

        func read(_ channel: any Channel) -> EventLoopFuture<ByteBuffer> {
            let loop = channel.eventLoop
            if buffered.readableBytes > 0 {
                let bytes = buffered
                buffered = ByteBuffer()
                return loop.makeSucceededFuture(bytes)
            }
            guard !finished, pending == nil else { return loop.makeFailedFuture(Self.disconnected) }
            let promise = loop.makePromise(of: ByteBuffer.self)
            pending = promise
            let bound = NIOLoopBound(self, eventLoop: loop)
            timeout = loop.scheduleTask(in: .seconds(30)) {
                bound.value.finish()
                channel.close(promise: nil)
            }
            channel.read()
            return promise.futureResult
        }

        func channelRead(context: ChannelHandlerContext, data: NIOAny) {
            var bytes = unwrapInboundIn(data)
            if let pending {
                self.pending = nil
                timeout?.cancel()
                timeout = nil
                pending.succeed(bytes)
            } else {
                buffered.writeBuffer(&bytes)
                if buffered.readableBytes > 4 * 1024 * 1024 {
                    finish()
                    context.close(promise: nil)
                }
            }
        }

        func channelInactive(context: ChannelHandlerContext) {
            finish()
            context.fireChannelInactive()
        }

        func errorCaught(context: ChannelHandlerContext, error: any Error) {
            finish()
            context.close(promise: nil)
        }

        private func finish() {
            finished = true
            pending?.fail(Self.disconnected)
            pending = nil
            timeout?.cancel()
            timeout = nil
        }

        private static var disconnected: SourceError { MailConnection.dropped }
    }
}
