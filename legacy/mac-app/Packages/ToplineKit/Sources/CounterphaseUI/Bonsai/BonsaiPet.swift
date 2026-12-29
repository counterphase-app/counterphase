// Companion mode (0.1.2, asked for as "Tamagotchi mode"): opt-in, off by default, from the Bonsai's ⋯ menu. The tree
// becomes a small desk companion with a quiet mood: how watered, sunned and tidy it is, four gentle care actions
// (Water, Mist, Trim, Sun) in a compact bar under the pot, a care streak, and small reactions (a face on the pot,
// sparkles when it is happy, a heart or leaf popping up when you look after it).
//
// The calm rules stay as they are: it never dies, nothing nags, the night does not count, and growth still comes only
// from drinks (`BonsaiCare.water`), so switching the mode on or off never changes how big the tree is. The extra state
// is three dates and a streak, kept on the tree's own record (`BonsaiTree.pet`) in the same `bonsai.garden` value.
//
// Nothing here runs a timer. Moods are worked out from the clock whenever the picture is drawn (every ten minutes, or
// after a care action), and a reaction is the same short burst a drink already is, skipped under Reduce Motion or Low
// Power Mode, where a word under the tree stands in.

import Foundation

/// The four ways to look after it.
public enum BonsaiCareAction: String, Codable, CaseIterable, Sendable, Identifiable, Hashable {
    case water, mist, trim, sun

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .water: "Water"
        case .mist: "Mist"
        case .trim: "Trim"
        case .sun: "Sun"
        }
    }

    public var symbol: String {
        switch self {
        case .water: "drop.fill"
        case .mist: "humidity.fill"
        case .trim: "scissors"
        case .sun: "sun.max.fill"
        }
    }

    /// The word under the tree when the picture cannot show it (Reduce Motion, Low Power Mode).
    public var done: String {
        switch self {
        case .water: "Watered"
        case .mist: "Misted"
        case .trim: "Trimmed"
        case .sun: "Sunned"
        }
    }

    /// Hover text for its button.
    public var help: String {
        switch self {
        case .water: "Water it. A drink lasts a few hours."
        case .mist: "Mist the leaves. Freshens it up between drinks."
        case .trim: "Trim it. Keeps it tidy for a few days."
        case .sun: "Give it some sun. Keeps it bright for half a day."
        }
    }
}

/// What companion mode keeps on a tree: three dates and a streak. Absent until the first care in companion mode.
public struct BonsaiPetCare: Codable, Sendable, Hashable {
    public var lastMisted: Date?
    public var lastTrimmed: Date?
    public var lastSunned: Date?
    /// Days in a row with any care; restarts at 1 after a gap, never goes below.
    public var streak: Int
    public var bestStreak: Int
    /// The start of the last day with any care, by the calendar it was given on.
    public var lastCareDay: Date?

    public init(lastMisted: Date? = nil, lastTrimmed: Date? = nil, lastSunned: Date? = nil, streak: Int = 0, bestStreak: Int = 0,
                lastCareDay: Date? = nil) {
        self.lastMisted = lastMisted; self.lastTrimmed = lastTrimmed; self.lastSunned = lastSunned
        self.streak = max(0, streak); self.bestStreak = max(self.streak, bestStreak); self.lastCareDay = lastCareDay
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        lastMisted = try? c.decodeIfPresent(Date.self, forKey: .lastMisted)
        lastTrimmed = try? c.decodeIfPresent(Date.self, forKey: .lastTrimmed)
        lastSunned = try? c.decodeIfPresent(Date.self, forKey: .lastSunned)
        streak = max(0, (try? c.decodeIfPresent(Int.self, forKey: .streak)) ?? 0)
        bestStreak = max(streak, (try? c.decodeIfPresent(Int.self, forKey: .bestStreak)) ?? 0)
        lastCareDay = try? c.decodeIfPresent(Date.self, forKey: .lastCareDay)
    }
}

