// R2-B §2: runs a smart action, only on the reader's click or key. Privacy rules:
//   - an action that opens a page shows `↗ domain` on its pill and runs only for that one item;
//   - the first use of each destination (a web domain, Calendar, Reminders, the Markdown folder) asks once;
//   - every action is written to the content-free write log (action name and result only; never a URL, code or text);
//   - nothing runs automatically, and no network call is made here: links open in the reader's browser.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
#if os(macOS)
import AppKit
import AVFoundation
#endif

/// Pasteboard abstraction so sign-in codes are marked transient/concealed and auto-cleared cleanly in tests (S10).
@MainActor public protocol SmartPasteboard: AnyObject {
    @discardableResult
    func copy(_ string: String, concealed: Bool) -> Int
    func clearIfUnchanged(expectedChangeCount: Int)
}

@MainActor public final class SystemSmartPasteboard: SmartPasteboard {
    #if os(macOS)
    public static let transientType = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
    public static let concealedType = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
    #endif

    public init() {}

    @discardableResult
    public func copy(_ string: String, concealed: Bool) -> Int {
        #if os(macOS)
        let pb = NSPasteboard.general
        pb.clearContents()
        if concealed {
            let item = NSPasteboardItem()
            item.setString(string, forType: .string)
            item.setData(Data(), forType: Self.transientType)
            item.setData(Data(), forType: Self.concealedType)
            pb.writeObjects([item])
        } else {
            pb.setString(string, forType: .string)
        }
        return pb.changeCount
        #else
        return 0
        #endif
    }

    public func clearIfUnchanged(expectedChangeCount: Int) {
        #if os(macOS)
        let pb = NSPasteboard.general
        guard pb.changeCount == expectedChangeCount else { return }
        pb.clearContents()
        #endif
    }
}

@MainActor
public final class SmartActionRunner {
    let store: CounterphaseStore
    let data: RuntimeStore
    let reminders: any ReminderAdding
    weak var mail: MailViewModel?
    /// Asks before the first use of a destination: (title, message) → agreed. Replaced in tests.
    var confirm: @MainActor (String, String) -> Bool
    var now: () -> Date
    /// Pasteboard used by Copy code and Copy link (replaced in tests so the real pasteboard is untouched).
    var pasteboard: any SmartPasteboard = SystemSmartPasteboard()
    /// How long a copied sign-in code stays on the pasteboard before clearing if unchanged (S10).
    var codeClearDelay: Duration = .seconds(60)
    private(set) var codeClearTask: Task<Void, Never>?
    /// R4: Summarise and Hand to agent go to the shell's Knowledge coordinator.
    public var knowledge: (@MainActor (SmartAction.Kind, MailItem) -> Void)?
    /// After a change other screens must read back (a reminder added): the runtime re-reads Reminders and the Brief.
    public var changed: (@MainActor () async -> Void)?
    #if os(macOS)
    private let speech = AVSpeechSynthesizer()
    #endif

    public init(store: CounterphaseStore, mail: MailViewModel, reminders: any ReminderAdding = EventKitReminderWriter(),
                now: @escaping () -> Date = { Date() }) {
        self.store = store
        self.data = RuntimeStore(store)
        self.reminders = reminders
        self.mail = mail
        self.now = now
        self.confirm = SmartActionRunner.askWithAlert
    }

    var preferences: SmartPreferences {
        get { store.preference(SmartPreferences.key, default: SmartPreferences()) }
        set { try? store.setSetting(SmartPreferences.key, json: newValue) }
    }

    /// First use of a destination asks once; later uses go ahead.
    func consented(to action: SmartAction) -> Bool {
        guard let key = action.consentKey else { return true }
        if preferences.consented.contains(key) { return true }
        let (title, message) = Self.consentText(action)
        guard confirm(title, message) else { return false }
        var p = preferences
        p.consented.append(key)
        preferences = p
        return true
    }

    static func consentText(_ a: SmartAction) -> (String, String) {
        switch a.kind {
        case .openLink:
            ("Open \(a.destination ?? "this site") in your browser?",
             "Counterphase opens only this link, for this mail. Nothing else is sent. You will not be asked again for \(a.destination ?? "this site").")
        case .addToCalendar: ("Add invitations to Calendar?", "Counterphase hands this mail's invitation to Calendar, which asks before adding it.")
        case .remindMe: ("Add reminders to Reminders?", "Counterphase adds one reminder with the mail's subject and due date.")
        case .saveMarkdown: ("Save mail as Markdown?", "Counterphase writes this mail's text to a folder you choose, and only when you ask.")
        default: ("", "")
        }
    }

    public func run(_ action: SmartAction, on item: MailItem) {
        guard consented(to: action) else { mail?.status = "Nothing was done."; return }
        var ok = true
        switch action.kind {
        case .copyCode(let code):
            copyConcealedCode(code)
            mail?.status = "Code copied"
        case .copyLink(let url):
            copy(url.absoluteString)
            mail?.status = "Link copied"
        case .openLink(let url):
            ok = open(url)
            mail?.status = ok ? "Opened \(action.destination ?? "link") in your browser" : "Could not open the link"
        case .translate:
            mail?.beginTranslation(of: item, text: (try? data.plainText(item.id)) ?? item.snippet)
        case .read:
            // A newsletter cut short: Read opens the whole article (in-app, or the browser per Settings → Reading),
            // not the excerpt the mail carries.
            if mail?.openFullArticle(item) != true { mail?.openFocusReader(item.id) }
        case .listen:
            listen(item)
        case .saveMarkdown:
            ok = saveMarkdown(item)
        case .addToCalendar:
            ok = addToCalendar(item)
        case .remindMe(let iso):
            remind(item, iso: iso, action: action)
            return
        case .summarise, .handOver:      // R4: opens a panel or sheet; logged there when something leaves
            knowledge?(action.kind, item)
            return
        }
        log(action, item: item, ok: ok)
    }

