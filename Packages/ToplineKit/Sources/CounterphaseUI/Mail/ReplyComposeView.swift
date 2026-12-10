// The reply box, inline under the message, as modern clients do it: compact header rows (Reply / Reply all, To with
// recipient chips, Cc and Bcc on demand, the subject folded as "Re: …"), then the answer choices from the summary
// ("1 Thursday works", "2 Can't make it", "Other…"), an editor that grows from six lines, the quoted original folded,
// and a footer that says plainly what happens.
//
// Drafting (Marc, 2 December 2026): a choice shows its reply in grey inside the editor. The grey text is never the
// reader's: Tab, → on an empty body, "Use reply" or a click on a word makes it so; the first typed key replaces it.
// "Other…" asks "What would you like to say?" and ⌘J writes the reader's notes out in full, both one model call.
// Send waits out an undo pause (Settings → Mail) before anything leaves; Save to Drafts stays. ⌘↩ on a grey proposal
// only accepts it. The text is kept on this Mac while you write (never on the server).

import SwiftUI
import CounterphaseCore
import CounterphaseMail
#if os(macOS)
import AppKit
import UniformTypeIdentifiers
#endif

struct ReplyComposeView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.openURL) private var openURL
    var model: MailViewModel
    var compose: ReplyCompose
    @State private var focused = false
    @State private var measured: CGFloat = 0
    @State private var editingSubject = false
    @State private var commitTrigger = 0
    @State private var dropTargeted = false
    #if os(macOS)
    @State private var editorController = ComposeEditorController()
    #endif
    @FocusState private var instructionFocused: Bool

    static let placeholder = "Write your reply…"
    static let draftsPromise = "Saved to Drafts; you send it from Mail."
    static let lineHeight: CGFloat = 20
    static let minLines: CGFloat = 6
    static let maxLines: CGFloat = 16

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch compose.phase {
            case .saved(let url): saved(url).padding(14)
            case .sent(let url): sent(url).padding(14)
            case .uncertain: uncertain.padding(14)
            case .pendingSend(let until): waiting(until).padding(14)
            case .sending: sending.padding(14)
            case .writing, .saving, .failed: writing
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(dropTargeted ? p.mail : (focused ? p.mail.opacity(0.55) : p.line), lineWidth: dropTargeted ? 2 : 1))
        .apShadow(p)
        #if os(macOS)
        .onDrop(of: [.fileURL], isTargeted: $dropTargeted) { providers in
            handleFileDrop(providers)
        }
        #endif
        .onChange(of: focused) { model.editorFocused = focused || instructionFocused }
        .onChange(of: instructionFocused) { model.editorFocused = focused || instructionFocused }
        .onChange(of: compose.instructionOpen) { if compose.instructionOpen { instructionFocused = true } }
        .onDisappear { model.editorFocused = false }
        .background {
            if compose.isEditable, compose.canSend, !staticRendering {
                Button("Send and archive") {
                    commitTrigger += 1
                    syncRichBody()
                    DispatchQueue.main.async { _ = model.composeKey(.commandShiftReturn) }
                }
                .keyboardShortcut(.return, modifiers: [.command, .shift])
                .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(compose.canSend ? "Reply" : "Reply, saved to Drafts and sent from Mail")
    }

    @ViewBuilder private var writing: some View {
        header
        Rectangle().fill(p.line).frame(height: 1)
        if showsChoices { choiceRow.padding(.horizontal, 14).padding(.top, 10) }
        if compose.instructionOpen { instructionLine.padding(.horizontal, 14).padding(.top, 8) }
        #if os(macOS)
        if !staticRendering, compose.isEditable {
            HStack(spacing: 6) {
                ComposeFormattingBar(controller: editorController) { files in
                    attachFiles(files)
                }
                DictationButton(mode: .prose, tint: p.mail, polish: model.polishDictation) { editorController.dictationSink() }
            }
            .padding(.horizontal, 14).padding(.top, 8)
        }
        #endif
        editor.padding(.horizontal, 14).padding(.top, 6)
            .overlay(alignment: .top) {
                if compose.working == .writeOut { WorkingBar().padding(.horizontal, 14).transition(.opacity) }
            }
        #if os(macOS)
        if !compose.attachments.isEmpty {
            ComposeAttachmentStrip(attachments: compose.attachments, editable: compose.isEditable) { id in
                model.compose?.attachments.removeAll { $0.id == id }
            }
            .padding(.horizontal, 14).padding(.top, 8)
        }
        #endif
        if let ghost = compose.ghost { ghostBar(ghost).padding(.horizontal, 14).padding(.top, 6) }
        if compose.draftedByCounterphase || compose.notesBefore != nil { draftedLine.padding(.horizontal, 14).padding(.top, 6) }
        if let card = compose.styleCard, compose.ghost != nil || compose.draftedByCounterphase {
            styleLine(card).padding(.horizontal, 14).padding(.top, 4)
        }
        quoted.padding(.horizontal, 14).padding(.top, 6)
        if !model.signature.isEmpty {
            Text("-- \n" + model.signature).font(.system(size: 12.5)).foregroundStyle(p.faint)
                .padding(.horizontal, 19).padding(.top, 6)
                .help("Your signature, added once below the reply (Settings → Mail → How you write)")
        }
        if compose.confirmingDiscard { discardBar.padding(.horizontal, 14).padding(.top, 10) }
        footer.padding(14)
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: compose.mode == .replyAll ? "arrowshape.turn.up.left.2" : "arrowshape.turn.up.left")
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(p.mail)
                if compose.canReplyAll {
                    ReplyModeToggle(mode: compose.mode) { model.setReplyMode($0) }
                } else {
                    Text("Reply").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                }
                Spacer(minLength: 8)
                if !compose.showCcBcc {
                    Button("Cc / Bcc") { model.compose?.showCcBcc = true }
                        .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
                        .help("Add Cc or Bcc")
                }
            }
            if compose.showsFromPicker { fromRow }
            RecipientRow(label: "To", addresses: compose.to, static: staticRendering,
                         quickRecipients: model.quickRecipients, contactsAuthorized: model.contactsAuthorized,
                         onRequestContacts: { Task { await model.requestContactsAccess?() } },
                         commitTrigger: commitTrigger) { model.compose?.to = $0 }
            if compose.showCcBcc {
                RecipientRow(label: "Cc", addresses: compose.cc, static: staticRendering,
                             quickRecipients: model.quickRecipients, contactsAuthorized: model.contactsAuthorized,
                             onRequestContacts: { Task { await model.requestContactsAccess?() } },
                             commitTrigger: commitTrigger) { model.compose?.cc = $0 }
                RecipientRow(label: "Bcc", addresses: compose.bcc, static: staticRendering,
                             quickRecipients: model.quickRecipients, contactsAuthorized: model.contactsAuthorized,
                             onRequestContacts: { Task { await model.requestContactsAccess?() } },
                             commitTrigger: commitTrigger) { model.compose?.bcc = $0 }
            }
            subjectRow
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    private var fromRow: some View {
        HStack(spacing: 8) {
            Text("From").font(.system(size: 12.5)).foregroundStyle(p.faint).frame(width: 52, alignment: .leading)
            if staticRendering || !compose.isEditable {
                Text(compose.displayFromAddress)
                    .font(.system(size: 13)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
            } else {
                Menu {
                    ForEach(compose.fromOptions) { opt in
                        let selected = opt.accountID == compose.fromAccountID && opt.address == compose.displayFromAddress
                        Button { model.setReplyFrom(opt) } label: {
                            if selected {
                                Label(opt.address, systemImage: "checkmark")
                            } else {
                                Text(opt.address)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(compose.displayFromAddress).lineLimit(1).truncationMode(.middle).foregroundStyle(p.text)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                    }
                    .font(.system(size: 13))
                    .contentShape(Rectangle())
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help("Choose which address this reply is sent from")
                .accessibilityLabel("From \(compose.displayFromAddress)")
            }
            Spacer(minLength: 0)
        }
    }

    private var subjectRow: some View {
        HStack(spacing: 8) {
            Text("Subject").font(.system(size: 12.5)).foregroundStyle(p.faint).frame(width: 52, alignment: .leading)
            if editingSubject, !staticRendering {
                TextField("Subject", text: Binding(get: { model.compose?.subject ?? "" }, set: { model.compose?.subject = $0 }))
                    .textFieldStyle(.plain).font(.system(size: 13)).foregroundStyle(p.ink)
                    .onSubmit { editingSubject = false }
            } else {
                Button { editingSubject = true } label: {
                    HStack(spacing: 5) {
                        Text(compose.subject).lineLimit(1).truncationMode(.middle).foregroundStyle(p.text)
                        Image(systemName: "pencil").font(.system(size: 10)).foregroundStyle(p.faint)
                    }
                    .font(.system(size: 13))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("Edit the subject")
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: Choices and the instruction line

    /// The answer choices while the body is empty: each shows its reply in grey; "Other…" asks in the reader's words.
    private var showsChoices: Bool {
        compose.bodyEmpty && compose.isEditable && (!compose.choices.isEmpty || model.draftReply != nil)
    }

    private var choiceRow: some View {
        var pills: [PillSpec] = compose.choices.prefix(3).enumerated().map { i, c in
            PillSpec(c.label, key: "\(i + 1)", primary: compose.chosen == i ? p.voice : nil,
                     help: "Shows this answer in grey; Tab uses it") { model.pickChoice(i + 1) }
        }
        if model.draftReply != nil {
            let label = compose.choices.isEmpty ? "Draft with AI…" : "Other…"
            pills.append(PillSpec(label, primary: compose.instructionOpen ? p.voice : nil,
                                  help: "Say what you want in a few words; Counterphase writes the reply") { model.openInstruction() })
        }
        return HStack(spacing: 8) {
            Image(systemName: "sparkles").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.voice)
                .help("Answers drafted from the summary. Nothing is written until you choose")
            AdaptivePillRow(pills, compact: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Answer choices")
    }

    private var instructionLine: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !compose.question.isEmpty {
                Text(compose.question).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2)
            }
            HStack(spacing: 8) {
                if staticRendering {
                    Text(compose.instruction.isEmpty ? "What would you like to say?" : compose.instruction)
                        .foregroundStyle(compose.instruction.isEmpty ? p.faint : p.ink)
                } else {
                    TextField("What would you like to say?", text: Binding(get: { model.compose?.instruction ?? "" },
                                                                          set: { model.compose?.instruction = $0 }), axis: .vertical)
                        .textFieldStyle(.plain)
                        .lineLimit(1...3)
                        .focused($instructionFocused)
                        .disabled(compose.working != nil)
                        .onKeyPress(.return, phases: .down) { press in
                            if press.modifiers.contains(.shift) { return .ignored }
                            let words = (model.compose?.instruction ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !words.isEmpty, compose.working == nil else { return .ignored }
                            model.submitInstruction()
                            return .handled
                        }
                        .onSubmit { model.submitInstruction() }
                        .onKeyPress(.escape) { model.closeInstruction(); return .handled }
                        .onChange(of: compose.instruction) { _, new in
                            if !new.isEmpty, !instructionFocused { instructionFocused = true }
                        }
                }
                Spacer(minLength: 4)
                if compose.working == nil {
                    if !staticRendering, !compose.instruction.isEmpty {
                        Button { model.compose?.instruction = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 12))
                                .foregroundStyle(p.faint)
                        }
                        .buttonStyle(.plain)
                        .help("Clear")
                        .accessibilityLabel(Text("Clear"))
                    }
                    DictationButton(text: Binding(get: { model.compose?.instruction ?? "" }, set: { model.compose?.instruction = $0 }),
                                    mode: .compact, tint: p.voice, size: 12)
                }
                if compose.working == .instruction {
                    HStack(spacing: 6) {
                        Text("Writing").font(.system(size: 12)).foregroundStyle(p.dim)
                        WorkingDots()
                    }
                } else {
                    let ready = !compose.instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    Button { model.submitInstruction() } label: {
                        HStack(spacing: 4) {
                            if ready {
                                Text("Draft").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.voice)
                            }
                            KeyCap("↩")
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!ready)
                    .help("Counterphase writes the reply in grey for you to check")
                }
            }
            .font(.system(size: 13.5))
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(p.voice.opacity(0.08)))
            .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(p.voice.opacity(0.3)))
        }
    }

    // MARK: Editor

    private var editorHeight: CGFloat {
        min(max(measured, Self.minLines * Self.lineHeight), Self.maxLines * Self.lineHeight)
    }

    @ViewBuilder private var editor: some View {
        ZStack(alignment: .topLeading) {
            if staticRendering {
                staticEditor
            } else {
                liveEditor
                if compose.text.isEmpty && compose.ghost == nil {
                    Group {
                        if compose.working != nil {
                            HStack(spacing: 8) { Text("Drafting a reply").foregroundStyle(p.dim); WorkingDots() }
                        } else {
                            Text(Self.placeholder).foregroundStyle(p.faint)
                        }
                    }
                    .padding(.leading, 5).padding(.top, 6).allowsHitTesting(false)
                }
            }
        }
        .font(model.composeFont.swiftUIFont(size: CGFloat(model.composeFontSize)))
        .overlay(alignment: .leading) {
            if compose.draftedByCounterphase {
                Rectangle().fill(p.voice.opacity(0.7)).frame(width: 2).offset(x: -8)
                    .help("Drafted by Counterphase; the margin goes at your first edit")
            }
        }
    }

    /// Snapshots and previews: the text, or the grey proposal, as plain text.
    private var staticEditor: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !compose.text.isEmpty { Text(compose.text).foregroundStyle(p.ink) }
            if let g = compose.ghost {
                Text(g.text).foregroundStyle(p.faint)
            } else if compose.text.isEmpty {
                Text(Self.placeholder).foregroundStyle(p.faint)
            }
        }
        .lineSpacing(3)
        .padding(.horizontal, 5).padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: Self.minLines * Self.lineHeight, alignment: .topLeading)
    }

    @ViewBuilder private var liveEditor: some View {
        #if os(macOS)
        ComposeEditor(
            text: compose.text, ghost: compose.ghost?.text, ghostBelow: compose.ghost?.below ?? false,
            editable: compose.isEditable, caret: compose.caret, selection: compose.selection,
            inkColor: NSColor(p.ink), ghostColor: NSColor(p.faint), gapColor: NSColor(p.voice),
            baseFont: model.composeFont.nsFont(size: CGFloat(model.composeFontSize)),
            controller: editorController,
            onText: { model.updateText($0) },
            onKey: { key in
                if key == .commandReturn || key == .commandShiftReturn || key == .commandS {
                    syncRichBody()
                }
                return model.composeKey(key)
            },
            onAcceptGhost: { model.acceptGhost(caretOffset: $0) },
            onHeight: { if abs(measured - $0) > 0.5 { measured = $0 } },
            onGhostVisible: { model.setGhostFullyVisible($0) },
            onFocus: { focused = $0 },
            onCaretApplied: { model.caretApplied() },
            onAttachFiles: { attachFiles($0) },
            onRichChange: { syncRichBody() })
            .frame(height: editorHeight)
            .accessibilityLabel("Reply text")
            .onAppear {
                editorController.onChanged = { syncRichBody() }
            }
        #else
        TextEditor(text: Binding(get: { model.compose?.text ?? "" }, set: { model.updateText($0) }))
            .scrollContentBackground(.hidden)
            .foregroundStyle(p.ink)
            .lineSpacing(3)
            .frame(minHeight: Self.minLines * Self.lineHeight)
            .disabled(!compose.isEditable)
            .overlay(alignment: .topLeading) {
                if compose.text.isEmpty, let g = compose.ghost {
                    Text(g.text).foregroundStyle(p.faint).padding(.leading, 5).padding(.top, 8)
                        .onTapGesture { model.acceptGhost() }
                }
            }
        #endif
    }

    /// Under a grey proposal: what it answers, and the two ways out.
    private func ghostBar(_ g: ReplyGhost) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "sparkles").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.voice)
            Text(g.label).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).lineLimit(1)
            Text(g.below ? "· in grey below your notes" : "· in grey until you use it")
                .font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
            Spacer(minLength: 6)
            PillButton("Use reply", key: "Tab", primary: p.voice, compact: true,
                       help: g.below ? "Replaces your notes with this reply" : "Makes this reply yours to edit") { model.acceptGhost() }
            PillButton("Dismiss", key: "esc", compact: true, help: "Hides the proposal; the box stays") { model.dismissGhost() }
        }
    }

    private var draftedLine: some View {
        HStack(spacing: 8) {
            if compose.draftedByCounterphase {
                Text("Drafted by Counterphase").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.voice)
                    .help("Check it reads as you would say it; the note goes at your first edit")
            }
            if compose.notesBefore != nil {
                Button("Put my notes back") { model.restoreNotes() }
                    .buttonStyle(.plain).font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim)
                    .help("Brings back the notes you wrote before ⌘J")
            }
            Spacer(minLength: 0)
        }
    }

    /// Quiet: the proposal follows what Counterphase learnt from replies you sent; the card on hover.
    private func styleLine(_ card: String) -> some View {
        HStack(spacing: 6) {
            WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 11, height: 11)
            Text("Written in your style").font(.system(size: 11.5)).foregroundStyle(p.dim)
            Spacer(minLength: 0)
        }
        .help(card + "\n\nLearnt from replies you sent. Change it in Settings → Learning & You → What Counterphase knows.")
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var quoted: some View {
        if !compose.quote.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Button { model.compose?.quoteShown.toggle() } label: {
                    HStack(spacing: 6) {
                        Text("•••").font(.system(size: 10, weight: .bold)).tracking(1)
                            .padding(.horizontal, 7).padding(.vertical, 1)
                            .background(Capsule().fill(p.card2))
                            .overlay(Capsule().strokeBorder(p.line))
                        Text(compose.quoteShown ? "Hide quoted text" : "Show quoted text")
                        Text("· included below your reply").foregroundStyle(p.faint)
                    }
                    .font(.system(size: 12)).foregroundStyle(p.dim)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if compose.quoteShown {
                    ScrollView {
                        Text(compose.quote)
                            .font(.system(size: 12.5)).foregroundStyle(p.dim).lineSpacing(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                    }
                    .frame(minHeight: 80, maxHeight: 180)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { Rectangle().fill(p.line).frame(width: 2) }
                }
            }
        }
    }

    // MARK: Footer

    private var discardBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.circle").foregroundStyle(p.mail)
            Text("Discard this reply? It has not been saved.").font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink)
                .lineLimit(1)
            Spacer(minLength: 6)
            PillButton("Discard", key: "esc") { model.discardReply() }
            PillButton("Keep writing", primary: p.mail) { model.keepWriting() }
        }
        .padding(.horizontal, 10).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.mail.opacity(0.1)))
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            AdaptivePillRow(footerPills)
                .disabled(compose.phase == .saving)
                .frame(maxWidth: .infinity, alignment: .leading)
            if model.followUps != nil, compose.canSend, compose.isEditable {
                FollowUpComposerChip(on: compose.trackIfNoReply, suggested: FollowUpComposerChip.suggests(text: compose.text, to: compose.to),
                                     day: model.trackDay) { model.toggleTrackIfNoReply() }
            }
            HStack(spacing: 6) {
                Image(systemName: noteIcon)
                    .font(.system(size: 11)).foregroundStyle(noteIsError ? p.overdue : p.faint)
                Text(note).font(.system(size: 12)).foregroundStyle(noteIsError ? p.overdue : p.dim)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var pause: Int { UndoSendDelay.clamp(model.undoSendSeconds) }

    private var footerPills: [PillSpec] {
        var pills: [PillSpec] = []
        if compose.canSend {
            pills.append(PillSpec("Send", icon: .reply, key: "⌘↩", primary: p.mail,
                                  help: pause > 0 ? "Sends after \(pause) seconds, so you can undo it" : "Sends now (Undo is off in Settings)") {
                commitTrigger += 1
                syncRichBody()
                DispatchQueue.main.async { model.send() }
            })
            if compose.canArchive {
                pills.append(PillSpec("Send & archive", icon: .archive, key: "⇧⌘↩",
                                      help: pause > 0
                                          ? "Sends after \(pause) seconds, then archives the thread (Z undoes the archive)"
                                          : "Sends now, then archives the thread (Z undoes the archive)") {
                    commitTrigger += 1
                    syncRichBody()
                    DispatchQueue.main.async { model.sendAndArchive() }
                })
            }
            pills.append(PillSpec("Save to Drafts", icon: .check, key: "⌘S",
                                  help: "Keeps it in Drafts to send from Mail") {
                commitTrigger += 1
                syncRichBody()
                DispatchQueue.main.async { model.saveReply() }
            })
        } else {
            pills.append(PillSpec("Save to Drafts", icon: .check, key: "⌘↩", primary: p.mail,
                                  help: "Keeps it in Drafts; you send it from Mail") {
                commitTrigger += 1
                syncRichBody()
                DispatchQueue.main.async { model.saveReply() }
            })
        }
        if model.draftReply != nil, compose.hasText {
            pills.append(PillSpec(compose.working == .writeOut ? "Writing…" : "Write it out", icon: .agents, key: "⌘J", primary: p.voice,
                                  help: "Turns your notes into a full reply, shown in grey below them") { model.writeItOut() })
        }
        pills.append(PillSpec("Discard", help: "Throws this reply away") { model.cancelReply() })
        return pills
    }

    private var note: String {
        if let notice = compose.notice, compose.isEditable { return notice }
        switch compose.phase {
        case .writing:
            if compose.to.isEmpty { return "Add someone to send it to." }
            if compose.canSend {
                if let gaps = gapNote { return gaps }
                return pause > 0 ? "Send waits \(pause) s so you can undo. Save to Drafts keeps it for Mail."
                                 : "Send goes at once. Save to Drafts keeps it for Mail."
            }
            return Self.draftsPromise
        case .saving: return "Saving to Drafts…"
        case .failed(let message): return message
        case .pendingSend, .sending: return "Sending…"
        case .saved, .sent, .uncertain: return ""
        }
    }

    /// Gaps left in the reader's text block Send; the note names them.
    private var gapNote: String? {
        guard case .gaps(let labels)? = compose.sendBlocker else { return nil }
        return SendBlocker.gaps(labels).message
    }

    private var noteIsError: Bool { if case .failed = compose.phase { true } else { false } }

    private var noteIcon: String {
        if noteIsError { return "exclamationmark.triangle" }
        return compose.canSend ? "paperplane" : "tray.and.arrow.down"
    }

    // MARK: After Save or Send

    private func saved(_ url: URL?) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(p.mail)
            VStack(alignment: .leading, spacing: 2) {
                Text("Saved to Drafts, not sent.").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text("Open Mail to check it and send it.").font(.system(size: 12)).foregroundStyle(p.dim)
            }
            Spacer(minLength: 8)
            if let url { PillButton("Open in Mail", icon: .open) { openURL(url) } }
            PillButton("Done", key: "esc") { model.discardReply() }
        }
    }

    private func waiting(_ until: Date) -> some View {
        let archiving = model.pendingSend?.archiveAfter == true
        return HStack(spacing: 8) {
            Image(systemName: "paperplane").foregroundStyle(p.mail)
            VStack(alignment: .leading, spacing: 2) {
                if staticRendering {
                    Text(archiving ? "Sending & archiving in \(pause) s" : "Sending in \(pause) s")
                        .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                } else {
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        let left = max(0, Int(until.timeIntervalSince(ctx.date).rounded(.up)))
                        Text(archiving ? "Sending & archiving in \(left) s" : "Sending in \(left) s")
                            .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit()
                    }
                }
                Text(archiving ? "Nothing has left or been archived yet. Undo puts your reply back as it was."
                               : "Nothing has left yet. Undo puts your reply back as it was.")
                    .font(.system(size: 12)).foregroundStyle(p.dim)
            }
            Spacer(minLength: 8)
            PillButton("Undo", key: "Z", primary: p.mail, help: "Stops the send and brings the reply back") { model.undoSend() }
        }
    }

    private var sending: some View {
        HStack(spacing: 8) {
            WorkingDots(tint: p.mail)
            Text("Sending…").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
            Spacer(minLength: 8)
        }
    }

    private func sent(_ url: URL?) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(p.today)
            VStack(alignment: .leading, spacing: 2) {
                Text("Sent.").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text("A copy is in Sent.").font(.system(size: 12)).foregroundStyle(p.dim)
            }
            Spacer(minLength: 8)
            if let url { PillButton("Open in Mail", icon: .open) { openURL(url) } }
            PillButton("Done", key: "esc") { model.discardReply() }
        }
    }

    /// The connection dropped mid-send: it may have gone. Never sent again from here; the reader checks Sent.
    private var uncertain: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(p.overdue)
            VStack(alignment: .leading, spacing: 2) {
                Text("It may have gone.").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text("The connection dropped while sending. Check Sent before sending it again.")
                    .font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            PillButton("Check Sent", icon: .open, primary: p.mail, help: "Looks in Sent for this reply; never sends it") {
                model.checkSent()
            }
            PillButton("Done", key: "esc") { model.discardReply() }
        }
    }

    private func syncRichBody() {
        #if os(macOS)
        let exported = editorController.exportBody(font: model.composeFont, fontSize: model.composeFontSize)
        model.compose?.html = exported.html
        model.compose?.inlineImages = exported.inlineImages
        #endif
    }

    #if os(macOS)
    private func attachFiles(_ files: [OutgoingAttachment]) {
        guard !files.isEmpty, var c = model.compose else { return }
        c.attachments.append(contentsOf: files)
        if c.totalAttachmentBytes > OutgoingAttachment.maxTotalBytes {
            c.notice = "Attachments are over 25 MB. Remove one to send."
        } else {
            c.notice = nil
        }
        model.compose = c
    }

    private func handleFileDrop(_ providers: [NSItemProvider]) -> Bool {
        guard compose.isEditable else { return false }
        var handled = false
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            handled = true
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                let url: URL? = {
                    if let u = item as? URL { return u }
                    if let d = item as? Data { return URL(dataRepresentation: d, relativeTo: nil) }
                    return nil
                }()
                guard let url else { return }
                if let file = ComposeAttachmentLoader.loadFile(at: url) {
                    DispatchQueue.main.async { attachFiles([file]) }
                }
            }
        }
        return handled
    }
    #endif
}

