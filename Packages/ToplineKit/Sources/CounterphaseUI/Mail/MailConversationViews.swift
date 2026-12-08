// The reader's extras: the attachments strip (icon, name, size; Quick Look, Open and Save only on a click), an
// invitation as an event card, and the conversation (earlier messages as one line each, click to expand, quoted text
// and signatures folded). Everything comes from the message as stored on this Mac; nothing is fetched or opened on its own.

import SwiftUI
import CounterphaseCore
import CounterphaseMail
#if os(macOS)
import AppKit
import QuickLook
#endif

// MARK: - Attachments

struct AttachmentStrip: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    var model: MailViewModel
    var attachments: [MailAttachment]
    @State private var preview: URL?
    @State private var note: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "paperclip").font(.system(size: 11, weight: .semibold))
                Text(attachments.count == 1 ? "1 attachment" : "\(attachments.count) attachments")
                if let note { Text("· " + note).foregroundStyle(p.faint).lineLimit(1) }
            }
            .font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
            FlowRow(spacing: 8) {
                ForEach(attachments) { a in AttachmentTile(attachment: a) { act($0, a) } }
            }
        }
        #if os(macOS)
        .quickLookPreview($preview)
        #endif
    }

    enum Act { case preview, open, save }

    private func act(_ what: Act, _ a: MailAttachment) {
        #if os(macOS)
        guard a.complete, let data = model.attachmentData(item, a) else {
            note = "\(a.name) was too large to keep on this Mac; open the mail in Mail"
            return
        }
        switch what {
        case .preview:
            preview = AttachmentFiles.temporary(data, name: a.name, msgID: item.id, index: a.index)
        case .open:
            if let url = AttachmentFiles.temporary(data, name: a.name, msgID: item.id, index: a.index) {
                note = NSWorkspace.shared.open(url) ? nil : "Could not open \(a.name)"
            }
        case .save:
            let panel = NSSavePanel()
            panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            panel.nameFieldStringValue = AttachmentFormat.safeFileName(a.name)
            panel.canCreateDirectories = true
            guard panel.runModal() == .OK, let url = panel.url else { return }
            do {
                try data.write(to: url, options: .atomic)
                note = "Saved \(url.lastPathComponent)"
            } catch {
                note = "Could not save \(a.name)"
            }
        }
        #endif
    }
}

/// Where attachments go for Quick Look and Open: this app's own temporary folder, one subfolder per message part.
enum AttachmentFiles {
    static func temporary(_ data: Data, name: String, msgID: Int64, index: Int) -> URL? {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-attachments/\(msgID)-\(index)", isDirectory: true)
        let url = dir.appendingPathComponent(AttachmentFormat.safeFileName(name))
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }
}

struct AttachmentTile: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var attachment: MailAttachment
    var act: (AttachmentStrip.Act) -> Void

    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: AttachmentFormat.symbol(name: attachment.name, type: attachment.type))
                .font(.system(size: 15)).foregroundStyle(p.mail)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.mail.opacity(0.12)))
            VStack(alignment: .leading, spacing: 1) {
                Text(attachment.name).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink)
                    .lineLimit(1).truncationMode(.middle)
                Text(attachment.complete ? (attachment.size > 0 ? AttachmentFormat.size(attachment.size) : "Attached")
                                         : "Not kept on this Mac")
                    .font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
            }
            .frame(maxWidth: 170, alignment: .leading)
            if hover, attachment.complete {
                HStack(spacing: 2) {
                    iconButton("eye", "Quick Look") { act(.preview) }
                    iconButton("arrow.up.forward.app", "Open") { act(.open) }
                    iconButton("arrow.down.circle", "Save to Downloads…") { act(.save) }
                }
            }
        }
        .padding(.leading, 6).padding(.trailing, 10).padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(hover ? p.faint : p.line))
        .contentShape(RoundedRectangle(cornerRadius: 10))
        .onTapGesture { act(.preview) }
        .onHover { hover = $0 }
        .contextMenu {
            Button("Quick Look") { act(.preview) }
            Button("Open") { act(.open) }
            Button("Save to Downloads…") { act(.save) }
        }
        .help(attachment.complete ? "Click for Quick Look" : "Too large to keep on this Mac; open the mail in Mail")
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(attachment.name), \(AttachmentFormat.size(attachment.size))"))
        .accessibilityAction(named: "Quick Look") { act(.preview) }
        .accessibilityAction(named: "Save to Downloads") { act(.save) }
    }

    private func iconButton(_ symbol: String, _ help: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 12)).foregroundStyle(p.dim).frame(width: 22, height: 22).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
    }
}

