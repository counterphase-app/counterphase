// Settings → Usage (owner, 2 December 2026): what each model the app calls has used and roughly what it cost. Short
// titles, explanations on hover. Teal marks a model on this Mac (free); amber marks one a provider runs. Every cost
// is an estimate from published prices, and the pane says so.

import AppKit
import CounterphaseModels
import SwiftUI
import UniformTypeIdentifiers

/// Keeps the pane's model alive while Settings is open; made on first use because it needs the Settings store.
@MainActor
private final class UsagePaneHolder {
    var model: UsagePaneModel?

    /// The first read happens here, so the pane opens with its numbers: a few grouped counts over an indexed table.
    /// Later reads run in the background.
    func model(for settings: SettingsModel) -> UsagePaneModel {
        if let model { return model }
        let made = UsagePaneModel(store: settings.services.store, now: settings.services.now, loadNow: true)
        model = made
        return made
    }
}

struct UsagePane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    var embedded = false
    @State private var holder = UsagePaneHolder()
    @State private var confirmReset = false

    static let estimateHelp = "Estimated from the provider's published prices; your bill is the authority."

    var body: some View {
        let usage = holder.model(for: model)
        if !embedded {
            GuidedTitle(symbol: "chart.bar", title: "Usage",
                        subtitle: "What each model has used and roughly what it cost. \(Self.estimateHelp)", tint: tint)
        }
        UsageHeaderCard(usage: usage, tint: tint)
            // Read in the background on opening, then every few seconds while the pane is up.
            .task {
                while !Task.isCancelled {
                    await usage.reload()
                    try? await Task.sleep(for: .seconds(5))
                }
            }
            .onAppear { model.refreshFallbackStatus() }
            .onReceive(NotificationCenter.default.publisher(for: ModelHealth.didChange).receive(on: DispatchQueue.main)) { _ in
                model.refreshFallbackStatus()
            }
        // Which backup is answering, only while the assistant model is not (docs/proposals/2026-12-07-backup-models.md).
        if let status = model.fallbackStatus { FallbackStatusLine(status: status) }
        if !usage.report.isEmpty {
            UsageModelsCard(usage: usage, tint: tint)
            UsagePurposeCard(usage: usage, tint: tint)
        }
        if !usage.priceLines.isEmpty { UsagePricesCard(usage: usage, tint: tint) }
        GuidedCard {
            GuidedHeading("History", tint: tint)
            HStack(spacing: 12) {
                PillButton("Export CSV…", primary: tint, help: "Save one line per model call: time, model, purpose, token counts and cost.") {
                    export(usage)
                }
                GuidedNote("One line per call: counts and cost. No mail text, subjects or addresses.")
            }
            HStack(spacing: 12) {
                PillButton("Reset usage history…", primary: p.overdue, help: "Delete every usage count kept on this Mac.") { confirmReset = true }
                GuidedNote("Deletes the counts. Your prices stay.")
            }
        }
        .confirmationDialog("Reset usage history?", isPresented: $confirmReset) {
            Button("Reset", role: .destructive) {
                usage.reset()
                model.notice = "Usage history was reset."
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Every usage count on this Mac is deleted and the totals start again from zero. This cannot be undone. Your mail, settings and provider bills are not changed.")
        }
    }

    private func export(_ usage: UsagePaneModel) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.commaSeparatedText]
        panel.nameFieldStringValue = "Counterphase usage.csv"
        FilePanels.present(panel) { url in
            guard let url else { return }
            do {
                try Data(usage.csv().utf8).write(to: url, options: .atomic)
                model.notice = "Usage saved to \(url.lastPathComponent)."
            } catch {
                model.notice = "The file could not be saved."
            }
        }
    }
}

// MARK: - Header

private struct UsageHeaderCard: View {
    @Environment(\.apPalette) private var p
    var usage: UsagePaneModel
    var tint: Color

