// Track (W)'s views: the chooser over the status bar (Later's chooser's shape), the toast with Undo, the composer's
// "If no reply" chip, the Brief's due card and Mail's folded "Waiting · N" line. Calm: nothing here notifies.

import SwiftUI
import CounterphaseCore

// MARK: - The chooser

struct TrackChooser: View {
    @Environment(\.apPalette) private var p
    var center: FollowUpCenter
    @State private var day = Date()

    var body: some View {
        if let d = center.draft {
            HStack(spacing: 10) {
                Image(systemName: d.mode == .waitingForReply ? ActionCommand.track.symbol : "bell")
                    .foregroundStyle(p.mail)
                VStack(alignment: .leading, spacing: 2) {
                    Text(d.mode == .waitingForReply ? "Keep track" : "Remind me")
                        .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    if d.mode == .waitingForReply {
                        Text("Waiting on " + (d.counterparty.isEmpty ? "a reply" : d.counterparty))
                            .font(.system(size: 11)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
                    } else {
                        TextField("What to do", text: Binding(get: { center.draft?.title ?? "" }, set: { center.setTitle($0) }))
                            .textFieldStyle(.plain).font(.system(size: 11)).foregroundStyle(p.dim)
                            .frame(maxWidth: 170)
                            .apHelp("The reminder's title; edit it before it is added")
                    }
                    Button { center.flip() } label: {
                        Text("⇥ " + d.mode.flipped.title + " instead").font(.system(size: 10.5)).foregroundStyle(p.faint)
                    }
                    .buttonStyle(.plain)
                    .apHelp("Switch between Waiting on a reply and Something to do (⇥)")
                }
                .frame(maxWidth: 180, alignment: .leading)
                ForEach(center.choices) { c in
                    Button { center.choose(c.number) } label: {
                        VStack(spacing: 1) {
                            Text(c.title).font(.system(size: 12, weight: c.number == 1 ? .bold : .semibold)).foregroundStyle(p.ink)
                            Text(when(c.date)).font(.system(size: 10.5)).foregroundStyle(p.dim).monospacedDigit()
                        }
                        .lineLimit(1).fixedSize()
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Capsule().fill(c.number == 1 ? p.mail.opacity(0.16) : p.card2))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .apHelp("\(c.title), \(when(c.date)) (\(c.number == 1 ? "↩ or 1" : String(c.number)))")
                    .accessibilityLabel(Text("\(c.title), \(when(c.date))"))
                }
                Button { center.picking = true } label: {
                    VStack(spacing: 1) {
                        Text(LaterChoice.pickTitle).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.ink)
                        Text(LaterChoice.pickWhen(time: true)).font(.system(size: 10.5)).foregroundStyle(p.dim)
                    }
                    .lineLimit(1).fixedSize()
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(Capsule().fill(p.card2))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .apHelp("\(LaterChoice.pickHelp(time: true)) (5)")
                .popover(isPresented: Binding(get: { center.picking }, set: { center.picking = $0 }), arrowEdge: .top) { picker }
                if d.existing != nil {
                    Button("Stop tracking") { center.stopTracking() }
                        .buttonStyle(.plain).font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim)
                        .apHelp("It no longer comes back")
                }
                Button { center.cancel() } label: {
                    Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
                        .frame(width: 18, height: 18).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .apHelp("Cancel (Esc)")
                .accessibilityLabel("Cancel")
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .fixedSize()
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(p.mail.opacity(0.45), lineWidth: 1))
            .apShadow(p)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Track: choose when to check")
        }
    }

    private func when(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = center.calendar
        f.timeZone = center.calendar.timeZone
        f.dateFormat = "EEE d MMM, HH:mm"
        return f.string(from: date)
    }

    private var picker: some View {
        VStack(alignment: .trailing, spacing: 8) {
            DatePicker("Day", selection: $day, in: Calendar.current.startOfDay(for: center.now())..., displayedComponents: .date)
                .datePickerStyle(.graphical).labelsHidden()
            DatePicker("Time", selection: $day, displayedComponents: .hourAndMinute).datePickerStyle(.field)
            HStack(spacing: 8) {
                Button("Cancel") { center.picking = false }.keyboardShortcut(.cancelAction)
                Button("Track") { center.pick(day) }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(12)
        .onAppear { day = WorkingDays.add(2, to: center.now(), calendar: center.calendar) }
    }
}

// MARK: - The toast

struct FollowUpToast: View {
    @Environment(\.apPalette) private var p
    var notice: FollowUpNotice
    var undo: () -> Void
    var close: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: notice.tracker.mode == .action ? "bell" : ActionCommand.track.symbol)
                .font(.system(size: 12, weight: .semibold)).foregroundStyle(p.mail)
            VStack(alignment: .leading, spacing: 1) {
                Text(notice.line).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).monospacedDigit()
                Text(notice.archived ? "Archived · only in Counterphase; other mail apps will not show it"
                     : (notice.tracker.subject.isEmpty ? notice.tracker.who : notice.tracker.subject))
                    .font(.system(size: 11)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: 6)
            PillButton("Undo", key: "Z", primary: p.mail, compact: true, help: "Puts it back as it was", action: undo)
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
            }
            .buttonStyle(.plain)
            .help("Close")
            .accessibilityLabel("Close")
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: 560)
        .fixedSize(horizontal: false, vertical: true)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(p.mail.opacity(0.45), lineWidth: 1))
        .apShadow(p)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Track")
    }
}

