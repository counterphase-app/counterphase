// Today's agenda (owner, 2 December 2026): one row per event or due reminder, about 36 pt, grouped by day in one card.
// An event row: calendar-colour bar · time column · title · short place · Join (only with a link) · "⋯" on hover or
// selection. A reminder row puts its tick where the time goes. The one event happening now or within 30 minutes gets
// a taller, tinted row with a countdown and Join as the primary pill. The rules are in BriefAgenda.swift.

import SwiftUI
import CounterphaseCore
import CounterphaseMail

/// The day groups in one card, rows separated by hairlines.
struct BriefAgendaList: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: BriefModel
    var days: [BriefAgendaDay]
    var now: Timestamp
    /// The day's own rows (parcels, your flight, a countdown), at the top of today's card (BriefDayRows.swift).
    var dayRows: [BriefDayRow] = []

    var body: some View {
        let soon = BriefAgenda.soon(days.flatMap(\.cards).compactMap(\.event), now: now)
        // Day rows need today's card: an empty one when the agenda has nothing today.
        let shown = dayRows.isEmpty || days.first?.offset == 0 ? days
            : [BriefAgendaDay(offset: 0, start: Timestamp(model.calendar.startOfDay(for: Date(timeIntervalSince1970: TimeInterval(now))).timeIntervalSince1970), cards: [])] + days
        let labels = BriefAgenda.showsDayLabels(shown)
        VStack(alignment: .leading, spacing: 14) {
            ForEach(shown, id: \.offset) { day in
                VStack(alignment: .leading, spacing: 6) {
                    if labels {
                        Text(BriefAgenda.dayLabel(day, calendar: model.calendar))
                            .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(day.offset == 0 ? p.today : p.dim)
                            .padding(.leading, 4)
                            .accessibilityAddTraits(.isHeader)
                    }
                    VStack(spacing: 0) {
                        if day.offset == 0 {
                            ForEach(Array(dayRows.enumerated()), id: \.element.id) { i, row in
                                if i > 0 { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 14) }
                                BriefDayRowView(model: model, row: row)
                            }
                            if !dayRows.isEmpty && !day.cards.isEmpty { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 14) }
                        }
                        ForEach(Array(day.cards.enumerated()), id: \.element.id) { i, card in
                            if i > 0 { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 14) }
                            switch card {
                            case .event(let e):
                                AgendaEventRow(model: model, event: e, now: now, soon: e.id == soon?.id).id(card.id)
                            case .reminder(let r):
                                AgendaReminderRow(model: model, reminder: r).id(card.id).transition(.opacity)
                            case .mail:
                                EmptyView()
                            }
                        }
                    }
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line, lineWidth: 1))
                }
            }
        }
    }
}

extension BriefCard {
    var event: BriefEvent? { if case .event(let e) = self { e } else { nil } }

    /// The detail popover's subject; mail has none.
    var detailSubject: ItemDetailSubject? {
        switch self {
        case .reminder(let r): .reminder(r)
        case .event(let e): .event(e)
        case .mail: nil
        }
    }
}

extension View {
    /// The reminder's or event's detail popover on a Brief agenda row, open while it is `model.detailID`.
    @ViewBuilder func briefDetail(model: BriefModel, card: BriefCard) -> some View {
        if let subject = card.detailSubject {
            itemDetailPopover(isPresented: Binding(get: { model.detailID == card.id },
                                                   set: { if !$0, model.detailID == card.id { model.closeDetail() } }),
                              subject: subject, calendar: model.calendar, now: { model.now() },
                              actions: { model.detailActions(card) })
        } else {
            self
        }
    }
}

/// The shared row frame: the colour bar on the left, the selection tint, the hover state for "⋯".
struct AgendaRowFrame: ViewModifier {
    @Environment(\.apPalette) private var p
    var bar: Color
    var selected: Bool
    var soon: Bool
    @Binding var hover: Bool

