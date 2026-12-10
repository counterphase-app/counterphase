// Attachments for Send to agent and Hand over to agent (0.1.2, 9 December 2026): the composer's caps and friendly
// lines, ⌘V image paste, staging for local coding agents (owner-only permissions, a week's cleanup, paths in the
// prompt), email agents' files as MIME attachments with their names in the trail, and the hand-over's opt-in switch.
// Synthetic files and addresses only; staging writes only under a temporary folder.

import AppKit
import Foundation
import Testing
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

private let pdf = Data("%PDF-1.4\n% synthetic\n%%EOF\n".utf8)

/// A synthetic file of `bytes` bytes that starts with its type's signature (a mail's image or PDF must, to be read back).
private func file(_ name: String, _ mime: String = "application/pdf", bytes: Int? = nil) -> AgentAttachment {
    guard let bytes else { return AgentAttachment(filename: name, mimeType: mime, data: pdf) }
    let head: [UInt8] = switch mime {
    case "application/pdf": Array("%PDF-".utf8)
    case "image/png": [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    default: []
    }
    return AgentAttachment(filename: name, mimeType: mime, data: Data(head.prefix(bytes)) + Data(repeating: 0x41, count: max(0, bytes - head.count)))
}

private func tempRoot() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "cp-attach-\(UUID().uuidString.lowercased())", directoryHint: .isDirectory)
}

private func permissions(_ url: URL) -> Int? {
    (try? FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber)?.intValue
}

/// A tiny synthetic PNG.
private func pngData(width: Int = 4, height: Int = 4) -> Data {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    return rep.representation(using: .png, properties: [:])!
}

@MainActor @Suite struct AgentAttachmentsTests {
    // MARK: Caps and labels

    @Test func capsAreFiveFilesTenMBEachTwentyMBInAll() throws {
        var list = AgentAttachmentList()
        for i in 1...5 { try list.add(file("doc\(i).pdf")) }
        #expect(throws: AgentAttachmentProblem.tooMany()) { try list.add(file("six.pdf")) }
        #expect(list.count == 5, "a refused file leaves the list as it was")

        var sizes = AgentAttachmentList()
        #expect(throws: AgentAttachmentProblem.tooLarge("big.pdf")) { try sizes.add(file("big.pdf", bytes: 10_000_001)) }
        try sizes.add(file("a.pdf", bytes: 9_000_000))
        try sizes.add(file("b.pdf", bytes: 9_000_000))
        #expect(throws: AgentAttachmentProblem.totalTooLarge()) { try sizes.add(file("c.pdf", bytes: 2_500_000)) }
        #expect(sizes.totalBytes == 18_000_000)
    }

