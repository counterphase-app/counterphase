// The reader: sender, subject, what Counterphase says, what you can do, then the message itself.

import SwiftUI
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels

/// Who a mail went to: To and Cc as the header gives them, the owner's own addresses as "me", plus the configured
/// account address the message arrived at when known. Received mail never carries Bcc (that is the point of Bcc), so
/// there is nothing to show for it.
public struct MailRecipients: Sendable, Hashable {
    public var to: [String]
    public var cc: [String]
    /// The configured account address the mail arrived at, e.g. "alex@example.com".
    public var accountAddress: String?

    public init(to: [String], cc: [String], accountAddress: String? = nil) {
        self.to = to
        self.cc = cc
        self.accountAddress = Self.clean(accountAddress)
    }

    private static func clean(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    /// Combines stored header recipients with the receiving account's address when known.
    public static func display(_ recipients: MailRecipients?, accountAddress: String?) -> MailRecipients? {
        let addr = Self.clean(recipients?.accountAddress) ?? Self.clean(accountAddress)
        if var r = recipients {
            r.accountAddress = addr
            return r
        }
        guard let addr else { return nil }
        return MailRecipients(to: [], cc: [], accountAddress: addr)
    }

    /// "To me at alex@example.com, sam@example.com · Cc pat@example.com"; nil when the header names nobody and no
    /// account address is known.
    public var line: String? {
        let addr = Self.clean(accountAddress)
        let alreadyNamed = addr.map { a in
            let lower = a.lowercased()
            return to.contains { $0.lowercased() == lower } || cc.contains { $0.lowercased() == lower }
        } ?? false
        var qualifiedMe = false
        func format(_ list: [String]) -> String {
            list.map { entry in
                if entry == "me", let addr, !qualifiedMe {
                    qualifiedMe = true
                    return "me at \(addr)"
                }
                return entry
            }.joined(separator: ", ")
        }
        var parts: [String] = []
        if !to.isEmpty { parts.append("To " + format(to)) }
        if !cc.isEmpty { parts.append("Cc " + format(cc)) }
        if let addr, !qualifiedMe, !alreadyNamed {
            parts.append("Received at \(addr)")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// The hover: one address per line.
    public var full: String {
        let addr = Self.clean(accountAddress)
        let alreadyNamed = addr.map { a in
            let lower = a.lowercased()
            return to.contains { $0.lowercased() == lower } || cc.contains { $0.lowercased() == lower }
        } ?? false
        var qualifiedMe = false
        func format(_ list: [String]) -> [String] {
            list.map { entry in
                if entry == "me", let addr, !qualifiedMe {
                    qualifiedMe = true
                    return "me (\(addr))"
                }
                return entry
            }
        }
        var sections: [String] = []
        if !to.isEmpty { sections.append((["To:"] + format(to)).joined(separator: "\n")) }
        if !cc.isEmpty { sections.append((["Cc:"] + format(cc)).joined(separator: "\n")) }
        if let addr, !qualifiedMe, !alreadyNamed {
            sections.append("Account:\n\(addr)")
        }
        return sections.joined(separator: "\n")
    }

    /// From the stored header's space-separated addresses; `own` (lower-case) become "me", listed first.
    public static func from(to: String?, cc: String?, own: Set<String>, accountAddress: String? = nil) -> MailRecipients {
        func names(_ s: String?) -> [String] {
            var seen = Set<String>(), out: [String] = []
            for a in (s ?? "").split(whereSeparator: { $0 == " " || $0 == "," }).map({ $0.lowercased() }) where !a.isEmpty && seen.insert(a).inserted {
                out.append(own.contains(a) ? "me" : a)
            }
            if let i = out.firstIndex(of: "me"), i > 0 { out.insert(out.remove(at: i), at: 0) }
            return out
        }
        return MailRecipients(to: names(to), cc: names(cc), accountAddress: accountAddress)
    }
}

struct MailReaderView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.colorScheme) private var scheme
    @Environment(\.apDarkStyle) private var darkStyle
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.openFocusReader) private var openFocusReader
    @Environment(\.knowledgeActions) private var knowledge
    @Environment(\.agentRequests) private var requests
    @Environment(\.taskApps) private var taskApps
    @Environment(\.mailReaderShowsClose) private var showsClose      // MailSplitView.swift
    @Environment(\.teach) private var teach
    @Environment(\.readLater) private var readLater
    @Environment(\.favouriteSender) private var favouriteSender
    @Environment(\.recordSecurityAudit) private var recordAudit
    @Environment(\.itemAsk) private var itemAsk
    @Environment(\.inlineDateQuickAdd) private var dateQuickAdd
    var commands = ItemCommandEnvironment()
    var item: MailItem
    var model: MailViewModel
    var darkStore: ReaderDarkModeStore = .shared
    @State private var injection: InjectionAssessment?
    @State private var bodyHeight: CGFloat = 240

