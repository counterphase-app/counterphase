// The Agents page and the rest of the app: View lands on an answer (`showAnswer(requestID:)`), Open item goes to the
// item in its own tab, ‹ Back returns to where the View came from, and Save to Reading list keeps an answer there.

import Foundation
import CounterphaseCore
import CounterphaseStore

extension ShellModel {
    /// The one entry point for a View elsewhere (the send toast, an item's chip, the Brief line): switches to Agents,
    /// selects that agent and opens that answer in Latest, with ‹ Back to the tab it came from.
    public func showAnswer(requestID id: String) {
        let from = tab
        select(.agents)
        agents.showAnswer(requestID: id, from: from == .agents ? nil : from)
    }

    /// Ask an Agent… (⇧⌘K) and a quick note sent to an agent: Agents, the agent used last selected, the keyboard in
    /// its bar (with `text` in it). Nothing floats; the request is written where its answer will be read.
    public func askAnAgent(text: String? = nil) {
        dispatch?.closeComposer()
        select(.agents)
        agents.askAnAgent(text: text)
    }

    /// An item by its knowledge key: a mail (Message-ID or "mail:<id>") in Mail's reader, a feed item in Feeds.
    public func openItem(key: String) {
        if key.hasPrefix("feed:") {
            let parts = key.split(separator: ":")
            guard parts.count == 3, let id = Int64(parts[2]) else { return }
            select(.social)
            social.reveal(id)
            return
        }
        if key.hasPrefix("mail:"), let id = Int64(key.dropFirst(5)) { openMail(id: id); return }
        openMail(mid: key)
    }

    /// Wires the Agents page to the shell (called once from the initialiser).
    func wireAgentsPage() {
        agents.openItemKey = { [weak self] key in self?.openItem(key: key) }
        agents.openAgentMail = { [weak self] id in self?.openMail(id: id) }
        agents.goBack = { [weak self] tab in self?.select(tab) }
        agents.saveAnswer = { [weak self] item in
            guard let self else { return nil }
            return self.readingList.saveReporting(item).text
        }
    }
}
