// "Where Counterphase keeps files" (3 December 2026): its three options, and the sheet's answer, awaited rather than
// run in a nested modal loop, which kept SwiftUI from running the sheet's buttons. The caller resumes exactly once,
// whether the reader chooses, cancels, presses Esc or the window closes. Synthetic data only; nothing touches disk.

import Foundation
import Testing
@testable import CounterphaseUI
#if os(macOS)
import AppKit
#endif

@MainActor
struct FolderSetupTests {
    @Test func eachOptionRunsItsOwnChoice() {
        let options = FolderChoices.options
        #expect(options.map(\.choice) == FolderSetupChoice.allCases)
        let byTitle = Dictionary(uniqueKeysWithValues: options.map { ($0.title, $0.choice) })
        #expect(byTitle["Use ~/Documents/Counterphase"] == .useDefault)
        #expect(byTitle["Choose another…"] == .chooseAnother)
        #expect(byTitle["Use an Obsidian vault…"] == .obsidian)
        #expect(options.filter { $0.badge != nil }.map(\.choice) == [.useDefault])
    }

    @Test func theReplyResumesOnceWithTheFirstAnswer() async {
        let reply = FolderSetupReply()
        var later: [Bool] = []
        let choice = await reply.wait {
            Task { @MainActor in
                later.append(reply.finish(.chooseAnother))
                later.append(reply.finish(nil))            // Cancel after choosing
                later.append(reply.finish(.useDefault))
            }
        }
        #expect(choice == .chooseAnother)
        #expect(later == [true, false, false])
    }

    @Test func cancellingResumesWithNil() async {
        let reply = FolderSetupReply()
        let choice = await reply.wait { Task { @MainActor in reply.finish(nil) } }
        #expect(choice == nil)
        #expect(!reply.finish(.obsidian))
    }

    @Test func anAnswerDuringPresentationIsKept() async {
        let reply = FolderSetupReply()
        let choice = await reply.wait { reply.finish(.obsidian) }
        #expect(choice == .obsidian)
    }

    #if os(macOS)
    @Test func choosingInTheSheetResumesOnce() async {
        let session = FolderSetupSession(reason: "Choose where hand-overs are saved.")
        let choice = await session.reply.wait {
            Task { @MainActor in
                session.finish(.useDefault)
                session.panel.cancelOperation(nil)
                session.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: session.panel))
            }
        }
        #expect(choice == .useDefault)
    }

    @Test func escCancels() async {
        let session = FolderSetupSession(reason: "")
        let choice = await session.reply.wait {
            Task { @MainActor in
                session.panel.cancelOperation(nil)
                session.finish(.obsidian)
            }
        }
        #expect(choice == nil)
    }

    @Test func closingTheWindowCancels() async {
        let session = FolderSetupSession(reason: "")
        let choice = await session.reply.wait {
            Task { @MainActor in
                session.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: session.panel))
                session.finish(.chooseAnother)
            }
        }
        #expect(choice == nil)
    }

    @Test func theSheetFitsItsContentWithOneTitle() throws {
        let session = FolderSetupSession(reason: "Choose where notes are saved before the first one.")
        let panel = session.panel
        let host = try #require(panel.contentViewController)
        let fit = host.view.fittingSize
        // A full-size content view covers the whole frame, title-bar strip included.
        let content = panel.frame
        #expect(content.width == FolderSetupSession.width)
        #expect(abs(content.height - fit.height) <= 1, "the panel is as tall as its content: nothing clipped, no empty band")
        #expect(panel.titleVisibility == .hidden && panel.titlebarAppearsTransparent, "the sheet's own header is the only title")
        #expect(panel.canBecomeKey)
    }
    #endif

    @Test func theFirstSaveAwaitsTheSheetAndCancelSavesNothing() async {
        final class Box { var s = KnowledgeSettings(); var asked = 0; var answer: FolderSetupChoice? }
        let box = Box()
        let files = FakeFiles()
        let platform = KnowledgePlatform(
            copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in false }, openApp: { _ in false },
            reveal: { _ in }, hasApp: { _ in false },
            setUpFolders: { _ in
                box.asked += 1
                await Task.yield()                          // a real sheet suspends until the reader answers
                return box.answer
            },
            bookmark: { _ in nil })
        let folders = KnowledgeFolders(load: { box.s }, save: { box.s = $0 }, platform: platform, writer: files,
                                       home: URL(fileURLWithPath: "/Users/tester", isDirectory: true), resolve: { _ in nil })

        let cancelled = await folders.write("Note", named: "Note.md", role: .knowledge, ask: true, reason: "")
        #expect(cancelled == .failure(.noFolder) && files.written.isEmpty && box.asked == 1)

        box.answer = .useDefault
        let written = await folders.write("Note", named: "Note.md", role: .knowledge, ask: true, reason: "")
        #expect(box.asked == 2)
        #expect((try? written.get())?.path == "/Users/tester/Documents/Counterphase/Knowledge/Note.md")

        _ = await folders.write("Again", named: "Again.md", role: .knowledge, ask: true, reason: "")
        #expect(box.asked == 2, "once set up, it never asks again")
    }
}
