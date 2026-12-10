// "Your writing style" on the knowledge page (Settings → You → What Counterphase knows): the card learned from replies
// the owner sent, one per language, with "Learnt from N replies", Edit, Reset and History; Stop learning; and "Learn
// from my Sent mail". Editing makes the card the owner's: learning then only adds after it. One hover line says what
// stays on this Mac and what goes to the assistant model. No consent boxes: learning is on by default.

import SwiftUI
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

extension KnownPageModel {
    var styles: StyleStore { StyleStore(store.db) }
    var learner: ReplyStyleLearner { ReplyStyleLearner(store: store) }

    func reloadStyle() {
        styleCards = ((try? styles.cardRecords()) ?? []).sorted { $0.created < $1.created }
        styleSettings = learner.settings
        styleSamples = (try? styles.counts()) ?? [:]
        routeIsLocal = ((try? ModelRouteSetting.load(from: store)) ?? nil)?.route.isLocal ?? false
    }

    /// "Learn from my Sent mail" as it applies now (the default follows the assistant model).
    public var learnsFromSent: Bool { styleSettings.learnsFromSent(routeIsLocal: routeIsLocal) }

    public func editStyle(_ language: String, text: String) {
        let batch = try? learner.edit(language: language, text: text, now: stamp)
        done(batch ?? nil, "Saved. It is yours now: Counterphase only adds what it notices after it.")
    }

    public func resetStyle(_ language: String) {
        let batch = try? learner.reset(language: language, now: stamp)
        done(batch ?? nil, "Reset. Counterphase starts learning again from the replies you send.")
    }

    public func setLearning(_ on: Bool) {
        var s = styleSettings
        s.learning = on
        saveStyle(s, on ? "Learning again from the replies you send." : "Stopped. Nothing new is learnt; the card still shapes drafts until you reset it.")
    }

    public func setLearnsFromSent(_ on: Bool) {
        var s = styleSettings
        s.fromSent = on
        saveStyle(s, on ? "Counterphase reads your newest sent mail, on this Mac." : "Sent mail is no longer read.")
    }

    private func saveStyle(_ s: ReplyStyleSettings, _ line: String) {
        try? learner.save(s)
        RuntimeStore.updateSentStylePolicy(store)
        notice = line
        reloadStyle()
    }
}

struct KnownStyleSection: View {
    @Environment(\.apPalette) private var p
    var model: KnownPageModel
    var tint: Color

    static let privacy = "Samples of your replies stay on this Mac. Your assistant model reads up to 24 trimmed replies, addresses removed, to write this card; each draft then gets only the card and up to two past replies to that person."

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text("Your writing style").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.dim)
                InfoHover(text: Self.privacy)
                Spacer(minLength: 0)
            }
            if model.styleCards.isEmpty {
                GuidedNote(model.styleSettings.learning
                           ? "Nothing yet. Counterphase learns after a few replies you send."
                           : "Learning is stopped.")
            } else {
                ForEach(model.styleCards) { r in KnownStyleRow(record: r, model: model, tint: tint) }
            }
            HStack(spacing: 10) {
                PillButton(model.styleSettings.learning ? "Stop learning" : "Resume learning", compact: true) {
                    model.setLearning(!model.styleSettings.learning)
                }
                .fixedSize()
                .help(model.styleSettings.learning ? "Nothing new is captured or learnt; the card stays until you reset it"
                                                   : "Learn again from the replies you send")
                Spacer(minLength: 0)
                Text("Learn from my Sent mail").font(.system(size: 12.5)).foregroundStyle(model.styleSettings.learning ? p.text : p.faint)
                GuidedSwitch("Learn from my Sent mail", on: Binding(get: { model.learnsFromSent }, set: { model.setLearnsFromSent($0) }))
                    .disabled(!model.styleSettings.learning)
            }
            .help("Reads your newest 200 sent messages, your own words only, on this Mac. On by default only when your assistant model runs on this Mac")
        }
    }
}

private struct KnownStyleRow: View {
    @Environment(\.apPalette) private var p
    var record: KnowledgeRecord
    var model: KnownPageModel
    var tint: Color
    @State private var editing = false
    @State private var text = ""

    var body: some View {
        let style = record.style ?? StyleBody(language: "en")
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(StyleLanguage.name(style.language)).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Spacer(minLength: 0)
                if record.state == .paused { CategoryChip("paused", hue: .grey) }
                CategoryChip(style.userOwned ? "yours" : "learnt", hue: style.userOwned ? .violet : .teal)
            }
            if editing {
                TextField("How you write", text: $text, axis: .vertical).lineLimit(3...10).textFieldStyle(.roundedBorder)
                HStack(spacing: 6) {
                    PillButton("Save", primary: tint, compact: true) { model.editStyle(style.language, text: text); editing = false }.fixedSize()
                    PillButton("Cancel", compact: true) { editing = false }.fixedSize()
                }
            } else {
                Text(style.text.isEmpty ? "Learning…" : style.text).font(.system(size: 13)).foregroundStyle(p.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                if style.greeting != nil || style.closing != nil {
                    Text(frameLine(style)).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                        .help("Used around drafts unless you set a greeting or closing in Settings → Mail → How you write")
                }
                if !style.contacts.isEmpty {
                    Text(style.contacts.map(\.note).joined(separator: " · ")).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(2)
                        .help(style.contacts.map { $0.address + ": " + $0.note }.joined(separator: "\n"))
                }
                Text(meta(style)).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                HStack(spacing: 6) {
                    PillButton("Edit", compact: true) { text = style.text; editing = true }.fixedSize()
                        .help("Your words from then on; learning only adds after them")
                    PillButton("Reset", compact: true) { model.resetStyle(style.language) }.fixedSize()
                        .help("Forgets this card and the replies it was learnt from")
                    PillButton(model.history[record.id] == nil ? "History" : "Hide history", compact: true) {
                        if model.history[record.id] == nil { model.loadHistory(record.id) } else { model.hideHistory(record.id) }
                    }
                    .fixedSize()
                    Spacer(minLength: 0)
                }
            }
            if let revs = model.history[record.id] {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(revs) { r in
                        HStack(spacing: 8) {
                            Text(KnownPageModel.day(r.ts)).font(.system(size: 11.5)).foregroundStyle(p.faint).frame(width: 86, alignment: .leading)
                            Text(KnownRowText.action(r)).font(.system(size: 12)).foregroundStyle(p.text).lineLimit(1)
                            Spacer(minLength: 0)
                            if r.action != "undo" { QuietButton(title: "Undo") { model.undo(r.batch) }.font(.system(size: 12)) }
                        }
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(10)
        .background(shape.fill(p.card2))
    }

    private func frameLine(_ s: StyleBody) -> String {
        [s.greeting.map { "Greets with “\($0)”" }, s.closing.map { "signs off “\($0)”" }].compactMap { $0 }.joined(separator: ", ")
    }

    private func meta(_ s: StyleBody) -> String {
        var parts = ["Learnt from \(s.learnedFrom) \(s.learnedFrom == 1 ? "reply" : "replies")"]
        if s.distilledAt > 0 { parts.append("updated " + KnownPageModel.day(s.distilledAt)) }
        if s.userOwned { parts.append("edited by you") }
        return parts.joined(separator: " · ")
    }
}
