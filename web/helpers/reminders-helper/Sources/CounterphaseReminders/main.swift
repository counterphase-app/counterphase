import Foundation
import RemindersHelperCore

// Entry point for CounterphaseReminders.app.
// Speaks newline-delimited JSON over a local Unix socket (--socket <path>),
// verifies peer UID via getpeereid, accepts only status/list/complete/uncomplete/create/update/delete,
// and exits after 60 s idle. Zero network code or entitlements.

func parseSocketArg(_ args: [String]) -> String? {
    var index = 1
    while index < args.count {
        if args[index] == "--socket", index + 1 < args.count {
            return args[index + 1]
        }
        index += 1
    }
    return nil
}

guard let socketPath = parseSocketArg(CommandLine.arguments), !socketPath.isEmpty else {
    FileHandle.standardError.write(Data("Usage: counterphase-reminders --socket <path>\n".utf8))
    exit(2)
}

let store = EventKitRemindersStore()
let dispatcher = HelperDispatcher(store: store)
let server = UnixSocketServer(socketPath: socketPath, dispatcher: dispatcher, idleTimeoutSeconds: 60.0)

do {
    try server.run()
    exit(0)
} catch {
    FileHandle.standardError.write(Data("CounterphaseReminders error: \(error)\n".utf8))
    exit(1)
}
