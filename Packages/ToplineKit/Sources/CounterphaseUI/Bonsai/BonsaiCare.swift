// The bonsai (owner, 3 December 2026): one small tree in its own section of the side panel (it began the same day in
// the spare space beside the Brief, and moved to the panel so it is there on every tab). Optional, not planted until
// you pick which of three plants it is. Click it to water it: it
// wants a drink a few times a day, droops a little through the day without one, and a drink brings it back. It never
// dies, the night does not count, and nothing here nags. Weeks of care grow it a branch at a time.
//
// This file is the state and its rules, with no drawing: the three styles, a tree's record, when it droops, how it
// grows, the words on hover, its size in the panel, and what is kept on disk (two small JSON values in the
// store's `setting` table). What happens in the air around it is in BonsaiEvents.swift.

import Foundation

/// The three plants to choose from.
public enum BonsaiStyle: String, Codable, CaseIterable, Sendable, Identifiable, Hashable {
    /// An evergreen with cloud pads and a pale streak of old wood.
    case juniper
    /// A maple whose leaves colour through the year.
    case maple
    /// A cherry that flowers, most of all in spring.
    case cherry

    public var id: String { rawValue }

    /// Lower case, as in a sentence: "Water the maple".
    public var name: String { rawValue }

    public var title: String {
        switch self {
        case .juniper: "Juniper"
        case .maple: "Maple"
        case .cherry: "Cherry"
        }
    }

    /// One short line for Settings.
    public var blurb: String {
        switch self {
        case .juniper: "Evergreen and windswept"
        case .maple: "Colours with the seasons"
        case .cherry: "In flower, most in spring"
        }
    }
}

/// One tree's record. Small on purpose: two dates and a number (and, once companion mode has been used, its own small
/// record, `pet`).
public struct BonsaiTree: Codable, Sendable, Hashable {
    public var planted: Date
    /// Nil until the first drink.
    public var lastWatered: Date?
    /// Days of care counted so far (see `BonsaiCare.water`). Growth comes from this alone, so neglect never undoes it.
    public var tended: Double
    /// Companion mode's care (BonsaiPet.swift); nil until it is first used. Never affects growth.
    public var pet: BonsaiPetCare?

    public init(planted: Date, lastWatered: Date? = nil, tended: Double = 0, pet: BonsaiPetCare? = nil) {
        self.planted = planted; self.lastWatered = lastWatered; self.tended = max(0, tended); self.pet = pet
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        planted = (try? c.decodeIfPresent(Date.self, forKey: .planted)) ?? Date(timeIntervalSince1970: 0)
        lastWatered = try? c.decodeIfPresent(Date.self, forKey: .lastWatered)
        let t = (try? c.decodeIfPresent(Double.self, forKey: .tended)) ?? 0
        tended = t.isFinite ? max(0, t) : 0
        pet = try? c.decodeIfPresent(BonsaiPetCare.self, forKey: .pet)
    }
}

/// How a tree is doing. Only ever these three: there is no dead.
public enum BonsaiMood: String, Sendable, Hashable {
    case fresh, thirsty, droopy
}

/// What a drink did.
public struct BonsaiWatering: Sendable, Hashable {
    /// How droopy it was just before (0…1), so the picture can lift from there.
    public var droopBefore: Double
    public var stageBefore: Int
    public var stageAfter: Int
    public var grew: Bool { stageAfter > stageBefore }
}

/// The rules. A drink lasts a few waking hours; growth is counted in days of care.
public enum BonsaiCare {
    public static let hour: TimeInterval = 3600
    public static let day: TimeInterval = 86_400
    /// A drink keeps the tree fresh this many waking hours.
    public static let freshHours: Double = 3.5
    /// From here it reads as droopy rather than thirsty.
    public static let droopyHours: Double = 8
    /// It droops no further after this (a little over one waking day); a month away looks the same.
    public static let settledHours: Double = 14
    /// The night by the wall clock, 20:00 to 08:00: these hours do not count, so a tree is in the morning as you left
    /// it in the evening.
    public static let nightStarts = 20
    public static let nightEnds = 8
    /// The most one drink adds to the days of care: one a day earns the whole day.
    public static let careCap: Double = 1
    /// Days of care at which each new branch arrives: stage 0 is the sapling, the last is full grown (about nine weeks
    /// of steady care).
    public static let stages: [Double] = [0, 3, 8, 15, 24, 36, 52]
    public static var maxStage: Int { stages.count - 1 }

