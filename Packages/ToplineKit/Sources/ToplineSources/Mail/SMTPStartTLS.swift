import Foundation
import Network

/// Runs before NIOTS marks the channel active. Network.framework inserts TLS above this framer
/// only after SMTP accepts STARTTLS. The application cannot write AUTH until TLS is established.
final class SMTPStartTLS: NWProtocolFramerImplementation {
    static let label = "Topline SMTP STARTTLS"
    private static let definition = NWProtocolFramer.Definition(implementation: SMTPStartTLS.self)
    private var handshake = SMTPUpgradeHandshake()

    static func options(host: String) -> NWProtocolFramer.Options {
        let options = NWProtocolFramer.Options(definition: definition)
        options["hostname"] = host
        return options
    }

    required init(framer: NWProtocolFramer.Instance) {}

    func start(framer: NWProtocolFramer.Instance) -> NWProtocolFramer.StartResult { .willMarkReady }

    func handleInput(framer: NWProtocolFramer.Instance) -> Int {
        while true {
            var action: SMTPUpgradeHandshake.Action?
            var needed = 1
            _ = framer.parseInput(minimumIncompleteLength: 1, maximumLength: 513) { buffer, complete in
                guard let buffer else {
                    if complete { action = .fail }
                    return 0
                }
                let bytes = buffer.bindMemory(to: UInt8.self)
                guard let end = bytes.firstIndex(of: 10) else {
                    if complete || bytes.count >= 512 { action = .fail }
                    needed = bytes.count + 1
                    return 0
                }
                action = handshake.receive(String(decoding: bytes.prefix(end + 1), as: UTF8.self))
                return end + 1
            }
            switch action {
            case .none: return needed
            case .some(.wait): continue
            case .some(.write(let line)): framer.writeOutput(data: Data(line.utf8))
            case .some(.upgrade):
                guard let host = framer.options["hostname"] as? String else {
                    framer.markFailed(error: .posix(.EPROTO))
                    return 0
                }
                let tls = NWProtocolTLS.Options()
                sec_protocol_options_set_tls_server_name(tls.securityProtocolOptions, host)
                do {
                    try framer.prependApplicationProtocol(options: tls)
                    framer.passThroughInput()
                    framer.passThroughOutput()
                    framer.markReady()
                } catch {
                    framer.markFailed(error: .posix(.EPROTO))
                }
                return 0
            case .some(.fail):
                framer.markFailed(error: .posix(.EPROTO))
                return 0
            }
        }
    }

    func handleOutput(framer: NWProtocolFramer.Instance, message: NWProtocolFramer.Message,
                      messageLength: Int, isComplete: Bool) {
        // Outbound data can only pass after STARTTLS and the TLS handshake.
        framer.markFailed(error: .posix(.EPROTO))
    }

    func wakeup(framer: NWProtocolFramer.Instance) {}
    func stop(framer: NWProtocolFramer.Instance) -> Bool { true }
    func cleanup(framer: NWProtocolFramer.Instance) {}
}

struct SMTPUpgradeHandshake {
    enum Action: Equatable { case wait, write(String), upgrade, fail }
    private enum Phase { case greeting, hello, startTLS }
    private var phase = Phase.greeting
    private var advertisesTLS = false

    mutating func receive(_ line: String) -> Action {
        guard let reply = SMTPReplyLine(line) else { return .fail }
        switch phase {
        case .greeting:
            guard reply.code == 220 else { return .fail }
            guard !reply.continues else { return .wait }
            phase = .hello
            return .write("EHLO localhost\r\n")
        case .hello:
            guard reply.code == 250 else { return .fail }
            advertisesTLS = advertisesTLS || reply.text.uppercased() == "STARTTLS"
            guard !reply.continues else { return .wait }
            guard advertisesTLS else { return .fail }
            phase = .startTLS
            return .write("STARTTLS\r\n")
        case .startTLS:
            guard reply.code == 220 else { return .fail }
            return reply.continues ? .wait : .upgrade
        }
    }
}

struct SMTPReplyLine {
    let code: Int
    let continues: Bool
    let text: String

    init?(_ line: String) {
        let bytes = Array(line.utf8)
        guard (5...512).contains(bytes.count), bytes.suffix(2).elementsEqual([13, 10]),
              let code = Int(String(decoding: bytes.prefix(3), as: UTF8.self)),
              (200...599).contains(code) else { return nil }
        let separator = bytes[3]
        guard separator == 32 || separator == 45 || bytes.count == 5 else { return nil }
        self.code = code
        continues = separator == 45
        text = String(decoding: bytes.dropFirst(4).dropLast(2), as: UTF8.self)
    }
}
