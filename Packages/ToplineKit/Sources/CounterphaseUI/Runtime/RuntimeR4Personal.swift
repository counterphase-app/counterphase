// R4 wiring: personal agents. The posts folder is rescanned on launch (the first cycle), on wake and activation when
// stale, every two minutes with the Agents refresh, and when Settings changes pairing or folders (the sources signal). Keys come from the Keychain; the
// `[[personal_agents]]` table of counterphase.toml is applied in memory.

import Foundation
import AppKit
import CounterphaseConfig
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
import ToplineSecrets

/// The latest `[[personal_agents]]`, readable off the main actor.
final class PersonalSpecsBox: @unchecked Sendable {
    private let lock = NSLock()
    private var specs: [PersonalAgentSpec] = []
    func set(_ s: [PersonalAgentSpec]) { lock.withLock { specs = s } }
    func get() -> [PersonalAgentSpec] { lock.withLock { specs } }
}

extension CounterphaseRuntime {
    func configurePersonalAgents() {
        let keychain = KeychainStore.counterphase
        personalSpecs.set(config.values.personalAgents)
        let box = personalSpecs
        let engine = PersonalAgentsEngine(store: store, key: { id in (try? keychain.get(PersonalAgent.keyAccount(id))) ?? nil },
                                          calendar: deps.calendar, specs: { box.get() })
        let model = PersonalAgentsModel(engine: engine, now: deps.now, calendar: deps.calendar)
        model.openSettings = { [weak self] in self?.showSettings(.agents) }
        model.openMail = { [weak self] id in self?.shell.openMail(id: id) }
        model.judge = shell.agents.noiseJudge   // noise cancellation's sorting model (RuntimeTracking.swift)
        configureMailAssistants(model.assistants)
        shell.agents.personal = model
        model.taught = shell.taught             // What you've taught: More, Less and Never on updates
        model.setRules(shell.taught.rules)
        shell.brief.personal = model
        // Dismiss on an agent's post: gone at once, with the Brief's Z (7 December 2026).
        model.onDismiss = { [weak brief = shell.brief] name in brief?.personalDismissed(name) }
        // Wake: the sources refresh rescans the posts folder when it is stale (RuntimeSources.swift).
    }

    /// Personal agents that email (MailAssistants.swift). Open and Reply go through Mail's own reader and reply box; nothing
    /// is sent without the owner.
    func configureMailAssistants(_ assistants: MailAssistantsModel) {
        assistants.store = store
        assistants.now = deps.now
        assistants.load()
        assistants.openMail = { [weak self] id in self?.shell.openMail(id: id) }
        assistants.openItem = { [weak self] item in
            guard let self else { return }
            self.shell.openMail(item)
            self.loadLiveCopy(item)
        }
        // An archived answer is not in Mail's list: it is opened from the store first, and the reply box follows
        // once it is in the reader.
        assistants.reply = { [weak self] id in
            self?.shell.openMail(id: id) { [weak self] item in self?.shell.mail.startReply(item) }
        }
        assistants.changed = { [weak self] in
            guard let self else { return }
            self.shell.mail.hiddenSenders = assistants.hiddenSenders
            self.updateAgentsConnected()
            self.track { [weak self] in
                guard let self else { return }
                self.shell.brief.update(await self.briefInputs(fetchCalendar: false))
            }
        }
        shell.mail.hiddenSenders = assistants.hiddenSenders
    }

    /// The inbox reader uses its local cache. For historical mail, read a live copy on demand when needed (read-only,
    /// bounded, kept in memory). One read at a time per mail.
    func loadLiveCopy(_ item: MailItem) {
        guard item.id > 0, bodies[item.id] == nil, !liveReads.contains(item.id), let sync = deps.sync as? MailSync else { return }
        liveReads.insert(item.id)
        let data = data
        track { [weak self] in
            defer { self?.liveReads.remove(item.id) }
            let cached = try? await Task.detached { try data.bodyDocument(item.id, remoteImages: false) }.value
            guard cached == nil, !Task.isCancelled,
                  let raw = try? await sync.readStoredMessage(id: item.id, accountID: item.account),
                  let self, self.shell.mail.openID == item.id, !Task.isCancelled else { return }
            let doc = await Task.detached { MessageRender.document(raw: raw, remoteImages: false) }.value
            guard self.shell.mail.openID == item.id, !Task.isCancelled else { return }
            self.bodies[item.id] = doc.html
            self.hiddenImages[item.id] = doc.hidden
        }
    }

    /// The store's mail, for the assistants' cards and detection; Mail leaves their senders out of its lists.
    func assistantMail(_ items: [MailItem]) {
        guard let assistants = shell.agents.personal?.assistants else { return }
        assistants.update(mail: items)
        let hidden = assistants.hiddenSenders
        if shell.mail.hiddenSenders != hidden { shell.mail.hiddenSenders = hidden }
    }

    /// counterphase.toml changed `[[personal_agents]]`, or a caller outside Settings: the sources signal.
    public func personalAgentsChanged() { sources.post(.personalAgents()) }

    /// Rescans the posts folder now with the latest `[[personal_agents]]`.
    func rescanPersonalAgents() async {
        personalSpecs.set(config.values.personalAgents)
        updateAgentsConnected()
        guard let personal = shell.agents.personal else { return }
        shell.activity.set(.agents, "posts", ActivityText.readingAgentPosts)
        await personal.refresh()
        shell.activity.set(.agents, "posts", nil)
    }
}
