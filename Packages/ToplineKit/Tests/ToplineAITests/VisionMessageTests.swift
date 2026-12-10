// Vision input (Screenshot to Agenda, 0.1.2): an image on a message becomes the provider's own content blocks; a
// message without one stays a plain string, so every existing request is unchanged.

import Foundation
import Testing
import ToplineCore
@testable import ToplineAI

@Suite struct VisionMessageTests {
    let image = ImageAttachment(mediaType: "image/jpeg", data: Data([0xFF, 0xD8, 0xFF]))

    @Test func anthropicSendsImageBlocksBeforeTheText() throws {
        let plain = AnthropicProvider.message(ChatMessage(.user, "hi"))
        #expect(plain["content"] as? String == "hi")
        let m = AnthropicProvider.message(ChatMessage(.user, "read this", images: [image]))
        let blocks = try #require(m["content"] as? [[String: Any]])
        #expect(blocks.count == 2)
        #expect(blocks[0]["type"] as? String == "image")
        let source = try #require(blocks[0]["source"] as? [String: Any])
        #expect(source["type"] as? String == "base64" && source["media_type"] as? String == "image/jpeg")
        #expect(source["data"] as? String == Data([0xFF, 0xD8, 0xFF]).base64EncodedString())
        #expect(blocks[1]["text"] as? String == "read this")
    }

    @Test func openAICompatibleSendsDataURLParts() throws {
        let plain = OpenAICompatibleProvider.message(ChatMessage(.user, "hi"))
        #expect(plain["content"] as? String == "hi")
        let m = OpenAICompatibleProvider.message(ChatMessage(.user, "read this", images: [image]))
        let parts = try #require(m["content"] as? [[String: Any]])
        #expect(parts[0]["type"] as? String == "text")
        let url = (parts[1]["image_url"] as? [String: Any])?["url"] as? String
        #expect(url == "data:image/jpeg;base64," + Data([0xFF, 0xD8, 0xFF]).base64EncodedString())
    }

    @Test func messagesWithoutImagesEncodeAsBefore() throws {
        let data = try JSONEncoder().encode(ChatMessage(.user, "hi"))
        #expect(String(decoding: data, as: UTF8.self).contains("images") == false)
        let old = try JSONDecoder().decode(ChatMessage.self, from: Data(#"{"role":"user","text":"hi"}"#.utf8))
        #expect(old.images.isEmpty)
    }
}
