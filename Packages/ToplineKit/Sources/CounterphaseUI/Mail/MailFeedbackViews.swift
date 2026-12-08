// R2-A views for quick feedback and Why here: thumbs on hover, the scope chips after `+`/`-`, and the popover.

import SwiftUI
import CounterphaseCore

/// What a row or card needs to offer feedback and the Why here popover.
@MainActor struct MailRowFeedback {
    var model: MailViewModel

    func why(_ item: MailItem) { model.showWhy(item) }
    func give(_ d: FeedbackDirection, _ item: MailItem) { model.giveFeedback(d, on: item) }

    func whyBinding(_ item: MailItem, reader: Bool = false) -> Binding<Bool> {
        let model = model
        return Binding(get: { model.whyItemID == item.id && model.whyInReader == reader },
                       set: { if !$0, model.whyItemID == item.id { model.closeWhy() } })
    }
}

/// Thumbs up ("Should be higher", or "Should have shown" in Held back) and down ("Should not be here"), filled once
/// marked. The same thumbs end the reader's action bar (`ActionBar`).
struct FeedbackThumbs: View {
    var item: MailItem
    var feedback: MailRowFeedback
    var compact = false

    var body: some View {
        if feedback.model.taught != nil {
            MailTeachIcon(item: item, model: feedback.model, compact: compact)      // thumbs left Mail on 4 December 2026
        } else {
            ThumbsPair(thumbs: Self.thumbs(item, model: feedback.model, keys: ("+", "−")), compact: compact)
        }
    }

    /// The thumbs for a mail without teaching (the fixture shell): labelled "Raise priority" and "Lower priority" for
    /// VoiceOver. With teaching on, Mail has the Show or Hold back pill instead (4 December 2026).
    @MainActor static func thumbs(_ item: MailItem, model: MailViewModel, keys: (String, String) = (ThumbsCopy.upKey, ThumbsCopy.downKey),
                                  reader: Bool = false) -> ActionThumbs {
        let held = model.isHeld(item)
        return ActionThumbs(marked: FeedbackMark.direction(item, prompt: model.feedbackPrompt),
                            upHelp: FeedbackCopy.title(.up, held: held), downHelp: FeedbackCopy.title(.down, held: held),
                            upKey: keys.0, downKey: keys.1) { [model] d in model.giveFeedback(d, on: item) }
    }
}

/// The callout opens Why here on a click. (The thumbs sit at the end of the card's action row.)
struct CalloutWhy: ViewModifier {
    var item: MailItem
    var feedback: MailRowFeedback?
    var showThumbs: Bool

    func body(content: Content) -> some View {
        if let feedback {
            content
                .contentShape(Rectangle())
                .onTapGesture { feedback.why(item) }
                .help(MailPresentation.whyHelp(item))
                .popover(isPresented: feedback.whyBinding(item), arrowEdge: .bottom) { WhyPopover(item: item, feedback: feedback) }
        } else {
            content
        }
    }
}

/// At most three plain-word signals, then the feedback buttons.
struct WhyPopover: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    var feedback: MailRowFeedback

    var body: some View {
        let held = feedback.model.isHeld(item)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 14, height: 14)
                Text(held ? "Why it was held back" : "Why it is here").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
            }
            VStack(alignment: .leading, spacing: 6) {
                ForEach(feedback.model.whySignals, id: \.self) { s in
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Circle().fill(p.voice).frame(width: 5, height: 5).alignmentGuide(.firstTextBaseline) { $0[.bottom] + 3 }
                        Text(s).font(.system(size: 13)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            KnowledgeWhyLines(item: item)          // the records behind it, with Pause, Undo and the silences
            Rectangle().fill(p.line).frame(height: 1)
            HStack(spacing: 6) {
                if feedback.model.taught != nil {
                    // The one teaching control (4 December 2026): Show on held-back mail, Hold back otherwise.
                    let v = MailTeachControls.verb(item, in: feedback.model)
                    PillButton(v.title, symbol: v.symbol, key: v.key, primary: v == .show ? p.voice : nil, help: v.help) {
                        let model = feedback.model
                        model.closeWhy()
                        model.teachMail(v, on: item)
                    }
                } else {
                    PillButton(FeedbackCopy.title(.up, held: held), key: "+", primary: p.voice) { feedback.give(.up, item) }
                    PillButton(FeedbackCopy.title(.down, held: held), key: "−") { feedback.give(.down, item) }
                }
            }
            TeachWhyButton(item: item)
        }
        .padding(14)
        .frame(width: item.knowledge.isEmpty ? 320 : 380, alignment: .leading)
        .background(p.card)
    }
}

