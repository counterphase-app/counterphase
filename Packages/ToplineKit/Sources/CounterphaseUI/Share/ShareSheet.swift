// The Share sheet (⇧S): To (names or addresses, favourites as chips), the note written by the assistant model in the
// owner's style (editable, Regenerate), the item as it will look, From, and Send (⌘↩). "Open in composer" widens it
// to a full message: subject, Cc, Bcc and a taller note. "More…" is the macOS share picker (NSSharingServicePicker via
// ShareLink: Messages, AirDrop…) with the title and link. Short titles; explanations on hover.

import SwiftUI
import CounterphaseCore

public struct ShareSheet: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: ShareModel
    var close: () -> Void
    @FocusState private var toFocused: Bool
    @State private var favouriteNames: [String: String] = [:]

    public init(model: ShareModel, close: @escaping () -> Void) { self.model = model; self.close = close }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            switch model.phase {
            case .sent(let line): sent(line)
            case .uncertain(let line): uncertain(line)
            default: form
            }
        }
        .padding(20)
        .frame(width: model.expanded ? 680 : 540)
        .background(p.background)
        .task { await model.start() }
        .onAppear { toFocused = true }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "square.and.arrow.up").foregroundStyle(p.mail)
            Text("Share").font(.system(size: 16, weight: .semibold)).foregroundStyle(p.ink).fixedSize()
            Text(model.item.title).font(.system(size: 13)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 0)
            moreButton
                .help("Share the title and link with Messages, AirDrop, Notes and other apps")
        }
    }

    /// "More…": the macOS share picker (NSSharingServicePicker, through ShareLink) with the title and link only.
    @ViewBuilder private var moreButton: some View {
        let label = Label("More…", systemImage: "ellipsis.circle").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
        if let link = model.item.link {
            ShareLink(item: link, subject: Text(model.item.title), message: Text(model.item.title)) { label }.buttonStyle(.plain).fixedSize()
        } else {
            ShareLink(item: model.item.title) { label }.buttonStyle(.plain).fixedSize()
        }
    }

    @ViewBuilder private var form: some View {
        toSection
        if model.expanded { composerFields }
        noteSection
        itemPreview
        optionsRow
        if case .failed(let why) = model.phase {
            Text(why).font(.system(size: 12.5)).foregroundStyle(p.overdue)
        }
        buttons
    }

    // MARK: To

    private var toSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("To").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).frame(width: 34, alignment: .leading)
                FlowChips(spacing: 6) {
                    ForEach(model.recipients) { r in recipientChip(r) }
                    toField
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(toFocused ? p.mail.opacity(0.55) : p.line))
            if model.resolving { HStack(spacing: 8) { WorkingDots(tint: p.mail); Text("Finding who that is…").font(.system(size: 12)).foregroundStyle(p.dim) } }
            ForEach(model.ambiguities) { a in ambiguity(a) }
            ForEach(model.notFound, id: \.self) { q in notFound(q) }
            if !model.favourites.isEmpty { favouriteChips }
        }
    }

    private var toField: some View {
        Group {
            if staticRendering {
                Text(model.toText.isEmpty ? placeholder : model.toText).foregroundStyle(model.toText.isEmpty ? p.faint : p.ink)
            } else {
                TextField(placeholder, text: $model.toText)
                    .textFieldStyle(.plain)
                    .focused($toFocused)
                    .onSubmit { Task { await model.commitTo() } }
                    .disabled(model.phase != .editing)
            }
        }
        .font(.system(size: 13.5))
        .frame(minWidth: 180)
        .help("A name, a nickname or an address. You can write \"send this to Sam and Alex\". Press Return to check who it is.")
    }

    private var placeholder: String { model.recipients.isEmpty ? "Name or address, e.g. \"share to Sam\"" : "Add someone" }

    private func recipientChip(_ r: ShareCandidate) -> some View {
        HStack(spacing: 4) {
            if r.origin == .favourite { Image(systemName: "star.fill").font(.system(size: 9)).foregroundStyle(p.mail) }
            Text(r.display).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
            Button { model.remove(r) } label: { Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.dim) }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(r.display)")
                .disabled(model.phase != .editing)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(Capsule().fill(p.mail.opacity(0.12)))
        .help(r.origin.label)
        .fixedSize()
    }

    private func ambiguity(_ a: ShareModel.Ambiguity) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Which \(a.query)?").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink)
                Spacer()
                QuietButton(title: "Neither") { model.dismissAmbiguity(a.query) }
            }
            ForEach(a.candidates) { c in
                Button { Task { await model.pick(c, for: a.query) } } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "person.crop.circle").foregroundStyle(p.mail)
                        Text(c.display).font(.system(size: 13)).foregroundStyle(p.ink)
                        if !c.detail.isEmpty { Text(c.detail).font(.system(size: 11.5)).foregroundStyle(p.faint) }
                        Spacer()
                        Text(c.origin.label).font(.system(size: 11)).foregroundStyle(p.faint)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
    }

    private func notFound(_ q: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "questionmark.circle").foregroundStyle(p.overdue)
            Text("No address for \"\(q)\". Type the address, or add them to Favourite people.").font(.system(size: 12.5)).foregroundStyle(p.text)
            Spacer()
            if model.contacts == .notAsked {
                QuietButton(title: "Look in Contacts", color: p.mail) { Task { await model.allowContacts() } }
                    .help("Counterphase asks macOS for access to Contacts, then looks up names there. Nothing is copied.")
            }
            QuietButton(title: "Dismiss") { model.dismissNotFound(q) }
        }
    }

    private var favouriteChips: some View {
        HStack(spacing: 6) {
            Text("Favourites").font(.system(size: 11.5)).foregroundStyle(p.faint)
            ForEach(model.favourites.prefix(6)) { f in
                let on = model.recipients.contains { $0.address == f.address.lowercased() }
                Button { Task { await model.addFavourite(f) } } label: {
                    Text(f.name).font(APType.pill).lineLimit(1).fixedSize()
                        .foregroundStyle(on ? p.ink : p.text)
                        .padding(.horizontal, 10).padding(.vertical, 3)
                        .background(Capsule().fill(on ? p.mail.opacity(0.18) : p.card2))
                        .overlay(Capsule().strokeBorder(on ? p.mail.opacity(0.5) : p.line))
                }
                .buttonStyle(.plain)
                .disabled(on || model.phase != .editing)
                .help(f.address)
            }
        }
    }

    // MARK: Composer fields

    private var composerFields: some View {
        VStack(alignment: .leading, spacing: 8) {
            GuidedField(label: "Subject", placeholder: "Subject", text: $model.subjectLine)
            HStack(spacing: 10) {
                GuidedField(label: "Cc", placeholder: "Addresses", text: $model.ccText)
                GuidedField(label: "Bcc", placeholder: "Addresses", text: $model.bccText)
            }
        }
    }

    // MARK: Note

    private var noteSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text("Note").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                noteStatus
                Spacer()
                if model.aiBlocked == nil, model.noteState != .unavailable {
                    QuietButton(title: "Regenerate", color: p.voice) { Task { await model.regenerate() } }
                        .disabled(model.noteState == .writing || model.phase != .editing)
                        .help("Write the note again, in your style. Say what to mention in the To line after a colon, e.g. \"Sam: the bit about tides\"")
                }
            }
            Group {
                if staticRendering {
                    Text(model.note.isEmpty ? "A line from you" : model.note).foregroundStyle(model.note.isEmpty ? p.faint : p.ink)
                        .frame(maxWidth: .infinity, minHeight: noteHeight, alignment: .topLeading)
                } else {
                    TextEditor(text: $model.note).scrollContentBackground(.hidden).frame(height: noteHeight)
                }
            }
            .font(.system(size: 13.5))
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
            .overlay(alignment: .topLeading) {
                if model.noteState == .writing { WorkingBar().padding(.horizontal, 6) }
            }
            .disabled(model.phase != .editing)
        }
    }

    private var noteHeight: CGFloat { model.expanded ? 150 : 64 }

    @ViewBuilder private var noteStatus: some View {
        switch model.noteState {
        case .writing:
            HStack(spacing: 6) { WorkingDots(tint: p.voice, size: 4); Text("Writing in your style…").font(.system(size: 11.5)).foregroundStyle(p.dim) }
        case .unavailable:
            Text("No assistant model: write your own").font(.system(size: 11.5)).foregroundStyle(p.faint)
                .help("Choose an assistant model in Settings → AI & Usage to have the note written for you")
        case .blocked(let why):
            Text(why).font(.system(size: 11.5)).foregroundStyle(p.faint)
        case .failed(let why):
            Text(why).font(.system(size: 11.5)).foregroundStyle(p.overdue)
        case .idle:
            if !model.note.isEmpty, !model.noteEdited {
                Text("Written by Counterphase; edit freely").font(.system(size: 11.5)).foregroundStyle(p.faint)
            }
        }
    }

    // MARK: The item

    private var itemPreview: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(model.item.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(2)
            let source = ShareEmailBuilder.sourceLine(model.item, dateStyle: ShareEmailBuilder.day)
            if !source.isEmpty { Text(source).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1) }
            if !model.item.gist.isEmpty {
                Text(model.item.gist).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(model.expanded ? 4 : 2)
            } else if model.noteState == .writing {
                Text("Writing a short gist…").font(.system(size: 12)).foregroundStyle(p.faint)
            }
            if model.includeKeyPoints, !model.item.keyPoints.isEmpty {
                ForEach(Array(model.item.keyPoints.prefix(ShareEmailBuilder.maxKeyPoints).enumerated()), id: \.offset) { _, k in
                    Text("• " + k).font(.system(size: 12)).foregroundStyle(p.text).lineLimit(2)
                }
            }
            if let link = model.item.link {
                Text(link.absoluteString).font(.system(size: 11.5)).foregroundStyle(p.mail).lineLimit(1).truncationMode(.middle)
            } else if model.item.kind == .mail {
                Text("Shared by reference: the email's text is not included").font(.system(size: 11.5)).foregroundStyle(p.faint)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
        .overlay(alignment: .leading) { RoundedRectangle(cornerRadius: 2).fill(p.voice).frame(width: 3).padding(.vertical, 6) }
        .help("How the item appears in the email, below your note")
    }

    private var optionsRow: some View {
        HStack(spacing: 16) {
            if !model.item.keyPoints.isEmpty {
                toggle("Key points", on: $model.includeKeyPoints, help: "Add the summary's key points below the gist")
            }
            if model.item.kind == .mail, model.item.mailText != nil {
                toggle("Include the email's text", on: $model.includeMailText,
                       help: "Off by default: only the title, sender, date and gist go. On: the email's text is quoted too")
            }
            Spacer()
            if model.accounts.count > 1 {
                Picker("From", selection: $model.accountID) {
                    ForEach(model.accounts) { a in Text(a.address).tag(Optional(a.id)) }
                }
                .pickerStyle(.menu).fixedSize()
                .help("The account it is sent from")
            } else if let a = model.accounts.first {
                Text("From " + a.address).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
            }
        }
        .disabled(model.phase != .editing)
    }

    private func toggle(_ title: String, on: Binding<Bool>, help: String) -> some View {
        HStack(spacing: 6) {
            GuidedSwitch(tint: p.mail, on: on)
            Text(title).font(.system(size: 12.5)).foregroundStyle(p.text).fixedSize()
        }
        .help(help)
    }

    // MARK: Buttons

    private var buttons: some View {
        HStack(spacing: 10) {
            if !model.expanded {
                QuietButton(title: "Open in composer") { withAnimation(.snappy(duration: 0.2)) { model.expanded = true } }
                    .help("Subject, Cc, Bcc and more room for the note")
            }
            Spacer()
            if let why = model.sendBlocker, model.phase == .editing, !model.recipients.isEmpty || !model.toText.isEmpty {
                Text(why).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
            }
            if case .failed = model.phase {
                QuietButton(title: "Edit") { model.editAgain() }
            }
            Button("Cancel", action: close).keyboardShortcut(.cancelAction)
            Button {
                Task { await model.send() }
            } label: {
                if model.phase == .sending { HStack(spacing: 6) { ProgressView().controlSize(.small); Text("Sending…") } }
                else { Text("Send") }
            }
            .keyboardShortcut(.return, modifiers: .command)
            .buttonStyle(.borderedProminent)
            .tint(p.mail)
            .disabled(!model.canSend)
            .help(model.recipients.isEmpty ? "Send (⌘↩)" : "Send to " + model.recipients.map(\.address).joined(separator: ", ") + " (⌘↩)")
        }
    }

    // MARK: After Send

    private func sent(_ line: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(p.today)
                Text(line).font(.system(size: 13.5)).foregroundStyle(p.ink)
            }
            Text("To " + model.recipients.map(\.address).joined(separator: ", ")).font(.system(size: 12.5)).foregroundStyle(p.dim)
            ForEach(model.favouriteOffers) { c in
                HStack(spacing: 8) {
                    if model.addedFavourites.contains(c.address) {
                        Image(systemName: "star.fill").foregroundStyle(p.mail)
                        Text("\(c.display) is a favourite").font(.system(size: 12.5)).foregroundStyle(p.text)
                    } else {
                        GuidedField(placeholder: "Name", text: Binding(get: { favouriteNames[c.address] ?? c.name },
                                                                         set: { favouriteNames[c.address] = $0 }), width: 160)
                        Text(c.address).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                        Spacer()
                        PillButton("Add to favourites", symbol: "star", primary: p.mail,
                                   help: "Next time, \"share to \(c.firstName ?? "them")\" finds this address") {
                            Task { _ = await model.saveFavourite(c, name: favouriteNames[c.address] ?? c.name) }
                        }
                    }
                }
            }
            HStack { Spacer(); Button("Done", action: close).keyboardShortcut(.defaultAction) }
        }
    }

    private func uncertain(_ line: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(p.overdue)
                Text(line).font(.system(size: 13.5)).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
            }
            HStack { Spacer(); Button("Close", action: close).keyboardShortcut(.defaultAction) }
        }
    }
}

/// Chips that wrap onto the next line.
struct FlowChips: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 480
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width { x = 0; y += line + spacing; line = 0 }
            x += size.width + spacing
            line = max(line, size.height)
        }
        return CGSize(width: width, height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for (i, s) in subviews.enumerated() {
            var size = s.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            if x > bounds.minX, x + size.width > bounds.maxX { x = bounds.minX; y += line + spacing; line = 0 }
            // The field (last) takes the rest of the line.
            if i == subviews.count - 1 { size.width = max(size.width, bounds.maxX - x) }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: size.width, height: size.height))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}
