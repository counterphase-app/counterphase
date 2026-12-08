// R3-C views: the Messages section at the top of Out there (Telegram "waiting on you" cards and group digest lines),
// the Brief's "Waiting on you" posts, and the Telegram channels and Telegram messages cards in Settings → Feeds.
// Same three layers as everywhere: content, the violet callout (why, in code; gist when the model wrote one), pills.

import SwiftUI
import CounterphaseCore

// MARK: - Out there: Messages

struct TelegramMessagesSection: View {
    @Environment(\.apPalette) private var p
    @Bindable var connection: TelegramConnection
    var now: Date

    var body: some View {
        let s = connection.snapshot
        VStack(alignment: .leading, spacing: 12) {
            SectionHeader(icon: .reply, title: "Messages", subtitle: "Telegram, read-only: who is waiting on you, and what your groups said",
                          tint: p.world)
            if s.waiting.isEmpty && s.digests.isEmpty {
                EmptyNote(text: "Nobody is waiting on you on Telegram.")
            }
            ForEach(s.waiting) { w in
                TelegramWaitingCard(waiting: w, now: now, open: { connection.open(w) }, notNow: { connection.dismiss(w) },
                                    priority: w.fromBot ? nil : connection.isPriority(w.userID),
                                    setPriority: { on in
                                        if on { connection.alwaysShow(userID: w.userID, name: w.person) } else { connection.stopAlwaysShowing(w.userID) }
                                    })
            }
            ForEach(s.digests) { d in TelegramDigestRow(digest: d, now: now) }
            if s.quiet > 0 {
                Text(s.quiet == 1 ? "1 message held quietly" : "\(s.quiet) messages held quietly")
                    .font(.system(size: 12.5)).foregroundStyle(p.faint)
                    .help("From the last day: not from a priority contact, and nothing in them needs you. Read them in Telegram.")
            }
        }
        .padding(.top, 26)
    }
}

struct TelegramWaitingCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var waiting: TelegramWaiting
    var now: Date
    var open: () -> Void
    var notNow: () -> Void
    /// Whether the sender always shows; nil for a bot (no menu).
    var priority: Bool? = nil
    var setPriority: (Bool) -> Void = { _ in }

    var body: some View {
        let indent = APLayout.cardIndent
        ContentCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 11) {
                    SenderAvatar(waiting.person)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(waiting.person).font(APType.name).foregroundStyle(p.ink).lineLimit(1)
                        HStack(spacing: 6) {
                            CategoryChip("Telegram", hue: .blue)
                            if let reason = waiting.reason { NoiseChip(reason: reason) }
                            Text("·").foregroundStyle(p.faint)
                            Text(AgeText.short(waiting.since, now: now)).foregroundStyle(p.faint)
                        }
                        .font(APType.meta)
                    }
                    Spacer(minLength: 0)
                    if let priority { moreMenu(priority) }
                }
                Text(waiting.text).font(APType.subject).foregroundStyle(p.ink).lineSpacing(4).lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 12).padding(.leading, indent)
                VoiceCallout(summary: nil, why: waiting.why(now: now))
                    .padding(.top, 12).padding(.leading, indent)
                VStack(spacing: 0) {
                    Rectangle().fill(p.line).frame(height: 1)
                    HStack(spacing: 6) {
                        PillButton("Open in Telegram", icon: .open, action: open)
                        PillButton("Not now", action: notNow)
                        Spacer(minLength: 0)
                    }
                    .padding(.top, 10)
                }
                .padding(.top, 12).padding(.leading, indent)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(waiting.person): \(waiting.text)"))
    }

    /// The `…` menu: always show this person, or stop.
    @ViewBuilder
    private func moreMenu(_ on: Bool) -> some View {
        let dots = Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
            .frame(width: 26, height: 22).contentShape(Rectangle())
        if staticRendering { dots } else { menu(on, dots) }
    }

    private func menu(_ on: Bool, _ dots: some View) -> some View {
        Menu {
            if on {
                Button("Stop always showing \(waiting.person)") { setPriority(false) }
            } else {
                Button("Always show messages from \(waiting.person)") { setPriority(true) }
            }
        } label: { dots }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help("More")
        .accessibilityLabel(Text("More for \(waiting.person)"))
    }
}

