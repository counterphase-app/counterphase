// The last step of "Add an agent…": what was just saved, in one line, and the one thing worth doing next. Saving and
// copying are separate (owner, 5 December 2026: "there's no OK or save or anything to indicate set up is done or
// saved"): Add and Connect save; Copy request only copies; Done closes. The step is read from the saved row, so it
// says what is true, not what was clicked.

import Foundation
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch

public struct AgentFinish: Sendable, Hashable {
    public enum Action: String, Sendable, Hashable { case copyRequest, setUpPush, setUpEmail, allow, edit, done }

    public struct Button: Sendable, Hashable {
        public var title: String
        public var action: Action
        public var help: String
        public init(_ title: String, _ action: Action, help: String = "") { self.title = title; self.action = action; self.help = help }
    }

    /// "Muse is saved."
    public var title: String
    /// What to do next, or the question the coloured button answers: "Let it email you updates?"
    public var line: String?
    /// The detail behind the line, on hover.
    public var lineHelp: String?
    /// What the last action said: "Copied. Paste it into Muse; there is no key in it."
    public var note: String?
    /// Something is under way ("Checking that Hermes answers"): the working dots show beside it.
    public var working: String?
    /// The line is a problem to fix, not a next step.
    public var problem = false
    /// The coloured button, when there is something worth doing now.
    public var primary: Button?
    /// Done, or Not now: closes the step. Whatever was saved stays saved.
    public var secondary = Button("Done", .done)
    /// The words Copy request copies, shown faintly so "this" is not a mystery.
    public var request: String?
    /// What the agent needs on its own side (AgentNeeds.swift), where something applies.
    public var needs: AgentNeeds?

    public init(title: String, line: String? = nil, note: String? = nil, working: String? = nil, problem: Bool = false,
                primary: Button? = nil, secondary: Button = Button("Done", .done), request: String? = nil) {
        self.title = title; self.line = line; self.note = note; self.working = working; self.problem = problem
        self.primary = primary; self.secondary = secondary; self.request = request
    }
}

extension SettingsModel {
    /// The row the finish step is about.
    public var finishingRow: AgentConnection? {
        guard case .finish(let key) = agentsState.adding else { return nil }
        return agentRows.first { $0.key == key }
    }

    /// The agent's request to send updates, waiting for Allow: by its helper's id, the id it emails as, or its name.
    public func pendingRequest(_ row: AgentConnection) -> PushAgentRecord? {
        services.push?.requests.first { r in
            r.id == row.pushID || r.id == row.mail?.agent || PushAgentsModel.rowKey(r.id) == row.key || PushAgentsModel.rowKey(r.name) == row.key
        }
    }

    /// What the finish step says for a row, with what the agent needs on its own side (not after a failed check).
    public func agentFinish(_ row: AgentConnection) -> AgentFinish {
        var f = finishLines(row)
        if !f.problem { f.needs = AgentNeeds.of(row) }
        return f
    }