    func body(content: Content) -> some View {
        content
            .padding(.leading, 16).padding(.trailing, 10)
            .frame(maxWidth: .infinity, minHeight: soon ? 54 : 36, alignment: .leading)
            .background(soon ? p.today.opacity(0.08) : .clear)
            .background(selected ? p.selection : hover ? p.card2 : .clear)
            .overlay {
                // The one selection style; inside the day's block, which clips, the halo sits within the ring.
                if selected { FocusRing(shape: RoundedRectangle(cornerRadius: 9, style: .continuous), inset: true) }
            }
            .overlay(alignment: .leading) {
                RoundedRectangle(cornerRadius: 2, style: .continuous).fill(bar)
                    .frame(width: soon ? 4 : 3).padding(.vertical, soon ? 9 : 8).padding(.leading, 6)
            }
            .contentShape(Rectangle())
            .onHover { hover = $0 }
    }
}

/// The "08:00–09:00" column, the same width in every row so titles line up.
struct AgendaTime: View {
    @Environment(\.apPalette) private var p
    var event: BriefEvent
    var calendar: Calendar
    var strong = false

    static let width: CGFloat = 84

    var body: some View {
        Text(BriefText.hm(event.start, calendar: calendar) + "–" + BriefText.hm(event.end, calendar: calendar))
            .font(.system(size: 12.5, weight: strong ? .semibold : .regular).monospacedDigit())
            .foregroundStyle(strong ? p.ink : p.dim)
            .lineLimit(1)
            .fixedSize()
            .frame(width: Self.width, alignment: .leading)
    }
}

struct AgendaEventRow: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: BriefModel
    var event: BriefEvent
    var now: Timestamp
    var soon: Bool
    @State private var hover = false
    private var env = ItemCommandEnvironment()

    init(model: BriefModel, event: BriefEvent, now: Timestamp, soon: Bool) {
        self.model = model; self.event = event; self.now = now; self.soon = soon
    }

    var body: some View {
        let card = BriefCard.event(event)
        let selected = model.selectedID == card.id
        let place = BriefLocation.clean(event.location, url: event.url)
        let source = place.isEmpty ? event.calendar : place
        let full = [event.location, event.calendar].filter { !$0.isEmpty }.joined(separator: " · ")
        let travel = event.start > now ? model.travelLine(event) : nil
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                TickButton(size: 18, help: "Done: take it off the Brief (it stays in your calendar)") { model.markDone(event) }
                    .opacity(hover || selected ? 1 : 0.35)
                AgendaTime(event: event, calendar: model.calendar, strong: soon)
                if soon {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(event.title)
                            .font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                        HStack(spacing: 6) {
                            Text(BriefAgenda.countdown(event, now: now, calendar: model.calendar))
                                .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.today).fixedSize()
                            if let travel {
                                TravelLine(travel: travel, start: event.start, now: now, calendar: model.calendar)
                            } else if !source.isEmpty {
                                Text("· " + source).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                            }
                        }
                    }
                    .help(full)
                } else {
                    Text(event.title)
                        .font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                        .layoutPriority(1)
                    if !source.isEmpty {
                        Text(source).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
                            .frame(maxWidth: 180, alignment: .leading)
                            .help(full)
                    }
                    if let fastest = travel?.fastest,
                       let leave = TravelLine.leaveText(LeaveBy.advice(start: event.start, travel: fastest.seconds, now: now), calendar: model.calendar) {
                        Text(leave).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.today).lineLimit(1).fixedSize()
                    }
                }
                Spacer(minLength: 8)
                if !event.url.isEmpty {
                    if soon { JoinPill(showKey: selected) { model.open(card.id) } }
                    else { CompactJoin(showKey: selected) { model.open(card.id) } }
                }
                // The hover set from the event's command list: the clock is Later (only when it can move here).
                ReminderHoverIcons(list: commands)
                    .opacity(hover || selected ? 1 : 0)
                RuleThumbs(subject: BriefRuleSubjects.event(event, calendar: model.calendar), anchor: "brief:" + card.id, tint: p.today)
                    .opacity(hover || selected ? 1 : 0)
                EventTileMenu(list: commands)
                    .opacity(hover || selected ? 1 : 0)
            }
            .modifier(AgendaRowFrame(bar: event.rgb.map { Color(hex: $0) } ?? p.today, selected: selected, soon: soon, hover: $hover))
            .onTapGesture(count: 2) { model.open(card.id) }
            .onTapGesture { model.showDetail(card.id) }
            .briefDetail(model: model, card: card)
            if model.tuningID == card.id { TuneField(model: model, card: card).padding(10) }
            HandoverSlot(.event(event, timeZone: model.calendar.timeZone), density: .compact,
                         insets: EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 10))
            FeedbackBarSlot(anchor: "brief:" + card.id).padding(.top, 6)
        }
        .onTapGesture { model.select(card.id) }
        .contextMenu { ItemCommandMenu(commands, showsKeys: true) }
        .task(id: event.id) { await model.eventLater?.check(event) }
        .popover(isPresented: Binding(get: { model.remindingEventID == event.id }, set: { if !$0 { model.cancelHandoff() } }),
                 arrowEdge: .bottom) { RemindPopover(model: model, event: event) }
        .popover(isPresented: Binding(get: { model.namingShortcutEventID == event.id }, set: { if !$0 { model.cancelHandoff() } }),
                 arrowEdge: .bottom) { ShortcutNamePopover(model: model, event: event) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(event.title), \(BriefText.hm(event.start, calendar: model.calendar)) to \(BriefText.hm(event.end, calendar: model.calendar))"
                                 + (soon ? ", \(BriefAgenda.countdown(event, now: now, calendar: model.calendar))" : "")
                                 + (full.isEmpty ? "" : ", \(full)")))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var commands: ItemCommandList { BriefEventCommands.list(event, model: model, services: env.services) }
}

