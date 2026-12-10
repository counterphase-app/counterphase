// Agent questions, slice 5: Settings → Agents → T3 Code → Allow replies (owner, 4 December 2026). Opt-in. The owner
// issues a key in Terminal (the sandboxed app cannot run T3 Code's command line) and pastes it; it lives in the Keychain
// only, is read at send time, and turning Allow replies off deletes it. Without a key, questions show in full with Open.

import Foundation

public enum T3ReplyKey {
    /// The Keychain account (service: Counterphase's).
    public static let account = "t3code.replyKey"

    /// The command the owner runs. Read and operate are the scopes a reply needs; 30 days, then Allow replies again.
    public static let issueCommand =
        "~/.t3/bin/t3 auth session issue --scope orchestration:read --scope orchestration:operate --ttl 30d --label Counterphase --token-only"

    /// A pasted key, trimmed; nil when it cannot be one (empty, spaces inside, or far too long).
    public static func clean(_ pasted: String) -> String? {
        let key = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty, key.count <= 4_096, !key.contains(where: { $0.isWhitespace }) else { return nil }
        return key
    }
}

extension T3Replier {
    /// The live replier for a granted userdata folder. `token` is read at each send, so forgetting the key stops
    /// replies at once.
    public static func live(grant: GrantedPath, token: @escaping @Sendable () -> String?) -> T3Replier {
        T3Replier(
            respond: { thread, request, answers in
                guard let key = token() else { return .unauthorised }
                return await T3ReplyClient.granted(grant).respond(token: key, thread: thread, request: request, answers: answers)
            },
            stillWaiting: { thread, request in
                grant.withAccess { url in
                    var isDir: ObjCBool = false
                    FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir)
                    let file = isDir.boolValue ? url.appending(path: "statev2.sqlite") : url
                    return T3StateReader.isPending(path: file.path, thread: thread, request: request)
                }
            },
            send: { thread, text in
                guard let key = token() else { return .unauthorised }
                return await T3ReplyClient.granted(grant).send(token: key, thread: thread, text: text)
            },
            settle: { thread, settled in
                guard let key = token() else { return .unauthorised }
                return await T3ReplyClient.granted(grant).settle(token: key, thread: thread, settled: settled)
            })
    }
}

extension T3ReplyClient {
    /// A client that reads T3 Code's runtime descriptor inside the folder grant; the reply itself goes over loopback.
    public static func granted(_ grant: GrantedPath) -> T3ReplyClient {
        T3ReplyClient(runtime: {
            grant.withAccess { url in
                var isDir: ObjCBool = false
                FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir)
                return T3Runtime.read(userdata: isDir.boolValue ? url : url.deletingLastPathComponent())
            }
        })
    }
}

extension T3StateReader {
    /// Whether a request is still pending in T3 Code's store: nil when it cannot be read (then the send goes ahead and
    /// T3 Code itself says if the request has gone).
    static func isPending(path: String, thread: String, request: String) -> Bool? {
        guard let db = try? ReadOnlySQLite.open(path), ["runtime_request_id", "thread_id", "status"].allSatisfy(db.columns(requests).contains),
              let rows = try? db.rows("SELECT status FROM \(requests) WHERE runtime_request_id = ? AND thread_id = ?", [request, thread])
        else { return nil }
        guard let status = rows.first?[0] as? String else { return false }
        return status == "pending"
    }
}
