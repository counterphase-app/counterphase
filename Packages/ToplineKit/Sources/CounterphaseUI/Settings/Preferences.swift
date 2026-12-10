// The preferences Settings and onboarding write, each one JSON value in the store's `setting` table. Nothing here
// holds a key, a password or mail text. Unknown or missing fields decode to their defaults, so an older file never
// stops the app.

import Foundation
import AppKit
import SwiftUI
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import CounterphaseMail

/// Font family for composing emails (Settings → Mail → How you write).
public enum ComposeFontChoice: String, Codable, Sendable, CaseIterable, Identifiable, Hashable {
    case system
    case helvetica
    case serif
    case rounded
    case mono

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .system: "System (San Francisco)"
        case .helvetica: "Helvetica Neue"
        case .serif: "Georgia (Serif)"
        case .rounded: "SF Rounded"
        case .mono: "Monospace"
        }
    }

    /// CSS `font-family` stack emitted in outgoing HTML emails.
    public var cssFamily: String {
        switch self {
        case .system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"
        case .helvetica: "'Helvetica Neue', Helvetica, Arial, sans-serif"
        case .serif: "Georgia, 'Times New Roman', serif"
        case .rounded: "ui-rounded, 'SF Pro Rounded', -apple-system, BlinkMacSystemFont, sans-serif"
        case .mono: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
        }
    }

    public static func titled(_ title: String) -> ComposeFontChoice? {
        allCases.first { $0.title == title }
    }

    #if os(macOS)
    public func nsFont(size: CGFloat) -> NSFont {
        switch self {
        case .system:
            return NSFont.systemFont(ofSize: size)
        case .helvetica:
            return NSFont(name: "Helvetica Neue", size: size) ?? NSFont.systemFont(ofSize: size)
        case .serif:
            return NSFont(name: "Georgia", size: size) ?? NSFont.systemFont(ofSize: size)
        case .rounded:
            let base = NSFont.systemFont(ofSize: size)
            if let desc = base.fontDescriptor.withDesign(.rounded), let f = NSFont(descriptor: desc, size: size) { return f }
            return base
        case .mono:
            return NSFont.monospacedSystemFont(ofSize: size, weight: .regular)
        }
    }
    #endif

    public func swiftUIFont(size: CGFloat) -> Font {
        switch self {
        case .system: .system(size: size)
        case .helvetica: .custom("Helvetica Neue", size: size)
        case .serif: .custom("Georgia", size: size)
        case .rounded: .system(size: size, design: .rounded)
        case .mono: .system(size: size, design: .monospaced)
        }
    }
}

public enum ComposeFontSize {
    public static let defaultSize = 14
    public static let choices = [12, 13, 14, 15, 16, 18]
    public static func clamp(_ n: Int) -> Int { min(max(n, 11), 24) }
    public static func label(_ n: Int) -> String { n == defaultSize ? "\(n) pt (Default)" : "\(n) pt" }
    public static func size(fromLabel s: String) -> Int? {
        Int(s.split(separator: " ").first ?? "")
    }
}