/// A Brief event row's commands: Join (with a link), Done (off the Brief), Later (only when Calendar says it can move
/// here), Remind me…, Run shortcut…, Open in Calendar, Counterphase's verbs, Leave by. The same list feeds the hover,
/// "⋯", right-click and the Item menu.
@MainActor enum BriefEventCommands {
    static func list(_ e: BriefEvent, model: BriefModel, services: ItemCommandServices) -> ItemCommandList {
        let card = BriefCard.event(e)
        let shortcut = model.handoffs.shortcutName.map { "Run shortcut “\($0)”" } ?? "Run shortcut…"
        let leaveBy: (title: String, help: String, run: () -> Void)? = e.location.isEmpty ? nil
            : model.noTravelRule(e) == nil
                ? ("No Leave by for this", "No travel time or Leave by for this event. A repeating one: every time", { model.setNoTravel(e, true) })
                : ("Show Leave by again", "Travel time and Leave by again", { model.setNoTravel(e, false) })
        let offer = model.deleteOffer(card)
        return EventCommands.list(e, timeZone: model.calendar.timeZone, actions: EventCommands.Actions(
            join: e.url.isEmpty ? nil : { model.open(card.id) },
            later: model.offersLater(e) ? { model.beginEventLater(e) } : nil,
            done: { model.markDone(e) },
            remindMe: { model.beginRemind(e) },
            runShortcut: (shortcut, { model.runShortcut(e) }),
            changeShortcut: model.handoffs.shortcutName == nil ? nil : { model.runShortcut(e, rename: true) },
            openInCalendar: { model.navigate(.appURL(UpcomingModel.calendarAppURL)) },
            leaveBy: leaveBy,
            delete: offer == nil ? nil : { model.beginDelete(card) }, guest: offer?.guest ?? false), services: services)
    }
}

