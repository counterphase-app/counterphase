// "Hand over and open" (⌘↩), for the hand-over sheet and the Send to agent window. In order:
//   1. With an item, the packet is saved in the Hand-overs folder. An unset folder becomes ~/Documents/Counterphase
//      (inside the sandbox's own allowance, so no grant is asked for) and is remembered; only if that cannot be made
//      does the setup sheet open. A missing folder is reported with Reconnect. A failed save hands nothing over.
//   2. The target's links are tried in order (Claude Code: the CLI link, then the desktop Code tab), each only when
//      Launch Services has a handler, each with a short pointer to the file (the item's text never goes in a URL).
//   3. If none opened: the fallback. The prompt copied (and the app opened for ⌘V when it is there), or, for a
//      command-line agent with no app, a command for Terminal. Reported as copied, never as done.
// The receipt lists only what happened. The trail records the status.

import Foundation
import CounterphaseDispatch

extension KnowledgeCenter {
    /// Hands `item` (or the prompt alone) to a coding target and says exactly what happened.
    /// When `payload` is provided (from the previewing composer or sheet), its exact bytes are delivered unchanged.
    @discardableResult
    public func deliver(_ item: HandoverItem?, includes: HandoverIncludes, prompt: String, target: HandoverTarget,
                        destination: AgentDestination? = nil, mode: HandoverMode? = nil, payload: HandoverPayload? = nil) async -> HandoverReceipt {
        let effectiveMode = payload?.mode ?? mode ?? services.settings.mode(for: target)
        let built = payload ?? HandoverPayload.build(item: item, includes: includes, prompt: prompt, targetLabel: target.label,
                                                     mode: effectiveMode, now: now(), limits: .of(target))
        let now = built.created
        let text = built.prompt
        let packet = built.packet
        var lines: [HandoverReceipt.Line] = []
        var file: URL?

        // 1. The file.
        if let item, let packet, target.writesFile {
            let name = HandoverPacket.fileName(item.subject, target: target, now: now)
            let folders = folders
            // Hand-over first: the default folder, made without a panel, before asking anything.
            if case .unset = folders.state(.handovers) { folders.useDefaultFolder(panel: false) }
            switch await folders.write(packet, named: name, role: .handovers, ask: true, reason: "Choose where hand-overs are saved before the first one.") {
            case .success(let url):
                file = url
                lines.append(.saved("Saved \(url.deletingLastPathComponent().lastPathComponent)/\(url.lastPathComponent)"))
            case .failure(let problem):
                let r = HandoverReceipt(status: .failed, lines: [.problem("Nothing was handed over: " + problem.phrase(.handovers, home: home))],
                                        failure: problem)
                finish(r, item: item, target: target)
                return r
            }
        }

        // 2. The links.
        var receipt = HandoverReceipt(status: .copied, lines: lines, file: file)
        switch target {
        case .clipboard:
            let copied = packet ?? text
            platform.copy(copied)
            receipt.lines.append(.copied(item == nil ? "Copied your prompt" : "Copied the prompt with the item"))
            receipt.copied = copied
        case .other:
            receipt.status = .saved
            receipt.lines.append(.next("An agent watching that folder picks it up"))
        case .chatgpt:
            // No API: the request and the item on the clipboard, short enough to paste, and ChatGPT opened for pasting.
            // Nothing is sent anywhere.
            let request = packet ?? text
            platform.copy(request)
            receipt.copied = request
            let found = platform.apps(HandoverTarget.chatGPTSearchIDs, HandoverTarget.chatGPTNames).map { (url: $0, name: platform.appName($0)) }
            if let app = HandoverTarget.chatGPTApp(found), platform.openAppAt(app) {
                receipt.app = app.path
            } else if let web = URL(string: "https://chatgpt.com"), platform.open(web) {
                receipt.link = web
            }
            receipt.lines.append(.copied("Copied and opened ChatGPT; nothing is sent. Paste it into your dot."))
        case .claudeCode, .claude, .codex, .t3Code:
            // Claude's chat cannot read files: it gets the reader's own prompt; the item goes on the clipboard.
            let linkPrompt = target == .claude || file == nil ? text : HandoverLinks.pointer(to: file!, mode: effectiveMode)
            var folder = file?.deletingLastPathComponent()
            if case .project(let name, let path, _) = destination {
                folder = URL(fileURLWithPath: path)
                if target == .t3Code {
                    // T3 Code's link picks the project only by its GitHub repository (HandoverLinks, verified on
                    // 0.1.14); without one the chat opens with no project and the receipt says to choose it there.
                    // The prompt also goes on the clipboard, as a backup. Nothing is sent: the reader presses Return.
                    let repo = destination?.t3Repository
                    if platform.handler(HandoverLinkKind.t3Code.probe) != nil,
                       let draft = HandoverLinks.url(.t3Code, prompt: linkPrompt, repository: repo), platform.open(draft) {
                        receipt.status = .opened
                        receipt.via = .t3Code
                        receipt.link = draft
                        platform.copy(linkPrompt)
                        receipt.copied = linkPrompt
                        receipt.lines += [.opened(HandoverReceipt.t3Opened(project: name, inProject: repo != nil)),
                                          .next(HandoverReceipt.nothingRuns), .copied(HandoverReceipt.alsoCopied)]
                        break
                    }
                    // The fallback: the prompt copied and the app opened. Never "done".
                    if linkPrompt.utf16.count > HandoverLinkKind.t3Code.limit {
                        receipt.lines.append(.problem("The prompt is too long for T3 Code's link"))
                    }
                    if let id = target.bundleID, platform.openApp(id) { receipt.app = id }
                    platform.copy(linkPrompt)
                    receipt.copied = linkPrompt
                    receipt.lines.append(.copied(HandoverReceipt.t3Copied(project: name)))
                    break
                }
            }
            if target == .t3Code, case .chat(_, let link) = destination {
                if linkPrompt.utf16.count <= HandoverLinkKind.t3Code.limit,
                   let draft = URL(string: link.absoluteString + "?prompt=" + HandoverLinks.encode(linkPrompt)), platform.open(draft) {
                    receipt.link = draft
                    receipt.via = .t3Code
                    receipt.status = .opened
                    receipt.lines += [.opened("Opened this chat with your prompt"), .next(HandoverReceipt.nothingRuns)]
                } else {
                    platform.copy(linkPrompt)
                    receipt.copied = linkPrompt
                    let opened = platform.open(link)
                    if opened { receipt.link = link }
                    receipt.lines.append(.copied(opened ? "Prompt copied. Paste it in this chat" : "Prompt copied. Open the selected chat and paste"))
                }
                break
            }
            var found = false
            var refused: [String] = []
            for kind in HandoverLinks.plan(target) {
                guard platform.handler(kind.probe) != nil else { continue }
                found = true
                guard let url = HandoverLinks.url(kind, prompt: linkPrompt, folder: folder) else {
                    refused.append("The prompt is too long for \(kind.place)'s link")
                    continue
                }
                guard platform.open(url) else { refused.append("\(kind.place) did not open the link"); continue }
                receipt.status = .opened
                receipt.link = url
                receipt.via = kind
                receipt.lines.append(.opened("Opened in \(kind.place)"))
                if target == .claude, let packet {
                    platform.copy(packet)
                    receipt.copied = packet
                    receipt.lines.append(.copied("Copied the item: paste it there with ⌘V"))
                }
                receipt.lines.append(.next(HandoverReceipt.nothingRuns))
                break
            }
            if receipt.status != .opened {
                // 3. The fallback.
                receipt.lines += refused.map { .problem($0) }
                fallback(&receipt, target: target, prompt: linkPrompt, packet: packet, file: file, appFound: found,
                         destination: destination, mode: effectiveMode)
            }
        }
        finish(receipt, item: item, target: target)
        return receipt
    }