// MARK: - The composer's switch

/// "If no reply, track (+2d)": off by default and faint; outlined (still off) when the text asks for something. It
/// never switches itself on.
struct FollowUpComposerChip: View {
    @Environment(\.apPalette) private var p
    var on: Bool
    var suggested: Bool
    var day: String
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 5) {
                Image(systemName: on ? "hourglass.circle.fill" : ActionCommand.track.symbol).font(.system(size: 11, weight: .semibold))
                Text(on ? "If no reply, check \(day)" : FollowUpText.composerChip).font(.system(size: 11.5, weight: on ? .semibold : .regular))
            }
            .foregroundStyle(on ? p.mail : (suggested ? p.dim : p.faint))
            .padding(.horizontal, 9).padding(.vertical, 4)
            .background(Capsule().fill(on ? p.mail.opacity(0.14) : Color.clear))
            .overlay(Capsule().strokeBorder(on ? p.mail.opacity(0.4) : (suggested ? p.mail.opacity(0.35) : p.line), lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .apHelp(on ? "On: if nobody replies, it comes back on \(day). Click to turn it off"
                : "Off: click to keep track of this once it is sent. Only in Counterphase")
        .accessibilityLabel(on ? "Track if no reply, on" : "Track if no reply, off")
    }

    /// The text asks for something ("could you", a question mark in the last paragraph) and nobody on To is a
    /// no-reply address.
    static func suggests(text: String, to: [String]) -> Bool {
        let last = text.components(separatedBy: "\n\n").last(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) ?? ""
        let asks = last.contains("?") || FollowUpModeGuess.asksSomething(text) || text.lowercased().contains("please confirm")
        return asks && !to.isEmpty && !to.contains { Categoriser.isNoreply($0) }
    }
}

// MARK: - The Brief's card

