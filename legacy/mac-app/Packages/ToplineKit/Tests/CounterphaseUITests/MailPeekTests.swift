// Two-line compact rows and the in-place peek (owner, 2 December 2026): what Counterphase says sits on its own line
// under the sender and subject, Space opens the row as its card, and Space never leaves a text field. Every mail here
// is invented (example.org and friends).

import Testing
import Foundation
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

private let now = Timestamp(MailFixtures.now.timeIntervalSince1970)

private func mail(_ id: Int64, from: String = "Case Desk", subject: String = "Update on your file", minutesAgo: Int,
                  tier: Tier = .recent, why: String = "Written to you by a person", summary: String = "") -> MailItem {
    MailItem(id: id, from: from, addr: "desk\(id)@cases.example.org", subject: subject, ts: now - minutesAgo * 60,
             unread: tier == .new, category: .other, matters: true, why: why, summary: summary,
             summarised: !summary.isEmpty, snippet: "", tier: tier)
}

private let longSummary = "The completion date moved to Friday because the lender needs one more signed page. Nothing to sign yet; "
    + "the desk will send the page on Wednesday and asks you to return it the same day."

@MainActor private func height(_ row: CompactRowView, width: CGFloat = 640) -> CGFloat {
    NSHostingView(rootView: row.counterphaseTheme().frame(width: width)).fittingSize.height
}

@MainActor private func row(_ item: MailItem, showWhy: Bool, selected: Bool = false, narrow: Bool = false,
                            summarising: Bool = false) -> CompactRowView {
    CompactRowView(item: item, showWhy: showWhy, shape: .solo, selected: selected, narrow: narrow, clock: MailFixtures.clock,
                   summarising: summarising, act: { _ in }, later: {}, peek: {})
}

@MainActor @Suite struct TwoLineRowTests {
    @Test func aRowWithASummaryHasASecondLine() {
        let item = mail(1, minutesAgo: 5, summary: longSummary)
        #expect(CompactRowView.second(for: item, showWhy: false, summarising: false) == .summary(longSummary))
        let two = height(row(item, showWhy: false))
        #expect(two > CompactRowView.height(.solo) + 20, "two lines of summary under line 1, got \(two)")
        // Selection and hover never change the height (R2-A).
        #expect(height(row(item, showWhy: false, selected: true)) == two)
        // Beside the reader the summary keeps one line.
        let narrow = height(row(item, showWhy: false, narrow: true), width: 440)
        #expect(narrow > CompactRowView.height(.solo) && narrow < two)
    }

    @Test func aRowWithNothingToSayStaysOneLine() {
        let item = mail(2, minutesAgo: 5)
        #expect(CompactRowView.second(for: item, showWhy: false, summarising: false) == nil)
        for (selected, narrow) in [(false, false), (true, false), (true, true)] {
            #expect(height(row(item, showWhy: false, selected: selected, narrow: narrow), width: narrow ? 440 : 640)
                    == CompactRowView.height(.solo), "selected \(selected), narrow \(narrow)")
        }
    }

    @Test func theWhyOrTheWorkingDotsWhenThereIsNoSummary() {
        let item = mail(3, minutesAgo: 5)
        #expect(CompactRowView.second(for: item, showWhy: true, summarising: false) == .why("Written to you by a person"))
        #expect(CompactRowView.second(for: item, showWhy: false, summarising: true) == .working)
        #expect(CompactRowView.second(for: item, showWhy: true, summarising: true) == .working)
        let done = mail(4, minutesAgo: 5, summary: "Short.")
        #expect(CompactRowView.second(for: done, showWhy: true, summarising: true) == .summary("Short."), "a summary wins")
        #expect(height(row(item, showWhy: false, summarising: true)) > CompactRowView.height(.solo))
    }

    @Test func theSecondLineIsTheWholeSummaryNotItsFirstSentence() {
        let item = mail(5, minutesAgo: 5, summary: "First sentence. Second sentence.")
        #expect(MailPresentation.aiLine(for: item, showWhy: true) == ("First sentence. Second sentence.", false))
        #expect(MailPresentation.aiLine(for: mail(6, minutesAgo: 5), showWhy: false).text.isEmpty)
    }
}

@MainActor @Suite struct PeekTests {
    /// One card (Matters now) and three Still relevant rows.
    static var items: [MailItem] {
        [mail(1, subject: "Sign today", minutesAgo: 3, tier: .new, summary: "Sign the page today."),
         mail(2, from: "Garden Club", subject: "Spring rota", minutesAgo: 60, summary: longSummary),
         mail(3, from: "Library Desk", subject: "Book ready", minutesAgo: 90),
         mail(4, from: "Bike Shop", subject: "Service booked", minutesAgo: 120, summary: "Booked for Tuesday.")]
    }

    func model() -> MailViewModel { MailViewModel(items: Self.items, actions: PreviewMailActions(), clock: MailFixtures.clock) }

    func compactIDs(_ m: MailViewModel) -> [String] { m.rows.filter(\.isPeekable).map(\.id) }

