// Agent icons (7 December 2026; Marc: "can we use better icons for each of these agents? either their logo or
// something"). One face per agent, the same wherever it appears (the Agents list and page, the Brief's agent cards,
// Sent to agents, the send panel's agent picker, its Settings card), chosen in this order:
//
//   custom    an emoji or an image the owner picked in the agent's Settings card (setting `agents.icons`, so it travels
//             with the exported settings; the image is copied into the app's data folder at 128 px)
//   brand     a mark drawn in SwiftUI for the personal agents that have no Mac app of their own (9 December 2026):
//             ChatGPT (and its dots), Hermes and Muse. Vector paths, no image files, nothing fetched (AgentBrandMarks.swift)
//   app       the icon of the agent's own Mac app, read at run time from the installed app (never a bundled logo):
//             Claude Code → Claude, else the terminal or host app its sessions run in; Codex → its app, only when it is named Codex; T3 Code →
//             com.t3tools.t3code; Antigravity CLI → the Antigravity app when installed, else its terminal; ChatGPT helpers → ChatGPT.app (found by name, never an app named Codex)
//   monogram  initials on a colour stable for the agent's name (as mail senders), with a small corner badge for how
//             it reaches you: an envelope for email, a link for the Runs API. Also what an uninstalled app falls back to.

import SwiftUI
import AppKit
import UniformTypeIdentifiers
import CounterphaseCore
import CounterphaseStore

// MARK: - Model

/// How an agent reaches the owner, shown as a corner badge on its monogram.
public enum AgentReach: String, Sendable, Hashable {
    case email, runs

    var symbol: String { self == .email ? "envelope.fill" : "link" }
    var help: String { self == .email ? "Writes by email" : "Connected through its Runs API" }
}

/// A Mac app whose icon an agent wears. Found at run time; nothing is bundled.
public enum AgentApp: String, Sendable, Hashable, CaseIterable {
    case claude, codex, t3Code, chatGPT, antigravity

    /// Bundle ids to ask Launch Services for, then app names to look for in the Applications folders.
    var searchIDs: [String] {
        switch self {
        case .claude: [AgentHost.claudeBundle]
        case .codex: [AgentHost.codexBundle]
        case .t3Code: [AgentHost.t3CodeBundle]
        case .chatGPT: HandoverTarget.chatGPTSearchIDs
        case .antigravity: ["com.google.antigravity"]
        }
    }

    var searchNames: [String] {
        switch self {
        case .claude: ["Claude"]
        case .codex: ["Codex"]
        case .t3Code: ["T3 Code", "T3 Code (Beta)"]
        case .chatGPT: HandoverTarget.chatGPTNames
        case .antigravity: ["Antigravity"]
        }
    }

    /// Picks this app among what the search found, by its name (its display or bundle name), never by bundle id alone:
    /// on Marc's Mac ChatGPT.app answers `com.openai.codex`, and Codex must not wear ChatGPT's face (7 December 2026).
    /// No app with a matching name: nil, and the agent wears its monogram.
    func pick(_ candidates: [(url: URL, name: String)]) -> URL? {
        switch self {
        case .chatGPT: return HandoverTarget.chatGPTApp(candidates)
        default:
            // The Claude app, not a "Claude Code" helper bundle someone dropped in Applications; Codex, not ChatGPT.
            let names = Set(searchNames.map { $0.lowercased() })
            return candidates.first { names.contains($0.name.trimmingCharacters(in: .whitespaces).lowercased()) }?.url
        }
    }
}

/// What the owner chose in the agent's Settings card. Absent means Automatic.
public enum AgentIconChoice: Codable, Sendable, Hashable {
    case emoji(String)
    /// A file name in the agent icons folder.
    case image(String)
}

/// The owner's choices, by agent key. Kept in the settings table, so they travel with the exported settings.
public struct AgentIconBook: Codable, Sendable, Hashable {
    public static let key = "agents.icons"
    public var icons: [String: AgentIconChoice] = [:]
    public init(icons: [String: AgentIconChoice] = [:]) { self.icons = icons }
}

/// Everything that decides one agent's face.
public struct AgentIconSpec: Sendable, Hashable {
    /// `AgentConnections.key` of its name.
    public var key: String
    public var name: String
    /// Apps whose icon it wears, first installed wins.
    public var apps: [AgentApp]
    /// The bundle id of the app its sessions run in (a terminal, T3 Code), tried after `apps` for Claude Code.
    public var host: String?
    public var reach: AgentReach?
    /// The drawn mark it wears ahead of any app icon (ChatGPT, Hermes, Muse); nil for the rest.
    public var brand: AgentBrand?

