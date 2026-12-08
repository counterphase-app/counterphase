// R4: `[knowledge]` (saving deep summaries as Markdown into the knowledge folder) and `[[handover.presets]]` (the
// prompts offered when handing an item to an agent). The knowledge folder itself is chosen in the app only (a
// security-scoped bookmark); a path in this file would be useless to the sandbox and is rejected as an unknown key.
// Precedence as everywhere: file > Settings > defaults. `auto_save_senders` is added to the senders switched on in
// the app, as `[you]` lists are.

import Foundation

public struct KnowledgeValues: Sendable, Equatable {
    /// Sender addresses, sender domains or feed addresses whose deep summaries are saved automatically.
    public var autoSaveSenders: [String]
    /// File name pattern; placeholders {date} {title} {source} {author}.
    public var filenamePattern: String
    /// Front-matter fields, in order.
    public var frontMatter: [String]
    /// Tags written into the front matter.
    public var tags: [String]

    public static let defaults = KnowledgeValues(autoSaveSenders: [], filenamePattern: KnowledgeDefaults.filenamePattern,
                                                 frontMatter: KnowledgeDefaults.frontMatter, tags: KnowledgeDefaults.tags)
}

public enum KnowledgeDefaults {
    public static let filenamePattern = "{date} {title}"
    public static let placeholders = ["date", "title", "source", "author"]
    public static let frontMatterFields = ["title", "source", "author", "url", "date", "topics", "tags"]
    public static let frontMatter = frontMatterFields
    public static let tags = ["counterphase"]
}

/// Where a hand-over can go. Ids are stable (the file and the store use them).
public enum HandoverAgentID: String, Sendable, Codable, CaseIterable {
    case claudeCode = "claude_code"
    case claude = "claude"
    case codex = "codex"
    case t3Code = "t3_code"
    case other = "other"
    case clipboard = "clipboard"
    /// An assistant without an API (a ChatGPT dot): the request and the item are copied and the app opened.
    case chatgpt = "chatgpt"
}

/// What a hand-over packet may contain.
public enum HandoverPart: String, Sendable, Codable, CaseIterable {
    case metadata, body, summary, highlights, note
}

/// One `[[handover.presets]]` entry.
public struct HandoverPresetSpec: Sendable, Hashable, Codable {
    public var name: String
    public var prompt: String
    public var agent: HandoverAgentID?
    /// Nil: the item kind's defaults.
    public var include: [HandoverPart]?
    public var line: Int

    public init(name: String, prompt: String, agent: HandoverAgentID? = nil, include: [HandoverPart]? = nil, line: Int = 0) {
        self.name = name; self.prompt = prompt; self.agent = agent; self.include = include; self.line = line
    }

    /// The presets offered when the file sets none.
    public static let builtIn: [HandoverPresetSpec] = [
        HandoverPresetSpec(name: "Summarise into my notes",
                           prompt: "Turn this into a note for my knowledge base: a short overview, the key points and anything I should follow up. Keep the source link."),
        HandoverPresetSpec(name: "Draft a reply for me to review",
                           prompt: "Draft a reply to this for me to review. Do not send anything. Mark anything I must decide or supply in [square brackets].",
                           include: [.metadata, .body, .note]),
        HandoverPresetSpec(name: "Research this",
                           prompt: "Research the claims and topics in this item. Tell me what is well supported, what is disputed and what is missing, with sources."),
        HandoverPresetSpec(name: "Make a task",
                           prompt: "Turn this into one clear task with a next step and, if the item gives one, a due date. Ask me before creating it anywhere."),
    ]

    /// The file's presets first (a file preset replaces a built-in one with the same name), then the other built-ins.
    public static func effective(file: [HandoverPresetSpec]) -> [HandoverPresetSpec] {
        let names = Set(file.map { $0.name.lowercased() })
        return file + builtIn.filter { !names.contains($0.name.lowercased()) }
    }
}

extension ConfigCatalogue {
    /// `[knowledge]`, part of `settings`.
    static let knowledgeSettings: [SettingSpec] = [
        SettingSpec(["knowledge", "auto_save_senders"], .textList(maxItems: 200, maxLength: 200, pattern: nil), .list([]),
                    "Senders (address or domain) and feed addresses whose deep summaries are saved to the knowledge folder automatically, once. Added to those switched on in the app. The folder is chosen in Settings → Accounts."),
        SettingSpec(["knowledge", "filename_pattern"], .text(maxLength: 120), .string(KnowledgeDefaults.filenamePattern),
                    "The saved file's name. Placeholders: {date} (YYYY-MM-DD), {title}, {source}, {author}. Never overwrites: a number is added."),
        SettingSpec(["knowledge", "front_matter"],
                    .textList(maxItems: 7, maxLength: 10, pattern: "^(" + KnowledgeDefaults.frontMatterFields.joined(separator: "|") + ")$"),
                    .list(KnowledgeDefaults.frontMatter), "Front-matter fields to write, in order: " + KnowledgeDefaults.frontMatterFields.joined(separator: ", ") + "."),
        SettingSpec(["knowledge", "tags"], .textList(maxItems: 20, maxLength: 40, pattern: nil), .list(KnowledgeDefaults.tags),
                    "Tags written into the front matter of every saved note."),
    ]

