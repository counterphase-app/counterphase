// R2-D Settings panes: Out there (Agents is SettingsAgentsPane.swift), and the Compare / re-run card under Models → Compare.

import SwiftUI
import AppKit
import CounterphaseCore

// MARK: - Out there

struct SocialPane: View {
    @Bindable var model: SettingsModel
    var tint: Color

    /// R3-D: Out there is laid out as Sources (SettingsSourcesPanes.swift).
    var body: some View { OutThereSourcesPane(model: model, tint: tint) }
}

// MARK: - Compare / re-run

struct RerunCompareView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var session: CompareSession
    var tint: Color

    var body: some View {
        GuidedCard(tint: tint) {
            GuidedHeading("Re-run with another model", tint: tint)
            GuidedNote("Runs in shadow: nothing on screen changes. Then the answers side by side, differences only.")
            HStack(spacing: 8) {
                Text("Compare").font(.system(size: 13)).foregroundStyle(p.dim).fixedSize()
                ChipPicker(options: CompareKind.allCases.map { ($0, $0.title) }, selection: $session.kind, tint: tint)
            }
            HStack(spacing: 8) {
                Text("On").font(.system(size: 13)).foregroundStyle(p.dim).fixedSize()
                ChipPicker(options: scopes, selection: Binding(get: { session.scope }, set: { session.scope = $0; session.refreshCount() }), tint: tint)
            }
            HStack(alignment: .top, spacing: 8) {
                Text("With").font(.system(size: 13)).foregroundStyle(p.dim).fixedSize().padding(.top, 5)
                if session.options.isEmpty {
                    GuidedNote(session.kind == .summaries
                               ? "No other assistant model found: start a local server, or save a cloud key under Assistant model."
                               : "No other sorting model ready: download GLiNER or save a cloud key above.")
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 6, alignment: .leading)], alignment: .leading, spacing: 6) {
                        ForEach(session.options) { o in
                            ChipPicker(options: [(Optional(o), o.title)], selection: $session.option, tint: tint)
                        }
                    }
                }
            }
            if let line = session.consentLine {
                ConsentBox(statement: line, detail: "For this comparison only. Your settings do not change unless you choose Use for future mail.",
                           ticked: $session.consentTicked)
            }
            HStack(spacing: 10) {
                switch session.phase {
                case .running(let done, let total):
                    GuidedProgress(value: total == 0 ? nil : Double(done) / Double(total), tint: tint).frame(width: 160)
                    GuidedNote("\(done) of \(total)")
                    QuietButton(title: "Stop") { session.cancel() }
                default:
                    PrimaryButton(title: "Run", tint: tint, enabled: session.missing == nil) { session.run() }
                    if let m = session.missing { GuidedNote(m) }
                }
                if case .failed(let why) = session.phase { GuidedNote(why, color: p.overdue) }
                Spacer()
            }
            if let outcome = session.outcome { result(outcome) }
            if let n = session.notice { GuidedNote(n) }
        }
        .task {
            guard !staticRendering else { return }
            session.refreshCount()
            await session.loadOptions()
        }
    }

    private var scopes: [(CompareScope, String)] {
        var out: [(CompareScope, String)] = []
        if case .mail = session.scope { out.append((session.scope, "This mail")) }
        return out + [(.onScreen, CompareScope.onScreen.title), (.lastImportant, CompareScope.lastImportant.title)]
    }

    @ViewBuilder private func result(_ o: CompareOutcome) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(o.header).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                Spacer()
                QuietButton(title: session.showAll ? "Differences only" : "Show all \(o.rows.count)") { session.showAll.toggle() }
            }
            HStack(spacing: 14) {
                legend("A · \(session.names.a)", p.agents)
                legend("B · \(session.names.b)", tint)
            }
            if session.visibleRows.isEmpty { GuidedNote("No differences.") }
            ForEach(session.visibleRows) { row in CompareRowView(row: row, kind: o.kind, verdict: session.verdicts[row.id], tint: tint) { session.judge(row, pick: $0) } }
            HStack(spacing: 10) {
                PillButton("Use \(session.names.b) for future mail", primary: tint) { session.adopt() }
                GuidedNote("A separate choice: verdicts above only teach the evaluation.")
            }
        }
        .padding(.top, 4)
    }

    private func legend(_ text: String, _ c: Color) -> some View {
        HStack(spacing: 5) { Circle().fill(c).frame(width: 7, height: 7); Text(text).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1) }
    }
}

struct CompareRowView: View {
    @Environment(\.apPalette) private var p
    var row: CompareDiffRow
    var kind: CompareKind
    var verdict: String?
    var tint: Color
    var judge: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                SenderAvatar(row.mail.from, size: 22)
                Text(row.mail.from).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                Text(row.mail.subject).font(.system(size: 13)).foregroundStyle(p.dim).lineLimit(1)
                Spacer()
                if row.movement != 0 {
                    CategoryChip(row.movement > 0 ? "moved up" : "moved down", hue: row.movement > 0 ? .green : .coral)
                }
            }
            HStack(alignment: .top, spacing: 10) {
                side("A", row.mail.a, c: p.agents)
                side("B", row.b, c: tint)
            }
            HStack(spacing: 6) {
                PillButton(verdict == "a" ? "A better ✓" : "A better", primary: verdict == "a" ? p.agents : nil, compact: true) { judge("a") }
                PillButton(verdict == "b" ? "B better ✓" : "B better", primary: verdict == "b" ? tint : nil, compact: true) { judge("b") }
                Spacer()
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(p.line))
    }

    private func side(_ label: String, _ s: CompareSide, c: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(label).font(.system(size: 11.5, weight: .bold)).foregroundStyle(c)
                CategoryChip(Self.tierName(s.tier), hue: .grey)
                if let ms = s.ms { Text(String(format: "%.1f s", Double(ms) / 1000)).font(.system(size: 11.5)).foregroundStyle(p.faint) }
            }
            if kind == .summaries || !s.gist.isEmpty {
                Text(s.gist.isEmpty ? "No gist" : s.gist).font(.system(size: 13)).foregroundStyle(s.gist.isEmpty ? p.faint : p.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !s.why.isEmpty { Text(s.why).font(APType.why).foregroundStyle(p.voice).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(c.opacity(p.isDark ? 0.10 : 0.06)))
    }

    static func tierName(_ t: Tier) -> String {
        switch t {
        case .new: "New for you"
        case .recent: "Recent"
        case .earlier: "Earlier"
        case .held: "Held back"
        case .heldOld: "Older"
        }
    }
}
