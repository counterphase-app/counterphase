// The three row shapes of the Mail feed: a post for mail that matters (`richRow`), a compact row of one or two lines
// (`compactRow`) and a collapsible group line (`groupRow`).

import SwiftUI
import CounterphaseCore
import CounterphaseModels

/// Mail that matters, as a post: who sent it, what they sent, what Counterphase says, what you can do.
struct MailCardView: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var item: MailItem
    var selected: Bool
    var narrow: Bool
    var clock: MailClock
    /// R2-A: older mail folded into this card, and whether it is shown.
    var related: [MailItem] = []
    var relatedOpen = false
    var toggleRelated: () -> Void = {}
    var feedback: MailRowFeedback? = nil
    var act: (MailAction) -> Void
    var later: () -> Void
    /// The checkmark in the top corner (hover and selected): Archive or Delete per Settings → Mail. Nil: none.
    var dismiss: (() -> Void)? = nil
    var checkmark: MailCheckmark = .archive
    /// Moves the checkmark left of something else in the corner (a peeked card's fold button).
    var checkInset: CGFloat = 0
    /// R2-B: the chip, trust line and smart actions for this mail.
    var insight: MailInsight? = nil
    var smart: AnyView? = nil
    /// A model is summarising this mail now: the callout shows the quiet placeholder and the working dots.
    var summarising = false
    /// Opened in place from a compact row: the whole summary, even beside the reader.
    var fullSummary = false
    /// Discreet account indicator when more than one mail account is configured.
    var accountBadge: MailAccountInfo? = nil
    /// Lifted: Matters now. Standard: a row of another section opened in place.
    var level: RowLevel = .lifted

    var body: some View {
        let indent = narrow ? 0 : APLayout.cardIndent
        let waiting = item.summary.isEmpty && summarising
        ContentCard(selected: selected, level: level, edge: level == .lifted,
                    padding: level == .lifted ? ContentCard<EmptyView>.liftedPadding : ContentCard<EmptyView>.padding) {
            VStack(alignment: .leading, spacing: 0) {
                SenderLine(item: item, clock: clock, detail: nil, chip: insight?.chip, accountBadge: accountBadge,
                           attributionModel: feedback?.model)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.subject).font(level == .lifted ? APType.liftedSubject : APType.subject).foregroundStyle(p.ink).lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                    if item.summary.isEmpty, !item.snippet.isEmpty {
                        Text(item.snippet).font(APType.snippet).foregroundStyle(p.text).lineSpacing(6).lineLimit(3)
                    }
                }
                .padding(.top, 12)
                .padding(.leading, indent)
                if !item.summary.isEmpty || !item.why.isEmpty || smart != nil || waiting {
                    VoiceCallout(summary: waiting ? "Summarising on this Mac…" : item.summary, why: MailPresentation.displayWhy(item),
                                 pending: waiting, working: waiting, lineLimit: narrow && !fullSummary ? 3 : nil,
                                 trust: insight?.trust, smart: smart, soft: level != .lifted)
                        .modifier(CalloutWhy(item: item, feedback: feedback, showThumbs: hover || selected))
                        .padding(.top, 12)
                        .padding(.leading, indent)
                }
                if !related.isEmpty {
                    Button(action: toggleRelated) {
                        HStack(spacing: 6) {
                            Image(systemName: relatedOpen ? "chevron.down" : "chevron.right").font(.system(size: 9, weight: .semibold))
                            Text(MailThreads.updatesLabel(.init(lead: item, earlier: related), clock: clock))
                        }
                        .font(APType.meta).foregroundStyle(p.dim)
                        .padding(.horizontal, 9).padding(.vertical, 3)
                        .background(Capsule().fill(p.card2))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 10)
                    .padding(.leading, indent)
                    .help(relatedOpen ? "Hide the earlier updates" : "Show the earlier updates")
                    .accessibilityLabel(Text("\(related.count + 1) updates from \(item.from)"))
                }
                VStack(spacing: 0) {
                    Rectangle().fill(p.line).frame(height: 1)
                    HStack(spacing: 6) {
                        // Reply and the close-out (Archive or Move to Trash, per Settings → Mail), then Pinned and In
                        // Reading list while they are on. Everything else is one right-click away (7 December 2026).
                        MailQuickActions(item: item, model: feedback?.model, act: act, later: later, dismiss: dismiss)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.top, 10)
                }
                .padding(.top, 12)
                .padding(.leading, indent)
            }
        }
        .onHover { hover = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(item.unread ? "Unread. " : "")\(item.from): \(item.subject)"))
    }
}

