// Plain shell keys (1–5, ], J/K…) must never act while text has the keyboard: "1" typed in a reply for 11am once
// switched to the Brief (owner, 2 December 2026).

import Testing
import AppKit
@testable import CounterphaseUI

@MainActor @Suite struct TypingGuardTests {
    func window(with responder: NSView) -> NSWindow {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 200), styleMask: [.titled], backing: .buffered, defer: true)
        w.contentView?.addSubview(responder)
        w.makeFirstResponder(responder)
        return w
    }

    @Test func anEditableTextViewHasTheKeyboard() {
        let tv = NSTextView(frame: NSRect(x: 0, y: 0, width: 100, height: 40))
        let w = window(with: tv)
        #expect(w.firstResponder === tv)
        #expect(TypingGuard.textHasKeyboard(w))
    }

    @Test func aReadOnlyTextViewDoesNot() {
        let tv = NSTextView(frame: NSRect(x: 0, y: 0, width: 100, height: 40))
        tv.isEditable = false
        #expect(!TypingGuard.textHasKeyboard(window(with: tv)))
    }

    @Test func aPlainViewDoesNot() {
        final class Plain: NSView { override var acceptsFirstResponder: Bool { true } }
        #expect(!TypingGuard.textHasKeyboard(window(with: Plain(frame: .zero))))
        #expect(!TypingGuard.textHasKeyboard(nil))
    }
}