    /// The keys of one `[[handover.presets]]` entry (documentation and the schema; validated in HandoverConfigParser).
    public static let handoverFields: [SettingSpec] = [
        SettingSpec(["handover", "presets", "name"], .text(maxLength: 40), nil, "Required. The preset's name in the hand-over sheet."),
        SettingSpec(["handover", "presets", "prompt"], .text(maxLength: HandoverConfigParser.promptMax), nil,
                    "Required. The prompt put above the item. Several lines are fine ('''…''')."),
        SettingSpec(["handover", "presets", "agent"], .choice(HandoverAgentID.allCases.map(\.rawValue)), nil,
                    "The agent picked with this preset; unset keeps the last one used."),
        SettingSpec(["handover", "presets", "include"],
                    .textList(maxItems: 5, maxLength: 10, pattern: "^(" + HandoverPart.allCases.map(\.rawValue).joined(separator: "|") + ")$"), nil,
                    "What to pass: " + HandoverPart.allCases.map(\.rawValue).joined(separator: ", ") + ". Unset: everything."),
    ]
}

/// Checks a file name pattern: known placeholders only, at least {title} or {date}, no path separators.
enum KnowledgePattern {
    static func problem(_ pattern: String) -> String? {
        if pattern.contains("/") || pattern.contains(":") || pattern.hasPrefix(".") { return "cannot contain / or : or start with a dot" }
        var names: [String] = []
        var rest = Substring(pattern)
        while let open = rest.firstIndex(of: "{") {
            guard let close = rest[open...].firstIndex(of: "}") else { return "has a { without a closing }" }
            names.append(String(rest[rest.index(after: open)..<close]))
            rest = rest[rest.index(after: close)...]
        }
        if let bad = names.first(where: { !KnowledgeDefaults.placeholders.contains($0) }) {
            return "{\(bad)} is not a placeholder; use " + KnowledgeDefaults.placeholders.map { "{\($0)}" }.joined(separator: ", ")
        }
        if !names.contains("title") && !names.contains("date") { return "needs {title} or {date}, so files are told apart" }
        return nil
    }
}

// MARK: - Parsing `[[handover.presets]]`

enum HandoverConfigParser {
    static let promptMax = 4000
    static let maxPresets = 30
    static let fieldNames = ConfigCatalogue.handoverFields.map { $0.path[2] }

    /// The presets of a `handover` node, and every issue found.
    static func parse(_ node: TOMLNode, keyPosition: TOMLPosition) -> ([HandoverPresetSpec], [ConfigIssue]) {
        var issues: [ConfigIssue] = []
        func err(_ m: String, _ key: String, _ at: TOMLPosition) { issues.append(ConfigIssue(.error, m, key: key, at: at)) }
        guard case .table(let table) = node.value else {
            err("expected a table with [[handover.presets]], found \(node.value.typeName)", "handover", keyPosition)
            return ([], issues)
        }
        var specs: [HandoverPresetSpec] = []
        for name in table.keys where name != "presets" {
            let hint = ConfigValidator.suggestion(for: name, among: ["presets"]).map { " Did you mean '\($0)'?" } ?? ""
            err("unknown key in [handover].\(hint)", "handover.\(name)", table.keyPositions[name] ?? keyPosition)
        }
        guard let presets = table["presets"] else { return (specs, issues) }
        guard case .array(let list) = presets.value else {
            err("expected one or more [[handover.presets]] tables, found \(presets.value.typeName)", "handover.presets", presets.position)
            return (specs, issues)
        }
        if list.count > maxPresets { err("at most \(maxPresets) presets, found \(list.count)", "handover.presets", presets.position) }
        var seen: Set<String> = []
        for (n, entry) in list.enumerated() {
            let key = "handover.presets[\(n + 1)]"
            guard case .table(let t) = entry.value else {
                err("each preset is a table ([[handover.presets]] with name and prompt), found \(entry.value.typeName)", key, entry.position)
                continue
            }
            let before = issues.count
            var spec = HandoverPresetSpec(name: "", prompt: "", line: entry.position.line)
            for field in t.keys {
                let v = t[field]!, at = t.keyPositions[field] ?? v.position, k = "\(key).\(field)"
                switch field {
                case "name":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    let s2 = s.trimmingCharacters(in: .whitespaces)
                    if s2.isEmpty { err("cannot be empty", k, at); continue }
                    if s2.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) { err("must be one line of plain text", k, at); continue }
                    if s2.count > 40 { err("longer than 40 characters (\(s2.count))", k, at); continue }
                    spec.name = s2
                case "prompt":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    let s2 = s.trimmingCharacters(in: .whitespacesAndNewlines)
                    if s2.isEmpty { err("cannot be empty", k, at); continue }
                    if s2.unicodeScalars.contains(where: { ($0.value < 0x20 && $0 != "\n" && $0 != "\t") || $0.value == 0x7F }) {
                        err("must be plain text", k, at); continue
                    }
                    if s2.count > promptMax { err("longer than \(promptMax) characters (\(s2.count))", k, at); continue }
                    spec.prompt = s2
                case "agent":
                    let ids = HandoverAgentID.allCases.map(\.rawValue)
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    guard let a = HandoverAgentID(rawValue: s) else {
                        let hint = ConfigValidator.suggestion(for: s, among: ids).map { " Did you mean \"\($0)\"?" } ?? ""
                        err("\"\(s)\" is not one of " + ids.joined(separator: ", ") + "." + hint, k, at); continue
                    }
                    spec.agent = a
                case "include":
                    guard case .array(let parts) = v.value else { err("expected a list of strings, found \(v.value.typeName)", k, at); continue }
                    var out: [HandoverPart] = []
                    for p in parts {
                        guard case .string(let s) = p.value, let part = HandoverPart(rawValue: s) else {
                            err("each entry must be one of " + HandoverPart.allCases.map(\.rawValue).joined(separator: ", "), k, p.position); break
                        }
                        if !out.contains(part) { out.append(part) }
                    }
                    spec.include = out
                default:
                    let hint = ConfigValidator.suggestion(for: field, among: fieldNames).map { " Did you mean '\($0)'?" } ?? ""
                    err("unknown key in [[handover.presets]].\(hint)", k, at)
                }
            }
            if !t.keys.contains("name") { err("every preset needs a name", key, entry.position) }
            if !t.keys.contains("prompt") { err("every preset needs a prompt", key, entry.position) }
            guard !issues[before...].contains(where: { $0.severity == .error }) else { continue }
            guard seen.insert(spec.name.lowercased()).inserted else {
                err("a preset named \"\(spec.name)\" is already listed", "\(key).name", t.keyPositions["name"] ?? entry.position)
                continue
            }
            specs.append(spec)
        }
        return (specs, issues)
    }
}