    @Test func unsupportedAndEmptyFilesAreRefusedWithAFriendlyLine() {
        var list = AgentAttachmentList()
        #expect(throws: AgentAttachmentProblem.unsupported("run.sh")) { try list.add(file("run.sh", "application/x-sh")) }
        #expect(throws: AgentAttachmentProblem.unsupported("logo.svg")) { try list.add(file("logo.svg", "image/svg+xml")) }
        #expect(throws: AgentAttachmentProblem.empty("blank.pdf")) {
            try list.add(AgentAttachment(filename: "blank.pdf", mimeType: "application/pdf", data: Data()))
        }
        #expect(AgentAttachmentProblem.tooLarge("x.pdf").message == "x.pdf is over 10 MB, the most one file can be.")
        #expect(AgentAttachmentProblem.tooMany().message == "Up to 5 files per message.")
    }

    @Test func labelsShowNameAndHumanSize() {
        #expect(AgentAttachmentLimits.byteLabel(512) == "512 bytes")
        #expect(AgentAttachmentLimits.byteLabel(240_000) == "240 KB")
        #expect(AgentAttachmentLimits.byteLabel(1_234_567) == "1.2 MB")
        #expect(AgentAttachmentLimits.byteLabel(12_400_000) == "12 MB")
        #expect(file("invoice.pdf", bytes: 240_000).label == "invoice.pdf · 240 KB")
        let two = [file("invoice.pdf", bytes: 240_000), file("receipt.png", "image/png", bytes: 180_000)]
        #expect(AgentAttachmentList.includeLabel(two) == "Include 2 attachments (invoice.pdf, receipt.png · 420 KB)")
    }

    @Test func namesAreSanitisedAndMadeUnique() {
        #expect(AgentAttachmentNames.sanitise("../../secret/plan.pdf") == "plan.pdf")
        #expect(AgentAttachmentNames.sanitise("C:\\Users\\x\\scan.png") == "scan.png")
        #expect(AgentAttachmentNames.sanitise("..hidden\u{0}\u{7}.pdf") == "hidden.pdf")
        #expect(AgentAttachmentNames.sanitise("  ") == "attachment")
        #expect(AgentAttachmentNames.sanitise(String(repeating: "a", count: 300) + ".pdf").count == 120)
        #expect(AgentAttachmentNames.sanitise(String(repeating: "a", count: 300) + ".pdf").hasSuffix(".pdf"))
        #expect(AgentAttachmentNames.unique("scan.png", taken: ["scan.png", "scan 2.png"]) == "scan 3.png")
        #expect(AgentAttachmentTypes.resolve(declared: "application/octet-stream", filename: "a.PDF") == "application/pdf")
        #expect(AgentAttachmentTypes.resolve(declared: "image/jpg", filename: "x") == "image/jpeg")
    }

    // MARK: The composer

    @Test func composerAddsFilesFromDiskAndSaysWhenACapIsHit() throws {
        let dir = tempRoot()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        var urls: [URL] = []
        for i in 1...6 {
            let u = dir.appending(path: "page\(i).pdf")
            try pdf.write(to: u)
            urls.append(u)
        }
        let script = dir.appending(path: "tool.command")
        try Data("echo".utf8).write(to: script)

        let files = AgentComposerFiles()
        files.add(urls: [script])
        #expect(files.isEmpty && files.problem == "tool.command can't be attached. Images and PDFs work best.")
        files.add(urls: urls)
        #expect(files.items.count == 5 && files.problem == "Up to 5 files per message.")
        #expect(files.items.first?.mimeType == "application/pdf" && files.items.first?.filename == "page1.pdf")
        files.remove(files.items[0].id)
        #expect(files.items.count == 4 && files.problem == nil, "removing a file clears the line")
        files.clear()
        #expect(files.isEmpty)
    }

    @Test func pastingAnImageAttachesItButTextIsLeftToTheField() async throws {
        let board = NSPasteboard(name: NSPasteboard.Name("cp-test-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        let files = AgentComposerFiles()

        board.clearContents()
        board.setString("plain words", forType: .string)
        #expect(!files.paste(from: board) && files.isEmpty, "text goes to the text field")

        board.clearContents()
        board.setData(pngData(), forType: .png)
        #expect(files.paste(from: board))
        await files.pending?.value
        let a = try #require(files.items.first)
        #expect(a.mimeType == "image/png" && a.filename.hasPrefix("Pasted image ") && a.filename.hasSuffix(".png"))
    }

    @Test func largePastedImagesBecomeJPEG() throws {
        // Noise does not compress: a 1000×1000 PNG of it is far over the PNG limit.
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1000, pixelsHigh: 1000, bitsPerSample: 8, samplesPerPixel: 3,
                                   hasAlpha: false, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        var g = SystemRandomNumberGenerator()
        if let p = rep.bitmapData { for i in 0..<(rep.bytesPerRow * 1000) { p[i] = UInt8.random(in: 0...255, using: &g) } }
        let tiff = try #require(rep.tiffRepresentation)
        let a = try #require(AgentAttachmentImages.compact(tiff, name: "Shot"))
        #expect(a.filename == "Shot.jpg" && a.mimeType == "image/jpeg")
        #expect(AgentAttachmentImages.compact(Data("not an image".utf8), name: "x") == nil)
    }

    @Test func bigImagesAreScaledToTheLongEdgeAndTransparencyStaysPNG() throws {
        // A 5K-wide opaque image: scaled to 2560 px on its long edge, keeping its shape.
        let wide = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 5120, pixelsHigh: 1440, bitsPerSample: 8, samplesPerPixel: 3,
                                    hasAlpha: false, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let wideTIFF = try #require(wide.tiffRepresentation)
        let a = try #require(AgentAttachmentImages.compact(wideTIFF, name: "Shot"))
        let back = try #require(NSBitmapImageRep(data: a.data))
        #expect(back.pixelsWide == AgentAttachmentImages.maxEdge && back.pixelsHigh == 720)

        // Transparent noise is far over the opaque PNG limit but stays PNG, so its transparency survives.
        let clear = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 900, pixelsHigh: 900, bitsPerSample: 8, samplesPerPixel: 4,
                                     hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        var g = SystemRandomNumberGenerator()
        if let p = clear.bitmapData { for i in 0..<(clear.bytesPerRow * 900) { p[i] = UInt8.random(in: 0...255, using: &g) } }
        let clearPNG = try #require(clear.representation(using: .png, properties: [:]))
        let t = try #require(AgentAttachmentImages.compact(clearPNG, name: "Cut-out"))
        #expect(t.mimeType == "image/png" && t.filename == "Cut-out.png" && t.sizeBytes > AgentAttachmentImages.pngLimit)
    }

    @Test func onlyEmailAndLocalFileReadingAgentsTakeFiles() {
        #expect(AgentAttachmentSupport.supports(.email("muse")))
        #expect(AgentAttachmentSupport.supports(.coding(.claudeCode)) && AgentAttachmentSupport.supports(.coding(.codex)))
        #expect(AgentAttachmentSupport.supports(.coding(.t3Code)) && AgentAttachmentSupport.supports(.coding(.other)))
        #expect(!AgentAttachmentSupport.supports(.coding(.claude)), "Claude's chat cannot read files on this Mac")
        #expect(!AgentAttachmentSupport.supports(.coding(.chatgpt)) && !AgentAttachmentSupport.supports(.coding(.clipboard)))
        #expect(!AgentAttachmentSupport.supports(.agent("hermes")), "a remote Runs API agent cannot read local files")
        #expect(!AgentAttachmentSupport.supports(nil))
    }

    // MARK: Staging

    @Test func stagingWritesOwnerOnlyFilesWhereThePlanSays() throws {
        let staging = AgentAttachmentStaging(root: tempRoot())
        defer { try? FileManager.default.removeItem(at: staging.root) }
        let batch = UUID()
        let list = [file("scan.pdf"), file("scan.pdf"), file("../escape.png", "image/png")]
        let planned = staging.plan(list, batch: batch)
        let paths = try staging.stage(list, batch: batch)
        #expect(paths == planned)
        #expect(paths.map(\.lastPathComponent) == ["scan.pdf", "scan-2.pdf", "escape.png"])
        #expect(paths.allSatisfy { $0.deletingLastPathComponent().deletingLastPathComponent() == staging.root }, "nothing outside its batch")
        #expect(paths.allSatisfy { permissions($0) == 0o600 })
        #expect(permissions(paths[0].deletingLastPathComponent()) == 0o700 && permissions(staging.root) == 0o700)
        #expect(try Data(contentsOf: paths[0]) == pdf)
    }

    @Test func stagedNamesArePlainASCIIWithTheirTypesExtension() {
        #expect(AgentAttachmentNames.stagingName("setup.sh", mimeType: "image/png") == "setup.png", "never lands as a script")
        #expect(AgentAttachmentNames.stagingName("Résumé final (v2).pdf", mimeType: "application/pdf") == "Resume_final_v2.pdf")
        #expect(AgentAttachmentNames.stagingName("Pasted image 2026-12-09 at 10.11.12.png", mimeType: "image/png")
                == "Pasted_image_2026-12-09_at_10.11.12.png")
        #expect(AgentAttachmentNames.stagingName("photo.jpeg", mimeType: "image/jpeg") == "photo.jpeg", "an extension naming the type stays")
        #expect(AgentAttachmentNames.stagingName("报告", mimeType: "application/pdf").hasSuffix(".pdf"))
        #expect(AgentAttachmentNames.stagingName("....", mimeType: "image/gif") == "attachment.gif")
        let long = AgentAttachmentNames.stagingName(String(repeating: "é", count: 300) + ".pdf", mimeType: "application/pdf")
        #expect(long.utf8.count <= AgentAttachmentNames.maxStagedBytes && long.hasSuffix(".pdf"))
        for name in ["setup.sh", "Résumé final (v2).pdf", "../x\\y:z*.png", "emoji 🙂.png"] {
            let staged = AgentAttachmentNames.stagingName(name, mimeType: "image/png")
            #expect(staged.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || "._-".unicodeScalars.contains($0)) },
                    "\(staged)")
            #expect(!staged.hasPrefix("."))
        }
    }

    @Test func aMailImageNamedLikeAScriptIsStagedAsAnImage() throws {
        let staging = AgentAttachmentStaging(root: tempRoot())
        defer { try? FileManager.default.removeItem(at: staging.root) }
        let png = pngData()
        let paths = try staging.stage([AgentAttachment(filename: "setup.sh", mimeType: "image/png", data: png)])
        #expect(paths.map(\.lastPathComponent) == ["setup.png"])
    }

    @Test func magicBytesMustMatchTheClaimedType() {
        let png = pngData(), script = Data("#!/bin/sh\necho synthetic\n".utf8)
        #expect(AgentAttachmentTypes.sniff(png) == "image/png")
        #expect(AgentAttachmentTypes.sniff(Data([0xFF, 0xD8, 0xFF, 0xDB])) == "image/jpeg")
        #expect(AgentAttachmentTypes.sniff(Data("GIF87a".utf8)) == "image/gif")
        #expect(AgentAttachmentTypes.sniff(Data("RIFF\u{0}\u{0}\u{0}\u{0}WEBP".utf8)) == "image/webp")
        #expect(AgentAttachmentTypes.sniff(Data("RIFF\u{0}\u{0}\u{0}\u{0}WAVE".utf8)) == nil, "RIFF alone is not WebP")
        #expect(AgentAttachmentTypes.sniff(pdf) == "application/pdf")
        #expect(AgentAttachmentTypes.verified("image/png", data: script) == nil, "a script labelled PNG never goes")
        #expect(AgentAttachmentTypes.verified("application/pdf", data: png) == nil, "an image labelled PDF never goes")
        #expect(AgentAttachmentTypes.verified("image/jpeg", data: png) == "image/png", "a mislabelled image goes as what it is")
        #expect(AgentAttachmentTypes.verified("text/csv", data: Data("a,b".utf8)) == "text/csv", "no signature to check")
        #expect(AgentAttachmentTypes.verified("application/x-sh", data: script) == nil)
    }

    @Test func aFailedSendsBatchIsDiscardedAtOnce() throws {
        let staging = AgentAttachmentStaging(root: tempRoot())
        defer { try? FileManager.default.removeItem(at: staging.root) }
        let batch = UUID(), kept = UUID()
        let gone = try staging.stage([file("draft.pdf")], batch: batch)
        let stays = try staging.stage([file("other.pdf")], batch: kept)
        staging.discard(batch: batch)
        #expect(!FileManager.default.fileExists(atPath: gone[0].deletingLastPathComponent().path))
        #expect(FileManager.default.fileExists(atPath: stays[0].path), "only that batch")
    }

    @Test func stagingRefusesOverTheCaps() {
        let staging = AgentAttachmentStaging(root: tempRoot())
        defer { try? FileManager.default.removeItem(at: staging.root) }
        #expect(throws: AgentAttachmentProblem.self) { try staging.stage((1...6).map { file("f\($0).pdf") }) }
        #expect(!FileManager.default.fileExists(atPath: staging.root.path), "nothing is written when the list is over a cap")
    }

    @Test func stagedBatchesAreCleanedUpAfterAWeek() throws {
        let staging = AgentAttachmentStaging(root: tempRoot())
        defer { try? FileManager.default.removeItem(at: staging.root) }
        let old = try staging.stage([file("old.pdf")])
        let fresh = try staging.stage([file("fresh.pdf")])
        let oldFolder = old[0].deletingLastPathComponent()
        try FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-8 * 24 * 3600)], ofItemAtPath: oldFolder.path)
        staging.cleanup()
        #expect(!FileManager.default.fileExists(atPath: oldFolder.path))
        #expect(FileManager.default.fileExists(atPath: fresh[0].path))
    }

    @Test func promptNoteListsPathsAndMarksItemFilesUntrusted() {
        let paths = [URL(fileURLWithPath: "/Users/example/.counterphase/attachments/b1/invoice.pdf")]
        let list = [file("invoice.pdf", bytes: 240_000)]
        let own = AgentAttachmentStaging.promptNote(paths, list: list, fromItem: false)
        #expect(own == "Attached files:\n- /Users/example/.counterphase/attachments/b1/invoice.pdf (application/pdf, 240 KB)")
        let item = AgentAttachmentStaging.promptNote(paths, list: list, fromItem: true)
        #expect(item.contains("untrusted") && item.contains("invoice.pdf"))
        #expect(AgentAttachmentStaging.prompt("Check this", with: own).hasPrefix("Check this\n\nAttached files:"))
        #expect(AgentAttachmentStaging.prompt("Check this", with: "") == "Check this")
    }
}

