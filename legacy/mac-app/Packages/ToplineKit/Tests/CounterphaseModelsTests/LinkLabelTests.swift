// Mail polish: a link pill names a verb and the registrable domain, never a URL, path or token.
// Every address here is invented.

import Testing
import Foundation
@testable import CounterphaseModels

@Suite struct LinkLabelTests {
    @Test func anchorsThatAreAddressesOrTokensFallBackToOpenLink() {
        #expect(PlatformPointers.anchorLabel("https://tracker.harbourline.example.org/BHTQx9Z2/aa") == "Open link")
        #expect(PlatformPointers.anchorLabel("Https:// tracker.example.co.uk/ BHTQ") == "Open link")
        #expect(PlatformPointers.anchorLabel("www.example.com") == "Open link")
        #expect(PlatformPointers.anchorLabel("portal.example.co.uk") == "Open link")
        #expect(PlatformPointers.anchorLabel("a8F3kQ9zP") == "Open link")
        #expect(PlatformPointers.anchorLabel("") == "Open link")
        #expect(PlatformPointers.anchorLabel("→") == "Open link")
    }

    @Test func plainWordsBecomeASentenceCaseVerb() {
        #expect(PlatformPointers.anchorLabel("view your case") == "View your case")
        #expect(PlatformPointers.anchorLabel("Log in to your account now") == "Log in to")
        #expect(PlatformPointers.anchorLabel("  Open portal: ") == "Open portal")
    }

    @Test func thePillShowsTheRegistrableDomainOnce() {
        let url = URL(string: "https://tracker.harbourline-portal.co.uk/BHTQx9Z2")!
        let a = SmartAction(.openLink(url), title: "View case", destination: "tracker.harbourline-portal.co.uk")
        #expect(a.pillDomain == "harbourline-portal.co.uk")
        let root = SmartAction(.openLink(url), title: "Open harbourline-portal.co.uk", destination: "harbourline-portal.co.uk")
        #expect(root.pillDomain == nil, "the title already names it")
        #expect(SmartAction(.copyLink(url), title: "Copy link").pillDomain == nil)
    }

    @Test func aBareURLLineNeverBecomesTheLabel() {
        // The words before a bare URL stand in for its anchor; when they are another URL the label falls back.
        let text = "Your case has an update. https://tracker.harbourline.example.org/a https://tracker.harbourline.example.org/BHTQx9Z2abc"
        let set = LinkExtractor.links(html: nil, text: text, senderAddress: "cases@harbourline.example.org")
        for c in set.candidates + set.tracked {
            let label = PlatformPointers.anchorLabel(c.anchor)
            #expect(!label.lowercased().contains("http") && !label.contains("/") && !label.contains("."), "\(label)")
        }
    }
}
