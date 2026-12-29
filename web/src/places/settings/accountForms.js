/**
 * Connecting one account in two steps: sign in and say what it is for, then choose its calendars and folders and whether the AI
 * agent may have it. Only HTML and what stands in the fields. The dialog in mailSettings.js does the rest.
 */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { calendarWayFor, mailHelpFor } from '../../shared/mailHelp.js';

/** @typedef {'mail' | 'calendar'} Part */
const partIcon = (part) => `<i class="account-icon account-icon-${part === 'mail' ? 'mail' : 'calendar'}">${iconSvg(part, 17)}</i>`;
const PART_NAMES = { mail: 'Mail', calendar: 'Calendar' };
const FEW = 6;

/** What to do at this provider, as soon as the address says which one it is. Who has a password already only needs the field. @param {string} address */
export function renderMailHelp(address) {
  const help = mailHelpFor(address);
  return help ? `
    <div class="mail-help">
      <p>${help.intro}</p>
      ${help.steps.map(({ text, href }) => `<a class="mail-help-more" data-open-browser href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`).join('')}
    </div>` : '';
}

/** What this address or part may need besides the address and the password. `fitSignIn` shows what counts. */
const CALENDAR_FIELDS = `\
      <div data-calendar="address" hidden>
        <p class="ai-dim">Google doesn’t accept an app password for calendars. In your Google Calendar settings, copy the “Secret address in iCal format” and paste it below to show your events here as read-only.</p>
        <label>Secret address in iCal format <input name="calendarAddress" type="password" maxlength="1000" autocomplete="off" /></label>
      </div>
      <div data-calendar="ask" hidden>
        <label>Calendar server <input name="calendarServer" maxlength="1000" placeholder="caldav.example.org" spellcheck="false" autocapitalize="off" autocomplete="off" /></label>
      </div>`;
const SERVER_DETAILS = `\
      <details>
        <summary>Server details</summary>
        <label>IMAP server <input name="host" maxlength="253" spellcheck="false" autocapitalize="off" placeholder="Found from the address" /></label>
        <label>Port <input name="port" inputmode="numeric" maxlength="5" placeholder="993" /></label>
        <label>User name <input name="user" maxlength="300" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="The email address" /></label>
        <label>Server for sending <input name="smtpHost" maxlength="253" spellcheck="false" autocapitalize="off" placeholder="Found from the IMAP server" /></label>
        <label>Port for sending <input name="smtpPort" inputmode="numeric" maxlength="5" placeholder="465 or 587" /></label>
      </details>`;

/**
 * One on or off choice in the setup: its name and what it means on the left, the switch on the right. A press on the name works too.
 * @param {{ id: string, name: string, note?: string, isOn: boolean, isOff?: boolean, attrs?: string, field?: string }} options   `isOff`: it can't be pressed now. `field`: its name and value in a form, where it is a real checkbox
 */
export const renderSwitchRow = ({ id, name, note = '', isOn, isOff = false, attrs = '', field = '' }) => {
  const about = `role="switch" class="switch" id="${escapeHtml(id)}"${note ? ` aria-describedby="${escapeHtml(id)}-note"` : ''} ${attrs}${isOff ? ' disabled' : ''}`;
  return `
  <div class="switch-row"><span><label for="${escapeHtml(id)}">${escapeHtml(name)}</label>${note ? `<span id="${escapeHtml(id)}-note">${escapeHtml(note)}</span>` : ''}</span>
    ${field ? `<input type="checkbox" ${field} ${about}${isOn ? ' checked' : ''} />` : `<button type="button" ${about} aria-checked="${Boolean(isOn)}"><i></i></button>`}</div>`;
};

/** An address at each provider that has a page of its own, for what the form needs before anything is typed. */
const PROVIDER_ADDRESS = { google: 'you@gmail.com', icloud: 'you@icloud.com' };

/**
 * The same sign-in in the setup, for the provider that the person chose. Everything is on this one page: also which parts, and
 * whether the agent may read it. The fields have the names of the form in Settings, so the same checks read them.
 * @param {{ provider?: string, use: Record<Part, boolean>, readsAgent?: boolean, storedIn?: string }} options
 */
