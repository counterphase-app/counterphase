# Signing in with Google and Microsoft in the web app

For developers and for whoever sets up the registrations. The web server (`web/server`) can connect a Google account (mail and calendar) and an Outlook.com or Microsoft 365 account (mail) by signing in on the provider's own page, instead of an app password. Without a registration on the computer, nothing changes: the Outlook row says "Not available yet", Google offers the app-password and secret-address ways, and no sign-in words appear.

This is separate from the Mac app's Outlook sign-in (`legacy/mac-app/docs/outlook-oauth.md`), but it can use the same Microsoft registration if you add one more redirect URI (below).

Facts about the providers were checked against their documentation on 20 December 2026. Anything that could not be checked is marked **unverified**.

## How it works

- Authorization code with PKCE (S256), as a public client. The provider's page opens in a new tab of the person's own browser.
- The provider sends the browser back to the server's own listener, at the path `/signed-in/account`, on whatever port the server runs on. `state` must match a sign-in this server started in the last ten minutes; it can be used once.
- The code is exchanged by the server. The refresh token goes only into the credential store (macOS Keychain, entries `signin-<12 hex>`, split over up to four entries when long). The access token stays in memory and is renewed 60 seconds before it expires. Neither is logged, written to a snapshot, sent to the page or shown to agents.
- Mail uses IMAP and SMTP with XOAUTH2 in the existing mail paths. Google's calendar uses CalDAV with a bearer token in the existing calendar code, so it is writable and add, change and delete work as for any CalDAV calendar.
- When the provider stops accepting the refresh token, the account shows "Sign in to {Google/Microsoft} again to keep this account connected." and a **Sign in again** button. Removing the last account that uses a sign-in revokes it at Google (Microsoft has no revoke call for this kind of app, see below) and deletes it from the Keychain.
- Only the person's page can start, follow or cancel a sign-in (`door: 'person'`, `onlyPage: true`). Agents get nothing from `/api/sign-in/*`, and the module's status tells them nothing.
- New accounts are private, as with every other way of connecting.

