// R4 hooks: how the tabs reach the Summary panel and the hand-over sheet. The views elsewhere get one line each
// (marked "R4"): `KnowledgeItemPills` in an action row, `KnowledgePanelSlot` beside the content,
// `KnowledgeFocusLayout` over focus reading, and `.knowledgeSheet`. Keys: S summarises (everywhere; Out there saves
// with B), ⇧A hands the current item to an agent, Esc closes the panel.

import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

// MARK: - Subjects

extension KnowledgeSubject {
    var readingKey: String { mailID.map(CounterphaseStore.mailReadingKey) ?? key }

    /// A mail's key, without building the whole subject (the request chips on rows).
    public static func mailKey(_ m: MailItem) -> String { m.mid.isEmpty ? "mail:\(m.id)" : m.mid }

    public static func mail(_ m: MailItem) -> KnowledgeSubject {
        var details: [HandoverField] = []
        if !m.account.isEmpty { details.append(HandoverField("Account", m.account)) }
        if !m.toLine.isEmpty { details.append(HandoverField("To", m.toLine)) }
        details.append(HandoverField("Category", MailPresentation.categoryLabel(m)))
        if !m.why.isEmpty { details.append(HandoverField("Why it matters", m.why)) }
        if let folder = m.folder, !folder.isEmpty { details.append(HandoverField("Folder", folder)) }
        if !m.files.isEmpty { details.append(HandoverField("Attachments", m.files.joined(separator: ", "))) }
        var s = KnowledgeSubject(key: mailKey(m), kind: .mail, title: m.subject, author: m.from, address: m.addr,
                                 date: Date(timeIntervalSince1970: TimeInterval(m.ts)), mailID: m.id, details: details)
        s.gist = m.summary
        return s
    }

    public static func feed(_ i: SocialItem) -> KnowledgeSubject {
        var s = KnowledgeSubject(key: "feed:\(i.feedID):\(i.id)", kind: .feed, title: i.title, author: i.creator, url: i.link, date: i.published)
        if !i.sourceTitle.isEmpty, i.sourceTitle != i.creator { s.publication = i.sourceTitle }
        if let host = i.siteHost { s.details.append(HandoverField("Source", host)) }
        // The model's reason first, else the reason in code ("Favourite source", "Mentions …").
        let why = i.relevanceWhy.isEmpty ? i.why : i.relevanceWhy
        if !why.isEmpty { s.details.append(HandoverField("Why it was picked", why)) }
        s.gist = i.gist
        s.source = i.source
        s.aiBlocked = i.aiBlocked
        return s
    }

    /// A feed item on the Brief: the same, with the reason the Brief shows on its chip.
    public static func feed(_ pick: BriefFeedPick) -> KnowledgeSubject {
        var s = feed(pick.item)
        s.details.removeAll { $0.label == "Why it was picked" }
        if !pick.reason.isEmpty { s.details.append(HandoverField("Why it was picked", pick.reason)) }
        return s
    }

    public static func event(_ e: BriefEvent, timeZone: TimeZone = .current) -> KnowledgeSubject {
        var details = [HandoverField("Ends", HandoverPacket.stampZone(Date(timeIntervalSince1970: TimeInterval(e.end)), timeZone)),
                       HandoverField("Timezone", timeZone.identifier)]
        if e.allDay { details.append(HandoverField("All-day", "Yes")) }
        if !e.location.isEmpty { details.append(HandoverField("Where", e.location)) }
        if !e.calendar.isEmpty { details.append(HandoverField("Calendar", e.calendar)) }
        return KnowledgeSubject(key: "event:" + e.id, kind: .event, title: e.title, url: URL(string: e.url).flatMap { $0.scheme == "https" ? $0 : nil },
                                date: Date(timeIntervalSince1970: TimeInterval(e.start)), details: details)
    }

    public static func reminder(_ r: ReminderItem) -> KnowledgeSubject {
        var details: [HandoverField] = []
        if !r.list.isEmpty { details.append(HandoverField("List", r.list)) }
        if !r.dueText.isEmpty { details.append(HandoverField("Due", r.dueText)) }
        if r.repeats { details.append(HandoverField("Recurrence", "Repeats")) }
        if !r.why.isEmpty { details.append(HandoverField("Why it matters", r.why)) }
        var s = KnowledgeSubject(key: "reminder:" + r.id, kind: .reminder, title: r.title,
                                 date: Date(timeIntervalSince1970: TimeInterval(r.due ?? r.created ?? 0)), details: details)
        // The notes go whole, line breaks and all, as the hand-over's text ("Notes" in the sheet).
        s.text = r.note
        return s
    }

