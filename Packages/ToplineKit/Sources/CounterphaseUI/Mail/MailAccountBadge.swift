// Discreet account indicator for multi-account Mail rows and Brief mail items, plus the Mail tab's account filter
// menu. Accounts and provider kinds come directly from configured `MailAccount` records; providers are never guessed
// from domain names. Lookups run against an in-memory map built once per account list change.

import SwiftUI
import CounterphaseMail

/// Resolved account metadata cached in memory for O(1) lookup per row.
public struct MailAccountInfo: Equatable, Hashable, Sendable, Identifiable {
    public var id: String
    public var provider: MailAccount.Provider
    public var address: String

    public init(id: String, provider: MailAccount.Provider, address: String) {
        self.id = id
        self.provider = provider
        self.address = address.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public init(_ account: MailAccount) {
        self.init(id: account.id, provider: account.provider, address: account.username)
    }

    /// The full email address when present, otherwise the account id.
    public var label: String { address.isEmpty ? id : address }
}

/// Account id → provider/address lookup map, resolved once when the configured accounts change.
public struct MailAccountDirectory: Equatable, Sendable {
    public private(set) var accounts: [MailAccountInfo]
    private var byID: [String: MailAccountInfo]
    private var byLowerID: [String: MailAccountInfo]

    public init(_ accounts: [MailAccountInfo] = []) {
        self.accounts = accounts
        var exact: [String: MailAccountInfo] = [:]
        var lower: [String: MailAccountInfo] = [:]
        exact.reserveCapacity(accounts.count)
        lower.reserveCapacity(accounts.count)
        for account in accounts {
            exact[account.id] = account
            let key = account.id.lowercased()
            if lower[key] == nil { lower[key] = account }
        }
        self.byID = exact
        self.byLowerID = lower
    }

    public init(mailAccounts: [MailAccount]) {
        self.init(mailAccounts.map(MailAccountInfo.init))
    }

    /// Badges and the Mail account filter appear only when the user has more than one configured mail account.
    public var showsBadges: Bool { accounts.count > 1 }

    /// Look up the configured account for a message's `account` field. Never guesses from domain names.
    public func info(for accountID: String) -> MailAccountInfo? {
        guard !accountID.isEmpty else { return nil }
        return byID[accountID] ?? byLowerID[accountID.lowercased()]
    }

    /// Account info to show on a list row or Brief mail item; nil with 0 or 1 account, or when the account is unknown.
    public func badge(for accountID: String) -> MailAccountInfo? {
        guard showsBadges else { return nil }
        return info(for: accountID)
    }

    public func contains(accountID: String) -> Bool {
        info(for: accountID) != nil
    }

    /// Matches a message's `account` id against an active account filter id.
    public static func matches(_ itemAccountID: String, filterID: String) -> Bool {
        guard !itemAccountID.isEmpty, !filterID.isEmpty else { return false }
        return itemAccountID == filterID || itemAccountID.caseInsensitiveCompare(filterID) == .orderedSame
    }
}

/// Neutral SF Symbol or tiny monogram representing each configured `MailAccount.Provider` without brand artwork.
public enum MailAccountGlyph: Equatable, Sendable {
    case monogram(String)
    case symbol(String)

    public static func forProvider(_ provider: MailAccount.Provider) -> MailAccountGlyph {
        switch provider {
        case .icloud: .symbol("icloud")
        case .gmail: .monogram("G")
        case .outlook: .monogram("O")
        case .other: .symbol("envelope")
        }
    }

    public static func providerName(_ provider: MailAccount.Provider) -> String {
        switch provider {
        case .icloud: "iCloud"
        case .gmail: "Gmail"
        case .outlook: "Outlook"
        case .other: "IMAP"
        }
    }

    public static func hue(for provider: MailAccount.Provider) -> ChipHue {
        switch provider {
        case .icloud: .blue
        case .gmail: .coral
        case .outlook: .teal
        case .other: .grey
        }
    }
}

/// Quiet 15×15 pt circular account mark (monogram or SF Symbol) aligned with the sender line, showing the full address
/// on hover. Fixed frame guarantees no layout shift and no wrapping.
struct MailAccountBadgeView: View {
    @Environment(\.apPalette) private var p
    var account: MailAccountInfo

    var body: some View {
        let glyph = MailAccountGlyph.forProvider(account.provider)
        let hue = MailAccountGlyph.hue(for: account.provider)
        let fill: Color = account.provider == .other ? p.card2 : hue.color(p).opacity(p.isDark ? 0.22 : 0.14)
        ZStack {
            Circle().fill(fill)
            switch glyph {
            case .monogram(let letter):
                Text(letter)
                    .font(.system(size: 9.5, weight: .semibold, design: .rounded))
                    .foregroundStyle(p.dim)
            case .symbol(let name):
                Image(systemName: name)
                    .font(.system(size: 8.5, weight: .medium))
                    .foregroundStyle(p.dim)
            }
        }
        .frame(width: 15, height: 15)
        .fixedSize()
        .apHelp(account.label)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(MailAccountGlyph.providerName(account.provider)) account, \(account.label)"))
    }
}

/// Discreet account filter menu for the Mail tab ("All accounts ▾", or the active account's mark and address).
/// Hidden automatically when only one account is configured.
struct MailAccountFilterMenu: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    var model: MailViewModel

    var body: some View {
        if model.accounts.showsBadges {
            let active = model.accountFilter.flatMap { model.accounts.info(for: $0) }
            let help = active.map { "Showing mail for \($0.label). Click to switch accounts" } ?? "Filter mail by account"
            if staticRendering {
                label(active: active)
                    .apHelp(help)
            } else {
                Menu {
                    Button {
                        model.setAccountFilter(nil)
                    } label: {
                        if model.accountFilter == nil {
                            Label("All accounts", systemImage: "checkmark")
                        } else {
                            Text("All accounts")
                        }
                    }
                    Divider()
                    ForEach(model.accounts.accounts) { account in
                        Button {
                            model.setAccountFilter(account.id)
                        } label: {
                            if model.accountFilter == account.id {
                                Label(account.label, systemImage: "checkmark")
                            } else {
                                Text(account.label)
                            }
                        }
                    }
                } label: {
                    label(active: active)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .onHover { hover = $0 }
                .apHelp(help)
                .accessibilityLabel(Text(active.map { "Account filter: \($0.label)" } ?? "Account filter: All accounts"))
            }
        }
    }

    private func label(active: MailAccountInfo?) -> some View {
        HStack(spacing: 5) {
            if let active {
                MailAccountBadgeView(account: active)
                Text(active.label)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 220, alignment: .leading)
            } else {
                Text("All accounts")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(hover ? p.text : p.dim)
                    .lineLimit(1)
            }
            Image(systemName: "chevron.down")
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundStyle(p.faint)
        }
        .padding(.horizontal, 9).padding(.vertical, 4)
        .background(Capsule().fill(active != nil ? p.card : (hover ? p.card2 : p.card)))
        .overlay(Capsule().strokeBorder(active != nil ? p.mail.opacity(0.45) : p.line))
        .contentShape(Capsule())
    }
}