/// Avatar, name with the unread dot, then chip · time · attachment.
struct SenderLine: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    var clock: MailClock
    /// The reader replaces the short time with the long date, account and flags.
    var detail: String?
    var showAddress = false
    /// R2-B: the chip when it differs from the rules' label ("service").
    var chip: String? = nil
    /// The reader: whether `item` sits under Held back on screen (`MailViewModel.isHeld`).
    var held = false
    /// The reader: the "held back" tag opens Why here.
    var why: (() -> Void)? = nil
    /// Discreet account indicator when more than one mail account is configured.
    var accountBadge: MailAccountInfo? = nil
    /// The reader: allows clicking the category chip to fix a wrong category for this sender or mail.
    var onChangeCategory: ((MailCategoryChoice?, CategoryOverrideScope) -> Void)? = nil
    /// False where the item's hand-over slot shows the request itself (the reader, the Brief's card).
    var showsRequest = true
    /// The reader: "Unusual instructions" when the detector flagged this mail, at the end of the meta line.
    var injection: InjectionAssessment? = nil
    @Environment(\.apStaticRendering) private var staticRendering
    /// The reader: the favourite star as a toggle. Elsewhere it shows only as a marker, when the sender is a favourite.
    var starToggle = false
    /// Mail's model, for the whose-mail chip (cards; the reader shows its own).
    var attributionModel: MailViewModel? = nil

    var body: some View {
        let label = chip ?? MailPresentation.categoryLabel(item)
        HStack(spacing: 11) {
            SenderAvatar(item.from)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 7) {
                    Text(item.from).font(APType.name).foregroundStyle(p.ink).lineLimit(1)
                    if showAddress, !item.addr.isEmpty, item.addr != item.from {
                        Text("<\(item.addr)>").font(APType.meta).foregroundStyle(p.faint).lineLimit(1)
                    }
                    FavouriteStar(item: item, toggle: starToggle)
                    if item.unread {
                        Circle().fill(p.mail).frame(width: 7, height: 7).accessibilityLabel("Unread")
                    }
                    if let accountBadge {
                        MailAccountBadgeView(account: accountBadge)
                    }
                    if detail != nil {
                        Spacer(minLength: 8)
                        Text(clock.long(item.ts)).font(APType.meta).foregroundStyle(p.dim).lineLimit(1).fixedSize()
                    }
                }
                HStack(spacing: 6) {
                    if detail != nil, held {
                        // The door to the reason: click for Why here (I).
                        Button { why?() } label: { CategoryChip("held back", hue: MailPresentation.chipHue(label)) }
                            .buttonStyle(.plain)
                            .disabled(why == nil)
                            .apHelp("Counterphase held this back. Click to see why (I)")
                            .accessibilityLabel(Text("Held back. Show why"))
                    } else if let onChangeCategory, !staticRendering {     // an image render draws a Menu as a placeholder
                        let current = MailCategoryChoice.current(for: item)
                        Menu {
                            Section("Always for \(item.from)") {
                                ForEach(MailCategoryChoice.allCases) { choice in
                                    Button {
                                        onChangeCategory(choice, .sender)
                                    } label: {
                                        if choice == current {
                                            Label(choice.title, systemImage: "checkmark")
                                        } else {
                                            Text(choice.title)
                                        }
                                    }
                                }
                            }
                            Menu("Just this mail") {
                                ForEach(MailCategoryChoice.allCases) { choice in
                                    Button(choice.title) { onChangeCategory(choice, .item) }
                                }
                            }
                            Divider()
                            Button("Reset to automatic") {
                                onChangeCategory(nil, .sender)
                                onChangeCategory(nil, .item)
                            }
                        } label: {
                            CategoryChip(label, hue: MailPresentation.chipHue(label))
                        }
                        .menuStyle(.borderlessButton)
                        .menuIndicator(.hidden)
                        .fixedSize()
                        .apHelp("Category: \(label). Click to change")
                        .accessibilityLabel(Text("Category \(label). Change category"))
                    } else {
                        CategoryChip(label, hue: MailPresentation.chipHue(label))
                    }
                    SuggestedTag(item)          // lifted by an interest (Knowledge/TeachViews.swift)
                    let metaText = detail ?? clock.short(item.ts)
                    if !metaText.isEmpty {
                        Text("·").foregroundStyle(p.faint)
                        Text(metaText).foregroundStyle(p.faint).lineLimit(1).truncationMode(.tail)
                    }
                    if let folder = MailPresentation.folderChip(item) {
                        Text("·").foregroundStyle(p.faint)
                        FolderChip(item: item, folder: folder)
                    }
                    if let attributionModel { AttributionChip(item: item, model: attributionModel) }
                    if detail == nil, !item.files.isEmpty {
                        Text("·").foregroundStyle(p.faint)
                        Label(item.files.count > 1 ? "\(item.files.count)" : (MailPresentation.fileTag(item.files) ?? ""),
                              systemImage: "paperclip")
                            .labelStyle(.titleAndIcon).fontWeight(.medium).foregroundStyle(p.dim).lineLimit(1).fixedSize()
                            .help(item.files.joined(separator: ", "))
                    }
                    // A request about this mail: "With Hermes" with dots, then "Hermes answered · View".
                    if showsRequest { AgentRequestChip(KnowledgeSubject.mailKey(item)) }
                    if let injection, injection.isFlagged { InjectionWarningBadge(assessment: injection) }
                }
                .font(APType.meta)
            }
            Spacer(minLength: 0)
        }
    }
}

