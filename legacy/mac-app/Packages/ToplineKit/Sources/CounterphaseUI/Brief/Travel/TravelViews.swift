// The travel line on a Brief event card ("car 25 min · tram 40 min · Leave by 15:20") and the Travel times card in
// Settings → Brief, with its disclosure: the switch is the consent, as with weather.

import SwiftUI
import CounterphaseCore
import CounterphaseConfig

struct TravelLine: View {
    @Environment(\.apPalette) private var p
    var travel: EventTravel
    var start: Timestamp
    var now: Timestamp
    var calendar: Calendar

    var body: some View {
        let advice = travel.fastest.map { LeaveBy.advice(start: start, travel: $0.seconds, now: now) } ?? .later
        HStack(spacing: 8) {
            ForEach(Array(travel.estimates.enumerated()), id: \.offset) { i, e in
                if i > 0 { Text("·").foregroundStyle(p.faint) }
                HStack(spacing: 4) {
                    Image(systemName: e.mode.symbol).font(.system(size: 11, weight: .semibold))
                    Text(e.text).monospacedDigit()
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text("\(e.mode.label), \(e.text)"))
            }
            if let leave = Self.leaveText(advice, calendar: calendar) {
                Text("·").foregroundStyle(p.faint)
                Text(leave).fontWeight(.semibold).foregroundStyle(advice == .now ? p.overdue : p.today)
            }
        }
        .font(.system(size: 12.5))
        .foregroundStyle(p.dim)
        .lineLimit(1)
        .help("Estimated by Apple Maps")
    }

    static func leaveText(_ advice: LeaveBy.Advice, calendar: Calendar) -> String? {
        switch advice {
        case .later: nil
        case .now: "Leave now"
        case .at(let t): "Leave by " + BriefText.hm(t, calendar: calendar)
        }
    }
}

/// Settings → Brief: Travel times.
struct TravelSettingsCard: View {
    @Environment(\.apPalette) private var p
    @Environment(ConfigCenter.self) private var config: ConfigCenter?
    @Bindable var model: SettingsModel
    var tint: Color

    static let disclosure = "Counterphase sends the event's address and your starting point to Apple Maps. Nothing else."

    var body: some View {
        let file = config?.snapshot
        let values = file?.values ?? .defaults
        let resolved = TravelSettings.resolve(model.brief, file: values)
        let fileEnabled = file?.isSet("travel.enabled") == true
        let on = fileEnabled ? resolved.enabled : model.brief.travelOn
        GuidedCard(tint: on ? ConsentBox.warm : nil) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text("Travel times").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                        if fileEnabled { FileSetBadge() }
                    }
                    GuidedNote("Off unless you switch it on. For events in the next 12 hours with a street address: how long it takes to get there, and when to leave. "
                               + Self.disclosure)
                }
                Spacer()
                if !fileEnabled {
                    GuidedSwitch("Travel times", tint: ConsentBox.warm, on: Binding(get: { model.brief.travelOn }, set: { model.setTravel(on: $0) }))
                }
            }
            if resolved.waitingForConsent {
                HStack(spacing: 10) {
                    GuidedNote("counterphase.toml switches travel times on. They start once you allow it here.")
                    Spacer()
                    PillButton("Allow Apple Maps", primary: ConsentBox.warm) { model.allowTravelFromFile() }
                }
            }
            if on || resolved.waitingForConsent {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text("Ways to travel, up to two").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
                        if file?.isSet("travel.modes") == true { FileSetBadge() }
                    }
                    HStack(spacing: 6) {
                        ForEach(TravelMode.allCases, id: \.self) { mode in
                            let chosen = resolved.modes.contains(mode)
                            Button { model.toggleTravelMode(mode) } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: mode.symbol).font(.system(size: 11, weight: .semibold))
                                    Text(mode.label)
                                }
                                .font(.system(size: 12.5, weight: .medium)).lineLimit(1).fixedSize()
                                .foregroundStyle(chosen ? p.ink : p.text)
                                .padding(.horizontal, 11).padding(.vertical, 5)
                                .background(Capsule().fill(chosen ? tint.opacity(0.18) : p.card2))
                                .overlay(Capsule().strokeBorder(chosen ? tint.opacity(0.6) : p.line, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                            .disabled(file?.isSet("travel.modes") == true)
                            .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
                        }
                    }
                }
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text("Starting point").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
                        if file?.isSet("travel.from") == true { FileSetBadge() }
                    }
                    if file?.isSet("travel.from") == true {
                        Text(Self.originText(resolved.origin)).font(.system(size: 13)).foregroundStyle(p.text)
                    } else {
                        ChipPicker(options: [(false, "Current location"), (true, "Home address")],
                                   selection: $model.brief.travelFromHome, tint: tint)
                        if model.brief.travelFromHome {
                            HStack(alignment: .top, spacing: 12) {
                                Text("Home address").font(.system(size: 13)).foregroundStyle(p.text).frame(width: 112, alignment: .leading).padding(.top, 5)
                                LocationAutocompleteField(placeholder: "1 Cloudmoth Road, Town", text: $model.brief.travelHome,
                                                          font: .system(size: 13), bordered: true, width: 320)
                            }
                            GuidedNote("Looked up once with Apple Maps and kept on this Mac.")
                        } else {
                            GuidedNote("macOS asks once whether Counterphase may use this Mac's location. If you say no, choose a home address instead.")
                        }
                    }
                }
            }
        }
    }

    static func originText(_ o: TravelSettings.Origin) -> String {
        switch o {
        case .current: "Current location"
        case .address(let a): a
        }
    }
}

extension SettingsModel {
    /// The switch beside the disclosure: switching on is the consent and is remembered.
    func setTravel(on: Bool) {
        var b = brief
        b.travelOn = on
        if on, b.travelConsentAt == nil { b.travelConsentAt = services.now() }
        brief = b
    }

    /// counterphase.toml asked for travel times; the user allows them here.
    func allowTravelFromFile() {
        var b = brief
        b.travelConsentAt = b.travelConsentAt ?? services.now()
        brief = b
    }

    func toggleTravelMode(_ mode: TravelMode) {
        brief.travelModes = TravelMode.toggled(mode, in: TravelMode.select(brief.travelModes)).map(\.rawValue)
    }
}