    func log(_ action: SmartAction, item: MailItem, ok: Bool) {
        try? store.appendWriteLog(WriteLogEntry(ts: Timestamp(now().timeIntervalSince1970), account: item.account, folder: "", uid: nil,
                                                action: action.logName, result: ok ? "ok" : "failed"))
    }

    // MARK: Actions

    func copy(_ s: String) {
        codeClearTask?.cancel()
        codeClearTask = nil
        pasteboard.copy(s, concealed: false)
    }

    /// Copies a one-time sign-in code with TransientType + ConcealedType markers and clears it after
    /// `codeClearDelay` if nothing else was copied in the meantime (S10).
    func copyConcealedCode(_ code: String) {
        codeClearTask?.cancel()
        let changeCount = pasteboard.copy(code, concealed: true)
        let delay = codeClearDelay
        let pb = pasteboard
        codeClearTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, self != nil else { return }
            pb.clearIfUnchanged(expectedChangeCount: changeCount)
        }
    }

    func open(_ url: URL) -> Bool {
        guard url.scheme == "https" else { return false }
        return SafeOpen.open(url)
    }

    func listen(_ item: MailItem) {
        #if os(macOS)
        if speech.isSpeaking {
            speech.stopSpeaking(at: .word)
            mail?.status = "Stopped"
            return
        }
        let text = (try? data.plainText(item.id)) ?? item.snippet
        let u = AVSpeechUtterance(string: item.subject + ". " + String(text.prefix(20_000)))
        u.voice = AVSpeechSynthesisVoice(language: LanguageCheck.foreign(text, favourites: []) ?? "en-GB")
        speech.speak(u)
        mail?.status = "Listening on this Mac · choose Listen again to stop"
        #endif
    }

    func addToCalendar(_ item: MailItem) -> Bool {
        guard let ics = try? data.calendarText(item.id) else { mail?.status = "No invitation in this mail"; return false }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-invite-\(item.id).ics")
        do { try Data(ics.utf8).write(to: url, options: .atomic) } catch { mail?.status = "Could not prepare the invitation"; return false }
        #if os(macOS)
        let ok = NSWorkspace.shared.open(url)
        mail?.status = ok ? "Calendar opened the invitation" : "Calendar could not open the invitation"
        return ok
        #else
        return false
        #endif
    }

    func remind(_ item: MailItem, iso: String, action: SmartAction) {
        guard let due = SummaryDeadline.parse(iso, timeZone: .current) else { mail?.status = "No date to remind you of"; return }
        let reminders = reminders
        let title = item.subject
        Task { @MainActor [weak self] in
            let ok = (try? await reminders.addReminder(title: title, due: due)) ?? false
            self?.mail?.status = ok ? "Reminder added" : "Reminders access is off; allow it in System Settings"
            self?.log(action, item: item, ok: ok)
            if ok { await self?.changed?() }
        }
    }

    // MARK: Markdown

    func saveMarkdown(_ item: MailItem) -> Bool {
        #if os(macOS)
        guard let folder = markdownFolder() else { mail?.status = "No folder chosen; nothing was saved."; return false }
        let scoped = folder.startAccessingSecurityScopedResource()
        defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
        let text = (try? data.plainText(item.id)) ?? item.snippet
        let file = folder.appendingPathComponent(Self.fileName(item))
        do {
            try PrivateFile.publish(Data(Self.markdown(item, text: text).utf8), preferred: file)
            mail?.status = "Saved to \(folder.lastPathComponent)"
            return true
        } catch {
            mail?.status = "Could not save to \(folder.lastPathComponent)"
            return false
        }
        #else
        return false
        #endif
    }

    #if os(macOS)
    /// The chosen folder from its security-scoped bookmark, or a panel the first time (or when the bookmark is stale).
    func markdownFolder() -> URL? {
        if let data = preferences.markdownFolder {
            var stale = false
            if let url = try? URL(resolvingBookmarkData: data, options: .withSecurityScope, relativeTo: nil, bookmarkDataIsStale: &stale),
               !stale { return url }
        }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.prompt = "Save here"
        panel.message = "Choose the folder Counterphase saves Markdown to (an Obsidian vault folder works)."
        guard panel.runModal() == .OK, let url = panel.url,
              let bookmark = try? url.bookmarkData(options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil)
        else { return nil }
        var p = preferences
        p.markdownFolder = bookmark
        preferences = p
        return url
    }
    #endif

    static func fileName(_ item: MailItem) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let date = f.string(from: Date(timeIntervalSince1970: TimeInterval(item.ts)))
        let bad = CharacterSet(charactersIn: "/\\:*?\"<>|#^[]\n\r\t")
        let title = item.subject.unicodeScalars.map { bad.contains($0) ? " " : String($0) }.joined()
            .split(separator: " ").joined(separator: " ")
        return "\(date) \(String(title.prefix(80))).md"
    }

    public static func markdown(_ item: MailItem, text: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let date = f.string(from: Date(timeIntervalSince1970: TimeInterval(item.ts)))
        func q(_ s: String) -> String { "\"" + s.replacingOccurrences(of: "\"", with: "'") + "\"" }
        return """
            ---
            title: \(q(item.subject))
            from: \(q(item.from))
            date: \(date)
            source: email
            ---

            # \(item.subject)

            \(text.trimmingCharacters(in: .whitespacesAndNewlines))

            """
    }

    // MARK: Consent dialog

    static func askWithAlert(_ title: String, _ message: String) -> Bool {
        #if os(macOS)
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        return alert.runModal() == .alertFirstButtonReturn
        #else
        return false
        #endif
    }
}
