// Every link the app hands to macOS goes through here (CounterphaseCore/ExternalLinks.swift has `LinkPolicy`).
// Links outside the provenance's policy are dropped. Non-https links from untrusted or agent provenance always show
// the full URL and ask before opening. Views get the same check through `.safeLinks()`, which `counterphaseTheme()`
// applies to the window and Settings (defaulting to `.untrusted`), so a `Link` or a link in model text is checked too.

import SwiftUI
import CounterphaseCore
#if os(macOS)
import AppKit
#endif

public enum SafeOpen {
    /// Optional content-free audit sink set by the runtime (records blocked links and confirmed non-HTTPS opens).
    @MainActor public static var onAudit: (@Sendable (SecurityAuditEntry) -> Void)?

    /// Opens `url` when `LinkPolicy` permits it for `provenance`. Every non-https open for `.untrusted` or `.agent`
    /// shows the full URL and asks every time. False when it was refused, declined, or nothing opened it.
    @MainActor @discardableResult
    public static func open(_ url: URL, provenance: LinkProvenance = .untrusted,
                            confirm: ((String, URL) -> Bool)? = nil,
                            opener: ((URL) -> Bool)? = nil) -> Bool {
        guard LinkPolicy.allows(url, provenance: provenance) else {
            onAudit?(SecurityAuditEntry(
                ts: Timestamp(Date().timeIntervalSince1970),
                source: .link,
                score: 40,
                signals: [.appSchemeLink],
                action: .blockedLink,
                target: SecurityAuditEntry.schemeTarget(url)
            ))
            return false
        }
        if LinkPolicy.requiresConfirmation(url, provenance: provenance) {
            let app = handlerName(url) ?? (url.scheme?.lowercased() ?? "another app")
            let ask = confirm ?? confirmNonHTTPS
            guard ask(app, url) else { return false }
            onAudit?(SecurityAuditEntry(
                ts: Timestamp(Date().timeIntervalSince1970),
                source: .link,
                score: 0,
                signals: [],
                action: .confirmedNonHTTPSLink,
                target: SecurityAuditEntry.schemeTarget(url)
            ))
        }
        if let opener { return opener(url) }
        #if os(macOS)
        return NSWorkspace.shared.open(url)
        #else
        return false
        #endif
    }

    /// The same, for closures typed `(URL) -> Void`.
    @MainActor public static func openQuietly(_ url: URL, provenance: LinkProvenance = .untrusted) {
        open(url, provenance: provenance)
    }

    /// For SwiftUI's `openURL`: allowed https / app-built links go to the system; non-https untrusted/agent links
    /// show the full-URL confirmation; disallowed links are discarded.
    @MainActor
    public static func action(_ url: URL, provenance: LinkProvenance = .untrusted) -> OpenURLAction.Result {
        guard LinkPolicy.allows(url, provenance: provenance) else {
            onAudit?(SecurityAuditEntry(
                ts: Timestamp(Date().timeIntervalSince1970),
                source: .link,
                score: 40,
                signals: [.appSchemeLink],
                action: .blockedLink,
                target: SecurityAuditEntry.schemeTarget(url)
            ))
            return .discarded
        }
        if LinkPolicy.requiresConfirmation(url, provenance: provenance) {
            _ = open(url, provenance: provenance)
            return .handled
        }
        return .systemAction
    }

    @MainActor
    static func handlerName(_ url: URL) -> String? {
        #if os(macOS)
        guard let app = NSWorkspace.shared.urlForApplication(toOpen: url) else { return nil }
        let bundle = Bundle(url: app)
        let name = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
            ?? (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String)
            ?? app.deletingPathExtension().lastPathComponent
        return name.isEmpty ? nil : name
        #else
        return nil
        #endif
    }

    @MainActor
    public static func confirmNonHTTPS(_ app: String, _ url: URL) -> Bool {
        #if os(macOS)
        let alert = NSAlert()
        alert.messageText = "Open in \(app)?"
        alert.informativeText = "This link does not use HTTPS:\n\n\(url.absoluteString)\n\nCounterphase asks every time before opening a non-HTTPS link."
        alert.addButton(withTitle: "Open")
        alert.addButton(withTitle: "Cancel")
        return alert.runModal() == .alertFirstButtonReturn
        #else
        return false
        #endif
    }
}

extension View {
    /// Checks every `Link` and text link below against `LinkPolicy` for `provenance` (default `.untrusted`).
    public func safeLinks(_ provenance: LinkProvenance = .untrusted) -> some View {
        environment(\.openURL, OpenURLAction { SafeOpen.action($0, provenance: provenance) })
    }
}