    /// Seconds since the last drink (since planting, before the first). Never negative, so a clock set back does no harm.
    public static func dry(_ tree: BonsaiTree, now: Date) -> TimeInterval {
        max(0, now.timeIntervalSince(tree.lastWatered ?? tree.planted))
    }

    /// The waking seconds between two moments: the time between them less the nights.
    public static func waking(from start: Date, to end: Date, calendar: Calendar) -> TimeInterval {
        let span = end.timeIntervalSince(start)
        guard span > 0 else { return 0 }
        // A long absence is not walked night by night: half of it is night, and it is as droopy as it gets either way.
        if span > 6 * day { return span / 2 }
        var asleep: TimeInterval = 0
        var morning = calendar.startOfDay(for: start).addingTimeInterval(-day / 2)      // the day before, whatever its length
        morning = calendar.startOfDay(for: morning)
        var guardrail = 0
        while morning <= end, guardrail < 12 {
            guardrail += 1
            let tomorrow = calendar.date(byAdding: .day, value: 1, to: morning) ?? morning.addingTimeInterval(day)
            if let dusk = calendar.date(bySettingHour: nightStarts, minute: 0, second: 0, of: morning),
               let dawn = calendar.date(bySettingHour: nightEnds, minute: 0, second: 0, of: tomorrow) {
                let a = max(dusk, start), b = min(dawn, end)
                if b > a { asleep += b.timeIntervalSince(a) }
            }
            morning = tomorrow
        }
        return max(0, span - asleep)
    }

