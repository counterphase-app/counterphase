// The settings catalogue: every key counterphase.toml accepts, its type, range, default and one line of help. It is
// the single source for validation, defaults.toml, counterphase.schema.json and AGENTS.md. Defaults come from the
// code constants they replace (CounterphaseCore.Freshness, BriefPicks.caps); palette defaults are supplied by the app
// (CounterphaseUI owns the colours), so this target stays free of SwiftUI.

import Foundation
import CounterphaseCore

public enum SettingKind: Sendable, Equatable {
    case choice([String])
    case integer(ClosedRange<Int>)
    /// Accepts an integer or a float.
    case number(ClosedRange<Double>)
    case text(maxLength: Int)
    /// A list of strings; `pattern` (a regular expression) checks each when set.
    case textList(maxItems: Int, maxLength: Int, pattern: String?)
    /// "#rrggbb".
    case colour
    /// `schema = 1`.
    case schemaVersion
    /// true or false.
    case boolean
    /// A list of words from `options`, without repeats, at most `maxItems`.
    case choiceList([String], maxItems: Int)

    var typeLabel: String {
        switch self {
        case .choice(let c): c.joined(separator: " | ")
        case .integer(let r): "integer \(r.lowerBound)–\(r.upperBound)"
        case .number(let r): "number \(KindFormat.number(r.lowerBound))–\(KindFormat.number(r.upperBound))"
        case .text(let n): "text, up to \(n) characters"
        case .textList(let n, let m, _): "list of up to \(n) texts, each up to \(m) characters"
        case .colour: "colour \"#rrggbb\""
        case .schemaVersion: "1"
        case .boolean: "true | false"
        case .choiceList(let c, let n): "list of up to \(n) of " + c.joined(separator: ", ")
        }
    }
}

public enum DefaultValue: Sendable, Equatable {
    case string(String)
    case integer(Int)
    case number(Double)
    case list([String])
    case bool(Bool)

    /// As TOML source.
    public var toml: String {
        switch self {
        case .string(let s): TOMLWriter.quote(s)
        case .integer(let i): String(i)
        case .number(let d): KindFormat.number(d)
        case .list(let l): "[" + l.map(TOMLWriter.quote).joined(separator: ", ") + "]"
        case .bool(let b): b ? "true" : "false"
        }
    }
}

enum KindFormat {
    static func number(_ d: Double) -> String { d == d.rounded() ? String(format: "%.1f", d) : String(d) }
}

public struct SettingSpec: Sendable, Equatable {
    public var path: [String]
    public var kind: SettingKind
    /// Nil: no default of its own (a palette token keeps the built-in colour; appearance follows Settings).
    public var defaultValue: DefaultValue?
    public var help: String
    /// The built-in value comes from Settings; the file only overrides it.
    public var followsSettings: Bool

    public var key: String { path.joined(separator: ".") }

    public init(_ path: [String], _ kind: SettingKind, _ defaultValue: DefaultValue?, _ help: String, followsSettings: Bool = false) {
        self.path = path; self.kind = kind; self.defaultValue = defaultValue; self.help = help; self.followsSettings = followsSettings
    }
}

/// Mail tier headers and Brief panels whose title and subtitle the file can change. Ids are stable.
public enum SectionID: String, Sendable, CaseIterable, Codable {
    case mailNew = "mail_new"
    case mailRecent = "mail_recent"
    case mailHeld = "mail_held"
    case briefToday = "brief_today"
    case briefToProcess = "brief_to_process"
    case briefAgents = "brief_agents"
    case briefWorld = "brief_world"

    /// The built-in wording (moved here from the views, which now read it from the snapshot).
    public var builtIn: SectionText {
        switch self {
        case .mailNew: SectionText(title: "Matters now", subtitle: "What Counterphase thinks deserves you first. Not everything new.")
        case .mailRecent: SectionText(title: "Still relevant", subtitle: "Seen, important, still in your inbox.")
        case .mailHeld: SectionText(title: "Held back", subtitle: "Judged able to wait. Check any time.")
        case .briefToday: SectionText(title: "Today", subtitle: "Coming up next")
        case .briefToProcess: SectionText(title: "Needs you", subtitle: "Mail waiting on a reply or a decision")
        case .briefAgents: SectionText(title: "Your agents", subtitle: "Not connected yet. What they are doing will show here.")
        case .briefWorld: SectionText(title: "Feeds", subtitle: "Not connected yet. Sites, newsletters and podcasts land here, filtered the same way.")
        }
    }