/// Settings → Mail.
public struct MailPreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.mail"
    /// Opening a mail in the reader marks it read on the server (a guarded write, read back, undoable). Off: opening
    /// changes nothing in the mailbox.
    public var markReadOnOpen: Bool
    /// How you write: the greeting ("Hi {first},") and closing applied around a drafted reply, on this Mac.
    public var greeting: String
    public var closing: String
    /// Added once below the reply ("-- " and this), as Mail does. Empty: none.
    public var signature: String
    /// Written instructions for drafted replies ("Short and warm. Never offer a call."). They win over the style
    /// Counterphase learns from replies you send.
    public var replyInstructions: String
    /// Undo send: seconds before a send leaves this Mac (5, 10, 20 or 30).
    public var undoSendSeconds: Int
    /// Remote images: ask first (the default, Marc 7 Dec 2026), or load when a mail opens. Senders whose images always load are kept
    /// apart (`MailImageSenders`), so the reader can add one without racing an open Settings window.
    public var remoteImages: RemoteImageMode
    /// The owner has chosen (in the reader or Settings). Until then pictures wait, whatever `remoteImages` says: a
    /// picture's address can tell the sender a mail was opened (final review, 3 December 2026, Astra #9). A record
    /// saved before this existed already holds an explicit choice, so it counts as chosen.
    public var remoteImagesChosen: Bool
    /// What a row's checkmark does: Archive (the default) or Delete, which moves the mail to Trash.
    public var checkmark: MailCheckmark
    /// Compose body font family and size (Settings → Mail → How you write).
    public var composeFont: ComposeFontChoice
    public var composeFontSize: Int
    /// Ask before archiving a whole Held back section with E (default: on).
    public var confirmBulkArchive: Bool
    /// Automatically archive the original mail on the server after a reply is sent (opt-in; default: off).
    public var archiveAfterReply: Bool

    public init(markReadOnOpen: Bool = false, greeting: String = ReplyFrame.defaultGreeting, closing: String = ReplyFrame.defaultClosing,
                signature: String = "", undoSendSeconds: Int = UndoSendDelay.defaultSeconds, remoteImages: RemoteImageMode = .ask,
                replyInstructions: String = "", checkmark: MailCheckmark = .archive, remoteImagesChosen: Bool = false,
                composeFont: ComposeFontChoice = .system, composeFontSize: Int = ComposeFontSize.defaultSize,
                confirmBulkArchive: Bool = true, archiveAfterReply: Bool = false) {
        self.checkmark = checkmark
        self.remoteImagesChosen = remoteImagesChosen
        self.markReadOnOpen = markReadOnOpen; self.greeting = greeting; self.closing = closing; self.signature = signature
        self.replyInstructions = replyInstructions
        self.undoSendSeconds = UndoSendDelay.clamp(undoSendSeconds)
        self.remoteImages = remoteImages
        self.composeFont = composeFont
        self.composeFontSize = ComposeFontSize.clamp(composeFontSize)
        self.confirmBulkArchive = confirmBulkArchive
        self.archiveAfterReply = archiveAfterReply
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        markReadOnOpen = try c.decodeIfPresent(Bool.self, forKey: .markReadOnOpen) ?? false
        greeting = try c.decodeIfPresent(String.self, forKey: .greeting) ?? ReplyFrame.defaultGreeting
        closing = try c.decodeIfPresent(String.self, forKey: .closing) ?? ReplyFrame.defaultClosing
        signature = try c.decodeIfPresent(String.self, forKey: .signature) ?? ""
        replyInstructions = (try? c.decodeIfPresent(String.self, forKey: .replyInstructions)) ?? ""
        undoSendSeconds = UndoSendDelay.clamp(try c.decodeIfPresent(Int.self, forKey: .undoSendSeconds) ?? UndoSendDelay.defaultSeconds)
        remoteImages = (try? c.decodeIfPresent(RemoteImageMode.self, forKey: .remoteImages)) ?? .ask
        remoteImagesChosen = (try? c.decodeIfPresent(Bool.self, forKey: .remoteImagesChosen)) ?? c.contains(.remoteImages)
        checkmark = (try? c.decodeIfPresent(MailCheckmark.self, forKey: .checkmark)) ?? .archive
        composeFont = (try? c.decodeIfPresent(ComposeFontChoice.self, forKey: .composeFont)) ?? .system
        composeFontSize = ComposeFontSize.clamp((try? c.decodeIfPresent(Int.self, forKey: .composeFontSize)) ?? ComposeFontSize.defaultSize)
        confirmBulkArchive = (try? c.decodeIfPresent(Bool.self, forKey: .confirmBulkArchive)) ?? true
        archiveAfterReply = (try? c.decodeIfPresent(Bool.self, forKey: .archiveAfterReply)) ?? false
    }

    /// What applies now: Ask first until the owner has chosen.
    public var effectiveRemoteImages: RemoteImageMode { remoteImagesChosen ? remoteImages : .ask }

    /// The greeting and closing as the composer applies them.
    public var frame: ReplyFrame { ReplyFrame(greeting: greeting, closing: closing) }
}

/// Settings → Mail → Remote images: senders whose images load even when the setting is "Ask first" (the reader's
/// "Always for this sender"). Addresses only, lower-cased.
public struct MailImageSenders: Codable, Sendable, Hashable {
    public static let key = "prefs.mail.imageSenders"
    public var senders: [String]

    public init(senders: [String] = []) { self.senders = senders }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        senders = (try? c.decodeIfPresent([String].self, forKey: .senders)) ?? []
    }

    /// Adds a sender once; false when it was already there or empty.
    @discardableResult public mutating func add(_ address: String) -> Bool {
        let key = RemoteImages.senderKey(address)
        guard !key.isEmpty, !senders.contains(key) else { return false }
        senders.append(key)
        return true
    }

    public func policy(_ mode: RemoteImageMode) -> RemoteImagePolicy { RemoteImagePolicy(mode: mode, senders: senders) }
}