export function renderSetupSignIn({ provider = '', use, readsAgent = false, storedIn = '' }) {
  const hint = PROVIDER_ADDRESS[provider] || '';
  return `
    <form id="mail-form" class="ai-section mail-form" autocomplete="off" data-step="sign-in" data-hint="${hint}" aria-labelledby="start-title">
      <label>Email address <input name="address" type="email" required maxlength="200" autocomplete="off" spellcheck="false" placeholder="${hint}" /></label>
      <div data-for-password>
        <div class="mail-field"><label for="mail-password">App password</label><a data-how target="_blank" rel="noopener noreferrer" hidden>How to create one</a>
          <input id="mail-password" name="password" type="password" required maxlength="300" autocomplete="off" aria-describedby="mail-help" /></div>
        <div id="mail-help" class="ai-dim" role="status"></div>
      </div>
${CALENDAR_FIELDS}
      <div class="switch-rows">
        ${['mail', 'calendar'].map((part) => renderSwitchRow({ id: `mail-part-${part}`, name: PART_NAMES[part], isOn: Boolean(use[part]), field: `name="part" value="${part}"` })).join('')}
        ${renderSwitchRow({ id: 'mail-reads-agent', name: 'Let my agent read this account', note: 'Off until you turn it on', isOn: readsAgent, field: 'name="readsAgent"' })}
      </div>
${SERVER_DETAILS}
      ${storedIn ? `<p class="ai-dim">${storedIn === 'the macOS Keychain' ? 'Kept in the macOS Keychain on this Mac. Your agent can’t see it.' : `The details are kept in ${escapeHtml(storedIn)}, not in Counterphase’s files.`}</p>` : ''}
      <div class="mail-actions"><button type="submit" class="primary-pill">Connect</button></div>
    </form>`;
}

/** Beside the password in the setup: how to create one, and what there is to know, in one line. */
function fitSetupHelp(form, help, address) {
  const known = mailHelpFor(address);
  const how = form.querySelector('[data-how]');
  how.hidden = !known;
  if (known) how.href = known.steps[0].href;
  help.innerHTML = known ? `${known.short}${known.steps.slice(1).map(({ text, href }) => ` <a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`).join('')}` : '';
}

/**
 * @param {{ offers: Part[], wanted: Part[], storedIn?: string, asked?: boolean }} options   `offers` are the parts of Counterphase
 *   that are on. `asked`: the start already asked which parts of Counterphase to use; here it is only about this account.
 */
export function renderSignIn({ offers, wanted, storedIn = '', asked = false }) {
  return `
    <form id="mail-form" class="ai-section mail-form" autocomplete="off" data-step="sign-in">
      <h3>Connect an account</h3>
      <label>Email address <input name="address" type="email" required maxlength="200" autocomplete="off" spellcheck="false" /></label>
      ${asked && wanted.length === 1 ? `<input type="hidden" name="part" value="${wanted[0]}" />`
    : offers.length > 1 ? `
      <fieldset class="mail-question mail-parts">
        <legend>${asked ? 'For this account' : 'What would you like to connect?'}</legend>
        ${offers.map((part) => `<label class="mail-pick"><input type="checkbox" name="part" value="${part}" ${wanted.includes(part) ? 'checked' : ''} />${partIcon(part)}<b>${asked && part === 'calendar' ? 'Agenda' : PART_NAMES[part]}</b></label>`).join('')}
      </fieldset>` : `<input type="hidden" name="part" value="${offers[0]}" />`}
      <div data-for-password>
        <div id="mail-help" role="status"></div>
        <label>App password <input name="password" type="password" required maxlength="300" autocomplete="off" /></label>
      </div>
${CALENDAR_FIELDS}
${SERVER_DETAILS}
      <div class="mail-actions">
        <button type="submit" class="primary-pill">Continue</button>
        <button type="button" class="text-btn" data-mail="cancel">Cancel</button>
      </div>
      <p class="ai-dim">${storedIn ? `The details are kept in ${escapeHtml(storedIn)}, not in Counterphase’s files.` : ''}</p>
    </form>`;
}

