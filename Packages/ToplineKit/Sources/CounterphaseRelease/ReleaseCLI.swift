// `counterphase-release`: the release script's Swift half (scripts/release.sh, scripts/sparkle-keys.sh). Pure file work:
// no network, no keychain, no signing. sign_update signs; this only reads its output.
//
//   counterphase-release version VERSION                     the marketing version in a VERSION file, checked
//   counterphase-release build 1234                          a build number, checked
//   counterphase-release notes --changelog F --version V [--format markdown|html]
//   counterphase-release appcast --feed site/appcast.xml --output OUT --version V --build N --url URL
//       --signature 'sparkle:edSignature="…" length="…"' --minimum-system 15.0 --changelog CHANGELOG.md
//       [--feed-url URL] [--title T] [--date 2026-12-03T18:00:00Z] [--keep 10] [--allow-missing-notes]
//   counterphase-release set-setting --file Config/Sparkle.xcconfig --name SPARKLE_PUBLIC_ED_KEY --value KEY [--public-key]

import Foundation

public struct ReleaseCLI {
    var read: (String) throws -> Data
    var write: (Data, String) throws -> Void
    var exists: (String) -> Bool
    var out: (String) -> Void
    var err: (String) -> Void
    var now: () -> Date

    public init(read: @escaping (String) throws -> Data = { try Data(contentsOf: URL(fileURLWithPath: $0)) },
                write: @escaping (Data, String) throws -> Void = { try $0.write(to: URL(fileURLWithPath: $1), options: .atomic) },
                exists: @escaping (String) -> Bool = { FileManager.default.fileExists(atPath: $0) },
                out: @escaping (String) -> Void = { print($0) },
                err: @escaping (String) -> Void = { FileHandle.standardError.write(Data(($0 + "\n").utf8)) },
                now: @escaping () -> Date = Date.init) {
        self.read = read; self.write = write; self.exists = exists; self.out = out; self.err = err; self.now = now
    }

    /// Runs one command; returns the exit status (0 = done, 1 = refused, 2 = wrong usage).
    public func run(_ args: [String]) -> Int32 {
        guard let command = args.first else { err("usage: counterphase-release version|build|notes|appcast|set-setting …"); return 2 }
        do {
            let rest = Array(args.dropFirst())
            switch command {
            case "version":
                guard let path = rest.first else { throw Usage("version needs the VERSION file") }
                out(try MarketingVersion(file: try text(path)).text)
            case "build":
                guard let n = rest.first else { throw Usage("build needs a number") }
                out(try BuildNumber(n).description)
            case "notes":
                let o = try Options(rest, flags: [])
                let version = try MarketingVersion(o.required("version")).text
                guard let section = Changelog.section(for: version, in: try text(o.required("changelog"))) else {
                    throw ReleaseError.noChangelogSection(version)
                }
                out(o["format"] == "html" ? Changelog.html(fromMarkdown: section) : section)
            case "appcast":
                try appcast(try Options(rest, flags: ["allow-missing-notes"]))
            case "set-setting":
                let o = try Options(rest, flags: ["public-key"])
                let value = try o.required("value")
                if o.has("public-key"), !XcconfigSetting.isEdDSAPublicKey(value) {
                    throw ReleaseError.badSetting("\"\(value)\" is not an EdDSA public key (44 base64 characters).")
                }
                let file = try o.required("file")
                let updated = try XcconfigSetting.set(try o.required("name"), to: value, in: try text(file))
                try write(Data(updated.utf8), file)
            default:
                throw Usage("unknown command \"\(command)\"")
            }
            return 0
        } catch let u as Usage {
            err("counterphase-release: \(u.message)")
            return 2
        } catch {
            err("counterphase-release: \(error)")
            return 1
        }
    }

    private func appcast(_ o: Options) throws {
        let version = try MarketingVersion(o.required("version"))
        let build = try BuildNumber(o.required("build"))
        let signature = try UpdateSignature(signUpdateOutput: o.required("signature"))
        let url = try o.required("url")
        guard let u = URL(string: url), u.scheme == "https", u.host != nil else {
            throw ReleaseError.badSetting("the download address must be https: \(url)")
        }
        let minimum = try MarketingVersion(o.required("minimum-system")).text
        let notes: String
        if let section = Changelog.section(for: version.text, in: try text(o.required("changelog"))) {
            notes = Changelog.html(fromMarkdown: section)
        } else if o.has("allow-missing-notes") {
            notes = "<p>Release notes to follow.</p>"
        } else {
            throw ReleaseError.noChangelogSection(version.text)
        }
        var date = now()
        if let d = o["date"] {
            guard let parsed = ISO8601DateFormatter().date(from: d) else { throw Usage("--date wants ISO 8601, such as 2026-12-03T18:00:00Z") }
            date = parsed
        }
        let feedPath = try o.required("feed")
        let title = o["title"] ?? "Counterphase"
        var feed = Appcast(title: title, link: o["feed-url"] ?? "", description: "Updates to \(title).")
        if exists(feedPath) { feed = try Appcast(xml: try read(feedPath)) }
        if let link = o["feed-url"] { feed.link = link }
        if feed.title.isEmpty { feed.title = title }
        if feed.description.isEmpty { feed.description = "Updates to \(title)." }
        let item = AppcastItem(title: "Version \(version.text)", pubDate: AppcastItem.pubDate(date), build: build.description,
                               shortVersion: version.text, minimumSystemVersion: minimum, notesHTML: notes, url: url,
                               length: signature.length, edSignature: signature.edSignature)
        let keep = Int(o["keep"] ?? "") ?? Appcast.defaultKeep
        let next = try feed.adding(item, keep: keep)
        try write(Data(next.xml.utf8), try o.required("output"))
        out("appcast: \(next.items.count) item(s), newest \(version.text) (\(build))")
    }

    private func text(_ path: String) throws -> String { String(decoding: try read(path), as: UTF8.self) }

    struct Usage: Error { let message: String; init(_ m: String) { message = m } }

    /// `--name value` pairs and bare `--flag`s.
    struct Options {
        private var values: [String: String] = [:]
        private var flags: Set<String> = []

        init(_ args: [String], flags known: Set<String>) throws {
            var i = 0
            while i < args.count {
                let a = args[i]
                guard a.hasPrefix("--") else { throw Usage("unexpected \"\(a)\"") }
                let name = String(a.dropFirst(2))
                if known.contains(name) { flags.insert(name); i += 1; continue }
                guard i + 1 < args.count else { throw Usage("\(a) needs a value") }
                values[name] = args[i + 1]
                i += 2
            }
        }

        subscript(_ name: String) -> String? { values[name] }
        func has(_ flag: String) -> Bool { flags.contains(flag) }
        func required(_ name: String) throws -> String {
            guard let v = values[name], !v.isEmpty else { throw Usage("--\(name) is required") }
            return v
        }
    }
}
