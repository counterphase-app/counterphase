// The release helper (counterphase-release): version numbers, the build order Sparkle relies on, release notes from the
// changelog and the appcast it writes. Files in memory only; no network, no keychain, no windows. Signatures and
// addresses are invented.

import Testing
import Foundation
@testable import CounterphaseRelease

private let sigA = Data(repeating: 0xA1, count: 64).base64EncodedString()
private let sigB = Data(repeating: 0xB2, count: 64).base64EncodedString()
private let when = Date(timeIntervalSince1970: 1_796_320_800)       // 3 December 2026, 18:00 UTC

/// The repository root, for the checks on committed files.
private let repositoryRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent()   // Tests/CounterphaseReleaseTests
    .deletingLastPathComponent().deletingLastPathComponent()                              // Packages/ToplineKit
    .deletingLastPathComponent().deletingLastPathComponent()                              // repository root

private func item(_ version: String, _ build: String, sig: String = sigA) -> AppcastItem {
    AppcastItem(title: "Version \(version)", pubDate: AppcastItem.pubDate(when), build: build, shortVersion: version,
                minimumSystemVersion: "15.0", notesHTML: "<p>Notes for \(version)</p>",
                url: "https://example.invalid/downloads/App-\(version).zip", length: 1234, edSignature: sig)
}

/// The CLI over an in-memory file system.
private final class Files {
    var files: [String: Data] = [:]
    var out: [String] = []
    var err: [String] = []
    var cli: ReleaseCLI {
        ReleaseCLI(read: { [unowned self] p in
                       guard let d = files[p] else { throw CocoaError(.fileNoSuchFile) }
                       return d
                   },
                   write: { [unowned self] d, p in files[p] = d },
                   exists: { [unowned self] p in files[p] != nil },
                   out: { [unowned self] in out.append($0) }, err: { [unowned self] in err.append($0) },
                   now: { when })
    }
    subscript(_ p: String) -> String? {
        get { files[p].map { String(decoding: $0, as: UTF8.self) } }
        set { files[p] = newValue.map { Data($0.utf8) } }
    }
}

private let changelog = """
# Changelog

## 0.2.0 — 10 December 2026

### New
- **Updates**: the app checks once a day and can install by itself.
- Settings → General has the `switches`; see [the site](https://example.invalid/help).

A paragraph that runs
over two lines, with <angle brackets> & ampersands.

## [0.1.0] — 3 December 2026
- First beta.
"""

@Suite struct VersionTests {
    @Test func marketingVersionsParseAndCompareNumerically() throws {
        #expect(try MarketingVersion("0.1.0").components == [0, 1, 0])
        #expect(try MarketingVersion(" 2.3\n").text == "2.3")
        #expect(try MarketingVersion("0.10.0") > MarketingVersion("0.9.9"))
        #expect(try MarketingVersion("1.0") == MarketingVersion("1"))
        #expect(try MarketingVersion("1.0.1") > MarketingVersion("1"))
        for bad in ["", "v1.0", "1.0.0.0", "1..0", "1.0-beta", "1.a", "-1", "١.٢"] {
            #expect(throws: ReleaseError.self) { try MarketingVersion(bad) }
        }
    }

    @Test func versionFileSkipsCommentsAndBlankLines() throws {
        #expect(try MarketingVersion(file: "# the version people see\n\n0.3.1\n").text == "0.3.1")
        #expect(throws: ReleaseError.self) { try MarketingVersion(file: "# nothing\n\n") }
    }

    @Test func buildNumbersArePositiveWholeNumbers() throws {
        #expect(try BuildNumber("1234").value == 1234)
        #expect(try BuildNumber(" 7\n").value == 7)
        for bad in ["0", "-3", "", "12a", "1.2", "9999999999"] {
            #expect(throws: ReleaseError.self) { try BuildNumber(bad) }
        }
        #expect(throws: ReleaseError.self) { try BuildNumber(0) }
    }