/// Reply | Reply all, as a small segmented capsule.
struct ReplyModeToggle: View {
    @Environment(\.apPalette) private var p
    var mode: ReplyCompose.Mode
    var change: (ReplyCompose.Mode) -> Void

    var body: some View {
        HStack(spacing: 2) {
            segment("Reply", .reply)
            segment("Reply all", .replyAll)
        }
        .padding(2)
        .background(Capsule().fill(p.card2))
        .overlay(Capsule().strokeBorder(p.line))
        .fixedSize()
    }

    private func segment(_ title: String, _ m: ReplyCompose.Mode) -> some View {
        Button { change(m) } label: {
            Text(title).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                .foregroundStyle(mode == m ? p.ink : p.dim)
                .padding(.horizontal, 10).padding(.vertical, 2)
                .background(Capsule().fill(mode == m ? p.mail.opacity(0.2) : .clear))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(mode == m ? .isSelected : [])
    }
}

/// "To" with a chip per address (× removes it), auto-commit on blur/send, typeahead, and a quick-pick menu for saved agents & people.
struct RecipientRow: View {
    @Environment(\.apPalette) private var p
    var label: String
    var addresses: [String]
    var `static`: Bool
    var quickRecipients: [QuickRecipient] = []
    var contactsAuthorized: Bool = true
    var onRequestContacts: (() -> Void)? = nil
    var commitTrigger: Int = 0
    var change: ([String]) -> Void
    @State private var draft = ""
    @FocusState private var fieldFocused: Bool

