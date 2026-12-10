// Settings → Privacy and data → "Everywhere Counterphase connects": every network destination the app can reach, whether
// it is an official interface or an unofficial reader, what goes there, and the attribution its terms ask for. A
// fixed list, so it shows places that are not in use yet; the lines above it show what is in use now.

import Foundation

public struct NetworkDestination: Sendable, Hashable, Identifiable {
    public enum Status: String, Sendable, Hashable {
        /// A documented API, feed or protocol the service offers for this use.
        case official
        /// Read without an API or agreement (a public web page or RSS the service does not offer for apps).
        case unofficial
        /// Nothing leaves this Mac.
        case local

        public var label: String {
            switch self {
            case .official: "Official"
            case .unofficial: "Unofficial"
            case .local: "This Mac"
            }
        }
    }

    public var name: String
    public var hosts: String
    public var what: String
    public var status: Status
    /// The credit or terms note the service asks for, when it asks for one.
    public var attribution: String?
    /// Off until the reader switches it on (shown as "Opt-in" under the status).
    public var optIn: Bool
    public var id: String { name }

    public init(_ name: String, hosts: String, what: String, status: Status, attribution: String? = nil, optIn: Bool = false) {
        self.name = name; self.hosts = hosts; self.what = what; self.status = status; self.attribution = attribution; self.optIn = optIn
    }
}