/// Settings → Appearance: light, dark or the system's, and which dark palette.
public struct AppearancePreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.appearance"
    public var mode: AppearanceMode
    public var darkStyle: DarkStyle

    public init(mode: AppearanceMode = .system, darkStyle: DarkStyle = .black) { self.mode = mode; self.darkStyle = darkStyle }

    /// Unknown values (a style from a newer build) fall back to the defaults rather than failing the whole record.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = (try? c.decodeIfPresent(AppearanceMode.self, forKey: .mode)) ?? .system
        darkStyle = (try? c.decodeIfPresent(DarkStyle.self, forKey: .darkStyle)) ?? .black
    }

    /// The palette these choices give under the system's colour scheme.
    public func palette(system: ColorScheme) -> APPalette {
        APPalette.forScheme(mode.colorScheme ?? system, darkStyle: darkStyle)
    }

    /// The AppKit appearance to set on the app: nil follows the system.
    public var appAppearance: NSAppearance.Name? {
        switch mode {
        case .system: nil
        case .light: .aqua
        case .dark: .darkAqua
        }
    }

    /// Applies the mode to every window at once (main, Settings, sheets). Does nothing without a running app (tests).
    @MainActor public func applyToApp() {
        guard let app = NSApp else { return }
        let name = appAppearance
        if app.appearance?.name != name { app.appearance = name.flatMap(NSAppearance.init(named:)) }
    }
}

/// A world clock as stored: a label and an IANA time zone.
public struct WorldClockPreference: Codable, Sendable, Hashable, Identifiable {
    public var name: String
    public var timeZone: String
    public var id: String { timeZone + "|" + name }
    public init(name: String, timeZone: String) { self.name = name; self.timeZone = timeZone }
}