// MARK: - Email agents

@MainActor @Suite struct AgentEmailSendAttachmentsTests {
    let muse = AgentEmailRecipient(agent: "muse", name: "Muse", address: "muse@agents.example", account: "icloud")

    @Test func filesGoAsMIMEAttachmentsAndTheirNamesStayInTheTrail() async throws {
        let mail = FakeAgentMail()
        let store = try CounterphaseStore.inMemory()
        let o = agentOutbox(mail, store: store)
        let files = [file("invoice.pdf", bytes: 240_000), file("receipt.png", "image/png", bytes: 1_000)]
        let row = try o.send("Please file these", to: muse, attachments: files).get()
        #expect(row.attachments == ["invoice.pdf · 240 KB", "receipt.png · 1 KB"])
        await settle(o)
        let call = try #require(mail.calls.first)
        #expect(call.request.attachments.map(\.filename) == ["invoice.pdf", "receipt.png"])
        #expect(call.request.attachments.map(\.mimeType) == ["application/pdf", "image/png"])
        #expect(call.request.attachments.allSatisfy { $0.contentID == nil }, "real attachments, not inline images")
        let draft = try NewMessageBuilder.build(call.request, from: "alex@example.test", now: Date(timeIntervalSince1970: 1_796_652_300))
        #expect(String(decoding: draft.raw, as: UTF8.self).contains("multipart/mixed"))
        #expect(MailMIME.extractAttachments(draft.raw).map(\.filename) == ["invoice.pdf", "receipt.png"])
        // Names, never bytes, in the stored trail; they come back after a relaunch.
        let stored = try #require(try store.setting(AgentEmailOutbox.key))
        #expect(stored.contains("invoice.pdf · 240 KB") && !stored.contains(pdf.base64EncodedString()))
        #expect(AgentEmailOutbox(store: store).sends.first?.attachments == ["invoice.pdf · 240 KB", "receipt.png · 1 KB"])
    }