    var body: some View {
        let r = usage.report
        GuidedCard(tint: tint) {
            if r.isEmpty {
                GuidedHeading("Nothing yet", tint: tint)
                GuidedNote(usage.loaded ? "Each summary, reply, sorted mail and research run shows here once a model has been used."
                                        : "Reading…")
            } else {
                ChipPicker(options: UsageRange.allCases.map { ($0, $0.title) },
                           selection: Binding(get: { usage.preferences.range }, set: { usage.setRange($0) }), tint: tint)
                HStack(alignment: .top, spacing: 22) {
                    figure(Self.rangeLabel(r.range), r.totals, help: UsagePane.estimateHelp)
                    if r.range == .today || r.range == .week {
                        figure("This month", r.month, help: nil)
                    } else {
                        figure("Today", r.today, help: nil)
                    }
                    Spacer(minLength: 8)
                    VStack(alignment: .trailing, spacing: 4) {
                        UsageBars(days: r.days, byCost: r.days.contains { $0.micros > 0 }, tint: tint, usage: usage)
                            .frame(minWidth: 120, maxWidth: 250)
                        Text("Last 30 days").font(.system(size: 11)).foregroundStyle(p.faint)
                    }
                }
                if r.totals.unpricedCalls > 0 {
                    GuidedNote("Not counting \(UsageNumbers.full(r.totals.unpricedCalls)) \(r.totals.unpricedCalls == 1 ? "call" : "calls") with no price. Set one under Prices.")
                }
            }
        }
    }

    static func rangeLabel(_ range: UsageRange) -> String {
        switch range {
        case .today: "Today"
        case .week: "Last 7 days"
        case .month: "Last 30 days"
        case .all: "All time"
        }
    }

    private func figure(_ label: String, _ t: UsageTotals, help: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                if let help { InfoHover(text: help) }
            }
            Text(usage.money(t.micros)).font(.system(size: 26, weight: .semibold)).monospacedDigit().foregroundStyle(p.ink)
                .lineLimit(1).fixedSize()
            Text("\(UsageNumbers.full(t.calls)) \(t.calls == 1 ? "call" : "calls") · \(UsageNumbers.compact(t.tokens.total)) tokens")
                .font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                .help("\(UsageNumbers.full(t.tokens.input)) input and \(UsageNumbers.full(t.tokens.output)) output tokens. \(UsageNumbers.full(t.localCalls)) of the calls ran on this Mac.")
        }
        .accessibilityElement(children: .combine)
    }
}

/// A bar per day, today last. Cost when anything cost money, tokens when everything ran on this Mac.
private struct UsageBars: View {
    @Environment(\.apPalette) private var p
    var days: [UsageDay]
    var byCost: Bool
    var tint: Color
    var usage: UsagePaneModel
    private let height: CGFloat = 46

    var body: some View {
        let top = max(1, days.map(value).max() ?? 1)
        HStack(alignment: .bottom, spacing: 2) {
            ForEach(days) { d in
                let v = value(d)
                RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                    .fill(v == 0 ? p.line : tint.opacity(d.id == days.last?.id ? 1 : 0.5))
                    .frame(height: v == 0 ? 2 : max(3, height * CGFloat(v) / CGFloat(top)))
                    .frame(maxWidth: .infinity)
                    .help(Self.label(d, usage))
            }
        }
        .frame(height: height, alignment: .bottom)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Usage per day for the last 30 days"))
    }

    private func value(_ d: UsageDay) -> Int { byCost ? d.micros : d.tokens }

    static func label(_ d: UsageDay, _ usage: UsagePaneModel) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = usage.calendar
        f.timeZone = usage.calendar.timeZone
        f.dateFormat = "d MMM"
        return "\(f.string(from: d.date)): \(usage.money(d.micros)) · \(UsageNumbers.full(d.calls)) \(d.calls == 1 ? "call" : "calls") · \(UsageNumbers.compact(d.tokens)) tokens"
    }
}