    /// Waking hours since the last drink.
    public static func thirst(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> Double {
        waking(from: tree.lastWatered ?? tree.planted, to: now, calendar: calendar) / hour
    }

    /// 0 while fresh, rising gently to 1 at `settledHours` and staying there. 1 draws as "a bit droopy", not as dying.
    public static func droop(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> Double {
        droop(hours: thirst(tree, now: now, calendar: calendar))
    }

    /// The droop after `hours` waking hours without a drink.
    public static func droop(hours: Double) -> Double {
        if hours <= freshHours { return 0 }
        if hours <= droopyHours { return 0.5 * (hours - freshHours) / (droopyHours - freshHours) }
        if hours <= settledHours { return 0.5 + 0.5 * (hours - droopyHours) / (settledHours - droopyHours) }
        return 1
    }

    public static func mood(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> BonsaiMood {
        let hours = thirst(tree, now: now, calendar: calendar)
        if hours < freshHours { return .fresh }
        return hours < droopyHours ? .thirsty : .droopy
    }

    /// The branch count so far, 0…`maxStage`.
    public static func stage(_ tree: BonsaiTree) -> Int {
        max(0, stages.lastIndex { tree.tended >= $0 } ?? 0)
    }

    /// The stage with the way to the next as its fraction (2.5 is half-way from the second branch to the third), for
    /// the leaves that fill in between branches. Stops at `maxStage`.
    public static func growth(_ tree: BonsaiTree) -> Double {
        let s = stage(tree)
        guard s < maxStage else { return Double(maxStage) }
        let span = stages[s + 1] - stages[s]
        return Double(s) + min(1, max(0, (tree.tended - stages[s]) / span))
    }

    /// A drink. The care counted is the time since the last one, but no more than a day: three drinks a day and one a
    /// day grow a tree alike, a second click adds nothing, and a month away costs only the days missed. Nothing is
    /// ever taken back.
    @discardableResult
    public static func water(_ tree: inout BonsaiTree, now: Date, calendar: Calendar) -> BonsaiWatering {
        let before = stage(tree), droopBefore = droop(tree, now: now, calendar: calendar)
        tree.tended += min(dry(tree, now: now) / day, careCap)
        tree.lastWatered = now
        return BonsaiWatering(droopBefore: droopBefore, stageBefore: before, stageAfter: stage(tree))
    }

    /// Damp soil for as long as a drink lasts, 1 fading to 0.
    public static func wet(_ tree: BonsaiTree, now: Date) -> Double {
        guard let last = tree.lastWatered else { return 0 }
        let hours = max(0, now.timeIntervalSince(last)) / hour
        return max(0, 1 - hours / 4)
    }
}

/// The tree's records, kept apart from the preferences so Settings and the Brief never write over each other. One
/// tree shows at a time; a plant you switch away from keeps its record.
public struct BonsaiGarden: Codable, Sendable, Hashable {
    public static let key = "bonsai.garden"
    /// By style name. A style this build does not know is kept as it is.
    public var trees: [String: BonsaiTree]

    public init(trees: [String: BonsaiTree] = [:]) { self.trees = trees }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        trees = (try? c.decodeIfPresent([String: BonsaiTree].self, forKey: .trees)) ?? [:]
    }

    public subscript(style: BonsaiStyle) -> BonsaiTree? {
        get { trees[style.rawValue] }
        set { trees[style.rawValue] = newValue }
    }

    /// Pots this plant if it is not growing yet, freshly watered in. True when it was planted.
    @discardableResult
    public mutating func plant(_ style: BonsaiStyle, at now: Date) -> Bool {
        guard self[style] == nil else { return false }
        self[style] = BonsaiTree(planted: now)
        return true
    }

    /// Switching plants keeps your care: the new one is as grown as the one you had (or as it was, if it was further
    /// along), and was last watered when that one was. True when its record changed.
    @discardableResult
    public mutating func carry(from old: BonsaiStyle, to new: BonsaiStyle) -> Bool {
        guard old != new, let had = self[old] else { return false }
        var tree = self[new] ?? BonsaiTree(planted: had.planted)
        tree.tended = max(tree.tended, had.tended)
        tree.lastWatered = [tree.lastWatered, had.lastWatered].compactMap { $0 }.max()
        if tree.pet == nil { tree.pet = had.pet }
        guard tree != self[new] else { return false }
        self[new] = tree
        return true
    }
}

/// The side panel's Bonsai section and Settings → Appearance → Side panel. Which plant grows, and whether one has been
/// planted. Whether the section shows is the panel's own record (`ExtrasPreferences`).
public struct BonsaiPreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.bonsai"

    /// A tree has been planted (the field's name is from when it meant "shown beside the Brief"). Off until you pick one.
    public var enabled: Bool
    /// The one plant you grow.
    public var style: BonsaiStyle
    /// When the Brief's old offer first showed; kept, unused, so the record reads the same in an older build.
    public var offerShown: Date?
    /// You answered the Brief's old offer, or used its switch: read once, for the panel's first look
    /// (`ExtrasLegacy`). A "no" there leaves the section hidden.
    public var offerAnswered: Bool
    /// Companion mode ("Tamagotchi mode", BonsaiPet.swift): off by default, so the calm tree is untouched.
    public var pet: Bool

    public init(enabled: Bool = false, style: BonsaiStyle = .juniper, offerShown: Date? = nil, offerAnswered: Bool = false, pet: Bool = false) {
        self.enabled = enabled
        self.style = style
        self.offerShown = offerShown
        self.offerAnswered = offerAnswered
        self.pet = pet
    }

    enum CodingKeys: String, CodingKey {
        case enabled, style, styles, offerShown, offerAnswered
        case pet = "companion"
    }

    /// Reads this build's record and the first version's, which had `styles` (one to three trees at once) and no
    /// `style`: the first of those, in shelf order, is the one kept. Names from a newer build are passed over, and the
    /// Brief's size and place are no longer read.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = (try? c.decodeIfPresent(Bool.self, forKey: .enabled)) ?? false
        let one = (try? c.decodeIfPresent(String.self, forKey: .style)).flatMap(BonsaiStyle.init(rawValue:))
        let several = ((try? c.decodeIfPresent([String].self, forKey: .styles)) ?? []).compactMap(BonsaiStyle.init(rawValue:))
        style = one ?? BonsaiStyle.allCases.first(where: several.contains) ?? .juniper
        offerShown = try? c.decodeIfPresent(Date.self, forKey: .offerShown)
        offerAnswered = (try? c.decodeIfPresent(Bool.self, forKey: .offerAnswered)) ?? false
        pet = (try? c.decodeIfPresent(Bool.self, forKey: .pet)) ?? false
    }