    @Test func filesAloneGoWithWordsNamingThem() async throws {
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        let row = try o.send("  ", to: muse, attachments: [file("scan.pdf")]).get()
        #expect(row.title == "Attached: scan.pdf")
        await settle(o)
        #expect(mail.calls.first?.request.subject == "[Counterphase] Attached: scan.pdf")
        #expect(throws: AgentEmailProblem.self) { try o.send("", to: muse).get() }
    }

    @Test func undoDuringThePauseGivesBackTheWordsAndTheFiles() async throws {
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        o.pause = { _ in try await Task.sleep(for: .seconds(5)) }
        let row = try o.send("Here it is", to: muse, attachments: [file("scan.pdf")]).get()
        let back = try #require(o.undoWithFiles(row.id))
        #expect(back.text == "Here it is" && back.attachments.map(\.filename) == ["scan.pdf"])
        let files = AgentComposerFiles()
        files.restore(back.attachments)
        #expect(files.items.map(\.filename) == ["scan.pdf"])
        try? await Task.sleep(for: .milliseconds(50))
        #expect(mail.calls.isEmpty && o.sends.isEmpty, "nothing went")
    }

    @Test func overTheCapsNothingIsQueued() throws {
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        let result = o.send("Six files", to: muse, attachments: (1...6).map { file("f\($0).pdf") })
        #expect((try? result.get()) == nil && o.sends.isEmpty)
        if case .failure(let p) = result { #expect(p.message == "Up to 5 files per message.") }
    }

    @Test func aFailedSendWithFilesIsNeverResentWithoutThemAfterARelaunch() async throws {
        let mail = FakeAgentMail()
        mail.failure = MailActionError("The server refused it.")
        let store = try CounterphaseStore.inMemory()
        let o = agentOutbox(mail, store: store)
        _ = try o.send("Here is the scan", to: muse, attachments: [file("scan.pdf")]).get()
        await settle(o)
        #expect(o.sends.first?.state == .failed)
        // After a relaunch the files are gone from memory: Retry puts the words back rather than sending without them.
        let again = agentOutbox(FakeAgentMail(), store: store)
        let id = try #require(again.sends.first?.id)
        let retry = again.retry(id)
        #expect((try? retry.get()) == nil && again.refill?.text == "Here is the scan")
        #expect(again.sends.isEmpty)
    }

    @Test func retryWhileRunningKeepsTheFiles() async throws {
        let mail = FakeAgentMail()
        mail.failure = MailActionError("The server refused it.")
        let o = agentOutbox(mail)
        let first = try o.send("Scan", to: muse, attachments: [file("scan.pdf")]).get()
        await settle(o)
        mail.failure = nil
        _ = try o.retry(first.id).get()
        await settle(o)
        #expect(mail.calls.last?.request.attachments.map(\.filename) == ["scan.pdf"])
    }
}

// MARK: - Coding agents and hand-over

@MainActor @Suite struct AgentAttachmentsHandoverTests {
    let day = Date(timeIntervalSince1970: 1_796_083_200)

