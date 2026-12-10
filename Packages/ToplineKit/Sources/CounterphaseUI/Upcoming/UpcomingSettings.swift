// Settings → Upcoming: weather on each day (Open-Meteo, the same OK as the Brief's weather) and the holidays shown
// (regions from Nager.Date, categories computed on this Mac). See UpcomingExtras.swift.

import SwiftUI
import CounterphaseCore

struct UpcomingSettingsPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    var embedded = false

    var body: some View {
        if !embedded {
            GuidedTitle(symbol: "calendar", title: "Agenda",
                        subtitle: "Where quick add (⌘N) puts things, and the weather and holidays on each day.", tint: tint)
        }
        // Quick add (Upcoming/QuickAddView.swift): default calendar, list and the times of day.
        if let quick = model.services.quickAdd { QuickAddSettingsView(model: quick, tint: tint).settingAnchor("brief.quickAdd") }
        weatherCard
        holidaysCard
        categoriesCard
    }

    private var weatherCard: some View {
        let on = model.upcomingWeatherOn
        return GuidedCard(tint: on ? ConsentBox.warm : nil) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Weather on each day").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("About ten days ahead, for home and for towns your calendar takes you to (a flight, a train, a hotel or an event elsewhere). Only town names go to Open-Meteo, a few times a day.")
                }
                Spacer()
                GuidedSwitch("Weather on each day", tint: ConsentBox.warm, on: Binding(get: { model.upcomingWeatherOn }, set: { model.upcomingWeatherOn = $0 }))
            }
            if on {
                GuidedField(label: "Home", placeholder: homePlaceholder, text: $model.upcoming.place, width: 280)
                if model.upcoming.weather == nil { GuidedNote("On because the Brief's weather is on. Switch it here to choose for Agenda alone.") }
            }
        }
        .settingAnchor("brief.agendaWeather")
    }

    /// What is used while the field is empty.
    private var homePlaceholder: String {
        var prefs = model.upcoming
        prefs.place = ""
        return prefs.homeTown(brief: model.brief, file: nil, timeZone: .current) ?? "Your town"
    }

    private var holidaysCard: some View {
        let regions = model.upcomingRegions
        return GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Public holidays from the web").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("Each region's country code and the year go to Nager.Date about once a month; nothing about you.")
                }
                Spacer()
                GuidedSwitch("Public holidays from the web", on: $model.upcoming.holidaysFromWeb)
            }
            if model.upcoming.holidaysFromWeb {
                GuidedHeading("Regions", tint: tint)
                ForEach(Array(regions.enumerated()), id: \.element.code) { n, r in
                    HStack(spacing: 10) {
                        Text(r.name()).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                        if n == 0 { CategoryChip("home", hue: .teal) }
                        Spacer()
                        subdivisionMenu(r)
                        if regions.count > 1 { QuietButton(title: "Remove") { model.removeHolidayRegion(r) } }
                    }
                }
                if regions.count < UpcomingPreferences.maxRegions { addCountryMenu(taken: Set(regions.map(\.country))) }
                GuidedNote("The first is home: its Mother's and Father's Day show too. Others' holidays carry their country code.")
            }
        }
        .settingAnchor("brief.holidays")
    }

    @ViewBuilder private func subdivisionMenu(_ r: HolidayRegion) -> some View {
        let options = model.holidaySubdivisions(r.country)
        if !options.isEmpty {
            Menu {
                Button("The whole country") { model.setHolidaySubdivision(r, to: nil) }
                Divider()
                ForEach(options, id: \.self) { code in
                    Button(HolidayRegion(code: code)?.name() ?? code) { model.setHolidaySubdivision(r, to: code) }
                }
            } label: {
                Text(r.subdivision == nil ? "Whole country" : "Change region").font(.system(size: 12.5, weight: .medium))
            }
            .menuStyle(.borderlessButton).fixedSize()
            .help("Holidays observed in one region only (Scotland, Catalonia) show when that region is chosen")
        }
    }

    private func addCountryMenu(taken: Set<String>) -> some View {
        let countries = NagerCountries.codes.subtracting(taken)
            .map { ($0, Locale.current.localizedString(forRegionCode: $0) ?? $0) }
            .sorted { $0.1 < $1.1 }
        return Menu {
            ForEach(countries, id: \.0) { code, name in Button(name) { model.addHolidayCountry(code) } }
        } label: {
            Label("Add a country", systemImage: "plus").font(.system(size: 12.5, weight: .medium))
        }
        .menuStyle(.borderlessButton).fixedSize()
    }

    private var categoriesCard: some View {
        GuidedCard {
            GuidedHeading("Show on the days", tint: tint)
            ForEach(OccasionCategory.allCases, id: \.self) { c in
                HStack(alignment: .top, spacing: 10) {
                    GuidedSwitch("Show \(c.label) on the days", on: Binding(get: { model.upcoming.shows(c) }, set: { model.upcoming.set(c, shown: $0) }))
                    VStack(alignment: .leading, spacing: 2) {
                        Label(c.label, systemImage: c.symbol).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                        GuidedNote(c.help)
                    }
                    Spacer()
                }
            }
        }
        .settingAnchor("brief.occasions")
    }
}
