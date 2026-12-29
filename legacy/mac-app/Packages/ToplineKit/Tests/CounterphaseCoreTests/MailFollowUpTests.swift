// Track (W), the pure parts: telling an automatic reply from a real one (a table of synthetic replies in five
// languages), guessing the mode, working-day arithmetic, the chooser's times, the watcher, the Brief's card lifetime
// and the fixed chase sentence. Every name and address is made up (Acme Repairs, Ada). "Now" is Wed 9 Dec 2026, London.

import Testing
import Foundation
@testable import CounterphaseCore

private enum Clock {
    static var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        c.locale = Locale(identifier: "en_GB")
        return c
    }
    static func date(_ day: Int, _ hour: Int = 10, _ minute: Int = 0, month: Int = 12) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: month, day: day, hour: hour, minute: minute))!
    }
    /// Wednesday 9 December 2026, 10:00.
    static let now = date(9)
    static func ts(_ d: Date) -> Timestamp { Timestamp(d.timeIntervalSince1970) }
    static func dayString(_ d: Date) -> String {
        let f = DateFormatter(); f.calendar = calendar; f.timeZone = calendar.timeZone; f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "EEE d MMM HH:mm"
        return f.string(from: d)
    }
}

@Suite struct MailFollowUpAutoReplyTests {
    /// (subject, opening, from) of automatic replies across English, French, German, Spanish and Italian.
    static let automated: [(String, String, String)] = [
        ("Automatic reply: Boiler repair booking", "Thank you for your message.", "bookings@acme-repairs.example"),
        ("Re: Boiler repair booking", "Your enquiry has been received and will be reviewed during office hours.", "bookings@acme-repairs.example"),
        ("Out of Office: Boiler repair", "I am out of the office until Monday.", "ada@acme-repairs.example"),
        ("Re: Invoice 2231", "I'm out of the office with limited access to email.", "ada@acme-repairs.example"),
        ("We have received your request", "A member of our team will be in touch.", "help@acme-repairs.example"),
        ("Thank you for contacting Acme Repairs", "Someone will reply soon.", "help@acme-repairs.example"),
        ("Ticket received: #4821", "Hello, we got it.", "support@acme-repairs.example"),
        ("Re: Booking", "This is an automated message, please do not reply.", "info@acme-repairs.example"),
        ("Re: Booking", "Do not reply to this email; it is not monitored.", "info@acme-repairs.example"),
        ("Re: Booking", "We aim to respond within 5 working days.", "info@acme-repairs.example"),
        ("Re: Booking", "Thanks for contacting us. Your reference number is 1234.", "info@acme-repairs.example"),
        ("Auto-Reply: Booking", "Hello", "ada@acme-repairs.example"),
        ("Automated response", "Hello", "ada@acme-repairs.example"),
        ("Re: Booking", "Thanks!", "no-reply@acme-repairs.example"),
        ("Re: Booking", "Thanks!", "noreply@acme-repairs.example"),
        ("Re: Booking", "Thanks!", "donotreply@acme-repairs.example"),
        ("Undeliverable: Booking", "Delivery has failed to these recipients.", "postmaster@mail.example"),
        ("Mail delivery failed: returning message to sender", "This message was created automatically.", "mailer-daemon@mail.example"),
        // French
        ("Réponse automatique : Réservation", "Bonjour", "ada@reparations.example"),
        ("Absence du bureau", "Je suis absent jusqu'au lundi.", "ada@reparations.example"),
        ("Re: Réservation", "Nous avons bien reçu votre demande.", "contact@reparations.example"),
        ("Re: Réservation", "Ceci est une réponse automatique.", "contact@reparations.example"),
        // German
        ("Automatische Antwort: Termin", "Hallo", "ada@reparatur.example"),
        ("Abwesenheitsnotiz: Termin", "Ich bin derzeit nicht im Büro.", "ada@reparatur.example"),
        ("Re: Termin", "Wir haben Ihre Anfrage erhalten.", "service@reparatur.example"),
        ("Eingangsbestätigung", "Danke.", "service@reparatur.example"),
        // Spanish
        ("Respuesta automática: Cita", "Hola", "ada@reparaciones.example"),
        ("Fuera de la oficina", "Estoy fuera de la oficina hasta el lunes.", "ada@reparaciones.example"),
        ("Re: Cita", "Hemos recibido su solicitud.", "info@reparaciones.example"),
        // Italian
        ("Risposta automatica: Appuntamento", "Ciao", "ada@riparazioni.example"),
        ("Fuori ufficio", "Sono fuori ufficio fino a lunedì.", "ada@riparazioni.example"),
        ("Re: Appuntamento", "Abbiamo ricevuto la sua richiesta.", "info@riparazioni.example"),
    ]

