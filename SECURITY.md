# Security

## Reporting a vulnerability

Please report security problems privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability** (GitHub private vulnerability reporting). Please don't open a public issue or discussion for a security problem.

Include what you found, the version (Counterphase → About), how to reproduce it, and what an attacker could do with it. This is a hobby project maintained in my own time, so I can't promise a response time, but I read every report and will tell you what I plan to do.

## Scope

In scope:

- The Counterphase app and the code in this repository.
- How the app stores secrets (Keychain), its local database and files, and its sandbox entitlements.
- Anything that could make the app send data somewhere the user did not choose, or act on mail, calendars or reminders without the user asking (including prompt injection through incoming mail or feeds that leads to such actions).
- The release artefacts (signing, notarisation, update feed) once they exist.

Out of scope:

- Services Counterphase talks to (mail providers, model providers, feed sites); report those to their owners.
- Problems that need an already compromised Mac or physical access to an unlocked one.
- AI output that is merely wrong or unhelpful, without a security impact.

Only the latest release is supported.