    private struct ConversationKey: Hashable {
        let itemID: Int64
        let revision: Int
    }

    private var darkItemKey: String { "mail:\(item.id)" }
    private var readerDark: Bool { darkStore.isDark(for: darkItemKey, systemIsDark: scheme == .dark) }
    private var showingWebPage: Bool { model.webPage?.itemID == item.id && !staticRendering }

    private var detail: String {
        var parts: [String] = []
        if !item.account.isEmpty { parts.append(item.account) }
        if !item.inbox { parts.append("not in the inbox") }
        if item.unread { parts.append("unread") }
        if item.pinned { parts.append("pinned") }
        if item.replied { parts.append("replied") }
        if !model.forwards(for: item.id).isEmpty { parts.append("forwarded") }
        return parts.joined(separator: " · ")
    }

    private func summary(for conversation: [MailItem]) -> (text: String, pending: Bool, working: Bool) {
        // Several messages: what each person said, in order, from each message's gist.
        if let thread = MailThreads.conversationSummary(conversation) { return (thread, false, false) }
        if !item.summary.isEmpty { return (item.summary, false, false) }
        if item.summarised { return ("No summary passed the fact check; read the message below.", true, false) }
        if model.textless.contains(item.id), !model.summarising.contains(item.id) { return (MailViewModel.textlessLine, true, false) }
        // Nothing yet: a model is at work (dots), or the line says why none is coming (SummaryWait, NeedsAHand.swift).
        let preparing = model.assistantPreparing
        let wait = SummaryWait.line(summarising: model.summarising.contains(item.id), preparing: preparing,
                                    onDeviceComing: !preparing || model.onDeviceComing(), note: model.summaryNote)
        return (wait.text, true, wait.working)
    }

    private var why: String {
        if !item.why.isEmpty { return MailPresentation.displayWhy(item) }
        if item.lane == .worthReading && !model.isHeld(item) { return "Worth reading" }
        return item.matters ? "" : "Held back · " + MailPresentation.groupLabel(item.category.rawValue).lowercased()
    }

