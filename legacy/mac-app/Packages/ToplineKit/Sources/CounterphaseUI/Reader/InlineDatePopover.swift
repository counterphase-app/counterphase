// A date clicked in a mail or a feed article (8 December 2026, for 0.1.1; CounterphaseCore/InlineDates.swift finds
// them): a small popover at the pointer with the date as Counterphase reads it, then Add to Calendar and Add to
// Reminders. Either opens Agenda's quick-add card in the same popover, prefilled with the mail's subject or the
// article's title, the day and time, and where it came from; nothing is added until the card's Add, and closing the
// popover adds nothing. Without Agenda's quick add (previews, early launch) Add to Calendar hands a one-event .ics to
// Calendar, which asks before adding it.

#if os(macOS)
import AppKit
import SwiftUI
import CounterphaseCore

/// Where a date was read: the event's title, the line kept in its notes, and when the text was written.
public struct InlineDateSource: Sendable, Hashable {
    public var title: String
    public var notes: String
    /// When the mail was sent or the article published (relative words like "tomorrow" need it).
    public var sent: Date?

    public init(title: String, notes: String, sent: Date?) { self.title = title; self.notes = notes; self.sent = sent }

    /// A mail: its subject without Re:/Fwd:/[EXTERNAL], the sender in the notes.
    public static func mail(subject: String, from sender: String, sent: Date?) -> InlineDateSource {
        let title = InlineDateTitle.clean(subject, fallback: sender.isEmpty ? "From your mail" : "From \(sender)")
        let notes = sender.isEmpty ? "From the email “\(title)”" : "From the email “\(title)” from \(sender)"
        return InlineDateSource(title: title, notes: notes, sent: sent)
    }

    /// A feed article or Reading list item: its title, the source (and address) in the notes.
    public static func article(title: String, source: String, link: URL?, published: Date?) -> InlineDateSource {
        let clean = InlineDateTitle.clean(title, fallback: source.isEmpty ? "Event" : source)
        var notes = source.isEmpty ? "From “\(clean)”" : "From \(source): “\(clean)”"
        if let link { notes += "\n" + link.absoluteString }
        return InlineDateSource(title: clean, notes: notes, sent: published)
    }
}

/// The quick-add card's draft for a clicked date. Pure, so it is tested.
public enum InlineDateDraft {
    public static func make(_ link: InlineDateLink, kind: QuickAddKind, source: InlineDateSource) -> QuickAddDraft {
        QuickAddDraft(kind: kind, title: source.title, hasDate: true, hasTime: !link.allDay, start: link.start,
                      minutes: link.minutes, place: "", notes: source.notes)
    }

    /// One VEVENT for Calendar when quick add is not there; Calendar asks before adding it.
    public static func ics(_ link: InlineDateLink, source: InlineDateSource, stamp: Date = Date(), calendar: Calendar = .current) -> String {
        func format(_ d: Date, _ pattern: String, utc: Bool) -> String {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.timeZone = utc ? TimeZone(identifier: "UTC") : calendar.timeZone
            f.dateFormat = pattern
            return f.string(from: d)
        }
        func escape(_ s: String) -> String {
            s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: ";", with: "\\;")
                .replacingOccurrences(of: ",", with: "\\,").replacingOccurrences(of: "\r", with: "")
                .replacingOccurrences(of: "\n", with: "\\n")
        }
        var lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Counterphase//Inline dates//EN", "BEGIN:VEVENT",
                     "UID:inline-\(Int(link.start.timeIntervalSince1970))-\(source.title.utf8.reduce(0) { ($0 &* 31 &+ Int($1)) & 0xFFFFFF })@counterphase.app",
                     "DTSTAMP:" + format(stamp, "yyyyMMdd'T'HHmmss'Z'", utc: true)]
        if link.allDay {
            lines.append("DTSTART;VALUE=DATE:" + format(link.start, "yyyyMMdd", utc: false))
            if let end = link.end { lines.append("DTEND;VALUE=DATE:" + format(end, "yyyyMMdd", utc: false)) }
        } else {
            lines.append("DTSTART:" + format(link.start, "yyyyMMdd'T'HHmmss'Z'", utc: true))
            lines.append("DTEND:" + format(link.start.addingTimeInterval(TimeInterval(link.minutes * 60)), "yyyyMMdd'T'HHmmss'Z'", utc: true))
        }
        lines.append("SUMMARY:" + escape(String(source.title.prefix(200))))
        lines.append("DESCRIPTION:" + escape(String(source.notes.prefix(500))))
        lines += ["END:VEVENT", "END:VCALENDAR"]
        return lines.joined(separator: "\r\n") + "\r\n"
    }
}

// MARK: - Environment