/// A mail row's hover set, cut from the mail's command list (`MailCommands`): Reply and the configured close-out
/// (Archive, or Move to Trash with its own symbol), without key hints, then Pinned and In Reading list while they are
/// on. Command placement, 7 December 2026: what you would do without opening the mail; right-click has the rest.
struct MailQuickActions: View {
    var commands = ItemCommandEnvironment()
    var item: MailItem
    /// The mail's model: the list comes from it. Nil (previews): Reply and Archive only.
    var model: MailViewModel?
    var compact = false
    var act: (MailAction) -> Void
    var later: () -> Void
    /// The row's close-out (Settings → Mail: Archive or Delete), which also selects the row.
    var dismiss: (() -> Void)? = nil

    var body: some View {
        // No key hints on cards: the keys act on the selected mail, and the reader shows them. Hover still names them.
        let list = model.map { MailCommands.list(item, model: $0, services: commands.services, closeOut: $0.checkmark) }
        ActionBar(items: Self.pills(item, list: list, act: act, dismiss: dismiss), compact: compact, showKeys: false,
                  spacing: compact ? 4 : 6)
    }

    /// The hover set, then the markers that are on. The row's own closures replace the list's actions so the row is
    /// selected first, as a click on it would.
    static func pills(_ item: MailItem, list: ItemCommandList?, act: @escaping (MailAction) -> Void,
                      dismiss: (() -> Void)?) -> [PillSpec] {
        guard let list else {
            return [ActionCommand.reply.spec { act(.reply) }, ActionCommand.archive.spec { act(.archive) }]
        }
        var out: [PillSpec] = []
        for c in list.commands where c.places.contains(.hover) || c.marker {
            var spec = c.spec
            switch c.id {
            case "reply": spec.action = { act(.reply) }
            case "archive", "trash": if let dismiss { spec.action = dismiss } else { spec.action = { act(c.id == "trash" ? .delete : .archive) } }
            case "pin": spec.action = { act(.pin) }
            default: break
            }
            out.append(spec)
        }
        return out
    }
}

