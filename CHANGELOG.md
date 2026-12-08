# Changelog

Release notes, newest first. `make release` takes the section whose heading names the version in `VERSION` and shows
it in Sparkle's update window and on the GitHub Release. Write for the people using the app: short, plain lines.
Markdown kept to `###` headings, `- ` lists, paragraphs, **bold**, *italic*, `code` and [links](https://example.com).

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
