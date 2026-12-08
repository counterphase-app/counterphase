import Foundation
import Testing
import ToplineCore
@testable import ToplineSources

/// The STARTTLS handshake Counterphase's SMTP submitter uses (SMTPStartTLS). The Topline send path was removed on
/// 2 December 2026.
@Suite struct MailSMTPTests {
    @Test func startTLSNegotiationRequiresAdvertisementAndAcceptance() {
        var handshake = SMTPUpgradeHandshake()
        #expect(handshake.receive("220-ready\r\n") == .wait)
        #expect(handshake.receive("220 ready\r\n") == .write("EHLO localhost\r\n"))
        #expect(handshake.receive("250-hi\r\n") == .wait)
        #expect(handshake.receive("250-STARTTLS\r\n") == .wait)
        #expect(handshake.receive("250 AUTH PLAIN\r\n") == .write("STARTTLS\r\n"))
        #expect(handshake.receive("220 go ahead\r\n") == .upgrade)

        var missing = SMTPUpgradeHandshake()
        #expect(missing.receive("220 ready\r\n") == .write("EHLO localhost\r\n"))
        #expect(missing.receive("250 AUTH PLAIN\r\n") == .fail)

        var rejected = SMTPUpgradeHandshake()
        #expect(rejected.receive("220 ready\r\n") == .write("EHLO localhost\r\n"))
        #expect(rejected.receive("250 STARTTLS\r\n") == .write("STARTTLS\r\n"))
        #expect(rejected.receive("454 TLS unavailable\r\n") == .fail)
    }
}
