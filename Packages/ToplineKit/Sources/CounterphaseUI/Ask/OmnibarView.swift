// The one bar at the top of a page (8 December 2026): Mail, Feeds, Agenda and the Reading list each had a Search box
// and a separate Ask box (or none). Now there is one. Typing filters or searches at once, on this Mac, exactly as the
// Search box did; ↑ and ↓ step through what it shows and ↩ opens the one stepped to. Otherwise ↩ (or the "Ask ↩"
// pill) hands the words to the page's Ask: a question, or a request such as "add a reminder…", "write to…", "reply
// to…", "forward…", "remember that…". Ask only ever opens the reply box, New message or the quick-add card.
// `Omnibar` (CounterphaseCore) decides what ↩ does; `OmnibarModel` holds the text and what the page supplies;
// `OmnibarField` is the shared Ask field with the pill, ⌘K and the clear button.
// 9 December 2026 (docs/proposals/2026-12-09-omnibar-actions-and-whimsy-fable.md, slice 1): the bar grows to five lines
// over the page instead of pushing it down, the filter lets go once the words read as a sentence, and several events
// and reminders said at once ("a brain-dump") show "Review ↩" and open the one review sheet. Esc steps back one rung
// at a time: dictation, then the text, then the answer or card, then the keyboard.

import SwiftUI
import Observation
import CounterphaseCore

@MainActor @Observable
public final class OmnibarModel {
    /// What is typed. Setting it filters the page at once (`onText`), unless Ask waits for an answer. Once the words
    /// read as a sentence (a line break, more than eight words, a request or a brain-dump: `Omnibar.filters`), the
    /// filter lets go: the page is told "" once and shows its normal list while the reader writes.
    public var text = "" {
        didSet {
            guard text != oldValue else { return }
            picked = false
            guard !muted else { return }
            if Omnibar.filters(text) {
                released = false
                onText?(text)
            } else if !released {
                released = true
                if let onRelease { onRelease() } else { onText?("") }
            }
        }
    }
    /// The filter let go of the page for the text now in the bar.
    public private(set) var released = false
    /// The reader stepped to a result with ↑ or ↓ since the text last changed: ↩ opens it.
    public private(set) var picked = false
    /// Bumped by ⌘F, ⌘K and "/": the field takes the keyboard.
    public private(set) var focusRequest = 0
    /// The field has the keyboard.
    public var focused = false { didSet { if focused != oldValue { onFocus?(focused) } } }

    /// Filters or searches the page for the text.
    @ObservationIgnored public var onText: (@MainActor (String) -> Void)?
    /// The words stopped filtering (`Omnibar.filters`): the page shows its normal list. Nil tells `onText` "".
    @ObservationIgnored public var onRelease: (@MainActor () -> Void)?
    /// How many results the text shows now.
    @ObservationIgnored public var resultCount: @MainActor () -> Int = { 0 }
    /// ↑ (−1) and ↓ (+1) through the results.
    @ObservationIgnored public var move: (@MainActor (Int) -> Void)?
    /// Opens the result stepped to (`picked`), or the first.
    @ObservationIgnored public var open: (@MainActor (_ picked: Bool) -> Void)?
    /// Hands the words to the page's Ask. The bar has already been emptied.
    @ObservationIgnored public var ask: (@MainActor (String) -> Void)?
    /// Ask asked something and waits for the answer: typing does not filter, and ↩ answers.
    @ObservationIgnored public var awaiting: @MainActor () -> Bool = { false }
    /// ✕ and Esc: the page ends its search.
    @ObservationIgnored public var onClear: (@MainActor () -> Void)?
    @ObservationIgnored public var onFocus: (@MainActor (Bool) -> Void)?
    @ObservationIgnored private var muted = false

    public init() {}

    /// What ↩ would do now.
    public var enter: Omnibar.Enter {
        Omnibar.enter(text: text, picked: picked, results: resultCount(), awaiting: awaiting())
    }

    /// Puts `text` in the bar without filtering again (the page changed its own search: a scope chip, Esc).
    public func set(_ text: String) {
        muted = true
        self.text = text
        muted = false
        released = false
    }

    public func focus() { focusRequest += 1 }

    /// ↑ or ↓ in the field. Returns whether there was anything to step through. Once the text has a line break, or
    /// the filter let go, the keys move the caret instead.
    @discardableResult public func step(_ delta: Int) -> Bool {
        guard !awaiting(), !released, !text.contains(where: \.isNewline), let move, resultCount() > 0 else { return false }
        move(delta)
        picked = true
        return true
    }

    /// ↩, or the pill.
    public func submit() {
        switch enter {
        case .openPicked: open?(true)
        case .openFirst: open?(false)
        case .ask:
            let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
            set("")
            ask?(q)
        case .nothing: break
        }
    }

    /// ✕ or Esc.
    public func clear() {
        set("")
        onClear?()
    }
}