    @Test func aReleaseNeedsAHigherBuildAndNoOlderVersion() throws {
        let items = [item("0.2.0", "120"), item("0.1.0", "100")]
        try ReleaseOrder.check(version: MarketingVersion("0.3.0"), build: BuildNumber(130), against: items)
        // The same version again (a redo from a later commit) replaces its item; same build too (re-running the script).
        try ReleaseOrder.check(version: MarketingVersion("0.2.0"), build: BuildNumber(125), against: items)
        try ReleaseOrder.check(version: MarketingVersion("0.2.0"), build: BuildNumber(120), against: items)
        #expect(throws: ReleaseError.buildNotNewer(build: 115, newest: 120, version: "0.2.0")) {
            try ReleaseOrder.check(version: MarketingVersion("0.3.0"), build: BuildNumber(115), against: items)
        }
        #expect(throws: ReleaseError.buildNotNewer(build: 120, newest: 120, version: "0.2.0")) {
            try ReleaseOrder.check(version: MarketingVersion("0.3.0"), build: BuildNumber(120), against: items)
        }
        #expect(throws: ReleaseError.versionOlder(version: "0.1.5", newest: "0.2.0")) {
            try ReleaseOrder.check(version: MarketingVersion("0.1.5"), build: BuildNumber(140), against: items)
        }
    }

    @Test func projectMarketingVersionsAreRead() {
        let pbx = "\t\t\t\tMARKETING_VERSION = 0.1.0;\n\t\t\t\tPRODUCT_NAME = X;\n\t\t\t\tMARKETING_VERSION = \"0.1.0\";\n"
        #expect(ProjectVersion.marketingVersions(pbxproj: pbx) == ["0.1.0", "0.1.0"])
    }

    /// Builds from the Xcode window use the project's MARKETING_VERSION; make counterphase and make release pass the
    /// VERSION file's. They must agree, so an About panel never shows a different version than the release.
    @Test func theProjectsVersionMatchesTheVersionFile() throws {
        let root = repositoryRoot
        let version = try MarketingVersion(file: String(contentsOf: root.appending(path: "VERSION"), encoding: .utf8))
        let pbx = try String(contentsOf: root.appending(path: "Topline.xcodeproj/project.pbxproj"), encoding: .utf8)
        let found = ProjectVersion.marketingVersions(pbxproj: pbx)
        #expect(!found.isEmpty)
        #expect(found.allSatisfy { $0 == version.text }, "VERSION says \(version), the project says \(found)")
    }
}

/// The committed release files: a release would stop on any of these, so they fail here first.
@Suite struct CommittedReleaseFilesTests {
    @Test func theCommittedAppcastReadsAndPointsAtTheFeedSetting() throws {
        let feed = try Appcast(xml: Data(contentsOf: repositoryRoot.appending(path: "site/appcast.xml")))
        let xcconfig = try String(contentsOf: repositoryRoot.appending(path: "Config/Sparkle.xcconfig"), encoding: .utf8)
        let setting = xcconfig.split(separator: "\n").first { $0.hasPrefix("SPARKLE_FEED_URL") }
            .map { $0.split(separator: "=", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces) }
        #expect(setting?.replacingOccurrences(of: "$()", with: "") == feed.link)
        #expect(feed.items.allSatisfy { $0.url.hasPrefix("https://") && !$0.edSignature.isEmpty })
    }

    @Test func theChangelogHasNotesForTheVersion() throws {
        let version = try MarketingVersion(file: String(contentsOf: repositoryRoot.appending(path: "VERSION"), encoding: .utf8))
        let changelog = try String(contentsOf: repositoryRoot.appending(path: "CHANGELOG.md"), encoding: .utf8)
        #expect(Changelog.section(for: version.text, in: changelog) != nil, "CHANGELOG.md needs a \"## \(version)\" section")
    }

    @Test func thePublicKeySettingIsEmptyOrAKey() throws {
        let xcconfig = try String(contentsOf: repositoryRoot.appending(path: "Config/Sparkle.xcconfig"), encoding: .utf8)
        let lines = xcconfig.split(separator: "\n").filter { $0.hasPrefix("SPARKLE_PUBLIC_ED_KEY") }
        #expect(lines.count == 1)
        let raw = lines.first.map { $0.split(separator: "=", maxSplits: 1).dropFirst().first.map { $0.trimmingCharacters(in: .whitespaces) } ?? "" } ?? ""
        #expect(!raw.contains("//"), "a raw // in an xcconfig value starts a comment and cuts the key")
        let key = raw.replacingOccurrences(of: "/$()/", with: "//")       // the xcconfig escape for "//" (not a comment)
        #expect(key.isEmpty || XcconfigSetting.isEdDSAPublicKey(key))
    }
}

@Suite struct XcconfigTests {
    private let key = Data(repeating: 7, count: 32).base64EncodedString()