    @Test func spaceOpensTheSelectedRowInPlaceAndSpaceFoldsItBack() throws {
        let m = model()
        let id = try #require(compactIDs(m).first)
        m.select(id)
        #expect(m.handle(.char(" ")))
        #expect(m.peekID == id)
        #expect(!m.isReading, "a peek never opens the reader")
        #expect(m.handle(.char(" ")))
        #expect(m.peekID == nil)
    }

    @Test func escapeOrANewSelectionFoldsItBack() throws {
        let m = model()
        let ids = compactIDs(m)
        try #require(ids.count >= 2)
        m.select(ids[0])
        m.togglePeek()
        #expect(m.handle(.escape))
        #expect(m.peekID == nil && !m.isReading)
        m.togglePeek()
        #expect(m.peekID == ids[0])
        m.move(1)
        #expect(m.peekID == nil, "moving the selection folds the row")
        m.togglePeek(ids[0])                      // the chevron: selects and peeks that row
        #expect(m.selectedID == ids[0] && m.peekID == ids[0])
    }

    @Test func returnStillOpensTheMail() throws {
        let m = model()
        let id = try #require(compactIDs(m).first)
        m.select(id)
        m.togglePeek()
        m.handle(.enter)
        #expect(m.isReading && m.openItem?.id == m.rows.first { $0.id == id }?.item?.id)
    }

    @Test func cardsDoNotPeek() throws {
        let m = model()
        let card = try #require(m.rows.first { if case .card = $0.kind { true } else { false } })
        m.select(card.id)
        #expect(!m.handle(.char(" ")))
        #expect(m.peekID == nil)
    }

    /// The footer keeps about five keys since 7 December 2026 (command placement); Space still peeks, as the row's
    /// hover says, but the list's footer leads with moving, opening, archiving, replying and search.
    @Test func theListFooterStaysShort() {
        #expect(MailViewModel.keyHints.count <= 5 && MailViewModel.keyHints.first?.0 == "J K")
    }
}

@MainActor @Suite struct PeekTypingGuardTests {
    func shell() -> (ShellModel, String) {
        let actions = PreviewMailActions()
        let mailModel = MailViewModel(items: PeekTests.items, actions: actions, clock: MailFixtures.clock)
        let s = ShellModel(tab: .mail, sideOpen: false, mail: mailModel, brief: BriefFixtures.model(mailActions: actions))
        let id = mailModel.rows.first(where: \.isPeekable)!.id
        mailModel.select(id)
        return (s, id)
    }

    @Test func spaceIsIgnoredWhileATextViewHasTheKeyboard() {
        let (s, _) = shell()
        let tv = NSTextView(frame: NSRect(x: 0, y: 0, width: 100, height: 40))
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 200), styleMask: [.titled], backing: .buffered, defer: true)
        w.contentView?.addSubview(tv)
        w.makeFirstResponder(tv)
        #expect(!s.handlePlain(.char(" "), textHasKeyboard: TypingGuard.textHasKeyboard(w)))
        #expect(s.mail.peekID == nil)
    }

    @Test func spaceIsIgnoredWhileTheReplyEditorHasTheKeyboard() {
        let (s, _) = shell()
        s.mail.editorFocused = true
        #expect(!s.handlePlain(.char(" "), textHasKeyboard: false))
        #expect(s.mail.peekID == nil)
    }

    @Test func spaceIsIgnoredWhileTypingASearch() {
        let (s, _) = shell()
        s.mail.searchFocused = true
        #expect(!s.handlePlain(.char(" "), textHasKeyboard: true))
        #expect(s.mail.peekID == nil)
    }

    @Test func digitsAndLettersReachTheSearchField() {
        let (s, _) = shell()
        s.mail.searchFocused = true
        for c in Array("1234567890ts") {
            #expect(!s.handlePlain(.char(c), textHasKeyboard: true), "\(c) belongs to the search field")
        }
        #expect(s.mail.searchFocused)
    }

    @Test func spacePeeksWhenNothingIsTyping() {
        let (s, id) = shell()
        #expect(s.handlePlain(.char(" "), textHasKeyboard: false))
        #expect(s.mail.peekID == id)
    }
}

/// Screenshots with ImageRenderer: always checks that rendering works; writes PNGs only when COUNTERPHASE_SNAPSHOTS
/// names a folder.
@MainActor @Suite struct PeekSnapshotTests {
    func write(_ name: String, _ view: some View, width: CGFloat, height: CGFloat, scheme: ColorScheme) throws {
        let content = view.counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("peek-\(name).png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func twoLineRowsAndAPeek(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        let actions = PreviewMailActions()
        let m = MailViewModel(items: PeekTests.items, actions: actions, clock: MailFixtures.clock)
        m.summarising = [3]
        let shell = ShellModel(tab: .mail, sideOpen: false, mail: m, brief: BriefFixtures.model(mailActions: actions))
        try write("rows-\(s)", ShellView(model: shell), width: 1320, height: 900, scheme: scheme)
        m.select(m.rows.first(where: \.isPeekable)!.id)
        m.togglePeek()
        try write("open-\(s)", ShellView(model: shell), width: 1320, height: 900, scheme: scheme)
    }
}