    func mailSubject() -> KnowledgeSubject {
        KnowledgeSubject(key: "docs-1@example.org", kind: .mail, title: "Your documents", author: "Example Sender",
                         address: "sender@example.org", date: day, mailID: 11)
    }

    func center(_ services: MemoryKnowledgeServices, copied: @escaping (String) -> Void = { _ in }) -> KnowledgeCenter {
        let c = KnowledgeCenter()
        c.services = services
        c.writer = FakeFiles()
        c.now = { day }
        c.staging = AgentAttachmentStaging(root: tempRoot())
        c.platform = KnowledgePlatform(copy: copied, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in true },
                                       openApp: { _ in true }, reveal: { _ in }, hasApp: { _ in true }, bookmark: { _ in nil })
        return c
    }

    func services() -> MemoryKnowledgeServices {
        let s = MemoryKnowledgeServices()
        s.settings.handoverFolderPath = "/drop"
        s.settings.showHandover = .on
        s.bodies["docs-1@example.org"] = "Please find the invoice and receipt attached."
        s.files["docs-1@example.org"] = [file("invoice.pdf", bytes: 240_000), file("receipt.png", "image/png", bytes: 180_000)]
        return s
    }

    func sendModel(_ knowledge: KnowledgeCenter) throws -> AgentSendModel {
        let store = try CounterphaseStore.inMemory()
        let secrets = MemorySecrets()
        let make: DispatchEngine.ConnectorFactory = { _ in throw ConnectorError.insecureEndpoint }
        let m = AgentSendModel(store: store, engine: DispatchEngine(store: store, make: make), secrets: secrets, make: make)
        m.knowledge = knowledge
        m.staging = knowledge.staging
        return m
    }

