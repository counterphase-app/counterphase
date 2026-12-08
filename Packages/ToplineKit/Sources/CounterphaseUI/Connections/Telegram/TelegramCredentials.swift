// R3-C: the user's own Telegram API credentials (my.telegram.org) and the TDLib database. Credentials and the
// database key live in the Keychain through the app's secret store; the database lives in the app's container.
// Log out and Forget removes all three.

import CounterphaseCore
import Foundation
import Security

public struct TelegramCredentialStore: Sendable {
    public static let apiIDAccount = "telegram.api_id"
    public static let apiHashAccount = "telegram.api_hash"
    public static let databaseKeyAccount = "telegram.database_key"

    let secrets: any SecretWriting
    public init(secrets: any SecretWriting) { self.secrets = secrets }

    public enum Problem: Error, Equatable, Sendable, CustomStringConvertible {
        case apiID, apiHash
        public var description: String {
            switch self {
            case .apiID: "The API ID is the number shown on my.telegram.org under App configuration."
            case .apiHash: "The API hash is 32 letters and digits (0–9, a–f) from my.telegram.org."
            }
        }
    }

    /// Checks the two fields as typed. The values themselves never appear in the problem text.
    public static func validate(apiID: String, apiHash: String) -> Result<TelegramAPICredentials, Problem> {
        let id = apiID.trimmingCharacters(in: .whitespacesAndNewlines)
        let hash = apiHash.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !id.isEmpty, id.allSatisfy(\.isNumber), let n = Int32(id), n > 0 else { return .failure(.apiID) }
        guard hash.count == 32, hash.allSatisfy({ $0.isHexDigit }) else { return .failure(.apiHash) }
        return .success(TelegramAPICredentials(apiID: n, apiHash: hash))
    }

    public func save(_ c: TelegramAPICredentials) throws {
        try secrets.set(String(c.apiID), for: Self.apiIDAccount)
        try secrets.set(c.apiHash, for: Self.apiHashAccount)
    }

    public func load() -> TelegramAPICredentials? {
        guard let id = (try? secrets.get(Self.apiIDAccount)) ?? nil, let hash = (try? secrets.get(Self.apiHashAccount)) ?? nil,
              case .success(let c) = Self.validate(apiID: id, apiHash: hash) else { return nil }
        return c
    }

    public var hasCredentials: Bool { load() != nil }

    /// The database key, made on first use: 32 random bytes, base64, only in the Keychain.
    public func databaseKey() throws -> Data {
        if let s = try secrets.get(Self.databaseKeyAccount), let d = Data(base64Encoded: s), d.count == 32 { return d }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw TelegramClientError.unavailable("No secure random bytes") }
        try secrets.set(Data(bytes).base64EncodedString(), for: Self.databaseKeyAccount)
        return Data(bytes)
    }

    /// Removes the credentials and the database key.
    public func forget() throws {
        for a in [Self.apiIDAccount, Self.apiHashAccount, Self.databaseKeyAccount] { try secrets.delete(a) }
    }
}

/// Where TDLib keeps its files, and the key it encrypts its database with.
public struct TelegramDatabase: Sendable {
    public var directory: URL
    public var encryptionKey: Data

    public init(directory: URL, encryptionKey: Data) { self.directory = directory; self.encryptionKey = encryptionKey }

    /// Application Support/Counterphase/Telegram inside the sandbox container.
    public static func defaultDirectory() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return Brand.supportFolder(in: base).appendingPathComponent("Telegram", isDirectory: true)
    }

    public static func open(directory: URL? = nil, credentials: TelegramCredentialStore) throws -> TelegramDatabase {
        let dir = try directory ?? defaultDirectory()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return TelegramDatabase(directory: dir, encryptionKey: try credentials.databaseKey())
    }

    /// Deletes TDLib's database and files.
    public static func delete(directory: URL? = nil) throws {
        let dir = try directory ?? defaultDirectory()
        if FileManager.default.fileExists(atPath: dir.path) { try FileManager.default.removeItem(at: dir) }
    }
}

/// Logging for the Telegram connection: only fixed phrases and counts reach it; anything that might hold a phone
/// number, code, password, API hash or message text is replaced before it is kept.
public enum TelegramLog {
    public static func redact(_ text: String, secrets: [String]) -> String {
        var out = text
        for s in secrets where s.count >= 3 { out = out.replacingOccurrences(of: s, with: "•••") }
        // Runs of 5+ digits (phone numbers, codes, IDs) and 32-character hex strings (API hashes).
        out = out.replacingOccurrences(of: "[0-9a-fA-F]{32}", with: "•••", options: .regularExpression)
        out = out.replacingOccurrences(of: "\\+?[0-9][0-9 ]{4,}", with: "•••", options: .regularExpression)
        return out
    }
}