    private func finishLines(_ row: AgentConnection) -> AgentFinish {
        let name = row.name, note = agentsState.finishNote
        if row.isDropFolder {
            return AgentFinish(title: "The folder is added.", line: "Counterphase reads the status lines your agent appends there. It never writes to it.")
        }
        // An assistant known by the address it writes from: saved; the request is the owner's to paste.
        if let m = row.mail, m.trust == .sender {
            // Its instructions went to its own address: nothing for the owner to paste.
            if m.setupMailed != nil {
                var f = AgentFinish(title: "\(name) is saved.", line: "Counterphase emailed \(name) its set-up. " + AgentMailPromise.line(name),
                                    note: note)
                f.lineHelp = AgentMailPromise.help(name) + " Its first email asks you to allow it."
                return f
            }
            return AgentFinish(title: "\(name) is saved.", line: "Paste this into \(name). Its first email asks you to allow it.", note: note,
                               primary: .init("Copy request", .copyRequest, help: "Copies the instructions for \(name): a subject and three status words. No key."),
                               request: emailRequest(row))
        }
        // An address and a key: saved at once, then checked.
        if let c = row.dispatch.first, let dispatch = services.dispatch {
            if dispatch.testing.contains(c.id) {
                return AgentFinish(title: "\(name) is saved.", working: "Checking that it answers")
            }
            let refused: String? = c.lastTest.flatMap { $0.capabilities.runs ? nil : "\(name) answered, but doesn't take requests at this address." }
            if let problem = dispatch.testProblems[c.id] ?? refused {
                return AgentFinish(title: "\(name) is saved, but the check failed.", line: problem.hasSuffix(".") ? problem : problem + ".", problem: true,
                                   primary: .init("Edit", .edit, help: "Back to its address and key"))
            }
            var f = AgentFinish(title: "\(name) is connected.", note: note)
            if agentsState.sendingEmailSetup == row.key { f.working = "Sending to \(name)"; return f }
            if agentsState.readingKey == row.key { f.working = "Reading its key from its reply"; return f }
            return updatesOffer(row, into: f)
        }
        // On this Mac: nothing to check. Coding agents take hand-overs or run directly from Agents → +.
        var f = AgentFinish(title: "\(name) is added.", note: note)
        if row.known?.handoff != nil {
            if row.installed {
                if StoreKnowledgeServices.loadSettings(store).handoverEnabled {
                    f.title = "\(name) is added. Hand to agent (⇧A) opens it."
                } else {
                    f.line = "Run it from Agents → +, or turn on Hand to agent."
                }
            } else {
                f.line = "Its app wasn't found on this Mac, so Hand to agent can't open it yet."
            }
        }
        return updatesOffer(row, into: f)
    }

    /// The question under the title: how the agent tells the owner it needs them, when that is not set up yet.
    private func updatesOffer(_ row: AgentConnection, into finish: AgentFinish) -> AgentFinish {
        var f = finish
        let name = row.name
        if let asking = pendingRequest(row) {
            f.line = "\(asking.name) asks to send you updates."
            f.primary = .init("Allow", .allow, help: "Nothing it sent is shown until you allow it.")
            return f
        }
        if row.remote {
            if let m = row.mail {
                f.line = m.trust == .signed && m.fingerprint == nil ? "Waiting for its key. Counterphase reads it from its reply."
                    : m.last == nil ? "Waiting for its first email." : "It emails you its updates."
                if m.setupMailed != nil {
                    f.line = "Counterphase emailed \(name) its set-up. " + AgentMailPromise.line(name)
                    f.lineHelp = AgentMailPromise.help(name)
                }
                return f
            }
            guard services.push != nil else { return f }
            guard updateAddress != nil else { f.line = "Add a mail account to let it email you updates."; return f }
            guard canSendEmailSetup(row) else { return f }
            f.line = "Let it email you updates?"
            f.primary = .init("Set up for me", .setUpEmail,
                              help: "Sends \(name) the instructions through its API. It makes its own key pair and replies with the public half. Nothing secret is sent.")
            f.secondary = .init("Not now", .done, help: "\(name) stays connected. Set this up later from its row.")
            return f
        }
        if row.pushing { f.line = f.line ?? "It tells you when it needs you."; return f }
        guard row.pushID != nil, row.known != nil, services.push != nil, f.line == nil else { return f }
        f.line = "Let it tell you when it needs you?"
        f.primary = .init("Set up for me", .setUpPush,
                          help: "Choose \(name)'s folder and Counterphase adds its hooks there. Nothing else in the folder changes.")
        return f
    }

    /// A button on the finish step.
    public func finishAction(_ action: AgentFinish.Action) {
        guard let row = finishingRow else { cancelAddingAgent(); return }
        switch action {
        case .done: cancelAddingAgent()
        case .copyRequest: copyEmailSetup(row)
        case .setUpPush: setUpPushForMe(row)
        case .setUpEmail: sendEmailSetup(row)
        case .allow: allowAgent(row)
        case .edit:
            // Back to the address and key, on the saved connection.
            guard let c = row.dispatch.first, let dispatch = services.dispatch else { return }
            dispatch.edit(c.id)
            agentsState.finishNote = nil
            agentsState.adding = .remote
        }
    }
}
