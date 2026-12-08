// Brand-new email composer (from scratch, not a reply): model actions on `MailViewModel` and the
// `NewMailComposeView` sheet reusing `RecipientRow`, `ComposeFormattingBar`, `ComposeEditor` and
// `ComposeAttachmentStrip`.

import SwiftUI
import CounterphaseCore
import CounterphaseMail
#if os(macOS)
import AppKit
import UniformTypeIdentifiers
#endif

// MARK: - Model actions

extension MailViewModel {
    /// Opens a fresh New Mail composer sheet, optionally pre-filled with recipients or subject.
    public func openNewMail(to: [String] = [], subject: String = "") {
        refreshQuickRecipients?()
        let options = availableFromOptions()
        var draft = NewMailCompose(fromOptions: options, to: to, subject: subject)
        if let first = options.first {
            draft.fromAccountID = first.accountID
            draft.fromAddress = first.address
        }
        newCompose = draft
    }

    public func setNewMailFrom(_ option: ReplyFromOption) {
        newCompose?.fromAccountID = option.accountID
        newCompose?.fromAddress = option.address
        newCompose?.notice = nil
    }

    public func discardNewMail() {
        newSendTask?.cancel()
        newSendTask = nil
        newCompose = nil
    }

    public func saveNewMailDraft() {
        guard var c = newCompose, c.isEditable else { return }
        guard let accountID = c.selectedFrom?.accountID else {
            c.notice = "Add a mail account in Settings to save drafts."
            newCompose = c
            return
        }
        guard !c.to.isEmpty else {
            c.notice = "Add someone to send it to."
            newCompose = c
            return
        }
        guard c.hasBodyContent else {
            c.notice = "Write a message or attach a file first."
            newCompose = c
            return
        }
        c.phase = .saving
        c.notice = nil
        newCompose = c
        let request = c.request(signature: signature)
        let actions = actions
        Task { @MainActor [weak self] in
            do {
                let out = try await actions.saveNewMessageDraft(request, accountID: accountID)
                self?.newCompose?.phase = .saved(openInMail: out.openInMail)
                self?.status = out.message
            } catch {
                let msg = (error as? MailActionError)?.message ?? "Not saved."
                self?.newCompose?.phase = .failed(msg)
                self?.status = msg
            }
        }
    }

    public func sendNewMail() {
        guard var c = newCompose, c.isEditable else { return }
        if c.totalAttachmentBytes > OutgoingAttachment.maxTotalBytes {
            c.notice = "Attachments are over 25 MB. Remove one to send."
            newCompose = c
            return
        }
        if let blocker = c.sendBlocker {
            c.notice = blocker.message
            newCompose = c
            return
        }
        guard let accountID = c.selectedFrom?.accountID else {
            c.notice = "Choose a sending account."
            newCompose = c
            return
        }
        let snapshot = c
        let seconds = Double(UndoSendDelay.clamp(undoSendSeconds))
        let until = wallClock().addingTimeInterval(seconds)
        c.phase = .pendingSend(until: until)
        c.notice = nil
        newCompose = c
        status = seconds > 0 ? "Sending in \(Int(seconds)) s · Undo" : "Sending…"
        let request = snapshot.request(signature: signature)
        let session = snapshot.session
        let actions = actions, pause = undoPause
        newSendTask?.cancel()
        newSendTask = Task { @MainActor [weak self] in
            if seconds > 0 {
                do { try await pause(seconds) } catch { return }
            }
            guard !Task.isCancelled, let self, self.newCompose?.session == session else { return }
            self.newCompose?.phase = .sending
            self.status = "Sending…"
            do {
                let out = try await actions.sendNewMessage(request, accountID: accountID, session: session)
                if let forwardedID = snapshot.forwardedItemID {
                    self.recordForward(itemID: forwardedID, to: snapshot.to,
                                       note: Self.forwardIntro(from: snapshot.text), at: self.wallClock())
                }
                if self.newCompose?.session == session {
                    self.newCompose?.phase = .sent(openInMail: out.openInMail)
                }
                self.status = out.message
                // Auto-close the compact sent banner so the user lands right back on their mail.
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .milliseconds(1600))
                    if self?.newCompose?.session == session, case .sent = self?.newCompose?.phase {
                        self?.newCompose = nil
                    }
                }
            } catch {
                let msg = (error as? MailActionError)?.message ?? "Not sent."
                let uncertain = msg.lowercased().contains("may have gone")
                if self.newCompose?.session == session {
                    self.newCompose?.phase = uncertain ? .uncertain : .failed(msg)
                }
                self.status = msg
            }
        }
    }

    public func undoNewMailSend() {
        guard let c = newCompose, case .pendingSend = c.phase else { return }
        newSendTask?.cancel()
        newSendTask = nil
        newCompose?.phase = .writing
        status = "Not sent. Your message is back"
    }
}