/// Agenda's quick-add model, for the date popover; the shell sets it (RootView).
public struct InlineDateQuickAdd: Sendable {
    public var model: @MainActor @Sendable () -> QuickAddModel?
    public init(_ model: @escaping @MainActor @Sendable () -> QuickAddModel?) { self.model = model }
}

private struct InlineDateQuickAddKey: EnvironmentKey { static let defaultValue: InlineDateQuickAdd? = nil }

extension EnvironmentValues {
    public var inlineDateQuickAdd: InlineDateQuickAdd? {
        get { self[InlineDateQuickAddKey.self] }
        set { self[InlineDateQuickAddKey.self] = newValue }
    }
}

// MARK: - The popover

@MainActor
enum InlineDatePopover {
    /// The one open popover (a second click replaces it).
    private static var current: Presenter?

    /// Shows the popover at the pointer in the key window.
    static func show(_ link: InlineDateLink, source: InlineDateSource, palette: APPalette, quickAdd: QuickAddModel?) {
        current?.close()
        guard let window = NSApp.keyWindow ?? NSApp.mainWindow, let content = window.contentView else { return }
        let point = content.convert(window.mouseLocationOutsideOfEventStream, from: nil)
        let anchor = NSRect(x: point.x - 1, y: point.y - 9, width: 2, height: 18)
        let presenter = Presenter(link: link, source: source, palette: palette, quickAdd: quickAdd)
        current = presenter
        presenter.show(relativeTo: anchor, of: content)
    }

    @MainActor final class Presenter: NSObject, NSPopoverDelegate {
        let popover = NSPopover()
        let quickAdd: QuickAddModel?

        init(link: InlineDateLink, source: InlineDateSource, palette: APPalette, quickAdd: QuickAddModel?) {
            self.quickAdd = quickAdd
            super.init()
            let card = InlineDateCard(link: link, source: source, quickAdd: quickAdd,
                                      close: { [weak self] in self?.close() })
                .environment(\.apPalette, palette)
            let host = NSHostingController(rootView: card)
            host.sizingOptions = .preferredContentSize
            popover.contentViewController = host
            popover.behavior = .transient
            popover.animates = true
            popover.delegate = self
        }

        func show(relativeTo rect: NSRect, of view: NSView) {
            popover.show(relativeTo: rect, of: view, preferredEdge: .minY)
        }

        func close() { popover.performClose(nil) }

        /// A card left unconfirmed adds nothing; an "Added" line goes with the popover.
        func popoverDidClose(_ notification: Notification) {
            if let quick = quickAdd {
                switch quick.phase {
                case .added: quick.dismissAdded()
                case .confirming: quick.cancel()
                default: break
                }
            }
            if InlineDatePopover.current === self { InlineDatePopover.current = nil }
        }
    }
}

/// The popover's content: the date, then the two choices; after a choice, Agenda's quick-add card.
struct InlineDateCard: View {
    @Environment(\.apPalette) private var p
    var link: InlineDateLink
    var source: InlineDateSource
    var quickAdd: QuickAddModel?
    var close: @MainActor () -> Void
    @State private var adding = false

    var body: some View {
        Group {
            if adding, let quickAdd {
                QuickAddBar(model: quickAdd).frame(width: 460)
            } else {
                choices.frame(width: 300, alignment: .leading)
            }
        }
        .padding(14)
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: link.allDay ? "calendar" : "clock").font(.system(size: 13, weight: .medium)).foregroundStyle(p.voice)
                Text(link.line()).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(source.title).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(2)
                if !link.text.isEmpty {
                    Text("“\(link.text)”").font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                        .help("As written")
                }
            }
            HStack(spacing: 6) {
                PillButton("Add to Calendar", symbol: "calendar.badge.plus", primary: p.voice, compact: true,
                           help: "Opens a new event for this date, filled in, to check before it is added") { choose(.event) }
                if quickAdd != nil {
                    PillButton("Add to Reminders", symbol: "checklist", compact: true,
                               help: "Opens a new reminder due then, filled in, to check before it is added") { choose(.reminder) }
                }
            }
            .padding(.top, 2)
        }
    }

    private func choose(_ kind: QuickAddKind) {
        if let quickAdd {
            quickAdd.present(InlineDateDraft.make(link, kind: kind, source: source))
            adding = true
        } else if kind == .event {
            // No quick add here: Calendar asks before adding the event.
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("counterphase-date-\(Int(link.start.timeIntervalSince1970)).ics")
            if (try? Data(InlineDateDraft.ics(link, source: source).utf8).write(to: url, options: .atomic)) != nil {
                NSWorkspace.shared.open(url)
            }
            close()
        }
    }
}
#endif
