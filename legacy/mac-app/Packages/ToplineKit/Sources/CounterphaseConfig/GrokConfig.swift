// Grok research in counterphase.toml: `[grok]` (model and cost caps) and `[[grok.topics]]` (the research topics). When
// the file lists topics, its list replaces Settings' list. The file can never give consent or hold the xAI key: the
// OK naming xAI is ticked in Settings → Out there → Grok research, and the key lives in the Keychain.

import Foundation
import CounterphaseCore

extension ConfigCatalogue {
    public static let grokFields: [SettingSpec] = [
        SettingSpec(["grok", "model"], .text(maxLength: 64), .string(GrokLimits.defaultModel),
                    "The Grok model for research runs (xAI's model id, e.g. grok-4.3 or grok-4.7)."),
        SettingSpec(["grok", "daily_runs"], .integer(GrokLimits.dailyRunsRange), .integer(GrokLimits.defaultDailyRuns),
                    "Research runs a day across all topics, Run now included. Further runs wait until tomorrow."),
        SettingSpec(["grok", "max_output_tokens"], .integer(GrokLimits.maxOutputTokensRange), .integer(GrokLimits.defaultMaxOutputTokens),
                    "Cap on each run's visible answer (xAI's max_output_tokens; reasoning tokens are billed on top)."),
        SettingSpec(["grok", "max_turns"], .integer(GrokLimits.maxTurnsRange), .integer(GrokLimits.defaultMaxTurns),
                    "Cap on each run's search rounds (xAI's max_turns; several searches can run in one round)."),
    ]

    public static let grokTopicFields: [SettingSpec] = [
        SettingSpec(["grok", "topics", "query"], .text(maxLength: GrokLimits.maxQueryLength), nil, "Required. What to research, in your words."),
        SettingSpec(["grok", "topics", "label"], .text(maxLength: GrokLimits.maxLabelLength), nil, "Short name on its rows; unset, the query."),
        SettingSpec(["grok", "topics", "include"], .textList(maxItems: GrokLimits.maxHandles, maxLength: 16, pattern: "^@?[A-Za-z0-9_]{1,15}$"), nil,
                    "Only posts from these X accounts (handles). Never with exclude."),
        SettingSpec(["grok", "topics", "exclude"], .textList(maxItems: GrokLimits.maxHandles, maxLength: 16, pattern: "^@?[A-Za-z0-9_]{1,15}$"), nil,
                    "Leave out posts from these X accounts. Never with include."),
        SettingSpec(["grok", "topics", "web"], .boolean, .bool(false), "Also search the web (xAI's web_search; billed per call)."),
        SettingSpec(["grok", "topics", "cadence"], .choice(GrokCadence.allCases.map(\.rawValue)), .string(GrokCadence.daily.rawValue),
                    "manual (Run now only), daily or twice_daily. Due topics also run on Sync Now."),
        SettingSpec(["grok", "topics", "max_results"], .integer(GrokLimits.maxResultsRange), .integer(GrokLimits.defaultMaxResults),
                    "Notable posts asked for and kept."),
        SettingSpec(["grok", "topics", "enabled"], .boolean, .bool(true), "false pauses automatic runs (Run now still works)."),
    ]
}

enum GrokConfigParser {
    static let fieldNames = ConfigCatalogue.grokFields.map { $0.path[1] } + ["topics"]
    static let topicFieldNames = ConfigCatalogue.grokTopicFields.map { $0.path[2] }
    static let secretWords: Set<String> = ["key", "api_key", "apikey", "xai_key", "secret", "token", "password", "consent", "authorization"]