    var place: String {
        switch self {
        case .mailNew: "Mail: the Matters now header"
        case .mailRecent: "Mail: the Still relevant header"
        case .mailHeld: "Mail: the Held back header"
        case .briefToday: "Brief: the Today panel"
        case .briefToProcess: "Brief: the Needs you panel"
        case .briefAgents: "Brief: the Your agents line"
        case .briefWorld: "Brief: the Feeds line"
        }
    }
}

public struct SectionText: Sendable, Hashable, Codable {
    public var title: String
    public var subtitle: String
    public init(title: String, subtitle: String) { self.title = title; self.subtitle = subtitle }
}

public enum ConfigCatalogue {
    public static let schemaVersion = 1
    public static let fileName = "counterphase.toml"
    public static let maxFileBytes = 256 * 1024

    public static let appearances = ["system", "light", "dark"]
    public static let darkStyles = ["black", "graphite", "mocha"]
    public static let densities = ["comfortable", "compact"]
    public static let travelModes = TravelMode.allCases.map(\.rawValue)
    /// The palettes, as `[theme.tokens.<name>]`: light, then the dark styles.
    public static let palettes = ["light"] + darkStyles
    /// The overridable palette tokens (APPalette's colours; the voice tints derive from `voice`).
    public static let tokens = ["background", "card", "card2", "line", "ink", "text", "dim", "faint", "selection",
                                "today", "mail", "agents", "world", "voice", "overdue"]
    static let tokenHelp: [String: String] = [
        "background": "window ground", "card": "cards", "card2": "inner panels", "line": "hairlines", "ink": "headings",
        "text": "body text", "dim": "secondary text", "faint": "quiet text", "selection": "selected row",
        "today": "Today and Reminders (teal)", "mail": "Mail (amber)", "agents": "Your agents (indigo)",
        "world": "Feeds (pink)", "voice": "Counterphase speaking (violet); its tints follow", "overdue": "overdue and errors",
    ]

    public static let caps: [(String, ClosedRange<Int>, String)] = [
        ("mail", 0...10, "new mail posts in To process"),
        ("events", 0...10, "calendar events in Today"),
        ("reminders", 0...10, "due reminders in Today"),
        ("agents", 0...10, "agent threads in Your agents"),
        ("shipped", 0...20, "deliveries in the side panel"),
        ("feeds", 0...5, "feed items in From your feeds"),
    ]

