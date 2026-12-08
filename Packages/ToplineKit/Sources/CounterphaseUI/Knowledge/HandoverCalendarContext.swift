// An event's or a reminder's hand-over, in full (owner, 6 December 2026: as much context as each agent takes). The row
// knows the title, the time and the place; EventKit holds the rest (`CalendarDetails`, the same read as the details
// popover): the notes, who organised it and who is invited, how it repeats, its link, a reminder's priority. The notes
// go as the item's text and the rest as details, all inside the untrusted block.

import Foundation
import CounterphaseCore
import CounterphaseMail

public enum HandoverCalendarContext {
    /// At most this many invited people are named; the packet says how many more there are.
    public static let maxPeople = 40

    static func read(_ subject: KnowledgeSubject, details: (any CalendarDetails)?, own: String?) async -> HandoverContext {
        guard let details else { return HandoverContext(body: own) }
        switch subject.kind {
        case .event:
            let briefID = String(subject.key.dropFirst("event:".count))
            guard let d = await details.event(briefID: briefID) else { return HandoverContext(body: own) }
            return event(d, own: own)
        case .reminder:
            guard let d = await details.reminder(id: String(subject.key.dropFirst("reminder:".count))) else { return HandoverContext(body: own) }
            return reminder(d, own: own)
        default:
            return HandoverContext(body: own)
        }
    }

    public static func event(_ d: EventDetail, own: String? = nil, calendar: Calendar = .current) -> HandoverContext {
        var fields: [HandoverField] = []
        if !d.organiser.isEmpty { fields.append(HandoverField("Organiser", d.organiser)) }
        if !d.attendees.isEmpty {
            let named = d.attendees.prefix(maxPeople).joined(separator: ", ")
            let more = d.attendees.count - min(d.attendees.count, maxPeople)
            fields.append(HandoverField("Invited", more > 0 ? "\(named) and \(more) more" : named))
        }
        if let rule = d.repeatRule { fields.append(HandoverField("Repeats", rule.text(calendar: calendar))) }
        if !d.meetingLink.isEmpty { fields.append(HandoverField("Meeting link", d.meetingLink)) }
        if let url = d.url, url.absoluteString != d.meetingLink { fields.append(HandoverField("Link", url.absoluteString)) }
        let notes = ItemDetailText.cleanNotes(d.notes)
        return HandoverContext(body: notes.isEmpty ? own : notes, details: fields)
    }

    public static func reminder(_ d: ReminderDetail, own: String? = nil, calendar: Calendar = .current) -> HandoverContext {
        var fields: [HandoverField] = []
        // The rule replaces the row's bare "Repeats".
        if let rule = d.repeatRule { fields.append(HandoverField("Recurrence", rule.text(calendar: calendar))) }
        if let word = ItemDetailText.priority(d.priority) { fields.append(HandoverField("Priority", word)) }
        if let url = d.url { fields.append(HandoverField("Link", url.absoluteString)) }
        if d.completed { fields.append(HandoverField("Done", "Yes")) }
        let notes = ItemDetailText.cleanNotes(d.notes)
        return HandoverContext(body: notes.isEmpty ? own : notes, details: fields)
    }
}
