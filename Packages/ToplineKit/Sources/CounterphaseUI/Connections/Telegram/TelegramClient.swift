// R3-C: Telegram direct messages and groups, read-only, through the official TDLib. The app talks to Telegram only
// through `TelegramClient`, which has no way to send, react, mark as read or open a chat: read-only by construction.
//
// Binding decision (1 December 2026, docs/briefs/counterphase-telegram.md): TDLibKit (Swiftgram, MIT) over
// TDLibFramework (MIT; TDLib itself is Boost-licensed) is the maintained Swift wrapper, but it ships a prebuilt
// multi-platform binary of ~300 MB to download, which breaks the app's size and build budgets for one optional
// connection. So the real binding is NOT included yet: `UnavailableTelegramClient` is what the app uses, and
// `InMemoryTelegramClient` drives tests and screenshots. NEXT STEP: a `TDLibTelegramClient` in its own target that
// calls only setTdlibParameters (database inside the app container, `database_encryption_key` from
// `TelegramDatabase`), setAuthenticationPhoneNumber / checkAuthenticationCode / checkAuthenticationPassword, getMe,
// loadChats + getChat, getChatHistory (offset 0, only_local false), logOut. Never openChat, viewMessages,
// sendMessage or any other write.

import Foundation

public struct TelegramUser: Sendable, Hashable, Codable {
    public var id: Int64
    public var name: String
    public init(id: Int64, name: String) { self.id = id; self.name = name }
}

public struct TelegramChat: Sendable, Hashable, Identifiable {
    public enum Kind: Sendable, Hashable {
        /// A one-to-one chat with a person.
        case direct(userID: Int64)
        case group
        /// Broadcast channels the user is in; their posts are not "waiting on you".
        case channel
        case bot
    }
    public var id: Int64
    public var title: String
    public var kind: Kind
    /// The user muted it in Telegram.
    public var muted: Bool
    /// The user archived it in Telegram.
    public var archived: Bool

    public init(id: Int64, title: String, kind: Kind, muted: Bool = false, archived: Bool = false) {
        self.id = id; self.title = title; self.kind = kind; self.muted = muted; self.archived = archived
    }
}

public struct TelegramMessage: Sendable, Hashable, Identifiable {
    public var id: Int64
    public var chatID: Int64
    public var senderID: Int64
    public var senderName: String
    /// Sent by the signed-in user.
    public var outgoing: Bool
    public var date: Date
    /// Plain text or the caption; media without one is described ("Photo").
    public var text: String
    /// Mentions or replies to the signed-in user.
    public var mentionsMe: Bool
    /// The sender is a bot (TDLib's userTypeBot): judged as an agent.
    public var senderIsBot: Bool

    public init(id: Int64, chatID: Int64, senderID: Int64, senderName: String, outgoing: Bool, date: Date, text: String, mentionsMe: Bool = false,
                senderIsBot: Bool = false) {
        self.id = id; self.chatID = chatID; self.senderID = senderID; self.senderName = senderName; self.outgoing = outgoing
        self.date = date; self.text = text; self.mentionsMe = mentionsMe; self.senderIsBot = senderIsBot
    }
}

public enum TelegramAuthState: Sendable, Equatable {
    /// No api_id/api_hash saved yet.
    case needsCredentials
    case waitingForPhone
    case waitingForCode(sentTo: String)
    case waitingForPassword(hint: String)
    case ready(TelegramUser)
    case loggedOut
    /// This build cannot connect (no TDLib binding) or TDLib failed to start.
    case unavailable(String)

    public var isReady: Bool { if case .ready = self { true } else { false } }
}

/// The API credentials from my.telegram.org. Kept in the Keychain; never printed, logged or written to a file.
public struct TelegramAPICredentials: Sendable, Equatable, CustomStringConvertible, CustomDebugStringConvertible {
    public var apiID: Int32
    public var apiHash: String
    public init(apiID: Int32, apiHash: String) { self.apiID = apiID; self.apiHash = apiHash }

    public var description: String { "TelegramAPICredentials(api_id: •••, api_hash: •••)" }
    public var debugDescription: String { description }
}

public enum TelegramClientError: Error, Equatable, Sendable, CustomStringConvertible {
    case unavailable(String)
    case wrongState
    case rejected(String)

    /// Safe to show and to log: built from Telegram's error code text, never from what the user typed.
    public var description: String {
        switch self {
        case .unavailable(let why): why
        case .wrongState: "Telegram is not waiting for that step"
        case .rejected(let why): why
        }
    }
}

