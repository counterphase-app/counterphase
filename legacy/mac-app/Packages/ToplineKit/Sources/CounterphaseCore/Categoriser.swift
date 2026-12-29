// Bulk detection and categories by code. Port of tools/nc/nclib/categorise.py: cheap heuristics on headers,
// sender and subject, in English, French, Spanish, German and Italian.

import Foundation

/// The stored header fields the categoriser reads. Optional strings mirror SQL NULLs.
public struct CategoriserInput: Codable, Sendable, Hashable {
    public var listUnsub: Int
    public var listId: String?
    public var precedence: String?
    public var esp: Int
    public var returnPath: String?
    public var autoSubmitted: String?
    public var inReplyTo: String?
    public var snippet: String?
    public var fromName: String?
    public var fromAddr: String?
    public var subject: String?
    /// Revision 2: a one-click List-Unsubscribe-Post header (1), and the host of the List-Unsubscribe link. Nil for mail
    /// stored before they were kept, and in the prototype's golden files.
    public var listUnsubPost: Int?
    public var listUnsubHost: String?

    enum CodingKeys: String, CodingKey {
        case esp, precedence, snippet, subject
        case listUnsub = "list_unsub", listId = "list_id", returnPath = "return_path", autoSubmitted = "auto_submitted"
        case inReplyTo = "in_reply_to", fromName = "from_name", fromAddr = "from_addr"
        case listUnsubPost = "list_unsub_post", listUnsubHost = "list_unsub_host"
    }

    public init(listUnsub: Int = 0, listId: String? = "", precedence: String? = "", esp: Int = 0, returnPath: String? = "",
                autoSubmitted: String? = "", inReplyTo: String? = "", snippet: String? = "", fromName: String? = "",
                fromAddr: String? = "", subject: String? = "", listUnsubPost: Int? = nil, listUnsubHost: String? = nil) {
        self.listUnsub = listUnsub; self.listId = listId; self.precedence = precedence; self.esp = esp; self.returnPath = returnPath
        self.autoSubmitted = autoSubmitted; self.inReplyTo = inReplyTo; self.snippet = snippet; self.fromName = fromName
        self.fromAddr = fromAddr; self.subject = subject; self.listUnsubPost = listUnsubPost; self.listUnsubHost = listUnsubHost
    }
}

public enum Categoriser {
    public static let categories: [MailCategory] = [.receipt, .delivery, .notification, .newsletter, .promotion, .other]

