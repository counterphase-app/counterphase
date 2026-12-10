// The tiny form that adds or edits a chip in place: in the "+" popover, a chip's popover and Settings → Brief. A chip
// that asks a site shows the exact disclosure with a box to tick before it can be added; keys go to the Keychain.

import SwiftUI
import CounterphaseCore

/// Where the form reads and writes: the Brief's model or Settings.
@MainActor
struct ChipFormContext {
    var chips: [BriefChipSpec]
    var consented: Set<String>
    var hasKey: (String) -> Bool
    /// The new list, hosts just allowed, and a key to keep in the Keychain.
    var commit: (_ chips: [BriefChipSpec], _ consent: [String], _ key: (account: String, value: String)?) -> Void
}

extension BriefModel {
    var chipFormContext: ChipFormContext {
        ChipFormContext(chips: settings.chips, consented: settings.consented,
                        hasKey: { [weak self] a in self?.chipActions?.hasKey(a) ?? false }) { [weak self] chips, consent, key in
            guard let self else { return }
            if let key { self.chipActions?.saveKey(key.account, key.value) }
            self.saveChips(chips, consent: consent)
        }
    }
}

struct ChipForm: View {
    @Environment(\.apPalette) private var p
    var context: ChipFormContext
    var kind: BriefChipKind
    /// The chip being edited; nil adds a new one.
    var editing: BriefChipSpec?
    var back: () -> Void
    var done: () -> Void

    @State private var draft: BriefChipSpec
    @State private var ticked = false
    @State private var key = ""
    @State private var cityQuery = ""
    @State private var stockQuery = ""
    @State private var stockRemoteHits: [StockLookup.Hit] = []
    @State private var day = Date()
    @State private var atTime = false
    @State private var clock = Date()
    @State private var touched = false

    init(context: ChipFormContext, kind: BriefChipKind, editing: BriefChipSpec?, back: @escaping () -> Void, done: @escaping () -> Void) {
        self.context = context; self.kind = kind; self.editing = editing; self.back = back; self.done = done
        let start = editing ?? ChipForm.starter(kind)
        _draft = State(initialValue: start)
        _cityQuery = State(initialValue: start.zone.map(WorldClockText.city) ?? "")
        _stockQuery = State(initialValue: start.symbol ?? "")
        let cal = Calendar.current
        _day = State(initialValue: start.date.flatMap { BriefChipDates.moment(date: $0, time: nil, calendar: cal) } ?? Date())
        _atTime = State(initialValue: start.time != nil)
        _clock = State(initialValue: start.time.flatMap { BriefChipDates.moment(date: BriefChipDates.iso(Date(), calendar: cal), time: $0, calendar: cal) }
                       ?? cal.date(bySettingHour: 9, minute: 0, second: 0, of: Date()) ?? Date())
    }

    init(model: BriefModel, kind: BriefChipKind, editing: BriefChipSpec?, back: @escaping () -> Void, done: @escaping () -> Void) {
        self.init(context: model.chipFormContext, kind: kind, editing: editing, back: back, done: done)
    }

    /// A new chip's starting values.
    static func starter(_ kind: BriefChipKind) -> BriefChipSpec {
        let local = (Locale.current.currency?.identifier ?? "GBP").uppercased()
        let cal = Calendar.current
        switch kind {
        case .countdown:
            return BriefChipSpec(.countdown, date: BriefChipDates.iso(cal.date(byAdding: .day, value: 7, to: Date()) ?? Date(), calendar: cal))
        case .currency: return BriefChipSpec(.currency, from: local, to: local == "EUR" ? "USD" : "EUR")
        case .crypto: return BriefChipSpec(.crypto, coin: "bitcoin", vs: local.lowercased())
        case .flight: return BriefChipSpec(.flight, date: BriefChipDates.iso(Date(), calendar: cal), provider: FlightProvider.none.rawValue)
        default: return BriefChipSpec(kind)
        }
    }