// MARK: - Generated files

extension ConfigGenerator {
    static var handoverExample: String {
        """

        # Prompts for "Hand to agent…": repeat [[handover.presets]] for each. A preset with the name of a built-in one
        # replaces it; the others stay. Built-in: \(HandoverPresetSpec.builtIn.map(\.name).joined(separator: ", ")).
        # [[handover.presets]]
        # name = "Summarise into my notes"     # \(ConfigCatalogue.handoverFields[0].help)
        # prompt = '''
        # Turn this into a note for my vault, with the key points and follow-ups.
        # '''                                  # \(ConfigCatalogue.handoverFields[1].help)
        # agent = "claude_code"                # \(ConfigCatalogue.handoverFields[2].kind.typeLabel). \(ConfigCatalogue.handoverFields[2].help)
        # include = ["metadata", "summary", "highlights", "note"]   # \(ConfigCatalogue.handoverFields[3].help)

        """
    }

    static var handoverSchema: [String: Any] {
        var props: [String: Any] = [:]
        for spec in ConfigCatalogue.handoverFields {
            var leaf: [String: Any] = ["description": spec.help]
            switch spec.kind {
            case .choice(let c): leaf["type"] = "string"; leaf["enum"] = c
            case .textList(let n, _, _): leaf["type"] = "array"; leaf["maxItems"] = n
                leaf["items"] = ["type": "string", "enum": HandoverPart.allCases.map(\.rawValue)]
            case .text(let n): leaf["type"] = "string"; leaf["minLength"] = 1; leaf["maxLength"] = n
            default: break
            }
            props[spec.path[2]] = leaf
        }
        return [
            "description": "Hand-over prompt presets, as [[handover.presets]] tables.",
            "type": "object", "additionalProperties": false,
            "properties": ["presets": ["type": "array", "maxItems": HandoverConfigParser.maxPresets,
                                       "items": ["type": "object", "additionalProperties": false, "required": ["name", "prompt"],
                                                 "properties": props] as [String: Any]] as [String: Any]],
        ]
    }

    static var handoverMarkdown: String {
        var out = """

            ## Hand-over prompts (`[[handover.presets]]`)

            The prompts offered by "Hand to agent…" (⇧A on any item). A preset named like a built-in one replaces it; the other built-ins stay (\(HandoverPresetSpec.builtIn.map { "\"\($0.name)\"" }.joined(separator: ", "))). Nothing is ever sent or run by itself: the user sees exactly what is passed and clicks to hand it over.

            | Key | Type | What it does |
            | --- | --- | --- |

            """
        for spec in ConfigCatalogue.handoverFields { out += "| `\(spec.path[2])` | \(spec.kind.typeLabel) | \(spec.help) |\n" }
        out += """

            ```toml
            [[handover.presets]]
            name = "Research this"
            agent = "codex"
            include = ["metadata", "summary", "note"]
            prompt = '''
            Check the claims in this item and list sources.
            '''
            ```

            """
        return out
    }
}