    static func parse(_ node: TOMLNode, keyPosition: TOMLPosition) -> (GrokFileValues, Set<String>, [ConfigIssue]) {
        var issues: [ConfigIssue] = []
        var set: Set<String> = []
        func err(_ m: String, _ key: String, _ at: TOMLPosition) { issues.append(ConfigIssue(.error, m, key: key, at: at)) }
        var out = GrokFileValues()
        guard case .table(let t) = node.value else {
            err("expected a [grok] table, found \(node.value.typeName)", "grok", keyPosition)
            return (out, set, issues)
        }
        for name in t.keys {
            let v = t[name]!, at = t.keyPositions[name] ?? v.position, k = "grok.\(name)"
            if secretWords.contains(name.lowercased()) {
                err("keys and consent never go in this file. Add the xAI key and tick the OK in Settings → Feeds & Podcasts → Grok research", k, at)
                continue
            }
            switch name {
            case "model":
                guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                guard s.range(of: GrokLimits.modelPattern, options: .regularExpression) != nil else { err("\"\(s)\" is not a model id", k, at); continue }
                out.model = s; set.insert(k)
            case "daily_runs", "max_output_tokens", "max_turns":
                guard case .integer(let i) = v.value else { err("expected an integer, found \(v.value.typeName)", k, at); continue }
                let range = name == "daily_runs" ? GrokLimits.dailyRunsRange : name == "max_turns" ? GrokLimits.maxTurnsRange : GrokLimits.maxOutputTokensRange
                guard range.contains(Int(i)) else { err("\(i) is outside \(range.lowerBound)–\(range.upperBound)", k, at); continue }
                switch name {
                case "daily_runs": out.dailyRuns = Int(i)
                case "max_turns": out.maxTurns = Int(i)
                default: out.maxOutputTokens = Int(i)
                }
                set.insert(k)
            case "topics":
                let (topics, found) = parseTopics(v, keyPosition: at)
                issues += found
                out.topics = topics
                set.insert(k)
            default:
                let hint = ConfigValidator.suggestion(for: name, among: fieldNames).map { " Did you mean '\($0)'?" } ?? ""
                err("unknown key in [grok].\(hint)", k, at)
            }
        }
        return (out, set, issues)
    }

