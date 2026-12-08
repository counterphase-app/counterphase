// The onboarding connection check on the scripted server: a login and one LIST, nothing selected or changed.

import Testing
import Foundation
import ToplineCore
@testable import CounterphaseMail

@Suite struct ConnectionTestTests {
    @Test func aGoodPasswordLogsInListsFoldersAndChangesNothing() async throws {
        let server = FakeIMAPServer()
        await server.add(FakeMail(messageID: "a@example.test", date: Date(timeIntervalSince1970: 1_700_000_000), plain: "Hi"))
        await server.addFolder("Archive", validity: 3)
        let tester = MailConnectionTester { _ in await server.connection() }
        let account = MailAccount.iCloud(username: "reader@example.test")

        let result = await tester.test(account, password: "synthetic-app-password")

        #expect(result.ok)
        #expect(result.found.contains("INBOX"))
        #expect(result.found.contains("Archive"))
        #expect(result.missing.contains("Drafts"))
        #expect(result.serverFolders == ["Archive", "INBOX"])
        let after = await server.commands.dropFirst().map { $0.uppercased() }   // the first is LOGIN
        #expect(after.allSatisfy { $0.hasPrefix("LIST") || $0.hasPrefix("LOGOUT") || $0.hasPrefix("CAPABILITY") })
        #expect(await server.unseen() == [1])
    }

    @Test func aWrongPasswordIsAPlainFailure() async throws {
        let server = FakeIMAPServer()
        let tester = MailConnectionTester { _ in await server.connection() }
        let result = await tester.test(.gmail(username: "reader@example.test"), password: "wrong")
        #expect(!result.ok)
        // What onboarding shows after "That did not work: ": what to try, never a Swift error's name.
        let why = try #require(result.error)
        #expect(why.hasPrefix("Google refused the login") && why.contains("app password"))
        #expect(!why.contains("unauthorised") && !why.contains("(") && !why.hasSuffix("."))
    }

    @Test func eachProviderSaysWhichPasswordItWants() {
        let refused = SourceError.unauthorised("IMAP authentication failed.")
        let icloud = MailConnectionTester.plain(refused, login: .password("x"), provider: .icloud)
        #expect(icloud.contains("app-specific password"))
        let outlook = MailConnectionTester.plain(refused, login: .bearer("token"), provider: .outlook)
        #expect(outlook.contains("IMAP may be switched off"), "the sign-in worked; the mailbox said no")
    }

    @Test func noNetworkSaysSoInsteadOfNamingAnError() async {
        let tester = MailConnectionTester { _ in throw SourceError.transient("Could not establish a secure mail connection.") }
        let result = await tester.test(.iCloud(username: "reader@example.test"), password: "synthetic-app-password")
        #expect(!result.ok)
        #expect(result.error == "the mail server could not be reached. Check your connection and try again")
    }

    @Test func anEmptyPasswordIsNotSent() async {
        let server = FakeIMAPServer()
        let tester = MailConnectionTester { _ in await server.connection() }
        let result = await tester.test(.iCloud(username: "reader@example.test"), password: "")
        #expect(!result.ok)
        #expect(await server.commands.isEmpty)
    }
}