// MARK: - View

struct NewMailComposeView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openURL) private var openURL
    var model: MailViewModel
    var compose: NewMailCompose

    @State private var measured: CGFloat = 180
    @State private var commitTrigger = 0
    @State private var dropTargeted = false
    #if os(macOS)
    @State private var editorController = ComposeEditorController()
    #endif

    private var pause: Int { UndoSendDelay.clamp(model.undoSendSeconds) }

    var body: some View {
        let compactStatus: Bool = {
            switch compose.phase {
            case .writing, .saving, .failed: false
            case .pendingSend, .sending, .sent, .saved, .uncertain: true
            }
        }()
        VStack(alignment: .leading, spacing: 0) {
            titleBar
            Rectangle().fill(p.line).frame(height: 1)
            switch compose.phase {
            case .saved(let url): savedView(url).padding(18)
            case .sent(let url): sentView(url).padding(18)
            case .uncertain: uncertainView.padding(18)
            case .pendingSend(let until): waitingView(until).padding(18)
            case .sending: sendingView.padding(18)
            case .writing, .saving, .failed: writingView
            }
        }
        .frame(minWidth: compactStatus ? 460 : 580,
               idealWidth: compactStatus ? 520 : 640,
               maxWidth: compactStatus ? 560 : 760,
               minHeight: compactStatus ? nil : 460,
               idealHeight: compactStatus ? nil : 560)
        .fixedSize(horizontal: false, vertical: compactStatus)
        .background(p.card)
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(dropTargeted ? p.mail : .clear, lineWidth: 2))
        #if os(macOS)
        .onDrop(of: [.fileURL], isTargeted: $dropTargeted) { providers in
            handleFileDrop(providers)
        }
        #endif
    }

    private var titleBar: some View {
        let isForward = compose.forwardedItemID != nil
        return HStack(spacing: 8) {
            Image(systemName: isForward ? "arrowshape.turn.up.right" : "square.and.pencil")
                .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.mail)
            Text(isForward ? "Forward message" : "New message")
                .font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
            Spacer()
            if compose.isEditable && !compose.showCcBcc {
                Button("Cc / Bcc") { model.newCompose?.showCcBcc = true }
                    .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
            }
            Button { model.discardNewMail() } label: {
                Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.faint)
                    .frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Close")
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    @ViewBuilder private var writingView: some View {
        VStack(alignment: .leading, spacing: 6) {
            if compose.showsFromPicker { fromRow }
            RecipientRow(label: "To", addresses: compose.to, static: false,
                         quickRecipients: model.quickRecipients, contactsAuthorized: model.contactsAuthorized,
                         onRequestContacts: { Task { await model.requestContactsAccess?() } },
                         commitTrigger: commitTrigger) { model.newCompose?.to = $0 }
            if compose.showCcBcc {
                RecipientRow(label: "Cc", addresses: compose.cc, static: false,
                             quickRecipients: model.quickRecipients, contactsAuthorized: model.contactsAuthorized,
                             onRequestContacts: { Task { await model.requestContactsAccess?() } },
                             commitTrigger: commitTrigger) { model.newCompose?.cc = $0 }
                RecipientRow(label: "Bcc", addresses: compose.bcc, static: false,
                             quickRecipients: model.quickRecipients, contactsAuthorized: model.contactsAuthorized,
                             onRequestContacts: { Task { await model.requestContactsAccess?() } },
                             commitTrigger: commitTrigger) { model.newCompose?.bcc = $0 }
            }
            HStack(spacing: 8) {
                Text("Subject").font(.system(size: 12.5)).foregroundStyle(p.faint).frame(width: 52, alignment: .leading)
                TextField("Subject", text: Binding(get: { model.newCompose?.subject ?? "" },
                                                   set: { model.newCompose?.subject = $0 }))
                    .textFieldStyle(.plain).font(.system(size: 13)).foregroundStyle(p.ink)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        Rectangle().fill(p.line).frame(height: 1)

        #if os(macOS)
        HStack(spacing: 6) {
            ComposeFormattingBar(controller: editorController) { files in
                attachFiles(files)
            }
            if compose.isEditable {
                DictationButton(mode: .prose, tint: p.mail, polish: model.polishDictation) { editorController.dictationSink() }
            }
        }
        .padding(.horizontal, 16).padding(.top, 8)
        #endif

        ZStack(alignment: .topLeading) {
            #if os(macOS)
            ComposeEditor(
                text: compose.text, ghost: nil, ghostBelow: false,
                editable: compose.isEditable, caret: nil, selection: nil,
                inkColor: NSColor(p.ink), ghostColor: NSColor(p.faint), gapColor: NSColor(p.voice),
                baseFont: model.composeFont.nsFont(size: CGFloat(model.composeFontSize)),
                controller: editorController,
                onText: { model.newCompose?.text = $0 },
                onKey: { key in
                    if key == .commandReturn { triggerSend(); return true }
                    if key == .commandS { triggerSave(); return true }
                    return false
                },
                onAcceptGhost: { _ in },
                onHeight: { if abs(measured - $0) > 0.5 { measured = $0 } },
                onGhostVisible: { _ in },
                onFocus: { _ in },
                onCaretApplied: {},
                onAttachFiles: { attachFiles($0) },
                onRichChange: { syncRichBody() }
            )
            .frame(minHeight: 200, maxHeight: .infinity)
            .onAppear { editorController.onChanged = { syncRichBody() } }
            #else
            TextEditor(text: Binding(get: { model.newCompose?.text ?? "" }, set: { model.newCompose?.text = $0 }))
                .frame(minHeight: 200)
            #endif
            if compose.text.isEmpty {
                Text("Write your message…")
                    .font(model.composeFont.swiftUIFont(size: CGFloat(model.composeFontSize)))
                    .foregroundStyle(p.faint)
                    .padding(.leading, 5).padding(.top, 6)
                    .allowsHitTesting(false)
            }
        }
        .padding(.horizontal, 16).padding(.top, 6)

        #if os(macOS)
        if !compose.attachments.isEmpty {
            ComposeAttachmentStrip(attachments: compose.attachments, editable: compose.isEditable) { id in
                model.newCompose?.attachments.removeAll { $0.id == id }
            }
            .padding(.horizontal, 16).padding(.top, 8)
        }
        #endif

        if !model.signature.isEmpty {
            Text("-- \n" + model.signature).font(.system(size: 12.5)).foregroundStyle(p.faint)
                .padding(.horizontal, 21).padding(.top, 6)
        }

        Rectangle().fill(p.line).frame(height: 1).padding(.top, 10)
        footer.padding(14)
    }

    private var fromRow: some View {
        HStack(spacing: 8) {
            Text("From").font(.system(size: 12.5)).foregroundStyle(p.faint).frame(width: 52, alignment: .leading)
            Menu {
                ForEach(compose.fromOptions) { opt in
                    let selected = opt.accountID == compose.fromAccountID && opt.address == compose.displayFromAddress
                    Button { model.setNewMailFrom(opt) } label: {
                        if selected { Label(opt.address, systemImage: "checkmark") } else { Text(opt.address) }
                    }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(compose.displayFromAddress).lineLimit(1).truncationMode(.middle).foregroundStyle(p.text)
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                }
                .font(.system(size: 13))
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            Spacer(minLength: 0)
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if compose.canSend {
                    PillButton("Send", icon: .reply, key: "⌘↩", primary: p.mail) { triggerSend() }
                    PillButton("Save to Drafts", icon: .check, key: "⌘S") { triggerSave() }
                } else {
                    PillButton("Save to Drafts", icon: .check, key: "⌘↩", primary: p.mail) { triggerSave() }
                }
                Spacer(minLength: 8)
                PillButton("Discard") { model.discardNewMail() }
            }
            .disabled(compose.phase == .saving)

            HStack(spacing: 6) {
                let isErr: Bool = { if case .failed = compose.phase { true } else { false } }()
                Image(systemName: isErr ? "exclamationmark.triangle" : "paperplane")
                    .font(.system(size: 11)).foregroundStyle(isErr ? p.overdue : p.faint)
                Text(footerNote).font(.system(size: 12)).foregroundStyle(isErr ? p.overdue : p.dim)
            }
        }
    }

    private var footerNote: String {
        if let notice = compose.notice, compose.isEditable { return notice }
        switch compose.phase {
        case .writing:
            if compose.to.isEmpty { return "Add someone to send it to." }
            return pause > 0 ? "Send waits \(pause) s so you can undo. Save to Drafts keeps it for Mail."
                             : "Send goes at once. Save to Drafts keeps it for Mail."
        case .saving: return "Saving to Drafts…"
        case .failed(let msg): return msg
        default: return ""
        }
    }

    private func triggerSend() {
        commitTrigger += 1
        syncRichBody()
        DispatchQueue.main.async { model.sendNewMail() }
    }

    private func triggerSave() {
        commitTrigger += 1
        syncRichBody()
        DispatchQueue.main.async { model.saveNewMailDraft() }
    }

    private func syncRichBody() {
        #if os(macOS)
        let exported = editorController.exportBody(font: model.composeFont, fontSize: model.composeFontSize)
        model.newCompose?.html = exported.html
        model.newCompose?.inlineImages = exported.inlineImages
        #endif
    }

    #if os(macOS)
    private func attachFiles(_ files: [OutgoingAttachment]) {
        guard !files.isEmpty, var c = model.newCompose else { return }
        c.attachments.append(contentsOf: files)
        c.notice = c.totalAttachmentBytes > OutgoingAttachment.maxTotalBytes ? "Attachments are over 25 MB. Remove one to send." : nil
        model.newCompose = c
    }

    private func handleFileDrop(_ providers: [NSItemProvider]) -> Bool {
        guard compose.isEditable else { return false }
        var handled = false
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            handled = true
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                let url: URL? = (item as? URL) ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
                guard let url, let file = ComposeAttachmentLoader.loadFile(at: url) else { return }
                DispatchQueue.main.async { attachFiles([file]) }
            }
        }
        return handled
    }
    #endif

    // MARK: Status views

    private func waitingView(_ until: Date) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "paperplane").foregroundStyle(p.mail)
            VStack(alignment: .leading, spacing: 2) {
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    Text("Sending in \(max(0, Int(until.timeIntervalSince(ctx.date).rounded(.up)))) s")
                        .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit()
                }
                Text("Nothing has left yet. Undo puts your message back.").font(.system(size: 12)).foregroundStyle(p.dim)
            }
            Spacer()
            PillButton("Undo", key: "Z", primary: p.mail) { model.undoNewMailSend() }
                .keyboardShortcut("z", modifiers: [])
        }
    }

    private var sendingView: some View {
        HStack(spacing: 8) {
            WorkingDots(tint: p.mail)
            Text("Sending…").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
            Spacer()
        }
    }

    private func sentView(_ url: URL?) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(p.today)
            VStack(alignment: .leading, spacing: 2) {
                Text(compose.forwardedItemID != nil ? "Forwarded." : "Sent.")
                    .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text("A copy is in Sent.").font(.system(size: 12)).foregroundStyle(p.dim)
            }
            Spacer()
            if let url { PillButton("Open in Mail", icon: .open) { SafeOpen.open(url, provenance: .appBuilt) } }
            PillButton("Done", key: "esc") { model.discardNewMail() }
                .keyboardShortcut(.cancelAction)
        }
    }

    private func savedView(_ url: URL?) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(p.mail)
            VStack(alignment: .leading, spacing: 2) {
                Text("Saved to Drafts, not sent.").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text("Open Mail to check it and send it.").font(.system(size: 12)).foregroundStyle(p.dim)
            }
            Spacer()
            if let url { PillButton("Open in Mail", icon: .open) { SafeOpen.open(url, provenance: .appBuilt) } }
            PillButton("Done", key: "esc") { model.discardNewMail() }
        }
    }

    private var uncertainView: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(p.overdue)
            VStack(alignment: .leading, spacing: 2) {
                Text("It may have gone.").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text("The connection dropped while sending. Check Sent before sending it again.")
                    .font(.system(size: 12)).foregroundStyle(p.dim)
            }
            Spacer()
            PillButton("Done", key: "esc") { model.discardNewMail() }
        }
    }
}