/// One card per due tracker at the top of To process: "No reply from Acme Repairs · 2 days".
struct FollowUpBriefCard: View {
    @Environment(\.apPalette) private var p
    var tracker: MailFollowUp
    var now: Timestamp
    var calendar: Calendar
    var followUp: () -> Void
    var stillWaiting: () -> Void
    var done: () -> Void
    var open: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: ActionCommand.track.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.mail)
                .frame(width: 18).padding(.top, 2)
                .apHelp("You asked to keep track of this on \(FollowUpText.day(tracker.createdAt, calendar: calendar))")
            VStack(alignment: .leading, spacing: 6) {
                Button(action: open) {
                    Text(tracker.noReplyLine(now: now)).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                }
                .buttonStyle(.plain)
                .apHelp("Open the conversation")
                Text(detail).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2)
                HStack(spacing: 8) {
                    PillButton("Follow up", icon: .reply, primary: p.mail, compact: true,
                               help: "Opens a reply with a polite chase in grey; nothing is sent until you send it", action: followUp)
                    PillButton("Still waiting", compact: true,
                               help: "Check again on \(FollowUpText.day(Timestamp(FollowUpTiming.stillWaiting(now: Date(timeIntervalSince1970: TimeInterval(now)), calendar: calendar).timeIntervalSince1970), calendar: calendar))",
                               action: stillWaiting)
                    PillButton("Done", icon: .check, compact: true, help: "Stop tracking: it no longer needs a reply", action: done)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.mail.opacity(0.3), lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tracker.noReplyLine(now: now))
    }

    private var detail: String {
        let subject = tracker.subject.isEmpty ? "" : tracker.subject + ". "
        return subject + "You wrote on \(FollowUpText.day(tracker.sinceAt, calendar: calendar))."
    }
}

/// The Brief's follow-up cards, and the folded count of older ones ("Still to do").
struct BriefFollowUps: View {
    @Environment(\.apPalette) private var p
    var center: FollowUpCenter

    var body: some View {
        let now = center.nowStamp
        let cards = center.briefCards, folded = center.folded
        if !cards.isEmpty || !folded.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(cards) { f in
                    FollowUpBriefCard(tracker: f, now: now, calendar: center.calendar,
                                      followUp: { center.followUp(f) }, stillWaiting: { center.stillWaiting(f) },
                                      done: { center.done(f) }, open: { center.open(f) })
                }
                if !folded.isEmpty {
                    MailWaitingFold(center: center, title: "Still to do · still waiting on \(folded.count)", list: folded)
                }
            }
        }
    }
}

// MARK: - Mail's "Waiting · N"

/// One quiet folded line beside Later: who, subject, "check Fri 11 Dec", due ones on top.
struct MailWaitingLine: View {
    var center: FollowUpCenter

    var body: some View {
        let list = center.waiting
        if !list.isEmpty {
            MailWaitingFold(center: center, title: center.waitingLabel, list: list)
        }
    }
}

struct MailWaitingFold: View {
    @Environment(\.apPalette) private var p
    var center: FollowUpCenter
    var title: String
    var list: [MailFollowUp]
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Button { withAnimation(.easeOut(duration: 0.15)) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                    Image(systemName: ActionCommand.track.symbol).font(.system(size: 11)).foregroundStyle(p.mail.opacity(0.8))
                    Text(title).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .apHelp("Mail you are keeping track of. Only in Counterphase")
            if open {
                ForEach(list) { f in
                    let due = f.isDue(now: center.nowStamp)
                    Button { center.open(f) } label: {
                        HStack(spacing: 8) {
                            Text(f.who).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                            Text(f.mode == .action && !f.note.isEmpty ? f.note : f.subject).font(.system(size: 12.5)).foregroundStyle(p.dim)
                                .lineLimit(1).truncationMode(.tail)
                            Spacer(minLength: 6)
                            Text((f.mode == .action ? "remind " : "check ") + FollowUpText.day(f.dueAt, calendar: center.calendar))
                                .font(.system(size: 11.5).monospacedDigit()).foregroundStyle(due ? p.mail : p.faint).lineLimit(1).fixedSize()
                        }
                        .padding(.leading, 22).padding(.vertical, 3)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        Button("Open mail") { center.open(f) }
                        if f.mode == .waitingForReply { Button("Follow up") { center.followUp(f) } }
                        Button("Still waiting") { center.stillWaiting(f) }
                        Button("Stop tracking") { center.done(f) }
                    }
                    .apHelp((f.mode == .action ? "Reminder on " : "Waiting on \(f.who) · check ") + FollowUpText.day(f.dueAt, calendar: center.calendar))
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
    }
}