/// After `+` or `-`: 1 just this · 2 this sender · 3 this kind. Disappears after 4 s, keeping "just this".
struct FeedbackScopeChips: View {
    @Environment(\.apPalette) private var p
    var prompt: MailViewModel.FeedbackPrompt
    var choose: (FeedbackScope) -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: prompt.direction == .up ? "hand.thumbsup.fill" : "hand.thumbsdown.fill")
                .font(.system(size: 11)).foregroundStyle(p.voice)
            Text(prompt.title + ":").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink)
            ForEach(Array(prompt.choices.enumerated()), id: \.element) { n, s in
                Button { choose(s) } label: {
                    HStack(spacing: 4) {
                        Text("\(n + 1)").font(APType.key).opacity(0.6)
                        Text(s.label).font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(s == prompt.scope ? p.ink : p.text)
                    .padding(.horizontal, 9).padding(.vertical, 3)
                    .background(Capsule().fill(s == prompt.scope ? p.voice.opacity(0.18) : p.card2))
                    .overlay(Capsule().strokeBorder(s == prompt.scope ? p.voice.opacity(0.5) : p.line))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
            SayWhyChip(prompt: prompt)            // opens Tell Counterphase on the same mail
            Spacer(minLength: 0)
            Text("⌘Z undoes").font(APType.key).foregroundStyle(p.faint)
        }
        .padding(.horizontal, 12).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Applies to: " + prompt.choices.enumerated().map { "\($0.offset + 1) \($0.element.label)" }.joined(separator: ", ")))
    }
}

/// "Say why…" after a thumb: the same box as Tell Counterphase, on the same mail and scope.
struct SayWhyChip: View {
    @Environment(\.apPalette) private var p
    @Environment(\.teach) private var teach
    var prompt: MailViewModel.FeedbackPrompt

    var body: some View {
        if let teach {
            Button { teach.begin(id: prompt.itemID, scope: TeachModel.scope(prompt.scope)) } label: {
                Text("Say why…").font(.system(size: 12, weight: .medium)).foregroundStyle(p.voice)
                    .padding(.horizontal, 9).padding(.vertical, 3)
                    .background(Capsule().fill(p.card2))
                    .overlay(Capsule().strokeBorder(p.voiceLine))
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help("Tell Counterphase in your own words what this mail should do")
        }
    }
}

/// Mail's one teaching control on a row (hover): the Show or Hold back pill as one small icon.
struct MailTeachIcon: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    var model: MailViewModel
    var compact = false

    var body: some View {
        let v = MailTeachControls.verb(item, in: model)
        Button { model.teachMail(v, on: item, reader: false) } label: {
            Image(systemName: v.symbol)
                .font(.system(size: compact ? 11.5 : 12.5, weight: .medium))
                .foregroundStyle(p.voice)
                .frame(width: compact ? 22 : 26, height: compact ? 20 : 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .apHelp(v.title + " (" + v.key + ") · " + v.help)
        .accessibilityLabel(Text(v.spoken))
    }
}

/// A Mail row's right-click menu: the same one teaching action as the hover icon and the reader's pill (Show on held
/// mail, Hold back otherwise), opening the "Which ones?" bar under the row. Nothing without teaching (fixtures).
struct MailTeachMenuItem: View {
    var item: MailItem
    var model: MailViewModel

    var body: some View {
        if model.taught != nil, item.inbox {
            let v = MailTeachControls.verb(item, in: model)
            Button { model.teachMail(v, on: item, reader: false) } label: { Label(v.title, systemImage: v.symbol) }
                .help(v.help)
                .accessibilityLabel(Text(v.spoken))
            Divider()
        }
    }
}