public enum NetworkDestinations {
    public static let all: [NetworkDestination] = [
        NetworkDestination("Your mail", hosts: "imap.mail.me.com, imap.gmail.com or your provider's servers",
                           what: "IMAP and SMTP with your app password or sign-in: reads mail, makes the changes you click, saves drafts and sends the messages you send, with their attachments.", status: .official),
        NetworkDestination("Hosted models", hosts: "api.anthropic.com, api.openai.com, generativelanguage.googleapis.com, openrouter.ai, api.x.ai, api.typesafe.ai",
                           what: "Only with your consent for that exact address, over HTTPS, never redirected elsewhere: the item's text for summaries, drafts and labels.",
                           status: .official),
        NetworkDestination("Models on this Mac", hosts: "127.0.0.1, localhost",
                           what: "Your own llama.cpp, Ollama or LM Studio. Finding them asks only for the model list.", status: .local),
        NetworkDestination("Voice dictation on this Mac", hosts: "127.0.0.1, localhost",
                           what: "Only if you choose a local speech server for dictation: the recording you just made, sent to your own server. Apple Speech and Parakeet inside Counterphase send no audio anywhere.", status: .local),
        NetworkDestination("Speech model download", hosts: "huggingface.co (and its file storage)",
                           what: "Only if you click Download for Parakeet in Voice dictation: the model's files, once, pinned to one revision and checked by SHA-256. Nothing about you is sent.",
                           status: .official, attribution: "Model files from huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml (NVIDIA Parakeet TDT 0.6B v3, CC BY 4.0)."),
        NetworkDestination("Sorting model download", hosts: "huggingface.co (and its file storage)",
                           what: "The GLiNER weights, once, pinned to one revision and checked by SHA-256. Nothing about you is sent.",
                           status: .official, attribution: "Model files from huggingface.co/souuzaa/GLiNER2.5-Decide-4bit, under the licence on its page."),
        NetworkDestination("Weather", hosts: "api.open-meteo.com, geocoding-api.open-meteo.com",
                           what: "Your town or rounded location, for the forecast on the Brief. For Agenda's days, also the names of towns your calendar takes you to (a flight, a train, a hotel or an event elsewhere) and their rounded locations; never the event itself. A few times a day at most.",
                           status: .official, attribution: "Weather data by Open-Meteo.com (CC BY 4.0), credited on the Brief and in Agenda's hover text."),
        NetworkDestination("Public holidays", hosts: "date.nager.at",
                           what: "The country code and the year of each region you chose in Settings → Brief & Agenda, about once a month; nothing about you. Festivals, occasions and clock changes are worked out on this Mac.",
                           status: .official, attribution: "Public holidays from Nager.Date (MIT licence)."),
        NetworkDestination("Travel times", hosts: "Apple Maps",
                           what: "Only if you switch travel times on: this Mac's location and the event's address.", status: .official),
        NetworkDestination("Feeds you add", hosts: "each site you allowed",
                           what: "RSS, Atom and JSON Feed the publisher offers; only the feed address is requested. When you read an item, the pictures it names (and those in its text) load from where the feed says, over HTTPS, without cookies.", status: .official),
        NetworkDestination("YouTube channels", hosts: "www.youtube.com/feeds",
                           what: "YouTube's own channel feeds. A pasted channel address or ID needs nothing else.", status: .official),
        NetworkDestination("YouTube videos", hosts: "i.ytimg.com; on Play also www.youtube-nocookie.com, *.googlevideo.com, yt3.ggpht.com, www.gstatic.com, jnn-pa.googleapis.com",
                           what: "Video thumbnails in Feeds. A video plays only when you press Play or Watch here: YouTube's privacy-enhanced player, nothing kept afterwards, no other site loads in it, and its links open in your browser.",
                           status: .official),
        NetworkDestination("YouTube @handle lookup", hosts: "www.youtube.com/@…",
                           what: "Reads a channel's page once to find its ID when you add an @handle. Not a YouTube API.", status: .unofficial),
        NetworkDestination("Mastodon", hosts: "each server you name",
                           what: "Profile feeds, and who you follow when you ask to import it: the public list, or with \"Sign in with Mastodon\" your account and follows, read only. Signing in registers Counterphase on your server; the sign-in stays in your Keychain and Sign out revokes it.",
                           status: .official),
        NetworkDestination("Bluesky", hosts: "bsky.app, public.api.bsky.app",
                           what: "Profile feeds, and the public following list for the handle you type. No sign-in.", status: .official),
        NetworkDestination("Grok research", hosts: "api.x.ai/v1/responses",
                           what: "Only with your xAI key and your OK: each research topic's text, the X accounts you name, your favourite people's @handles and a date range. xAI searches X (and the web when you ask) and bills your key. Each request asks xAI not to keep the answer (store: false).",
                           status: .official, attribution: "Summaries and post text written by Grok (xAI) from public X posts and web pages, in Grok's own words (hover a post to see it said); only posts xAI cites are kept, each linking to x.com."),
        NetworkDestination("Show the post here", hosts: "publish.twitter.com/oembed",
                           what: "Only when you click it on an X post: the post's address, to X's official embed service (X for Websites, no key), which returns the exact text. X's script is never loaded; no cookies, nothing kept.",
                           status: .official, attribution: "Post text from X, shown with its author and date and a link to x.com."),
        NetworkDestination("X profile pictures", hosts: "unavatar.io",
                           what: "Off unless you switch on \"Show profile pictures for X favourites\" in Settings → Feeds & Podcasts → X (via Grok): the @handle of an X post's author, to a public avatar service. No cookies; images only, 512 KB each, kept on this Mac for 30 days and deleted when you switch it off.",
                           status: .unofficial, optIn: true),
        NetworkDestination("Podcast directory", hosts: "itunes.apple.com",
                           what: "When you search for a show by name, paste a podcast app's link, or import shows that arrive without a feed (Spotify, pasted names): the words or the show's id, to Apple's public directory (no key). Imports wait a few seconds between requests.",
                           status: .official),
        NetworkDestination("Spotify show names", hosts: "open.spotify.com/oembed",
                           what: "Only when you paste a Spotify show link into Import podcasts: the link, to Spotify's public embed service (no key, no sign-in), for the show's name. The name is then matched to a public feed.",
                           status: .official),
        NetworkDestination("Readwise Reader", hosts: "readwise.io",
                           what: "Only if you connect it in Settings → Accounts, with your own token from the Keychain: reads what is in Reader's Later, sends the address and title of pages you save with Q, and archives items you mark Done. Mail is never sent.",
                           status: .official),
        NetworkDestination("Hacker News", hosts: "hacker-news.firebaseio.com", what: "Front page stories from the official API.", status: .official),
        NetworkDestination("Google Alerts", hosts: "www.google.com/alerts/feeds", what: "Alert feeds you created and pasted.", status: .official),
        NetworkDestination("Topics", hosts: "news.google.com, www.bing.com",
                           what: "Public news search RSS for the topics you follow. No API agreement.", status: .unofficial,
                           attribution: "Headlines belong to their publishers; each item links to the source."),
        NetworkDestination("Telegram channels", hosts: "t.me/s/…",
                           what: "The public web preview of channels you add. Unofficial reader, personal use. Telegram's terms restrict scraping and AI use: no AI summaries or hand-over unless you allow them.",
                           status: .unofficial),
        // "Telegram messages" is not listed (7 December 2026): this build has no Telegram library
        // (UnavailableTelegramClient), so it never connects to Telegram's servers. List it again when it can.
        NetworkDestination("Images in mail", hosts: "the sender's image servers",
                           what: "When a mail opens, in the reader and Focus (Settings → Mail → Remote images can ask first instead). HTTPS only, no cookies or referrer, images only, 10 MB each; tracking pixels are left out.",
                           status: .official),
    ]
}