/// Settings → Brief.
public struct BriefPreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.brief"
    public static let maxClocks = 4
    public static let maxChips = 12

    /// The top bar, in order. Older saves (world clocks and a weather switch) become chips when read.
    public var chips: [BriefChipSpec] = BriefChipSpec.defaults
    /// host → when you allowed it (the consent box in the + chip's form). A weather chip in this list counts as
    /// Open-Meteo's OK, as the weather switch always did.
    public var chipConsents: [String: Date] = [:]
    /// The weather place, kept while weather is off so switching it back on remembers it.
    public var lastWeatherPlace: String = ""
    /// The deliveries side panel is open at launch.
    public var sidePanel: Bool
    /// Travel times are opt-in: event addresses and the starting point go to Apple Maps while on.
    public var travelOn: Bool = false
    /// When the user first switched travel times on here (the disclosure beside the switch). counterphase.toml's
    /// `[travel] enabled = true` works only once this is set.
    public var travelConsentAt: Date? = nil
    /// `TravelMode` raw values, at most two.
    public var travelModes: [String] = TravelMode.defaults.map(\.rawValue)
    /// Start from the typed home address instead of the current location.
    public var travelFromHome: Bool = false
    public var travelHome: String = ""
    /// Day rows switched off in Settings → Brief → On the Brief or with "Not on the Brief" (`BriefDayRowKind` raw
    /// values). Each kind is on by default: it shows nothing until the day calls for it.
    public var dayRowsOff: [String] = []

    public init(clocks: [WorldClockPreference] = [], weatherOn: Bool = false, weatherPlace: String = "", sidePanel: Bool = true) {
        self.sidePanel = sidePanel
        self.chips = Self.legacyChips(clocks: clocks, weatherOn: weatherOn, weatherPlace: weatherPlace)
        self.lastWeatherPlace = weatherPlace
    }

    enum CodingKeys: String, CodingKey {
        case chips, chipConsents, lastWeatherPlace, sidePanel, travelOn, travelConsentAt, travelModes, travelFromHome, travelHome, dayRowsOff
        case clocks, weatherOn, weatherPlace     // before chips (read only)
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let saved = try? c.decodeIfPresent([BriefChipSpec].self, forKey: .chips) {
            chips = Array(saved.prefix(Self.maxChips))
            lastWeatherPlace = try c.decodeIfPresent(String.self, forKey: .lastWeatherPlace) ?? ""
        } else {
            let clocks = Array((try c.decodeIfPresent([WorldClockPreference].self, forKey: .clocks) ?? []).prefix(Self.maxClocks))
            let place = try c.decodeIfPresent(String.self, forKey: .weatherPlace) ?? ""
            chips = Self.legacyChips(clocks: clocks, weatherOn: try c.decodeIfPresent(Bool.self, forKey: .weatherOn) ?? false, weatherPlace: place)
            lastWeatherPlace = place
        }
        chipConsents = (try? c.decodeIfPresent([String: Date].self, forKey: .chipConsents)) ?? [:]
        sidePanel = try c.decodeIfPresent(Bool.self, forKey: .sidePanel) ?? true
        travelOn = try c.decodeIfPresent(Bool.self, forKey: .travelOn) ?? false
        travelConsentAt = try c.decodeIfPresent(Date.self, forKey: .travelConsentAt)
        travelModes = try c.decodeIfPresent([String].self, forKey: .travelModes) ?? TravelMode.defaults.map(\.rawValue)
        travelFromHome = try c.decodeIfPresent(Bool.self, forKey: .travelFromHome) ?? false
        travelHome = try c.decodeIfPresent(String.self, forKey: .travelHome) ?? ""
        dayRowsOff = (try? c.decodeIfPresent([String].self, forKey: .dayRowsOff)) ?? []
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(chips, forKey: .chips)
        try c.encode(chipConsents, forKey: .chipConsents)
        try c.encode(lastWeatherPlace, forKey: .lastWeatherPlace)
        try c.encode(sidePanel, forKey: .sidePanel)
        try c.encode(travelOn, forKey: .travelOn)
        try c.encodeIfPresent(travelConsentAt, forKey: .travelConsentAt)
        try c.encode(travelModes, forKey: .travelModes)
        try c.encode(travelFromHome, forKey: .travelFromHome)
        try c.encode(travelHome, forKey: .travelHome)
        if !dayRowsOff.isEmpty { try c.encode(dayRowsOff, forKey: .dayRowsOff) }
    }

    static func legacyChips(clocks: [WorldClockPreference], weatherOn: Bool, weatherPlace: String) -> [BriefChipSpec] {
        var out = BriefChipSpec.defaults
        out += clocks.prefix(maxClocks).map { BriefChipSpec(.worldClock, label: $0.name.isEmpty ? nil : $0.name, zone: $0.timeZone) }
        if weatherOn { out.append(BriefChipSpec(.weather, place: weatherPlace)) }
        return out
    }

    /// World clocks on the bar (kept for Settings and older callers; the chips are the record).
    public var clocks: [WorldClockPreference] {
        get { chips.compactMap { c in c.kind == .worldClock ? c.zone.map { WorldClockPreference(name: c.label ?? WorldClockText.city($0), timeZone: $0) } : nil } }
        set {
            let others = chips.filter { $0.kind != .worldClock }
            let clocks = newValue.prefix(Self.maxClocks).map { BriefChipSpec(.worldClock, label: $0.name.isEmpty ? nil : $0.name, zone: $0.timeZone) }
            // World clocks keep their place after the local clock.
            let head = others.prefix { $0.kind == .clock }
            chips = Array(head) + clocks + others.dropFirst(head.count)
        }
    }

    /// The weather switch: on puts a weather chip on the bar (that is Open-Meteo's OK); off removes it, and the side
    /// panel's other places with it: they share Open-Meteo's OK, which this switch is.
    public var weatherOn: Bool {
        get { chips.contains { $0.kind == .weather } }
        set {
            guard newValue != weatherOn else { return }
            if newValue { chips.append(BriefChipSpec(.weather, place: lastWeatherPlace.isEmpty ? nil : lastWeatherPlace)) }
            else { chips.removeAll { $0.kind == .weather } }
        }
    }

    /// Whether a kind of day row may join Today.
    public func dayRowOn(_ kind: BriefDayRowKind) -> Bool { !dayRowsOff.contains(kind.rawValue) }

    public mutating func setDayRow(_ kind: BriefDayRowKind, on: Bool) {
        dayRowsOff.removeAll { $0 == kind.rawValue }
        if !on { dayRowsOff.append(kind.rawValue) }
    }

    public var weatherPlace: String {
        get { chips.first { $0.kind == .weather }?.place ?? lastWeatherPlace }
        set {
            lastWeatherPlace = newValue
            if let i = chips.firstIndex(where: { $0.kind == .weather }) { chips[i].place = newValue.isEmpty ? nil : newValue }
        }
    }

    /// Weather only when switched on and a place is named.
    public var weatherWanted: Bool { weatherOn && !weatherPlace.trimmingCharacters(in: .whitespaces).isEmpty }

    /// Hosts with your OK: those accepted in the + chip's form, and Open-Meteo while weather is on here.
    public var consentedHosts: Set<String> {
        var out = Set(chipConsents.keys)
        if weatherOn { out.insert(BriefChipHosts.weather) }
        return out
    }

    /// The Brief's strip settings; the weather reading comes from the fetcher.
    public func briefSettings(weather: BriefWeather?) -> BriefSettings {
        var s = BriefSettings(chips: chips.filter { $0.kind != .worldClock || $0.zone.flatMap(TimeZone.init(identifier:)) != nil },
                              weather: weatherWanted ? weather : nil, consented: consentedHosts)
        s.dayRowsOff = Set(dayRowsOff.compactMap(BriefDayRowKind.init(rawValue:)))
        return s
    }
}