/// Pinned and In Reading list on a compact row while the pointer is elsewhere: quiet, filled marks (7 December 2026).
struct MailRowMarkers: View {
    @Environment(\.apPalette) private var p
    @Environment(\.readLater) private var readLater
    var item: MailItem
    var forwards: [MailForwardRecord] = []

    var body: some View {
        let saved = readLater?.isSaved(item) ?? false
        let forwarded = !forwards.isEmpty
        if item.pinned || saved || forwarded {
            HStack(spacing: 4) {
                if forwarded {
                    let who = forwards.map(\.recipientsLine).joined(separator: "; ")
                    Image(systemName: "arrowshape.turn.up.right.fill").font(.system(size: 10)).foregroundStyle(p.dim)
                        .apHelp("Forwarded to \(who)")
                        .accessibilityLabel(Text("Forwarded to \(who)"))
                }
                if item.pinned {
                    Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(p.mail)
                        .apHelp("Pinned: it stays in Still to do (P unpins)")
                        .accessibilityLabel(Text("Pinned"))
                }
                if saved {
                    Image(systemName: ReadingListCopy.savedSymbol).font(.system(size: 10)).foregroundStyle(ReadingListTab.tint(p))
                        .apHelp(ReadingListCopy.inListTitle)
                        .accessibilityLabel(Text(ReadingListCopy.inListTitle))
                }
            }
            .fixedSize()
        }
    }
}

/// The shape a row draws: its own card, or a slice of an opened group's card.
struct RowShape: Shape {
    enum Kind { case solo, groupTop, middle, last }
    var kind: Kind
    var radius: CGFloat = APRadius.group

    func path(in rect: CGRect) -> Path {
        let r = radius
        let radii: RectangleCornerRadii = switch kind {
        case .solo: .init(topLeading: r, bottomLeading: r, bottomTrailing: r, topTrailing: r)
        case .groupTop: .init(topLeading: r, bottomLeading: 0, bottomTrailing: 0, topTrailing: r)
        case .middle: .init()
        case .last: .init(topLeading: 0, bottomLeading: r, bottomTrailing: r, topTrailing: 0)
        }
        return UnevenRoundedRectangle(cornerRadii: radii, style: .continuous).path(in: rect)
    }
}

/// How high a row sits (7 December 2026). Lifted: what matters now (Mail's Matters now, Feeds' Favourites, the
/// Trending cards, the Brief's To process and Agents need you), a white card with a deeper warm shadow, a warm hairline
/// and, on most, an amber edge. Standard: everything else, a white card with a hairline and no shadow. Both keep their
/// colours; nothing is greyed out.
public enum RowLevel: Equatable, Sendable {
    case lifted, standard
}

extension View {
    /// Card background and border for the row's level, and the one selection style every list shares: the selection
    /// fill (drawn by the row), a 1.5 pt focus ring at 70% and a soft halo at 15%.
    /// - Parameters:
    ///   - edge: a lifted row's amber edge at the left.
    ///   - shadow: a standard row that still floats (the Agents page's cards): the soft light-mode shadow.
    func rowSurface(_ shape: RowShape, selected: Bool, palette p: APPalette, level: RowLevel = .standard,
                    edge: Bool = false, shadow: Bool = false) -> some View {
        modifier(RowSurface(shape: shape, selected: selected, palette: p, level: level, edge: edge, shadow: shadow))
    }
}

/// The selection ring and halo for a row that draws its own surface. `inset`: inside a block that clips (the halo
/// falls within the ring).
struct FocusRing<S: InsettableShape>: View {
    @Environment(\.apPalette) private var p
    var shape: S
    var inset = false

    var body: some View {
        ZStack {
            if inset {
                shape.inset(by: 1.5).strokeBorder(p.focus.opacity(0.15), lineWidth: 4)
                shape.strokeBorder(p.focus.opacity(0.7), lineWidth: 1.5)
            } else {
                shape.stroke(p.focus.opacity(0.15), lineWidth: 8)
                shape.stroke(p.focus.opacity(0.7), lineWidth: 1.5)
            }
        }
        .allowsHitTesting(false)
    }
}