    /// Replies a person wrote: these close a tracker.
    static let human: [(String, String, String)] = [
        ("Re: Boiler repair booking", "Hi, we can come on Thursday at 9. Does that work?", "ada@acme-repairs.example"),
        ("Re: Invoice 2231", "Paid this morning, thanks for the reminder.", "ada@example.org"),
        ("Re: Réservation", "Bonjour, jeudi à 9h nous convient.", "ada@reparations.example"),
        ("Re: Termin", "Donnerstag passt gut, bis dann.", "ada@reparatur.example"),
        ("Re: Cita", "El jueves nos va bien.", "ada@reparaciones.example"),
        ("Re: Appuntamento", "Giovedì va benissimo.", "ada@riparazioni.example"),
    ]

    @Test func automaticRepliesAreAlwaysAutomatic() {
        #expect(Self.automated.count >= 30)
        for (subject, opening, from) in Self.automated {
            let facts = ReplyFacts(fromAddr: from, subject: subject, snippet: opening)
            #expect(AutoReplyDetector.isAutomated(facts), "\(subject) / \(opening) / \(from)")
        }
    }

    @Test func peopleReplyingAreNotAutomatic() {
        for (subject, opening, from) in Self.human {
            let facts = ReplyFacts(fromAddr: from, subject: subject, snippet: opening)
            #expect(!AutoReplyDetector.isAutomated(facts), "\(subject) / \(opening): \(AutoReplyDetector.reasons(facts))")
        }
    }

    @Test func headersAloneMarkAnAutomaticReply() {
        let base = ReplyFacts(fromAddr: "ada@acme-repairs.example", subject: "Re: Booking", snippet: "Thursday works.")
        #expect(!AutoReplyDetector.isAutomated(base))
        var f = base; f.autoSubmitted = "auto-replied"
        #expect(AutoReplyDetector.reasons(f) == ["auto-submitted"])
        f = base; f.autoSubmitted = "no"
        #expect(!AutoReplyDetector.isAutomated(f), "Auto-Submitted: no is a person")
        f = base; f.precedence = "auto_reply"
        #expect(AutoReplyDetector.reasons(f) == ["precedence"])
        f = base; f.autoResponseSuppress = true
        #expect(AutoReplyDetector.reasons(f) == ["x-auto-response-suppress"])
        f = base; f.nullReturnPath = true
        #expect(AutoReplyDetector.reasons(f) == ["null-return-path"])
        f = base; f.report = true
        #expect(AutoReplyDetector.reasons(f) == ["delivery-report"])
    }

    @Test func storedFlagsRoundTrip() {
        let flags = AutoReplyFlags.flags(autoResponseSuppress: "OOF, AutoReply", returnPathRaw: "<>",
                                         contentType: "multipart/report; report-type=delivery-status")
        #expect(flags == AutoReplyFlags.responseSuppress | AutoReplyFlags.nullReturnPath | AutoReplyFlags.report)
        #expect(AutoReplyFlags.flags(autoResponseSuppress: nil, returnPathRaw: "<bounce@mail.example>", contentType: "text/plain") == 0)
        let facts = ReplyFacts(fromAddr: "ada@example.org", subject: "Re: x", snippet: "ok", autoSubmitted: "", precedence: "",
                               autoFlags: AutoReplyFlags.nullReturnPath)
        #expect(facts.nullReturnPath && !facts.report && !facts.autoResponseSuppress)
    }
}

@Suite struct MailFollowUpModeGuessTests {
    let cal = Clock.calendar

