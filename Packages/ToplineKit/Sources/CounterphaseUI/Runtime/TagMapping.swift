// From classifier answers (QuestionSet v1) and the summary model's output to the tags the matters rules read
// (`SummaryTags`, the prototype's LLM tags). The rules never learn where a tag came from.
//
// | Tag          | Source                                                                                     |
// |--------------|--------------------------------------------------------------------------------------------|
// | sender_type  | dedicated classifier `sender` (top label); summary beats `rules/v1`, abstentions, and a     |
// |              | classifier `shop` when a real summary says neither shop nor commercial                     |
// | needs        | dedicated classifier `needs`; summary beats `rules/v1` and abstentions                     |
// | commercial   | dedicated classifier `commercial` == yes; summary beats `rules/v1`, abstentions, and a     |
// |              | classifier `yes` when a real summary says not commercial and not a shop                    |
// | relevance    | the summary only. QuestionSet v1 has no relevance question, so without a summary it is "none" |
// | action       | the summary only ("Waiting for your reply · <action>" needs it)                              |
// | topics       | the summary only ("You read this writer · <topics>")                                         |
// | summary      | the summary text                                                                            |
//
// Known effect: without a summary, `relevance` is "none", so the life-area rules (Family, Family · school, Home,
// Health) and the family-sender rule ("Family · school", which needs relevance family/kids/school) cannot fire.
// They work again as soon as the summary for that mail exists, because the summary supplies relevance. Mail from a
// school that asks for a reply still matters through `needs`. The classifier's `category` answer is not used: the
// groups come from the categoriser in the pipeline, as in the prototype.

import Foundation
import CounterphaseCore
import CounterphaseModels

public enum TagMapping {
    /// Tags for one mail, or nil when neither a classification nor a summary exists (the rules then use history only).
    /// A refused summary counts as no summary.
    public static func tags(_ c: Classification?, summary: MailSummary?) -> SummaryTags? {
        let s = summary.flatMap { $0.refused ? nil : $0 }
        guard c != nil || s != nil else { return nil }
        let isRules = c?.classifier == ClassifierID("rules/v1")
        let sender: String
        let needs: String
        let commercial: Bool
        if let s, isRules || c == nil {
            sender = s.senderType
            needs = s.needs
            commercial = s.commercial
        } else {
            var picked = c?.top("sender") ?? s?.senderType ?? "other"
            var sells = c?.top("commercial").map { $0 == "yes" } ?? s?.commercial ?? false
            // "Is this selling something?" (6 December 2026): the summary model read the whole mail, the classifier a
            // short window, and the classifier's `shop` is what stamped writers' newsletters "shopping" (a sponsor block
            // reads like an advert). Symmetrically, when a real summary reads the whole email as a standalone commercial
            // pitch (`commercial: true`), it beats a short-window classifier's `"no"`.
            if let s, !s.fallback {
                if s.commercial {
                    sells = true
                } else if s.senderType != "shop" {
                    if picked == "shop" { picked = s.senderType }
                    sells = false
                }
            }
            sender = picked
            needs = c?.top("needs") ?? s?.needs ?? "none"
            commercial = sells
        }
        return SummaryTags(summary: s?.summary ?? "", senderType: sender, relevance: s?.relevance ?? "none",
                           needs: Needs(rawValue: needs) == nil ? "none" : needs, action: s?.action ?? "", topics: s?.topics ?? [],
                           commercial: commercial)
    }

    /// Whether a summary is there to show (the item is `summarised` only then).
    public static func shows(_ summary: MailSummary?) -> Bool {
        guard let summary else { return false }
        return !summary.refused
    }
}

/// The rules classifier's category from CounterphaseCore's `Categoriser` (the port of categorise.py), in place of
/// CounterphaseModels' header-only stand-in.
public struct CoreCategoryRules: CategoryRules {
    public init() {}

    public func verdict(_ h: MailHeaders) -> RuleVerdict {
        let input = CategoriserInput(listUnsub: h.listUnsubscribe ? 1 : 0, listId: h.listID ?? "", precedence: h.precedence ?? "",
                                     esp: h.esp ? 1 : 0, returnPath: h.returnPath ?? "", autoSubmitted: h.autoSubmitted ?? "",
                                     inReplyTo: h.inReplyTo ?? "", snippet: h.snippet, fromName: h.fromName, fromAddr: h.fromAddr,
                                     subject: h.subject)
        let ev = Categoriser.bulkReasons(input)
        let (category, _) = Categoriser.categorise(input, ev)
        return RuleVerdict(category: category, bulk: Categoriser.isBulk(ev), personal: Categoriser.looksPersonal(input, ev))
    }
}