    public init(key: String, name: String, apps: [AgentApp] = [], host: String? = nil, reach: AgentReach? = nil,
                brand: AgentBrand? = nil) {
        self.key = key; self.name = name; self.apps = apps; self.host = host; self.reach = reach; self.brand = brand
    }

    /// The apps for a known agent, and for a ChatGPT helper.
    public static func apps(known: KnownAgent?, chatGPT: Bool = false) -> [AgentApp] {
        if chatGPT { return [.chatGPT] }
        switch known {
        case .claudeCode?: return [.claude]
        case .codex?: return [.codex]
        case .t3Code?: return [.t3Code]
        case .antigravity?: return [.antigravity]
        case .hermes?, nil: return []
        }
    }

    /// A spec from the agent's key and name alone: its app when it is a known agent, else a monogram.
    public static func plain(key: String, name: String, reach: AgentReach? = nil) -> AgentIconSpec {
        AgentIconSpec(key: key, name: name, apps: apps(known: KnownAgent(key: key)), reach: reach, brand: AgentBrand.of(key: key))
    }
}

/// What is drawn.
public enum AgentIconSource: Sendable, Hashable {
    case emoji(String)
    case image(URL)
    case app(URL)
    case brand(AgentBrand)
    case monogram(initials: String, hue: Int, reach: AgentReach?)
}

// MARK: - Resolution

public enum AgentIconResolver {
    /// Custom, then the first installed app (then, for the CLI agents Claude Code and Antigravity CLI, the host their
    /// sessions run in), then the monogram.
    /// `image` turns a stored file name into a file that exists; `app` finds an installed app; `host` one by bundle id.
    public static func resolve(_ spec: AgentIconSpec, custom: AgentIconChoice?,
                               image: (String) -> URL?, app: (AgentApp) -> URL?, host: (String) -> URL?) -> AgentIconSource {
        switch custom {
        case .emoji(let e)? where !e.trimmingCharacters(in: .whitespaces).isEmpty: return .emoji(e)
        case .image(let file)?: if let url = image(file) { return .image(url) }
        default: break
        }
        if let brand = spec.brand { return .brand(brand) }
        for a in spec.apps { if let url = app(a) { return .app(url) } }
        if spec.apps.contains(.claude) || spec.apps.contains(.antigravity), let id = spec.host, let url = host(id) { return .app(url) }
        return monogram(spec)
    }

    public static func monogram(_ spec: AgentIconSpec) -> AgentIconSource {
        .monogram(initials: MailPresentation.initials(spec.name), hue: hue(spec.name), reach: spec.reach)
    }

    /// The same colour for the same agent, whatever the case or spacing of its name.
    public static func hue(_ name: String) -> Int { MailPresentation.hue(AgentConnections.key(name)) }

    /// One emoji (the first grapheme), or nil when the text is not one.
    public static func emoji(_ text: String) -> String? {
        guard let c = text.trimmingCharacters(in: .whitespacesAndNewlines).first else { return nil }
        let isEmoji = c.unicodeScalars.contains { $0.properties.isEmojiPresentation || ($0.properties.isEmoji && $0.value > 0x238C) }
        return isEmoji ? String(c) : nil
    }
}

// MARK: - The shared catalogue

/// The owner's choices, the installed apps and their icons, cached. One for the app (`shared`); tests make their own.
@MainActor @Observable
public final class AgentIcons {
    public static let shared = AgentIcons()

    public private(set) var book = AgentIconBook()
    /// Where custom images live; nil keeps choices in memory only (tests, previews).
    public var folder: URL?
    @ObservationIgnored public var store: CounterphaseStore?
    /// Installed apps, by search (injectable).
    @ObservationIgnored public var findApp: (AgentApp) -> URL? = AgentIcons.liveApp
    @ObservationIgnored public var findHost: (String) -> URL? = { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }
    @ObservationIgnored public var iconOf: (URL) -> NSImage = { NSWorkspace.shared.icon(forFile: $0.path) }

    @ObservationIgnored private var apps: [AgentApp: URL?] = [:]
    @ObservationIgnored private var hosts: [String: URL?] = [:]
    @ObservationIgnored private var images: [String: NSImage] = [:]
    /// Bumped when the apps are looked up again, so faces redraw.
    public private(set) var generation = 0

    public init(folder: URL? = nil) { self.folder = folder }

    public nonisolated static var defaultFolder: URL? {
        guard let base = try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        else { return nil }
        return Brand.supportFolder(in: base).appendingPathComponent("AgentIcons", isDirectory: true)
    }