    @Test func sentMailAndMyLastWordWait() {
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(mine: true, text: "Could you send a quote?"), now: Clock.now, calendar: cal) == .waitingForReply)
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(lastIsMine: true), now: Clock.now, calendar: cal) == .waitingForReply)
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(replied: true, text: "please call"), now: Clock.now, calendar: cal) == .waitingForReply)
    }

    @Test func anAutomaticAcknowledgementWaits() {
        let input = FollowUpGuessInput(automated: true, text: "Your enquiry has been received and will be reviewed during office hours.")
        #expect(FollowUpModeGuess.guess(input, now: Clock.now, calendar: cal) == .waitingForReply)
    }

    @Test func anAskOrADateIsSomethingToDo() {
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(text: "Please return the signed form by Friday"), now: Clock.now, calendar: cal) == .action)
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(text: "The parts arrive tomorrow"), now: Clock.now, calendar: cal) == .action)
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(needsAction: true), now: Clock.now, calendar: cal) == .action)
    }

    @Test func nothingClearFollowsWhetherIEverWrote() {
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(text: "Lovely to see you"), now: Clock.now, calendar: cal) == .action)
        #expect(FollowUpModeGuess.guess(FollowUpGuessInput(text: "Lovely to see you", everWrote: true), now: Clock.now, calendar: cal) == .waitingForReply)
    }

    @Test func deadlinesTheMailNames() {
        let tomorrow = FollowUpDates.deadline(in: "Can you confirm tomorrow?", now: Clock.now, calendar: cal)
        #expect(tomorrow.map(Clock.dayString) == "Thu 10 Dec 09:00")
        let friday = FollowUpDates.deadline(in: "Please return it by Friday.", now: Clock.now, calendar: cal)
        #expect(friday.map(Clock.dayString) == "Fri 11 Dec 09:00")
        let wednesday = FollowUpDates.deadline(in: "Send it by Wednesday", now: Clock.now, calendar: cal)
        #expect(wednesday.map(Clock.dayString) == "Wed 16 Dec 09:00", "today's weekday means next week")
        #expect(FollowUpDates.deadline(in: "Thanks for lunch", now: Clock.now, calendar: cal) == nil)
    }
}

@Suite struct MailFollowUpWorkingDaysTests {
    let cal = Clock.calendar

    @Test func addsMondayToFridayOnly() {
        #expect(Clock.dayString(WorkingDays.add(2, to: Clock.date(9), calendar: cal)) == "Fri 11 Dec 08:00", "Wednesday + 2 is Friday")
        #expect(Clock.dayString(WorkingDays.add(2, to: Clock.date(11), calendar: cal)) == "Tue 15 Dec 08:00", "Friday + 2 is Tuesday")
        #expect(Clock.dayString(WorkingDays.add(2, to: Clock.date(12), calendar: cal)) == "Tue 15 Dec 08:00", "Saturday + 2 is Tuesday")
        #expect(Clock.dayString(WorkingDays.add(3, to: Clock.date(9), calendar: cal)) == "Mon 14 Dec 08:00")
        #expect(Clock.dayString(WorkingDays.add(1, to: Clock.date(31), calendar: cal)).hasPrefix("Fri 1 Jan"), "across the year")
    }

    @Test func tomorrowMorningAndNextWeek() {
        #expect(Clock.dayString(WorkingDays.tomorrowMorning(from: Clock.date(9), calendar: cal)) == "Thu 10 Dec 08:00")
        #expect(Clock.dayString(WorkingDays.tomorrowMorning(from: Clock.date(11), calendar: cal)) == "Mon 14 Dec 08:00", "Friday's tomorrow is Monday")
        #expect(Clock.dayString(WorkingDays.nextWeek(from: Clock.date(9), calendar: cal)) == "Mon 14 Dec 08:00")
        #expect(Clock.dayString(WorkingDays.nextWeek(from: Clock.date(14), calendar: cal)) == "Mon 21 Dec 08:00")
        #expect(Clock.dayString(WorkingDays.onWorkingDay(Clock.date(12), calendar: cal, hour: 9)) == "Mon 14 Dec 09:00")
    }

    @Test func theChoosersTimes() {
        let waiting = FollowUpTiming.choices(for: .waitingForReply, now: Clock.now, calendar: cal)
        #expect(waiting.map(\.title) == ["2 working days", "3 working days", "Next week", "Tomorrow morning"])
        #expect(waiting.map(\.number) == [1, 2, 3, 4])
        #expect(Clock.dayString(waiting[0].date) == "Fri 11 Dec 08:00")
        let action = FollowUpTiming.choices(for: .action, now: Clock.now, calendar: cal)
        #expect(action.first?.title == "Tomorrow morning")
        #expect(Clock.dayString(action[0].date) == "Thu 10 Dec 09:00")
        let deadline = Clock.date(11, 9)
        let onTheDay = FollowUpTiming.choices(for: .action, now: Clock.now, calendar: cal, deadline: deadline)
        #expect(onTheDay.map(\.title) == ["On the day", "Tomorrow morning", "2 working days", "Next week"])
        #expect(Clock.dayString(FollowUpTiming.stillWaiting(now: Clock.date(11), calendar: cal)) == "Wed 16 Dec 08:00")
        #expect(Clock.dayString(FollowUpTiming.composerDefault(now: Clock.now, calendar: cal)) == "Fri 11 Dec 08:00")
    }
}