    var needsConsent: Bool { !draft.hosts.isEmpty && !draft.hosts.allSatisfy(context.consented.contains) }

    var keyAccount: String? {
        switch kind {
        case .flight where draft.flightProvider == .aeroDataBox: BriefChipHosts.aeroDataBoxKeyAccount
        case .crypto: BriefChipHosts.coinGeckoKeyAccount
        default: nil
        }
    }

    var keyRequired: Bool { kind == .flight && draft.flightProvider == .aeroDataBox }
    var hasKey: Bool { keyAccount.map(context.hasKey) ?? false }

    var canSave: Bool {
        draft.problem == nil && (!needsConsent || ticked) && (!keyRequired || hasKey || !key.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Button(action: back) { Image(systemName: "chevron.left").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim) }
                    .buttonStyle(.plain).help("Back")
                Image(systemName: kind.symbol).foregroundStyle(p.voice)
                Text(editing == nil ? kind.title : "Edit \(kind.title.lowercased())").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                Spacer(minLength: 0)
            }
            Text(kind.blurb).font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            ForEach(kind.fields, id: \.self) { f in field(f) }
            if let account = keyAccount, !(hasKey && keyRequired) {
                GuidedField(label: keyRequired ? "Your AeroDataBox key (RapidAPI)" : "CoinGecko Demo key (optional)",
                            placeholder: hasKey ? "Saved in the Keychain" : (keyRequired ? "Paste your key" : "Not needed"), text: $key, secure: true)
                    .help(keyRequired ? "Free tier at rapidapi.com/aedbx-aedbx/api/aerodatabox. Kept in the Keychain, never in counterphase.toml."
                                      : "A free Demo key from coingecko.com/en/api raises the rate limit. Kept in the Keychain.")
                    .id(account)
            }
            if needsConsent {
                ConsentBox(statement: "Counterphase may ask \(draft.hosts.joined(separator: ", ")) for this chip.",
                           detail: draft.hosts.map(BriefChipHosts.disclosure).joined(separator: " "), ticked: $ticked)
            } else if draft.hosts.isEmpty {
                Text("Nothing leaves this Mac.").font(.system(size: 11.5)).foregroundStyle(p.faint)
            }
            if touched, let problem = draft.problem {
                Text(problem).font(.system(size: 12)).foregroundStyle(p.overdue)
            }
            HStack {
                Spacer()
                QuietButton(title: "Cancel", action: back)
                PillButton(editing == nil ? "Add" : "Save", primary: canSave ? p.voice : nil) { save() }
                    .disabled(!canSave)
            }
        }
        .onChange(of: draft) { _, _ in touched = true }
    }

    @ViewBuilder func field(_ f: BriefChipField) -> some View {
        switch f {
        case .symbol:
            VStack(alignment: .leading, spacing: 4) {
                GuidedField(label: f.title, placeholder: f.placeholder, text: $stockQuery)
                    .help(f.help)
                    .onChange(of: stockQuery) { _, q in
                        if let exact = StockLookup.exact(q) {
                            draft.symbol = exact.symbol
                        } else {
                            draft.set(.symbol, q)
                        }
                    }
                    .task(id: stockQuery) {
                        let q = stockQuery.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard q.count >= 2, (context.consented.contains(BriefChipHosts.stock) || ticked) else {
                            stockRemoteHits = []
                            return
                        }
                        try? await Task.sleep(for: .milliseconds(250))
                        guard !Task.isCancelled else { return }
                        stockRemoteHits = await StockSearch.search(q, limit: 5)
                    }
                let localHits = StockLookup.search(stockQuery, limit: 5)
                let seen = Set(localHits.map(\.symbol))
                let merged = Array((localHits + stockRemoteHits.filter { !seen.contains($0.symbol) }).prefix(5))
                if !merged.isEmpty && !(merged.count == 1 && merged[0].symbol.caseInsensitiveCompare(stockQuery.trimmingCharacters(in: .whitespaces)) == .orderedSame) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(merged) { h in
                            Button {
                                draft.symbol = h.symbol
                                stockQuery = h.symbol
                                stockRemoteHits = []
                            } label: {
                                HStack(spacing: 6) {
                                    Text(h.symbol).font(.system(size: 12, weight: .semibold, design: .monospaced)).foregroundStyle(p.ink)
                                    Text(h.name).font(.system(size: 12)).foregroundStyle(p.text).lineLimit(1)
                                    Spacer()
                                    if !h.exchange.isEmpty {
                                        Text(h.exchange).font(.system(size: 10.5)).foregroundStyle(p.faint)
                                    }
                                }
                                .padding(.vertical, 3.5).padding(.horizontal, 6).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        case .zone:
            VStack(alignment: .leading, spacing: 4) {
                GuidedField(label: "City", placeholder: "New York, Tokyo, Geneva…", text: $cityQuery)
                    .onChange(of: cityQuery) { _, q in
                        if let first = WorldClockText.search(q, limit: 1).first, first.name.lowercased() == q.lowercased() { draft.zone = first.zone }
                    }
                let hits = WorldClockText.search(cityQuery, limit: 5)
                if !hits.isEmpty && !(hits.count == 1 && hits[0].zone == draft.zone) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(hits, id: \.zone) { h in
                            Button { draft.zone = h.zone; cityQuery = h.name } label: {
                                HStack {
                                    Text(h.name).font(.system(size: 12.5)).foregroundStyle(h.zone == draft.zone ? p.ink : p.text)
                                    Spacer()
                                    Text(h.zone).font(.system(size: 11)).foregroundStyle(p.faint)
                                }
                                .padding(.vertical, 3).padding(.horizontal, 6).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                if let z = draft.zone { Text(z).font(.system(size: 11)).foregroundStyle(p.faint) }
            }
        case .date:
            HStack {
                Text(kind == .flight ? "Day" : "Date").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                DatePicker("", selection: $day, displayedComponents: .date).labelsHidden().datePickerStyle(.field)
                    .onChange(of: day, initial: false) { _, d in draft.date = BriefChipDates.iso(d, calendar: .current) }
                Spacer()
            }
        case .time:
            HStack {
                Toggle(kind == .flight ? "Departs at" : "At a time", isOn: $atTime).toggleStyle(.checkbox)
                    .onChange(of: atTime) { _, on in draft.time = on ? Self.hm(clock) : nil }
                if atTime {
                    DatePicker("", selection: $clock, displayedComponents: .hourAndMinute).labelsHidden().datePickerStyle(.field)
                        .onChange(of: clock) { _, c in draft.time = Self.hm(c) }
                }
                Spacer()
            }
        case .since:
            Toggle("Count up from the date (\"since\")", isOn: Binding(get: { draft.since == true }, set: { draft.since = $0 ? true : nil }))
                .toggleStyle(.checkbox)
        case .provider:
            Picker("Source", selection: Binding(get: { draft.flightProvider }, set: { draft.provider = $0.rawValue })) {
                ForEach(FlightProvider.offered, id: \.self) { Text($0.title).tag($0) }
            }
            .pickerStyle(.menu)
            .help("No fetch by default. adsb.lol shows live altitude and speed while the plane is in the air; AeroDataBox needs your own key.")
        default:
            GuidedField(label: f.title, placeholder: f.placeholder, text: Binding(get: { draft.value(f) ?? "" }, set: { draft.set(f, $0) }))
                .help(f.help)
        }
    }

    static func hm(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    func save() {
        guard canSave else { return }
        var list = context.chips
        if let editing { BriefChipList.replace(editing.id, with: draft, in: &list) } else { BriefChipList.add(draft, to: &list) }
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        context.commit(list, needsConsent ? draft.hosts : [], keyAccount.flatMap { k.isEmpty ? nil : ($0, k) })
        done()
    }
}