// MARK: - By model

private struct UsageModelsCard: View {
    @Environment(\.apPalette) private var p
    var usage: UsagePaneModel
    var tint: Color

    var body: some View {
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("By model", tint: tint)
                InfoHover(text: "Every model the app called in the period chosen above. Click a column to sort. \(UsagePane.estimateHelp)")
                Spacer(minLength: 0)
            }
            if usage.report.lines.isEmpty {
                GuidedNote("No model was used in this range.")
            } else {
                // The provider gets its own column when there is room, and sits under the model name when there is not.
                ViewThatFits(in: .horizontal) {
                    table(wide: true).frame(minWidth: 640, idealWidth: 640, maxWidth: .infinity)
                    table(wide: false)
                }
                legend
            }
        }
    }

    private struct Widths {
        var provider: CGFloat, calls: CGFloat, tokens: CGFloat, cost: CGFloat
        static let wide = Widths(provider: 124, calls: 56, tokens: 66, cost: 104)
        static let narrow = Widths(provider: 0, calls: 50, tokens: 58, cost: 92)
    }

    private func table(wide: Bool) -> some View {
        let w = wide ? Widths.wide : Widths.narrow
        return VStack(spacing: 0) {
            HStack(spacing: 10) {
                header("Model", .model, help: "The model's id as the provider names it.").frame(maxWidth: .infinity, alignment: .leading)
                if wide { header("Provider", .provider, help: "Who runs the model.").frame(width: w.provider, alignment: .leading) }
                header("Calls", .calls, help: "How many times the app called the model.").frame(width: w.calls, alignment: .trailing)
                header("In", .input, help: "Input tokens: what the app sent, cached tokens included.").frame(width: w.tokens, alignment: .trailing)
                header("Out", .output, help: "Output tokens: what the model wrote back.").frame(width: w.tokens, alignment: .trailing)
                header("Cost", .cost, help: UsagePane.estimateHelp).frame(width: w.cost, alignment: .trailing)
            }
            .padding(.bottom, 6)
            ForEach(usage.lines) { line in
                Rectangle().fill(p.line).frame(height: 1)
                HStack(spacing: 10) {
                    modelCell(line, wide: wide).frame(maxWidth: .infinity, alignment: .leading)
                    if wide {
                        Text(line.providerTitle).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                            .frame(width: w.provider, alignment: .leading)
                    }
                    number(UsageNumbers.compact(line.calls), help: "\(UsageNumbers.full(line.calls)) calls").frame(width: w.calls, alignment: .trailing)
                    number(tokens(line.tokens.input, line), help: inputHelp(line)).frame(width: w.tokens, alignment: .trailing)
                    number(tokens(line.tokens.output, line), help: outputHelp(line)).frame(width: w.tokens, alignment: .trailing)
                    cost(line).frame(width: w.cost, alignment: .trailing)
                }
                .padding(.vertical, wide ? 7 : 6)
            }
            Rectangle().fill(p.line).frame(height: 1)
            let t = usage.report.totals
            HStack(spacing: 10) {
                Text("Total").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink).frame(maxWidth: .infinity, alignment: .leading)
                if wide { Color.clear.frame(width: w.provider, height: 1) }
                number(UsageNumbers.compact(t.calls), help: "\(UsageNumbers.full(t.calls)) calls", bold: true).frame(width: w.calls, alignment: .trailing)
                number(UsageNumbers.compact(t.tokens.input), help: "\(UsageNumbers.full(t.tokens.input)) input tokens", bold: true).frame(width: w.tokens, alignment: .trailing)
                number(UsageNumbers.compact(t.tokens.output), help: "\(UsageNumbers.full(t.tokens.output)) output tokens", bold: true).frame(width: w.tokens, alignment: .trailing)
                Text(usage.money(t.micros)).font(.system(size: 13, weight: .semibold)).monospacedDigit().foregroundStyle(p.ink)
                    .lineLimit(1).fixedSize().help(UsagePane.estimateHelp).frame(width: w.cost, alignment: .trailing)
            }
            .padding(.top, 7)
        }
    }

    private func header(_ title: String, _ column: UsageSort.Column, help: String) -> some View {
        let on = usage.sort.column == column
        return Button { usage.toggleSort(column) } label: {
            HStack(spacing: 3) {
                Text(title).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(on ? p.ink : p.faint).lineLimit(1).fixedSize()
                if on {
                    Image(systemName: usage.sort.ascending ? "chevron.up" : "chevron.down").font(.system(size: 7.5, weight: .bold))
                        .foregroundStyle(tint)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityLabel(Text("Sort by \(title)"))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    private func modelCell(_ line: UsageModelLine, wide: Bool) -> some View {
        HStack(spacing: 8) {
            UsageWhereMark(isLocal: line.isLocal, provider: line.providerTitle)
            VStack(alignment: .leading, spacing: 1) {
                Text(line.model).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink)
                    .lineLimit(1).truncationMode(.middle).help(line.model)
                if !wide {
                    Text(line.providerTitle).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                }
            }
        }
    }

    private func number(_ text: String, help: String, bold: Bool = false) -> some View {
        Text(text).font(.system(size: 12.5, weight: bold ? .semibold : .regular)).monospacedDigit()
            .foregroundStyle(bold ? p.ink : p.text).lineLimit(1).fixedSize().help(help)
    }

    /// "≈" marks counts worked out from text length.
    private func tokens(_ n: Int, _ line: UsageModelLine) -> String {
        (line.estimatedCalls > 0 ? "≈" : "") + UsageNumbers.compact(n)
    }

    private func estimateNote(_ line: UsageModelLine) -> String {
        line.estimatedCalls > 0 ? " Estimated from the length of the text: this model reports no counts." : ""
    }

    private func inputHelp(_ line: UsageModelLine) -> String {
        let cached = line.tokens.cached > 0 ? ", \(UsageNumbers.full(line.tokens.cached)) of them read from the provider's cache" : ""
        return "\(UsageNumbers.full(line.tokens.input)) input tokens\(cached).\(estimateNote(line))"
    }

    private func outputHelp(_ line: UsageModelLine) -> String {
        "\(UsageNumbers.full(line.tokens.output)) output tokens.\(estimateNote(line))"
    }

    @ViewBuilder private func cost(_ line: UsageModelLine) -> some View {
        if line.isLocal {
            Text("Local, free").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.today).lineLimit(1).fixedSize()
                .help("Runs on this Mac, so it costs nothing.")
        } else if line.priceUnknown {
            Button { usage.startEditing(line.model) } label: {
                Text("Price unknown").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim).lineLimit(1).fixedSize()
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("No published price for this model. Click to set one under Prices.")
        } else {
            Text(usage.money(line.micros) + (line.unpricedCalls > 0 ? "+" : ""))
                .font(.system(size: 13, weight: .semibold)).monospacedDigit().foregroundStyle(p.ink).lineLimit(1).fixedSize()
                .help(line.unpricedCalls > 0 ? "\(UsageNumbers.full(line.unpricedCalls)) calls have no price and are not counted. \(UsagePane.estimateHelp)"
                                             : UsagePane.estimateHelp)
        }
    }

    private var legend: some View {
        let t = usage.report.totals
        return FlowRow(spacing: 14) {
            legendItem(UsageWhereMark(isLocal: true, provider: ""), "On this Mac · \(UsageNumbers.full(t.localCalls)) \(t.localCalls == 1 ? "call" : "calls")")
            legendItem(UsageWhereMark(isLocal: false, provider: ""), "Sent to a provider · \(UsageNumbers.full(t.cloudCalls)) \(t.cloudCalls == 1 ? "call" : "calls")")
            if t.estimatedCalls > 0 {
                Text("≈ counted from text length").font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                    .help("Models on this Mac report no token counts, so they are estimated at about four characters to a token.")
            }
        }
        .padding(.top, 2)
    }

    private func legendItem(_ mark: UsageWhereMark, _ text: String) -> some View {
        HStack(spacing: 5) {
            mark
            Text(text).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1).fixedSize()
        }
    }
}