@Suite struct MailFollowUpWatcherTests {
    let set = Clock.ts(Clock.date(7, 11))       // Monday 7 December, when I wrote

    func tracker(id: Int64 = 1, root: String = "boiler-1@me.example", addr: String = "bookings@acme-repairs.example") -> MailFollowUp {
        MailFollowUp(id: id, account: "personal", msgID: "boiler-1@me.example", threadRoot: root, subject: "Boiler repair booking",
                     counterparty: "Acme Repairs", counterpartyAddr: addr, dueAt: Clock.ts(Clock.date(9, 8)), createdAt: set)
    }

    func message(_ mid: String, root: String = "boiler-1@me.example", at: Date, from: String = "bookings@acme-repairs.example",
                 subject: String = "Re: Boiler repair booking", snippet: String, mine: Bool = false, account: String = "personal") -> FollowUpMessage {
        FollowUpMessage(mid: mid, account: account, root: root, ts: Clock.ts(at), mine: mine,
                        facts: ReplyFacts(fromAddr: from, subject: subject, snippet: snippet))
    }

    @Test func anAcknowledgementNeverCloses() {
        let ack = message("ack@acme-repairs.example", at: Clock.date(7, 11, 1),
                          snippet: "Your enquiry has been received and will be reviewed during office hours.")
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [ack], now: Clock.ts(Clock.now)).isEmpty)
        let ooo = message("ooo@acme-repairs.example", at: Clock.date(8), subject: "Out of office: Boiler repair booking", snippet: "Back Monday.")
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [ooo], now: Clock.ts(Clock.now)).isEmpty)
    }

    @Test func aPersonsReplyCloses() {
        let ack = message("ack@acme-repairs.example", at: Clock.date(7, 11, 1), snippet: "We have received your enquiry.")
        let real = message("real@acme-repairs.example", at: Clock.date(8, 14), from: "ada@acme-repairs.example",
                           snippet: "Hi, we can come on Thursday at 9.")
        let changes = FollowUpWatcher.evaluate([tracker()], messages: [real, ack], now: Clock.ts(Clock.now))
        #expect(changes == [.resolve(id: 1, by: "real@acme-repairs.example", at: Clock.ts(Clock.date(8, 14)))])
    }

    @Test func aThreadlessReplyFromTheSameAddressCloses() {
        let fresh = message("new@acme-repairs.example", root: "new@acme-repairs.example", at: Clock.date(8, 9),
                            subject: "Your booking", snippet: "Thursday 9am is booked for you.")
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [fresh], now: Clock.ts(Clock.now)).count == 1)
        // From somebody else, with no thread headers: not an answer.
        let other = message("other@else.example", root: "other@else.example", at: Clock.date(8, 9), from: "ada@else.example",
                            subject: "Lunch", snippet: "Lunch on Friday?")
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [other], now: Clock.ts(Clock.now)).isEmpty)
    }

    @Test func olderMailOtherAccountsAndTheAnchorAreIgnored() {
        let before = message("before@acme-repairs.example", at: Clock.date(6), snippet: "Old news.")
        let elsewhere = message("x@acme-repairs.example", at: Clock.date(8), snippet: "Sure, Thursday.", account: "work")
        let anchor = message("boiler-1@me.example", at: Clock.date(8), snippet: "Hello")
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [before, elsewhere, anchor], now: Clock.ts(Clock.now)).isEmpty)
    }

    @Test func myOwnMessageReanchorsTheCount() {
        let mine = message("chase@me.example", at: Clock.date(9, 9), from: "me@me.example", snippet: "Any news?", mine: true)
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [mine], now: Clock.ts(Clock.now))
                == [.reanchor(id: 1, since: Clock.ts(Clock.date(9, 9)))])
        // A reply before my chase does not count twice; one after it closes.
        let answer = message("answer@acme-repairs.example", at: Clock.date(9, 9, 30), from: "ada@acme-repairs.example", snippet: "Sorry, Thursday!")
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [mine, answer], now: Clock.ts(Clock.now)).first
                == .resolve(id: 1, by: "answer@acme-repairs.example", at: Clock.ts(Clock.date(9, 9, 30))))
    }

    @Test func itGoesQuietInsteadOfNagging() {
        var t = tracker()
        t.snoozeCount = 3
        #expect(FollowUpWatcher.evaluate([t], messages: [], now: Clock.ts(Clock.now)) == [.expire(id: 1)])
        let old = tracker()
        #expect(FollowUpWatcher.evaluate([old], messages: [], now: set + 31 * 86_400) == [.expire(id: 1)])
        #expect(FollowUpWatcher.evaluate([tracker()], messages: [], now: Clock.ts(Clock.now)).isEmpty)
    }

    @Test func actionTrackersAreNotWatched() {
        var t = tracker()
        t.mode = .action
        let real = message("real@acme-repairs.example", at: Clock.date(8), from: "ada@acme-repairs.example", snippet: "Thanks!")
        #expect(FollowUpWatcher.evaluate([t], messages: [real], now: Clock.ts(Clock.now)).isEmpty)
    }
}

