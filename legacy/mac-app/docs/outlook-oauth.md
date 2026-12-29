# Outlook in Counterphase: sign in with Microsoft

Outlook.com and Microsoft 365 no longer accept passwords over IMAP. Counterphase signs in with OAuth 2.0 (XOAUTH2) as a
*public client* with PKCE: there is no client secret. There are two ways to get a client id.

## Path A: the built-in client id (one click)

Since 3 December 2026 the app can ship its own Microsoft client id. The reader chooses **Outlook / Hotmail**, types the
address and selects **Sign in with Microsoft**: no registration, no client id to paste.

How it is built:

- The id is read from Info.plist key `CounterphaseMicrosoftClientID` (`OutlookClientID.builtIn` in
  `CounterphaseMail/MailAccount.swift`).
- Info.plist fills it from the build setting `COUNTERPHASE_MS_CLIENT_ID` (Config/Counterphase-Info.plist).
- Config/Counterphase.xcconfig sets that setting empty, then includes the **untracked** `Config/Secrets.xcconfig`
  (`#include?`, so a missing file is fine). Copy `Config/Secrets.example.xcconfig` to `Config/Secrets.xcconfig` and put
  the real id there. It is in .gitignore; the real id is never committed.
- An empty value, an unexpanded `$(…)` or the example's all-zero GUID counts as "no built-in id".

The registration behind the built-in id is set up exactly as in Path B below (same redirect URI, same delegated
Exchange permissions). Microsoft asks for publisher verification before many people outside the publisher's own
directory can consent, so finish that before wide distribution.

**Without a built-in id** (a fork, or a build without `Config/Secrets.xcconfig`), onboarding and Settings say "Outlook
needs a one-time setup" and leave the Sign in button out or off. Nothing else changes; iCloud,
Gmail and "Later" still work. The reader then follows Path B.

## Path B: your own registration (advanced override)

A reader's own client id always wins over the built-in one (`OutlookClientID.resolve`). Set it in **Settings → Accounts →
Add an account → Outlook / Hotmail → Use your own client ID…**, or in `counterphase.toml` (step 3). Registering costs
nothing and takes about five minutes.

## 1. Register the app

1. Open <https://entra.microsoft.com> → **Applications → App registrations → New registration**. If your personal
   Microsoft account has no directory yet, Microsoft asks you to create a free one first. Accept that.
2. **Name:** `Counterphase` (any name works).
3. **Supported account types:** *Accounts in any organizational directory and personal Microsoft accounts*. This
   covers Outlook.com and work or school accounts, and matches the `common` authority Counterphase uses.
4. **Redirect URI:** platform *Public client/native (mobile & desktop)*, value
   `msauth.dev.mpuricelli.counterphase://auth` (exactly, and case-sensitive).
5. Select **Register**.

### Already registered for Antiphase?

The app was called Antiphase until 2 December 2026, and its redirect URI changed with its bundle id. Open your existing
registration → **Authentication → Mobile and desktop applications → Add URI** and add
`msauth.dev.mpuricelli.counterphase://auth`. Keep the old `msauth.dev.mpuricelli.antiphase://auth` until you no longer
run Antiphase. The client id stays the same. Then sign in to each Outlook account again in Counterphase: its tokens were
saved in the Keychain for the old app, which Counterphase cannot read.

## 2. Add the IMAP permission

**API permissions → Add a permission → APIs my organization uses → Office 365 Exchange Online → Delegated permissions →
`IMAP.AccessAsUser.All` → Add.** `offline_access` (for the refresh token) is requested at sign-in. You do not need to
add it here. Do not add Microsoft Graph's `IMAP.AccessAsUser.All`. Counterphase asks for the Outlook resource
(`https://outlook.office.com/…`), and IMAP rejects Graph tokens.

**For Send (2 December 2026):** add **`SMTP.Send`** from the same place (Office 365 Exchange Online → Delegated
permissions). Counterphase sends replies by SMTP AUTH XOAUTH2 to `smtp-mail.outlook.com:587`. An account signed in before
this permission was added must sign in again (Settings → Accounts); until then Send reports that the login was
refused and Save to Drafts still works. SMTP AUTH must be allowed for the mailbox (Microsoft 365 administrators can turn
it off per mailbox).

For a work or school account, your administrator may need to grant consent and must leave IMAP turned on for your
mailbox. On Outlook.com, IMAP access must be on: **Settings → Mail → Forwarding and IMAP**.

## 3. Copy the client id

On the app's **Overview** page, copy the **Application (client) ID**. It is a GUID, and it is not a secret. For Path B,
put it in one of these places (for Path A, it goes in `Config/Secrets.xcconfig` as `COUNTERPHASE_MS_CLIENT_ID`):

- **Settings → Accounts → Add an account → Outlook / Hotmail → Use your own client ID…** (the field is shown at once
  when the build has no built-in id), or
- `counterphase.toml`:

  ```toml
  [accounts.outlook]
  client_id = "00000000-0000-0000-0000-000000000000"
  ```

## 4. Sign in

In onboarding's Connect step or in Settings → Accounts, enter your address and select **Sign in with Microsoft**. Microsoft's page opens in a system sign-in sheet
(ASWebAuthenticationSession, not an embedded web view). After you approve it, Counterphase tests the IMAP login, lists
the folders and adds the account.

Tokens are kept only in the Keychain (service `dev.mpuricelli.counterphase`, item `oauth.outlook-imap.<address>`).
Counterphase refreshes the access token before it expires, and once more if the server refuses it
(`NO [AUTHENTICATIONFAILED]`). Removing the account in Settings deletes the tokens.

## What Counterphase does with Outlook

Counterphase uses the same guarded paths as iCloud. Reading uses EXAMINE and BODY.PEEK only. Archive uses `UID MOVE`
(RFC 6851) into the `\Archive` special-use mailbox and is read back through COPYUID. Pin and Read use one flag each.
Reply saves to Drafts and is never sent. Nothing is ever created or deleted.