// MARK: - Invitation

struct InviteCard: View {
    @Environment(\.apPalette) private var p
    var invite: CalendarInvite
    var clock: MailClock
    /// "Add to Calendar", only when an invitation writer exists (the smart action).
    var add: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 0) {
                Text(InviteText.month(invite.start, clock)).font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
                    .frame(maxWidth: .infinity).padding(.vertical, 2).background(p.today)
                Text(InviteText.day(invite.start, clock)).font(.system(size: 18, weight: .semibold)).foregroundStyle(p.ink)
                    .frame(maxWidth: .infinity).padding(.vertical, 3)
            }
            .frame(width: 44)
            .background(p.card)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
            VStack(alignment: .leading, spacing: 3) {
                Text(invite.method == "CANCEL" ? "Cancelled: " + invite.title : invite.title)
                    .font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(2)
                Label(InviteText.when(invite, clock), systemImage: "clock").font(.system(size: 12.5)).foregroundStyle(p.text)
                    .lineLimit(1)
                if !invite.location.isEmpty {
                    Label(invite.location, systemImage: "mappin.and.ellipse").font(.system(size: 12.5)).foregroundStyle(p.dim)
                        .lineLimit(1).truncationMode(.middle)
                }
            }
            Spacer(minLength: 8)
            if let add, invite.method != "CANCEL" {
                PillButton("Add to Calendar", icon: .today, primary: p.today, action: add)
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.today.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.today.opacity(0.3)))
        .accessibilityElement(children: .contain)
    }
}

enum InviteText {
    static func formatter(_ format: String, _ clock: MailClock) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = clock.calendar
        f.timeZone = clock.calendar.timeZone
        f.dateFormat = format
        return f
    }
    static func month(_ d: Date, _ c: MailClock) -> String { formatter("MMM", c).string(from: d).uppercased() }
    static func day(_ d: Date, _ c: MailClock) -> String { formatter("d", c).string(from: d) }

    /// "Thursday 4 December · 14:00–15:00", "Thursday 4 December · all day".
    static func when(_ i: CalendarInvite, _ c: MailClock) -> String {
        let day = formatter("EEEE d MMMM", c).string(from: i.start)
        if i.allDay { return day + " · all day" }
        let t = formatter("HH:mm", c)
        guard let end = i.end else { return day + " · " + t.string(from: i.start) }
        let sameDay = c.calendar.isDate(i.start, inSameDayAs: end)
        return day + " · " + t.string(from: i.start) + "–" + (sameDay ? t.string(from: end) : formatter("d MMM HH:mm", c).string(from: end))
    }
}

// MARK: - Conversation