@Suite struct MailFollowUpSurfaceTests {
    let cal = Clock.calendar

    func t(_ id: Int64, due: Date, mode: MailFollowUpMode = .waitingForReply, created: Date = Clock.date(7)) -> MailFollowUp {
        MailFollowUp(id: id, account: "personal", msgID: "m\(id)@me.example", subject: "Boiler repair booking", counterparty: "Acme Repairs",
                     mode: mode, dueAt: Clock.ts(due), createdAt: Clock.ts(created))
    }

    @Test func briefCardsShowForThreeDaysThenFold() {
        let now = Clock.ts(Clock.now)
        let dueToday = t(1, due: Clock.date(9, 8)), dueMonday = t(2, due: Clock.date(7, 8)), dueLastWeek = t(3, due: Clock.date(4, 8))
        let notYet = t(4, due: Clock.date(11, 8)), action = t(5, due: Clock.date(9, 8), mode: .action)
        let all = [dueToday, dueMonday, dueLastWeek, notYet, action]
        #expect(FollowUpSurface.briefCards(all, now: now).map(\.id) == [2, 1])
        #expect(FollowUpSurface.folded(all, now: now).map(\.id) == [3])
        #expect(FollowUpSurface.waitingList(all, now: now).prefix(4).allSatisfy { $0.isDue(now: now) })
        #expect(FollowUpSurface.waitingLabel(all, now: now) == "Waiting · 5 · 4 due")
    }

    @Test func wordsOnTheCard() {
        let f = t(1, due: Clock.date(9, 8))
        #expect(f.noReplyLine(now: Clock.ts(Clock.now)) == "No reply from Acme Repairs · 2 days")
        #expect(FollowUpText.trackedLine(f, calendar: cal) == "Waiting on Acme Repairs · check Wed 9 Dec")
        #expect(FollowUpText.chase(f, calendar: cal)
                == "I'm following up on my message of Monday 7 December, below. Could you let me know where this stands?")
        #expect(FollowUpText.age(from: 0, to: 20 * 86_400) == "2 weeks")
        #expect(FollowUpText.reminderNotes(mid: "abc@example.test") == "From Counterphase: message://%3Cabc@example.test%3E")
        #expect(FollowUpText.reminderNotes(mid: "") == "")
    }
}

@Suite struct MailFollowUpTodoistTests {
    @Test func aTimedToDoSendsDueDatetimeSoTodoistsAlertFires() throws {
        let due = Clock.date(10, 9)
        let draft = TaskDraft(app: .todoist, title: "Send signed form to Ada", due: TaskDay(due, calendar: Clock.calendar),
                              link: URL(string: "message://%3Cform@example.test%3E"), dueAt: due)
        let r = try TodoistAPI.createRequest(draft, token: "synthetic-token")
        let body = String(decoding: r.httpBody ?? Data(), as: UTF8.self)
        #expect(body.contains(#""due_datetime":"2026-12-10T09:00:00Z""#))
        #expect(!body.contains("due_date\""), "a timed task sends the moment, not the day")
        let untimed = TaskDraft(app: .todoist, title: "Call the garage", due: TaskDay(due, calendar: Clock.calendar))
        let plain = String(decoding: try TodoistAPI.createRequest(untimed, token: "synthetic-token").httpBody ?? Data(), as: UTF8.self)
        #expect(plain.contains(#""due_date":"2026-12-10""#) && !plain.contains("due_datetime"))
    }
}
