// A reminder's or an event's details, in place (owner, 4 December 2026): one click on a row in the Brief or Agenda
// opens this popover beside it; Esc or a click elsewhere closes it. It shows at once what the row already knows and
// reads the rest (the full notes, the repeat rule, the people) for this one item from EventKit (`CalendarDetails`).
// Empty fields are left out. The wording is in CounterphaseCore/ItemDetailText.swift.

import SwiftUI
import CounterphaseCore
import CounterphaseMail

extension EnvironmentValues {
    /// Reads one reminder or event in full. Set by the shell; nil (fixtures, previews) shows what the row knows.
    @Entry var calendarDetails: (any CalendarDetails)? = nil
}

/// What the popover is about.
enum ItemDetailSubject: Equatable {
    case reminder(ReminderItem, done: Bool = false)
    case event(BriefEvent)

    var key: String {
        switch self {
        case .reminder(let r, let done): "r:" + r.id + (done ? ":done" : "")
        case .event(let e): "e:" + e.id
        }
    }
}

/// The popover's buttons. A nil action leaves its button out.
struct ItemDetailActions {
    var complete: (@MainActor () -> Void)?
    var reopen: (@MainActor () -> Void)?
    var openInReminders: (@MainActor () -> Void)?
    var openInCalendar: (@MainActor () -> Void)?
    var join: (@MainActor (URL) -> Void)?
    /// The event's travel times, when travel times are on and the event is ahead.
    var travel: EventTravel?
    /// Edit and Delete (Components/ItemEditSession.swift). Nil: neither shows.
    var edit: ItemEditSession?
    /// The Agenda's E and ⌫ work here: the hover text names them.
    var keys = false
    /// Hand to agent lives in this popover (the Agenda, whose rows have no room for a composer): a pill in the foot
    /// and the item's hand-over slot under it. The Brief hosts the slot under its rows instead.
    var handOver = false
}

extension View {
    /// The detail popover on this row while `isPresented`.
    func itemDetailPopover(isPresented: Binding<Bool>, subject: ItemDetailSubject, calendar: Calendar, now: @escaping @MainActor () -> Date,
                           actions: @escaping @MainActor () -> ItemDetailActions) -> some View {
        popover(isPresented: isPresented, arrowEdge: .trailing) {
            ItemDetailPopover(subject: subject, calendar: calendar, now: now(), actions: actions(), close: { isPresented.wrappedValue = false })
        }
    }
}

struct ItemDetailPopover: View {
    @Environment(\.apPalette) private var p
    @Environment(\.calendarDetails) private var details
    @Environment(\.knowledgeActions) private var knowledge
    var subject: ItemDetailSubject
    var calendar: Calendar
    var now: Date
    var actions: ItemDetailActions
    var close: () -> Void
    @State private var reminder: ReminderDetail?
    @State private var event: EventDetail?
    @State private var loaded = false

    static let width: CGFloat = 384