Code: `web/server/sign-in/` (providers, client ids, keeper), `web/server/modules/sign-in/index.mjs` (routes and the landing page), `web/server/accounts.mjs` (connecting, renewing, removing), `web/src/places/settings/signInWith.js` (the page's side). Tests: `web/tests/server-account-sign-in.test.mjs` and `web/tests/onboarding-sign-in.test.mjs`, with stand-ins in `web/tests/sign-in-stand-ins.mjs`. No test talks to Google or Microsoft.

## What the owner must create

### Microsoft (Outlook.com and Microsoft 365 mail)

You can reuse the Mac app's registration (same client id) or create a new one the same way (`legacy/mac-app/docs/outlook-oauth.md`, section 1: supported account types *Accounts in any organizational directory and personal Microsoft accounts*).

1. **Redirect URI.** In the registration: **Authentication → Add a platform → Mobile and desktop applications** (if the Mac app's registration already has this platform, use **Add URI** under it), and add exactly:

   ```
   http://localhost/signed-in/account
   ```

   No port: Microsoft ignores the port of a `localhost` redirect URI, so the server can run on any port. The path must match exactly. Counterphase sends `http://localhost:<port>/signed-in/account`, and the server forwards `localhost` to `127.0.0.1`.

   Microsoft recommends `http://127.0.0.1/signed-in/account` instead of `localhost`, but the portal does not accept it; it can only be added in the **Manifest** (`replyUrlsWithType`). Counterphase uses `localhost` so that it works with what the portal accepts. Do not use `[::1]`, which Microsoft does not support.

2. **Permissions.** **API permissions → Add a permission → APIs my organization uses → Office 365 Exchange Online → Delegated permissions:** `IMAP.AccessAsUser.All` and `SMTP.Send`. Not the Microsoft Graph permissions of the same name.

   At sign-in Counterphase asks for `openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send`. `offline_access`, `openid`, `email` and `profile` need not be added in the portal. `profile` is needed for the address in the sign-in answer (`preferred_username`).

3. **No secret.** Do not create a client secret. A web server on the person's own computer is a public client.

4. **Calendar: not included.** Outlook calendars would need Microsoft Graph (JSON, not CalDAV), which is more than this change. The Outlook page says so and points to adding a calendar by its web address.

Notes:

- Hosts: IMAP `outlook.office365.com:993` for every Microsoft account. SMTP `smtp-mail.outlook.com:587` with STARTTLS for Outlook.com, Hotmail, Live and MSN addresses (checked), and `smtp.office365.com:587` for other domains (Microsoft 365; **unverified** against current documentation).
- Refresh tokens: Microsoft sends a new one at every renewal and Counterphase keeps the newest. They last 90 days for this kind of app and are renewed by use.
- Cancelling on Microsoft's page comes back as `access_denied`; declining consent as `access_denied` with `AADSTS65004`. Counterphase tells the two apart.
- Publisher verification only matters when "risk-based step-up consent" is on in a tenant, and apps registered from a personal Microsoft account cannot be publisher verified. For Microsoft 365 work or school accounts an administrator may have to consent, and IMAP and SMTP AUTH must be allowed for the mailbox.
- Revoking: there is no Microsoft endpoint for a public client to revoke one refresh token (**unverified** that none exists). Sign-out deletes the token from the Keychain; the person can remove the app at <https://account.live.com/consent/Manage> or <https://myapps.microsoft.com>.

### Google (Gmail and Google Calendar)

1. **Project.** In Google Cloud console, create or choose a project.
2. **APIs.** Enable the **CalDAV API** (APIs & Services → Library → "CalDAV API"). Gmail over IMAP and SMTP needs no API to be enabled (**unverified**: Google's IMAP page does not say; the Gmail API is for its REST interface, which Counterphase does not use).
3. **OAuth consent screen** (Google Auth Platform → Branding, Audience, Data access):
   - User type **External** (a personal Gmail account cannot choose Internal).
   - Scopes: `openid`, `email`, `https://www.googleapis.com/auth/calendar` and `https://mail.google.com/`.
4. **Client.** Clients → Create client → application type **Desktop app**. No redirect URI is entered: desktop clients accept `http://127.0.0.1:<any port>/<any path>`. Counterphase uses `http://127.0.0.1:<port>/signed-in/account`.
5. **Copy** the client id (ends in `.apps.googleusercontent.com`) and the client secret that comes with a desktop client. Google treats desktop apps as public clients and the secret is not really secret, but it is still sent with every token request; keep it out of the repository like the id.

What Counterphase asks for: `openid email`, plus `https://www.googleapis.com/auth/calendar` when the calendar is chosen and `https://mail.google.com/` when mail is chosen, with `access_type=offline` and `prompt=consent` so Google always returns a refresh token. If the person unticks one of them on Google's page, Counterphase connects only the other and says so.

**Testing status.** While the app's publishing status is **Testing**:

- Only the test users listed on the Audience page (up to 100) can sign in.
- Google expires the authorisation seven days after consent for any scope other than the basic profile ones, which includes both of ours. Every week the account will show "Sign in to Google again to keep this account connected."; one click on **Sign in again** fixes it.
- Each Google account can hold up to 100 refresh tokens per client; older ones are dropped silently. A token unused for six months expires.

**Verification** (for **In production** with people outside your own test list):

- `https://www.googleapis.com/auth/calendar` is a **sensitive** scope: brand and scope verification (privacy policy, demo video, justification).
- `https://mail.google.com/` is a **restricted** scope: the same, plus a yearly security assessment by an approved assessor. That is the expensive part. Leaving mail out (calendar only) avoids it.
- Exemptions: an app used only by its owner can stay in **Testing** (with the seven-day limit), or use "personal use" status where offered; the "limited audience" route allows fewer than 100 users with an "unverified app" warning on the consent page. Whether these lift the seven-day limit is **unverified**.

Other Google notes:

- Endpoints: `https://accounts.google.com/o/oauth2/v2/auth`, `https://oauth2.googleapis.com/token`, revoke `https://oauth2.googleapis.com/revoke` (POST `token=`). A revoked or expired refresh token answers `invalid_grant`.
- Hosts: IMAP `imap.gmail.com:993`, SMTP `smtp.gmail.com:465`.
- Calendar: `https://apidata.googleusercontent.com/caldav/v2/<email>/user` as the CalDAV address; the primary calendar's id is the address. That the `calendar` scope is enough for CalDAV, and that discovery from that address finds every calendar, is **unverified** against Google's documentation and only tested against the stand-in.

## Where to put the ids

The server reads, in this order, and the first usable value wins:

1. `counterphase.toml`, the same file the Mac app reads: `$COUNTERPHASE_TOML` if set, otherwise `$XDG_CONFIG_HOME/counterphase/counterphase.toml`, otherwise `~/.config/counterphase/counterphase.toml`:

   ```toml
   [accounts.outlook]
   client_id = "00000000-0000-0000-0000-000000000000"

   [accounts.google]
   client_id = "1234567890-abc.apps.googleusercontent.com"
   client_secret = "GOCSPX-…"
   ```

   The file is read whenever a page asks, so a change needs only a page reload. The values above are placeholders; an all-zero id counts as none.

2. Environment variables, for a built-in id in a packaged build or a launcher: `COUNTERPHASE_MS_CLIENT_ID`, `COUNTERPHASE_GOOGLE_CLIENT_ID` and `COUNTERPHASE_GOOGLE_CLIENT_SECRET` (Google needs both). These are read by the running server, so it must be restarted.

Never commit either. `counterphase.toml` lives outside the repository.

**For the test build on the MacBook** ("Counterphase Test 4", port 4903): the simplest is to put the ids in `~/.config/counterphase/counterphase.toml` on the MacBook (the Mac app reads the Outlook id from the same place, which is fine if it is the same registration). Reload the page; the Google and Outlook rows then offer **Sign in with Google** and **Sign in with Microsoft**. Alternatively export the three variables in the launcher before it starts the server and restart it. The redirect URIs above cover any port, so 4903 needs nothing extra.

## Checking it

- `node --test web/tests/server-account-sign-in.test.mjs`: both providers, wrong `state`, cancelled and refused consent, unticked scopes, wrong account, timeouts, renewal and rotation, revoked refresh token, sign-out, no tokens anywhere they should not be, agents refused, the fallbacks.
- `node --test web/tests/onboarding-sign-in.test.mjs`: the setup pages in Chrome at 1280 × 800, 1440 × 900 and 390 × 844, a full Google sign-in in a second tab, a cancelled Microsoft sign-in, and Settings' Sign in again.
- Not yet tried against the real Google or Microsoft.