struct AgendaReminderRow: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: BriefModel
    var reminder: ReminderItem
    @State private var hover = false
    private var env = ItemCommandEnvironment()

    init(model: BriefModel, reminder: ReminderItem) { self.model = model; self.reminder = reminder }

    var body: some View {
        let card = BriefCard.reminder(reminder)
        let selected = model.selectedID == card.id
        let overdue = reminder.rank == 0
        let source = [reminder.list, reminder.repeats ? "repeats" : ""].filter { !$0.isEmpty }.joined(separator: " · ")
        let when = overdue ? "Overdue" : reminder.due.map { BriefText.hm($0, calendar: model.calendar) } ?? "Today"
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                TickButton(size: 18) { model.complete(reminder) }
                Text(when)
                    .font(.system(size: 12, weight: overdue ? .semibold : .regular).monospacedDigit())
                    .foregroundStyle(overdue ? p.overdue : p.dim).lineLimit(1).fixedSize()
                    .frame(width: AgendaTime.width, alignment: .leading)
                Text(reminder.title)
                    .font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                    .layoutPriority(1)
                if !source.isEmpty {
                    Text(source).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
                        .frame(maxWidth: 180, alignment: .leading)
                }
                if let shop = BuyReminderMatcher.resolve(title: reminder.title, orderHistory: LocalOrderHistory.shared.hints) {
                    BuyReminderPill(link: shop)
                }
                Spacer(minLength: 8)
                // The hover set from the reminder's command list: the clock is Later. Hand to agent is in "⋯".
                ReminderHoverIcons(list: commands)
                    .opacity(hover || selected ? 1 : 0)
                RuleThumbs(subject: BriefRuleSubjects.reminder(reminder), anchor: "brief:" + card.id, tint: p.today)
                    .opacity(hover || selected ? 1 : 0)
                ReminderRowMenu(list: commands)
                    .opacity(hover || selected ? 1 : 0)
            }
            .modifier(AgendaRowFrame(bar: overdue ? p.overdue : p.today.opacity(0.55), selected: selected, soon: false, hover: $hover))
            .onTapGesture { model.showDetail(card.id) }
            .briefDetail(model: model, card: card)
            if model.tuningID == card.id { TuneField(model: model, card: card).padding(10) }
            HandoverSlot(.reminder(reminder), density: .compact, insets: EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 10))
            FeedbackBarSlot(anchor: "brief:" + card.id).padding(.top, 6)
        }
        .onTapGesture { model.select(card.id) }
        .contextMenu { ItemCommandMenu(commands, showsKeys: true) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(overdue ? "Overdue" : "Due today"): \(reminder.title)"))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var commands: ItemCommandList { BriefReminderCommands.list(reminder, model: model, services: env.services) }
}

/// A Brief reminder row's commands: Done, Later (when the shared reminders model is wired), Show in Agenda, Open in
/// Reminders, then Counterphase's verbs. The same list feeds the hover, "⋯", right-click and the Item menu.
@MainActor enum BriefReminderCommands {
    static func list(_ r: ReminderItem, model: BriefModel, services: ItemCommandServices) -> ItemCommandList {
        var l = ReminderCommands.list(r, actions: ReminderCommands.Actions(
            done: { model.complete(r) },
            later: { model.beginReminderLater(r) },
            open: { RemindersSource.openURL(r.id).map { model.navigate(.appURL($0)) } },
            showInAgenda: { model.open(BriefCard.reminder(r).id) },
            delete: model.deleteOffer(.reminder(r)) == nil ? nil : { model.beginDelete(.reminder(r)) }), services: services)
        if model.reminderLater == nil { l.commands.removeAll { $0.id == "later" } }
        return l
    }
}

/// Shared local cache of order-confirmation hints (fed from archived mail in SQLite + Spending orders).
@MainActor @Observable
public final class LocalOrderHistory {
    public static let shared = LocalOrderHistory()
    public private(set) var hints: [OrderHistoryHint] = []
    private var archivedHints: [OrderHistoryHint] = []
    private var spendingHints: [OrderHistoryHint] = []