    /// The item in focus reading: a mail, or a feed item (Message-ID "feed:<feed>:<item>"; `enrich` fills the rest).
    public static func focus(_ m: MailItem) -> KnowledgeSubject {
        guard m.mid.hasPrefix("feed:") else { return .mail(m) }
        return KnowledgeSubject(key: m.mid, kind: .feed, title: m.subject, author: m.from, date: Date(timeIntervalSince1970: TimeInterval(m.ts)))
    }

    public static func agent(_ a: AgentStatus) -> KnowledgeSubject {
        var details = [HandoverField("Agent", a.agent), HandoverField("State", a.state.label)]
        if !a.detail.isEmpty, a.detail != a.state.label { details.append(HandoverField("Status", a.detail)) }
        if !a.project.isEmpty { details.append(HandoverField("Project", a.project)) }
        if !a.branch.isEmpty { details.append(HandoverField("Branch", a.branch)) }
        if let pr = a.pullRequest { details.append(HandoverField("Pull request", pr)) }
        if let q = a.question, !q.isEmpty { details.append(HandoverField("Its question", q)) }
        var s = KnowledgeSubject(key: "agent:\(a.source.rawValue):\(a.thread)", kind: .agent, title: a.line, author: a.agent, date: a.ts,
                                 details: details)
        s.gist = a.summary ?? ""
        s.text = a.tail.joined(separator: "\n")
        return s
    }
}

// MARK: - Environment action

/// Opens the Summary panel or the hand-over sheet. The shell provides it.
public struct KnowledgeActions: Sendable {
    let summariseRun: @MainActor @Sendable (KnowledgeSubject) -> Void
    /// Hand to agent; nil while it is hidden (no agent here and the switch on Automatic, or Off): every pill, menu item
    /// and toolbar item for it is then left out, never shown disabled.
    let handOverRun: (@MainActor @Sendable (KnowledgeSubject) -> Void)?
    /// Share… (⇧S); nil where sharing is not set up (the pill is then not shown).
    let shareRun: (@MainActor @Sendable (KnowledgeSubject) -> Void)?
    /// What Hand to agent does next for an item (open the composer, read the answer, ask a follow-up), for the hover.
    let handOverHelpRun: (@MainActor @Sendable (KnowledgeSubject) -> String)?
    public init(summarise: @escaping @MainActor @Sendable (KnowledgeSubject) -> Void,
                handOver: (@MainActor @Sendable (KnowledgeSubject) -> Void)?,
                share: (@MainActor @Sendable (KnowledgeSubject) -> Void)? = nil,
                handOverHelp: (@MainActor @Sendable (KnowledgeSubject) -> String)? = nil) {
        summariseRun = summarise; handOverRun = handOver; shareRun = share; handOverHelpRun = handOverHelp
    }
    @MainActor public func handOverHelp(_ s: KnowledgeSubject) -> String {
        handOverHelpRun?(s) ?? "Pass this item to an agent with a request. You see exactly what goes (⇧A)"
    }
    @MainActor public func summarise(_ s: KnowledgeSubject) { summariseRun(s) }
    @MainActor public func handOver(_ s: KnowledgeSubject) { handOverRun?(s) }
    /// Hand to agent is offered.
    public var canHandOver: Bool { handOverRun != nil }
}

private struct KnowledgeActionsKey: EnvironmentKey { static let defaultValue: KnowledgeActions? = nil }

private struct KnowledgeCenterKey: EnvironmentKey { static let defaultValue: KnowledgeCenter? = nil }

extension EnvironmentValues {
    public var knowledgeActions: KnowledgeActions? {
        get { self[KnowledgeActionsKey.self] }
        set { self[KnowledgeActionsKey.self] = newValue }
    }

    /// The shell's Knowledge coordinator, for the Agents tab's "Handed over".
    public var knowledgeCenter: KnowledgeCenter? {
        get { self[KnowledgeCenterKey.self] }
        set { self[KnowledgeCenterKey.self] = newValue }
    }
}

