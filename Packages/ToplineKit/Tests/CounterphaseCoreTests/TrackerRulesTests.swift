// The Tracking panel's accuracy rules on top of the prototype's tracker parse (docs/briefs/counterphase-side-panel.md).
// Synthetic mail only (example.* domains).

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct TrackerRulesTests {
    let tz = TimeZone(identifier: "Europe/London")!
    /// Tue 1 Dec 2026, 10:30 London.
    let now: Timestamp = 1_796_121_000

    func mail(_ subject: String, _ snippet: String, from: String = "Home Goods", addr: String = "orders@homegoods.example.com",
              category: String? = "receipt", text: String? = nil, link: String? = nil, markup: ParcelMarkup? = nil, id: Int64 = 1) -> TrackerMail {
        TrackerMail(id: id, fromName: from, fromAddr: addr, subject: subject, snippet: snippet, ts: now - 3600, text: text,
                    category: category, trackLink: link, markup: markup)
    }

    func parse(_ m: TrackerMail) -> Tracker? { Trackers.parse(m, text: m.text ?? "", timeZone: tz) }

    // MARK: Progress bars

    @Test func anOrderProgressBarIsNotNewsOfDelivery() {
        let ordered = mail("Ordered: 'Extension Lead 4 Way...'", "Your Orders Your Account Buy Again Thanks for your order! Ordered "
                           + "Dispatched Out for delivery Delivered Arriving tomorrow Order # HG-20417", from: "Home Goods",
                           addr: "auto-confirm@homegoods.example.com", category: "delivery")
        #expect(parse(ordered)?.rank == 2)
        let delivered = mail("Delivered: your package", "Your package was delivered to the front door. Track package",
                             category: "delivery", link: "https://homegoods.example.com/track")
        #expect(parse(delivered)?.rank == 5)
        let shipped = mail("Order HG-20417", "Ordered · Dispatched · Out for delivery · Delivered. Your parcel has shipped with DPD.",
                           category: "delivery")
        #expect(parse(shipped)?.rank == 3)
    }

    // MARK: Bills

    @Test func frenchSpanishAndGermanInvoicesNeverBecomeTrackers() {
        let bills = [
            mail("Votre facture F-2026-118", "Votre commande a été expédiée. Votre facture est jointe.", from: "Maison Lumière",
                 addr: "factures@shop.example.com"),
            mail("Su factura de diciembre", "Su pedido está en camino. Adjuntamos la factura.", from: "Tienda Sol", addr: "facturas@shop.example.org"),
            mail("Ihre Rechnung zur Bestellung 4471", "Ihre Bestellung wurde versandt.", from: "Haus Waren", addr: "rechnung@shop.example.net"),
            mail("La tua fattura", "Il tuo ordine è stato spedito.", from: "Negozio", addr: "fatture@shop.example.org"),
            mail("Your statement is ready", "Your order has shipped and your statement is attached.", category: "delivery"),
            mail("Payment due on your order", "Your order has been dispatched.", category: "delivery"),
        ]
        for b in bills {
            #expect(Trackers.observe(b, timeZone: tz) != nil, "the prototype read it as a tracker: \(b.subject!)")
            #expect(parse(b) == nil, "a bill, never a tracker: \(b.subject!)")
        }
    }

    @Test func billWordsInTheSubjectWithASecondSignalWaitForTheModel() {
        let t = parse(mail("Invoice and dispatch note", "Your order has shipped with DPD.", category: "delivery"))
        #expect(t?.check == .bill && t?.status == "Shipped")
        // a dispatch mail that only mentions the invoice in its text is sure
        let sure = parse(mail("Your order has shipped", "On its way with DPD. Your invoice is attached.", category: "delivery"))
        #expect(sure?.check == nil && sure?.status == "Shipped")
    }

    // MARK: Evidence

    @Test func aReceiptStopsAtOrderedWithoutASecondSignal() {
        let t = parse(mail("Your order has shipped", "Thanks for shopping with us. It is on its way.", category: "receipt"))
        #expect(t?.status == "Ordered" && t?.rank == 2 && t?.check == nil)
        #expect(t?.stageTimes == [2: now - 3600])
    }

    @Test func eachEvidenceSignalPromotes() {
        let subject = "Your order has shipped", plain = "Thanks for shopping with us. It is on its way."
        let cases: [(String, TrackerMail, Trackers.Evidence)] = [
            ("carrier", mail(subject, plain + " It travels with Royal Mail."), .carrier),
            ("track link", mail(subject, plain, link: "https://homegoods.example.com/track/HG-1"), .trackLink),
            ("UPS number", mail(subject, plain + " Tracking 1Z999AA10123456784."), .trackingNumber),
            ("S10 number", mail(subject, plain + " Ref RB123456785GB."), .trackingNumber),
            ("labelled number", mail(subject, plain + " Tracking number: HG88812345."), .trackingNumber),
            ("markup", mail(subject, plain, markup: ParcelMarkup(item: "Blue wool jumper")), .markup),
            ("delivery and a parcel", mail(subject, "Your parcel is on its way.", category: "delivery"), .parcelWord),
        ]
        for (name, m, signal) in cases {
            let body = (m.subject ?? "") + "\n" + (m.snippet ?? "")
            #expect(Trackers.evidence(m, body: body, carrier: Trackers.carrier(fromName: m.fromName, fromAddr: m.fromAddr, text: body))
                .contains(signal), "\(name)")
            let t = parse(m)
            #expect(t?.status == "Shipped" && t?.rank == 3 && t?.check == nil, "\(name)")
        }
        // not signals: a plain http link, a parcel word in a receipt, a delivery mail with no parcel word
        #expect(parse(mail(subject, plain, link: "http://homegoods.example.com/track"))?.status == "Ordered")
        #expect(parse(mail(subject, "Your parcel is on its way.", category: "receipt"))?.status == "Ordered")
        let unsure = parse(mail(subject, plain, category: "delivery"))
        #expect(unsure?.status == "Shipped" && unsure?.check == .evidence)
        #expect(parse(mail(subject, plain, category: nil))?.check == .evidence)
    }

    @Test func deliveredAndOutForDeliveryNeedASignalToo() {
        #expect(parse(mail("Your order was delivered", "Enjoy!", category: "receipt"))?.status == "Ordered")
        #expect(parse(mail("Out for delivery", "Arriving today.", category: "delivery"))?.check == .evidence)
        #expect(parse(mail("Out for delivery", "Your parcel arrives today.", category: "delivery"))?.check == nil)
        // returns are not shipments: no second signal needed
        #expect(parse(mail("Your return label", "Print the label for order 99-RET1.", category: "receipt"))?.status == "Return in progress")
    }

    @Test func trackLinkBecomesTheCardsTrackURL() {
        #expect(parse(mail("Your order has shipped", "On its way.", link: "https://homegoods.example.com/track/HG-1"))?.trackURL
            == "https://homegoods.example.com/track/HG-1")
    }

    // MARK: Names

    @Test func carrierDedupe() {
        let amazon = parse(mail("Your Amazon.co.uk order has been dispatched", "Carrier: Amazon. Track your package.", from: "Amazon.co.uk",
                                addr: "ship-confirm@shop.example.com", category: "delivery"))
        #expect(amazon?.merchant == "Amazon.co.uk" && amazon?.carrier == "" && amazon?.status == "Shipped")
        let royal = parse(mail("Your item has been dispatched", "Arrives Saturday.", from: "Royal Mail", addr: "no-reply@royalmail.example.com",
                               category: "delivery"))
        #expect(royal?.carrier == "" && royal?.status == "Shipped", "a known carrier still counts as the second signal")
        let other = parse(mail("Your order has shipped", "With DPD.", category: "delivery"))
        #expect(other?.carrier == "DPD")
        #expect(Trackers.sameName("Amazon", "Amazon.co.uk") && Trackers.sameName("amazon.co.uk", "AMAZON"))
        #expect(!Trackers.sameName("Home Goods", "DPD") && !Trackers.sameName("", "DPD"))
    }

    // MARK: Markup

    static let jsonLD = """
        <html><head><script type="application/ld+json">
        {"@context": "http://schema.org", "@type": "ParcelDelivery",
         "deliveryAddress": {"@type": "PostalAddress", "streetAddress": "1 Moon Mallow Avenue"},
         "expectedArrivalUntil": "2026-12-04T18:00:00+00:00",
         "carrier": {"@type": "Organization", "name": "Parcel Express"},
         "itemShipped": {"@type": "Product", "name": "Blue wool jumper"},
         "trackingNumber": "PX123456789", "trackingUrl": "https://parcelexpress.example.com/t/PX123456789",
         "partOfOrder": {"@type": "Order", "orderNumber": "HG-20417", "merchant": {"@type": "Organization", "name": "Home Goods"},
                         "orderStatus": "http://schema.org/OrderInTransit"}}
        </script></head><body><p>Your order is on its way.</p></body></html>
        """

    @Test func jsonLDParcelDelivery() throws {
        let m = try #require(ParcelMarkup.parse(html: Self.jsonLD))
        #expect(m.item == "Blue wool jumper" && m.expectedUntil == "2026-12-04" && m.carrier == "Parcel Express")
        #expect(m.trackingURL == "https://parcelexpress.example.com/t/PX123456789" && m.trackingNumber == "PX123456789")
        #expect(m.orderNumber == "HG-20417" && m.merchant == "Home Goods" && m.status == "OrderInTransit")
        #expect(m.stage! == (3, "Shipped"))

        // in a @graph, in an array, with comment guards
        let graph = #"<script type='application/ld+json'><!--{"@graph": [{"@type": "WebPage"}, {"@type": ["ParcelDelivery"], "itemShipped": [{"name": "Garden hose"}]}]}--></script>"#
        #expect(ParcelMarkup.parse(html: graph)?.item == "Garden hose")
        #expect(ParcelMarkup.parse(html: #"<script type="application/ld+json">[{"@type": "Order"}]</script>"#) == nil)
        #expect(ParcelMarkup.parse(html: #"<script type="application/ld+json">{not json</script>"#) == nil)
        #expect(ParcelMarkup.parse(html: "<p>No markup</p>") == nil)

        // the tracker takes the item, the date, the link and the order from the markup
        let t = try #require(parse(mail("Your order is on its way", "See you soon.", markup: m)))
        #expect(t.item == "Blue wool jumper" && t.title == "Blue wool jumper" && t.eta == "2026-12-04")
        #expect(t.trackURL == "https://parcelexpress.example.com/t/PX123456789" && t.order == "HG-20417" && t.carrier == "Parcel Express")
        // markup with no stage word in the text still makes a tracker
        let quiet = try #require(parse(mail("A note from Home Goods", "Thanks!", markup: m)))
        #expect(quiet.status == "Shipped" && quiet.item == "Blue wool jumper")
    }

    // MARK: Referee and item names

    @Test func refereeReadsTheTrackerQuestionOnly() {
        let set = Trackers.refereeQuestions
        #expect(set.questions == ["tracker": ["parcel", "bill", "booking", "subscription", "other"]])
        func c(_ answers: [String: [String: Double]]) -> Classification {
            Classification(classifier: ClassifierID("fake"), questionSet: set.version, modelRevision: "1", answers: answers, latencyMs: 1)
        }
        #expect(Trackers.verdict(c(["tracker": ["parcel": 0.9, "bill": 0.1]])) == .parcel)
        #expect(Trackers.verdict(c(["tracker": ["bill": 0.8, "parcel": 0.2]])) == .bill)
        #expect(Trackers.verdict(c(["tracker": ["parcel": 0.4, "bill": 0.3, "other": 0.3]])) == nil, "not sure enough")
        #expect(Trackers.verdict(c([:])) == nil)
        let input = Trackers.refereeInput(mail("Your order has shipped", "On its way.", text: String(repeating: "x", count: 2000)))
        #expect(input.text.count == 700 && input.from == "Home Goods <orders@homegoods.example.com>")
    }

    @Test func itemNameGuard() {
        let text = "Your Blue wool jumper (size M) has shipped. Order HG-20417. iPhone 15 case also on its way."
        #expect(Trackers.checkedItemName("Blue wool jumper", mail: text) == "Blue wool jumper")
        #expect(Trackers.checkedItemName("\"Blue wool jumper.\"", mail: text) == "Blue wool jumper")
        #expect(Trackers.checkedItemName("iPhone 15 case", mail: text) == "iPhone 15 case")
        #expect(Trackers.checkedItemName("Red silk scarf", mail: text) == nil, "words not in the mail")
        #expect(Trackers.checkedItemName("iPhone 16 case", mail: text) == nil, "a number not in the mail")
        #expect(Trackers.checkedItemName("Blue wool jumper size M order", mail: text) == nil, "more than five words")
        #expect(Trackers.checkedItemName("none", mail: text) == nil)
        #expect(Trackers.checkedItemName("", mail: text) == nil)
        #expect(Trackers.NamePrompt.system.contains(PlainStyle.rules))
    }

    // MARK: Collect

    @Test func collectKeepsAStageTimeAndASureMailSettlesTheTracker() {
        let ordered = TrackerMail(id: 1, fromName: "Home Goods", fromAddr: "orders@homegoods.example.com", subject: "Order HG-20417 confirmed",
                                  snippet: "Thank you for your order HG-20417.", ts: now - 3 * 86400, category: "receipt")
        let shipped = TrackerMail(id: 2, fromName: "Home Goods", fromAddr: "orders@homegoods.example.com", subject: "Order HG-20417 has shipped",
                                  snippet: "Your parcel is on its way with DPD.", ts: now - 86400, category: "delivery")
        let t = Trackers.collect([ordered, shipped], now: now, timeZone: tz)
        #expect(t.count == 1)
        #expect(t[0].status == "Shipped" && t[0].stageTimes == [2: now - 3 * 86400, 3: now - 86400] && t[0].check == nil && t[0].msgId == 2)
        #expect(t[0].sender == "homegoods.example.com")
    }
}
