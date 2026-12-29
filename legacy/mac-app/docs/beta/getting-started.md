# Your first ten minutes with Counterphase

On a Mac with Apple silicon running macOS 15 or later, download the [beta disk image](https://counterphase.app/legacy-mac). Open the DMG, drag Counterphase to Applications, then open it from Applications.

## First launch

1. **Welcome.** Continue to **Connect**. Pick one mailbox and enter your email address, and optionally turn on **Calendar** and **Reminders** (macOS asks for full access so Counterphase can show events or tasks in Agenda and save edits you make there). You can add another account later in Settings → Accounts.
   - **iCloud.** Sign in to your [Apple Account](https://account.apple.com/account/manage). Under Sign-In and Security → App-Specific Passwords, generate a password for Counterphase. Your Apple Account needs two-factor authentication. Paste the generated password into **App password**, then choose **Connect**.
   - **Gmail.** With 2-Step Verification on, create a password for Counterphase on [Google’s App passwords page](https://myaccount.google.com/apppasswords). Paste it into **App password**, then choose **Connect**.
   - **Outlook / Hotmail.** Choose **Sign in with Microsoft** and follow Microsoft’s prompts.
2. **Interests.** Pick topics you like to read about, or skip this step.
3. **Model.** Choose **On this Mac** to keep processing local. Use Apple Intelligence if available, or download the built-in model. **Cloud with your key** needs your own API key and consent to send content to the provider.
4. **Agents.** Optional. Leave **Hand to agent** off or turn it on if you want ⇧A to pass items to an agent. You can still run local coding agents or message email assistants either way.
5. **Ready.** The first sync looks back 90 days. Sorting leaves your mailbox as it is. Open your Brief to see what came through.

## Run a coding agent

Open **Agents** and click **+** to start a headless run with **Claude Code**, **Codex**, or **Antigravity** in a project folder you approve. Counterphase asks for folder permission (**Look only** or **Can edit**) via macOS before running, streams the key progress instead of raw terminal noise, and lets you follow up in place or hand off to Terminal at any time.

## Using the bar

Type what you want the way you would say it. Counterphase asks your assistant model what you meant, then shows exactly what it will do and waits for you. The model never sees your mail for this. Smaller on-device models handle short, clear requests; larger ones cope with shorthand and several requests at once.

## Try it with your own mail

Think of a message you know needs a reply. Did your Brief pick it up? Open Mail and compare **Worth reading** with **Held back**. If you spot a mistake, open the message and try **Show** or **Hold back**. If you connected Calendar or Reminders, check Agenda against your plans for today.

The beta runs on Mac only. Your Counterphase settings and teaching stay on this Mac. See [known issues](known-issues.md) for other limits. To tell Marc what happened, choose **Help → Report a Problem…** or email hello@counterphase.app.
