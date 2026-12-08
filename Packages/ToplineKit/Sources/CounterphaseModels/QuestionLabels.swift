// Plain-language wording for each QuestionSet label. GLiNER scores the wording, not the label id (as
// tools/nc/eval/gliner_run.py does), and the LLM and Apple prompts reuse the same wording as guidance.

import CounterphaseCore

public enum QuestionLabels {
    /// Questions in the order GLiNER sees them, each label with the description that stands in for it.
    public static let v1: [(question: String, labels: [(label: String, description: String)])] = [
        ("sender", [
            ("person", "a person writing personally"),
            ("school", "a school, teacher or class"),
            ("kids_activity", "a children's club, sport or activity"),
            ("home", "a landlord, building, utility or home service"),
            ("work", "a work colleague or client"),
            ("public_or_health", "a government office, doctor or health service"),
            ("shop", "a shop or brand"),
            ("writer", "a newsletter or writer"),
            ("app", "an app or online service"),
            ("money", "a bank, insurer, bill or tax office"),
            ("other", "something else"),
        ]),
        ("needs", [
            ("reply", "asks the reader to reply"),
            ("action", "asks the reader to do something such as pay, book, sign or confirm"),
            ("none", "information or marketing only, nothing to do"),
        ]),
        ("category", [
            ("personal", "personal message"),
            ("newsletter", "newsletter or article"),
            ("notification", "automated notification"),
            ("promotion", "promotion or offer"),
            ("receipt", "receipt or invoice"),
            ("delivery", "delivery or shipping update"),
            ("other", "other"),
        ]),
        ("commercial", [
            ("yes", "selling or advertising something"),
            ("no", "not selling anything"),
        ]),
    ]

    /// Questions outside v1 that a feature asks on its own: the Tracking panel's referee (`Trackers.refereeQuestions`).
    public static let extra: [(question: String, labels: [(label: String, description: String)])] = [
        ("tracker", [
            ("parcel", "a parcel or order being shipped, delivered or returned"),
            ("bill", "an invoice, bill, statement or payment request"),
            ("booking", "a booking, ticket or reservation"),
            ("subscription", "a subscription or renewal"),
            ("other", "something else"),
        ]),
    ]

    /// The labelled questions of `set` in GLiNER order; labels without a description are reported, not guessed.
    static func plan(for set: QuestionSet) -> (tasks: [(question: String, labels: [(label: String, description: String)])],
                                              unsupported: [String: String]) {
        var tasks: [(String, [(String, String)])] = []
        var unsupported: [String: String] = [:]
        let known = Dictionary(uniqueKeysWithValues: (v1 + extra).map { ($0.question, Dictionary(uniqueKeysWithValues: $0.labels.map { ($0.label, $0.description) })) })
        let order = v1.map(\.question) + set.questions.keys.filter { q in !v1.contains { $0.question == q } }.sorted()
        for question in order {
            guard let labels = set.questions[question] else { continue }
            guard let descriptions = known[question], labels.allSatisfy({ descriptions[$0] != nil }) else {
                unsupported[question] = "no wording for this question's labels"
                continue
            }
            tasks.append((question, labels.map { ($0, descriptions[$0]!) }))
        }
        return (tasks, unsupported)
    }
}