public protocol TelegramClient: Sendable {
    /// False when this build cannot connect at all (no TDLib binding): Settings says so instead of asking for credentials.
    var isAvailable: Bool { get }
    func authState() async -> TelegramAuthState
    /// Starts TDLib with the credentials and the encrypted database; moves to the phone step or straight to ready.
    func start(credentials: TelegramAPICredentials, database: TelegramDatabase) async throws
    func submitPhone(_ phone: String) async throws
    func submitCode(_ code: String) async throws
    func submitPassword(_ password: String) async throws
    /// The main chat list (archived chats included, flagged), most recent first.
    func chats(limit: Int) async throws -> [TelegramChat]
    /// The latest messages of a chat, oldest first. Reading them never marks them read.
    func latestMessages(chat: Int64, limit: Int) async throws -> [TelegramMessage]
    func logOut() async throws
}

extension TelegramClient {
    public var isAvailable: Bool { true }
}

// MARK: - This build

/// What the app uses until the TDLib binding lands: credentials can be saved, nothing connects.
public struct UnavailableTelegramClient: TelegramClient {
    public static let reason = "Telegram messages cannot connect in this build yet: it does not include Telegram's own library (TDLib)."
    public init() {}
    public var isAvailable: Bool { false }
    public func authState() async -> TelegramAuthState { .unavailable(Self.reason) }
    public func start(credentials: TelegramAPICredentials, database: TelegramDatabase) async throws { throw TelegramClientError.unavailable(Self.reason) }
    public func submitPhone(_ phone: String) async throws { throw TelegramClientError.unavailable(Self.reason) }
    public func submitCode(_ code: String) async throws { throw TelegramClientError.unavailable(Self.reason) }
    public func submitPassword(_ password: String) async throws { throw TelegramClientError.unavailable(Self.reason) }
    public func chats(limit: Int) async throws -> [TelegramChat] { [] }
    public func latestMessages(chat: Int64, limit: Int) async throws -> [TelegramMessage] { [] }
    public func logOut() async throws {}
}

// MARK: - In memory (tests and screenshots)

/// A scripted Telegram: phone → code → optional password, then fixed chats and messages. Records what was asked of it
/// so tests can check nothing but reads happened.
public actor InMemoryTelegramClient: TelegramClient {
    public private(set) var state: TelegramAuthState = .needsCredentials
    public var code = "12345"
    public var password: String?
    public var me = TelegramUser(id: 1, name: "Reader")
    public var chatList: [TelegramChat]
    public var messages: [Int64: [TelegramMessage]]
    public private(set) var calls: [String] = []

    public init(chats: [TelegramChat] = [], messages: [Int64: [TelegramMessage]] = [:], password: String? = nil) {
        self.chatList = chats; self.messages = messages; self.password = password
    }

    public func authState() async -> TelegramAuthState { state }

    public func start(credentials: TelegramAPICredentials, database: TelegramDatabase) async throws {
        calls.append("start")
        guard credentials.apiID > 0, !credentials.apiHash.isEmpty else { throw TelegramClientError.rejected("API_ID_INVALID") }
        if case .ready = state { return }
        state = .waitingForPhone
    }

    public func submitPhone(_ phone: String) async throws {
        calls.append("phone")
        guard state == .waitingForPhone else { throw TelegramClientError.wrongState }
        guard phone.filter(\.isNumber).count >= 7 else { throw TelegramClientError.rejected("PHONE_NUMBER_INVALID") }
        state = .waitingForCode(sentTo: "Telegram on your other device")
    }

    public func submitCode(_ c: String) async throws {
        calls.append("code")
        guard case .waitingForCode = state else { throw TelegramClientError.wrongState }
        guard c == code else { throw TelegramClientError.rejected("PHONE_CODE_INVALID") }
        state = password == nil ? .ready(me) : .waitingForPassword(hint: "")
    }

    public func submitPassword(_ p: String) async throws {
        calls.append("password")
        guard case .waitingForPassword = state else { throw TelegramClientError.wrongState }
        guard p == password else { throw TelegramClientError.rejected("PASSWORD_HASH_INVALID") }
        state = .ready(me)
    }

    public func chats(limit: Int) async throws -> [TelegramChat] {
        calls.append("chats")
        guard state.isReady else { throw TelegramClientError.wrongState }
        return Array(chatList.prefix(limit))
    }

    public func latestMessages(chat: Int64, limit: Int) async throws -> [TelegramMessage] {
        calls.append("history")
        guard state.isReady else { throw TelegramClientError.wrongState }
        return Array((messages[chat] ?? []).sorted { $0.date < $1.date }.suffix(limit))
    }

    public func logOut() async throws {
        calls.append("logout")
        state = .loggedOut
    }

    public func setReady() { state = .ready(me) }
}