/// How it is doing, each 0…1. Never 0: at worst it is a little dull, not dying.
public struct BonsaiVitality: Sendable, Hashable {
    public var hydration: Double
    public var sunlight: Double
    public var tidiness: Double

    public var overall: Double { (hydration + sunlight + tidiness) / 3 }

    public func value(_ action: BonsaiCareAction) -> Double {
        switch action {
        case .water, .mist: hydration
        case .sun: sunlight
        case .trim: tidiness
        }
    }
}

/// Its mood, for the face on the pot and the words.
public enum BonsaiPetMood: String, Sendable, Hashable, CaseIterable {
    /// Everything well looked after: it smiles, and sparkles a little.
    case happy
    case content
    /// Wants a drink (the picture also droops, as always).
    case thirsty
    /// Wants some sun or a trim.
    case wanting
    /// At night it sleeps, whatever else.
    case sleepy
}

/// What the picture needs to show companion mode: the mood and how bright it is.
public struct BonsaiPetLook: Sendable, Hashable {
    public var mood: BonsaiPetMood
    /// 0…1, for how many sparkles a happy tree has.
    public var vitality: Double

    public init(mood: BonsaiPetMood, vitality: Double) { self.mood = mood; self.vitality = min(1, max(0, vitality)) }
}

/// What one care action did.
public struct BonsaiCareResult: Sendable, Hashable {
    public var action: BonsaiCareAction
    /// Set for a drink: what `BonsaiCare.water` did.
    public var watering: BonsaiWatering?
    /// How low the thing it helps was, 0…1, so the reaction can be bigger when it was needed.
    public var before: Double
    public var streakBefore: Int
    public var streakAfter: Int
    /// A new day was added to the streak.
    public var newDay: Bool { streakAfter != streakBefore }
}

/// The rules.
public enum BonsaiPet {
    /// A mist freshens it for this many waking hours.
    public static let mistHours: Double = 3
    /// How much a fresh mist adds to hydration.
    public static let mistBoost: Double = 0.2
    /// Sun lasts this many waking hours, fading to `floor`.
    public static let sunHours: Double = 12
    /// A trim keeps it tidy this many days, fading to `floor`.
    public static let tidyDays: Double = 5
    /// The least any measure reads: dull, never dead.
    public static let floor: Double = 0.2
    /// From here it is happy.
    public static let happy: Double = 0.72
    /// Below this, a measure is wanted.
    public static let wanting: Double = 0.42

    static func fade(_ elapsed: Double, over span: Double) -> Double {
        max(floor, 1 - (1 - floor) * min(1, max(0, elapsed / span)))
    }