    static func parseTopics(_ node: TOMLNode, keyPosition: TOMLPosition) -> ([GrokTopicSpec], [ConfigIssue]) {
        var issues: [ConfigIssue] = []
        func err(_ m: String, _ key: String, _ at: TOMLPosition) { issues.append(ConfigIssue(.error, m, key: key, at: at)) }
        guard case .array(let list) = node.value else {
            err("expected one or more [[grok.topics]] tables, found \(node.value.typeName)", "grok.topics", keyPosition)
            return ([], issues)
        }
        if list.count > GrokLimits.maxTopics { err("at most \(GrokLimits.maxTopics) topics, found \(list.count)", "grok.topics", keyPosition) }
        var specs: [GrokTopicSpec] = []
        var seen: [String: Int] = [:]
        for (n, entry) in list.enumerated() {
            let key = "grok.topics[\(n + 1)]"
            guard case .table(let t) = entry.value else {
                err("each topic is a table ([[grok.topics]] with query = …), found \(entry.value.typeName)", key, entry.position)
                continue
            }
            let before = issues.count
            var spec = GrokTopicSpec(query: "")
            for name in t.keys {
                let v = t[name]!, at = t.keyPositions[name] ?? v.position, k = "\(key).\(name)"
                if secretWords.contains(name.lowercased()) {
                    err("keys never go in this file. The xAI key is kept in the Keychain", k, at)
                    continue
                }
                switch name {
                case "query", "label":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    let clean = s.trimmingCharacters(in: .whitespacesAndNewlines)
                    let limit = name == "query" ? GrokLimits.maxQueryLength : GrokLimits.maxLabelLength
                    if clean.isEmpty || clean.count > limit || clean.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) {
                        err("must be one line of 1–\(limit) characters", k, at); continue
                    }
                    if name == "query" { spec.query = clean } else { spec.label = clean }
                case "include", "exclude":
                    guard case .array(let words) = v.value else { err("expected a list of X handles, found \(v.value.typeName)", k, at); continue }
                    var handles: [String] = []
                    for w in words {
                        guard case .string(let s) = w.value, let h = GrokHandles.normalise(s) else {
                            err("each entry is an X handle such as \"xai\" or \"@xai\"", k, w.position); continue
                        }
                        if !handles.contains(where: { $0.caseInsensitiveCompare(h) == .orderedSame }) { handles.append(h) }
                    }
                    if handles.count > GrokLimits.maxHandles { err("at most \(GrokLimits.maxHandles) handles (xAI's limit)", k, at); continue }
                    if name == "include" { spec.include = handles } else { spec.exclude = handles }
                case "web", "enabled":
                    guard case .bool(let b) = v.value else { err("expected true or false, found \(v.value.typeName)", k, at); continue }
                    if name == "web" { spec.web = b } else { spec.enabled = b }
                case "cadence":
                    guard case .string(let s) = v.value, let c = GrokCadence(rawValue: s) else {
                        err("cadence is one of " + GrokCadence.allCases.map(\.rawValue).joined(separator: ", "), k, at); continue
                    }
                    spec.cadence = c
                case "max_results":
                    guard case .integer(let i) = v.value, GrokLimits.maxResultsRange.contains(Int(i)) else {
                        err("expected an integer 1–10", k, at); continue
                    }
                    spec.maxResults = Int(i)
                default:
                    let hint = ConfigValidator.suggestion(for: name, among: topicFieldNames).map { " Did you mean '\($0)'?" } ?? ""
                    err("unknown key in [[grok.topics]].\(hint)", k, at)
                }
            }
            if !t.keys.contains("query") { err("every topic needs a query", key, entry.position) }
            guard issues.count == before || !issues[before...].contains(where: { $0.severity == .error }) else { continue }
            if let problem = spec.problem { err(problem, key, entry.position); continue }
            if let first = seen[spec.id] { err("the same topic as line \(first); list each topic once", "\(key).query", t.keyPositions["query"] ?? entry.position); continue }
            seen[spec.id] = entry.position.line
            specs.append(spec)
        }
        return (specs, issues)
    }

    // MARK: Generated files

    static var example: String {
        var out = "\n# Grok research (xAI): cost caps here; topics as [[grok.topics]]. When the file lists topics, its list replaces\n"
        out += "# Settings'. The xAI key and the OK to send topics to xAI are given in the app, never here.\n# [grok]\n"
        for spec in ConfigCatalogue.grokFields {
            guard let d = spec.defaultValue else { continue }
            let line = "# " + spec.path[1] + " = " + d.toml
            out += line.padding(toLength: max(line.count, 34), withPad: " ", startingAt: 0) + "  # " + spec.kind.typeLabel + ". " + spec.help + "\n"
        }
        out += """
            # [[grok.topics]]
            # query = "heat pump policy in the UK"
            # label = "Heat pumps"
            # exclude = ["spamaccount"]
            # web = true
            # cadence = "daily"
            # max_results = 5

            """
        return out
    }

    static var schema: [String: Any] {
        func leaf(_ spec: SettingSpec) -> [String: Any] {
            var l: [String: Any] = ["description": spec.help]
            switch spec.kind {
            case .choice(let c): l["type"] = "string"; l["enum"] = c
            case .integer(let r): l["type"] = "integer"; l["minimum"] = r.lowerBound; l["maximum"] = r.upperBound
            case .boolean: l["type"] = "boolean"
            case .textList(let n, let m, let p):
                var item: [String: Any] = ["type": "string", "minLength": 1, "maxLength": m]
                if let p { item["pattern"] = p }
                l["type"] = "array"; l["maxItems"] = n; l["items"] = item
            case .text(let n): l["type"] = "string"; l["minLength"] = 1; l["maxLength"] = n
            default: l["type"] = "string"
            }
            switch spec.defaultValue {
            case .string(let s)?: l["default"] = s
            case .integer(let i)?: l["default"] = i
            case .bool(let b)?: l["default"] = b
            default: break
            }
            return l
        }
        var topicProps: [String: Any] = [:]
        for spec in ConfigCatalogue.grokTopicFields { topicProps[spec.path[2]] = leaf(spec) }
        var props: [String: Any] = [:]
        for spec in ConfigCatalogue.grokFields { props[spec.path[1]] = leaf(spec) }
        props["model"] = (props["model"] as? [String: Any] ?? [:]).merging(["pattern": GrokLimits.modelPattern]) { $1 }
        props["topics"] = [
            "description": "Research topics as [[grok.topics]] tables. When present, this list replaces Settings'. Never keys.",
            "type": "array", "maxItems": GrokLimits.maxTopics,
            "items": ["type": "object", "additionalProperties": false, "required": ["query"], "properties": topicProps] as [String: Any],
        ] as [String: Any]
        return [
            "description": "Grok research (xAI): model, cost caps and research topics. The key and consent are given in the app, never here.",
            "type": "object", "additionalProperties": false, "properties": props,
        ]
    }

    static var markdown: String {
        var out = """

            ## Grok research (`[grok]`, `[[grok.topics]]`)

            Research topics on X (and the web) run by xAI's Grok with the reader's own xAI key; see docs/grok-research.md. `[grok]` sets the model and the cost caps; `[[grok.topics]]` lists the topics, and when present replaces the list in Settings. The xAI key (Keychain) and the OK naming xAI as the recipient of the topics are given in Settings → Out there → Grok research and can never be set here.

            | Key | Type | Default | What it does |
            | --- | --- | --- | --- |

            """
        for spec in ConfigCatalogue.grokFields + ConfigCatalogue.grokTopicFields {
            let def = spec.defaultValue.map { "`" + $0.toml + "`" } ?? "—"
            out += "| `\(spec.path.dropFirst().joined(separator: "."))` | \(spec.kind.typeLabel) | \(def) | \(spec.help) |\n"
        }
        out += """

            ```toml
            [grok]
            daily_runs = 4

            [[grok.topics]]
            query = "new solar storage projects in Europe"
            label = "Solar storage"
            web = true
            cadence = "twice_daily"
            ```

            """
        return out
    }
}