    public func update(orders: [SpendingOrder]) {
        spendingHints = orders.compactMap { order in
            guard order.merchant.contains(".") else { return nil }
            return OrderHistoryHint(merchant: order.merchant, domain: order.merchant, text: "", subject: order.subject)
        }
        rebuild()
    }

    public func update(archived: [OrderHistoryHint]) {
        archivedHints = archived
        rebuild()
    }

    private func rebuild() {
        hints = archivedHints + spendingHints
    }
}

/// Quiet one-click retailer link pill for purchase-intent reminders ("Buy contact lenses" → "Amazon UK ↗" or past shop).
struct BuyReminderPill: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openURL) private var openURL
    @State private var hover = false
    var link: BuyReminderLink

    var body: some View {
        Button { openURL(link.url) } label: {
            HStack(spacing: 4) {
                Image(systemName: "bag")
                    .font(.system(size: 10, weight: .medium))
                Text(link.label)
                    .font(.system(size: 11.5, weight: .medium))
                    .lineLimit(1)
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 8.5, weight: .semibold))
            }
            .foregroundStyle(hover ? p.ink : p.dim)
            .padding(.horizontal, 7).padding(.vertical, 2.5)
            .background(Capsule().fill(hover ? p.card2 : p.card))
            .overlay(Capsule().strokeBorder(hover ? p.today.opacity(0.45) : p.line))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .onHover { hover = $0 }
        .apHelp(link.help)
        .accessibilityLabel(Text(link.opensSearch ? "Shop \(link.query) on \(link.label)" : "Open \(link.label)"))
    }
}

/// The "⋯" on a reminder row: the complete list (Done, Later…, Show in Agenda, Open in Reminders, Counterphase).
struct ReminderRowMenu: View {
    @Environment(\.apPalette) private var p
    var list: ItemCommandList

    var body: some View {
        Menu { ItemCommandMenu(list, showsKeys: true) } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                .frame(width: 24, height: 20).contentShape(Rectangle())
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .help("Done, Later, or show it in Agenda")
        .accessibilityLabel("More for this reminder")
    }
}

/// The small rounded label: "Overdue", "Today", a task's day.
struct WhenPill: View {
    var text: String
    var foreground: Color
    var background: Color
    var body: some View {
        Text(text)
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(foreground)
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(Capsule().fill(background))
            .lineLimit(1)
            .fixedSize()
    }
}

/// The solid teal Join pill: the soon row's primary action.
struct JoinPill: View {
    @Environment(\.apPalette) private var p
    var showKey = true
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "video").font(.system(size: 11.5, weight: .medium))
                Text("Join").font(APType.pill)
                if showKey { Text("↵").font(APType.key).opacity(0.6) }
            }
            .foregroundStyle(Color(hex: 0x04201C))
            .padding(.horizontal, 11).padding(.vertical, 4)
            .background(Capsule().fill(p.today))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .help("Join the meeting (↵ when selected)")
        .accessibilityLabel("Join")
        .accessibilityHint("Opens the meeting link")
    }
}

/// Join on an ordinary row: quiet until it matters.
struct CompactJoin: View {
    @Environment(\.apPalette) private var p
    var showKey = false
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: "video").font(.system(size: 10.5, weight: .medium))
                Text("Join").font(.system(size: 12, weight: .semibold))
                if showKey { Text("↵").font(APType.key).opacity(0.6) }
            }
            .foregroundStyle(p.today)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Capsule().fill(p.today.opacity(0.14)))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .help("Join the meeting (↵ when selected)")
        .accessibilityLabel("Join")
        .accessibilityHint("Opens the meeting link")
    }
}

/// The empty circle that completes a reminder (X).
struct TickButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var size: CGFloat = 24
    var help = "Done (X)"
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: "checkmark")
                .font(.system(size: size * 0.45, weight: .bold))
                .foregroundStyle(hover ? p.today : .clear)
                .frame(width: size, height: size)
                .overlay(Circle().strokeBorder(hover ? p.today : p.faint, lineWidth: size > 20 ? 2 : 1.5))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel("Mark done")
    }
}