struct RowSurface<S: Shape>: ViewModifier {
    var shape: S
    var selected: Bool
    var palette: APPalette
    var level: RowLevel
    var edge: Bool
    var shadow: Bool

    /// The edge sits this far in from the top and bottom, clear of the corners.
    static var edgeInset: CGFloat { 10 }

    func body(content: Content) -> some View {
        let p = palette
        let lifted = level == .lifted
        content
            .background {
                if lifted {
                    shape.fill(p.liftCard).apLiftShadow(p)
                } else if shadow {
                    shape.fill(p.card).apShadow(p)
                } else {
                    shape.fill(p.card)
                }
            }
            .overlay(alignment: .leading) {
                if lifted && edge {
                    Capsule().fill(p.liftEdge).frame(width: 3).padding(.vertical, Self.edgeInset).allowsHitTesting(false)
                }
            }
            .overlay(shape.stroke(selected ? p.focus.opacity(0.7) : lifted ? p.liftLine : p.line, lineWidth: selected ? 1.5 : 1)
                .allowsHitTesting(false))
            .background(shape.stroke(p.focus.opacity(selected ? 0.15 : 0), lineWidth: 8))
    }
}

/// A compact row. Line 1: small avatar, sender, subject, attachment, time. Line 2, when Counterphase has something to
/// say: the wave mark and the summary (or the violet why), up to two lines (one beside the reader), on a faint violet
/// tint, so the AI's words are visible without hovering (2 December 2026). No summary and no why: one line, as before.
/// R2-A: the row keeps its height when selected or hovered; thumbs and the quick actions show on hover only when
/// there is room. Space or the chevron opens the row in place as a card (`MailViewModel.peekID`).
struct CompactRowView: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var item: MailItem
    var showWhy: Bool
    var shape: RowShape.Kind
    var selected: Bool
    var narrow: Bool
    var clock: MailClock
    var related: [MailItem] = []
    var feedback: MailRowFeedback? = nil
    /// A model is summarising this mail now: line 2 shows the quiet placeholder and the working dots.
    var summarising = false
    var act: (MailAction) -> Void
    var later: () -> Void
    /// Opens the row in place (the chevron at the end of line 2). Nil: no chevron.
    var peek: (() -> Void)? = nil
    /// The checkmark in the time's place (hover and selected): Archive or Delete per Settings → Mail. Nil: none.
    var dismiss: (() -> Void)? = nil
    var checkmark: MailCheckmark = .archive
    /// Discreet account indicator when more than one mail account is configured.
    var accountBadge: MailAccountInfo? = nil
    /// Lifted: Matters now beside the reader (a larger subject, a little more room, the amber edge).
    var level: RowLevel = .standard

    private var lifted: Bool { level == .lifted }

    /// A one-line row's height; a row with a second line grows to fit it.
    static func height(_ shape: RowShape.Kind) -> CGFloat { shape == .solo ? 46 : 42 }
    /// Line 2 under line 1: the avatar's width and the row's spacing.
    static let lineTwoIndent: CGFloat = 24 + 10

    /// What line 2 shows, or nil for a one-line row.
    enum Second: Equatable {
        case summary(String)
        case why(String)
        case working
    }

    static func second(for item: MailItem, showWhy: Bool, summarising: Bool) -> Second? {
        let line = MailPresentation.aiLine(for: item, showWhy: showWhy)
        if !line.text.isEmpty, !line.isWhy { return .summary(line.text) }
        if summarising { return .working }
        return line.text.isEmpty ? nil : .why(line.text)
    }

    var body: some View {
        let second = Self.second(for: item, showWhy: showWhy, summarising: summarising)
        VStack(alignment: .leading, spacing: 4) {
            firstLine
                .frame(height: second == nil ? nil : 26)
            if let second { secondLine(second).padding(.leading, Self.lineTwoIndent) }
        }
        .padding(.horizontal, shape == .solo ? (lifted ? 15 : 14) : 16)
        .padding(.vertical, second == nil ? 0 : (lifted ? 9.5 : 8))
        .frame(height: second == nil ? Self.height(shape) : nil)
        .frame(minHeight: Self.height(shape))
        .background(RowShape(kind: shape).fill(selected ? p.selection : .clear))
        .rowSurface(RowShape(kind: shape), selected: selected, palette: p, level: level, edge: lifted)
        .popover(isPresented: feedback?.whyBinding(item) ?? .constant(false), arrowEdge: .bottom) {
            if let feedback { WhyPopover(item: item, feedback: feedback) }
        }
        .onHover { hover = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(accessibilityText(second)))
    }

    private var firstLine: some View {
        let thread = related.isEmpty ? nil : MailThreads.participants([item] + related)
        return HStack(spacing: 10) {
            SenderAvatar(item.from, size: 24)
            HStack(spacing: 5) {
                Text(thread.map { $0.count > 1 ? $0.joined(separator: ", ") : item.from } ?? item.from)
                    .font(APType.row)
                    .foregroundStyle(item.unread ? p.ink : p.text)
                    .lineLimit(1)
                    .truncationMode(.tail)
                FavouriteStar(item: item)          // a favourite's quiet marker
                if !related.isEmpty {
                    Text("\(related.count + 1)").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                        .padding(.horizontal, 6).padding(.vertical, 1).background(Capsule().fill(p.card2)).fixedSize()
                        .accessibilityLabel(Text("\(related.count + 1) messages"))
                }
                if let accountBadge {
                    MailAccountBadgeView(account: accountBadge)
                }
            }
            .frame(width: narrow ? 118 : 176, alignment: .leading)
            Text(item.subject)
                .font(lifted ? APType.liftedRow : APType.row)
                .foregroundStyle(item.unread || lifted ? p.ink : p.text)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if hover, !narrow {
                MailQuickActions(item: item, model: feedback?.model, compact: true, act: act, later: later, dismiss: dismiss).fixedSize()
            } else {
                MailRowMarkers(item: item, forwards: feedback?.model.forwards(for: item.id) ?? [])
            }
            AgentRequestChip(KnowledgeSubject.mailKey(item), compact: true)     // "With Hermes" with dots
            if !item.files.isEmpty {
                Image(systemName: "paperclip").font(.system(size: 11)).foregroundStyle(p.faint)
                    .help(item.files.count == 1 ? item.files[0] : "\(item.files.count) attachments")
                    .accessibilityLabel(Text("\(item.files.count) attachments"))
            }
            SuggestedTag(item)                  // lifted by an interest (Knowledge/TeachViews.swift)
            if let model = feedback?.model { AttributionChip(item: item, model: model) }
            // The folder it came from, in both layouts (beside the reader too): quiet, capped, the server's name on hover.
            if let folder = MailPresentation.folderChip(item) {
                FolderChip(item: item, folder: folder, compact: true)
                    .frame(maxWidth: narrow ? 84 : 140, alignment: .trailing)
            }
            // Dim, not faint: AA on every card, lifted or not (the mock-up's row time).
            let time = Text(item.later.map { "until " + clock.short($0) } ?? clock.short(item.ts))
                .font(APType.time)
                .foregroundStyle(p.dim)
                .lineLimit(1)
                .fixedSize()
            time        // the close-out is in the hover set now, with its own symbol (no separate checkmark)
        }
    }

    /// The wave mark, then what Counterphase says. A tap on the words opens Why here, as the old inline gist did.
    private func secondLine(_ second: Second) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            WaveMark(bars: p.voice, slash: p.voice, cut: false)
                .frame(width: 12, height: 12)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1.5 }
            Group {
                switch second {
                case .summary(let text):
                    Text(text).font(APType.rowVoice).foregroundStyle(p.text)
                case .why(let text):
                    Text(text).font(APType.whyInline).foregroundStyle(p.voice)
                case .working:
                    HStack(spacing: 7) {
                        Text("Summarising on this Mac…").font(APType.rowVoice.italic()).foregroundStyle(p.dim)
                        WorkingDots()
                    }
                }
            }
            .lineSpacing(2)
            .lineLimit(narrow ? 1 : 2)
            .truncationMode(.tail)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { feedback?.why(item) }
            .help(MailPresentation.whyHelp(item))
            if let peek {
                Button(action: peek) {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(p.voice)
                        .frame(width: 18, height: 16)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .opacity(hover || selected ? 1 : 0)
                .allowsHitTesting(hover || selected)
                .help("Show the whole summary here (Space)")
                .accessibilityLabel(Text("Show the whole summary"))
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(lifted ? p.voiceBackground : p.voiceSoft))
    }

    private func accessibilityText(_ second: Second?) -> String {
        let head = "\(item.unread ? "Unread. " : "")\(item.from): \(item.subject)"
        switch second {
        case .summary(let t), .why(let t): return head + ". Counterphase says: " + t
        case .working: return head + ". Summarising"
        case nil: return head
        }
    }
}