/// "Hand to agent…" as a menu item (event tiles, context menus).
public struct KnowledgeHandOverMenuItem: View {
    @Environment(\.knowledgeActions) private var actions
    var subject: KnowledgeSubject
    public init(_ subject: KnowledgeSubject) { self.subject = subject }
    public var body: some View {
        if let actions, actions.canHandOver { Button("Hand to agent…") { actions.handOver(subject) } }
    }
}

/// Hand to agent in one click on a compact row (the Brief's agenda and feed rows): the agent glyph, with the name and
/// key on hover. Left out while Hand to agent is hidden; greyed with the reason for a source AI may not use.
public struct KnowledgeHandOverButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.knowledgeActions) private var actions
    var subject: KnowledgeSubject
    public init(_ subject: KnowledgeSubject) { self.subject = subject }

    public var body: some View {
        if let actions, actions.canHandOver {
            Button { actions.handOver(subject) } label: {
                Image(systemName: ActionCommand.handOver.symbol)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(subject.aiBlocked == nil ? p.agents : p.faint)
                    .frame(width: 22, height: 20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(subject.aiBlocked != nil)
            .help(subject.aiBlocked ?? actions.handOverHelp(subject))
            .accessibilityLabel(Text("Hand to agent"))
        }
    }
}

/// The Agents tab's "Handed over" section, from the shell's coordinator.
public struct KnowledgeHandedOver: View {
    @Environment(\.knowledgeCenter) private var center
    var now: Date
    public init(now: Date = Date()) { self.now = now }
    public var body: some View {
        if let center { HandedOverSection(center: center, now: now) }
    }
}

/// "Summarise" and "Hand to agent" pills for an action row. Shows nothing without a shell.
public struct KnowledgeItemPills: View {
    @Environment(\.apPalette) private var p
    @Environment(\.knowledgeActions) private var actions
    var subject: KnowledgeSubject
    var summariseKey: String
    var compact: Bool
    var showSummarise: Bool

    public init(_ subject: KnowledgeSubject, summariseKey: String = "S", compact: Bool = false, showSummarise: Bool = true) {
        self.subject = subject; self.summariseKey = summariseKey; self.compact = compact; self.showSummarise = showSummarise
    }

    public var body: some View {
        if let actions {
            // A source whose terms restrict AI use (Telegram) shows the pills disabled, with the reason on hover.
            let blocked = subject.aiBlocked
            if showSummarise, subject.canSummarise {
                PillButton("Summarise", key: compact ? nil : summariseKey, primary: compact || blocked != nil ? nil : p.voice, compact: compact) {
                    actions.summarise(subject)
                }
                .fixedSize()
                .disabled(blocked != nil)
                .help(blocked ?? "Summary, key points and section by section, beside the text (\(summariseKey))")
            }
            if actions.canHandOver {
                PillButton(compact ? "Hand over" : "Hand to agent", key: compact ? nil : "⇧A", compact: compact) { actions.handOver(subject) }
                    .fixedSize()
                    .disabled(blocked != nil)
                    .help(blocked ?? actions.handOverHelp(subject))
            }
        }
        TaskAddPill(subject, compact: compact)      // Task apps: Add to Todoist / Things (⇧T)
    }
}

/// The Counterphase verbs for an item, from the shared commands (`ActionCommand`): Summarise, Hand to agent, Share…
/// and the task app's "Add to …", for the Focus toolbar. The readers take theirs from their command lists
/// (Components/ItemCommands.swift); Ask is on the summary there, not a pill.
@MainActor enum CounterphaseVerbs {
    static func specs(_ subject: KnowledgeSubject, knowledge: KnowledgeActions?, taskApps: TaskAppsModel?,
                      summarise: Bool = true) -> [PillSpec] {
        var out: [PillSpec] = []
        if let knowledge {
            // A source whose terms restrict AI use (Telegram) shows the pills disabled, with the reason on hover.
            if summarise, subject.canSummarise {
                out.append(ActionCommand.summarise.spec(disabled: subject.aiBlocked) { knowledge.summarise(subject) })
            }
        }
        if let knowledge {
            if knowledge.canHandOver {
                out.append(ActionCommand.handOver.spec(help: knowledge.handOverHelp(subject), disabled: subject.aiBlocked) {
                    knowledge.handOver(subject)
                })
            }
            if let share = knowledge.shareRun, subject.canShare { out.append(ActionCommand.share.spec { share(subject) }) }
        }
        if let pill = taskApps?.addPill(subject) { out.append(pill) }
        return out
    }
}

// MARK: - Shell

extension ShellModel {
    /// The item the keys act on: focus reading first, then the tab's selection.
    func knowledgeSubject() -> KnowledgeSubject? {
        if let session = focus.session {
            let item = session.item
            if item.mid.hasPrefix("feed:"), let feed = social.items.first(where: { $0.id == -item.id }) { return .feed(feed) }
            if let mailItem = mail.items.first(where: { $0.id == item.id }) { return .mail(mailItem) }
            // A Reading list item read from its kept text (the feed may have dropped it).
            if let saved = readingList.items.first(where: { $0.ref == item.mid }) { return .saved(saved) }
            return .mail(item)
        }
        switch tab {
        case .mail: return mail.current.map(KnowledgeSubject.mail)
        case .social: return social.selected.map(KnowledgeSubject.feed)
        case .saved: return readingList.selected.map(KnowledgeSubject.saved)
        case .agents: return agents.selected.map(KnowledgeSubject.agent)
        case .reminders:
            // Agenda: the selected reminder or event (parcels have nothing to hand over).
            if let it = upcoming.selected {
                if let r = it.reminder { return .reminder(r) }
                if let e = it.event { return .event(e, timeZone: upcoming.calendar.timeZone) }
                return nil
            }
            return reminders.current.map(KnowledgeSubject.reminder)
        case .brief:
            // A feed row under the pointer first (feed rows are not keyboard cards), then the selected card.
            if let pick = brief.hoveredFeedPick { return .feed(pick) }
            switch brief.selected {
            case .mail(let m)?: return .mail(m)
            case .event(let e)?: return .event(e, timeZone: brief.calendar.timeZone)
            case .reminder(let r)?: return .reminder(r)
            case nil: return nil
            }
        }
    }

    /// R4 keys. Returns true when the key was used. Typing in a field, choosing Later and tuning keep their keys.
    func handleKnowledgeKey(_ key: ShellKey) -> Bool {
        // Esc closes an open hand-over composer first (it keeps what was typed); the composer's own field handles Esc
        // while it has the keyboard, so this is for a composer that lost it.
        if key == .escape, let dispatch, dispatch.session != nil { dispatch.closeComposer(); return true }
        if key == .escape, knowledge.panel != nil, !focus.isOpen { knowledge.closeSummary(); return true }
        // S summarises; ⇧S is Share (Share/ShareShell.swift).
        guard case .char(let c) = key, c == "s" || c == "A" else { return false }
        if !focus.isOpen {
            switch tab {
            case .mail where mail.searchFocused || mail.editorFocused || mail.choosingLater || mail.feedbackPrompt != nil: return false
            case .brief where brief.choosingLater || brief.tuningID != nil: return false
            case .reminders where reminders.choosingLater: return false
            default: break
            }
            // S summarises everywhere, Out there too (it saves with B).
        }
        guard let subject = knowledgeSubject() else { return false }
        if c == "A" {
            // Hidden: ⇧A does nothing and the key passes on.
            guard knowledge.showsHandOver else { return false }
            // A source whose terms restrict AI use (Telegram): the key is taken and the status line says why.
            if let blocked = subject.aiBlocked {
                if tab == .brief { brief.status = blocked }
                return true
            }
            knowledge.handOver(subject); return true
        }
        guard subject.canSummarise else { return false }
        knowledge.toggleSummary(subject)
        if focus.isOpen { focus.session?.drawerOpen = false }   // the panel takes the drawer's place
        return true
    }

    var knowledgeActions: KnowledgeActions {
        var share: (@MainActor @Sendable (KnowledgeSubject) -> Void)?
        if shareServices != nil { share = { [weak self] s in self?.share(s) } }
        var handOver: (@MainActor @Sendable (KnowledgeSubject) -> Void)?
        if knowledge.showsHandOver { handOver = { [weak self] s in self?.knowledge.handOver(s) } }
        return KnowledgeActions(summarise: { [weak self] s in
            self?.knowledge.summarise(s)
            if self?.focus.isOpen == true { self?.focus.session?.drawerOpen = false }
        }, handOver: handOver, share: share, handOverHelp: { [weak self] s in
            self?.dispatch?.stepHelp(s.key) ?? "Pass this item to an agent with a request. You see exactly what goes (⇧A)"
        })
    }
}

// MARK: - Inline hand-over (docs/proposals/2026-12-06-hand-to-agent-inline.md)

extension ShellModel {
    /// Wires the inline hand-over into the shell: the composer opens in the item's slot on the surface that shows the
    /// item (else the sheet), an answer can become a reply draft, the reader's selection goes along, and a reply box
    /// and a hand-over composer never show together.
    public func attachHandover(_ model: AgentSendModel) {
        dispatch = model
        brief.dispatch = model
        agents.dispatch = model
        if model.knowledge == nil { model.knowledge = knowledge }
        // Paired email agents (Muse, say) are Hand to agent targets too, through the Agents page's own outbox.
        model.emailAgents = { [weak self] in self?.agents.pairedEmailRecipients ?? [] }
        model.emailOutbox = { [weak self] in self?.agents.email }
        knowledge.emailAgents = { [weak model] in model?.emailTargets ?? [] }
        knowledge.handToEmail = { [weak model] item, includes, payload, agent, files in
            guard let model else { return SendOutcome(kind: .failed, message: "Mail isn't ready yet. Try again in a moment.") }
            return await model.deliver(item: item, includes: includes, prompt: payload.prompt, target: .email(agent), payload: payload,
                                       confirmed: true, attachments: files)
        }
        // Use as reply: the answer fills the mail's reply composer for review; nothing is sent.
        model.useAsReply = { [weak self] key, text in self?.useAsReply(itemKey: key, text: text) ?? false }
        knowledge.openComposer = { [weak self, weak model] item in
            guard let self, let model, hostHandover(item.subject) else { return false }
            model.advance(item)
            return true
        }
        mail.replyStarted = { [weak model] in model?.closeComposer() }
        knowledge.selection = { [weak self] subject in self?.readerSelection(for: subject) }
    }

    /// Makes sure the surface that shows `subject` can host its hand-over slot, opening the item where one step does it
    /// (a mail's reader, an Agenda item's details). False: no surface shows it here, and the sheet is used instead.
    func hostHandover(_ subject: KnowledgeSubject) -> Bool {
        guard dispatch != nil else { return false }
        if let session = focus.session {
            // Focus reading shows one item; only that item's slot is on screen.
            return KnowledgeSubject.focus(session.item).key == subject.key
        }
        switch tab {
        case .mail:
            guard subject.kind == .mail, let item = mail.items.first(where: { KnowledgeSubject.mailKey($0) == subject.key })
                    ?? mail.current.flatMap({ KnowledgeSubject.mailKey($0) == subject.key ? $0 : nil }) else { return false }
            // A reply being written folds away (its draft is autosaved); the hand-over takes the slot.
            if mail.openItem?.id != item.id { mail.open(item) }
            return true
        case .social:
            guard subject.kind == .feed else { return false }
            return (social.openItem ?? social.selected).map { KnowledgeSubject.feed($0).key == subject.key } ?? false
        case .brief:
            let shown: Bool = switch subject.kind {
            case .mail: brief.cards.contains { $0.mail.map(KnowledgeSubject.mailKey) == subject.key }
            case .event: brief.cards.contains { if case .event(let e) = $0 { "event:" + e.id == subject.key } else { false } }
            case .reminder: brief.cards.contains { if case .reminder(let r) = $0 { "reminder:" + r.id == subject.key } else { false } }
            case .feed: brief.feedPicks.contains { KnowledgeSubject.feed($0).key == subject.key }
            case .agent: false
            }
            // The row hosts the composer; its details popover would cover it.
            if shown { brief.closeDetail() }
            return shown
        case .reminders:
            // Agenda: the composer sits at the foot of the item's details, which open beside its row.
            guard let row = upcoming.rows.first(where: { Self.handoverKey($0) == subject.key }) else { return false }
            if upcoming.detailID != row.id { upcoming.showDetail(row.id) }
            return upcoming.detailID == row.id
        case .agents, .saved:
            return false
        }
    }

    static func handoverKey(_ row: UpcomingItem) -> String? {
        if let r = row.reminder { return "reminder:" + r.id }
        if let e = row.event { return "event:" + e.id }
        return nil
    }

    /// Use as reply: opens the mail's reply with the agent's answer as the draft. It is never sent from here; the
    /// reader reviews it and sends it, or not. False when the mail is gone or cannot be replied to.
    @discardableResult
    func useAsReply(itemKey: String, text: String) -> Bool {
        let draft = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !draft.isEmpty, let item = mail.items.first(where: { KnowledgeSubject.mailKey($0) == itemKey }), mail.canReply(item) else {
            return false
        }
        if focus.isOpen { focus.close() }
        select(.mail)
        dispatch?.closeComposer()
        mail.startReply(item)
        guard var compose = mail.compose, compose.itemID == item.id, compose.isEditable else { return false }
        // What was already typed stays, under the answer.
        let kept = compose.text.trimmingCharacters(in: .whitespacesAndNewlines)
        compose.text = kept.isEmpty ? draft : draft + "\n\n" + kept
        mail.compose = compose
        return true
    }

    /// The text selected in the reader when Hand to agent opens, so the request can be about just that part. Focus
    /// reading knows its own selection; elsewhere the key window's read-only text view is asked. Capped, cleaned later
    /// with the rest of the packet.
    func readerSelection(for subject: KnowledgeSubject) -> String? {
        var text = ""
        if let session = focus.session {
            text = session.selectedText
        } else if let probe = selectionProbe {
            text = probe() ?? ""
        }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count >= 3 else { return nil }
        return String(text.prefix(HandoverSelection.maxCharacters))
    }
}

public enum HandoverSelection {
    /// A selection longer than this is cut: it is a part of the item, and the whole item goes as well.
    public static let maxCharacters = 20_000

    /// The selected text of a read-only text view that has the keyboard in the key window; nil for a field being typed in.
    @MainActor public static func fromKeyWindow() -> String? {
        guard let tv = NSApp?.keyWindow?.firstResponder as? NSTextView, !tv.isEditable else { return nil }
        let range = tv.selectedRange()
        guard range.length > 0, let storage = tv.textStorage, NSMaxRange(range) <= storage.length else { return nil }
        return storage.attributedSubstring(from: range).string
    }
}

/// Beside the tab's content (and the Mail reader) while focus reading is closed.
struct KnowledgePanelSlot: View {
    @Environment(\.apPalette) private var p
    var shell: ShellModel
    var body: some View {
        if let panel = shell.knowledge.panel, !shell.focus.isOpen {
            PanelDivider(shell: shell, panel: .summary, edge: .trailing)
            SummaryColumn(shell: shell, panel: panel)
                .transition(.move(edge: .trailing).combined(with: .opacity))
        }
    }
}

/// The Summary panel at its dragged width (Shell/PanelWidths.swift). Its own view so a drag re-evaluates only this.
/// Its header carries a panel button that hides it; S and Esc (outside Focus) do too.
struct SummaryColumn: View {
    var shell: ShellModel
    var panel: DeepSummaryModel
    var body: some View {
        DeepSummaryPanel(model: panel, hide: { withAnimation(.snappy(duration: 0.22)) { shell.knowledge.closeSummary() } })
            .frame(width: shell.summaryWidth)
    }
}

/// Focus reading with the Summary panel at its right edge, where the highlights drawer sits.
struct KnowledgeFocusLayout: View {
    @Environment(\.apPalette) private var p
    var shell: ShellModel
    var body: some View {
        if shell.focus.isOpen {
            HStack(spacing: 0) {
                FocusOverlay(shell: shell)
                if let panel = shell.knowledge.panel {
                    PanelDivider(shell: shell, panel: .summary, edge: .trailing)
                    SummaryColumn(shell: shell, panel: panel)
                }
            }
            .background(p.background)
        }
    }
}

extension View {
    /// The hand-over sheet and the actions the item views use.
    func knowledgeSheet(_ shell: ShellModel) -> some View {
        self
            .environment(\.knowledgeActions, shell.knowledgeActions)
            .environment(\.knowledgeCenter, shell.knowledge)
            .environment(\.recordSecurityAudit, shell.recordSecurityAudit)
            .environment(\.agentRequests, shell.dispatch)       // the request chips on items (Agents/Dispatch/AgentRequestCues.swift)
            .sheet(item: Binding(get: { shell.knowledge.handover }, set: { if $0 == nil { shell.knowledge.closeHandover() } })) { draft in
                HandoverSheet(draft: draft) { shell.knowledge.closeHandover() }
                    .counterphaseTheme()
            }
    }
}

// MARK: - Agents tab

/// "Handed over" in the Agents tab: the last two days' hand-overs, newest first, each with what happened.
public struct HandedOverSection: View {
    @Environment(\.apPalette) private var p
    var center: KnowledgeCenter
    var now: Date

    public init(center: KnowledgeCenter, now: Date = Date()) { self.center = center; self.now = now }

    public var body: some View {
        let recent = center.recent.filter { now.timeIntervalSince1970 - Double($0.ts) < 48 * 3600 }
        if !recent.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("Handed over").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                    InfoHover(text: "Items you passed to an agent in the last two days, and what happened: opened with the prompt filled in, saved for a folder-watching agent, copied for you to paste, or failed.")
                }
                ForEach(recent.prefix(8)) { r in row(r) }
            }
            .onAppear { center.refreshRecent() }
        }
    }

    private func row(_ r: HandoverRecord) -> some View {
        let status = KnowledgeCenter.status(r)
        let color: Color = status == .failed || status == .check || status == .held ? p.overdue : status == .copied || status == .queued ? p.dim : p.today
        return HStack(spacing: 10) {
            Image(systemName: "arrow.up.forward.app").font(.system(size: 12)).foregroundStyle(p.agents)
            Text(r.title.isEmpty ? "Untitled" : r.title).font(APType.row).foregroundStyle(p.text).lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(center.agentName(r) + " · " + KnowledgeCenter.time(r, now: now, calendar: .current))
                .font(APType.chip).foregroundStyle(p.agents).lineLimit(1).fixedSize()
            Text(status.label).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(color)
                .lineLimit(1).fixedSize().padding(.horizontal, 8).padding(.vertical, 2)
                .background(Capsule().fill(color.opacity(0.12)))
        }
        .padding(.vertical, 8).padding(.horizontal, 14)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(p.line))
        .help(detail(r, status))
    }

    private func detail(_ r: HandoverRecord, _ s: HandoverStatus) -> String {
        var lines: [String] = []
        switch s {
        case .opened: lines.append("Opened \(HandoverLinkKind(rawValue: r.via ?? "")?.place ?? center.agentName(r)) with the prompt filled in")
        case .saved: lines.append("Saved for an agent that watches the Hand-overs folder")
        case .copied: lines.append("Copied for you to paste: \(center.agentName(r)) did not open by itself")
        case .failed: lines.append("Nothing reached \(center.agentName(r))")
        default: lines.append("\(center.agentName(r)): \(s.label)")
        }
        if let f = r.file { lines.append(f) }
        return lines.joined(separator: "\n")
    }
}

/// On an item: "Handed to Claude Code · 14:05" once it was handed over (not after a failure).
/// When the item went to a personal agent as a request, the request's own chip shows instead ("With Hermes" with dots,
/// then "Hermes answered · View").
public struct HandedOverChip: View {
    @Environment(\.apPalette) private var p
    @Environment(\.knowledgeCenter) private var center
    @Environment(\.agentRequests) private var requests
    var key: String
    /// False where the request chip already shows by the sender line (the mail reader).
    var showsRequest: Bool

    public init(_ key: String, showsRequest: Bool = true) { self.key = key; self.showsRequest = showsRequest }

    public var body: some View {
        if requests?.cue(forItem: key) != nil {
            if showsRequest { AgentRequestChip(key) }
        } else if let center, let line = center.handedOverLine(key) {
            HStack(spacing: 4) {
                Image(systemName: "arrow.up.forward.app").font(.system(size: 10, weight: .semibold))
                Text(line).lineLimit(1)
            }
            .font(APType.chip).foregroundStyle(p.agents).fixedSize()
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(p.agents.opacity(0.12)))
            .help("Agents → Handed over shows what happened")
        }
    }
}