    /// `styles` is still written, as the one plant, so a build from before there was one tree shows the same one.
    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(enabled, forKey: .enabled)
        try c.encode(style, forKey: .style)
        try c.encode([style], forKey: .styles)
        try c.encodeIfPresent(offerShown, forKey: .offerShown)
        try c.encode(offerAnswered, forKey: .offerAnswered)
        if pet { try c.encode(pet, forKey: .pet) }      // absent while off: the calm record reads exactly as before
    }

    /// The tree to show: none until one is planted.
    public var growing: BonsaiStyle? { enabled ? style : nil }
}

/// The words: hover text and VoiceOver. Plain and short; never a reproach.
public enum BonsaiText {
    /// The section before a tree is planted.
    public static let pickTitle = "Add a little zen"
    public static let pickLine = "Pick a tree to grow here. It is on every tab, beside your work."
    public static let pickHint = "Pick one"
    public static let tips = ["Click it now and then to water it", "Right-click it to choose another tree"]
    /// Under a newly potted tree, for a few seconds.
    public static let welcome = "Click to water me"
    public static let notNowHelp = "Hide the Bonsai section. Bring it back from the side panel's ⋯ menu or Settings → Appearance."
    public static let hideHelp = "Hide the Bonsai section. The tree keeps its growth; bring it back from the ⋯ menu."

    /// The offer's three plants: "Grow the maple. Colours with the seasons."
    public static func pick(_ style: BonsaiStyle) -> String { "Grow the \(style.name). \(style.blurb)." }