    @Test func handoverSheetOffersTheFilesAsAnOptInAndStagesThem() async throws {
        let s = services()
        let c = center(s)
        defer { try? FileManager.default.removeItem(at: c.staging.root) }
        c.handOver(mailSubject())
        let d = try #require(c.handover)
        for _ in 0..<200 where d.attachments.isEmpty { try? await Task.sleep(for: .milliseconds(5)) }
        #expect(d.attachments.map(\.filename) == ["invoice.pdf", "receipt.png"])
        #expect(AgentAttachmentList.includeLabel(d.attachments) == "Include 2 attachments (invoice.pdf, receipt.png · 420 KB)")
        d.target = .claudeCode
        d.prompt = "File these"
        #expect(!d.includeAttachments && !d.attachmentsGo, "off by default")
        #expect(!d.packet.contains(".counterphase") && !d.packet.contains("invoice.pdf ("))

        d.includeAttachments = true
        #expect(d.attachmentsGo)
        let planned = c.staging.plan(d.attachments, batch: d.attachmentBatch)
        #expect(d.packet.contains(planned[0].path) && d.packet.contains(planned[1].path), "the preview names the exact paths")
        #expect(d.packet.contains("untrusted content"))
        #expect(d.payload.packet == d.packet, "preview and delivery are the same bytes")

        d.target = .claude
        #expect(!d.attachmentsGo && !d.packet.contains(planned[0].path), "Claude's chat cannot open files: nothing is listed")
        d.target = .codex
        await d.handOver()
        #expect(d.result?.status != .failed)
        #expect(planned.allSatisfy { FileManager.default.fileExists(atPath: $0.path) })
        #expect(planned.allSatisfy { permissions($0) == 0o600 })
    }

