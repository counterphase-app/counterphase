# Changelog

## 0.5.0 · Browser beta

- Run Counterphase locally and open the Brief, feeds, mail and agenda in a browser.
- Choose a local model or a supported cloud provider. Connect an agent separately through a plugin or local MCP.
- See [setup and permissions](README.md#get-started). The versions below are for the earlier Mac app.

Release notes, newest first. `make release` takes the section whose heading names the version in `VERSION` and shows
it in Sparkle's update window and on the GitHub Release. Write for the people using the app: short, plain lines.
Markdown kept to `###` headings, `- ` lists, paragraphs, **bold**, *italic*, `code` and [links](https://example.com).

## 0.1.2

Live CLI agents, model-first Omnibar, Screenshot to Agenda and smart follow-up tracking.

- **Run coding agents inside Counterphase:** launch **Claude Code**, **Codex** and **Antigravity CLI (`agy`)** directly from the Agents tab through a hardened local runner (`CounterphaseRunner.xpc`) with per-folder approval (**Look only** or **Can edit**), live streaming output, Distilled Conversation Timeline, image and PDF attachments, agent-type filters, and one-click **Continue in Terminal**.
- **Model-first Omnibar (⌘K) & bounded clarify:** the bar expands cleanly up to 5 lines and understands natural shorthand across Mail, Feeds and Agenda (*"arc the last 3 newsletters"*, *"archive this"*, *"call Argos tomorrow at 9am"*) with 1-tap confirmation and Undo, clickable clarifying chips for ambiguous requests, and non-blanking filtering while you type.
- **Screenshot to Agenda & local-only calendar:** paste (⌘V) or drop any screenshot onto Agenda to extract events and reminders (with Teams/Zoom/Meet links, time zones and duplicate detection) into Apple Calendar or a private Counterphase-only local calendar, plus configurable default event alerts and quick reminder time presets.
- **Track (W) — smart mail follow-ups:** mark any email **Waiting on a reply** (archives with Undo, ignores auto-replies in 5 languages, and resurfaces automatically when a real human replies) or **Something to do** (linked Apple Reminder or Todoist task).
- **Feeds, Podcasts & Readwise Reader:** two-way **Readwise Reader** sync, 3-step **Import podcasts…** (Apple Podcasts, Overcast, Pocket Casts, Castro, Spotify), floating 16:9 **YouTube mini-player** & audio-only mode, Mastodon & Bluesky threads with review-first replies, inline **Calm · Balanced · Show more** pills, organisation modes (*Important & recent*, *By topic*, *By author/sender*), and opt-in X profile pictures.
- **Brief, Settings & side panel:** inline macOS **Quick Look** attachment pills right on Brief mail cards, dedicated **Favourites** Settings pane (11 panes) with 114-entry deep Settings search, **Markets** company-name search, and **Bonsai** night sky, live weather and opt-in Companion mode.

## 0.1.1

Mail, Agenda and reading polish.

- **Mail reader & threads:** the entire mail reader now scrolls smoothly top to bottom, including long conversation chains and the inline Reply composer (which scrolls cleanly into view when replying). Every turn in a thread — including the open email — renders inside one unified chronological card.
- **Drafts & docked composer:** in-progress replies and new messages now autosave locally on this Mac as you type so nothing is lost if the app closes, with a new **Drafts** tab and count badge beside Inbox, Sent and Archived. New messages and forwards dock in the bottom-right corner (collapsible, non-blocking, no separate popup window), with a quiet one-click Subject suggestion when you leave Subject blank.
- **Mail triage & search:** Search groups multi-message conversations into one row, a quiet Reply / Reply all / Forward strip sits below every thread, reader dates stay right-aligned without truncating, and ⌘-click / ⇧-click multi-select lets you Archive, Trash or Mark read in bulk.
- **Calmer intelligence & faster summaries:** reader AI actions sit inside one quiet wave menu (all keyboard shortcuts stay direct), already-summarised mail never re-summarises on open or after switching models, and composing/replying no longer kicks off background summarisation. Tighter sign-in code detection stops false matches on replies and phone/booking numbers.
- **Reading typography, Focus images & feed calmness:** choose your preferred reading typeface (System, Serif, Rounded, Mono), size and line spacing once in **Settings → Appearance** for Mail, Feeds and Focus. Focus view now displays editorial images in feed and Reading list articles, social contributor posts render as clean bubble cards, and **Calm · Balanced · Show more** controls in Settings let you tune how strictly Mail and Feeds filter noise.
- **Agenda & Travel:** unified single Find / Ask / Add bar with a compact `+` button, a custom mini calendar popover on `Today` with `+1 mo`, `+3 mo` and `+6 mo` quick jumps, subtle visual hierarchy so one-time events and key reminders stand out from daily habits while preserving chronological order, native Apple Maps location autocomplete in Quick Add and Settings, and POI search fallback for travel times to named venues.
- **Buy reminders & Signed-in sites:** purchase reminders (e.g. *Buy contact lenses*) surface a quiet one-click shop pill matched locally from past orders first, and the in-app web reader now supports opt-in **Keep signed in** per site using isolated persistent cookies (with one-click sign-out and cookie clearing).

## 0.1.0

The public beta.

- Unified Search or ask (⌘K): one bar across Mail, Feeds, Agenda and Reading list. Type to filter live, or press
  Return to ask a question or trigger Reply, Forward, New email, Add event or Add reminder. Ask about an item (A) can
  also email an article or post to someone with its title, gist and link.
- Inline clickable dates: dates mentioned in emails, feed articles and Reading list items (English, French and German)
  carry a quiet underline — click any date to add it straight to Calendar or Reminders.
- Podcasts: find a show by name or by a link, listen with chapters and a small player on every page (with a discreet
  headphones pill when dismissed), load the show's transcript or transcribe on your Mac (opt-in, the audio stays here),
  then summarise or ask, with clickable timestamps.
- Dictate on your Mac: a quiet microphone in Ask, search, agents and Mail. Your voice is transcribed on this Mac with
  "um"s and repeats tidied away — using Apple's built-in speech model, Parakeet TDT running directly inside
  Counterphase on the Neural Engine (auto-detects existing copies or downloads in one click), or your own local
  Whisper or Parakeet server.
- Brief: a short plain-language executive summary at the top with clickable source pills, upcoming weather transitions
  in the header, inline previews on click, one-click Archive with Undo, manual Refresh, Return to Brief when opening
  items, and full keyboard navigation.
- Ask & Forward: Ask learns what you tell it ("Remember…", preferred email addresses), ranks Matters now first,
  proposes Reply, Forward, New email, Add event and Add reminder, and handles "forward …" or "reply to …" directly.
  Forwarded messages show a subtle Forwarded indicator in the list and reader.
- Local model memory: built-in local AI and Parakeet dictation automatically unload after an idle period scaled to
  your Mac's RAM (3, 10 or 30 minutes), configurable in Settings → AI & Usage.
- Side panel: optional Mini calendar widget alongside parcels, spending, focus timer, ambient sound, notes, clocks,
  weather, markets, reading stats and a seasonal Bonsai. Timezone changes update live when travelling.
- What Counterphase learnt: a card that says in plain words what it has learnt from you. Busy sources learn which
  posts matter and fold the rest.
- Agents: Hermes and email agents read as one conversation, with tidy-up and Undo.
- Read later: podcasts, videos, articles and mail each look different at a glance.
- Settings: ten panes instead of fifteen, with a filter.
- Bonsai: quiet weather and seasonal life in the side panel.
- Your Brief, mail, feeds, agents and Agenda in one window, sorted on this Mac.
- Ask about this item: press A in a mail, an article or the Reading list for a chat under the summary, with starters
  such as Key points and What should I do?, and follow-ups.
- Ask in Mail, Feeds, the Agenda and the Brief answers from what your items say, shows its sources and takes a follow-up.
- A fresh look: what matters sits a little higher (Matters now, Favourites, Trending, the top of the Brief), and one
  blue ring shows what is selected in every list. In the Brief, the mail waiting on you is now called **Needs you**.
- Backup models: if your cloud model runs out or stops answering, a second cloud key or a model on your Mac takes over.
- Mail: drag between sections to teach, replied conversations move to Earlier, Send & archive (⇧⌘↩), account badges
  and filter, dark reading mode. Your own replies show their text in a conversation. Pictures in mail ask first.
- X via Grok with your own xAI key: one card per person for your favourite people, replies with the post they answer,
  topics and Search X in Ask.
- Reddit is no longer a source, because Reddit stopped apps reading its feeds. Saved and highlighted posts stay.
- Hand to agent opens under the item and brings the answer back there. It is off until you turn it on, and agents
  propose only by default.
- Security: untrusted text is marked before a model reads it, hidden text is removed, non-HTTPS links ask first, and
  suspicious items show an “Unusual instructions” note.
- Stats in the side panel: reading time and mail sent and archived, counted on your Mac.
- Acknowledgements, in the Counterphase menu, lists the open-source parts Counterphase uses and their licences.
- Updates: Counterphase looks for a new version once a day. Choose in Settings → General whether it also installs
  them by itself, or use Check for Updates… in the Counterphase menu.
