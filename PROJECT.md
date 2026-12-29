# Counterphase today

The current product is a browser interface with a local server, installed through your agent. See the [current brief and setup](README.md) and [technical guide](web/README.md). The historical Mac brief follows.

---

# Counterphase — project brief

Counterphase is a Mac app that works like noise cancellation for incoming information. It reads your mail, calendar,
reminders, feeds, podcasts and messages from your AI agents, puts what needs you at the top, holds back what can wait,
and helps you deal with things quickly using AI that can run entirely on your Mac. Version **0.1.0** is the first
public beta. (Topline was the working name; the Swift package and Xcode project still carry it.)

## Vision

A calm "top-line view of everything" for one person. You open one app in the morning and see what matters across
your mail, calendar, news, feeds and agents, with an assistant that has context on all of it.

It is **not** a super app that rebuilds Mail or a podcast app. It is a **layer above your existing apps**: it reads
your sources, tells you what matters, handles the quick jobs with AI, and hands you off to the right tool for
anything deeper. Real work is delegated to your own AI agents (Claude Code, Codex and others), and Counterphase
reports back calmly on what they did.

Principles:

- **AI does the writing; you decide.** You give a rough instruction and approve. Nothing is sent without you.
- **Calm, not noisy.** A Brief you pull up, not a stream of notifications.
- **Local-first and private.** The index lives on the Mac. Only the text needed for a task goes to the model you
  chose, under your own key; a local model or no AI at all are always options.
- **Upstream first.** Archive, read, flag, send and RSVP happen in the real service whenever its API allows.
- **One set of verbs.** Every item (a mail, a post, an episode, an event) takes the same few actions and keys.

## What 0.1.0 includes

- **Brief and Ask:** one page for today; 1-click Archive with Undo; full keyboard navigation. Ask answers from what
  your items say, shows sources, and offers Reply, New email, Add event and Add reminder (they open ready-filled and
  never run by themselves). "Remind me to…" and "lunch with Sam on Thursday at 1" open a ready-filled reminder or event.
- **Mail:** iCloud, Gmail and Outlook (IMAP and OAuth), sorted into Matters now, Worth reading and Held back on the
  Mac; drag to teach; Ask about this mail; Send & archive; one-click Unsubscribe.
- **Feeds:** RSS, newsletters, YouTube, Mastodon, Bluesky and X via Grok (your own xAI key); favourites; trending
  topics; learning within a busy source with a fold line.
- **Podcasts:** search by name or app link, show pages and back catalogue; streaming player with chapters, speeds,
  sleep timer and a mini-player; the feed's transcript on demand or opt-in on-device transcription with
  `SpeechAnalyzer`; Summarise and Ask grounded in the transcript, with clickable timestamps.
- **Read later:** articles, videos, podcasts, newsletters and mail, each with its own visual cue; highlights to
  Markdown or Obsidian.
- **Agents:** Claude Code, Codex and T3 Code sessions; personal agents (HTTP or email) as one conversation with
  tidy-up and Undo; Hand to agent, off by default.
- **Agenda:** Apple Calendar and Reminders together, plus Things and Todoist.
- **Learning:** the "What Counterphase learnt" card explains in plain words what your actions taught it.
- **Settings:** ten panes with a filter. **Side panel:** parcels, spending, focus timer, ambient sound, clocks,
  weather, markets, reading stats and a Bonsai with quiet weather.
- **Models:** Apple Intelligence, a built-in on-device model, your own local server (Ollama, LM Studio) or a cloud
  model with your key, with backups when one runs out.

## Roadmap

- **0.1.1:** signed-in sites in the article view (opt-in per site, a separate store from Safari); the iPhone
  companion as a mirror of the Mac's Brief; podcast imports from podcast apps and feed imports from Feedly (OPML
  stays the fallback); podcast follow-ups and reported bugs.
- **Later, opt-in:** Slack, Microsoft Teams, Discord and Telegram, where each service allows it: what needs you
  lifted, the rest held back, nothing posted without a confirmed action.
- **Later:** iPad; more readers (Inoreader, NewsBlur, Feedbin, Readwise Reader); an open interface for new sources.

## Non-functional requirements

- **Fast:** cold start under a second to a cached Brief; navigation instant from the local index.
- **Light:** modest memory; hidden web views and animations paused; Low Power and Reduce Motion respected.
- **Reliable:** resumable background sync; no duplicate sends.
- **Private:** keys in the Keychain; no analytics; untrusted text is marked before a model reads it.
- **Accessible:** full keyboard control and VoiceOver labels.

## Stack

Swift 6 with strict concurrency, SwiftUI, macOS 15 or later on Apple silicon. SQLite through GRDB (FTS5) for the
index; MLX and a GLiNER classifier for on-device models; Sparkle 2 for updates.
