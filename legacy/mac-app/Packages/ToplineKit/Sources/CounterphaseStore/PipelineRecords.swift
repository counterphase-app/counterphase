// The store half of the prototype's `pipeline.load`, and the sender key (`skey`) the decisions carry, so teaching
// events are written and read under the same key the pipeline's nudges use. Pure decisions stay in CounterphaseCore.

import CounterphaseCore
import Foundation
import GRDB

extension CounterphaseStore {
    /// Messages with where they are filed, as `pipeline.load`: roles, flags and places of live copies; roles of copies
    /// that left. Gmail's All Mail copy turns its labels into roles (\Inbox, \Sent, \Important, \Starred, else archive).
    /// A folder the prototype never reads (Drafts, Trash) counts as archive, as its `roles.get(…, 'archive')`.
    public func pipelineMessages() throws -> [PipelineMessage] {
        try db.read { db in
            var msgs: [Int64: PipelineMessage] = [:]
            var order: [Int64] = []
            for r in try Row.fetchAll(db, sql: "SELECT * FROM message ORDER BY id") {
                let id: Int64 = r["id"]
                order.append(id)
                msgs[id] = PipelineMessage(
                    id: id, mid: r["mid"], account: r["account"], ts: r["ts"], hdrTs: r["hdr_ts"], fromName: r["from_name"],
                    fromAddr: r["from_addr"], toAddrs: r["to_addrs"], ccAddrs: r["cc_addrs"], replyTo: r["reply_to"],
                    subject: r["subject"], inReplyTo: r["in_reply_to"], refs: r["refs"], listUnsub: r["list_unsub"] ?? 0,
                    listId: r["list_id"], precedence: r["precedence"], autoSubmitted: r["auto_submitted"], esp: r["esp"] ?? 0,
                    returnPath: r["return_path"], size: r["size"], snippet: r["snippet"])
                msgs[id]!.listUnsubPost = r["list_unsub_post"]
                msgs[id]!.listUnsubHost = r["list_unsub_host"]
            }
            // A draft (a copy only in Drafts, read for Ask and Search since 8 December 2026) is not mail yet: it never
            // reaches the pipeline, so it gets no lane, no Brief card and no count.
            var drafts = Set<Int64>(), placed = Set<Int64>()
            for r in try Row.fetchAll(db, sql: "SELECT msg_id, account, folder, role, flags, labels, gone_at FROM location ORDER BY rowid") {
                let id: Int64 = r["msg_id"]
                guard msgs[id] != nil else { continue }
                let stored: String = r["role"]
                if stored == FolderRole.drafts.rawValue { drafts.insert(id); continue }
                placed.insert(id)
                let role = FolderRole(rawValue: stored)?.pipelineRole ?? FolderRole.archive.rawValue
                let labels: String = r["labels"] ?? ""
                var roles = [role]
                if role == FolderRole.all.rawValue {
                    roles = Self.gmailLabelRoles.filter { labels.contains($0.label) }.map(\.role)
                    if roles.isEmpty { roles = [FolderRole.archive.rawValue] }
                }
                if (r["gone_at"] as Int?) != nil {
                    msgs[id]!.gone.append(contentsOf: roles)
                    continue
                }
                msgs[id]!.roles.formUnion(roles)
                msgs[id]!.flags.formUnion(((r["flags"] as String?) ?? "").split(separator: " ").map(String.init))
                let folder: String = r["folder"]
                msgs[id]!.where.append((r["account"] as String) + " · "
                                       + (role == FolderRole.all.rawValue ? roles.joined(separator: ", ") : folder))
            }
            return order.compactMap { id in drafts.contains(id) && !placed.contains(id) ? nil : msgs[id] }
        }
    }

    /// SQL over a `message m`: every copy is in a Drafts folder (a draft, not mail yet). Kept out of conversations,
    /// classification and attribution; Ask and Search still find it, labelled as a draft.
    public static let draftOnly = """
        (EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.role = 'drafts')
         AND NOT EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.role <> 'drafts'))
        """

    /// Gmail system labels and the roles `pipeline.load` gives them, in its order.
    static let gmailLabelRoles: [(label: String, role: String)] = [
        ("\\Inbox", "inbox"), ("\\Sent", "sent"), ("\\Important", "gm_important"), ("\\Starred", "starred"),
    ]

    /// The sender key the last pipeline run gave a message (`detail.skey`): the person behind a relay, else the address.
    /// Nil when the message has no decision yet.
    public func senderKey(msgID: Int64) throws -> String? {
        try senderKeys([msgID])[msgID]
    }

    /// Sender keys of several messages (those with a decision).
    public func senderKeys(_ ids: some Collection<Int64>) throws -> [Int64: String] {
        guard !ids.isEmpty else { return [:] }
        return try db.read { db in
            var out: [Int64: String] = [:]
            for r in try Row.fetchAll(db, sql: """
                SELECT msg_id, json_extract(detail, '$.skey') AS skey FROM decision
                WHERE msg_id IN (\(ids.map(String.init).joined(separator: ",")))
                """) {
                if let k = r["skey"] as String? { out[r["msg_id"]] = k }
            }
            return out
        }
    }
}