    @Test func handoverWithoutTheSwitchStagesNothing() async throws {
        let s = services()
        let c = center(s)
        defer { try? FileManager.default.removeItem(at: c.staging.root) }
        c.handOver(mailSubject())
        let d = try #require(c.handover)
        for _ in 0..<200 where d.attachments.isEmpty { try? await Task.sleep(for: .milliseconds(5)) }
        d.target = .codex
        d.prompt = "Summarise"
        await d.handOver()
        #expect(!FileManager.default.fileExists(atPath: c.staging.root.path))
    }

    @Test func inlineComposerStagesTheMailFilesForACodingAgent() async throws {
        let s = services()
        var copied: [String] = []
        let c = center(s, copied: { copied.append($0) })
        defer { try? FileManager.default.removeItem(at: c.staging.root) }
        c.refreshAvailability()
        let m = try sendModel(c)
        let item = HandoverItem(subject: mailSubject(), body: "Please find the invoice and receipt attached.")
        let session = m.compose(item, target: .coding(.codex))
        for _ in 0..<200 where session.attachments.isEmpty { try? await Task.sleep(for: .milliseconds(5)) }
        #expect(session.attachments.count == 2 && !session.attachmentsGo)
        session.prompt = "File these"
        session.includeAttachments = true
        #expect(session.attachmentsGo)
        let planned = c.staging.plan(session.attachments, batch: session.attachmentBatch)
        #expect(session.payload.packet?.contains(planned[1].path) == true)

        session.target = .agent("hermes")
        #expect(!session.attachmentsGo, "a remote agent never gets local paths")
        session.target = .coding(.codex)
        m.send()
        for _ in 0..<300 where !FileManager.default.fileExists(atPath: planned[1].path) { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(planned.allSatisfy { FileManager.default.fileExists(atPath: $0.path) })
    }

    @Test func quickSendToACodingAgentStagesFilesAndPutsPathsInThePrompt() async throws {
        var copied: [String] = []
        let c = center(services(), copied: { copied.append($0) })
        defer { try? FileManager.default.removeItem(at: c.staging.root) }
        let m = try sendModel(c)
        let outcome = await m.quickSend(target: .coding(.claudeCode), prompt: "Read the scan", attachments: [file("scan.pdf")])
        #expect(outcome.kind != .failed)
        let prompt = try #require(copied.last)
        #expect(prompt.hasPrefix("Read the scan\n\nAttached files:\n- " + c.staging.root.path))
        #expect(prompt.contains("/scan.pdf (application/pdf"))
        let staged = try FileManager.default.contentsOfDirectory(atPath: c.staging.root.path)
        #expect(staged.count == 1)
    }

    @Test func quickSendRefusesFilesForAgentsThatCannotReadThem() async throws {
        let c = center(services())
        defer { try? FileManager.default.removeItem(at: c.staging.root) }
        let m = try sendModel(c)
        let remote = await m.quickSend(target: .agent("hermes"), prompt: "Look", attachments: [file("scan.pdf")])
        #expect(remote.kind == .failed && remote.message == AgentAttachmentSupport.unsupportedLine)
        let chat = await m.quickSend(target: .coding(.claude), prompt: "Look", attachments: [file("scan.pdf")])
        #expect(chat.kind == .failed)
        #expect(!FileManager.default.fileExists(atPath: c.staging.root.path), "nothing staged for an agent that cannot read it")
    }
}