    /// The edit session when it follows this popover.
    private var session: ItemEditSession? { actions.edit.flatMap { $0.key == subject.key ? $0 : nil } }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let session, session.mode == .edit {
                ItemEditForm(session: session, colour: editColour, close: close)
            } else {
                switch subject {
                case .reminder(let r, let done): reminderBody(r, done: done)
                case .event(let e): eventBody(e)
                }
                if actions.handOver {
                    HandoverSlot(handoverSubject, density: .compact, insets: EdgeInsets(top: 2, leading: 0, bottom: 0, trailing: 0))
                }
            }
        }
        .padding(16)
        .frame(width: Self.width, alignment: .leading)
        .background(p.card)
        .safeLinks(.untrusted)
        .task(id: subject.key) {
            await load()
            await actions.edit?.load(subject)
        }
        .onDisappear { if let s = actions.edit, s.key == subject.key { s.close() } }
    }

    /// The item as Hand to agent knows it (the same key as its row gives).
    private var handoverSubject: KnowledgeSubject {
        switch subject {
        case .reminder(let r, _): .reminder(r)
        case .event(let e): .event(e, timeZone: calendar.timeZone)
        }
    }

    private var editColour: Color {
        switch subject {
        case .reminder: reminder.flatMap { $0.listColour.isEmpty ? nil : UpcomingColour.eventColour($0.listColour, p) } ?? p.today
        case .event(let e): UpcomingColour.eventColour(event?.colour ?? e.color, p)
        }
    }

    private func load() async {
        guard let details else { loaded = true; return }
        switch subject {
        case .reminder(let r, _): reminder = await details.reminder(id: r.id)
        case .event(let e): event = await details.event(briefID: e.id)
        }
        loaded = true
    }

    // MARK: Reminder

    @ViewBuilder private func reminderBody(_ r: ReminderItem, done: Bool) -> some View {
        let d = reminder
        let colour = d.flatMap { $0.listColour.isEmpty ? nil : UpcomingColour.eventColour($0.listColour, p) } ?? p.today
        let list = d?.list ?? r.list
        header(title: d?.title ?? r.title, colour: colour, source: list, sourceHelp: "Reminders list", struck: done)
        VStack(alignment: .leading, spacing: 7) {
            if let line = reminderDueLine(r, d) {
                fact("calendar", line.text, help: line.help, tint: line.overdue ? p.overdue : nil)
            }
            if let rule = d?.repeatRule {
                fact("arrow.triangle.2.circlepath", rule.text(calendar: calendar), help: "How often it comes back")
            } else if r.repeats {
                fact("arrow.triangle.2.circlepath", "Repeats", help: "It comes back after you tick it off")
            }
            if let word = d.flatMap({ ItemDetailText.priority($0.priority) }) {
                fact("exclamationmark.circle", word + " priority", help: "Its priority in Reminders")
            }
            if let url = d?.url, LinkPolicy.allows(url, provenance: .untrusted) {
                linkFact(url)
            }
        }
        notes(d?.notes ?? (loaded && d == nil ? r.note : ""))
        footer(deleteHelp: "Delete this reminder" + key("⌫")) {
            if done, let reopen = actions.reopen {
                PillButton("Mark not done", symbol: "arrow.uturn.backward", compact: true, help: "Open it again in Reminders") { reopen(); close() }
            } else if !done, let complete = actions.complete {
                PillButton("Done", symbol: "checkmark", primary: p.today, compact: true, help: "Tick it off in Reminders (X)") { complete(); close() }
            }
            if let open = actions.openInReminders {
                PillButton("Open in Reminders", symbol: "arrow.up.forward.app", compact: true, help: "Show it in the Reminders app") { open(); close() }
            }
        }
    }

    private func reminderDueLine(_ r: ReminderItem, _ d: ReminderDetail?) -> (text: String, help: String, overdue: Bool)? {
        let due: Date? = if let d { d.due } else { r.due.flatMap { $0 == 0 ? nil : Date(timeIntervalSince1970: TimeInterval($0)) } }
        guard let due else { return nil }
        let hasTime = d?.dueHasTime ?? !(calendar.component(.hour, from: due) == 0 && calendar.component(.minute, from: due) == 0)
        let overdue = hasTime ? due < now : calendar.startOfDay(for: due) < calendar.startOfDay(for: now)
        let text = ItemDetailText.reminderDue(due, hasTime: hasTime, now: now, calendar: calendar)
        return (overdue ? "Overdue · " + text : text, hasTime ? "When it is due" : "The day it is due, any time", overdue && !(d?.completed ?? false))
    }

    // MARK: Event

    @ViewBuilder private func eventBody(_ e: BriefEvent) -> some View {
        let d = event
        let start = d?.start ?? Date(timeIntervalSince1970: TimeInterval(e.start))
        let end = d?.end ?? Date(timeIntervalSince1970: TimeInterval(e.end))
        let location = (d?.location ?? e.location).trimmingCharacters(in: .whitespacesAndNewlines)
        let link = d.map(\.meetingLink).flatMap { $0.isEmpty ? nil : $0 } ?? e.url
        header(title: d?.title ?? e.title, colour: UpcomingColour.eventColour(d?.colour ?? e.color, p), source: d?.calendar ?? e.calendar,
               sourceHelp: "Calendar", struck: false)
        VStack(alignment: .leading, spacing: 7) {
            fact("clock", ItemDetailText.eventWhen(start: start, end: end, allDay: d?.allDay ?? e.allDay, now: now, calendar: calendar),
                 help: "When it happens")
            if let rule = d?.repeatRule {
                fact("arrow.triangle.2.circlepath", rule.text(calendar: calendar), help: "How often it comes back")
            }
            if !location.isEmpty, location != link {
                VStack(alignment: .leading, spacing: 4) {
                    fact("mappin.and.ellipse", location, help: "Where", selectable: true)
                    if let travel = actions.travel {
                        TravelLine(travel: travel, start: Timestamp(start.timeIntervalSince1970), now: Timestamp(now.timeIntervalSince1970),
                                   calendar: calendar)
                            .padding(.leading, 22)
                    }
                }
            }
            if let url = URL(string: link), url.scheme == "https" {
                fact("video", BriefLocation.service(link) ?? url.host(percentEncoded: false) ?? "Online meeting",
                     help: "Online meeting: " + link)
            }
            if let d, !d.organiser.isEmpty || !d.attendees.isEmpty {
                peopleFact(organiser: d.organiser, attendees: d.attendees)
            }
            if let url = d?.url, url.absoluteString != link, LinkPolicy.allows(url, provenance: .untrusted) {
                linkFact(url)
            }
        }
        notes(d?.notes ?? "")
        footer(deleteHelp: (session?.guest == true ? "Remove from my calendar" : "Delete this event") + key("⌫")) {
            if let join = actions.join, let url = URL(string: link), url.scheme == "https" {
                PillButton("Join", symbol: "video", primary: p.today, compact: true, help: "Open the meeting link") { join(url); close() }
            }
            if let open = actions.openInCalendar {
                PillButton("Open in Calendar", symbol: "arrow.up.forward.app", compact: true, help: "Show it in the Calendar app") { open(); close() }
            }
        }
    }

    // MARK: Pieces

    /// " (E)" where the key works, else nothing.
    private func key(_ k: String) -> String { actions.keys ? " (\(k))" : "" }

    private func header(title: String, colour: Color, source: String, sourceHelp: String, struck: Bool) -> some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 2, style: .continuous).fill(colour).frame(width: 4).padding(.vertical, 2)
            VStack(alignment: .leading, spacing: 4) {
                Text(title.isEmpty ? "(no title)" : title)
                    .font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                    .strikethrough(struck, color: p.dim)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityAddTraits(.isHeader)
                if !source.isEmpty {
                    HStack(spacing: 5) {
                        Circle().fill(colour).frame(width: 7, height: 7)
                        Text(source).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).lineLimit(1)
                        if let why = session?.readOnly {
                            Image(systemName: "lock").font(.system(size: 10)).foregroundStyle(p.faint)
                                .accessibilityLabel(Text("Read-only"))
                                .apHelp(why.help)
                        }
                    }
                    .apHelp(session?.readOnly?.help ?? sourceHelp)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func fact(_ symbol: String, _ text: String, help: String, tint: Color? = nil, selectable: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).font(.system(size: 11.5)).foregroundStyle(tint ?? p.faint).frame(width: 14)
            Group {
                if selectable { Text(text).textSelection(.enabled) } else { Text(text) }
            }
            .font(.system(size: 12.5, weight: tint == nil ? .regular : .semibold)).foregroundStyle(tint ?? p.text)
            .fixedSize(horizontal: false, vertical: true)
        }
        .apHelp(help)
        .accessibilityElement(children: .combine)
    }

    private func linkFact(_ url: URL) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "link").font(.system(size: 11.5)).foregroundStyle(p.faint).frame(width: 14)
            Link(url.host(percentEncoded: false) ?? url.absoluteString, destination: url)
                .font(.system(size: 12.5)).foregroundStyle(p.today).lineLimit(1)
        }
        .apHelp(url.absoluteString)
    }

    private func peopleFact(organiser: String, attendees: [String]) -> some View {
        let names = (organiser.isEmpty ? [] : [organiser]) + attendees
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: names.count > 1 ? "person.2" : "person").font(.system(size: 11.5)).foregroundStyle(p.faint).frame(width: 14)
            Text(ItemDetailText.peopleText(names)).font(.system(size: 12.5)).foregroundStyle(p.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .apHelp(organiser.isEmpty ? "Who is invited" : "Organised by \(organiser); then who is invited")
        .accessibilityElement(children: .combine)
    }

    /// Long notes scroll inside a fixed height; short ones sit in full.
    static func notesScroll(_ text: String) -> Bool { text.count > 700 || text.reduce(0) { $0 + ($1 == "\n" ? 1 : 0) } > 12 }

    @ViewBuilder private func notes(_ raw: String) -> some View {
        let text = ItemDetailText.cleanNotes(raw)
        if !text.isEmpty {
            let body = Text(NoteLinks.attributed(text))
                .font(.system(size: 12.5)).foregroundStyle(p.text).tint(p.today)
                .lineSpacing(2)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(p.line).frame(height: 1)
            Group {
                if Self.notesScroll(text) {
                    ScrollView(.vertical) { body.padding(.trailing, 8) }.frame(height: 240).scrollIndicators(.automatic)
                } else {
                    body
                }
            }
            .accessibilityLabel(Text("Notes"))
        }
    }

    /// The buttons; the delete confirm takes their place while it asks. Delete is a quiet bin at the left, Edit first on
    /// the right, both only when the calendar or list can be changed (a read-only one shows a lock with the reason).
    @ViewBuilder private func footer<Content: View>(deleteHelp: String, @ViewBuilder _ content: () -> Content) -> some View {
        if let session, session.mode == .confirmDelete {
            ItemDeleteConfirm(session: session, close: close)
        } else {
            HStack(alignment: .center, spacing: 6) {
                if let session, session.canDelete {
                    QuietIconButton(symbol: "trash", help: deleteHelp) { session.askDelete() }
                }
                FlowRow(spacing: 6) {
                    if let session, session.canEdit {
                        PillButton("Edit", symbol: "pencil", compact: true, help: (session.guest ? "Change your alert" : "Change it") + key("E")) {
                            Task { await session.beginEdit() }
                        }
                    }
                    if actions.handOver, let knowledge, knowledge.canHandOver {
                        PillButton("Hand over", symbol: ActionCommand.handOver.symbol, compact: true,
                                   help: "Pass this to an agent with a request. You see exactly what goes (⇧A)") {
                            knowledge.handOver(handoverSubject)
                        }
                    }
                    content()
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .padding(.top, 2)
        }
    }
}

/// A small borderless icon button that lights on hover (the popover's delete).
struct QuietIconButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var symbol: String
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 12))
                .foregroundStyle(hover ? p.overdue : p.faint)
                .frame(width: 24, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text(help))
    }
}