struct TelegramDigestRow: View {
    @Environment(\.apPalette) private var p
    var digest: TelegramDigest
    var now: Date

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            SenderAvatar(digest.title, size: 24)
            VStack(alignment: .leading, spacing: 3) {
                Text(digest.line).font(APType.row).foregroundStyle(p.ink).lineLimit(1)
                if !digest.gist.isEmpty {
                    Text(digest.gist).font(APType.whyInline).foregroundStyle(p.voice).lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(AgeText.short(digest.latest, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
        }
        .padding(.vertical, 10).padding(.horizontal, 14)
        .frame(minHeight: 46)
        .rowSurface(RowShape(kind: .solo), selected: false, palette: p)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Brief: Waiting on you

/// Only real "waiting on you" items reach the Brief; group digests stay in Out there.
struct BriefWaitingSection: View {
    @Environment(\.apPalette) private var p
    var waiting: [TelegramWaiting]
    var now: Date
    var open: (TelegramWaiting) -> Void
    var more: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHeader(icon: .reply, title: "Waiting on you", subtitle: "Telegram messages from people you talk to",
                          tint: p.world, link: "Feeds", onLink: more)
            ForEach(waiting.prefix(3)) { w in
                HStack(alignment: .top, spacing: 10) {
                    SenderAvatar(w.person, size: 28)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(w.person).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                        Text(w.text).font(.system(size: 13.5)).foregroundStyle(p.text).lineLimit(2)
                        Text(w.why(now: now)).font(APType.whyInline).foregroundStyle(p.voice)
                    }
                    .help(w.reason ?? "")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    PillButton("Open", compact: true) { open(w) }
                }
                .padding(.vertical, 10).padding(.horizontal, 14)
                .rowSurface(RowShape(kind: .solo), selected: false, palette: p)
            }
        }
        .padding(.top, 30)
    }
}

// MARK: - Settings → Out there

/// Add a public Telegram channel after agreeing to the host.
struct TelegramChannelsSettingsCard: View {
    @Bindable var model: SettingsModel
    var tint: Color
    private let kind = BuiltInConnection.telegramChannel
    @State private var draft = ""
    @State private var ticked = false
    @State private var note: String?

    var name: String? { ConnectionAddress.telegramChannel(draft) }

    var needsConsent: Bool { !model.allowedHosts.contains(kind.host) }

    var body: some View {
        GuidedCard(tint: needsConsent && !draft.isEmpty ? ConsentBox.warm : nil) {
            InfoHeading("Add a channel", info: kind.disclosure(), tint: tint)
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Channel", placeholder: "@channelname or t.me/channelname", text: $draft)
                PillButton("Add", primary: tint) { add() }.disabled(name == nil || (needsConsent && !ticked))
            }
            if needsConsent && !draft.isEmpty {
                ConsentBox(statement: kind.disclosure(), detail: "Shown under Privacy and data. Remove it to stop.", ticked: $ticked)
            }
            if !draft.isEmpty, let n = name {
                GuidedNote("Will read \(ConnectionAddress.url(kind, name: n).absoluteString)")
            } else if !draft.isEmpty {
                GuidedNote("A channel name is 5–32 letters, digits or underscores.")
            } else if let note {
                GuidedNote(note)
            }
        }
    }

    func add() {
        guard let n = name, !(needsConsent && !ticked) else { return }
        do {
            if needsConsent { try FeedStore.allow(kind.host, in: model.store) }
            try FeedStore(model.store.db).add(ConnectionAddress.url(kind, name: n), kind: .post, title: ConnectionAddress.label(kind, name: n),
                                              now: model.services.now())
            draft = ""; ticked = false
            note = "Added \(ConnectionAddress.label(kind, name: n)). It shows with your feeds below."
            model.reloadOutThere()
            model.services.sourcesChanged(.feeds(adding: ConnectionAddress.label(kind, name: n)))
        } catch {
            note = "That could not be added."
        }
    }
}

