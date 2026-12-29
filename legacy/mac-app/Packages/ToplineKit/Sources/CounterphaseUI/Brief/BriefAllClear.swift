// All clear (owner, 3 December 2026; revised 4 December): when the Brief has nothing left (no events or reminders, no
// mail to process, no feed picks, no agent items), a calm, centred card instead of blank space: "All clear", and an
// interesting fact from history, science or geography. No advice on how to spend the time.
//
// Deterministic per day, day-part and visit (fnv1a, like the greeting), and never the same fact twice in a row: the
// one shown last is passed in and left out. Facts are well-established ones only; check before adding.

import Foundation

public struct BriefAllClearLine: Sendable, Hashable, Identifiable {
    public enum Topic: String, Sendable, Hashable, CaseIterable { case history, science, geography }
    public var id: String
    public var text: String
    public var topic: Topic
    /// An SF Symbol.
    public var symbol: String
    public var hue: ChipHue
}

public enum BriefAllClear {
    public static let pool: [BriefAllClearLine] = [
        .init(id: "pyramid", text: "Cleopatra lived closer in time to the Moon landing than to the building of the Great Pyramid.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "oxford", text: "Oxford was already teaching students more than two centuries before the Aztecs founded Tenochtitlan.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "zanzibar", text: "The shortest war on record, Britain against Zanzibar in 1896, was over in under an hour.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "mammoth", text: "Woolly mammoths still lived on Wrangel Island when the Great Pyramid of Giza was built.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "hundred", text: "The Hundred Years' War lasted 116 years, from 1337 to 1453.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "eiffel", text: "The Eiffel Tower was meant to stand for only 20 years after the 1889 World's Fair.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "nintendo", text: "Nintendo was founded in 1889, making hand-painted playing cards.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "fire", text: "The Great Fire of London in 1666 destroyed more than 13,000 houses.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "gutenberg", text: "Gutenberg's Bible, the first major book printed with movable type in Europe, appeared around 1455.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "rosetta", text: "The Rosetta Stone carries the same decree in three scripts, which is how hieroglyphs were finally read.", topic: .history, symbol: "building.columns", hue: .amber),
        .init(id: "venus", text: "A day on Venus is longer than its year: 243 Earth days to turn once, 225 to circle the Sun.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "sunlight", text: "Sunlight takes about eight minutes to reach Earth, so you always see the Sun as it was.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "octopus", text: "An octopus has three hearts and blue blood.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "banana", text: "Botanically, bananas are berries and strawberries are not.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "ice", text: "Water expands by about 9% when it freezes, which is why ice floats.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "sound", text: "Sound travels about four times faster in water than in air.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "neutron", text: "A teaspoon of neutron star would weigh about as much as a mountain.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "sharks", text: "Sharks are older than trees: they appeared around 450 million years ago, trees about 385.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "dna", text: "The DNA in one human cell, stretched out, is about two metres long.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "tower", text: "The Eiffel Tower grows up to 15 cm taller in summer, as the iron expands in the heat.", topic: .science, symbol: "atom", hue: .blue),
        .init(id: "russia", text: "Russia spans eleven time zones.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "france", text: "France has more time zones than any other country, twelve, thanks to its overseas territories.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "australia", text: "Australia is wider than the Moon: about 4,000 km across, against the Moon's 3,474.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "deadsea", text: "The shore of the Dead Sea is the lowest land on Earth, about 430 metres below sea level.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "everest", text: "The summit of Everest is made of marine limestone, with fossils of sea creatures in it.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "baikal", text: "Lake Baikal holds about a fifth of the world's unfrozen fresh surface water.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "istanbul", text: "Istanbul sits on two continents, with the Bosphorus between its European and Asian sides.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "alaska", text: "Alaska is the westernmost and the easternmost US state: its Aleutian Islands cross the 180th meridian.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "reno", text: "Reno, Nevada, is further west than Los Angeles.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
        .init(id: "sahara", text: "The Sahara is roughly the size of the United States.", topic: .geography, symbol: "globe.europe.africa", hue: .green),
    ]

    /// The weather as far as the line cares.
    public enum Sky: Sendable, Hashable { case unknown, dry, wet }

    /// Wet: rain, drizzle, showers, snow or thunder (WMO codes when the reading has one, else its words).
    public static func sky(_ w: BriefWeather?) -> Sky {
        guard let w else { return .unknown }
        if let code = w.code {
            return (51...67).contains(code) || (71...77).contains(code) || (80...86).contains(code) || code >= 95 ? .wet : .dry
        }
        let words = w.sky.lowercased()
        return ["rain", "drizzle", "shower", "snow", "sleet", "storm", "thunder"].contains { words.contains($0) } ? .wet : .dry
    }

    /// The facts on offer (every one, whatever the hour or weather; kept as a seam for later filtering).
    public static func fitting(hour: Int, sky: Sky) -> [BriefAllClearLine] { pool }

    /// The line for this moment: steady for the day, day-part and visit, never `last` again.
    public static func pick(now: Date, calendar: Calendar, visitStarted: Date, weather: BriefWeather?, last: String?) -> BriefAllClearLine {
        let hour = calendar.component(.hour, from: now)
        var lines = fitting(hour: hour, sky: sky(weather))
        if lines.count > 1, let last { lines.removeAll { $0.id == last } }
        let part = DayPart.of(hour: hour)
        let key = BriefGreeting.dayKey(now, calendar) + "|" + part.rawValue + "|" + String(Int64(visitStarted.timeIntervalSince1970)) + "|clear"
        return lines.isEmpty ? pool[1] : lines[Int((FeedTheme.fnv1a(key) >> 32) % UInt64(lines.count))]
    }

    /// The key a line is steady for: a new one comes with a new day-part or visit.
    static func slot(now: Date, calendar: Calendar, visitStarted: Date) -> String {
        BriefGreeting.dayKey(now, calendar) + "|" + DayPart.of(hour: calendar.component(.hour, from: now)).rawValue + "|"
            + String(Int64(visitStarted.timeIntervalSince1970))
    }
}

extension BriefModel {
    static let allClearKey = "counterphase.brief.allClearLast"

    /// Nothing left on the Brief: no events or reminders, no mail to process or still to do, no feed picks, no agent
    /// requests or posts, no messages waiting and no to-dos from task apps.
    public var isAllClear: Bool {
        let c = content
        let pb = personal?.brief ?? PersonalBrief()
        let x = extras
        return c.agenda.isEmpty && c.events.isEmpty && c.reminders.isEmpty && c.errors.isEmpty && !c.showsToProcess
            && feedPicks.isEmpty && !favourites.shows && !x.agentItems && !x.personalPosts && pb.today.isEmpty && pb.toProcess.isEmpty
            && messagesWaiting.isEmpty && !(tasks?.showsInBrief ?? false)
            && (personal?.assistants.asks.isEmpty ?? true)       // a personal agent asking by email
    }

    /// The all-clear line: steady through redraws in a day-part and visit, a different one from the last shown.
    public func allClearLine(at date: Date) -> BriefAllClearLine {
        let started = visit?.started ?? calendar.startOfDay(for: date)
        let slot = BriefAllClear.slot(now: date, calendar: calendar, visitStarted: started)
        let hour = calendar.component(.hour, from: date)
        let fitting = BriefAllClear.fitting(hour: hour, sky: BriefAllClear.sky(settings.weather))
        if let shown = allClearShown, shown.slot == slot, let line = fitting.first(where: { $0.id == shown.id }) { return line }
        let last = allClearShown?.id ?? visitDefaults?.string(forKey: Self.allClearKey)
        let line = BriefAllClear.pick(now: date, calendar: calendar, visitStarted: started, weather: settings.weather, last: last)
        allClearShown = (slot, line.id)
        visitDefaults?.set(line.id, forKey: Self.allClearKey)
        return line
    }
}