    @Test func setsAnExistingSettingInPlace() throws {
        let text = "// comment\nSPARKLE_FEED_URL = https:/$()/example.invalid/appcast.xml\n\nSPARKLE_PUBLIC_ED_KEY =\n"
        let out = try XcconfigSetting.set("SPARKLE_PUBLIC_ED_KEY", to: key, in: text)
        #expect(out == "// comment\nSPARKLE_FEED_URL = https:/$()/example.invalid/appcast.xml\n\nSPARKLE_PUBLIC_ED_KEY = \(key)\n")
        // Again with another value: still one line.
        let again = try XcconfigSetting.set("SPARKLE_PUBLIC_ED_KEY", to: "x", in: out)
        #expect(again.components(separatedBy: "SPARKLE_PUBLIC_ED_KEY").count == 2)
    }

    @Test func ignoresCommentsAndSimilarNamesAndAppendsWhenMissing() throws {
        let text = "// SPARKLE_PUBLIC_ED_KEY = old\nSPARKLE_PUBLIC_ED_KEY_OTHER = 1\n"
        let out = try XcconfigSetting.set("SPARKLE_PUBLIC_ED_KEY", to: "k", in: text)
        #expect(out == "// SPARKLE_PUBLIC_ED_KEY = old\nSPARKLE_PUBLIC_ED_KEY_OTHER = 1\nSPARKLE_PUBLIC_ED_KEY = k\n")
        #expect(throws: ReleaseError.self) { try XcconfigSetting.set("bad name", to: "k", in: text) }
        #expect(throws: ReleaseError.self) { try XcconfigSetting.set("A", to: "two\nlines", in: text) }
    }

    @Test func aDoubleSlashInAValueIsNotACommentStart() throws {
        let slashed = "nfyRqYbQp1uyGmzj4NT3MY59UVsnpC6XDNZVG//flGA="
        #expect(XcconfigSetting.isEdDSAPublicKey(slashed))
        let out = try XcconfigSetting.set("SPARKLE_PUBLIC_ED_KEY", to: slashed, in: "")
        #expect(out == "SPARKLE_PUBLIC_ED_KEY = nfyRqYbQp1uyGmzj4NT3MY59UVsnpC6XDNZVG/$()/flGA=\n")
    }

    @Test func recognisesEdDSAPublicKeys() {
        #expect(XcconfigSetting.isEdDSAPublicKey(key))
        #expect(!XcconfigSetting.isEdDSAPublicKey(""))
        #expect(!XcconfigSetting.isEdDSAPublicKey(Data(repeating: 7, count: 64).base64EncodedString()))
        #expect(!XcconfigSetting.isEdDSAPublicKey(String(repeating: "!", count: 44)))
    }
}

@Suite struct ChangelogTests {
    @Test func findsTheSectionForAVersion() {
        let s = Changelog.section(for: "0.2.0", in: changelog)
        #expect(s?.hasPrefix("### New") == true)
        #expect(s?.contains("First beta") == false)
        #expect(Changelog.section(for: "0.1.0", in: changelog) == "- First beta.")
        #expect(Changelog.section(for: "0.3.0", in: changelog) == nil)
        #expect(Changelog.section(for: "0.2", in: changelog) == nil)
        #expect(Changelog.section(for: "1.0.0", in: "## v1.0.0\n\nDone.\n") == "Done.")
        #expect(Changelog.section(for: "1.0.0", in: "## 1.0.0\n\n## 0.9.0\nOld") == nil)
    }

