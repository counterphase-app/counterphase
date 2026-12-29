# Counterphase

**Your agent is your algorithm.** Counterphase gives your personal agent a place to bring you the stories, episodes and messages worth your time. You choose the sources, the rules and the model. It runs on your computer and opens in your browser.

**Beta for Mac and Linux.** Coming soon to iPhone and iPad.

[Watch the 47-second film](site/tour.mp4) · [Features and setup](web/README.md) · [Security](SECURITY.md)

![A pocket-sized AI lab in Counterphase](site/cover.jpg)

[Quick start and mail setup](https://counterphase.app/#quick-start) · [Privacy and agent access](https://counterphase.app/#security) · [Roadmap](https://counterphase.app/#roadmap)

## Get started

<!-- website-install -->
**[Choose your agent on counterphase.app](https://counterphase.app/)** and copy one prompt into Claude Code, Codex or Antigravity on your computer. Prefer the terminal? Choose **In Terminal**. For OpenCode, another agent or a local model, choose **Other agents and local models**. Review permissions and finish setup in your browser.

### Manual download
<!-- /website-install -->
[Download the browser beta kit](https://github.com/counterphase-app/counterphase/releases/latest/download/Counterphase.zip), extract it and open a terminal in the folder containing `plugin`. Keep the folder for updates. On [Windows with WSL](web/README.md#windows-with-wsl), extract it under your Linux home folder and run the commands inside Ubuntu. Windows support is experimental.

Choose **one** route. If you already have an agent, you can ask it to follow the matching steps below using the extracted kit. Review permissions before approving.

### Claude Code

```sh
sh ./plugin/install.sh claude --marketplace "$PWD"
```

### Codex

```sh
sh ./plugin/install.sh codex --marketplace "$PWD"
```

### Antigravity

Use the Antigravity CLI. This integration is experimental.

```sh
agy plugin install ./plugin
```

### Connect your agent

Review the requested permissions. If setup doesn’t start, open a fresh agent session and ask it to **Set up Counterphase**. Choose your sources and mark private accounts in the browser. When the agent first requests access, check its name under **Settings → Privacy & agents → Connected agents**. Approve it there if you want to grant access, then repeat the request.

### Run directly

```sh
sh ./plugin/counterphase.sh plan
sh ./plugin/counterphase.sh install
sh ./plugin/counterphase.sh open
```

Review the plan before confirming installation. Open the app on macOS with `"$HOME/Library/Application Support/Counterphase Program/bin/counterphase" open`. On Linux or WSL use `~/.local/share/counterphase-program/bin/counterphase open`.

Choose a loaded local model in llama.cpp, Ollama or LM Studio, a supported cloud provider, or an OpenAI-compatible server under **Own address**. **Continue without AI** keeps feeds and mail available with a Brief that lists new items without AI summaries.

### OpenCode and other MCP clients

For a local MCP client, use the absolute path to the installed executable above as its command and pass `["mcp", "--agent", "My agent"]` as arguments. Use a distinct name and approve the first request in the browser. This gives the agent tools over standard input and output. The model that prepares the Brief is chosen separately.

For [OpenCode](https://opencode.ai/docs/mcp-servers/), run the direct setup first. Merge this example into your existing configuration. Replace the first command entry with the full installed path, including your home directory. Restart OpenCode and ask it to list Counterphase tools. The local MCP connection was checked on Linux.

```json
{
  "mcp": {
    "counterphase": {
      "type": "local",
      "command": ["/absolute/path/to/counterphase", "mcp", "--agent", "OpenCode"],
      "enabled": true
    }
  }
}
```

## Updates

Installed copies check for signed server releases every six hours by default while running. You can change the interval or disable checks in Settings. When an update appears, ask your agent to **check for Counterphase updates and ask before installing**. Or run these commands from the kit folder and review the prompt.

```sh
sh ./plugin/counterphase.sh update --check
sh ./plugin/counterphase.sh update
```

The server update leaves the agent plugin separate. If the release notes call for a new plugin, download the new kit and follow the instructions for your agent. Follow [Releases](https://github.com/counterphase-app/counterphase/releases) for announcements.

## What to try

- Follow RSS feeds, podcasts, YouTube channels, Bluesky and Mastodon accounts. X uses the Grok API and requires an xAI key.
- Check the Brief for a message that needs a reply or a story worth reading. Use More and Less to change what comes up next.
- Bring in mail, calendars and reminders. Open [Ask](web/README.md#ask) to explore a topic or get help drafting a reply.
- Choose a supported signed-in Claude Code or Codex session, a provider API key, or a local model through Ollama or LM Studio. Plugin installation and model choice are separate. Provider limits and charges may apply.

## Privacy

The server runs locally. A cloud model receives the content it needs for tasks you enable, including automatic summaries. Mark a mail or calendar account **private** during setup to keep its contents out of Counterphase's agent requests. Enter credentials in Counterphase, never in agent chat. [Read about account access](web/README.md#learning-and-privacy) and [report security issues privately](SECURITY.md).

## Report a bug

[Search existing issues](https://github.com/counterphase-app/counterphase/issues) first. If the problem is new, [open a bug report](https://github.com/counterphase-app/counterphase/issues/new?template=bug_report.yml) or email hello@counterphase.app. GitHub issues are public. You can ask your agent for help with this prompt.

> Draft a Counterphase bug report using only what I describe. Include the version, OS, browser, agent, steps, expected result and actual result. Ask for missing details. Use invented examples. Omit personal details, mail, calendar entries, tokens, private links, logs and screenshots. Show me the draft and wait for my approval before posting to counterphase-app/counterphase.

[Report security issues privately](SECURITY.md).

## Talk to us

[Email hello@counterphase.app](mailto:hello@counterphase.app) for general enquiries. [Report security issues privately](SECURITY.md).

[Ask a question](https://github.com/counterphase-app/counterphase/discussions/categories/q-a), [suggest an idea](https://github.com/counterphase-app/counterphase/discussions/categories/ideas) or [share your setup](https://github.com/counterphase-app/counterphase/discussions/categories/show-and-tell). For a reproducible problem, [file a bug](https://github.com/counterphase-app/counterphase/issues/new?template=bug_report.yml). Remove personal details from screenshots and logs.

## Repository guide

- [Browser and server](web/) contains the current Counterphase application.
- [Packaging](packaging/) contains the agent plugins, installer and signed release tools.
- [Website](site/) contains the public pages and the original Mac update feed.
- [Legacy Mac project](legacy/mac-app/) contains the deprecated standalone Mac app and its historical iOS prototype. The companion apps on the roadmap are separate work.

## Make it yours

Counterphase is a starting point. Fork it, change the layout, or tune the [ranking rules](web/server/standard/algorithm.jsonc). [Feature requests](https://github.com/counterphase-app/counterphase/issues/new?template=feature_idea.yml) and [pull requests](CONTRIBUTING.md) are welcome. Free under the [MIT licence](LICENSE).

The browser is the current interface. Native iPhone, iPad and Mac clients are planned. The earlier [Mac beta](https://github.com/counterphase-app/counterphase/releases/tag/v0.1.2) remains available separately.
