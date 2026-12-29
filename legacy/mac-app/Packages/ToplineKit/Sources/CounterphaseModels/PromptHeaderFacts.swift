// Rules revision 2: the models see the bulk evidence the rules see. A first-person newsletter ("reply and tell me what
// you think") reads like a person to a model that only gets From, Subject and the text; the header facts say it went
// to a list. Facts only, from stored headers; no addresses beyond the List-Id's host.

import CounterphaseCore
import Foundation
import GRDB

public enum PromptHeaderFacts {
    /// The `message` columns `line(_:)` reads, for a SELECT on `message m`.
    public static let columns = "m.list_unsub, m.list_id, m.precedence, m.esp, m.return_path, m.from_addr, m.list_unsub_post, m.list_unsub_host"

    /// "Bulk: yes (mailing list) · …", or "" when the headers show no strong bulk evidence.
    public static func line(_ r: Row) -> String {
        verdict(r).promptLine
    }

    public static func verdict(_ r: Row) -> BulkVerdict {
        let input = CategoriserInput(listUnsub: r["list_unsub"] ?? 0, listId: r["list_id"], precedence: r["precedence"], esp: r["esp"] ?? 0,
                                     returnPath: r["return_path"], fromAddr: r["from_addr"], listUnsubPost: r["list_unsub_post"],
                                     listUnsubHost: r["list_unsub_host"])
        return Categoriser.bulkVerdict(input)
    }
}