/// Where a model runs: a teal laptop for this Mac, an amber cloud for a provider.
private struct UsageWhereMark: View {
    @Environment(\.apPalette) private var p
    var isLocal: Bool
    var provider: String

    var body: some View {
        let color = isLocal ? p.today : ConsentBox.warm
        Image(systemName: isLocal ? "laptopcomputer" : "cloud.fill")
            .font(.system(size: 9.5, weight: .semibold))
            .foregroundStyle(color)
            .frame(width: 20, height: 20)
            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(color.opacity(0.15)))
            .help(isLocal ? "Runs on this Mac. Nothing is sent, and it is free." : "Runs in the cloud: text is sent to \(provider.isEmpty ? "the provider" : provider).")
            .accessibilityLabel(Text(isLocal ? "On this Mac" : "Cloud"))
    }
}

// MARK: - By purpose

private struct UsagePurposeCard: View {
    @Environment(\.apPalette) private var p
    var usage: UsagePaneModel
    var tint: Color

    var body: some View {
        // The bar shows shares; the list also names what was used but cost nothing (sorting on this Mac, say).
        let used = usage.report.purposes.filter { $0.calls > 0 }
        let shares = used.filter { $0.fraction > 0 }
        if !used.isEmpty {
            GuidedCard {
                HStack(spacing: 8) {
                    GuidedHeading("By purpose", tint: tint)
                    InfoHover(text: usage.report.shareBasis == .cost
                              ? "What the models were used for in this range, as a share of estimated cost."
                              : "What the models were used for in this range, as a share of tokens (nothing here cost money).")
                    Spacer(minLength: 0)
                }
                GeometryReader { g in
                    let gaps = CGFloat(max(0, shares.count - 1)) * 2
                    HStack(spacing: 2) {
                        ForEach(shares) { s in
                            RoundedRectangle(cornerRadius: 3, style: .continuous).fill(color(s.purpose))
                                .frame(width: max(3, (g.size.width - gaps) * s.fraction))
                        }
                    }
                }
                .frame(height: 10)
                .clipShape(Capsule())
                .accessibilityHidden(true)
                FlowRow(spacing: 14) {
                    ForEach(used) { s in
                        HStack(spacing: 5) {
                            Circle().fill(color(s.purpose)).frame(width: 8, height: 8)
                            Text(s.purpose.title).font(.system(size: 12.5)).foregroundStyle(p.text)
                            Text(Self.share(s)).font(.system(size: 12.5, weight: .semibold)).monospacedDigit().foregroundStyle(p.ink)
                        }
                        .lineLimit(1).fixedSize()
                        .help("\(s.purpose.title): \(usage.money(s.micros)) · \(UsageNumbers.full(s.calls)) \(s.calls == 1 ? "call" : "calls") · \(UsageNumbers.compact(s.tokens)) tokens")
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(usage.report.purposeSentence))
            }
        }
    }

    /// "62%", "<1%", or the calls when the purpose had no share (it cost nothing while others did).
    static func share(_ s: UsagePurposeShare) -> String {
        if s.percent > 0 { return "\(s.percent)%" }
        if s.fraction > 0 { return "<1%" }
        return "\(UsageNumbers.compact(s.calls)) \(s.calls == 1 ? "call" : "calls")"
    }

    private func color(_ purpose: UsagePurpose) -> Color {
        switch purpose {
        case .summary: p.voice
        case .deepSummary: ChipHue.blue.color(p)
        case .triage: p.today
        case .reply: p.mail
        case .writeOut: ChipHue.coral.color(p)
        case .research: p.world
        case .task: ChipHue.green.color(p)
        case .tracker: ChipHue.sand.color(p)
        case .favouritesBrief: ChipHue.amber.color(p)
        case .briefOverview: p.voice.opacity(0.6)
        case .other: p.dim
        }
    }
}

// MARK: - Prices

private struct UsagePricesCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var usage: UsagePaneModel
    var tint: Color