const partsIn = (form) => [...form.querySelectorAll('[name="part"]')].filter((one) => !one.disabled && (one.type === 'hidden' || one.checked)).map((one) => one.value);

const IS_WHOLE = /@[^@\s]+\.[^@\s]{2,}$/;

/** Shows only the fields that this address and these parts need. @param {HTMLFormElement} form */
export function fitSignIn(form) {
  const typed = form.elements.address.value;
  // Until the address is whole, the provider that was chosen in the setup says what is needed.
  const address = form.dataset.hint && !IS_WHOLE.test(typed.trim()) ? form.dataset.hint : typed;
  const parts = partsIn(form);
  const { way } = calendarWayFor(address);
  const help = form.querySelector('#mail-help');
  const name = mailHelpFor(address)?.name || '';
  // Not at every letter: a screen reader would say it again.
  if (help.dataset.for !== name) {
    help.dataset.for = name;
    if (form.querySelector('[data-how]')) fitSetupHelp(form, help, address);
    else help.innerHTML = renderMailHelp(address);
  }
  const needsPassword = parts.includes('mail') || (parts.includes('calendar') && way !== 'address');
  form.querySelector('[data-for-password]').hidden = !needsPassword;
  form.elements.password.required = needsPassword;
  for (const block of form.querySelectorAll('[data-calendar]')) {
    // Before the address is whole nobody knows the provider.
    block.hidden = !parts.includes('calendar') || block.dataset.calendar !== way || (way === 'ask' && !IS_WHOLE.test(address.trim()));
    const field = block.querySelector('input');
    field.disabled = block.hidden;
    field.required = !block.hidden;
  }
}

/** What goes to the server for each part that the person wants. @param {HTMLFormElement} form @returns {Partial<Record<Part, object>>} */
export function readSignIn(form) {
  const { address, password, calendarAddress, calendarServer, host, port, user, smtpHost, smtpPort } = Object.fromEntries(new FormData(form));
  const parts = partsIn(form);
  const calendar = calendarWayFor(address);
  return {
    ...(parts.includes('mail') ? { mail: { address, password, host, port, user, smtpHost, smtpPort } } : {}),
    ...(parts.includes('calendar') ? { calendar: calendar.way === 'address' ? { url: calendarAddress } : { kind: 'dav', url: calendar.way === 'server' ? calendar.server : calendarServer, user: user || address, password } } : {}),
  };
}

/** @param {{ name: string, legend: string, note?: string, all: { id: string, name: string }[], leftOut?: string[] }} options */
function renderPicks({ name, legend, note = '', all, leftOut = [] }) {
  return `
    <fieldset class="mail-question mail-picks" data-picks="${name}">
      <legend>${legend}</legend>
      ${note ? `<p class="ai-dim">${note}</p>` : ''}
      ${all.length > FEW ? '<button type="button" class="text-btn" data-mail="tick-all">Tick all or none</button>' : ''}
      ${all.length ? `<div>${all.map((one) => `<label class="mail-pick"><input type="checkbox" name="${name}" value="${escapeHtml(one.id)}" ${leftOut.includes(one.id) ? '' : 'checked'} /><b>${escapeHtml(one.name)}</b></label>`).join('')}</div>` : ''}
    </fieldset>`;
}