    public static func vitality(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> BonsaiVitality {
        let care = tree.pet ?? BonsaiPetCare()
        var hydration = max(floor, 1 - 0.8 * BonsaiCare.droop(tree, now: now, calendar: calendar))
        if let misted = care.lastMisted {
            let h = BonsaiCare.waking(from: misted, to: now, calendar: calendar) / BonsaiCare.hour
            if h < mistHours { hydration = min(1, hydration + mistBoost * (1 - h / mistHours)) }
        }
        let sunSince = care.lastSunned ?? tree.planted
        let sunlight = fade(BonsaiCare.waking(from: sunSince, to: now, calendar: calendar) / BonsaiCare.hour, over: sunHours)
        let trimSince = care.lastTrimmed ?? tree.planted
        let tidiness = fade(max(0, now.timeIntervalSince(trimSince)) / BonsaiCare.day, over: tidyDays)
        return BonsaiVitality(hydration: hydration, sunlight: sunlight, tidiness: tidiness)
    }

    /// The one thing it would like most, if anything: the lowest measure under `wanting`.
    public static func wants(_ v: BonsaiVitality) -> BonsaiCareAction? {
        let low = [(BonsaiCareAction.water, v.hydration), (.sun, v.sunlight), (.trim, v.tidiness)].filter { $0.1 < wanting }
        return low.min { $0.1 < $1.1 }?.0
    }

    public static func mood(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> BonsaiPetMood {
        if BonsaiLight.at(now, calendar: calendar).day < 0.3 { return .sleepy }
        let v = vitality(tree, now: now, calendar: calendar)
        switch wants(v) {
        case .water?: return .thirsty
        case _?: return .wanting
        case nil: return v.overall >= happy ? .happy : .content
        }
    }

    public static func look(_ tree: BonsaiTree, now: Date, calendar: Calendar) -> BonsaiPetLook {
        BonsaiPetLook(mood: mood(tree, now: now, calendar: calendar), vitality: vitality(tree, now: now, calendar: calendar).overall)
    }

    /// One care action. Water is the ordinary drink (and the only thing that grows it); the others set their date.
    /// Every one counts towards the streak, once a day.
    @discardableResult
    public static func care(_ action: BonsaiCareAction, tree: inout BonsaiTree, now: Date, calendar: Calendar) -> BonsaiCareResult {
        let before = vitality(tree, now: now, calendar: calendar).value(action)
        var watering: BonsaiWatering?
        var pet = tree.pet ?? BonsaiPetCare()
        switch action {
        case .water: watering = BonsaiCare.water(&tree, now: now, calendar: calendar)
        case .mist: pet.lastMisted = now
        case .trim: pet.lastTrimmed = now
        case .sun: pet.lastSunned = now
        }
        let streakBefore = pet.streak
        let today = calendar.startOfDay(for: now)
        if let last = pet.lastCareDay {
            let gap = calendar.dateComponents([.day], from: calendar.startOfDay(for: last), to: today).day ?? 0
            if gap == 1 { pet.streak += 1 } else if gap != 0 { pet.streak = 1 }      // a clock set back starts again too
        } else {
            pet.streak = 1
        }
        pet.streak = max(1, pet.streak)
        pet.bestStreak = max(pet.bestStreak, pet.streak)
        pet.lastCareDay = today
        tree.pet = pet
        return BonsaiCareResult(action: action, watering: watering, before: before, streakBefore: streakBefore, streakAfter: pet.streak)
    }
}

extension BonsaiText {
    public static let petModeTitle = "Companion mode"
    public static let petModeHelp = "A playful desk companion: care for it with Water, Mist, Trim and Sun. Off keeps the calm tree."

    /// A short line for the care bar: "Happy · 3 days in a row", "Would like a trim".
    public static func petLine(_ mood: BonsaiPetMood, wants: BonsaiCareAction? = nil, streak: Int) -> String {
        let feeling = switch mood {
        case .happy: "Happy"
        case .content: "Content"
        case .thirsty: "Thirsty"
        case .wanting: wants == .trim ? "Would like a trim" : "Would like some sun"
        case .sleepy: "Sleeping"
        }
        return streak >= 2 ? "\(feeling) · \(streak) days in a row" : feeling
    }

    /// What VoiceOver adds in companion mode.
    public static func petValue(_ mood: BonsaiPetMood, wants: BonsaiCareAction?) -> String {
        switch mood {
        case .happy: return "Happy."
        case .content: return "Content."
        case .sleepy: return "Sleeping."
        case .thirsty: return "Would like a drink."
        case .wanting: return wants == .trim ? "Would like a trim." : "Would like some sun."
        }
    }

    /// The note after a care action in companion mode: growth or a streak milestone, else the action's word when the
    /// picture cannot show it.
    public static func petNote(_ result: BonsaiCareResult, animated: Bool) -> String? {
        if result.watering?.grew == true { return "A new branch" }
        if result.newDay, result.streakAfter >= 2, [3, 7, 14, 30].contains(result.streakAfter) || result.streakAfter % 50 == 0 {
            return "\(result.streakAfter) days in a row"
        }
        return animated ? nil : result.action.done
    }
}