    var body: some View {
        let attachments = item.files.isEmpty ? [] : model.attachments(item)
        let invite = model.invitation(item)
        let conversationKey = ConversationKey(itemID: item.id, revision: model.conversationRevision)
        // Keep the previous loaded thread visible during a store refresh of the same mail.
        let conversation = model.conversation(of: item)
        let summary = summary(for: conversation)
        let others = conversation.filter { $0.id != item.id }
        let isComposing = model.compose?.itemID == item.id
            && requests?.composing != KnowledgeSubject.mailKey(item)
            && itemAsk?.isOpen(KnowledgeSubject.mailKey(item)) != true
        // An image render runs no task: it checks the body itself, so screenshots show the badge as the app does.
        let shownInjection = injection ?? (staticRendering ? InjectionDetector.inspect(text: model.body(item) ?? "", html: model.body(item),
                                                                                  subject: item.subject) : nil)
        Group {
            if showingWebPage, let page = model.webPage, page.itemID == item.id {
                VStack(alignment: .leading, spacing: 0) {
                    readerHeader(shownInjection: shownInjection)
                    Rectangle().fill(p.line).frame(height: 1)
                    ReaderWebPane(url: page.url, backTitle: "Back to mail", tint: p.mail,
                                  itemKey: "mail:\(item.id):web:\(page.url.absoluteString)", darkStore: darkStore,
                                  back: { model.closeWebPage() },
                                  openInBrowser: { url in
                                      model.status = model.openExternally(url) ? "Opened \(ReaderLinks.host(url)) in your browser" : "Could not open the link"
                                  })
                }
            } else if staticRendering {
                readerContent(attachments: attachments, invite: invite, summary: summary,
                              others: others, isComposing: isComposing, shownInjection: shownInjection)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        readerContent(attachments: attachments, invite: invite, summary: summary,
                                      others: others, isComposing: isComposing, shownInjection: shownInjection)
                    }
                    .onChange(of: model.compose?.itemID) { _, id in
                        if id == item.id {
                            itemAsk?.close(KnowledgeSubject.mailKey(item))
                            DispatchQueue.main.async {
                                withAnimation(.easeOut(duration: 0.2)) {
                                    proxy.scrollTo("reply-compose", anchor: .bottom)
                                }
                            }
                        }
                    }
                    .onAppear {
                        if model.compose?.itemID == item.id {
                            DispatchQueue.main.async {
                                proxy.scrollTo("reply-compose", anchor: .bottom)
                            }
                        }
                    }
                }
            }
        }
        .background(p.background)
        // The translation popover hangs off a background anchor, not the reader: wrapping the whole reader made every
        // width change during a resize lay it out through the presentation host (≈ 8 ms a step, ListDetailSplitTests).
        .background { Color.clear.modifier(OnDeviceTranslation(model: model, itemID: item.id)) }
        .onChange(of: item.id) { _, _ in
            bodyHeight = 240
        }
        .task(id: conversationKey) {
            guard !staticRendering else { return }
            await model.refreshReaderConversation(itemID: conversationKey.itemID, revision: conversationKey.revision)
        }
        .task(id: "\(item.id):\(model.body(item)?.count ?? 0)") {
            guard !staticRendering else { return }
            let body = model.body(item)
            let subject = item.subject
            let assessment = await InjectionDetector.inspectAsync(text: body ?? "", html: body, subject: subject)
            guard !Task.isCancelled else { return }
            injection = assessment
            if assessment.isFlagged {
                recordAudit(SecurityAuditEntry(
                    ts: Timestamp(Date().timeIntervalSince1970),
                    source: .mail,
                    score: assessment.score,
                    signals: assessment.signals,
                    action: .flagged,
                    target: "mail:reader"
                ))
            }
        }
    }

    private func readerHeader(shownInjection: InjectionAssessment?) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 12) {
                SenderLine(item: item, clock: model.clock, detail: detail, showAddress: true, chip: model.insights[item.id]?.chip,
                           held: model.isHeld(item), why: { model.showWhy(item, inReader: true) },
                           onChangeCategory: { choice, scope in model.setCategory(choice, scope: scope, for: item) },
                           showsRequest: false, injection: shownInjection, starToggle: true)
                if model.attributionLabel(item) != nil { AttributionChip(item: item, model: model) }
                let accountInfo = model.accounts.info(for: item.account)
                let recipients = MailRecipients.display(model.recipients(item), accountAddress: accountInfo?.address)
                if let r = recipients, let line = r.line {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let badge = model.accounts.badge(for: item.account) {
                            MailAccountBadgeView(account: badge)
                                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                        }
                        Text(line).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2).truncationMode(.tail)
                            .textSelection(.enabled)
                            .apHelp(r.full)
                    }
                }
                Text(item.subject).font(APType.readerSubject).foregroundStyle(p.ink).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                HandedOverChip(KnowledgeSubject.mail(item).key, showsRequest: false)   // "Handed to Claude Code · 14:05"; a request shows in the slot below
                if let full = model.fullArticle(for: item) { fullArticlePill(full) }
            }
            let showDarkToggle = !(model.body(item) ?? "").isEmpty && !showingWebPage
            if showDarkToggle || showsClose {
                HStack(spacing: 6) {
                    if showDarkToggle {
                        ReaderDarkToggle(store: darkStore, itemKey: darkItemKey)
                    }
                    if showsClose {
                        ReaderCloseButton { model.closeReader() }
                    }
                }
                .padding(.top, 6)
            }
        }
        .padding(EdgeInsets(top: 18, leading: 26, bottom: 6, trailing: 16))
    }

    @ViewBuilder
    private func readerContent(attachments: [MailAttachment], invite: CalendarInvite?,
                               summary: (text: String, pending: Bool, working: Bool),
                               others: [MailItem], isComposing: Bool,
                               shownInjection: InjectionAssessment?) -> some View {
        let forwards = model.forwards(for: item.id)
        let hasThread = !others.isEmpty
        // Don't show a "Summarising…" spinner while the user is composing a reply or viewing their own Sent mail.
        let showCallout = !(summary.pending && (isComposing || item.mine))
        VStack(alignment: .leading, spacing: 0) {
            readerHeader(shownInjection: shownInjection)

            if let note = model.departedNote {
                DepartedNote(text: note)
                    .padding(EdgeInsets(top: 2, leading: 26, bottom: 4, trailing: 26))
            }

            // One bar under the header in every reader (command placement, 7 December 2026): it no longer moves when a
            // summary arrives or Ask opens.
            actions
                .padding(EdgeInsets(top: 8, leading: 26, bottom: 4, trailing: 26))

            if showCallout || (!isComposing && item.mine) || invite != nil || !attachments.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    if showCallout {
                        VoiceCallout(summary: summary.text, why: why, pending: summary.pending, working: summary.working, trust: model.insights[item.id]?.trust,
                                     smart: SmartActionRow.accessory(item, model: model),
                                     // Ask about this mail (A): the line at the callout's foot grows into the chat (Ask/ItemAskLine.swift).
                                     footer: ItemAskLine.footer(.mail(item), center: itemAsk))
                            // Why here for the open mail (I, or the "held back" tag), with Show or Hold back.
                            .popover(isPresented: MailRowFeedback(model: model).whyBinding(item, reader: true), arrowEdge: .bottom) {
                                WhyPopover(item: item, feedback: MailRowFeedback(model: model))
                            }
                    } else if !isComposing {
                        ItemAskLine(.mail(item), standalone: true)
                    }
                    if let invite {
                        InviteCard(invite: invite, clock: model.clock, add: addToCalendar)
                    }
                    if !attachments.isEmpty {
                        AttachmentStrip(item: item, model: model, attachments: attachments.filter { !(invite != nil && $0.isCalendar) })
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(EdgeInsets(top: 8, leading: 26, bottom: 14, trailing: 26))
            }

            if !forwards.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(forwards) { rec in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: "arrowshape.turn.up.right.fill")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(p.mail)
                            Text("Forwarded to \(rec.recipientsLine)")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                            if let note = rec.note, !note.isEmpty {
                                Text("· \(note)")
                                    .font(.system(size: 12))
                                    .foregroundStyle(p.dim)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 6)
                            Text(model.clock.short(Timestamp(rec.at.timeIntervalSince1970)))
                                .font(.system(size: 11))
                                .foregroundStyle(p.faint)
                                .fixedSize()
                        }
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(p.mail.opacity(p.isDark ? 0.14 : 0.07)))
                        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(p.mail.opacity(0.2)))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(EdgeInsets(top: 0, leading: 26, bottom: 14, trailing: 26))
            }
            // Hand to agent, in place: the composer, then where the request stands, then the answer (Agents/Dispatch/
            // HandoverSlotViews.swift). Nothing until ⇧A or the pill.
            HandoverSlot(.mail(item), insets: EdgeInsets(top: 0, leading: 26, bottom: 14, trailing: 26))

            if hasThread {
                // Unified chronological conversation: all turns (including the current message) share the same card design.
                ConversationList(current: item, others: others, model: model,
                                 currentBody: AnyView(message(inThread: true)))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(EdgeInsets(top: 0, leading: 26, bottom: isComposing ? 14 : 28, trailing: 26))

                if isComposing, let compose = model.compose {
                    ReplyComposeView(model: model, compose: compose)
                        .safeLinks(.appBuilt)
                        .id("reply-compose")
                        .padding(EdgeInsets(top: 0, leading: 26, bottom: 28, trailing: 26))
                } else if !staticRendering {
                    bottomReplyBar
                        .padding(EdgeInsets(top: 0, leading: 26, bottom: 28, trailing: 26))
                }
            } else {
                // One box at a time: a reply folds away while a hand-over is written or Ask is open (its draft is kept and
                // comes back).
                if isComposing, let compose = model.compose {
                    ReplyComposeView(model: model, compose: compose)
                        .safeLinks(.appBuilt)
                        .id("reply-compose")
                        .padding(EdgeInsets(top: 0, leading: 26, bottom: 16, trailing: 26))
                }
                Rectangle().fill(p.line).frame(height: 1)

                message(inThread: false)
                    .padding(.bottom, isComposing ? 24 : 12)

                if !isComposing, !staticRendering {
                    bottomReplyBar
                        .padding(EdgeInsets(top: 4, leading: 26, bottom: 28, trailing: 26))
                }
            }
        }
    }

    /// Quiet Reply / Reply all / Forward strip below the message or thread so you never have to scroll back up to answer.
    @ViewBuilder private var bottomReplyBar: some View {
        let canReply = model.canReply(item)
        let canReplyAll = canReply && (model.replyContext(item)?.canReplyAll ?? false)
        if canReply || !item.subject.isEmpty {
            HStack(spacing: 8) {
                if canReply {
                    PillButton("Reply", icon: .reply, key: "R", compact: true, help: "Reply to this message (R)") {
                        model.startReply(item)
                    }
                }
                if canReplyAll {
                    PillButton("Reply all", symbol: "arrowshape.turn.up.left.2", key: "⇧R", compact: true,
                               help: "Reply to everyone (⇧R)") {
                        model.startReply(item, all: true)
                    }
                }
                PillButton("Forward", symbol: "arrowshape.turn.up.right", key: "⇧F", compact: true,
                           help: "Forward this message (⇧F)") {
                    model.startForward(item)
                }
                Spacer(minLength: 0)
            }
        }
    }

    /// A newsletter cut short: its whole article, here (or in the browser, as Settings → Reading says). While the page
    /// shows, the pill takes you back to the mail.
    private func fullArticlePill(_ full: FullArticleLink) -> some View {
        let showing = model.webPage?.itemID == item.id && model.webPage?.fullArticle == true
        return HStack(spacing: 8) {
            if showing {
                PillButton("Back to mail", symbol: "xmark", key: "⎋", primary: p.mail,
                           help: "Close the article and go back to the mail (Esc)") { model.closeWebPage() }
                    .fixedSize()
            } else {
                PillButton("Full article", symbol: "doc.richtext", primary: p.world,
                           help: "This mail gives only the start. Read the whole article from \(full.host)\(full.tracked ? " (through the sender's tracking link)" : "")") {
                    model.openFullArticle(item)
                }
                .fixedSize()
            }
            Text("This mail is cut short · \(full.host)").font(APType.meta).foregroundStyle(p.faint).lineLimit(1)
        }
    }

    /// The invitation's "Add to Calendar" goes through the smart action (consent, write log), when it is offered.
    private var addToCalendar: (() -> Void)? {
        let actions = model.insights[item.id]?.actions
        let add = ([actions?.primary].compactMap { $0 } + (actions?.overflow ?? [])).first { $0.kind == .addToCalendar }
        guard let add else { return nil }
        return { model.smart(add, on: item) }
    }

    /// The reader's action bar, cut from the mail's command list (`MailCommands`): lead · finish · defer · keep, `…`,
    /// then at most three named Counterphase verbs and the wave "more" menu, and Show or Hold back at the right end.
    /// When the pane is narrow it folds before it shrinks (`ActionBarFit`); Reply and Show / Hold back always stay.
    /// `…` also holds the other direction (Always show… / Always hold back…), Tell Counterphase… and What you've taught.
    private var actions: some View {
        let list = MailCommands.list(item, model: model, services: commands.services)
        let center = model.taught
        let item = item, model = model
        let teaching = item.inbox && center != nil
        let pill = teaching ? MailTeachControls.pill(item, in: model, palette: p) { v in model.teachMail(v, on: item, reader: true) } : nil
        let menu = teaching ? MailTeachControls.menu(item, in: model, act: { v in model.teachMail(v, on: item, reader: true) },
                                                     tell: teach.map { t in { t.begin(item) } },
                                                     taught: { center?.showRule(nil) }) : []
        let bar = list.bar
        return VStack(alignment: .leading, spacing: 6) {
            ActionBar(items: bar.items, counterphase: bar.counterphase,
                      thumbs: item.inbox && center == nil ? FeedbackThumbs.thumbs(item, model: model, reader: true) : nil, teach: pill,
                      counterphaseMore: bar.counterphaseMore, itemPriority: bar.itemPriority, extraSections: bar.extraSections + [menu],
                      foldCounterphase: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            FeedbackBarSlot(anchor: MailViewModel.barAnchor(item.id, reader: true))
        }
    }

    #if os(macOS)
    /// Dates ahead in the body are quiet links; a click offers Add to Calendar and Add to Reminders, prefilled with the
    /// subject (InlineDatePopover.swift).
    private var inlineDates: MessageBodyView.InlineDates {
        let source = InlineDateSource.mail(subject: item.subject, from: item.from.isEmpty ? item.addr : item.from,
                                           sent: item.ts > 0 ? Date(timeIntervalSince1970: TimeInterval(item.ts)) : nil)
        let palette = p, quickAdd = dateQuickAdd
        return MessageBodyView.InlineDates(sent: source.sent) { link in
            InlineDatePopover.show(link, source: source, palette: palette, quickAdd: quickAdd?.model())
        }
    }
    #endif

    @ViewBuilder private func message(inThread: Bool) -> some View {
        let html = model.body(item)
        let dark = readerDark
        VStack(spacing: 0) {
            if let html, !html.isEmpty, model.imagesHidden(item) > 0, let load = model.loadImages {
                ImagesHiddenLine(sender: item.addr, load: { load(item, false) }, always: item.addr.isEmpty ? nil : { load(item, true) },
                                 choose: model.imagesUnchosen() ? model.chooseImages.map { c in { mode in c(item, mode) } } : nil)
            }
            if let html, !html.isEmpty {
                if staticRendering {
                    let darkPalette = ReaderDarkPalette.forStyle(darkStyle)
                    Text(MessageBodyPolicy.plainText(html))
                        .font(.system(size: 14))
                        .foregroundStyle(dark ? darkPalette.swiftUIText : Color(hex: 0x1D1D1F))
                        .lineSpacing(4)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                        .padding(inThread ? EdgeInsets(top: 6, leading: 14, bottom: 14, trailing: 14)
                                          : EdgeInsets(top: 20, leading: 26, bottom: 20, trailing: 26))
                        .background(dark ? darkPalette.swiftUIBackground : Color.white)
                } else {
                    #if os(macOS)
                    MessageBodyView(html: html, darkMode: dark, darkStyle: darkStyle, onLink: { url, intent in
                        model.followLink(url, intent: intent, in: item)
                    }, dates: inlineDates, embedsInScrollView: true, compactPadding: inThread,
                    readingStyle: ReadingStyleStore.shared.style,
                    documentID: item.id,
                    onContentHeight: { height in
                        bodyHeight = height
                    })
                    .frame(height: max(bodyHeight, inThread ? 90 : 240))
                    #endif
                }
            } else {
                Text(item.snippet.isEmpty ? "The text of this message has not been fetched yet." : item.snippet)
                    .font(.system(size: 13.5)).foregroundStyle(p.dim)
                    .frame(maxWidth: 560, alignment: .leading)
                    .padding(inThread ? EdgeInsets(top: 6, leading: 14, bottom: 14, trailing: 14)
                                      : EdgeInsets(top: 18, leading: 26, bottom: 18, trailing: 26))
                    .frame(maxWidth: .infinity, alignment: .topLeading)
            }
        }
    }
}

/// Settings → Mail → Remote images → Ask first: one quiet line over the message while its pictures are hidden.
struct ImagesHiddenLine: View {
    @Environment(\.apPalette) private var p
    var sender: String
    var load: () -> Void
    var always: (() -> Void)?
    /// Asked once, until the owner chooses for all mail (Settings → Mail → Remote images can change it).
    var choose: ((RemoteImageMode) -> Void)?

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "photo").font(.system(size: 11)).foregroundStyle(p.faint).accessibilityHidden(true)
            Text("Images hidden").foregroundStyle(p.dim)
                .help(choose == nil
                      ? "This mail's pictures live on the sender's servers. Settings → Mail → Remote images is set to Ask first."
                      : "This mail's pictures live on the sender's servers, and fetching one can tell the sender you opened the mail. Choose once for all mail; Settings → Mail → Remote images changes it.")
            Text("·").foregroundStyle(p.faint)
            link("Load", help: "Load this mail's pictures now: https only, no cookies or referrer. The sender can tell it was opened.",
                 action: load)
            if let choose {
                Text("·").foregroundStyle(p.faint)
                link("Always load pictures", help: "Load pictures in every mail when it opens: https only, no cookies or referrer. Senders can tell a mail was opened.",
                     action: { choose(.load) })
                Text("·").foregroundStyle(p.faint)
                link("Keep asking", help: "Keep pictures hidden until you click Load. Senders cannot tell you opened a mail until then.",
                     action: { choose(.ask) })
            } else if let always {
                Text("·").foregroundStyle(p.faint)
                link("Always for this sender", help: "Load pictures from \(sender) automatically from now on. Settings → Mail can forget it.",
                     action: always)
            }
            Spacer(minLength: 0)
        }
        .font(.system(size: 12))
        .lineLimit(1)
        .padding(.horizontal, 26).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(p.card)
        .overlay(alignment: .bottom) { Rectangle().fill(p.line).frame(height: 1) }
        .accessibilityElement(children: .contain)
    }

    private func link(_ title: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).foregroundStyle(p.mail).fixedSize() }
            .buttonStyle(.plain)
            .apHelp(help)
    }
}