    var body: some View {
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("Prices", tint: tint)
                InfoHover(text: "US dollars per million tokens, from each provider's published prices as read on \(UsagePane.day(PriceBook.bundled.asOf)). Set your own where a model has none or yours differs. Models on this Mac are free.")
                Spacer(minLength: 0)
            }
            ForEach(usage.priceLines) { line in
                if usage.editing == line.model { editor(line) } else { row(line) }
            }
        }
    }

    private func row(_ line: UsagePriceLine) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(line.model).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).truncationMode(.middle)
                    if line.isOwn { StatusPill(text: "Yours", color: tint).fixedSize() }
                }
                Text(Self.summary(line.price)).font(.system(size: 12)).foregroundStyle(line.price == nil ? ConsentBox.warm : p.faint)
                    .lineLimit(1)
                    .help("US dollars per million tokens.")
            }
            Spacer(minLength: 8)
            PillButton(line.price == nil ? "Set price" : "Edit", primary: line.price == nil ? tint : nil, compact: true,
                       help: "Set your own price for \(line.model), per million tokens.") { usage.startEditing(line.model) }
        }
    }

    private func editor(_ line: UsagePriceLine) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(line.model).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).truncationMode(.middle)
                InfoHover(text: "US dollars per million tokens. Leave Cached empty to charge cached tokens at the input price.")
            }
            HStack(alignment: .bottom, spacing: 8) {
                GuidedField(label: "Input", placeholder: "0.00", text: $usage.editInput, width: 84)
                GuidedField(label: "Output", placeholder: "0.00", text: $usage.editOutput, width: 84)
                GuidedField(label: "Cached", placeholder: "Same", text: $usage.editCached, width: 84)
                PillButton("Save", primary: tint, help: "Use this price for every call of this model.") { usage.savePrice() }
                    .opacity(usage.editedPrice == nil ? 0.45 : 1)
                    .disabled(usage.editedPrice == nil)
                    .padding(.bottom, 3)
                QuietButton(title: "Cancel") { usage.cancelEditing() }.padding(.bottom, 7)
                if line.isOwn {
                    QuietButton(title: line.hasPublished ? "Use published" : "Remove") { usage.clearPrice(line.model) }
                        .padding(.bottom, 7)
                        .help(line.hasPublished ? "Go back to the provider's published price." : "Remove your price; the cost reads “price unknown” again.")
                }
                Spacer(minLength: 0)
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card2))
    }

    static func summary(_ price: TokenPrice?) -> String {
        guard let price else { return "Price unknown" }
        func usd(_ v: Double) -> String { "$" + UsagePaneModel.plain(v) }
        var parts = ["In \(usd(price.input))", "Out \(usd(price.output))"]
        if price.cached != price.input { parts.append("Cached \(usd(price.cached))") }
        return parts.joined(separator: " · ")
    }
}

extension UsagePane {
    /// "2026-12-02" → "2 December 2026".
    static func day(_ iso: String) -> String {
        let parse = DateFormatter()
        parse.locale = Locale(identifier: "en_US_POSIX")
        parse.timeZone = TimeZone(identifier: "UTC")
        parse.dateFormat = "yyyy-MM-dd"
        guard let date = parse.date(from: iso) else { return iso }
        let out = DateFormatter()
        out.locale = Locale(identifier: "en_GB")
        out.timeZone = TimeZone(identifier: "UTC")
        out.dateFormat = "d MMMM yyyy"
        return out.string(from: date)
    }
}
