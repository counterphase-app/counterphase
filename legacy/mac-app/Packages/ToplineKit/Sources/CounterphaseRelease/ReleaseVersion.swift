// Version numbers for releases and Sparkle updates (docs/distribution.md → Versioning).
//
// CFBundleShortVersionString is the marketing version in the VERSION file at the repository root ("0.1.0"): what
// people see. CFBundleVersion is the build number, the commit count of HEAD: what Sparkle compares (sparkle:version),
// so it must rise with every release. Foundation only; the release script reaches this through `counterphase-release`.

import Foundation

public enum ReleaseError: Error, Equatable, CustomStringConvertible {
    case badVersion(String)
    case badBuild(String)
    case buildNotNewer(build: Int, newest: Int, version: String)
    case versionOlder(version: String, newest: String)
    case noChangelogSection(String)
    case badSignature(String)
    case badAppcast(String)
    case badSetting(String)

    public var description: String {
        switch self {
        case .badVersion(let v):
            "\"\(v)\" is not a version: use one to three whole numbers separated by dots, such as 0.2.0 (Apple allows nothing else in CFBundleShortVersionString)."
        case .badBuild(let b):
            "\"\(b)\" is not a build number: use a whole number above 0 (the commit count of HEAD)."
        case .buildNotNewer(let build, let newest, let version):
            "build \(build) is not newer than build \(newest) (\(version)) already in the appcast. Sparkle compares build numbers, so a release needs a higher one: release from a later commit of main."
        case .versionOlder(let version, let newest):
            "version \(version) is older than \(newest) already in the appcast. Raise VERSION."
        case .noChangelogSection(let v):
            "CHANGELOG.md has no section for \(v). Add a heading \"## \(v)\" with the release notes."
        case .badSignature(let s):
            "could not read sign_update's output (expected sparkle:edSignature=\"…\" length=\"…\"): \(s)"
        case .badAppcast(let why):
            "the existing appcast could not be read: \(why)"
        case .badSetting(let why):
            why
        }
    }
}

/// A marketing version: one to three whole numbers, compared numerically ("0.10" is after "0.9"; "1.0" equals "1").
public struct MarketingVersion: Comparable, Hashable, Sendable, CustomStringConvertible {
    public let components: [Int]
    /// As written (after trimming), so the app shows exactly what the VERSION file says.
    public let text: String

    public init(_ raw: String) throws {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = t.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count),
              parts.allSatisfy({ !$0.isEmpty && $0.count <= 9 && $0.allSatisfy(\.isASCII) && $0.allSatisfy(\.isNumber) }) else {
            throw ReleaseError.badVersion(t)
        }
        components = parts.map { Int($0)! }
        text = t
    }

    /// The VERSION file's contents: the first line that is not empty or a comment (#).
    public init(file contents: String) throws {
        let line = contents.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty && !$0.hasPrefix("#") }
        try self.init(line ?? "")
    }

    public var description: String { text }

    private var padded: [Int] { components + Array(repeating: 0, count: 3 - components.count) }
    public static func < (a: Self, b: Self) -> Bool { a.padded.lexicographicallyPrecedes(b.padded) }
    public static func == (a: Self, b: Self) -> Bool { a.padded == b.padded }
    public func hash(into h: inout Hasher) { h.combine(padded) }
}

/// The build number (CFBundleVersion, sparkle:version): a whole number above zero.
public struct BuildNumber: Comparable, Hashable, Sendable, CustomStringConvertible {
    public let value: Int

    public init(_ raw: String) throws {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t.count <= 9, t.allSatisfy({ $0.isASCII && $0.isNumber }), let n = Int(t), n > 0 else {
            throw ReleaseError.badBuild(t)
        }
        value = n
    }

    public init(_ value: Int) throws {
        guard value > 0 else { throw ReleaseError.badBuild(String(value)) }
        self.value = value
    }

    public var description: String { String(value) }
    public static func < (a: Self, b: Self) -> Bool { a.value < b.value }
}

/// Whether a new release may join the appcast's items. The build must be above every other item's build (Sparkle only
/// offers a higher sparkle:version) and the version must not go backwards. The same version again replaces its item, so
/// a release can be redone from a later commit; its build must still be higher than the one it replaces.
public enum ReleaseOrder {
    public static func check(version: MarketingVersion, build: BuildNumber, against items: [AppcastItem]) throws {
        for item in items {
            guard let b = Int(item.build) else { continue }
            if b >= build.value, !(b == build.value && item.shortVersion == version.text) {
                throw ReleaseError.buildNotNewer(build: build.value, newest: b, version: item.shortVersion)
            }
            if let v = try? MarketingVersion(item.shortVersion), v > version {
                throw ReleaseError.versionOlder(version: version.text, newest: v.text)
            }
        }
    }
}

/// MARKETING_VERSION values in an Xcode project file, so a test can keep the project's default (used by builds from
/// the Xcode window) in step with the VERSION file (used by `make counterphase` and `make release`).
public enum ProjectVersion {
    public static func marketingVersions(pbxproj: String) -> [String] {
        pbxproj.split(whereSeparator: \.isNewline).compactMap { line in
            let t = line.trimmingCharacters(in: .whitespaces)
            guard t.hasPrefix("MARKETING_VERSION = "), t.hasSuffix(";") else { return nil }
            return String(t.dropFirst("MARKETING_VERSION = ".count).dropLast()).trimmingCharacters(in: CharacterSet(charactersIn: "\" "))
        }
    }
}

/// One `NAME = value` line in an xcconfig file, rewritten in place (or appended), everything else kept as it is.
/// `make sparkle-keys` writes the public key with this.
public enum XcconfigSetting {
    public static func set(_ name: String, to value: String, in text: String) throws -> String {
        guard name.range(of: #"^[A-Z_][A-Z0-9_]*$"#, options: .regularExpression) != nil else {
            throw ReleaseError.badSetting("\"\(name)\" is not a build setting name.")
        }
        guard !value.contains(where: \.isNewline) else { throw ReleaseError.badSetting("a setting's value must be one line.") }
        var lines = text.components(separatedBy: "\n")
        // "//" starts a comment in an xcconfig, even inside a value: a base64 key such as "…VG//flGA=" would be cut there
        // (it happened on 4 December 2026). "$()" expands to nothing, so "/$()/" reads back as "//".
        let escaped = value.replacingOccurrences(of: "//", with: "/$()/")
        let assignment = "\(name) = \(escaped)".trimmingCharacters(in: .whitespaces)
        var found = false
        for i in lines.indices {
            let t = lines[i].trimmingCharacters(in: .whitespaces)
            guard !t.hasPrefix("//"), t.hasPrefix(name) else { continue }
            let rest = t.dropFirst(name.count).trimmingCharacters(in: .whitespaces)
            guard rest.hasPrefix("=") else { continue }
            lines[i] = found ? "" : assignment
            found = true
        }
        if !found {
            if lines.last == "" { lines.removeLast() }
            lines.append(assignment)
            lines.append("")
        }
        return lines.joined(separator: "\n")
    }

    /// A Sparkle EdDSA public key: 32 bytes as base64 (44 characters ending in "=").
    public static func isEdDSAPublicKey(_ key: String) -> Bool {
        guard key.count == 44, let data = Data(base64Encoded: key) else { return false }
        return data.count == 32
    }
}
