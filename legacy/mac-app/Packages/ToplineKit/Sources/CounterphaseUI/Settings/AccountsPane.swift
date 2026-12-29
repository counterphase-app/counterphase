// Settings → Accounts (2 December 2026): one calm card per account (avatar, address, provider, connection) and one
// line saying which folders it reads, with Change… opening a single-column sheet of folders in three groups. The
// grouping, names and summary live in AccountFolders.swift. Outlook / Hotmail (3 December 2026): "Sign in with
// Microsoft" uses the app's built-in client id; the reader's own id is an advanced override, and without a built-in
// id it is the setup path (docs: connecting mail → Outlook and Hotmail).

import SwiftUI
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

struct AccountsPane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openURL) private var openURL
    @Bindable var model: SettingsModel
    var tint: Color
    /// Outlook: the field for the reader's own client id is open.
    @State private var ownClientID = false

    var body: some View {
        GuidedTitle(symbol: "person.crop.circle", title: "Accounts",
                    subtitle: "Mail accounts, task apps, and notes & export folders in one place.",
                    tint: tint).settingAnchor("pane.accounts")
        GuidedHeading("Mail accounts", tint: tint)
            .settingAnchor("accounts.mail")
            .onAppear { model.reloadConnections() }
        if model.accounts.isEmpty { GuidedNote("No account yet.") }
        ForEach(model.accounts) { a in
            AccountCard(model: model, account: a, tint: tint)
        }
        if !model.pendingKeychainCleanups.isEmpty {
            GuidedCard(tint: ConsentBox.warm) {
                HStack(spacing: 10) {
                    Image(systemName: "key.slash").font(.system(size: 14)).foregroundStyle(ConsentBox.warm)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Saved credentials waiting to be removed").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                        let names = model.pendingKeychainCleanups.map(\.username).joined(separator: ", ")
                        GuidedNote("Counterphase couldn't delete the Keychain credentials for \(names) when removed.")
                    }
                    Spacer(minLength: 8)
                    QuietButton(title: "Retry cleanup", color: ConsentBox.warm) { model.retryCredentialCleanup() }
                }
            }
        }
        if model.addingAccount {
            addForm
                .onAppear { if model.form.clientID.isEmpty { model.form.clientID = model.suggestedOutlookClientID } }
        } else {
            HStack { PillButton("Add an account", primary: tint) { model.addingAccount = true }; Spacer(minLength: 0) }
            .settingAnchor("accounts.add")
        }
        if let readwise = model.services.readwise {
            GuidedHeading("Reading list", tint: tint).padding(.top, 6).settingAnchor("section.readwise")
            ReadwiseCard(sync: readwise, tint: tint)
        }
        GuidedHeading("Task apps", tint: SettingsPane.tasks.tint(p)).padding(.top, 6).settingAnchor("section.tasks")
        TaskAppsPane(model: model, tint: SettingsPane.tasks.tint(p), embedded: true)
        GuidedHeading("Notes & export", tint: SettingsPane.knowledge.tint(p)).padding(.top, 6).settingAnchor("section.knowledge")
        KnowledgePane(model: model, tint: SettingsPane.knowledge.tint(p), embedded: true)
    }

    private var addForm: some View {
        GuidedCard(tint: tint) {
            GuidedHeading("Add an account", tint: tint)
            ChipPicker(options: [(MailAccount.Provider.icloud, "iCloud"), (.gmail, "Gmail"), (.outlook, "Outlook / Hotmail")],
                       selection: $model.form.provider, tint: tint, mark: { AnyView(ProviderMark(provider: $0, size: 14)) })
            GuidedField(label: "Address", placeholder: "you@example.com", text: $model.form.address)
            if model.form.provider == .outlook {
                if !model.form.outlookIsOneClick || ownClientID || !model.form.cleanClientID.isEmpty {
                    GuidedField(label: model.form.outlookIsOneClick ? "Your own client ID (optional)" : "Application (client) ID",
                                placeholder: "00000000-0000-0000-0000-000000000000", text: $model.form.clientID)
                        .help("From your own app registration's Overview page in Microsoft Entra. Not a secret; no password is stored.")
                } else {
                    QuietButton(title: "Use your own client ID…", color: p.dim) { ownClientID = true }
                        .help("Advanced: sign in through your own Microsoft Entra registration instead of Counterphase's")
                }
            } else {
                GuidedField(label: "App password", placeholder: "xxxx-xxxx-xxxx-xxxx", text: $model.form.password, secure: true)
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                let help = model.form.passwordHelp
                GuidedNote(help.text)
                if let link = help.link {
                    Button(link.title) { openURL(link.url) }
                        .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(tint).fixedSize()
                }
            }
            HStack(spacing: 10) {
                if model.form.provider == .outlook {
                    PillButton(model.form.test == .testing ? "Signing in…" : "Sign in with Microsoft", primary: tint) {
                        Task { await model.signInAndAdd() }
                    }
                    .disabled(!model.form.canTest)
                } else {
                    PillButton(model.form.test == .testing ? "Testing…" : "Test and add", primary: tint) { Task { await model.testAndAdd() } }
                        .disabled(!model.form.canTest)
                }
                QuietButton(title: "Cancel") { model.addingAccount = false; model.form = AccountForm(); ownClientID = false }
                Spacer(minLength: 0)
            }
            if case .failed(let why) = model.form.test {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    GuidedNote("That did not work: \(why).", color: p.overdue)
                    if model.form.provider != .outlook {
                        QuietButton(title: "Add anyway", color: tint) { model.addWithoutTest() }.fixedSize()
                    }
                }
            }
        }
    }
}