    /// Reads the choices from the store and forgets which apps are installed (they are looked up again on use).
    public func load(from store: CounterphaseStore) {
        self.store = store
        book = ((try? store.setting(AgentIconBook.key, as: AgentIconBook.self)) ?? nil) ?? AgentIconBook()
        refreshApps()
    }

    /// An app may have been installed or removed: look again on next use.
    public func refreshApps() {
        apps = [:]; hosts = [:]; images = [:]
        generation += 1
    }

    public func choice(_ key: String) -> AgentIconChoice? { book.icons[key] }

    public func source(_ spec: AgentIconSpec) -> AgentIconSource {
        _ = generation
        return AgentIconResolver.resolve(spec, custom: book.icons[spec.key], image: imageURL, app: app, host: host)
    }

    /// The icon to draw for an app or a custom image, cached.
    public func image(_ url: URL) -> NSImage? {
        if let hit = images[url.path] { return hit }
        let img: NSImage? = url.pathExtension.lowercased() == "app" ? iconOf(url) : NSImage(contentsOf: url)
        if let img { images[url.path] = img }
        return img
    }

    private func app(_ a: AgentApp) -> URL? {
        if let hit = apps[a] { return hit }
        let url = findApp(a)
        apps[a] = .some(url)
        return url
    }

    private func host(_ id: String) -> URL? {
        if let hit = hosts[id] { return hit }
        let url = findHost(id)
        hosts[id] = .some(url)
        return url
    }

    private func imageURL(_ file: String) -> URL? {
        guard let folder, !file.contains("/") else { return nil }
        let url = folder.appending(path: file)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    // MARK: Choosing

    /// Automatic (nil), or an emoji. Returns a problem to show, or nil.
    @discardableResult
    public func set(_ key: String, _ choice: AgentIconChoice?) -> String? {
        var b = book
        let old = b.icons[key]
        b.icons[key] = choice
        if let store {
            do { try store.setSetting(AgentIconBook.key, json: b) } catch { return "That could not be saved." }
        }
        book = b
        if case .image(let file)? = old, choice != old, let folder { try? FileManager.default.removeItem(at: folder.appending(path: file)) }
        return nil
    }

    /// Copies an image into the icons folder at 128 px (PNG) and chooses it. Returns a problem to show, or nil.
    @discardableResult
    public func setImage(_ key: String, from source: URL) -> String? {
        guard let folder else { return "There is nowhere to keep the image." }
        guard let img = NSImage(contentsOf: source), let png = Self.squarePNG(img, side: 128) else {
            return "That file isn't an image Counterphase can read."
        }
        let file = "\(AgentConnections.key(key).isEmpty ? "agent" : AgentConnections.key(key))-\(UUID().uuidString.prefix(8)).png"
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try png.write(to: folder.appending(path: file), options: .atomic)
        } catch { return "The image could not be saved." }
        return set(key, .image(file))
    }

    /// The image, cropped to a centred square and drawn at `side` × `side` pixels.
    public nonisolated static func squarePNG(_ image: NSImage, side: Int) -> Data? {
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let w = cg.width, h = cg.height, s = min(w, h)
        guard s > 0, let crop = cg.cropping(to: CGRect(x: (w - s) / 2, y: (h - s) / 2, width: s, height: s)),
              let ctx = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        ctx.interpolationQuality = .high
        ctx.draw(crop, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let out = ctx.makeImage() else { return nil }
        return NSBitmapImageRep(cgImage: out).representation(using: .png, properties: [:])
    }

    // MARK: Live lookup

    /// Launch Services by bundle id, then the Applications folders by name; then the app's own pick.
    public nonisolated static func liveApp(_ a: AgentApp) -> URL? {
        let fm = FileManager.default
        let folders = [URL(fileURLWithPath: "/Applications"), DefaultFolders.realHome().appending(path: "Applications")]
        var seen = Set<String>(), found: [URL] = []
        let urls = a.searchIDs.flatMap { NSWorkspace.shared.urlsForApplications(withBundleIdentifier: $0) }
            + a.searchNames.flatMap { n in folders.map { $0.appending(path: n + ".app") } }.filter { fm.fileExists(atPath: $0.path) }
        for url in urls where seen.insert(url.standardizedFileURL.path).inserted { found.append(url) }
        let named = found.map { url -> (url: URL, name: String) in
            let info = Bundle(url: url)?.infoDictionary
            return (url, (info?["CFBundleDisplayName"] as? String) ?? (info?["CFBundleName"] as? String) ?? url.deletingPathExtension().lastPathComponent)
        }
        return a.pick(named)
    }
}

// MARK: - The face

/// An agent's face at any size: its custom emoji or image, its app's icon, or its monogram with a reach badge.
struct AgentAvatar: View {
    @Environment(\.apPalette) private var p
    var spec: AgentIconSpec
    var size: CGFloat
    var icons: AgentIcons = .shared