    static let espDomains = ["sendgrid.net", "amazonses.com", "mailchimp", "mcsv.net", "mcdlv.net", "rsgsv.net", "mandrillapp.com",
                             "mailgun.org", "sparkpostmail.com", "createsend.com", "cmail", "klaviyo", "hubspot", "sailthru",
                             "exacttarget.com", "salesforce.com", "mailjet.com", "sendinblue.com", "brevo.com", "substack.com",
                             "beehiiv.com", "customer.io", "postmarkapp.com", "intercom-mail.com", "bnc3.", "mktomail.com",
                             "emarsys.net", "braze.com", "iterable.com", "ghost.io", "convertkit", "kit-mail", "mlsend.com"]
    static let noreply = PyRegex(#"^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|noreply|ne[-_.]?pas[-_.]?repondre|no[-_.]?responder|"#
        + #"mailer[-_.]?daemon|postmaster|bounce|notifications?|notify|alerts?|auto[-_.]?confirm|automated|system)\b|"#
        + #"no[-_.]?reply|noreply|donotreply"#, ignoreCase: true)
    public static let roleLocal = PyRegex(#"^(info|news|newsletter|hello|hi|team|support|service|contact|marketing|sales|billing|orders?|"#
        + #"shop|store|account|accounts|admin|updates?|digest|mail|email|members?|community|press|events?|"#
        + #"offers?|deals|promo|rewards|customer|kundenservice|kontakt|bonjour|hola|ciao|bestellung)\b"#, ignoreCase: true)
    /// Unambiguous commercial/promotional sender local-parts (excludes editorial `news@`/`newsletter@` and transactional `billing@`/`orders@`).
    public static let commercialLocal = PyRegex(
        #"^(promo|promos|promotion|promotions|offer|offers|deal|deals|marketing|sales|shop|store|boutique|"#
        + #"offre|offres|pub|publicite|werbung|angebot|angebote|oferta|ofertas|commercial|ads?)(?:\b|_)"#, ignoreCase: true)
    private static let relayTwoPartTLDs: Set<String> = [
        "co.uk", "org.uk", "ac.uk", "com.au", "co.nz", "co.jp", "com.br", "co.za"
    ]
    private static let relayTLDs: Set<String> = [
        "com", "net", "org", "uk", "fr", "de", "es", "it", "nl", "ch", "be", "at", "ca", "au", "us", "eu", "io", "co",
        "shop", "store", "app", "news", "media", "info"
    ]

    /// Decodes an Apple Hide My Email / Private Relay sender address of the form
    /// `<orig_local>_at_<domain_with_underscores>_<token1>_<token2>@privaterelay.appleid.com` (or `@icloud.com`)
    /// back to `<orig_local>@<domain>`. Returns nil for ordinary addresses.
    public static func unwrapHideMyEmail(_ addr: String?) -> String? {
        guard let addr, let at = addr.lastIndex(of: "@") else { return nil }
        let local = addr[..<at]
            .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "<\"'")))
            .lowercased()
        let host = addr[addr.index(after: at)...]
            .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ">\"'")))
            .lowercased()
        guard host == "privaterelay.appleid.com" || host == "icloud.com" else { return nil }
        guard let marker = local.range(of: "_at_") else { return nil }
        let origLocal = String(local[..<marker.lowerBound])
        guard !origLocal.isEmpty else { return nil }
        let parts = local[marker.upperBound...].split(separator: "_").map(String.init)
        // Two trailing random relay tokens after the domain prevent false matches on ordinary `_at_` locals.
        guard parts.count >= 4 else { return nil }
        if parts.count >= 5 {
            for i in stride(from: parts.count - 4, through: 1, by: -1) {
                let pair = parts[i] + "." + parts[i + 1]
                if relayTwoPartTLDs.contains(pair) {
                    return origLocal + "@" + parts[0...(i + 1)].joined(separator: ".")
                }
            }
        }
        for i in stride(from: parts.count - 3, through: 1, by: -1) {
            if relayTLDs.contains(parts[i]) {
                return origLocal + "@" + parts[0...i].joined(separator: ".")
            }
        }
        return nil
    }

    /// The unwrapped sender address when Hide My Email / Private Relay is used, otherwise the normalised address.
    public static func effectiveAddress(_ addr: String?) -> String {
        unwrapHideMyEmail(addr) ?? (addr ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// True when the sender's real local-part (unwrapping Apple Hide My Email) is a dedicated promotional address
    /// such as `promo@`, `offers@`, `deals@`, `marketing@`, `sales@`, `shop@`, or `boutique@`.
    public static func isCommercialAddress(_ addr: String?) -> Bool {
        let effective = effectiveAddress(addr)
        guard let at = effective.firstIndex(of: "@"), at > effective.startIndex else { return false }
        let local = String(effective[..<at])
        return commercialLocal.matches(local)
    }
    public static let freemail: Set<String> = ["gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com", "outlook.com", "hotmail.com",
        "live.com", "yahoo.com", "yahoo.fr", "yahoo.es", "yahoo.co.uk", "proton.me", "protonmail.com", "gmx.ch", "gmx.de", "gmx.net",
        "bluewin.ch", "hotmail.fr", "hotmail.es", "msn.com", "aol.com", "pm.me", "fastmail.com", "hispeed.ch", "sunrise.ch", "web.de",
        "orange.fr", "free.fr", "telefonica.net", "hey.com"]

    static let delivery = PyRegex(
        #"\b(shipped|shipment|out for delivery|delivered|delivery|dispatched|on its way|on the way|tracking|track your|parcel|package|"#
        + #"colis|livraison|livr[ée]e?|exp[ée]di[ée]e?|exp[ée]dition|suivi de|env[ií]o|enviado|paquete|entrega|entregado|reparto|"#
        + #"sendung|zustellung|zugestellt|versandt|versendet|paket|lieferung|spedizione|spedito|consegna|pacco|ready for (pickup|collection))\b"#,
        ignoreCase: true)
    static let carriers = ["dhl", "ups.com", "fedex", "post.ch", "laposte", "colissimo", "chronopost", "correos", "dpd", "gls", "royalmail",
                           "hermes", "evri", "seur", "mrw", "tnt.", "usps", "planzer", "quickpac", "mondialrelay", "postnl", "bpost"]
    static let receipt = PyRegex(
        #"(^\s*ordered\b|\b(receipt|invoice|order confirmation|order confirmed|your order|order (no|number|#|received|placed)|"#
        + #"thanks for (your )?(order|purchase)|your purchase|payment (received|confirmation|successful)|"#
        + #"thank you for your (order|purchase|payment)|purchase confirmation|booking confirmation|your booking|e-?ticket|refund|"#
        + #"re[çc]u|facture|commande|confirmation de (commande|paiement|r[ée]servation)|paiement|remboursement|"#
        + #"recibo|factura|pedido|confirmaci[óo]n de (pedido|pago|reserva)|pago recibido|reembolso|"#
        + #"rechnung|quittung|bestellung|bestellbest[äa]tigung|zahlung|buchungsbest[äa]tigung|erstattung|"#
        + #"ricevuta|fattura|ordine|conferma (d\'?ordine|di pagamento)|rimborso)\b)"#, ignoreCase: true)
    static let promo = PyRegex(
        #"(\d{1,2} ?%|\b(sale|off|offer|offers|deal|deals|discount|promo|coupon|voucher|save|savings|black friday|cyber monday|"#
        + #"free shipping|last chance|ends (today|tonight|soon)|limited time|new arrivals|just dropped|exclusive|gift guide|"#
        + #"shop now|don\'t miss|soldes|offre|offres|r[ée]duction|rabais|remise|vente priv[ée]e|derni[èe]re chance|nouveaut[ée]s|"#
        + #"oferta|ofertas|descuento|rebajas|[úu]ltima oportunidad|novedades|gratis|"#
        + #"rabatt|angebot|angebote|aktion|gutschein|sparen|nur heute|neuheiten|sconto|offerta|saldi)\b)"#, ignoreCase: true)
    static let security = PyRegex(
        #"\b(verification code|security code|one[- ]time|otp|2fa|two[- ]factor|sign[- ]?in|log[- ]?in|new device|password|verify your|"#
        + #"confirm your (email|account)|code de (v[ée]rification|s[ée]curit[ée])|connexion|mot de passe|"#
        + #"c[óo]digo de (verificaci[óo]n|seguridad)|inicio de sesi[óo]n|contrase[ñn]a|"#
        + #"best[äa]tigungscode|sicherheitscode|anmeldung|passwort|codice di verifica)\b"#, ignoreCase: true)
    static let notify = PyRegex(
        #"\b(notification|alert|reminder|statement|update[ds]?|your account|activity|summary|report|invitation|invited|"#
        + #"appointment|scheduled|renew(al|s|ed)?|expir(es|ing|ed)|subscription|terms|policy|welcome|"#
        + #"rappel|relev[ée]|mise [àa] jour|votre compte|rendez-vous|abonnement|bienvenue|"#
        + #"recordatorio|aviso|actualizaci[óo]n|su cuenta|tu cuenta|cita|suscripci[óo]n|bienvenid[oa]|"#
        + #"erinnerung|benachrichtigung|mitteilung|ihr konto|termin|abo|willkommen|promemoria|avviso)\b"#, ignoreCase: true)
    static let newsletter = PyRegex(#"\b(newsletter|digest|weekly|daily|monthly|edition|issue #?\d+|roundup|briefing|bulletin|"#
        + #"hebdo|lettre|bolet[íi]n|semanal|wochenr[üu]ckblick)\b"#, ignoreCase: true)
    public static let urgent = PyRegex(
        #"\b(urgent|asap|action required|response required|deadline|by (today|tomorrow|monday|tuesday|wednesday|thursday|friday)|"#
        + #"important|please (confirm|reply|respond|review|sign)|rsvp|d[ée]lai|merci de (confirmer|r[ée]pondre)|"#
        + #"urgente|por favor (confirma|responde)|dringend|frist|bitte (best[äa]tigen|antworten))\b"#, ignoreCase: true)
    public static let replyPrefix = PyRegex(#"^\s*(re|aw|sv|antw|tr|rv)\s*:"#, ignoreCase: true)
    static let nameSplit = PyRegex(#"[\s,]+"#)
    static let nameWord = PyRegex(#"^[^\W\d_][^\W\d_'.\-]*$"#)

    public static func domain(_ addr: String?) -> String {
        guard let addr, addr.pyContains("@") else { return "" }
        return addr.pySplit("@").last!
    }

    /// Last two labels (three for co.uk-style); good enough for grouping senders.
    public static func orgDomain(_ addr: String?) -> String {
        let d = domain(addr).pySplit(".")
        if d.count >= 3 && d[d.count - 1].pyLen == 2 && ["co", "com", "org", "ac", "gov"].contains(d[d.count - 2]) {
            return d.suffix(3).joined(separator: ".")
        }
        return d.suffix(2).joined(separator: ".")
    }

    public static func isNoreply(_ addr: String?) -> Bool {
        guard let addr, !addr.isEmpty else { return false }
        return noreply.matches(addr.pySplit("@")[0])
    }

    /// The list of bulk evidence.
    public static func bulkReasons(_ m: CategoriserInput) -> [String] {
        var out: [String] = []
        if m.listUnsub != 0 { out.append("list-unsubscribe") }
        if !(m.listId ?? "").isEmpty { out.append("list-id") }
        if ["bulk", "list", "junk"].contains(m.precedence ?? "") { out.append("precedence") }
        if m.esp != 0 { out.append("esp-header") }
        let rp = domain(m.returnPath ?? ""), fd = domain(m.fromAddr ?? "")
        if espDomains.contains(where: { rp.pyContains($0) || fd.pyContains($0) }) { out.append("esp-domain") }
        if isNoreply(m.fromAddr ?? "") { out.append("no-reply") }
        let auto = (m.autoSubmitted ?? "").isEmpty ? "no" : m.autoSubmitted!
        if !["", "no"].contains(auto) { out.append("auto-submitted") }
        return out
    }

    /// An ESP header alone is weak (transactional mail from people's tools carries it too).
    public static func isBulk(_ ev: [String]) -> Bool { ev.contains { $0 != "esp-header" } }

    public static func looksPersonal(_ m: CategoriserInput, _ ev: [String]) -> Bool {
        if isBulk(ev) || ev.contains("esp-header") { return false }
        let addr = m.fromAddr ?? ""
        if roleLocal.matches(addr.pySplit("@")[0]) { return false }
        let words = nameSplit.split((m.fromName ?? "").pyStrip).filter { !$0.isEmpty }
        let human = (2...4).contains(words.count) && words.allSatisfy { nameWord.match($0) != nil }
        return freemail.contains(domain(addr)) || human
    }

    /// (category, security flag).
    public static func categorise(_ m: CategoriserInput, _ ev: [String], newsletterSender: Bool = false) -> (MailCategory, Bool) {
        let subj = m.subject ?? ""
        let text = subj + " " + (m.snippet ?? "").pyPrefix(160)
        let addr = m.fromAddr ?? ""
        let sender = (m.fromName ?? "") + " " + addr
        let bulk = isBulk(ev)
        let automated = bulk || ev.contains("esp-header")
        let sec = security.matches(subj)
        let isReply = !(m.inReplyTo ?? "").isEmpty || replyPrefix.match(subj) != nil
        if isReply && !automated { return (.other, sec) }
        if sec && automated { return (.notification, true) }
        if automated || !looksPersonal(m, ev) {
            if delivery.matches(subj) || (carriers.contains { addr.pyContains($0) } && !promo.matches(subj)) { return (.delivery, sec) }
            if receipt.matches(subj) && !(promo.matches(subj) && m.listUnsub != 0) { return (.receipt, sec) }
        }
        if !automated { return (.other, sec) }
        if newsletterSender || newsletter.matches(sender + " " + subj) { return (.newsletter, sec) }
        if promo.matches(text) && (m.listUnsub != 0 || !(m.listId ?? "").isEmpty) { return (.promotion, sec) }
        if ev.contains("no-reply") || ev.contains("auto-submitted") || notify.matches(subj) { return (.notification, sec) }
        if !(m.listId ?? "").isEmpty { return (.newsletter, sec) }
        if m.listUnsub != 0 { return (.promotion, sec) }
        return (.notification, sec)
    }
}