const FOLDERS_STAY = 'Inbox, sent, drafts, archive, bin and junk always come along.';
/** @param {any} found   The answer of `/api/mail/look` */
function renderFound({ mail, calendar }) {
  const folders = mail?.folders || [];
  const calendars = calendar?.calendars || [];
  const lists = [
    calendars.length ? renderPicks({ name: 'calendars', legend: 'Calendars', all: calendars, leftOut: calendar.leftOut }) : '',
    // Without other folders there is nothing to choose, and nothing to say.
    mail && !mail.problem && folders.length ? renderPicks({
      name: 'folders', legend: 'Mail folders', all: folders, leftOut: mail.leftOut,
      note: [FOLDERS_STAY, folders.length ? 'Pick any other folders you’d like to include; anything you leave out won’t be read.' : '', folders.length && mail.keepsAll ? 'Gmail keeps a copy of every message in All Mail, so mail from a label you leave out can still turn up in search.' : ''].filter(Boolean).join(' '),
    }) : '',
  ].join('');
  // Everything comes in unless the person chooses otherwise. The lists are there for who wants to.
  const isAll = !(calendar?.leftOut?.length || mail?.leftOut?.length);
  const parts = [calendars.length && plural(calendars.length, 'calendar'), folders.length && `${plural(folders.length, 'more folder')}`].filter(Boolean);
  if (!lists || !parts.length) return lists;
  return `<details class="mail-brought"${isAll ? '' : ' open'}><summary><span>${isAll ? `Brings in ${parts.join(' and ')}` : 'Choose what to include'}</span><b>Choose</b></summary>${lists}</details>`;
}
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * One privacy boundary for all services being connected in this submission. A new account is used in the Brief unless the
 * person ticks it private; what was chosen before (`chosen`) stays ticked.
 */
export function renderShare(parts, chosen = {}) {
  const isPrivate = parts.some((part) => chosen[part] === 'none');
  const scope = parts.length > 1 ? 'mail and calendar' : parts[0];
  return `
    <div class="account-privacy">
      <label><input type="checkbox" name="ai" value="none" aria-describedby="account-privacy-help"${isPrivate ? ' checked' : ''} /> Mark as private</label>
      <p class="ai-dim" id="account-privacy-help">Your agent reads this account’s ${scope} for your Brief. Tick to keep it private. With a cloud model, it is sent to the cloud.</p>
    </div>`;
}

/** A ticked box keeps the account private, and so does a form without the box: only an unticked box shares it. */
export const privacyAnswer = (form) => form.querySelector('input[type="checkbox"][name="ai"]')?.checked === false ? 'agent' : 'none';

/** A part that could not be reached. It stands out, because who overlooks it believes that it is connected. @param {Part} part */
function renderFailed(part, { problem }, user) {
  const isApple = mailHelpFor(user)?.name === 'iCloud';
  return `
      <div class="mail-failed" role="alert">
        <b>Your ${PART_NAMES[part].toLowerCase()} isn’t connected yet</b>
        <p class="ai-problem">${escapeHtml(problem)}</p>
        ${part === 'calendar' && user ? `<label>${isApple ? 'Email address of your Apple Account, if it’s a different one' : 'User name for the calendar'} <input name="calendarUser" maxlength="300" value="${escapeHtml(user)}" autocomplete="off" spellcheck="false" autocapitalize="off" /></label>` : ''}
        <button type="button" class="primary-pill" data-mail="retry" data-type="${part}">Try again</button>
      </div>`;
}

/** Unticked choice at mail account setup: opt in to reading 30 days of Sent headers only (never bodies). */
export function renderSentHeaders(checked = false) {
  return `
    <fieldset class="mail-question mail-sent-headers">
      <legend>Use recent replies to identify frequent contacts</legend>
      <label class="mail-choice">
        <input type="checkbox" name="sentHeaders" value="yes"${checked ? ' checked' : ''} />
        <b>Use 30 days of Sent headers</b>
        <span>Use information from the past 30 days of Sent mail to identify frequent contacts. Counterphase leaves out message bodies for this step. When Mail uses a cloud model, it can receive cues about how often you reply. If you leave this off, learning can still use future replies. Turn off learning to stop this.</span>
      </label>
    </fieldset>`;
}