/// The user's own API ID and hash, then phone → code → two-step password; Log out and Forget.
struct TelegramSettingsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var connection: TelegramConnection
    var tint: Color

    var body: some View {
        GuidedCard {
            HStack {
                GuidedHeading("Telegram messages", tint: tint)
                Spacer()
                StatusPill(text: connection.statusLine, color: connection.auth.isReady ? p.world : p.faint)
            }
            if !connection.canConnect {
                // Honest about this build: no form for credentials that could not be used.
                GuidedNote("Telegram messages cannot connect in this build yet. It needs Telegram's own library, which is not included. Your priority contacts below are kept for when it is.")
            } else {
                GuidedNote("Read-only: Counterphase never sends, reacts or marks anything as read. It shows only messages from priority contacts and ones that need you; the rest is held quietly. Everything is read on this Mac through Telegram's own library; the summary model sees group messages only if you allowed it in Settings → AI & Usage.")
                signIn
            }
            TelegramPriorityContacts(connection: connection)
        }
    }

    @ViewBuilder
    private var signIn: some View {
            switch connection.auth {
            case .needsCredentials, .loggedOut where !connection.hasCredentials:
                GuidedNote("Use your own API ID and hash from my.telegram.org → API development tools. They are kept in the Keychain.")
                HStack(alignment: .bottom, spacing: 10) {
                    GuidedField(label: "API ID", placeholder: "1234567", text: $connection.apiIDDraft, width: 130)
                    GuidedField(label: "API hash", placeholder: "32 letters and digits", text: $connection.apiHashDraft, secure: true)
                    PillButton("Save", primary: tint) { Task { await connection.saveCredentials() } }
                        .disabled(connection.apiIDDraft.isEmpty || connection.credentialProblem != nil)
                }
                if let problem = connection.credentialProblem { GuidedNote(problem) }
            case .loggedOut:
                PillButton("Sign in", primary: tint) { Task { await connection.connect() } }.disabled(connection.busy)
            case .waitingForPhone:
                step("Phone number", "+1 202-555-0103", text: $connection.phoneDraft, secure: false) { await connection.submitPhone() }
            case .waitingForCode(let sentTo):
                GuidedNote("Telegram sent a code to \(sentTo).")
                step("Code", "12345", text: $connection.codeDraft, secure: false) { await connection.submitCode() }
            case .waitingForPassword(let hint):
                if !hint.isEmpty { GuidedNote("Hint: \(hint)") }
                step("Two-step verification password", "Password", text: $connection.passwordDraft, secure: true) { await connection.submitPassword() }
            case .ready:
                EmptyView()
            case .unavailable(let why):
                GuidedNote(why)
            }
            if let n = connection.notice { GuidedNote(n) }
            if connection.hasCredentials {
                HStack {
                    Spacer()
                    QuietButton(title: "Log out and Forget", color: p.overdue) { Task { await connection.forget() } }
                }
            }
    }

    private func step(_ label: String, _ placeholder: String, text: Binding<String>, secure: Bool, submit: @escaping () async -> Void) -> some View {
        HStack(alignment: .bottom, spacing: 10) {
            GuidedField(label: label, placeholder: placeholder, text: text, secure: secure)
            PillButton("Continue", primary: tint) { Task { await submit() } }.disabled(text.wrappedValue.isEmpty || connection.busy)
        }
    }
}

/// Priority contacts: always shown. Added from a message's `…` menu; removed here. Recent replies count when allowed.
struct TelegramPriorityContacts: View {
    @Environment(\.apPalette) private var p
    @Bindable var connection: TelegramConnection

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(p.line).frame(height: 1).padding(.vertical, 4)
            Text("Always show").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                .help("Everyone else shows only when a message needs you: a direct question, a mention, something time-sensitive.")
            if connection.priority.contacts.isEmpty {
                GuidedNote("No one yet. Add people from a message's … menu: Always show messages from …")
            }
            ForEach(connection.priority.contacts) { c in
                HStack(spacing: 10) {
                    SenderAvatar(c.name, size: 22)
                    Text(c.name).font(.system(size: 13.5)).foregroundStyle(p.text).lineLimit(1)
                    Spacer(minLength: 0)
                    QuietButton(title: "Remove") { connection.stopAlwaysShowing(c.userID) }
                        .help("Show \(c.name) only when something needs you")
                }
            }
            Toggle(isOn: Binding(get: { connection.priority.recentReplies }, set: { connection.setRecentReplies($0) })) {
                Text("Also people you replied to in the last 30 days").font(.system(size: 12.5)).foregroundStyle(p.text)
            }
            .toggleStyle(.checkbox)
            .help("Writing back to someone is a good sign they matter. Turn off to rely on your list alone.")
        }
    }
}