/// R2-A: the reader's × in the top-right corner, beside Esc.
struct ReaderCloseButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(hover ? p.ink : p.dim)
                .frame(width: 28, height: 28)
                .background(Circle().fill(hover ? p.card2 : p.card))
                .overlay(Circle().strokeBorder(p.line))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp("Close (Esc)")
        .accessibilityLabel("Close the message")
    }
}

/// Pills that wrap onto a second line when the reader is narrow.
struct FlowRow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews)
        let height = rows.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(rows.count - 1, 0))
        let width = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews) {
            var x = bounds.minX
            for i in row.indices {
                let size = subviews[i].sizeThatFits(.unspecified)
                subviews[i].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private func arrange(width: CGFloat, _ subviews: Subviews) -> [(indices: [Int], width: CGFloat, height: CGFloat)] {
        var rows: [(indices: [Int], width: CGFloat, height: CGFloat)] = []
        var current: [Int] = []
        var x: CGFloat = 0, h: CGFloat = 0
        for (i, view) in subviews.enumerated() {
            let size = view.sizeThatFits(.unspecified)
            if !current.isEmpty, x + spacing + size.width > width {
                rows.append((current, x, h))
                current = []; x = 0; h = 0
            }
            x += (current.isEmpty ? 0 : spacing) + size.width
            h = max(h, size.height)
            current.append(i)
        }
        if !current.isEmpty { rows.append((current, x, h)) }
        return rows
    }
}

/// The reader's pills as the bar shows them, from the mail's command list (`MailCommands`). Kept for the tests.
@MainActor enum MailReaderActions {
    struct Bar {
        var items: [PillSpec]; var counterphase: [PillSpec]; var extras: [PillSpec]; var counterphaseMore: [PillSpec]
        /// Every pill on the bar or in its two menus.
        var all: [PillSpec] { items + counterphase + extras + counterphaseMore }
    }

    static func bar(_ item: MailItem, model: MailViewModel, palette p: APPalette, focus: (() -> Void)?,
                    knowledge: KnowledgeActions?, taskApps: TaskAppsModel?, teach: TeachModel? = nil,
                    readLater: ReadLaterAction? = nil, ask: ItemAskCenter? = nil, favourite: FavouriteSenderAction? = nil) -> Bar {
        var s = ItemCommandServices()
        s.palette = p; s.knowledge = knowledge; s.taskApps = taskApps; s.teach = teach; s.readLater = readLater; s.ask = ask
        s.favourite = favourite
        if let focus { s.focus = { _ in focus() } }
        let b = MailCommands.list(item, model: model, services: s).bar
        return Bar(items: b.items, counterphase: b.counterphase, extras: b.extraSections.flatMap { $0 }, counterphaseMore: b.counterphaseMore)
    }
}

/// The open mail left the inbox from elsewhere: the reader stays, and says so quietly.
struct DepartedNote: View {
    @Environment(\.apPalette) private var p
    var text: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "archivebox").font(.system(size: 11, weight: .medium))
            Text(text).font(.system(size: 12))
        }
        .foregroundStyle(p.dim)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(Capsule().fill(p.card2))
        .accessibilityElement(children: .combine)
    }
}
