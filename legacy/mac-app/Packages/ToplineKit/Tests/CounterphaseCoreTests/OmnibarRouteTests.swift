// Table-driven tests for the Omnibar's model-first lane rule (CounterphaseCore/Ask/OmnibarRoute.swift).
// Synthetic names only (Ada, Priya, Sam, Acme).

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct OmnibarRouteTests {
    @Test(arguments: [
        "",
        "   \n  ",
        "invoice",
        "lisbon",
        "please?",
        "can you?",
        "from:sam is:held",
        "in:archive invoice",
        "has:attachment boiler",
        "before:2026-12-09 from:ada",
        "when is my flight to Lisbon?",
        "what newsletters came in today?",
        "what's on Thursday and Friday?",
        "who wrote about the plumber",
        "where is the Acme receipt",
        "why did Sam cancel Friday",
        "how many emails from Priya",
        "which train did Ada book",
        "is the plumber coming tomorrow",
        "are there any receipts from Acme",
        "do we have a meeting on Friday",
        "does Priya need a reply",
        "did Sam send the invoice",
        "have I got anything from Ada",
        "has Acme replied yet",
        "any updates from the plumber",
        "summarise today's mail",
        "summarize the Ada thread",
        "explain the boiler quote",
        "tell me what Sam said",
        "show me tomorrow's meetings",
        "find me the Lisbon confirmation",
        "compare Ada and Sam's quotes",
        "can I cancel my booking?",
        "should I reply to Priya",
        "can you tell me when my flight is?",
        "could you summarise today's mail?",
        "please explain the invoice",
        "would Friday work?",
        "will it rain tomorrow",
    ])
    func questionsSearchesAndSingleWordsGoDirectlyToAsk(_ text: String) {
        #expect(OmnibarRoute.lane(text, local: false) == .askDirectly, "\(text)")
        #expect(OmnibarRoute.lane(text, local: true) == .askDirectly, "\(text) (local)")
    }

    @Test(arguments: [
        "arc the last email",
        "archive today's Ada newsletter",
        "can you arc the last email?",
        "could you please archive this email?",
        "please file Ada's thing away",
        "i need to track the plumber email",
        "i want to save this to reading list",
        "will you archive my last three from Acme?",
        "del the last email",
        "dentist Thursday at 3",
        "call Ada tmr at 9 am then work on the Acme site at 10 am and publish the beta in the af",
        "archive my last 100 emails",
        "track the plumber email and call Sam at 4",
        "write to Priya about the invoice",
        "archive this email",
        "lisbon flight delay",
    ])
    func threePlusWordRequestsAndShorthandGoModelFirstOnHostedAndLocal(_ text: String) {
        #expect(OmnibarRoute.lane(text, local: false) == .modelFirst, "\(text) (hosted)")
        #expect(OmnibarRoute.lane(text, local: true) == .modelFirst, "\(text) (local)")
    }

    @Test(arguments: [
        "archive this",
        "arc it",
        "lisbon flight",
        "acme invoice",
        "call Ada",
    ])
    func twoWordInputsGoModelFirstHostedButSkipRouterOnDevice(_ text: String) {
        #expect(OmnibarRoute.lane(text, local: false) == .modelFirst, "\(text) (hosted)")
        #expect(OmnibarRoute.lane(text, local: true) == .askDirectly, "\(text) (local 3-word floor)")
    }

    @Test func appleIntelligenceAlwaysUsesLocalReadersOnly() {
        #expect(OmnibarRoute.lane("arc the last email", local: true, appleOnDevice: true) == .askDirectly)
        #expect(OmnibarRoute.lane("archive today's Ada newsletter", local: false, appleOnDevice: true) == .askDirectly)
        #expect(OmnibarRoute.lane("call Ada tmr at 9 then work on the Acme site at 10", local: true, appleOnDevice: true) == .askDirectly)
    }
}
