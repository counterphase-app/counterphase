// The side panel's sections on the shell: what Needs a hand reads from the shell's own models, where its fix pills
// lead, and where Quick note's "Send to…" goes, each through a verb the app already has (the Reading list, the
// Knowledge folder, Send to agent, quick add in Upcoming). The runtime adds what only it knows (RuntimeExtras.swift).

import Foundation
import CounterphaseCore
import CounterphaseStore

extension ShellModel {
    func wireExtras() {
        let extras = self.extras
        extras.inputs = { [weak self] in self?.healthInputs() ?? HealthInputs(now: Date()) }
        extras.perform = { [weak self] fix in self?.perform(fix) }
        extras.send = { [weak self] note, to in self?.send(note, to: to) }
        extras.canSend = { [weak self] to, note in self?.canSend(note, to: to) ?? false }
        extras.sectionHidden = { [weak self] s in self?.focusTools.sectionHidden(s) }
    }

    /// The shell's part of the report, laid over the runtime's.
    func healthInputs() -> HealthInputs {
        let rt = extras.runtimeHealth
        var i = HealthInputs(now: mail.clock.now)
        i.timeZone = mail.clock.calendar.timeZone
        i.offline = rt.offline
        i.mail = rt.mail
        i.faults = faults
        i.assistant = rt.assistant
        i.assistantRouteProblem = rt.assistantRouteProblem
        i.summaryError = rt.summaryError
        i.assistantFailure = rt.assistantFailure
        i.fallback = rt.fallback
        // An on-device assistant with nothing to run: a download put off, paused or failed, or Apple Intelligence off.
        if mail.assistantPreparing { i.onDevice = extras.onDeviceWait() }
        i.sorter = modelChip
        switch reminders.phase {
        case .denied: i.reminders = .denied
        case .ready: i.reminders = .granted
        case .loading, .failed: i.reminders = nil
        }
        i.calendar = rt.calendar
        i.agents = (dispatch?.connections ?? []).map { AgentHealth(id: $0.id, name: $0.name, ok: $0.lastTest?.ok, checked: $0.lastTest?.checked) }
        i.feeds = rt.feeds
        return i
    }

    /// A coral dot on the title-strip button: the panel is closed and something needs a hand. The panel never opens
    /// itself.
    var showsNeedsHandDot: Bool { !showsSidePanel && !summaryOpen && extras.needsHand }

    /// The focus timer runs and the panel is closed: a small timer on the title-strip button, so it is never out of
    /// sight. The panel never opens itself.
    var showsTimerCue: Bool { !rightPanelOpen && focusTools.pomodoro.isRunning && extras.shows(.focusTimer) }

    var rightButtonHelp: String {
        if summaryOpen { return "Hide the Summary" }
        if showsSidePanel { return "Hide the side panel (])" }
        if showsTimerCue {
            let p = focusTools.pomodoro
            let until = p.until(at: p.now()).map { " " + $0 } ?? ""
            let hand = showsNeedsHandDot ? "; something needs a hand" : ""
            return "Show the side panel: \(p.stretch.title.lowercased())\(until)\(hand) (])"
        }
        if showsNeedsHandDot { return "Show the side panel: something needs a hand (])" }
        return tracking.tabLabel.map { "Show the side panel: \($0) (])" } ?? "Show the side panel (])"
    }

    /// ⌘⇧N: the panel opens (in place of the Summary, as `]` does) on Quick note, with the keyboard in its field.
    public func openQuickNote() {
        if !extras.shows(.notes) { extras.setShown(.notes, true) }
        if !showsSidePanel { toggleTracking() }
        extras.focusNote()
    }

    /// A fix pill.
    func perform(_ fix: HealthFix) {
        switch fix {
        case .settings(let pane): openSettings?(pane)
        case .syncNow: syncNow?()
        case .retrySummaries: retrySummaries?()
        case .downloadSorter: downloadClassifier?()
        case .downloadAssistant: extras.downloadOnDevice()
        case .systemSettings(let url): openLink(url, provenance: .appBuilt)
        case .web(let url): openLink(url, provenance: .untrusted)
        }
    }

    // MARK: Quick note → Send to…

    func canSend(_ note: QuickNote, to: QuickNoteDestination) -> Bool {
        switch to {
        case .readingList: note.link != nil
        case .knowledge: true
        case .agent: dispatch != nil
        case .reminder: upcoming.quickAdd != nil
        }
    }

    func send(_ note: QuickNote, to: QuickNoteDestination) {
        switch to {
        case .readingList:
            guard let url = note.link else { return }
            let item = SavedItem(ref: "note:" + note.id, kind: .article, title: note.title, source: url.host(percentEncoded: false) ?? "",
                                 url: url, text: note.text, saved: mail.clock.now)
            extras.noteStatus = readingList.save(item)
        case .knowledge:
            let name = "Note " + Self.noteStamp(note.created, calendar: mail.clock.calendar)
            let text = "---\ncreated: \(ISO8601DateFormatter().string(from: note.created))\nsource: Counterphase quick note\n---\n\n" + note.text + "\n"
            let folders = knowledge.folders
            Task { [weak self] in
                let written = await folders.write(text, named: name, role: .knowledge, ask: true,
                                                  reason: "Choose where notes are saved before the first one.")
                switch written {
                case .success: self?.extras.noteStatus = "Saved to your Knowledge folder"
                case .failure(let problem): self?.extras.noteStatus = problem.phrase(.knowledge)
                }
            }
        case .agent:
            // The note becomes a request in the bar of the agent used last; nothing is sent until Return there.
            guard dispatch != nil else { return }
            askAnAgent(text: note.text)
        case .reminder:
            guard let quick = upcoming.quickAdd else { return }
            select(.reminders)
            quick.text = note.title
            quick.focus()
        }
    }

    static func noteStamp(_ d: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "yyyy-MM-dd HHmm"
        return f.string(from: d)
    }
}