/// All messages of a conversation, oldest first, inside one cohesive card. Other turns collapse to one line each
/// (click to expand, quotes folded); the currently selected message renders inline in its chronological position with
/// the same sender header style so the thread reads as one continuous conversation.
struct ConversationList: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var current: MailItem
    var others: [MailItem]
    var model: MailViewModel
    var currentBody: AnyView? = nil
    @State private var expanded: Set<Int64> = []
    @State private var showMiddle = false
    static let maxScrolledHeight: CGFloat = 340

    /// Kept for compatibility with tests that verify the thread height clamp math.
    static func scrolledHeight(rows: CGFloat) -> CGFloat {
        rows > 0 ? min(rows.rounded(.up), maxScrolledHeight) : maxScrolledHeight
    }

    /// Every message in the conversation, ordered oldest first.
    static func orderedTurns(current: MailItem, others: [MailItem]) -> [MailItem] {
        ([current] + others).sorted { $0.ts != $1.ts ? $0.ts < $1.ts : $0.id < $1.id }
    }

    /// Long threads (> 7 turns) fold earlier middle turns until expanded, always keeping the first turn, the current
    /// message, and the latest two turns visible.
    private var visibleTurns: (head: [MailItem], hiddenCount: Int, tail: [MailItem]) {
        let all = Self.orderedTurns(current: current, others: others)
        guard !showMiddle, all.count > 7 else { return (all, 0, []) }
        let currentIndex = all.firstIndex(where: { $0.id == current.id }) ?? (all.count - 1)
        let tailStart = min(currentIndex, all.count - 2)
        if tailStart <= 1 { return (all, 0, []) }
        return (Array(all.prefix(1)), tailStart - 1, Array(all[tailStart...]))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 11, weight: .semibold))
                Text(MailThreads.participantsLine([current] + others) ?? "\(others.count + 1) messages")
                Spacer(minLength: 8)
                Button(expanded.count == others.count ? "Collapse all" : "Expand all") {
                    if expanded.count == others.count {
                        expanded = []
                    } else {
                        showMiddle = true
                        expanded = Set(others.map(\.id))
                    }
                }
                .buttonStyle(.plain).foregroundStyle(p.mail)
            }
            .font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
            // The outer MailReaderView owns scrolling, so long chains scroll naturally without a trapped inner box.
            rows
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .onAppear { autoExpandLatestSentReply() }
        .onChange(of: current.id) {
            showMiddle = false
            autoExpandLatestSentReply()
        }
        .onChange(of: others.map(\.id)) { _, _ in
            if let myReply = others.last(where: { $0.mine && $0.ts >= current.ts }) {
                expanded.insert(myReply.id)
            }
        }
    }

    /// When reopening a mail you replied to, show your sent reply expanded right away.
    private func autoExpandLatestSentReply() {
        if let myReply = others.last(where: { $0.mine && $0.ts >= current.ts }) {
            expanded = [myReply.id]
        } else {
            expanded = []
        }
    }

    private var rows: some View {
        let split = visibleTurns
        return VStack(spacing: 0) {
            ForEach(split.head) { it in
                turnRow(it)
                if it.id != split.head.last?.id || split.hiddenCount > 0 || !split.tail.isEmpty {
                    Rectangle().fill(p.line).frame(height: 1)
                }
            }
            if split.hiddenCount > 0 {
                Button { showMiddle = true } label: {
                    HStack(spacing: 6) {
                        Text("\(split.hiddenCount) earlier messages").font(.system(size: 12, weight: .medium)).foregroundStyle(p.mail)
                        Spacer()
                    }
                    .padding(.horizontal, 12).padding(.vertical, 7)
                    .background(p.card2.opacity(0.4))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Rectangle().fill(p.line).frame(height: 1)
            }
            ForEach(split.tail) { it in
                turnRow(it)
                if it.id != split.tail.last?.id { Rectangle().fill(p.line).frame(height: 1) }
            }
        }
    }

    @ViewBuilder
    private func turnRow(_ it: MailItem) -> some View {
        if it.id == current.id {
            currentTurnRow(it)
        } else {
            ConversationMessageRow(item: it, model: model, expanded: expanded.contains(it.id)) {
                if expanded.contains(it.id) { expanded.remove(it.id) } else { expanded.insert(it.id) }
            }
        }
    }

    /// The currently selected message rendered inside the same card with the same header language as other turns.
    private func currentTurnRow(_ it: MailItem) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 9) {
                if it.mine {
                    ZStack {
                        Circle().fill(p.mail.opacity(0.18)).frame(width: 22, height: 22)
                        Image(systemName: "paperplane.fill").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.mail)
                    }
                    Text("You")
                        .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.mail).lineLimit(1).fixedSize()
                } else {
                    SenderAvatar(it.from, size: 22)
                    Text(it.from).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).fixedSize()
                }
                Spacer(minLength: 8)
                if !it.files.isEmpty { Image(systemName: "paperclip").font(.system(size: 10)).foregroundStyle(p.faint) }
                Text(model.clock.short(it.ts)).font(APType.time).foregroundStyle(p.faint).fixedSize()
            }
            .frame(height: 24)
            .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 4)
            .background(it.mine ? p.mail.opacity(0.06) : p.card)
            if let currentBody {
                currentBody
            }
        }
    }
}