    private var suggestions: [QuickRecipient] {
        let q = draft.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty, !quickRecipients.isEmpty else { return [] }
        let existing = Set(addresses.map { $0.lowercased() })
        return quickRecipients.filter { r in
            !existing.contains(r.address.lowercased())
                && (r.name.lowercased().contains(q) || r.address.lowercased().contains(q))
        }.prefix(6).map { $0 }
    }

    private var agents: [QuickRecipient] { quickRecipients.filter { $0.kind == .agent } }
    private var people: [QuickRecipient] { quickRecipients.filter { $0.kind == .person } }
    private var contacts: [QuickRecipient] { quickRecipients.filter { $0.kind == .contact } }
    private var recent: [QuickRecipient] { quickRecipients.filter { $0.kind == .recent } }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(label).font(.system(size: 12.5)).foregroundStyle(p.faint).frame(width: 52, alignment: .leading)
                FlowRow(spacing: 4) {
                    ForEach(addresses, id: \.self) { a in chip(a) }
                    if !`static` {
                        TextField(addresses.isEmpty ? "Add an address or name" : "", text: $draft)
                            .textFieldStyle(.plain).font(.system(size: 13)).frame(minWidth: 140)
                            .focused($fieldFocused)
                            .onSubmit(commit)
                            .onChange(of: draft) { if draft.contains(",") || draft.contains(";") { commit() } }
                            .onChange(of: fieldFocused) { _, isFocused in if !isFocused { commit() } }
                            .onChange(of: commitTrigger) { commit() }
                    }
                }
                if !`static` {
                    quickMenu
                }
            }
            let hasQuery = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let showContactsPrompt = !contactsAuthorized && onRequestContacts != nil && hasQuery
            if !`static`, fieldFocused, (!suggestions.isEmpty || showContactsPrompt) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(suggestions) { rec in
                        Button { addRecipient(rec.address) } label: {
                            HStack(spacing: 6) {
                                Image(systemName: rec.symbol)
                                    .font(.system(size: 11))
                                    .foregroundStyle(rec.kind == .agent ? p.voice : p.mail)
                                Text(rec.name).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                                if rec.name.lowercased() != rec.address.lowercased() {
                                    Text(rec.address).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
                                }
                                Spacer(minLength: 4)
                                Text(rec.badge).font(.system(size: 10.5, weight: .medium)).foregroundStyle(p.faint)
                            }
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.card2))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    if showContactsPrompt, let onRequestContacts {
                        Button { onRequestContacts() } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "person.2")
                                    .font(.system(size: 11))
                                    .foregroundStyle(p.mail)
                                Text("Search Mac Contacts…")
                                    .font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink)
                                Spacer(minLength: 4)
                                Text("Allow once")
                                    .font(.system(size: 10.5, weight: .medium)).foregroundStyle(p.faint)
                            }
                            .padding(.horizontal, 8).padding(.vertical, 5)
                            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.card2.opacity(0.85)))
                            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.line, lineWidth: 1))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help("Allow Counterphase to look up names and email addresses from Apple Contacts (iCloud, Gmail, Outlook)")
                    }
                }
                .padding(.leading, 60)
            }
        }
    }

    private var quickMenu: some View {
        Menu {
            if !agents.isEmpty {
                Section("Agents") {
                    ForEach(agents) { rec in
                        Button { addRecipient(rec.address) } label: {
                            Label("\(rec.name) (\(rec.address))", systemImage: rec.symbol)
                        }
                    }
                }
            }
            if !people.isEmpty {
                Section("Favourite people") {
                    ForEach(people) { rec in
                        Button { addRecipient(rec.address) } label: {
                            Label("\(rec.name) (\(rec.address))", systemImage: rec.symbol)
                        }
                    }
                }
            }
            let topContacts = Array(contacts.prefix(12))
            if !topContacts.isEmpty {
                Section("Contacts (iCloud, Gmail, Outlook)") {
                    ForEach(topContacts) { rec in
                        Button { addRecipient(rec.address) } label: {
                            Label(rec.name == rec.address ? rec.address : "\(rec.name) (\(rec.address))", systemImage: rec.symbol)
                        }
                    }
                }
            }
            let topRecent = Array(recent.prefix(10))
            if !topRecent.isEmpty {
                Section("Recent correspondents") {
                    ForEach(topRecent) { rec in
                        Button { addRecipient(rec.address) } label: {
                            Label(rec.name == rec.address ? rec.address : "\(rec.name) (\(rec.address))", systemImage: rec.symbol)
                        }
                    }
                }
            }
            if !contactsAuthorized, let onRequestContacts {
                Divider()
                Button { onRequestContacts() } label: {
                    Label("Use Mac Contacts (iCloud, Gmail, Outlook)…", systemImage: "person.2")
                }
            }
            if agents.isEmpty && people.isEmpty && topContacts.isEmpty && topRecent.isEmpty {
                Text("Type a name or email address, or save agents in Settings → Agents.")
            }
        } label: {
            Image(systemName: "person.badge.plus")
                .font(.system(size: 12)).foregroundStyle(p.dim)
                .frame(width: 22, height: 20)
                .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("Pick a saved agent, favourite person, Mac Contact, or recent correspondent")
        .accessibilityLabel("Add saved recipient to \(label)")
    }

    private func addRecipient(_ address: String) {
        draft = ""
        change(RecipientParsing.merge(addresses, [address.lowercased()]))
    }

    private func chip(_ a: String) -> some View {
        HStack(spacing: 4) {
            Text(a).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).truncationMode(.middle)
            if !`static` {
                Button { change(addresses.filter { $0 != a }) } label: {
                    Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundStyle(p.faint)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(a)")
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 2)
        .background(Capsule().fill(p.mail.opacity(0.12)))
        .overlay(Capsule().strokeBorder(p.mail.opacity(0.3)))
        .fixedSize()
    }

    private func commit() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let found = RecipientParsing.addresses(trimmed)
        if !found.isEmpty {
            draft = ""
            change(RecipientParsing.merge(addresses, found))
            return
        }
        if let firstMatch = suggestions.first {
            addRecipient(firstMatch.address)
        }
    }
}

/// Addresses typed into a recipient field.
enum RecipientParsing {
    /// "Sam <sam@example.com>, lee@example.org" → both addresses, lower case; anything without an @ is dropped.
    static func addresses(_ s: String) -> [String] {
        s.split(whereSeparator: { ",; \n\t".contains($0) })
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "<>\"'")).lowercased() }
            .filter { $0.wholeMatch(of: /[^@\s]+@[^@\s]+\.[^@\s]+/) != nil }
    }

    static func merge(_ existing: [String], _ new: [String]) -> [String] {
        var out = existing
        for a in new where !out.contains(where: { $0.lowercased() == a }) { out.append(a) }
        return out
    }
}