    /// Every key, in file order.
    public static let settings: [SettingSpec] = {
        var out: [SettingSpec] = [
            SettingSpec(["schema"], .schemaVersion, .integer(1), "Format version of this file. Always 1."),
            SettingSpec(["theme", "appearance"], .choice(appearances), .string("system"),
                        "Light, dark or follow macOS. Unset: Settings → Appearance decides.", followsSettings: true),
            SettingSpec(["theme", "dark_style"], .choice(darkStyles), .string("black"),
                        "Which palette dark mode uses. Unset: Settings → Appearance decides.", followsSettings: true),
            SettingSpec(["theme", "text_scale"], .number(0.8...1.5), .number(1.0), "Scales the app's type; 1.0 is the designed size."),
            SettingSpec(["theme", "density"], .choice(densities), .string("comfortable"), "Spacing between rows and cards."),
        ]
        for palette in palettes {
            for t in tokens {
                out.append(SettingSpec(["theme", "tokens", palette, t], .colour, nil, tokenHelp[t] ?? t))
            }
        }
        for id in SectionID.allCases {
            out.append(SettingSpec(["sections", id.rawValue, "title"], .text(maxLength: 60), .string(id.builtIn.title), id.place + ", title"))
            out.append(SettingSpec(["sections", id.rawValue, "subtitle"], .text(maxLength: 140), .string(id.builtIn.subtitle),
                                   id.place + ", subtitle"))
        }
        for (name, range, help) in caps {
            out.append(SettingSpec(["brief", "caps", name], .integer(range), .integer(BriefPicks.caps[name]!), "At most this many " + help + "."))
        }
        let w = FreshnessWindows.standard, day = Freshness.day
        out += [
            SettingSpec(["freshness", "new_hours"], .integer(1...336), .integer(w.new / 3600),
                        "Unseen mail that matters stays New for this many hours. At most recent_days × 24."),
            SettingSpec(["freshness", "recent_days"], .integer(1...60), .integer(w.recent / day),
                        "Mail that matters stays Recent for this many days; held mail older than this is Older."),
            SettingSpec(["freshness", "todo_days"], .integer(1...365), .integer(w.todo / day),
                        "An open request stays in Still to do for this many days."),
            SettingSpec(["freshness", "overdue_days"], .integer(1...365), .integer(w.overdue / day),
                        "A reminder overdue by up to this many days still counts as due now."),
            SettingSpec(["you", "languages"], .textList(maxItems: 10, maxLength: 12, pattern: #"^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$"#), .list([]),
                        "Languages you read, as codes such as \"en\" or \"fr\". Kept for summaries (used from v1b)."),
            SettingSpec(["you", "interests"], .textList(maxItems: 30, maxLength: 60, pattern: nil), .list([]),
                        "Added to the interests in Settings → Learning & You."),
            SettingSpec(["you", "writers"], .textList(maxItems: 100, maxLength: 120, pattern: nil), .list([]),
                        "Favourite writers, by name or address; added to those in Settings → Learning & You."),
            SettingSpec(["travel", "enabled"], .boolean, .bool(false),
                        "Travel times on Brief events with an address. Event addresses and your starting point go to Apple Maps; "
                        + "the first time needs your OK in the app. Unset: Settings → Brief & Agenda decides.", followsSettings: true),
            SettingSpec(["travel", "modes"], .choiceList(travelModes, maxItems: TravelMode.maxChosen), .list(TravelMode.defaults.map(\.rawValue)),
                        "Up to two ways to travel, shown side by side. Unset: Settings → Brief & Agenda decides.", followsSettings: true),
            SettingSpec(["travel", "from"], .text(maxLength: 200), .string("current"),
                        "Where trips start: \"current\" for this Mac's location, or a street address (looked up once). "
                        + "Unset: Settings → Brief & Agenda decides.", followsSettings: true),
        ]
        out.append(SettingSpec(["accounts", "outlook", "client_id"], .text(maxLength: 36), .string(""),
                               "Your own Microsoft Entra application (client) id for Outlook sign-in (docs/outlook-oauth.md). "
                               + "Not a secret. Unset: the id typed in Settings → Accounts.", followsSettings: true))
        out += knowledgeSettings      // R4: [knowledge], KnowledgeConfig.swift
        return out
    }()

    public static let byKey: [String: SettingSpec] = Dictionary(uniqueKeysWithValues: settings.map { ($0.key, $0) })

    /// Arrive in v1b: accepted with a warning and ignored for now.
    public static let later: [String: String] = [
        "rules": "Rules (boost, hold or pin by sender, domain, list or label) arrive in a later version",
        "prompts": "Prompt instructions arrive in a later version",
        "actions": "Smart-action settings arrive in a later version",
        "models": "Model routes arrive in a later version",
    ]

    /// Never configurable from a file, and why. The validator rejects these names wherever they appear at the top.
    public static let notConfigurable: [(String, String)] = [
        ("secrets", "API keys and passwords live in the macOS Keychain, never in a file."),
        ("consent", "Sending mail to a hosted model needs consent given in the app."),
        ("send", "Counterphase never sends mail on its own; there is no switch for it."),
        ("guards", "The read-only guard and the guarded writes are fixed in code."),
        ("safety", "The sanitiser, the link rules and the fact check are fixed in code."),
        ("classifier", "The classifier's labels stay app-owned so results stay comparable."),
        ("weights", "The ported core rules and their weights are fixed in code."),
        ("log", "The change log of mailbox writes cannot be turned off."),
    ]
}

/// Small helpers for writing TOML.
public enum TOMLWriter {
    public static func quote(_ s: String) -> String {
        var out = "\""
        for c in s.unicodeScalars {
            switch c {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\t": out += "\\t"
            case "\r": out += "\\r"
            default:
                if c.value < 0x20 || c.value == 0x7F { out += String(format: "\\u%04X", c.value) } else { out.unicodeScalars.append(c) }
            }
        }
        return out + "\""
    }
}
