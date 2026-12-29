// Agent exchanges kept out of every inbox (7 December 2026; Marc: no clutter in Gmail or iCloud from the email back and
// forth with an agent). On each rebuild, the copies of mail exchanged with agents (their updates and replies, and the
// owner's own messages to them, the Sent copy included) are filed into a "Counterphase" folder on every connected
// account, made once if missing; on Gmail they get the Counterphase label and lose the Inbox label. Without the folder,
// inbox copies are archived. Only mail the per-message attribution gives to an agent moves, never the owner's. The
// guarded writer leaves no undo token, so the owner's Undo is untouched. With "Delete agent emails after 30 days" on
// (off by default), agent mail older than that in the Counterphase folder goes to Trash (never on Gmail).

import SwiftUI
import CounterphaseMail
import CounterphaseStore

/// The owner's one choice: delete agent emails after 30 days. Off by default.
public enum AgentMailKeep {
    public static let key = "agents.mail.delete_after_30_days"

    public static func deletesOld(_ store: CounterphaseStore) -> Bool { ((try? store.setting(key)) ?? nil) == "1" }
    public static func setDeletesOld(_ on: Bool, _ store: CounterphaseStore) throws { try store.setSetting(key, on ? "1" : nil) }
}

/// Which copies to file, and which to delete. Pure: the runtime runs it over `CounterphaseStore.agentExchangeCopies`.
public enum AgentMailPlan {
    /// Copies to file. Elsewhere: inbox and Sent copies not yet in the folder. Gmail (`gmail` accounts): one copy per
    /// message, the All Mail one when synced, unless it already carries the label.
    public static func toFile(_ copies: [AgentMailCopy], gmail: Set<String>) -> [AgentMailCopy] {
        var out: [AgentMailCopy] = []
        let groups = Dictionary(grouping: copies) { "\($0.msgID)|\($0.key.account)" }
        for key in groups.keys.sorted() {
            let group = groups[key]!
            guard let account = group.first?.key.account else { continue }
            if gmail.contains(account) {
                // Labelled and out of the inbox: done. Labelled but back in the inbox (Gmail puts a conversation back
                // there when it moves; 7 December 2026, four of Muse's copies sat in both): the Inbox label goes again.
                let labelled = group.contains { $0.labels.contains(AgentMailbox.name) || $0.labels.contains("\"\(AgentMailbox.name)\"")
                    || $0.key.folder == AgentMailbox.name }
                let inboxed = group.contains { $0.labels.contains("\\Inbox") || $0.role == .inbox }
                guard !labelled || inboxed else { continue }
                if let pick = group.first(where: { $0.role == .all }) ?? group.first(where: { $0.role == .inbox })
                    ?? group.first(where: { $0.role == .sent }) { out.append(pick) }
            } else {
                out += group.filter { ($0.role == .inbox || $0.role == .sent) && $0.key.folder != AgentMailbox.name }
            }
        }
        return out
    }

    /// Copies to delete: only with the setting on, only in the Counterphase folder, only older than 30 days, never on
    /// Gmail.
    public static func toDelete(_ copies: [AgentMailCopy], gmail: Set<String>, deletesOld: Bool, now: Int) -> [AgentMailCopy] {
        guard deletesOld else { return [] }
        let cutoff = now - AgentMailbox.keepDays * 86_400
        return copies.filter { $0.key.folder == AgentMailbox.name && !gmail.contains($0.key.account) && $0.ts < cutoff }
    }

    /// At most this many changes per pass, so the owner's own actions are never kept waiting long.
    public static let perPass = 12
}

/// Settings → Agents → Display: where agent emails are kept, and the 30-day deletion (off by default).
struct AgentMailFolderSetting: View {
    @Environment(\.apPalette) private var p
    var model: SettingsModel
    var tint: Color
    @State private var deletes = false
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Agent emails").font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink)
                InfoHover(text: "Your messages to agents, their updates and their replies are moved out of every inbox into a folder named \(AgentMailbox.name) on each account (a label on Gmail). Only mail Counterphase knows is an agent's moves, never yours. If the folder can't be made, they are archived instead.")
                Spacer(minLength: 8)
                Text("Kept in a \(AgentMailbox.name) folder").font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
            }
            HStack(spacing: 8) {
                Text("Delete agent emails after \(AgentMailbox.keepDays) days").font(.system(size: 13)).foregroundStyle(p.text)
                InfoHover(text: "Off by default. When on, agent emails older than \(AgentMailbox.keepDays) days in the \(AgentMailbox.name) folder go to Trash. Only agent mail, only in that folder; not on Gmail, whose agent label stays as it is.")
                Spacer(minLength: 8)
                GuidedSwitch("Delete agent emails after \(AgentMailbox.keepDays) days", on: Binding(get: { deletes }, set: { set($0) }))
            }
            if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(p.overdue) }
        }
        .onAppear { deletes = AgentMailKeep.deletesOld(model.services.store) }
    }

    private func set(_ on: Bool) {
        do {
            try AgentMailKeep.setDeletesOld(on, model.services.store)
            deletes = on
            problem = nil
        } catch {
            problem = "That could not be saved."
        }
    }
}
