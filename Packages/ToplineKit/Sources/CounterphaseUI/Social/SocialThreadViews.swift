// The Feeds reader's "Thread & replies" for a Mastodon or Bluesky post (9 December 2026): on demand with "Load thread
// & replies", or at once when signed in to that network. Parents first ("In reply to"), then the replies, indented by
// who they answer, in calm cards. Signed in (Mastodon with "Allow replying"), each post offers Reply: a composer with a
// character count that posts only on Send. See SocialThreads.swift for the requests.

import SwiftUI

struct SocialThreadSection: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openSettingsPane) private var openSettingsPane
    var item: SocialItem
    var model: SocialModel

    enum Load: Equatable { case idle, loading, loaded(SocialThread), failed(String) }

    @State private var load = Load.idle
    @State private var access = SocialReplyAccess.signedOut
    @State private var replyingTo: SocialPost?
    @State private var draft = ""
    /// The open draft's retry identity: every Send of it reuses the same idempotency key and Bluesky record key.
    @State private var replyKey: SocialReplyKey?
    @State private var sending = false
    @State private var problem: String?
    @State private var sent: String?

    var ref: SocialPostRef? { item.kind == .post ? SocialPostRef.parse(item.link) : nil }

    var body: some View {
        if let client = model.threads, let ref {
            VStack(alignment: .leading, spacing: 10) {
                Rectangle().fill(p.line).frame(height: 1).padding(.bottom, 6)
                HStack(spacing: 8) {
                    Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                    Text("Thread & replies").font(APType.groupLabel).foregroundStyle(p.ink)
                    if case .loaded(let t) = load, !t.replies.isEmpty {
                        Text("\(t.replies.count)").font(APType.meta).foregroundStyle(p.faint)
                    }
                    Spacer(minLength: 8)
                    switch load {
                    case .idle, .failed:
                        PillButton("Load thread & replies", symbol: "arrow.down.circle", compact: true,
                                   help: hostHelp(ref)) { Task { await fetch(client, ref) } }
                    case .loading:
                        WorkingDots(tint: p.world)
                    case .loaded(let t):
                        if access != .signedOut, replyingTo?.id != t.focus.id {
                            PillButton("Reply", symbol: "arrowshape.turn.up.left", primary: p.world, compact: true,
                                       help: "Write a reply to this post. Nothing is posted until you press Send.") { startReply(t.focus, thread: t) }
                        }
                    }
                }
                if case .failed(let why) = load {
                    Text(why).font(APType.meta).foregroundStyle(p.overdue)
                }
                if let sent { Text(sent).font(APType.meta).foregroundStyle(ChipHue.green.color(p)) }
                if case .loaded(let t) = load {
                    if replyingTo?.id == t.focus.id { composer(client, thread: t) }
                    if !t.ancestors.isEmpty {
                        Text("In reply to").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint).padding(.top, 2)
                        ForEach(t.ancestors) { post in card(post, thread: t, client: client) }
                    }
                    if t.replies.isEmpty {
                        Text("No replies yet.").font(APType.meta).foregroundStyle(p.faint)
                    } else {
                        if !t.ancestors.isEmpty {
                            Text("Replies").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint).padding(.top, 4)
                        }
                        ForEach(t.replies) { post in
                            card(post, thread: t, client: client).padding(.leading, CGFloat(min(max(post.depth - 1, 0), 3)) * 18)
                        }
                    }
                }
            }
            .padding(.top, 8)
            .task(id: item.id) {
                access = client.access(ref.network)
                // Signed in to this network: the thread loads with the post. Otherwise it waits for the button.
                if access != .signedOut, load == .idle { await fetch(client, ref) }
            }
        }
    }

    func hostHelp(_ ref: SocialPostRef) -> String {
        switch ref {
        case .mastodon(let instance, _): "Reads this post's parents and replies from \(instance), its own server."
        case .bluesky: "Reads this post's parents and replies from Bluesky's public API (\(BlueskyAddress.apiHost))."
        }
    }

    func fetch(_ client: SocialThreadClient, _ ref: SocialPostRef) async {
        load = .loading
        do {
            load = .loaded(try await client.thread(ref))
        } catch let e as SocialThreadError {
            load = .failed(e.description)
        } catch {
            load = .failed("Could not reach the server. Try again in a moment.")
        }
    }

    func startReply(_ post: SocialPost, thread: SocialThread) {
        sent = nil
        problem = nil
        replyKey = model.threads?.newReplyKey()
        if case .needsPermission = access { replyingTo = post; draft = ""; return }
        replyingTo = post
        draft = Self.prefill(replyingTo: post, network: thread.network, me: { if case .ready(let h) = access { h } else { nil } }())
    }

    /// Mastodon replies start with the author's handle, as Mastodon's own composer does; Bluesky threads need none.
    nonisolated static func prefill(replyingTo post: SocialPost, network: SocialNetwork, me: String?) -> String {
        guard network == .mastodon, post.handle.lowercased() != me?.lowercased() else { return "" }
        return post.handle + " "
    }

    func card(_ post: SocialPost, thread: SocialThread, client: SocialThreadClient) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(post.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                Text(post.handle).font(APType.meta).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 6)
                if let d = post.date {
                    Text(FeedReading.date(d, now: model.now())).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
            }
            if !post.text.isEmpty {
                Text(post.text).font(.system(size: 13.5)).foregroundStyle(p.text).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 12) {
                if access != .signedOut, replyingTo?.id != post.id {
                    QuietButton(title: "Reply", color: p.world) { startReply(post, thread: thread) }.fixedSize()
                }
                if let url = post.url {
                    QuietButton(title: "Open") { model.openURL(url) }.fixedSize().help(url.absoluteString)
                }
                if post.replyCount > 0 {
                    Text("\(post.replyCount) \(post.replyCount == 1 ? "reply" : "replies")").font(APType.time).foregroundStyle(p.faint)
                }
                Spacer(minLength: 0)
            }
            if replyingTo?.id == post.id { composer(client, thread: thread) }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card2))
    }

    @ViewBuilder func composer(_ client: SocialThreadClient, thread: SocialThread) -> some View {
        if case .needsPermission = access {
            HStack(spacing: 10) {
                Text(SocialThreadError.needsPermission.description).font(APType.meta).foregroundStyle(p.dim)
                Spacer(minLength: 6)
                if let openSettingsPane {
                    PillButton("Open Settings", compact: true) { openSettingsPane(.social) }
                }
                PillButton("Cancel", compact: true) { replyingTo = nil }
            }
        } else if let target = replyingTo {
            let limit = thread.network.limit
            let count = draft.trimmingCharacters(in: .whitespacesAndNewlines).count
            VStack(alignment: .leading, spacing: 8) {
                ZStack(alignment: .topLeading) {
                    if draft.isEmpty {
                        Text("Reply to \(target.name)…").font(.system(size: 13.5)).foregroundStyle(p.faint).padding(.top, 8).padding(.leading, 9)
                    }
                    TextEditor(text: $draft)
                        .font(.system(size: 13.5))
                        .scrollContentBackground(.hidden)
                        .padding(4)
                        .frame(minHeight: 70, maxHeight: 160)
                        .disabled(sending)
                }
                .background(RoundedRectangle(cornerRadius: 9).fill(p.background))
                .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(p.line, lineWidth: 1))
                HStack(spacing: 8) {
                    if case .ready(let me) = access {
                        Text("As \(me)").font(APType.time).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
                    }
                    Text("\(count) / \(limit)").font(APType.time.monospacedDigit()).foregroundStyle(count > limit ? p.overdue : p.faint).fixedSize()
                    Spacer(minLength: 6)
                    if sending { WorkingDots(tint: p.world) }
                    PillButton("Cancel", compact: true) { replyingTo = nil; draft = ""; problem = nil; replyKey = nil }
                        .disabled(sending)
                    PillButton("Send", symbol: "paperplane", primary: p.world, compact: true,
                               help: "Posts this reply publicly as \(thread.network.title) shows it. It cannot be unsent from here.") {
                        Task { await send(client, to: target, in: thread) }
                    }
                    .disabled(sending || count == 0 || count > limit)
                }
                if let problem { Text(problem).font(APType.meta).foregroundStyle(p.overdue) }
            }
        }
    }

    func send(_ client: SocialThreadClient, to post: SocialPost, in thread: SocialThread) async {
        sending = true
        problem = nil
        defer { sending = false }
        let key = replyKey ?? client.newReplyKey()
        replyKey = key
        do {
            let mine = try await client.reply(draft, to: post, in: thread, key: key)
            guard case .loaded(var t) = load else { return }
            t.replies = Self.inserting(mine, after: post, in: t)
            load = .loaded(t)
            replyingTo = nil
            draft = ""
            replyKey = nil
            sent = "Replied to \(post.name)."
        } catch let e as SocialThreadError {
            problem = e.description
            if e == .needsPermission { access = .needsPermission("") }
        } catch {
            problem = Self.unsureCopy
        }
    }

    /// A Send that failed without a clear answer may still have posted; trying again is safe (the same draft key).
    nonisolated static let unsureCopy = "Your reply may not have been sent; try again."

    /// Where a new reply goes: after `parent` and everything under it (or first, for the post itself).
    nonisolated static func inserting(_ reply: SocialPost, after parent: SocialPost, in t: SocialThread) -> [SocialPost] {
        var list = t.replies
        guard let i = list.firstIndex(where: { $0.id == parent.id }) else {
            if t.focus.id == parent.id || t.ancestors.contains(where: { $0.id == parent.id }) { list.insert(reply, at: 0) } else { list.append(reply) }
            return list
        }
        var j = i + 1
        while j < list.count, list[j].depth > parent.depth { j += 1 }
        list.insert(reply, at: j)
        return list
    }
}
