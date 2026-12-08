// The menu bar's Item menu (command placement, Marc, 7 December 2026): the enabled commands for the selected or open
// item, from the same list as its bar, hover set and right-click menu (Components/ItemCommands.swift). Each title
// shows its plain key ("Archive (E)"); the keys work in the window as before and are never menu shortcuts, so a letter
// typed in a field stays a letter. The Mac's Help search finds "Ask about this mail…", "Hand to agent" and the rest.

import SwiftUI
import CounterphaseCore
import CounterphaseModels

extension ShellModel {
    /// The shell's services for the command lists (the views read the same ones from the environment).
    var commandServices: ItemCommandServices {
        var s = ItemCommandServices()
        s.knowledge = knowledgeActions
        s.taskApps = tasks
        s.teach = teach
        s.readLater = readLaterAction
        s.favourite = favouriteSenderAction
        s.focus = { [weak self] id in self?.openFocusReader(id) }
        s.ask = itemAsk
        s.askFromRow = { [weak self] subject in self?.askAbout(subject) }
        s.podcast = podcast
        return s
    }

    /// The selected or open item's commands on the current tab; nil with nothing to act on (or Focus reading open).
    public var itemCommands: ItemCommandList? {
        guard !focus.isOpen else { return nil }
        let s = commandServices
        switch tab {
        case .mail:
            return mail.current.map { MailCommands.list($0, model: mail, services: s, closeOut: mail.checkmark) }
        case .social:
            return social.current.map { item in
                let reader = social.openItem?.id == item.id ? FeedCommands.ReaderState(playsVideosHere: FeedVideoSetting.playsHere()) : nil
                return FeedCommands.list(item, model: social, services: s, reader: reader)
            }
        case .saved:
            guard !readingList.showingHighlights else { return nil }
            return readingList.selected.map { SavedCommands.list($0, model: readingList, services: s) }
        case .brief:
            if case .mail(let m)? = brief.selected { return BriefCardCommands.list(m, model: brief, services: s) }
            if case .reminder(let r)? = brief.selected { return BriefReminderCommands.list(r, model: brief, services: s) }
            if case .event(let e)? = brief.selected { return BriefEventCommands.list(e, model: brief, services: s) }
            return nil
        case .agents:
            guard let row = agents.selectedRow, let entry = agents.latest(of: row.key), entry.hasAnswer else { return nil }
            return AgentAnswerCommands.list(entry, model: agents)
        case .reminders:
            guard let it = upcoming.selected else { return nil }
            if let r = it.reminder { return UpcomingReminderCommands.list(r, item: it, model: upcoming, services: s) }
            if let e = it.event { return UpcomingEventCommands.list(e, item: it, model: upcoming, services: s) }
            return nil
        }
    }
}

/// The Item menu's contents, for `CommandMenu("Item")` in the app.
public struct ItemMenuCommands: View {
    var shell: ShellModel

    public init(shell: ShellModel) { self.shell = shell }

    public var body: some View {
        if let list = shell.itemCommands, !list.commands.isEmpty {
            ItemCommandMenu(list, showsKeys: true)
        } else {
            Button("No item selected") {}.disabled(true)
        }
    }
}