/** @param {{ found: any, parts: Part[], details?: any, name?: string, chosen?: object, sentHeaders?: boolean, canRestore?: boolean, setup?: boolean }} options   `parts` are those that can be connected now. In the `setup` its page has asked already whether the agent may read it */
export function renderChoose({ found, parts, details = {}, name = '', chosen, sentHeaders = false, canRestore = false, setup = false }) {
  const failed = /** @type {Part[]} */ (['mail', 'calendar']).filter((part) => found[part]?.problem);
  return `
    <form id="mail-form" class="ai-section mail-form" autocomplete="off" data-step="choose">
      <h3 tabindex="-1">Choose what to bring in</h3>
      ${failed.map((part) => renderFailed(part, found[part], details[part]?.user)).join('')}
      ${renderFound(Object.fromEntries(parts.map((part) => [part, found[part]])))}
      ${canRestore && parts.includes('mail') ? '<label class="mail-sent-headers"><input type="checkbox" class="switch" role="switch" name="restoreMail" /> Restore this account using its existing downloaded mail</label>' : ''}
      ${setup ? '' : renderShare(parts, chosen)}
      ${parts.includes('mail') && !setup ? `<details${sentHeaders ? ' open' : ''}><summary>Contact preferences</summary>${renderSentHeaders(sentHeaders)}</details>` : ''}
      <label>Name in Counterphase <input name="label" maxlength="40" value="${escapeHtml(name)}" placeholder="For example Home" /></label>
      <div class="mail-actions">
        <button type="submit" class="${failed.length ? 'pill-btn' : 'primary-pill'}">${failed.length ? `Connect ${PART_NAMES[parts[0]].toLowerCase()} only` : 'Connect'}</button>
        <button type="button" class="pill-btn" data-mail="back">Back</button>
        <button type="button" class="text-btn" data-mail="cancel">Cancel</button>
      </div>
      <p class="ai-dim">You can change these choices anytime in Settings.</p>
    </form>`;
}

/** In the setup, after each account: what is connected now, and the way on. @param {{ type: Part, label: string, ai?: string }[]} accounts @param {string} newest @param {Part[]} [missing]   What was wanted too, and did not work @param {boolean} [already]   It was connected before, and was not added again */
export const renderConnected = (accounts, newest, missing = [], already = false) => `
    <section class="ai-section mail-form" data-step="connected">
      <h3 tabindex="-1">${escapeHtml(newest || 'Your account')} is connected${already ? ' already' : ''}</h3>
      <ul class="mail-connected">
        ${accounts.map(({ type, label, ai }) => `
          <li>${partIcon(type)}<b>${escapeHtml(label)} · ${PART_NAMES[type]}</b>
            <span>${ai === 'agent' ? 'Shared with your agent' : 'Private'}</span>${iconSvg('check', 15)}
          </li>`).join('')}
        ${missing.map((part) => `
          <li class="is-missing">${partIcon(part)}<b>${PART_NAMES[part]}</b>
            <span>Not connected</span><button type="button" class="pill-btn compact" data-mail="add" data-part="${part}">Connect</button>
          </li>`).join('')}
      </ul>
      <div class="mail-actions">
        <button type="button" class="primary-pill" data-mail="continue">Continue</button>
        <button type="button" class="pill-btn" data-mail="add">Add another account</button>
      </div>
      <p class="ai-dim">You can change these choices anytime in Settings.</p>
    </section>`;

/** The same lists later, for an account that is connected. @param {{ id: string, label: string, found: any }} options */
export const renderChooseAgain = ({ id, label, found }) => `
    <form id="mail-form" class="ai-section mail-form" autocomplete="off" data-step="again" data-id="${escapeHtml(id)}">
      <h3 tabindex="-1">${escapeHtml(label)}</h3>
      ${renderFound(found)}
      <div class="mail-actions">
        ${found.mail && !found.mail.folders.length ? '' : '<button type="submit" class="primary-pill">Save</button>'}
        <button type="button" class="text-btn" data-mail="cancel">Cancel</button>
      </div>
    </form>`;

/** The boxes without a tick. @param {HTMLFormElement} form @param {'folders' | 'calendars'} name */
export const leftOutIn = (form, name) => [...form.querySelectorAll(`input[name="${name}"]`)].filter((box) => !box.checked).map((box) => box.value);
/** Whether there is a list of calendars without any tick. @param {HTMLFormElement} form */
export function hasNoCalendar(form) {
  const boxes = [...form.querySelectorAll('input[name="calendars"]')];
  return boxes.length > 0 && boxes.every((box) => !box.checked);
}