/// One collapsible line: coloured dot, label, count or summary, the first senders, caret.
struct GroupRowView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    var group: MailGroup
    var selected: Bool
    /// Held back groups only: Archive all and Hide in the `…` menu (on hover or selection), the context menu and the
    /// confirmation popover (HeldBulkViews.swift).
    var bulk: GroupBulkActions? = nil
    /// Held back: how many of its mail are new since you last looked ("· 3 new", faint).
    var newCount = 0
    /// Held back's groups join into one block (MailTab): this line's place in it. Nil: its own card.
    var shape: RowShape.Kind? = nil

    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(group.hue.color(p)).frame(width: 9, height: 9)
            HStack(spacing: 7) {
                Text(group.label).font(APType.groupLabel).foregroundStyle(p.ink)
                if group.fresh { Circle().fill(p.mail).frame(width: 6, height: 6) }
            }
            .fixedSize()

            if group.showsCount {
                Text("\(group.items.count)")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .padding(.horizontal, 8).padding(.vertical, 1)
                    .background(Capsule().fill(p.card2))
            }
            if newCount > 0 {
                Text("· \(newCount) new").font(APType.peek).foregroundStyle(p.faint).fixedSize()
            }
            Text(group.open ? "" : group.peek)
                .font(APType.peek)
                .foregroundStyle(p.faint)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let bulk, !staticRendering {
                // Kept in the layout and faded, so the row never shifts when the menu appears; the short frame keeps the
                // row as tall as the other group lines (the pill draws past it).
                PillOverflowButton(pills: bulk.pills, compact: true)
                    .frame(height: 14)
                    .opacity(hover || selected || bulk.confirming != nil ? 1 : 0)
                    .allowsHitTesting(hover || selected)
            }
            Image(systemName: group.open ? "chevron.down" : "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(p.faint)
        }
        .padding(.vertical, 11)
        .padding(.horizontal, 16)
        .contentShape(Rectangle())
        .background(RowShape(kind: shape ?? (group.open ? .groupTop : .solo)).fill(selected ? p.selection : .clear))
        .rowSurface(RowShape(kind: shape ?? (group.open ? .groupTop : .solo)), selected: selected, palette: p)
        .onHover { hover = $0 }
        .help(MailPresentation.groupHelp(group.cat) ?? "")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(group.label), \(group.items.count) \(group.items.count == 1 ? "message" : "messages")"
                                 + (newCount > 0 ? ", \(newCount) new" : "")))
        .accessibilityValue(Text(group.open ? "Expanded" : "Collapsed"))
        .accessibilityAddTraits(.isButton)
        .modifier(GroupBulkAttachments(bulk: bulk))
    }
}

/// "in Receipts": where a filed mail came from. Mail in the inbox has none. Hover: who filed it and the server's name.
struct FolderChip: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    var folder: String
    var compact = false

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "folder").font(.system(size: compact ? 9 : 10))
            Text(compact ? String(folder.dropFirst(3)) : folder).lineLimit(1).truncationMode(.middle)
        }
        .font(compact ? APType.time : APType.meta)
        .foregroundStyle(p.faint)
        .help(MailPresentation.folderHelp(item))
        .accessibilityLabel(Text(folder))
    }
}
