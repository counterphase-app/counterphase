import Foundation
import Testing
import ToplineSecrets

@Suite struct KeychainStoreTests {
    @Test func setGetUpdateDelete() throws {
        let store = KeychainStore(service: "app.topline.tests.\(UUID().uuidString)")
        let account = SecretAccount.apiKey(provider: "test")
        defer { try? store.delete(account) }

        #expect(try store.get(account) == nil)
        try store.set("first-value", for: account)
        #expect(try store.get(account) == "first-value")
        try store.set("second-value", for: account)
        #expect(try store.get(account) == "second-value")
        try store.delete(account)
        #expect(try store.get(account) == nil)
        try store.delete(account) // deleting a missing item is not an error
    }
}