    @Test func turnsTheMarkdownIntoSafeHTML() {
        let html = Changelog.html(fromMarkdown: Changelog.section(for: "0.2.0", in: changelog)!)
        #expect(html == """
        <h3>New</h3>
        <ul>
        <li><strong>Updates</strong>: the app checks once a day and can install by itself.</li>
        <li>Settings → General has the <code>switches</code>; see <a href="https://example.invalid/help">the site</a>.</li>
        </ul>
        <p>A paragraph that runs over two lines, with &lt;angle brackets&gt; &amp; ampersands.</p>
        """)
    }

    @Test func neverPassesHTMLOrScriptLinksThrough() {
        let html = Changelog.html(fromMarkdown: "- <script>alert(1)</script> [x](javascript:alert(1)) `<b>` *soft*")
        #expect(!html.contains("<script>"))
        #expect(!html.contains("href=\"javascript"))
        #expect(html.contains("<code>&lt;b&gt;</code>"))
        #expect(html.contains("<em>soft</em>"))
    }
}

@Suite struct AppcastTests {
    @Test func readsSignUpdatesOutput() throws {
        let s = try UpdateSignature(signUpdateOutput: "sparkle:edSignature=\"\(sigA)\" length=\"52428800\"\n")
        #expect(s == UpdateSignature(edSignature: sigA, length: 52_428_800))
        for bad in ["", "length=\"1\"", "sparkle:edSignature=\"abc\" length=\"1\"", "sparkle:edSignature=\"\(sigA)\" length=\"0\""] {
            #expect(throws: ReleaseError.self) { try UpdateSignature(signUpdateOutput: bad) }
        }
    }

    @Test func writesWhatSparkleReadsAndReadsItBack() throws {
        var feed = Appcast(title: "App", link: "https://example.invalid/appcast.xml", description: "Updates to App.")
        feed = try feed.adding(item("0.1.0", "100"))
        let xml = feed.xml
        #expect(xml.contains(#"xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle""#))
        #expect(xml.contains("<sparkle:version>100</sparkle:version>"))
        #expect(xml.contains("<sparkle:shortVersionString>0.1.0</sparkle:shortVersionString>"))
        #expect(xml.contains("<sparkle:minimumSystemVersion>15.0</sparkle:minimumSystemVersion>"))
        #expect(xml.contains(#"<enclosure url="https://example.invalid/downloads/App-0.1.0.zip" length="1234" type="application/octet-stream" sparkle:edSignature="\#(sigA)"/>"#))
        #expect(xml.contains("<pubDate>Thu, 03 Dec 2026 18:00:00 +0000</pubDate>"))
        #expect(try Appcast(xml: Data(xml.utf8)) == feed)
    }

    @Test func keepsOlderReleasesNewestFirstAndReplacesTheSameVersion() throws {
        var feed = Appcast(title: "App", link: "", description: "")
        feed = try feed.adding(item("0.1.0", "100"))
        feed = try feed.adding(item("0.2.0", "120"))
        #expect(feed.items.map(\.build) == ["120", "100"])
        feed = try feed.adding(item("0.2.0", "125", sig: sigB))
        #expect(feed.items.map(\.build) == ["125", "100"])
        #expect(feed.items.first?.edSignature == sigB)
        #expect(throws: ReleaseError.self) { try feed.adding(item("0.3.0", "110")) }
        var many = Appcast(title: "App", link: "", description: "")
        for n in 1...12 { many = try many.adding(item("0.\(n).0", "\(n * 10)")) }
        #expect(many.items.count == Appcast.defaultKeep)
        #expect(many.items.first?.shortVersion == "0.12.0")
        #expect(try many.adding(item("0.13.0", "130"), keep: 3).items.map(\.build) == ["130", "120", "110"])
    }

    @Test func escapesTextAndKeepsNotesInCDATA() throws {
        var it = item("0.1.0", "100")
        it.title = "Fish & <chips>"
        it.notesHTML = "<p>a ]]> b</p>"
        let feed = try Appcast(title: "A&B", link: "", description: "").adding(it)
        #expect(feed.xml.contains("<title>Fish &amp; &lt;chips&gt;</title>"))
        #expect(!feed.xml.contains("a ]]> b"))
        #expect(try Appcast(xml: Data(feed.xml.utf8)).items.first?.notesHTML == "<p>a ]]> b</p>")
        #expect(try Appcast(xml: Data(feed.xml.utf8)).title == "A&B")
    }

    @Test func readsTheCommittedEmptyFeedAndRejectsJunk() throws {
        let empty = Appcast(title: "Counterphase", link: "https://example.invalid/appcast.xml", description: "Updates to Counterphase.")
        #expect(try Appcast(xml: Data(empty.xml.utf8)) == empty)
        #expect(throws: ReleaseError.self) { try Appcast(xml: Data("not xml".utf8)) }
        #expect(throws: ReleaseError.self) { try Appcast(xml: Data("<html></html>".utf8)) }
    }

    /// The feed from generate_appcast's older layout keeps the versions on the enclosure; it still reads.
    @Test func readsVersionsFromTheEnclosure() throws {
        let xml = """
        <?xml version="1.0"?><rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><title>A</title>
        <item><title>1.0</title><enclosure url="https://example.invalid/a.zip" sparkle:version="9" sparkle:shortVersionString="1.0" length="5" sparkle:edSignature="\(sigA)"/></item>
        </channel></rss>
        """
        let feed = try Appcast(xml: Data(xml.utf8))
        #expect(feed.items.first?.build == "9")
        #expect(feed.items.first?.shortVersion == "1.0")
        #expect(feed.items.first?.length == 5)
    }
}

@Suite struct ReleaseCLITests {
    private func appcastArgs(version: String = "0.2.0", build: String = "120", sig: String = sigA, extra: [String] = []) -> [String] {
        ["appcast", "--feed", "site/appcast.xml", "--output", "site/appcast.xml", "--version", version, "--build", build,
         "--url", "https://example.invalid/downloads/App-\(version).zip",
         "--signature", "sparkle:edSignature=\"\(sig)\" length=\"4321\"", "--minimum-system", "15.0",
         "--changelog", "CHANGELOG.md", "--feed-url", "https://example.invalid/appcast.xml", "--title", "App"] + extra
    }

    @Test func writesANewFeedThenAddsToIt() throws {
        let f = Files()
        f["CHANGELOG.md"] = changelog
        #expect(f.cli.run(appcastArgs(version: "0.1.0", build: "100")) == 0)
        #expect(f.cli.run(appcastArgs()) == 0)
        let feed = try Appcast(xml: f.files["site/appcast.xml"]!)
        #expect(feed.items.map(\.shortVersion) == ["0.2.0", "0.1.0"])
        #expect(feed.items.first?.notesHTML.contains("<strong>Updates</strong>") == true)
        #expect(feed.items.first?.length == 4321)
        #expect(feed.link == "https://example.invalid/appcast.xml")
        #expect(feed.items.first?.pubDate == "Thu, 03 Dec 2026 18:00:00 +0000")
    }

    @Test func refusesAnOlderBuildMissingNotesAndPlainHTTP() {
        let f = Files()
        f["CHANGELOG.md"] = changelog
        #expect(f.cli.run(appcastArgs()) == 0)
        let before = f["site/appcast.xml"]
        #expect(f.cli.run(appcastArgs(version: "0.1.0", build: "100")) == 1)       // older version
        #expect(f.cli.run(appcastArgs(version: "0.3.0", build: "110")) == 1)       // lower build
        #expect(f.cli.run(appcastArgs(version: "0.3.0", build: "130")) == 1)       // no notes for 0.3.0
        #expect(f["site/appcast.xml"] == before)
        #expect(f.err.contains { $0.contains("CHANGELOG.md has no section for 0.3.0") })
        #expect(f.cli.run(appcastArgs(version: "0.3.0", build: "130", extra: ["--allow-missing-notes"])) == 0)
        var http = appcastArgs(version: "0.4.0", build: "140")
        http[http.firstIndex(of: "--url")! + 1] = "http://example.invalid/a.zip"
        #expect(f.cli.run(http) == 1)
        #expect(f.cli.run(appcastArgs(version: "0.4.0", build: "140", sig: "short")) == 1)
    }

    @Test func versionBuildNotesAndUsage() {
        let f = Files()
        f["VERSION"] = "0.2.0\n"
        f["CHANGELOG.md"] = changelog
        #expect(f.cli.run(["version", "VERSION"]) == 0)
        #expect(f.cli.run(["build", "120"]) == 0)
        #expect(f.cli.run(["build", "0"]) == 1)
        #expect(f.cli.run(["notes", "--changelog", "CHANGELOG.md", "--version", "0.1.0"]) == 0)
        #expect(f.cli.run(["notes", "--changelog", "CHANGELOG.md", "--version", "0.2.0", "--format", "html"]) == 0)
        #expect(f.out.prefix(4) == ["0.2.0", "120", "- First beta.", Changelog.html(fromMarkdown: Changelog.section(for: "0.2.0", in: changelog)!)])
        #expect(f.cli.run([]) == 2)
        #expect(f.cli.run(["launch"]) == 2)
        #expect(f.cli.run(["appcast", "--feed"]) == 2)
        #expect(f.cli.run(["version", "missing"]) == 1)
    }

    @Test func setsThePublicKeyOnlyWhenItIsOne() {
        let f = Files()
        f["Sparkle.xcconfig"] = "SPARKLE_PUBLIC_ED_KEY =\n"
        let key = Data(repeating: 9, count: 32).base64EncodedString()
        #expect(f.cli.run(["set-setting", "--file", "Sparkle.xcconfig", "--name", "SPARKLE_PUBLIC_ED_KEY", "--value", "nope", "--public-key"]) == 1)
        #expect(f["Sparkle.xcconfig"] == "SPARKLE_PUBLIC_ED_KEY =\n")
        #expect(f.cli.run(["set-setting", "--file", "Sparkle.xcconfig", "--name", "SPARKLE_PUBLIC_ED_KEY", "--value", key, "--public-key"]) == 0)
        #expect(f["Sparkle.xcconfig"] == "SPARKLE_PUBLIC_ED_KEY = \(key)\n")
    }
}
