// Synthetic mail for the Mail tab until the store (M2) is wired in. Every name, address and organisation is
// invented; addresses use example.com, example.org and example.net only.

import Foundation
import CounterphaseCore

public enum MailFixtures {
    /// 1 December 2026, 10:30 in London: the fixtures' "now".
    public static let now: Date = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c.date(from: DateComponents(year: 2026, month: 12, day: 1, hour: 10, minute: 30))!
    }()

    public static var clock: MailClock {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return MailClock(now: now, calendar: c)
    }

    private static func ago(_ minutes: Int) -> Timestamp { Timestamp(now.timeIntervalSince1970) - minutes * 60 }
    private static let hour = 60, day = 1440

    // swiftlint:disable function_body_length
    public static let items: [MailItem] = {
        var list: [MailItem] = [
            // New for you: important, unread, under two days. Five, so three cards and "2 more new".
            MailItem(id: 1, mid: "<f1@example.org>", account: "iCloud", from: "Grace Okafor", addr: "g.okafor@riverside.example.org",
                     subject: "Class trip on Friday: can you help with the walk to the museum?", ts: ago(40),
                     category: .other, kind: .people, matters: true, why: "Waiting for your reply · Riverside Primary", needs: .reply,
                     summary: "The class visits the city museum on Friday morning. Ms Okafor needs two more parents to walk with the group from 9:00 to 12:00 and asks whether you can come.",
                     summarised: true, snippet: "Dear parents, on Friday the class is going to the museum…", tier: .new, todo: true),
            MailItem(id: 4, mid: "<f4@example.org>", account: "iCloud", from: "Riverside Swim Club", addr: "coach@swim.example.org",
                     subject: "Winter timetable and gala dates", ts: ago(2 * hour + 10),
                     category: .newsletter, kind: .people, matters: true, why: "Family · kids' activity", needs: .none,
                     summary: "Training moves to Tuesday and Thursday at 17:30 from 8 December. The winter gala is on 17 January; entries close on 5 January.",
                     summarised: true, files: ["winter-timetable.pdf"], tier: .new),
            MailItem(id: 5, mid: "<f5@example.net>", account: "Gmail", from: "Maya Chen", addr: "maya@letters.example.net",
                     subject: "The quiet streets: what a city learns when it lets its children walk to school alone again",
                     ts: ago(5 * hour), category: .newsletter, kind: .content, matters: true, why: "Favourite writer · cities and childhood",
                     summary: "Chen follows three neighbourhoods that narrowed their streets near schools. Walking to school rose within a year, and shopkeepers became informal lookouts.",
                     summarised: true, tier: .new),
            MailItem(id: 6, mid: "<f6@example.com>", account: "iCloud", from: "Northwind Lettings", addr: "lettings@northwind.example.com",
                     subject: "Tenancy renewal: please sign by 10 December", ts: ago(19 * hour),
                     category: .other, kind: .people, matters: true, why: "Asks you to act · sign the renewal", needs: .action,
                     summary: "The renewal keeps the rent unchanged for twelve months. Sign both documents by 10 December or the tenancy rolls on monthly.",
                     summarised: true, files: ["renewal.pdf", "inventory.pdf"], tier: .new, todo: true),
            MailItem(id: 7, mid: "<f7@example.com>", account: "Gmail", from: "Priya Raman", addr: "priya@example.com",
                     subject: "Photos from Sunday", ts: ago(30 * hour), category: .other, kind: .people, matters: true,
                     why: "From someone you write to", summarised: false,
                     snippet: "Here are the ones from the lake. The light was lovely in the afternoon, the kids are already asking when we can go back.",
                     files: ["lake-1.jpg", "lake-2.jpg", "lake-3.jpg"], tier: .new),

            // Recent: important this week, already seen. Seven, so five rows and "Show 2 more".
            MailItem(id: 2, account: "iCloud", from: "Harbour Dental", addr: "reception@harbour-dental.example.com",
                     subject: "Please confirm your check-up on 9 December", ts: ago(day + 3 * hour), unread: false,
                     category: .notification, kind: .people, matters: true, why: "Asks you to act · confirm the appointment", needs: .action,
                     summary: "A check-up is booked for 9 December at 14:20. Confirm or move it online.", summarised: true, tier: .recent, todo: true),
            MailItem(id: 8, account: "Gmail", from: "Daniel Novak", addr: "daniel@example.net", subject: "Re: Saturday dinner",
                     ts: ago(day + 8 * hour), unread: false, matters: true, why: "From someone you write to",
                     summary: "Daniel can bring dessert and asks if eight people is still the plan.", summarised: true, tier: .recent),
            MailItem(id: 9, account: "iCloud", from: "Riverside Primary", addr: "office@riverside.example.org",
                     subject: "Newsletter: nativity rehearsals, lost property and the December menu", ts: ago(2 * day), unread: false,
                     category: .newsletter, kind: .people, matters: true, why: "Family · school", summarised: true, tier: .recent),
            MailItem(id: 10, account: "Gmail", from: "Samuel Ortiz", addr: "samuel@essays.example.net",
                     subject: "On repair: why the second-hand shop is the most hopeful place in town", ts: ago(3 * day), unread: false,
                     category: .newsletter, kind: .content, matters: true, why: "Favourite writer · repair and craft", summarised: true, tier: .recent),
            MailItem(id: 11, account: "iCloud", from: "City Library", addr: "loans@library.example.org", subject: "Two books due back on Thursday",
                     ts: ago(3 * day + 5 * hour), unread: false, category: .notification, kind: .notification, matters: true,
                     why: "Due this week", summarised: true, tier: .recent),
            MailItem(id: 12, account: "Gmail", from: "Ana Lima", addr: "ana@example.com", subject: "Book club: next title?",
                     ts: ago(4 * day), unread: false, matters: true, why: "From someone you write to", summarised: true, tier: .recent),
            MailItem(id: 13, account: "iCloud", from: "Oakfield Surgery", addr: "noreply@oakfield.example.org", subject: "Your flu vaccination",
                     ts: ago(5 * day), unread: false, category: .notification, kind: .notification, matters: true,
                     why: "Health", summarised: true, tier: .recent),

            // Earlier: still important, older than a week.
            MailItem(id: 3, account: "iCloud", from: "Lena Fischer", addr: "lena@example.net", subject: "Notes from the planning meeting",
                     ts: ago(9 * day), unread: false, pinned: true, matters: true, why: "Pinned", summarised: true,
                     files: ["plan.docx"], tier: .earlier, todo: true),
            MailItem(id: 14, account: "Gmail", from: "Jonas Berg", addr: "jonas@example.com", subject: "Can you send me the address again?",
                     ts: ago(12 * day), unread: false, matters: true, why: "Waiting for your reply · Jonas Berg", needs: .reply,
                     summarised: true, tier: .earlier, todo: true),
            MailItem(id: 15, account: "iCloud", from: "Maya Chen", addr: "maya@letters.example.net", subject: "Small parks, big lives",
                     ts: ago(14 * day), unread: false, category: .newsletter, kind: .content, matters: true,
                     why: "Favourite writer · cities and childhood", summarised: true, tier: .earlier),
            MailItem(id: 16, account: "iCloud", from: "Riverside Primary", addr: "office@riverside.example.org", subject: "Parents' evening slots",
                     ts: ago(20 * day), unread: false, matters: true, why: "Family · school", summarised: true, tier: .earlier),
        ]

        // Held back, last seven days, by kind.
        let held: [(String, String, MailCategory, ItemKind, Int, Bool)] = [
            ("The Weekly Ledger", "Markets wrap: a calm week before the rate decision", .newsletter, .content, 3 * hour, true),
            ("Field Notes", "Issue 214: winter birds and where to find them", .newsletter, .content, day, true),
            ("Design Digest", "Ten small interfaces we liked this month", .newsletter, .content, 2 * day, false),
            ("Tech Briefing", "The week in chips, phones and batteries", .newsletter, .content, 4 * day, false),
            ("Cloud Drive", "Your storage is 80% full", .notification, .notification, 6 * hour, true),
            ("Calendar", "Weekly agenda for 1–7 December", .notification, .notification, day + 2 * hour, false),
            ("Sign-in alerts", "New sign-in on a Mac", .notification, .notification, 3 * day, false),
            ("Outdoor Co.", "Winter sale: up to 40% off jackets", .promotion, .shopping, 4 * hour, true),
            ("Paper & Ink", "New notebooks are here", .promotion, .shopping, 2 * day, false),
            ("Fresh Basket", "Your weekly offers", .promotion, .shopping, 5 * day, false),
            ("Corner Bookshop", "Receipt for your order #48213", .receipt, .shopping, day + 6 * hour, false),
            ("Metro Transit", "Your monthly travel statement", .receipt, .shopping, 4 * day, false),
            ("Parcel Express", "Your parcel arrives tomorrow between 10:00 and 13:00", .delivery, .shopping, 7 * hour, true),
            ("Home Goods", "Your order has shipped", .delivery, .shopping, 2 * day + 4 * hour, false),
            ("Survey Team", "Tell us how we did", .other, .notification, 3 * day + 2 * hour, false),
        ]
        for (n, h) in held.enumerated() {
            list.append(MailItem(id: Int64(17 + n), account: n % 2 == 0 ? "iCloud" : "Gmail", from: h.0,
                                 addr: "news@" + h.0.lowercased().replacingOccurrences(of: " ", with: "").replacingOccurrences(of: "&", with: "and").replacingOccurrences(of: ".", with: "") + ".example.com",
                                 subject: h.1, ts: ago(h.4), unread: h.5, category: h.2, kind: h.3, summarised: true,
                                 snippet: "", tier: .held))
        }
        // Older than a week.
        let old: [(String, String, MailCategory)] = [
            ("The Weekly Ledger", "Markets wrap: rates hold steady", .newsletter),
            ("Cloud Drive", "Your photos from November", .notification),
            ("Outdoor Co.", "Last chance: autumn sale ends tonight", .promotion),
            ("Corner Bookshop", "Receipt for your order #47960", .receipt),
            ("Field Notes", "Issue 213: frost and fungi", .newsletter),
        ]
        for (n, o) in old.enumerated() {
            list.append(MailItem(id: Int64(40 + n), from: o.0, subject: o.1, ts: ago((9 + n * 3) * day), unread: false,
                                 category: o.2, kind: .content, summarised: true, tier: .heldOld))
        }
        // Later: snoozed until the weekend.
        list.append(MailItem(id: 50, from: "Elena Rossi", addr: "elena@example.net", subject: "Recipe you asked for",
                             ts: ago(2 * day), unread: false, matters: true, why: "From someone you write to", summarised: true,
                             later: Timestamp(now.timeIntervalSince1970) + 4 * 86400, tier: .recent))
        return list
    }()

    /// Synthetic HTML bodies for the reader.
    public static func body(_ item: MailItem) -> String? {
        switch item.id {
        case 1:
            return """
            <p>Dear parents,</p>
            <p>On Friday the class is going to the city museum to see the winter exhibition. We will leave school at 9:00 and walk back for lunch at 12:00.</p>
            <p>We still need <b>two more parents</b> to walk with the group. If you can help, please reply to this email by Wednesday.</p>
            <p>Children should bring a packed snack and a warm coat. There is no cost for the visit.</p>
            <p>Thank you,<br>Grace Okafor<br>Class teacher, Riverside Primary</p>
            <p><a href="https://riverside.example.org/trips">Trip guidance for parents</a></p>
            """
        case 4:
            return "<p>Hello swimmers and families,</p><p>From 8 December training moves to <b>Tuesday and Thursday at 17:30</b>. The full timetable is attached.</p><p>The winter gala is on 17 January. Entries close on 5 January.</p><p>Coach Sam</p>"
        case 5:
            return "<h2>The quiet streets</h2><p>Three neighbourhoods narrowed the streets around their schools last year. This essay follows what happened next.</p><p>Within a year, more children walked to school alone, and the shopkeepers on the way became informal lookouts…</p>"
        case 6:
            return "<p>Dear tenant,</p><p>Your tenancy ends on 31 December. The attached renewal keeps the rent unchanged for twelve months.</p><p>Please sign both documents by <b>10 December</b>. If we do not hear from you, the tenancy continues on a monthly basis.</p><p>Northwind Lettings</p>"
        default:
            return item.snippet.isEmpty ? nil : "<p>\(item.snippet)</p>"
        }
    }
}

/// Synthetic deliveries for the side panel until trackers arrive (M8).
public struct SidePanelEntry: Identifiable, Sendable, Hashable {
    public var id: Int64
    public var title: String
    public var status: String
    public var detail: String
    public var done: Bool
    public init(id: Int64, title: String, status: String, detail: String, done: Bool = false) {
        self.id = id; self.title = title; self.status = status; self.detail = detail; self.done = done
    }

    public static let fixtures: [SidePanelEntry] = [
        SidePanelEntry(id: 29, title: "Parcel Express", status: "Out for delivery · expected Wed 2 Dec", detail: "Order 5521-0937"),
        SidePanelEntry(id: 30, title: "Home Goods", status: "Shipped · expected Fri 4 Dec", detail: "Order HG-20417"),
        SidePanelEntry(id: 27, title: "Corner Bookshop", status: "Delivered", detail: "Order #48213", done: true),
    ]
}