    var body: some View {
        let source = icons.source(spec)
        Group {
            switch source {
            case .emoji(let e):
                Text(e).font(.system(size: size * 0.62))
                    .frame(width: size, height: size)
                    .background(RoundedRectangle(cornerRadius: size * 0.3, style: .continuous).fill(p.agents.opacity(p.isDark ? 0.22 : 0.12)))
            case .image(let url):
                picture(url).clipShape(RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
            case .app(let url):
                picture(url)
            case .brand(let brand):
                AgentBrandMark(brand: brand, size: size)
            case .monogram(let initials, let hue, let reach):
                Text(initials)
                    .font(.system(size: size * 0.36, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: size, height: size)
                    .background(Circle().fill(Color(hue: Double(hue), saturation: 0.52, lightness: 0.46)))
                    .overlay(alignment: .bottomTrailing) { if let reach, size >= 18 { badge(reach) } }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .help(help(source))
    }

    @ViewBuilder private func picture(_ url: URL) -> some View {
        if let img = icons.image(url) {
            Image(nsImage: img).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
        } else {
            Text(MailPresentation.initials(spec.name)).font(.system(size: size * 0.36, weight: .semibold)).foregroundStyle(.white)
                .frame(width: size, height: size)
                .background(Circle().fill(Color(hue: Double(AgentIconResolver.hue(spec.name)), saturation: 0.52, lightness: 0.46)))
        }
    }

    private func badge(_ reach: AgentReach) -> some View {
        let d = max(11, size * 0.42)
        return Image(systemName: reach.symbol)
            .font(.system(size: d * 0.5, weight: .bold))
            .foregroundStyle(p.agents)
            .frame(width: d, height: d)
            .background(Circle().fill(p.card))
            .overlay(Circle().strokeBorder(p.line))
            .offset(x: d * 0.22, y: d * 0.22)
    }

    private func help(_ source: AgentIconSource) -> String {
        if case .monogram(_, _, let reach?) = source { return "\(spec.name): \(reach.help.lowercased())" }
        return spec.name
    }
}

// MARK: - Specs from what the Agents page knows

extension AgentsModel {
    /// The face of the agent with this key (`AgentConnections.key` of its name), from its records: a known agent's app,
    /// ChatGPT for a ChatGPT helper, and how it reaches you for the monogram's badge.
    func iconSpec(key: String, name: String) -> AgentIconSpec {
        let known = KnownAgent(key: key)
        let assistant = personal?.assistants.assistants.first { AgentConnections.key($0.name) == key }
        var spec = AgentIconSpec(key: key, name: name, apps: AgentIconSpec.apps(known: known, chatGPT: assistant?.kind == .chatgptDots),
                                 brand: AgentBrand.of(key: key, chatGPT: assistant?.kind == .chatgptDots))
        if known == .claudeCode {
            spec.host = visible.first { ($0.source.agentKey ?? AgentConnections.key($0.agent)) == key && $0.host?.bundleID != nil }?.host?.bundleID
        }
        guard spec.apps.isEmpty else { return spec }
        let connection = page.connections.first { $0.key == key }
        if let c = connection, !c.dispatch.isEmpty { spec.reach = .runs }
        else if (dispatch?.connections ?? []).contains(where: { rowKey(dispatch: $0.id) == key }) { spec.reach = .runs }
        else if exchangeIndex.byRow[key] != nil { spec.reach = .runs }
        else if connection?.mail != nil || assistant != nil || connection?.activePersonal.isEmpty == false
                    || (personal?.activeAgents ?? []).contains(where: { AgentConnections.key($0.name) == key }) { spec.reach = .email }
        return spec
    }

    func iconSpec(_ row: AgentListRow) -> AgentIconSpec { iconSpec(key: row.key, name: row.name) }

    /// For a status card: its agent's key, as the list keys it.
    func iconSpec(_ s: AgentStatus) -> AgentIconSpec {
        iconSpec(key: s.source.agentKey ?? AgentConnections.key(s.agent), name: s.agent)
    }
}

extension AgentConnection {
    /// Its face in Settings: the known agent's app, else a monogram badged with how it reaches you.
    var iconSpec: AgentIconSpec {
        var spec = AgentIconSpec(key: key, name: name, apps: AgentIconSpec.apps(known: known), brand: AgentBrand.of(key: key))
        if spec.apps.isEmpty { spec.reach = !dispatch.isEmpty ? .runs : (mail != nil || !activePersonal.isEmpty || remote) ? .email : nil }
        return spec
    }
}

extension MailAssistant {
    /// A ChatGPT helper wears ChatGPT's icon; any other assistant, its monogram with the email badge.
    var iconSpec: AgentIconSpec {
        AgentIconSpec(key: AgentConnections.key(name), name: name, apps: kind == .chatgptDots ? [.chatGPT] : [], reach: .email,
                      brand: AgentBrand.of(key: AgentConnections.key(name), chatGPT: kind == .chatgptDots))
    }
}

extension AgentSendModel {
    /// The face of a send target: a coding agent's app, ChatGPT, or a Runs API agent's monogram.
    func iconSpec(_ t: SendTarget) -> AgentIconSpec {
        let name = label(t)
        switch t {
        case .agent: return .plain(key: AgentConnections.key(name), name: name, reach: .runs)
        case .coding(let c):
            let known = KnownAgent(c)
            return AgentIconSpec(key: known?.key ?? AgentConnections.key(name), name: known?.title ?? name,
                                 apps: AgentIconSpec.apps(known: known, chatGPT: c == .chatgpt),
                                 brand: AgentBrand.of(key: known?.key ?? AgentConnections.key(name), chatGPT: c == .chatgpt))
        case .email: return .plain(key: AgentConnections.key(name), name: name, reach: .email)
        }
    }
}

// MARK: - Choosing, in the agent's Settings card

/// The agent's face as a menu: Icon: Automatic, Emoji…, Image…. Automatic is its app's icon or its monogram.
struct AgentIconMenu: View {
    @Environment(\.apPalette) private var p
    var spec: AgentIconSpec
    var size: CGFloat
    var icons: AgentIcons = .shared
    @State private var pickingEmoji = false
    @State private var emoji = ""
    @State private var problem: String?

    var body: some View {
        let choice = icons.choice(spec.key)
        Menu {
            Section("Icon") {
                Toggle("Automatic", isOn: Binding(get: { choice == nil }, set: { if $0 { problem = icons.set(spec.key, nil) } }))
                Button("Emoji…") { emoji = { if case .emoji(let e)? = choice { e } else { "" } }(); pickingEmoji = true }
                Button("Image…") { chooseImage() }
            }
        } label: {
            AgentAvatar(spec: spec, size: size, icons: icons)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .apHelp("Icon: \(Self.describe(choice)). Click to choose an emoji or an image; Automatic uses its app's icon, or its initials.")
        .accessibilityLabel(Text("\(spec.name)'s icon"))
        .popover(isPresented: $pickingEmoji, arrowEdge: .bottom) { emojiPicker }
        .overlay(alignment: .topLeading) {
            if let problem {
                Text(problem).font(.system(size: 11)).foregroundStyle(p.overdue).fixedSize().offset(y: size + 2)
            }
        }
    }

    static func describe(_ c: AgentIconChoice?) -> String {
        switch c {
        case nil: "Automatic"
        case .emoji(let e)?: e
        case .image?: "your image"
        }
    }

    private var emojiPicker: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("An emoji for \(spec.name)").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
            HStack(spacing: 8) {
                TextField("Type or paste one", text: $emoji)
                    .textFieldStyle(.roundedBorder).frame(width: 150)
                    .onSubmit(saveEmoji)
                Button("Emoji & Symbols") { NSApp.orderFrontCharacterPalette(nil) }
                    .help("Opens the Mac's emoji picker (Fn E, or Control Command Space)")
            }
            HStack {
                Spacer()
                Button("Cancel") { pickingEmoji = false }.keyboardShortcut(.cancelAction)
                Button("Use") { saveEmoji() }.keyboardShortcut(.defaultAction).disabled(AgentIconResolver.emoji(emoji) == nil)
            }
        }
        .padding(14)
    }

    private func saveEmoji() {
        guard let e = AgentIconResolver.emoji(emoji) else { return }
        problem = icons.set(spec.key, .emoji(e))
        pickingEmoji = false
    }

    private func chooseImage() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.prompt = "Use"
        panel.message = "An image for \(spec.name). Counterphase keeps a small copy (128 px)."
        guard let url = FilePanels.runModal(panel) else { return }
        problem = icons.setImage(spec.key, from: url)
    }
}