/// The top bar in force: counterphase.toml's `[[brief.chips]]` when it lists any, else Settings'.
public enum BriefChipResolution {
    public static func chips(_ prefs: BriefPreferences, file: [BriefChipSpec]?) -> [BriefChipSpec] {
        if let file, !file.isEmpty { return file }
        return prefs.chips
    }

    /// The weather place to fetch for: the bar's weather chip, when Open-Meteo has your OK.
    public static func weatherPlace(_ prefs: BriefPreferences, file: [BriefChipSpec]?) -> String? {
        guard prefs.consentedHosts.contains(BriefChipHosts.weather),
              let p = chips(prefs, file: file).first(where: { $0.kind == .weather })?.place?.trimmingCharacters(in: .whitespaces), !p.isEmpty else { return nil }
        return p
    }
}

/// Settings → You: short facts for judging relevance (the prototype's context.json). Used in the summary prompt only.
public enum ProfilePreferences {
    public static let key = "profile.context"

    public static func load(from store: CounterphaseStore) -> ReaderContext {
        (try? store.setting(key, as: ReaderContext.self)) ?? ReaderContext()
    }

    public static func save(_ context: ReaderContext, to store: CounterphaseStore) throws {
        try store.setSetting(key, json: ReaderContext(about: clean(context.about), names: clean(context.names),
                                                     interests: clean(context.interests), sites: OwnContent.sites(context.sites)))
    }

    /// Trimmed, empty lines dropped, duplicates removed in order.
    public static func clean(_ lines: [String]) -> [String] {
        var seen = Set<String>()
        return lines.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
    }
}

/// Favourite writers (`Favourites`, shared with the pipeline's `derive_favourites`). Entries added or edited here are
/// "manual" and survive every refresh; a derived entry switched off stays off.
public enum FavouritePreferences {
    public static func load(from store: CounterphaseStore) -> Favourites {
        (try? store.setting(RuntimeStore.favouritesKey, as: Favourites.self)) ?? Favourites()
    }

    public static func save(_ favourites: Favourites, to store: CounterphaseStore) throws {
        var seen = Set<String>()
        let creators = favourites.creators.compactMap { c -> Creator? in
            let match = c.match.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !match.isEmpty, seen.insert(match.lowercased()).inserted else { return nil }
            var c = c
            c.match = match
            return c
        }
        try store.setSetting(RuntimeStore.favouritesKey, json: Favourites(creators: creators, interests: ProfilePreferences.clean(favourites.interests)))
    }
}

/// Whether first-run onboarding has finished. Kept in the store, so wiping all data brings onboarding back.
public enum OnboardingRecord {
    public static let key = "onboarding.completed"

    public static func isComplete(_ store: CounterphaseStore) -> Bool { (try? store.setting(key)) != nil }

    public static func markComplete(_ store: CounterphaseStore, at date: Date = Date()) throws {
        try store.setSetting(key, String(Int(date.timeIntervalSince1970)))
    }

    /// Written when a first-run onboarding begins (5 December 2026). With it and no completion, onboarding was cut
    /// short (the app quit after Connect) and resumes; mail accounts without it were set up before onboarding existed.
    public static let startedKey = "onboarding.started"

    public static func isStarted(_ store: CounterphaseStore) -> Bool { (try? store.setting(startedKey)) != nil }

    public static func markStarted(_ store: CounterphaseStore, at date: Date = Date()) throws {
        guard !isStarted(store) else { return }
        try store.setSetting(startedKey, String(Int(date.timeIntervalSince1970)))
    }
}

extension CounterphaseStore {
    /// A preference value, or its default when missing or unreadable.
    func preference<T: Codable>(_ key: String, default value: T) -> T { (try? setting(key, as: T.self)) ?? value }
}