    /// The prompt copied for pasting into the agent. A command-line agent with no app at all gets a Terminal command.
    private func fallback(_ r: inout HandoverReceipt, target: HandoverTarget, prompt: String, packet: String?, file: URL?, appFound: Bool,
                          destination: AgentDestination?, mode: HandoverMode) {
        let id = target.bundleID
        let hasApp = appFound || id.map(platform.hasApp) == true
        if !hasApp, case .project(let name, let path, _) = destination, target == .claudeCode || target == .codex {
            func quote(_ text: String) -> String { "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'" }
            let binary = target == .codex ? "codex" : "claude"
            let parts = [binary] + target.cliFlags(mode: mode) + ["--", quote(prompt)]
            let command = "cd " + quote(path) + " && " + parts.joined(separator: " ")
            platform.copy(command)
            r.copied = command
            r.lines.append(.copied("Command copied. Paste it into Terminal to start " + target.label + " in " + name))
            return
        }
        if !hasApp, target == .claudeCode || target == .codex, let file, let command = target.command(file: file, mode: mode) {
            platform.copy(command)
            r.copied = command
            r.lines.append(.copied("Command copied. Paste it into Terminal to start \(target.label)"))
            r.status = .copied
            return
        }
        let text = target == .claude ? (packet ?? prompt) : prompt
        platform.copy(text)
        r.copied = text
        if let id, platform.openApp(id) { r.app = id }
        r.lines.append(.copied("\(target == .claude && packet != nil ? "Prompt and item" : "Prompt") copied. Paste it into \(target.label)"))
        r.status = .copied
    }

    private func finish(_ r: HandoverReceipt, item: HandoverItem?, target: HandoverTarget) {
        guard let item else { return }
        services.recordHandover(item.subject, agent: target.rawValue, file: r.file?.lastPathComponent, status: r.status.rawValue,
                                via: r.via?.rawValue, ref: nil)
        services.log("handover:" + target.rawValue, ok: r.status != .failed)
        refreshRecent()
        refreshAvailability()
    }

    /// Open again: the same link, or the app after a fallback.
    public func openAgain(_ r: HandoverReceipt) {
        if let link = r.link, platform.open(link) { return }
        if let app = r.app {
            // ChatGPT is kept by its location (its id may be Codex's); other apps by bundle id.
            if app.hasPrefix("/") { _ = platform.openAppAt(URL(fileURLWithPath: app)) } else { _ = platform.openApp(app) }
        }
    }

    public func canOpenAgain(_ r: HandoverReceipt) -> Bool { r.link != nil || r.app != nil }

    /// The receipt's Reconnect folder… / Choose folder… button. True when a folder is ready to retry.
    public func fixFolder(_ problem: FolderProblem) async -> Bool {
        problem == .noFolder ? await folders.setUp(reason: "Choose where hand-overs are saved.") : await folders.reconnect(.handovers)
    }
}