/// One account: who, where, whether it syncs, and which folders it reads.
struct AccountCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: SettingsModel
    var account: MailAccount
    var tint: Color
    @State private var showFolders = false
    @State private var confirmRemove = false
    @State private var editingPassword = false
    @State private var newPassword = ""

    var body: some View {
        let connection = model.connections[account.id] ?? .notSyncedYet
        GuidedCard {
            HStack(spacing: 12) {
                SenderAvatar(account.username, size: 34)
                    .overlay(alignment: .bottomTrailing) {      // the service's mark on the avatar's corner
                        ProviderMark(provider: account.provider, size: 13)
                            .padding(2.5)
                            .background(Circle().fill(p.card))
                            .offset(x: 4, y: 4)
                    }
                VStack(alignment: .leading, spacing: 2) {
                    Text(account.username).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(p.ink)
                        .lineLimit(1).truncationMode(.middle)
                    Text(Self.providerName(account.provider)).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                        .help(account.host)
                }
                Spacer(minLength: 8)
                StatusPill(text: connection.label, color: color(connection)).fixedSize()
                    .help(Self.statusHelp(connection))
                menu
            }
            if !staticRendering {
                recoveryRow(connection: connection)
            }
            if let fb = model.accountFeedback[account.id] {
                GuidedNote(fb.text, color: fb.failed ? p.overdue : p.dim)
            }
            Rectangle().fill(p.line).frame(height: 1)
            HStack(spacing: 10) {
                Image(systemName: "folder").font(.system(size: 13, weight: .medium)).foregroundStyle(tint)
                    .accessibilityHidden(true)
                let discovered = model.discoveredFolders(account.id)
                Text(([AccountFolders.summary(account, discovered: discovered)] + [AccountUsageCopy.summary(account)].compactMap { $0 })
                        .joined(separator: " · ")).font(.system(size: 13.5)).foregroundStyle(p.text)
                    .lineLimit(1).truncationMode(.tail)
                    .help(AccountFolders.summaryHelp(account, discovered: discovered))
                Spacer(minLength: 8)
                PillButton("Folders & use…", compact: true, help: "Which folders show in Counterphase, and who uses this account") { showFolders = true }
                    .fixedSize()
            }
            if let note = model.gmailAllMailNote(account) {
                GuidedNote(note)
            }
            let sendable = model.sendableAccounts
            if sendable.count > 1 || (sendable.count == 1 && sendable[0].id != account.id) {
                Rectangle().fill(p.line).frame(height: 1)
                replyFromRow(sendable: sendable)
            }
        }
        .sheet(isPresented: $showFolders) {
            AccountFoldersSheet(model: model, accountID: account.id, tint: tint).counterphaseTheme()
        }
        .confirmationDialog("Remove \(account.username)?", isPresented: $confirmRemove) {
            Button("Remove", role: .destructive) { model.removeAccount(account.id) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Counterphase stops reading it and forgets its password. The mailbox itself is not touched.")
        }
    }

    @ViewBuilder private func replyFromRow(sendable: [MailAccount]) -> some View {
        let current = account.defaultReplyAccountID.flatMap { id in sendable.first { $0.id == id } }
        let labelText = current?.username ?? (account.submission != nil ? account.username : "Save to Drafts")
        HStack(spacing: 10) {
            Image(systemName: "arrowshape.turn.up.left").font(.system(size: 13, weight: .medium)).foregroundStyle(tint)
                .accessibilityHidden(true)
            Text("Reply from").font(.system(size: 13.5)).foregroundStyle(p.text)
            Spacer(minLength: 8)
            if staticRendering {
                Text(labelText).font(.system(size: 13)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
            } else {
                Menu {
                    if account.submission != nil {
                        Button { model.setDefaultReplyAccount(nil, for: account.id) } label: {
                            if current == nil {
                                Label(account.username, systemImage: "checkmark")
                            } else {
                                Text(account.username)
                            }
                        }
                    }
                    ForEach(sendable.filter { $0.id != account.id }) { other in
                        Button { model.setDefaultReplyAccount(other.id, for: account.id) } label: {
                            if current?.id == other.id {
                                Label(other.username, systemImage: "checkmark")
                            } else {
                                Text(other.username)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(labelText).lineLimit(1).truncationMode(.middle).foregroundStyle(p.ink)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                    }
                    .font(.system(size: 13))
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(p.card2))
                    .overlay(Capsule().strokeBorder(p.line))
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help("Default account used when replying to mail received in \(account.username)")
                .accessibilityLabel("Reply from \(labelText)")
            }
        }
    }

    @ViewBuilder private func recoveryRow(connection: AccountConnection) -> some View {
        let busy = model.reconnectingAccountID == account.id
        let needsAttention: Bool = switch connection {
        case .failed, .noPassword: true
        case .connected, .notSyncedYet: false
        }
        if needsAttention || editingPassword {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    let message: String = switch connection {
                    case .failed: account.provider == .outlook
                        ? "Sync failed. Retry or sign in with Microsoft again."
                        : "Sync failed. Retry or update your app password."
                    case .noPassword: "No password saved for this account."
                    default: "Update app password for \(account.username)"
                    }
                    Text(message)
                        .font(.system(size: 12.5))
                        .foregroundStyle(needsAttention ? p.overdue : p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    if busy {
                        ProgressView().controlSize(.small)
                    } else {
                        if case .failed = connection {
                            QuietButton(title: "Retry") { model.retryAccountSync(account.id) }
                                .help("Retry syncing this account now")
                        }
                        if account.provider == .outlook {
                            PillButton("Sign in again", primary: p.overdue, compact: true) {
                                Task { await model.resignInOutlook(account.id) }
                            }
                            .help("Sign in with Microsoft again to refresh access")
                        } else if !editingPassword {
                            PillButton("Update password…", primary: tint, compact: true) {
                                editingPassword = true
                            }
                            .help("Enter a new app password for this account")
                        }
                    }
                }
                if editingPassword && account.provider != .outlook {
                    HStack(alignment: .bottom, spacing: 8) {
                        GuidedField(label: "New app password", placeholder: "xxxx-xxxx-xxxx-xxxx", text: $newPassword, secure: true)
                        PillButton(busy ? "Testing…" : "Test & save", primary: tint, compact: true) {
                            Task {
                                if await model.updateAccountPassword(account.id, password: newPassword) {
                                    newPassword = ""
                                    editingPassword = false
                                }
                            }
                        }
                        .disabled(newPassword.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                        QuietButton(title: "Cancel") {
                            newPassword = ""
                            editingPassword = false
                        }
                    }
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
                .fill((needsAttention ? p.overdue : p.line).opacity(0.08)))
        }
    }

    @ViewBuilder private var menu: some View {
        let icon = Image(systemName: "ellipsis").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
            .frame(width: 26, height: 26).contentShape(Rectangle())
        if staticRendering {
            icon
        } else {
            Menu {
                Button("Retry sync") { model.retryAccountSync(account.id) }
                if account.provider == .outlook {
                    Button("Sign in again…") { Task { await model.resignInOutlook(account.id) } }
                } else {
                    Button("Update password…") { editingPassword = true }
                }
                Divider()
                Button("Change folders…") { showFolders = true }
                Divider()
                Button("Remove account…", role: .destructive) { confirmRemove = true }
            } label: { icon }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .frame(width: 26, height: 26)     // a borderless menu's own ideal width can be the whole window
            .help("More")
            .accessibilityLabel("More for \(account.username)")
        }
    }

    private func color(_ c: AccountConnection) -> Color {
        switch c {
        case .connected: p.today
        case .failed: p.overdue
        case .notSyncedYet: p.faint
        case .noPassword: ConsentBox.warm
        }
    }

    static func statusHelp(_ c: AccountConnection) -> String {
        func when(_ ts: Timestamp) -> String {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_GB")
            f.dateFormat = "d MMM HH:mm"
            return f.string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
        }
        return switch c {
        case .connected(let ts): "Last synced \(when(ts))"
        case .failed(let ts): "The sync at \(when(ts)) could not read every folder. Try Sync Now or check your connection."
        case .notSyncedYet: "It syncs within a few minutes of being added."
        case .noPassword: "No app password is saved. Use Update password to reconnect."
        }
    }

    static func providerName(_ p: MailAccount.Provider) -> String {
        switch p {
        case .gmail: "Gmail"
        case .outlook: "Outlook"
        case .icloud: "iCloud"
        case .other: "IMAP"
        }
    }
}

/// Change…: Inbox only, All folders or Choose, then every folder in one column, grouped Main, Your folders, Other
/// folders, Not read by default. Each row is the friendly name, its role in faint words on the same line, and a switch;
/// the server's own name is on hover. Your folders' switches mean "show in Counterphase" and move only under Choose.
/// What the Change… sheet edits: Settings' accounts, or onboarding's (which a replay keeps until it is finished).
@MainActor protocol AccountFoldersEditing: AnyObject {
    func folderAccount(_ id: String) -> MailAccount?
    func folderRows(_ id: String) -> [AccountFolderRow]
    func setFolderChoice(_ choice: FolderChoice, account id: String)
    func setSync(_ on: Bool, folder: String, account id: String)
    /// Look up asks the server with the saved password; onboarding lists the folders when the account is tested.
    var canLookUpFolders: Bool { get }
    func readFolders(_ id: String) async
}

extension SettingsModel: AccountFoldersEditing {
    func folderAccount(_ id: String) -> MailAccount? { accounts.first { $0.id == id } }
    func folderRows(_ id: String) -> [AccountFolderRow] {
        folderAccount(id).map { AccountFolders.rows($0, serverFolders: serverFolders[id] ?? [], discovered: discoveredFolders(id),
                                                    specialUse: SpecialUse.load(account: id, from: store)) } ?? []
    }
    var canLookUpFolders: Bool { true }
}

struct AccountFoldersSheet: View {
    @Environment(\.apPalette) private var p
    @Environment(\.dismiss) private var dismiss
    /// Read through the existential; the class behind it is @Observable, so the sheet still follows its changes.
    var model: any AccountFoldersEditing
    var accountID: String
    var tint: Color
    @State private var lookingUp = false

    static let size = CGSize(width: 480, height: 560)

    var body: some View {
        let account = model.folderAccount(accountID)
        let rows = model.folderRows(accountID)
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Folders & use").font(.system(size: 17, weight: .semibold)).foregroundStyle(p.ink)
                Text(account?.username ?? "").font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
            }
            .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 12)
            Rectangle().fill(p.line).frame(height: 1)
            GuidedScroll {
                VStack(alignment: .leading, spacing: 18) {
                    if let account {
                        ChipPicker(options: FolderChoice.allCases.map { ($0, AccountFolders.label($0)) },
                                   selection: Binding(get: { account.folderChoice },
                                                      set: { model.setFolderChoice($0, account: accountID) }),
                                   tint: tint, help: AccountFolders.help)
                            .accessibilityLabel("Show in Counterphase")
                    }
                    ForEach(AccountFolders.Group.allCases, id: \.self) { group in
                        // Junk and Trash are left to the mail app: no switches, only one that is on (to turn it off).
                        let inGroup = rows.filter { $0.group == group && (group != .notByDefault || $0.sync) }
                        if !inGroup.isEmpty { section(group, inGroup) }
                    }
                    GuidedNote(AccountUsageCopy.junkNote)
                    GuidedNote(AccountFolders.serverNote)
                    // Who uses this account (7 December 2026): Me, Me and an agent, Agent only.
                    if let settings = model as? SettingsModel {
                        AccountUsageSection(model: settings, accountID: accountID, tint: tint)
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Rectangle().fill(p.line).frame(height: 1)
            HStack(spacing: 12) {
                if model.canLookUpFolders {
                    QuietButton(title: lookingUp ? "Looking up…" : "Look up folders on the server", color: tint) {
                        Task { lookingUp = true; await model.readFolders(accountID); lookingUp = false }
                    }
                    .disabled(lookingUp)
                    .help("Lists the folders the server really has, with a read-only login")
                }
                Spacer(minLength: 8)
                PillButton("Done", primary: tint) { dismiss() }
                    .keyboardShortcut(.defaultAction)
                    .fixedSize()
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
        }
        .frame(width: Self.size.width)
        .frame(minHeight: 380, idealHeight: Self.size.height)
        .background(p.background)
    }

    static func rowHelp(_ row: AccountFolderRow) -> String {
        let server = "On the server: \(row.name)"
        guard row.group == .filed, !row.editable else { return server }
        return server + ". Choose picks folders one by one"
    }

    private func section(_ group: AccountFolders.Group, _ rows: [AccountFolderRow]) -> some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.group, style: .continuous)
        return VStack(alignment: .leading, spacing: 6) {
            Text(group.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                .padding(.leading, 4)
                .help(group.help)
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    if i > 0 { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 12) }
                    folderRow(row)
                }
            }
            .background(shape.fill(p.card))
            .overlay(shape.strokeBorder(p.line, lineWidth: 1))
        }
    }

    private func folderRow(_ row: AccountFolderRow) -> some View {
        HStack(spacing: 8) {
            Text(row.title).font(.system(size: 13.5)).foregroundStyle(p.ink).lineLimit(1).layoutPriority(1)
            if let role = row.role {
                Text(role).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
            }
            Spacer(minLength: 8)
            GuidedSwitch(row.group == .filed ? "Show \(row.title)" : "Read \(row.title)", on: Binding(get: { row.sync }, set: { model.setSync($0, folder: row.name, account: accountID) }))
                .disabled(!row.editable)
                .opacity(row.editable ? 1 : 0.5)
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 36)
        .contentShape(Rectangle())
        .help(Self.rowHelp(row))
    }
}