struct ConversationMessageRow: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    var model: MailViewModel
    var expanded: Bool
    var toggle: () -> Void
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var showQuote = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button(action: toggle) {
                HStack(spacing: 9) {
                    if item.mine {
                        ZStack {
                            Circle().fill(p.mail.opacity(0.18)).frame(width: 22, height: 22)
                            Image(systemName: "paperplane.fill").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.mail)
                        }
                        Text(expanded ? "You replied" : "You")
                            .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.mail).lineLimit(1).fixedSize()
                    } else {
                        SenderAvatar(item.from, size: 22)
                        Text(item.from).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).fixedSize()
                        if item.replied {
                            Image(systemName: "arrowshape.turn.up.left.fill").font(.system(size: 9)).foregroundStyle(p.faint)
                                .help("You replied")
                        }
                    }
                    Text(expanded ? "" : MailConversationText.oneLine(item, text: nil))
                        .font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if !item.files.isEmpty { Image(systemName: "paperclip").font(.system(size: 10)).foregroundStyle(p.faint) }
                    Text(model.clock.short(item.ts)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
                .frame(height: 24)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("\(item.mine ? "You" : item.from), \(model.clock.short(item.ts))"))
            .accessibilityValue(Text(expanded ? "Expanded" : "Collapsed"))
            if expanded {
                let split = QuoteStripper.split(model.conversationMessageText(for: item) ?? item.snippet)
                if !split.body.isEmpty {
                    Text(split.body)
                        .font(.system(size: 13)).foregroundStyle(p.text).lineSpacing(3)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 31)
                }
                if let state = model.conversationTextState(for: item) {
                    ConversationTextStatus(state: state).padding(.leading, 31)
                }
                if split.hasFolded {
                    Button { showQuote.toggle() } label: {
                        Text("•••").font(.system(size: 10, weight: .bold)).tracking(1).foregroundStyle(p.dim)
                            .padding(.horizontal, 7).padding(.vertical, 1)
                            .background(Capsule().fill(p.card2)).overlay(Capsule().strokeBorder(p.line))
                    }
                    .buttonStyle(.plain)
                    .padding(.leading, 31)
                    .help(showQuote ? "Hide quoted text" : "Show quoted text")
                    if showQuote {
                        Text([split.signature, split.quote].filter { !$0.isEmpty }.joined(separator: "\n\n"))
                            .font(.system(size: 12.5)).foregroundStyle(p.dim).lineSpacing(3).textSelection(.enabled)
                            .padding(.leading, 10)
                            .overlay(alignment: .leading) { Rectangle().fill(p.line).frame(width: 2) }
                            .padding(.leading, 31)
                    }
                }
                if !item.mine {
                    HStack(spacing: 6) {
                        PillButton("Open", icon: .open, compact: true) { model.open(item) }
                        if item.inbox { PillButton("Reply", icon: .reply, compact: true) { model.startReply(item) } }
                    }
                    .padding(.leading, 31)
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(item.mine ? p.mail.opacity(expanded ? 0.08 : 0.05) : (expanded ? p.card2.opacity(0.6) : .clear))
        // An expanded turn with no text on this Mac (your replies in Sent, older archived mail) reads it now.
        .task(id: expanded) {
            guard expanded, !staticRendering else { return }
            await model.loadConversationTextIfNeeded(item)
        }
    }
}

/// A quiet line under an expanded turn while its text is read from the mailbox, or why it cannot be shown.
struct ConversationTextStatus: View {
    @Environment(\.apPalette) private var p
    var state: MailViewModel.ConversationTextState

    var body: some View {
        switch state {
        case .loading:
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text("Loading this message…")
            }
            .font(.system(size: 12)).foregroundStyle(p.faint)
            .accessibilityElement(children: .combine)
        case .unavailable(let reason):
            Text(reason).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
        case .text:
            EmptyView()
        }
    }
}

enum MailConversationText {
    /// A collapsed message's line: its gist, else the first words of what it says (quote stripped), else the snippet.
    static func oneLine(_ item: MailItem, text: String?) -> String {
        let gist = item.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        if !gist.isEmpty { return gist }
        let body = text.map { QuoteStripper.split($0).body } ?? item.snippet
        return body.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}