    /// "last watered 2 hours ago", "planted just now" before the first drink.
    public static func lastWatered(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> String {
        if let last = tree.lastWatered { return "last watered \(ago(last, now: now, calendar: calendar))" }
        return "planted \(ago(tree.planted, now: now, calendar: calendar))"
    }

    /// "just now", "20 minutes ago", "an hour ago", "3 hours ago", then by calendar days: "yesterday", "5 days ago",
    /// "3 weeks ago".
    static func ago(_ date: Date, now: Date, calendar: Calendar) -> String {
        let seconds = max(0, now.timeIntervalSince(date))
        let days = max(0, calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0)
        if days == 0 || seconds < 6 * BonsaiCare.hour {
            if seconds < 600 { return "just now" }
            if seconds < 3000 { return "\(Int((seconds / 600).rounded(.down)) * 10) minutes ago" }
            if seconds < 5400 { return "an hour ago" }
            return "\(Int((seconds / BonsaiCare.hour).rounded())) hours ago"
        }
        switch days {
        case 1: return "yesterday"
        case 2..<14: return "\(days) days ago"
        case 14..<60: return "\(days / 7) weeks ago"
        default: return "a while ago"
        }
    }

    /// The hover text: "Water the maple · last watered 2 hours ago".
    public static func help(_ style: BonsaiStyle, tree: BonsaiTree, now: Date, calendar: Calendar) -> String {
        "Water the \(style.name) · \(lastWatered(tree, now: now, calendar: calendar))"
    }

    /// VoiceOver's name for the tree.
    public static func label(_ style: BonsaiStyle) -> String { "\(style.title) bonsai" }

    /// VoiceOver's value: when it last drank and, since the droop cannot be seen, how it is.
    public static func value(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> String {
        let watered = lastWatered(tree, now: now, calendar: calendar)
        let first = watered.prefix(1).uppercased() + watered.dropFirst()
        switch BonsaiCare.mood(tree, now: now, calendar: calendar) {
        case .fresh: return "\(first)."
        case .thirsty: return "\(first). A little thirsty."
        case .droopy: return "\(first). A bit droopy; a drink brings it back."
        }
    }

    /// The short line under the tree after a drink: growth when there was some, otherwise nothing unless the picture
    /// cannot move (Reduce Motion), where "Watered" stands in for the animation.
    public static func note(_ watering: BonsaiWatering, animated: Bool) -> String? {
        if watering.grew { return "A new branch" }
        return animated ? nil : "Watered"
    }
}

/// What decides whether the tree moves. All true means a slow breeze and now and then something in the air; anything
/// else and it holds still.
public struct BonsaiConditions: Sendable, Hashable {
    public var reduceMotion: Bool
    public var lowPower: Bool
    /// The window is the active one.
    public var windowActive: Bool
    /// Some part of the app is on screen (not hidden, minimised or fully covered).
    public var visible: Bool
    /// Rendering to an image.
    public var staticRendering: Bool

    public init(reduceMotion: Bool = false, lowPower: Bool = false, windowActive: Bool = true, visible: Bool = true, staticRendering: Bool = false) {
        self.reduceMotion = reduceMotion; self.lowPower = lowPower; self.windowActive = windowActive
        self.visible = visible; self.staticRendering = staticRendering
    }
}

/// How often anything changes. There is no free-running timer: a few ticks a second while you are looking, a short
/// burst for a drink or for something passing in the air, and otherwise a still picture refreshed only as the light
/// changes. A breeze tick does not redraw the tree; it leans the picture already drawn (`lean`).
public enum BonsaiMotion {
    /// The breeze: six ticks a second.
    public static let breeze: TimeInterval = 1.0 / 6
    /// A drink, for under two seconds.
    public static let pour: TimeInterval = 1.0 / 30
    public static let pourSeconds: TimeInterval = 1.8
    /// Something in the air (BonsaiEvents): twenty a second for its few seconds.
    public static let event: TimeInterval = 1.0 / 20
    /// Rain, snow or wind around the tree (BonsaiAtmosphere): a calm twenty-four a second while it lasts.
    public static let atmosphere: TimeInterval = 1.0 / 24
    /// Still: the light and the "last watered" words only change slowly.
    public static let still: TimeInterval = 600

    /// The breeze, and anything in the air, run only in the active window, on screen, outside Low Power Mode, with
    /// motion allowed.
    public static func sways(_ c: BonsaiConditions) -> Bool {
        !c.reduceMotion && !c.lowPower && c.windowActive && c.visible && !c.staticRendering
    }

    /// A drink animates briefly only when motion is allowed, outside Low Power Mode, and while visible.
    public static func pours(_ c: BonsaiConditions) -> Bool {
        !c.reduceMotion && !c.lowPower && c.visible && !c.staticRendering
    }

    /// Seconds between ticks. `event`: what is in the air right now, if anything. Mist drifts so slowly that the
    /// breeze's six a second are enough for it. `weather`: rain, snow or wind keeps the weather part moving at
    /// `atmosphere`; the night's twinkle alone is slow enough for the breeze.
    public static func interval(_ c: BonsaiConditions, pouring: Bool, event: BonsaiEventKind? = nil,
                                weather: BonsaiWeather? = nil) -> TimeInterval {
        if pouring && pours(c) { return pour }
        guard sways(c) else { return still }
        if let event, event != .mist { return self.event }
        return BonsaiAtmosphere.animates(weather) ? atmosphere : breeze
    }

    /// The tick after `date`. Held still, that is the next ten-minute mark, where the light's picture changes.
    public static func next(after date: Date, _ c: BonsaiConditions, pouring: Bool, event: BonsaiEventKind?,
                            weather: BonsaiWeather? = nil) -> Date {
        let step = interval(c, pouring: pouring, event: event, weather: weather)
        guard step >= still else { return date.addingTimeInterval(step) }
        return settled(date).addingTimeInterval(still)
    }

    /// The breeze at `time` seconds: how far the tree leans, as sideways movement per unit of height above the soil
    /// (0.02 moves the top of a full-grown tree by a fiftieth of its height). Slow, with a quicker flutter on it; each
    /// style keeps its own time; calmer at night (`night` 0…1); wider and a little quicker in wind (`wind` 0…1, from
    /// the Brief's weather); `gust` (0…1…0 through a gust) pushes it over to one side for a moment. Zero when nothing
    /// moves.
    public static func lean(_ style: BonsaiStyle, time: Double?, night: Double = 0, wind: Double = 0, gust: Double = 0) -> Double {
        guard let t = time else { return 0 }
        let phase = Double(BonsaiStyle.allCases.firstIndex(of: style) ?? 0) * 1.9
        let w = min(1, max(0, wind))
        let calm = (1 - 0.55 * min(1, max(0, night))) * (1 + 1.4 * w)
        let quick = 1 + 0.35 * w
        return calm * (0.02 * sin(t * 0.83 * quick + phase) + 0.006 * sin(t * 2.1 * quick + phase * 1.7 + 1.3))
            + 0.03 * min(1, max(0, gust))
    }

    /// The most `lean` can be: for limits and tests.
    public static func widestLean(wind: Double = 0, gust: Double = 0) -> Double {
        0.026 * (1 + 1.4 * min(1, max(0, wind))) + 0.03 * min(1, max(0, gust))
    }

    /// Gentle leaf breathing around 1.0 (healthy trees breathe subtly; droopy/night trees are calmer; 1.0 when still).
    public static func breath(_ style: BonsaiStyle, time: Double?, droop: Double = 0, night: Double = 0) -> Double {
        guard let t = time else { return 1 }
        let phase = Double(BonsaiStyle.allCases.firstIndex(of: style) ?? 0) * 2.1 + 0.7
        let vitality = (1 - 0.55 * min(1, max(0, droop))) * (1 - 0.45 * min(1, max(0, night)))
        return 1 + 0.014 * vitality * sin(t * 0.55 + phase)
    }

    /// Root-anchored affine transform combining gentle sway (`lean`) and subtle breathing (`breath`) with zero redraws.
    /// Returns `.identity` whenever `time == nil` (held still: hidden, Reduce Motion, Low Power Mode, static).
    public static func treeTransform(_ style: BonsaiStyle, time: Double?, droop: Double = 0, night: Double = 0,
                                     wind: Double = 0, gust: Double = 0, tile: CGSize) -> CGAffineTransform {
        guard time != nil else { return .identity }
        let lean = CGFloat(self.lean(style, time: time, night: night, wind: wind, gust: gust))
        let sy = CGFloat(self.breath(style, time: time, droop: droop, night: night))
        let sx = 1 + (sy - 1) * 0.45
        let cx = tile.width / 2
        let soil = BonsaiArt.rootLine(in: tile)
        return CGAffineTransform(a: sx, b: 0, c: -lean, d: sy,
                                 tx: cx * (1 - sx) + lean * soil,
                                 ty: soil * (1 - sy))
    }

    /// The moment a picture is drawn for: the start of the ten minutes `date` falls in. Light, season, droop and damp
    /// soil all change slowly, so within that time the picture is the same and is not drawn again.
    public static func settled(_ date: Date) -> Date {
        Date(timeIntervalSinceReferenceDate: (date.timeIntervalSinceReferenceDate / still).rounded(.down) * still)
    }
}

/// The tree's size: the art's own 88 × 104 points, drawn larger in the side panel.
public enum BonsaiLayout {
    /// The art's own size: one tree at scale 1.
    public static let tile = CGSize(width: 88, height: 104)
    /// The line of text under the tree.
    public static let noteHeight: CGFloat = 16
    /// The scales the panel draws it at: as wide as the section allows, within these.
    public static let panelScales: ClosedRange<CGFloat> = 1.4...2.1
    /// Space kept either side of the tree inside its section.
    public static let panelMargin: CGFloat = 24

    /// The scale the tree is drawn at in a section `width` points wide.
    public static func panelScale(width: CGFloat) -> CGFloat {
        guard width.isFinite, width > 0 else { return panelScales.lowerBound }
        return min(panelScales.upperBound, max(panelScales.lowerBound, (width - 2 * panelMargin) / tile.width))
    }

    /// One of the picker's three small plants.
    public static let pick = CGSize(width: 56, height: 66)
    static let pickSpacing: CGFloat = 6
}