/// The bar itself. `ask` is the page's Ask (its follow-up title, its working dots); nil for a page that only filters.
public struct OmnibarField: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: OmnibarModel
    var ask: AskModel?
    /// "Search or ask about your mail".
    var title: String
    var example: String?
    var tint: Color
    /// Something beside Ask is at work for the bar (the feed chat's answer).
    var working = false
    /// What Esc does in the empty field (dismiss the answer, fold the chat). Return whether it was used.
    var onEscape: (() -> Bool)?
    /// ✕ and Esc show, and end the search, while the field is empty (Mail's "Everything" under an empty search).
    var clearsWhenEmpty = false
    /// The quick-add card for "remind me to…" on a page that does not show Agenda's own (Mail, Feeds, Reading list).
    var quickAdd: QuickAddModel?
    @State private var cardShown = false

    public init(model: OmnibarModel, ask: AskModel? = nil, title: String, example: String? = nil, tint: Color, working: Bool = false,
                onEscape: (() -> Bool)? = nil, clearsWhenEmpty: Bool = false, quickAdd: QuickAddModel? = nil) {
        self.model = model; self.ask = ask; self.title = title; self.example = example; self.tint = tint; self.working = working
        self.onEscape = onEscape; self.clearsWhenEmpty = clearsWhenEmpty; self.quickAdd = quickAdd
    }

    public var body: some View {
        let awaiting = model.awaiting()
        AskInputField(
            text: $model.text,
            title: awaiting || ask?.previousTurn != nil ? (ask?.fieldTitle ?? title) : title,
            example: awaiting || ask?.previousTurn != nil ? nil : example,
            tint: tint,
            isWorking: working || ask?.isWorking == true || ask?.searchingX == true,
            helpText: OmnibarCopy.help,
            onSubmit: { model.submit() },
            onEscape: {
                if let ask, ask.hasResult { ask.clear(); return true }
                return onEscape?() ?? false
            },
            focusToken: model.focusRequest,
            onUndo: ask.map { ask in { ask.undoLast() } },
            omni: AskInputOmni(pill: pill, shortcut: "⌘K", onMove: { model.step($0) }, onClear: { model.clear() },
                               clearsWhenEmpty: clearsWhenEmpty, onFocus: { model.focused = $0 }),
            overlaysGrowth: true
        )
        .quickAddCard(quickAdd, isPresented: $cardShown)
        .onChange(of: ask?.quickAddRequest) { _, _ in if quickAdd != nil { cardShown = true } }
    }

    private var pill: AskInputOmni.Pill? {
        switch model.enter {
        case .openPicked, .openFirst: AskInputOmni.Pill(title: "Open", strong: false, help: OmnibarCopy.openHelp)
        case .ask:
            if !model.awaiting(), Omnibar.dump(model.text) != nil {
                AskInputOmni.Pill(title: "Review", strong: true, help: OmnibarCopy.reviewHelp)
            } else {
                AskInputOmni.Pill(title: model.awaiting() ? "Answer" : "Ask", strong: model.awaiting() || Omnibar.looksLikeAsk(model.text),
                                  help: OmnibarCopy.askHelp)
            }
        case .nothing: nil
        }
    }
}

enum OmnibarCopy {
    static let help = "Type to filter at once. ↑ ↓ step through what shows; ↩ opens it, or asks when you have not stepped to anything. ⇧↩ or ⌥↩ starts a new line; Esc steps back (⌘K)"
    static let reviewHelp = "Reads this into events and reminders for you to check. Nothing is added yet (↩)"
    static let askHelp = "Ask a question, or say what to do: add a reminder or an event, write, reply, forward, remember. Nothing is sent or saved without you (↩)"
    static let openHelp = "Open it (↩)"
}

extension View {
    /// Agenda's quick-add card in a popover on this view, for a request made where the card is not on screen. Closing
    /// it adds nothing: a card that was not confirmed is dropped, and an "Added" line goes with it.
    func quickAddCard(_ quick: QuickAddModel?, isPresented: Binding<Bool>) -> some View {
        popover(isPresented: Binding(get: { isPresented.wrappedValue && quick != nil }, set: { on in
            guard !on else { return }
            isPresented.wrappedValue = false
            guard let quick else { return }
            switch quick.phase {
            case .added: quick.dismissAdded()
            case .idle: break
            default: quick.cancel()
            }
        }), arrowEdge: .bottom) {
            if let quick {
                QuickAddBar(model: quick)
                    .padding(14)
                    .frame(width: 460)
            }
        }
    }
}

/// What the bar found, for a page with no result list of its own (Agenda): a few quiet rows under the bar, the one
/// stepped to tinted. A click opens one.
struct OmnibarMatchList: View {
    @Environment(\.apPalette) private var p
    var items: [AskItem]
    /// The row ↑ and ↓ stepped to.
    var picked: Int?
    var tint: Color
    var open: (AskItem) -> Void

    var body: some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 1) {
                ForEach(Array(items.enumerated()), id: \.element.id) { n, item in
                    Button { open(item) } label: {
                        HStack(spacing: 8) {
                            Text(item.title).font(APType.row).foregroundStyle(p.text).lineLimit(1)
                            if !item.detail.isEmpty {
                                Text(item.detail).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(n == picked ? tint.opacity(0.14) : .clear))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("Show \(item.title)")
                }
            }
            .padding(4)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line))
        }
    }
}
