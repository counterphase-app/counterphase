// Ask's local related words: adds obvious near-synonyms (e.g. consulate ↔ embassy) and plain word forms
// (plural, -ing, -ed) on-device so common multilingual/synonym queries connect even when no model is set up or slow.
// The model's search terms (AskSearchTerms) do the heavy lifting; on-device word embeddings add close neighbours in
// the UI module (AskMeaning).

import Foundation

public enum AskLocalTerms {
    /// Words that mean nearly the same thing in a mailbox. Each word finds the others. Kept small and unambiguous; no
    /// word under four letters (the store's search matches word starts, so "car" would find "card").
    static let groups: [[String]] = [
        ["consulate", "consular", "embassy", "ambassade", "consulat", "konsulat", "botschaft"],
        ["invoice", "invoices", "bill", "billing", "facture", "rechnung"],
        ["receipt", "receipts", "order confirmation"],
        ["flat", "apartment", "appartement", "wohnung"],
        ["tenancy", "lease", "rental agreement"],
        ["landlord", "letting agent", "property manager", "régie"],
        ["parcel", "package", "delivery", "shipment", "colis"],
        ["refund", "reimbursement", "remboursement"],
        ["appointment", "booking", "reservation", "rendez-vous"],
        ["quote", "quotation", "estimate", "devis"],
        ["contract", "agreement", "contrat"],
        ["payslip", "pay slip", "salary slip"],
        ["dentist", "dental"],
        ["doctor", "physician"],
        ["veterinary", "vétérinaire"],
        ["holiday", "vacation", "trip"],
        ["flight", "boarding pass", "airline"],
        ["mortgage", "home loan", "hypothèque"],
        ["school", "école"],
        ["taxes", "tax return", "impôts"],
        ["insurance", "assurance", "versicherung"],
        ["passport", "passeport", "reisepass"],
        ["visa", "residence permit", "permis"],
    ]

    private static let index: [String: [String]] = {
        var out: [String: [String]] = [:]
        for g in groups { for w in g { out[w, default: []].append(contentsOf: g.filter { $0 != w }) } }
        return out
    }()

    /// Related words for `words` (lowercased question words): their near-synonyms, then their plain forms. Never a
    /// word already asked; deduplicated, in order.
    public static func related(_ words: [String]) -> [String] {
        let asked = Set(words)
        var seen = asked
        var out: [String] = []
        func add(_ w: String) { if w.count >= 2, seen.insert(w).inserted { out.append(w) } }
        for w in words { index[w]?.forEach(add) }
        for w in words {
            for s in stems(w) {
                add(s)
                index[s]?.forEach(add)
            }
        }
        return out
    }

    /// The plain forms of a word: "consulates" → "consulate", "replies" → "reply", "booking" → "book" is too short to
    /// keep (five letters at least), "invoiced" → "invoice".
    public static func stems(_ word: String) -> [String] {
        let w = word.lowercased()
        guard w.count >= 5, w.allSatisfy(\.isLetter) else { return [] }
        var out: [String] = []
        func keep(_ s: String) { if s.count >= 5, s != w, !out.contains(s) { out.append(s) } }
        if w.hasSuffix("ies") { keep(String(w.dropLast(3)) + "y") }
        else if w.hasSuffix("sses") || w.hasSuffix("ches") || w.hasSuffix("shes") || w.hasSuffix("xes") { keep(String(w.dropLast(2))) }
        else if w.hasSuffix("s"), !w.hasSuffix("ss"), !w.hasSuffix("us") { keep(String(w.dropLast())) }
        if w.hasSuffix("ing") { keep(String(w.dropLast(3))); keep(String(w.dropLast(3)) + "e") }
        if w.hasSuffix("ed") { keep(String(w.dropLast(2))); keep(String(w.dropLast(1))) }
        return out
    }
}
