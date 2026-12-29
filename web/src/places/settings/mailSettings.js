/**
 * Mail accounts and calendars in `counterphase serve`. A native dialog outside the app root, so that updates of the
 * feed do not redraw it. A password or private address goes to the server on this computer, and stays in the page only until the account is
 * connected or the person cancels.
 */
import { askRemoval } from './removeDialog.js';
import { NO_LOCK } from '../../shared/accountQuestion.js';
import { iconSvg } from '../../shared/icons.js';
import { escapeHtml } from '../../shared/html.js';
import { mailHelpFor } from '../../shared/mailHelp.js';
export { renderMailHelp } from './accountForms.js';
import { openSignInTab, signInWith, SIGN_IN_NAMES, SIGN_IN_PARTS } from './signInWith.js';
import { fitSignIn, hasNoCalendar, leftOutIn, privacyAnswer, readSignIn, renderChoose, renderChooseAgain, renderConnected, renderMailHelp, renderSentHeaders, renderSetupSignIn, renderShare, renderSignIn } from './accountForms.js';

const time = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

const retryMessage = (message = '') => message.endsWith('Counterphase will try again.') ? message : [message, 'Counterphase will try again.'].filter(Boolean).join(' ');

function accountState({ type, state, message, checkedAt, items, unread }) {
  if (type === 'mail') {
    if (state === 'attention') return message;
    if (state === 'waiting') return retryMessage(message);
    if (state === 'ok') return `${items} ${items === 1 ? 'message' : 'messages'}`;
    return '';
  }
  const lastGood = Number.isFinite(checkedAt) ? ` Last checked at ${time(checkedAt)}.` : '';
  if (state === 'checking' || state === 'new') return '';
  if (state === 'attention') return `${message}${lastGood}`;
  if (state === 'waiting') return retryMessage(message) + lastGood;
  const [one, many] = type === 'calendar' ? ['event', 'events'] : ['message', 'messages'];
  const missing = unread ? ` ${unread === 1 ? 'One event' : `${unread} events`} could not be read.` : '';
  return `${items} ${items === 1 ? one : many} · checked at ${time(checkedAt)}.${missing}`;
}

const CONNECTION_STATUS = {
  ok: ['Connected', 'check'],
  attention: ['Needs attention', ''],
  waiting: ['Waiting to retry', 'clock'],
  checking: ['Checking…', 'clock'],
  new: ['Not checked yet.', 'clock'],
};

function renderAccountGroup(accounts, type, title, canAdd) {
  const group = accounts.filter((account) => account.type === type);
  if (!group.length) return '';
  return `<section class="mail-account-group" aria-label="${title}">
    <h3>${title}</h3>
    <ul class="is-accounts">${group.map((account) => renderAccount(account, canAdd)).join('')}</ul>
  </section>`;
}

/** @param {{ canAdd: boolean, storedIn?: string, cannotAdd?: string, accounts: any[] }} data */
export function renderAccounts({ canAdd, cannotAdd, accounts }) {
  return `
    <section class="ai-section mail-account-list" aria-label="Accounts">
      ${renderAccountGroup(accounts, 'mail', 'Mail', canAdd)}
      ${renderAccountGroup(accounts, 'calendar', 'Calendar', canAdd)}
      <p>Archiving, moving, deleting or marking mail as read updates your real mailbox too. Later sets a message aside until a time you pick, and Save adds it to your Saved list here. Both stay inside Counterphase and don’t change your mailbox.</p>
      <p>Of your calendars Counterphase reads one year back and two years ahead, and it only changes an event when you do that yourself.</p>
      ${accounts.length ? '<p class="ai-dim">Your agent can use shared mail and calendars in your Brief. If it uses a cloud model, the content it reads is sent to the cloud. Counterphase keeps private items out of these requests.</p>' : ''}
      ${accounts.some(({ ai, aiAnswered }) => aiAnswered && ai !== 'agent') ? `<p class="ai-dim">Counterphase won’t ask your agent to read an account that you don’t share. ${NO_LOCK}</p>` : ''}
      ${canAdd ? '' : `<p class="ai-problem">${escapeHtml(cannotAdd || '')} So no mail account or calendar can be added.</p>`}
    </section>
  `;
}

/** Mail and calendar can have different existing permissions. */
function renderAgentChoice({ id, type, label, ai, aiAnswered }) {
  const account = escapeHtml(id);
  return `<label class="mail-agent"><input type="checkbox" class="switch" role="switch" id="mail-agent-${account}" data-account="${account}" aria-label="Mark as private · ${escapeHtml(label)} · ${escapeHtml(type)}"${aiAnswered && ai === 'agent' ? '' : ' checked'} /> Mark as private</label>`;
}

function renderLastCheck(at) {
  const checked = new Date(at);
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(checked);
  return `<p class="ai-dim">Last checked successfully <time datetime="${checked.toISOString()}">${escapeHtml(when)}</time></p>`;
}

function renderAccount(account, canAdd) {
  const id = escapeHtml(account.id);
  const [status, icon] = CONNECTION_STATUS[account.state] || CONNECTION_STATUS.new;
  const detail = accountState(account);
  const mail = account.type === 'mail';
  const attention = account.state === 'attention';
  const canReconnect = attention || (mail && canAdd);
  return `
    <li class="mail-account">
      <div class="mail-account-head">
        <strong>${escapeHtml(account.label)}</strong>
        <span class="mail-account-status" data-state="${escapeHtml(account.state)}">${icon ? iconSvg(icon, 15) : ''}${status}</span>
      </div>
      ${detail ? `<p class="${account.state === 'attention' ? 'ai-problem' : 'ai-dim'}">${escapeHtml(detail)}</p>` : ''}
      ${mail && Number.isFinite(account.checkedAt) ? renderLastCheck(account.checkedAt) : ''}
      ${renderAgentChoice(account)}
      <div class="mail-actions">
        ${canReconnect && account.signsInWith ? `<button type="button" class="${attention ? 'primary-pill' : 'pill-btn'} compact" data-mail="sign-in-again" data-id="${id}" data-type="${escapeHtml(account.type)}" data-provider="${escapeHtml(account.signsInWith)}" data-address="${escapeHtml(account.address || '')}">${attention ? 'Sign in again' : 'Reconnect'}</button>`
    : canReconnect ? `<button type="button" class="${attention ? 'primary-pill' : 'pill-btn'} compact" data-mail="again" data-id="${id}" data-type="${escapeHtml(account.type)}" data-label="${escapeHtml(account.label)}" data-answered="${account.aiAnswered ? 'yes' : ''}">${attention ? 'Enter details again' : 'Reconnect'}</button>` : ''}
        ${account.choosesParts ? `<button type="button" class="pill-btn compact" data-mail="choose" data-id="${id}" data-label="${escapeHtml(account.label)}">${account.type === 'calendar' ? 'Choose calendars' : 'Choose folders'}</button>` : ''}
        <button type="button" class="pill-btn compact" data-mail="check" data-id="${id}" ${account.state === 'checking' ? 'disabled' : ''}>Check now</button>
        <button type="button" class="pill-btn compact" data-mail="remove" data-id="${id}" data-label="${escapeHtml(account.label)}">Remove</button>
      </div>
    </li>`;
}

const RECONNECT_APP_PASSWORD_NOTE = 'If your provider uses app passwords, create one and use it here instead of your usual password.';

/** @typedef {{ id: string, label: string, aiAnswered?: boolean }} Replaced */
/** @param {{ storedIn?: string, replaces?: Replaced }} options */
export function renderMailForm({ storedIn = '', replaces }) {
  return renderForm({
    type: 'mail', title: 'Connect your mail', example: 'Home', storedIn, replaces,
    intro: replaces ? RECONNECT_APP_PASSWORD_NOTE : 'Use an app password, which you create on your mail provider’s website. Outlook and Hotmail do not work yet.',
    fields: `
      <label>Email address <input name="address" type="email" required maxlength="200" autocomplete="off" spellcheck="false" /></label>
      <div id="mail-help" role="status" data-for=""></div>
      <label>App password <input name="password" type="password" required maxlength="300" autocomplete="off" /></label>
      ${replaces ? '' : renderSentHeaders(false)}`,
    details: `<details>
        <summary>Server details</summary>
        <label>IMAP server <input name="host" maxlength="253" spellcheck="false" autocapitalize="off" placeholder="Found from the address" /></label>
        <label>Port <input name="port" inputmode="numeric" maxlength="5" placeholder="993" /></label>
        <label>User name <input name="user" maxlength="300" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="The email address" /></label>
        <label>Server for sending <input name="smtpHost" maxlength="253" spellcheck="false" autocapitalize="off" placeholder="Found from the IMAP server" /></label>
        <label>Port for sending <input name="smtpPort" inputmode="numeric" maxlength="5" placeholder="465 or 587" /></label>
      </details>`,
  });
}

/** @param {{ storedIn?: string, replaces?: Replaced, way?: string, ai?: string }} options   `ai` is what was chosen before another way was */
export function renderCalendarForm({ storedIn = '', replaces, way = 'web', ai }) {
  const ways = [['web', 'Web address'], ['dav', 'Calendar server'], ['file', 'File']];
  const choice = `<div class="mail-actions" role="group" aria-label="Where the calendar comes from">${ways.map(([id, label]) => `<button type="button" class="pill-btn" data-mail="calendar-way" data-way="${id}" aria-pressed="${way === id}">${label}</button>`).join('')}</div>`;
  const form = renderCalendarWay(way, { storedIn, replaces, ai });
  return form.replace('<!-- ways -->', choice);
}

function renderCalendarWay(way, { storedIn, replaces, ai }) {
  if (way === 'dav') {
    return renderForm({
      type: 'calendar', title: 'Connect a calendar server', example: 'Home', storedIn, replaces, ai,
      intro: replaces ? RECONNECT_APP_PASSWORD_NOTE : 'Connect a CalDAV calendar to view and edit events. If your calendar service requires an app password, create one in your account settings.',
      fields: `<input type="hidden" name="kind" value="dav" />
        <label>Server <input name="url" required maxlength="1000" placeholder="caldav.icloud.com" spellcheck="false" autocapitalize="off" autocomplete="off" /></label>
        <label>User name <input name="user" required maxlength="300" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="Often your email address" /></label>
        <label>App password <input name="password" type="password" required maxlength="1000" autocomplete="off" /></label>`,
    });
  }
  if (way === 'file') {
    return renderForm({
      type: 'calendar', title: 'Add a calendar file', example: 'School', storedIn: '', replaces, ai,
      intro: 'A file that ends in .ics, saved from another calendar. It is read-only here, and does not change by itself.',
      fields: '<label>File <input name="file" type="file" accept=".ics,text/calendar" required /></label>',
    });
  }
  return renderForm({
    type: 'calendar', title: 'Connect a calendar', example: 'Family', storedIn, replaces, ai,
    intro: 'Use the private address for subscribing, from the sharing settings of your calendar. It often ends in .ics. Anyone who has it can read the calendar, so it is treated like a password.',
    fields: '<label>Private address <input name="url" type="password" required maxlength="1000" autocomplete="off" /></label>',
  });
}

function renderForm({ type, title, example, intro, fields, details = '', storedIn, replaces, ai }) {
  return `
    <form id="mail-form" class="ai-section mail-form" autocomplete="off" data-type="${type}" ${replaces ? `data-id="${escapeHtml(replaces.id)}"` : ''}>
      ${type === 'calendar' ? '<!-- ways -->' : ''}
      <h3>${replaces ? `Connect ${escapeHtml(replaces.label)} again` : title}</h3>
      ${replaces?.aiAnswered ? '' : renderShare([type], { [type]: ai })}
      <p class="ai-dim">${intro}</p>
      ${fields}
      ${replaces ? '' : `<label>Name in Counterphase <input name="label" maxlength="40" placeholder="For example ${example}" /></label>`}
      ${details}
      <div class="mail-actions">
        <button type="submit" class="primary-pill">Connect</button>
        <button type="button" class="text-btn" data-mail="cancel">Cancel</button>
      </div>
      <p class="ai-dim">${storedIn ? `The details are kept in ${escapeHtml(storedIn)}, not in Counterphase’s files.` : ''}</p>
    </form>`;
}

/**
 * @param {{ part?: 'mail' | 'calendar' | 'account', offers?: ('mail' | 'calendar')[], call: (path: string, payload?: unknown) => Promise<any>, onChange: () => void, onContinue?: () => void }} options   `part` opens the form at once. `offers` are the parts of Counterphase that are on. With `onContinue` it is a step of the setup: one thing at a time, and then on
 */
/** `chosen`: what the start already asked the person to connect. */
/** A connect that is still on its way, from any dialog: a second press, or a dialog opened again meanwhile, waits for it. */
let connecting = null;

export async function openMailSettings({ part, reconnect = null, offers = ['mail', 'calendar'], chosen = [], setup = null, call, onChange, onContinue }) {
  if (document.querySelector('.ai-dialog')) return;
  const isStep = Boolean(part && (setup || onContinue));
  let unsubscribe;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog mail-dialog';
  dialog.setAttribute('aria-labelledby', 'mail-dialog-title');
  dialog.innerHTML = `
    <div class="ai-dialog-inner">
      <div class="ai-dialog-head"><h2 id="mail-dialog-title">Mail and calendar</h2>${isStep ? '' : '<button type="button" class="text-btn" data-mail="close">Done</button>'}</div>
      <p class="ai-problem" id="mail-problem" role="alert" hidden></p>
      <p class="ai-dim" id="mail-said" role="status"></p>
      <div id="mail-accounts" ${isStep ? 'hidden' : ''}><p class="ai-dim">Loading…</p></div>
      <div id="mail-add"></div>
    </div>`;
  const list = dialog.querySelector('#mail-accounts');
  const add = dialog.querySelector('#mail-add');
  const problem = dialog.querySelector('#mail-problem');
  const said = dialog.querySelector('#mail-said');
  let data = null;
  /** The sign-in details and what was found with them, between the two steps. */
  let pending = null;
  let timer = null;
  let lastAddress = '';
  /** The accounts that this form added, for the setup. @type {string[]} */
  const connectedNow = [];
  let checking = null;
  /** Whether something was connected since this opened. */
  let hasConnected = false;
  /** Which of Google and Microsoft can be signed in with here, and how to stop waiting for one. */
  let canSignIn = {};
  let stopSignIn = null;
  // The page's single-key shortcuts must not act on the feed behind the dialog.
  // In the setup Escape is the page's own way back.
  dialog.addEventListener('keydown', (event) => { if (!setup || event.key !== 'Escape') event.stopPropagation(); });
  dialog.addEventListener('close', () => {
    window.clearTimeout(timer);
    unsubscribe?.();
    pending = null;
    stopSignIn?.();
    dialog.remove();
  });

  async function removeAccount(id, label) {
    const type = data.accounts.find((one) => one.id === id)?.type || 'mail';
    problem.hidden = true;
    try {
      const count = await call(`/api/sources/removal?id=${encodeURIComponent(`${type}:${id}`)}`);
      const isRemoved = await askRemoval({ label, type, count }, (choice) => call('/api/mail/remove', { id, ...choice }));
      if (isRemoved && await load('/api/mail/accounts')) onChange();
    } catch (err) {
      problem.textContent = err.message;
      problem.hidden = false;
    }
  }

  async function load(path, payload) {
    window.clearTimeout(timer);
    problem.hidden = true;
    try {
      data = await call(path, payload);
    } catch (err) {
      problem.textContent = err.message;
      problem.hidden = false;
      problem.scrollIntoView({ block: 'nearest' });
      return false;
    }
    list.innerHTML = renderAccounts(data);
    if (checking) {
      const account = data.accounts.find(({ id }) => id === checking);
      if (account?.state === 'checking') said.textContent = 'Checking…';
      else {
        said.textContent = CONNECTION_STATUS[account?.state]?.[0] || '';
        list.querySelector(`[data-mail="check"][data-id="${CSS.escape(checking)}"]`)?.focus();
        checking = null;
      }
    }
    if (!isStep && !add.querySelector('form')) showButton();
    if (payload !== undefined) {
      hasConnected ||= path === '/api/mail/accounts';
      onChange();
    }
    if (data.accounts.some(({ state }) => state === 'checking')) {
      timer = window.setTimeout(async () => {
        if (await load('/api/mail/accounts') && !data.accounts.some(({ state }) => state === 'checking')) onChange();
      }, 1000);
    }
    return true;
  }

  async function allowAgent(account, checkbox) {
    const isAllowed = !checkbox.checked;
    checkbox.disabled = true;
    said.textContent = '';
    try {
      const { message = '' } = await call('/api/choices/account', { account, ai: isAllowed ? 'agent' : 'none' });
      if (await load('/api/mail/accounts')) onChange();
      said.textContent = message;
      dialog.querySelector(`[data-account="${CSS.escape(account)}"]`)?.focus();
    } catch (err) {
      checkbox.checked = isAllowed;
      problem.textContent = err.message;
      problem.hidden = false;
    } finally {
      checkbox.disabled = false;
    }
  }

  /** The setup shows what is connected on the page itself. The form stays, unable to be sent again, until that is there. */
  async function finishSetup(newest, missing, already) {
    pending = null;
    const button = add.querySelector('[type="submit"]');
    if (button) button.disabled = true;
    await setup.done({
      addresses: Object.fromEntries(data.accounts.filter(({ id }) => connectedNow.includes(id)).map(({ type, id }) => [`${type}:${id}`, lastAddress])),
      sources: connectedNow.map((id) => data.accounts.find((one) => one.id === id)).filter(Boolean).map(({ type, id }) => `${type}:${id}`),
      said: already ? `${newest} is connected already.` : missing.map((part) => `Your ${part} isn’t connected yet.`).join(' '),
    });
    if (dialog.open) dialog.close();
  }
  /** What comes after a form: in the setup the way on, and otherwise the list with its buttons. */
  function showNext(newest = '', missing = [], already = false) {
    if (setup) return void finishSetup(newest, missing, already);
    if (!isStep || !data.canAdd) {
      if (already) said.textContent = `${newest} is connected already.`;
      return showButton();
    }
    pending = null;
    if (!data.accounts.length) return dialog.close();
    add.innerHTML = renderConnected(data.accounts, newest, missing, already);
    add.querySelector('h3').focus();
    return undefined;
  }
  function showButton() {
    pending = null;
    if (stopSignIn) return;
    const signIns = Object.keys(SIGN_IN_NAMES).filter((provider) => canSignIn[provider] && SIGN_IN_PARTS[provider].some((one) => offers.includes(one)));
    add.innerHTML = data.canAdd
      ? `<div class="mail-actions">
           ${signIns.map((provider) => `<button type="button" class="primary-pill" data-mail="sign-in" data-provider="${provider}">Sign in with ${SIGN_IN_NAMES[provider]}</button>`).join('')}
           <button type="button" class="${signIns.length ? 'pill-btn' : 'primary-pill'}" data-mail="add">Connect an account</button>
           ${offers.includes('calendar') ? '<button type="button" class="pill-btn" data-mail="add-calendar">Add a calendar by address or file</button>' : ''}
         </div>`
      : '';
  }

  /**
   * Signing in with Google or Microsoft in another tab, for a new account or one that needs it again. What happens is said here,
   * and the list shows the account when it is connected. New accounts are private, as with every other way.
   * @param {'google' | 'microsoft'} provider @param {Window | null} tab @param {{ id: string, type: 'mail' | 'calendar', address?: string } | null} [again]
   */
  async function signIn(provider, tab, again = null) {
    if (stopSignIn) return void tab?.close();
    let isStopped = false;
    stopSignIn = () => { isStopped = true; };
    problem.hidden = true;
    const name = SIGN_IN_NAMES[provider];
    add.innerHTML = `<section class="ai-section mail-form" aria-labelledby="mail-sign-in-title"><h3 id="mail-sign-in-title" tabindex="-1">${again ? `Sign in to ${name} again` : `Sign in with ${name}`}</h3>
      <p class="ai-dim" id="mail-sign-in-said" role="status"></p><p id="mail-sign-in-link"></p>
      <div class="mail-actions"><button type="button" class="text-btn" data-mail="sign-in-stop">Stop</button></div></section>`;
    add.querySelector('h3').focus();
    const result = await signInWith({
      provider, parts: offers, call, tab, reconnect: again, isStopped: () => isStopped,
      onStep({ state, text, url }) {
        const line = add.querySelector('#mail-sign-in-said');
        if (!line) return;
        line.textContent = state === 'failed' ? '' : text;
        add.querySelector('#mail-sign-in-link').innerHTML = state === 'waiting' && url ? `<a class="link" data-open-browser href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open the sign-in page again</a>` : '';
      },
    });
    stopSignIn = null;
    if (!dialog.isConnected) return;
    if (result.ok) {
      hasConnected = true;
      await load('/api/mail/accounts');
      onChange();
      said.textContent = result.text;
    } else showProblem(result.text);
    showButton();
  }

  /** Default another account from Manage to Mail when a mailbox is already connected. */
  function showSignIn(only = '') {
    if (setup) {
      add.innerHTML = renderSetupSignIn({ provider: setup.provider, use: setup.choice(), readsAgent: setup.readsAgent(), storedIn: data.storedIn });
      fitSignIn(add.querySelector('form'));
      // The heading of the page has the focus, and says where the person is.
      void waitForConnect(add.querySelector('form'));
      return;
    }
    const has = (type) => data.accounts.some((account) => account.type === type);
    const anotherMailbox = !part && offers.includes('mail') && has('mail');
    const wanted = only ? [only]
      : anotherMailbox ? ['mail']
      : part === 'account' && data.accounts.length ? offers
      : offers.filter((type) => type === part || !has(type));
    const asked = !only && isStep && chosen.some((type) => offers.includes(type));
    add.innerHTML = renderSignIn({ offers, wanted: (asked ? chosen.filter((type) => offers.includes(type)) : wanted.length ? wanted : offers), storedIn: data.storedIn, asked });
    // What failed a moment ago is for the same address.
    if (only) add.querySelector('[name="address"]').value = lastAddress;
    fitSignIn(add.querySelector('form'));
    add.querySelector(only && lastAddress ? '[name="password"]' : '[name="address"]').focus();
    void waitForConnect(add.querySelector('form'));
  }
  function showProblem(message) {
    problem.textContent = message;
    problem.hidden = false;
    problem.scrollIntoView({ block: 'nearest' });
    // A field the message names must be in sight and ready to type in.
    const host = message.includes('Server details') && add.querySelector('form [name="host"]');
    if (host) {
      host.closest('details').open = true;
      host.focus();
    }
  }
  /** Puts back what was typed, also the password. */
  function backToSignIn() {
    const { fields } = pending;
    showSignIn();
    const form = add.querySelector('form');
    for (const { name, type, value, checked } of fields) {
      if (setup && name === 'part') continue;
      for (const field of form.querySelectorAll(`[name="${name}"]`)) {
        if (type !== 'checkbox') field.value = value;
        else if (field.value === value) field.checked = checked;
      }
    }
    problem.hidden = true;
    fitSignIn(form);
    if (setup) form.elements.address.focus();
  }

  async function look(form) {
    const details = readSignIn(form);
    if (!Object.keys(details).length) return showProblem('Choose what to connect.');
    const found = await busy(form, () => call('/api/mail/look', details));
    if (!found || !form.isConnected) return undefined;
    if (setup && offers.some(type => Boolean(details[type]) !== Boolean(setup.choice()[type]))) return undefined;
    const parts = Object.keys(details).filter((type) => !found[type].problem);
    if (!parts.length) return showProblem([...new Set(Object.values(found).map((one) => one.problem))].join(' '));
    const canRestore = Boolean(data.missingAccounts && parts.includes('mail'));
    if (canRestore) found.mail.leftOut = found.mail.folders.map(({ id }) => id);
    pending = { details, found, parts, canRestore, fields: [...form.elements].filter(({ name }) => name).map(({ name, type, value, checked }) => ({ name, type, value, checked })) };
    // The setup asked everything on one page. Only what didn't work, or older mail to bring back, needs another look.
    if (setup && !canRestore && !Object.values(found).some((one) => one?.problem)) return connectAll(form, { isDirect: true });
    return showChoose();
  }
  function showChoose(more = {}) {
    add.innerHTML = renderChoose({ ...pending, ...more, setup: Boolean(setup) });
    add.querySelector('h3').focus();
  }
  /** Only the part that failed, with what was chosen for the others left as it is. */
  async function retry(form, type) {
    const user = form.elements.calendarUser?.value.trim();
    if (type === 'calendar' && user) pending.details.calendar.user = user;
    const answers = new FormData(form);
    for (const [one, name] of [['mail', 'folders'], ['calendar', 'calendars']]) if (pending.parts.includes(one)) pending.found[one] = { ...pending.found[one], leftOut: leftOutIn(form, name) };
    const chosen = Object.fromEntries(pending.parts.map((one) => [one, privacyAnswer(form)]));
    const sentHeaders = Boolean(form.elements.sentHeaders?.checked);
    const found = await busy(form, () => call('/api/mail/look', { [type]: pending.details[type] }));
    if (!found || !form.isConnected || !pending) return;
    pending.found[type] = found[type];
    if (!found[type].problem) pending.parts = Object.keys(pending.details).filter((one) => one === type || pending.parts.includes(one));
    showChoose({ name: String(answers.get('label') || ''), chosen, sentHeaders });
  }
  /** Mail first. What is connected stays, also when the other one fails. */
  async function connectAll(form, { isDirect = false } = {}) {
    if (!isDirect && hasNoCalendar(form)) return showProblem('Choose at least one calendar.');
    const answers = new FormData(form);
    const name = isDirect ? '' : String(answers.get('label') || '');
    const { address } = pending.details.mail || { address: pending.fields.find((field) => field.name === 'address').value };
    const shared = setup ? (setup.readsAgent() ? 'agent' : 'none') : privacyAnswer(form);
    const chosen = Object.fromEntries(pending.parts.map((type) => [type, shared]));
    const sentHeaders = Boolean(form.elements.sentHeaders?.checked);
    const leftOut = isDirect ? { mail: pending.found.mail?.leftOut || [], calendar: pending.found.calendar?.leftOut || [] }
      : { mail: leftOutIn(form, 'folders'), calendar: leftOutIn(form, 'calendars') };
    lastAddress = address;
    const restoreMail = pending.canRestore && answers.get('restoreMail') === 'on';
    const restoreFolders = answers.getAll('folders');
    let already = null;
    for (const type of [...pending.parts]) {
      const before = data.accounts.map(({ id }) => id);
      const isConnected = await busy(form, () => load('/api/mail/accounts', { type, ...pending.details[type], label: name || mailHelpFor(address)?.name || address.split('@')[1], ai: chosen[type], leftOut: leftOut[type], ...(type === 'mail' ? { sentHeaders, ...(restoreMail ? { restoreMail, restoreFolders } : {}) } : {}) }));
      if (!form.isConnected || !pending) return undefined;
      if (!isConnected) {
        const isOther = pending.parts.length < Object.keys(chosen).length;
        pending.found[type] = { ...pending.found[type], leftOut: leftOut[type] };
        return isOther ? showChoose({ name, chosen, sentHeaders }) : undefined;
      }
      // The server answers with the account it has already instead of adding the same mailbox twice.
      if (data.existing) already = data.accounts.find(({ id }) => id === data.existing) || null;
      connectedNow.push(...data.accounts.map(({ id }) => id).filter((id) => !before.includes(id)));
      setup?.connected(type);
      pending.parts = pending.parts.filter((one) => one !== type);
    }
    if (already) return showNext(already.label, [], true);
    return showNext(name || mailHelpFor(address)?.name || address.split('@')[1], Object.keys(pending.found).filter((type) => pending.found[type].problem));
  }

  async function chooseAgain({ id, label }) {
    problem.hidden = true;
    said.textContent = 'Checking…';
    try {
      add.innerHTML = renderChooseAgain({ id, label, found: await call('/api/mail/look', { id }) });
      add.querySelector('h3').focus();
    } catch (err) {
      showProblem(err.message);
    }
    said.textContent = '';
  }
  async function saveAgain(form) {
    if (hasNoCalendar(form)) return showProblem('Choose at least one calendar.');
    const isSaved = await busy(form, () => load('/api/mail/leave-out', { id: form.dataset.id, leftOut: [...leftOutIn(form, 'folders'), ...leftOutIn(form, 'calendars')] }));
    if (!isSaved) return;
    showButton();
    list.querySelector(`[data-mail="choose"][data-id="${CSS.escape(form.dataset.id)}"]`)?.focus();
  }

  /** Says that it is busy, and leaves the form as it was when it did not work. @template T @param {HTMLFormElement} form @param {() => Promise<T>} work */
  async function busy(form, work) {
    const button = form.querySelector('[type="submit"]');
    const { textContent } = button;
    const hadFocus = document.activeElement === button;
    problem.hidden = true;
    button.disabled = true;
    button.textContent = 'Checking…';
    const running = (async () => work())();
    const done = running.catch(() => {});
    connecting = done;
    try {
      return await running;
    } catch (err) {
      showProblem(err.message);
      return undefined;
    } finally {
      if (connecting === done) connecting = null;
      button.disabled = false;
      button.textContent = textContent;
      // A button that is off loses the focus, and the keyboard would start at the top of the page again.
      if (hadFocus && button.isConnected && document.activeElement === document.body) button.focus();
    }
  }

  /** Keeps a form's button off until the connect on its way has answered. @param {HTMLFormElement} form */
  async function waitForConnect(form) {
    const button = form.querySelector('[type="submit"]');
    if (!button || !connecting) return;
    button.disabled = true;
    while (connecting) await connecting;
    button.disabled = false;
  }

  let replacing;
  function showForm(type, replaces, way) {
    // A new account starts as used in the Brief. One that is connected again keeps the cautious answer, as it was never given.
    const ai = way ? privacyAnswer(add) : replaces ? 'none' : 'agent';
    replacing = replaces;
    add.innerHTML = (type === 'calendar' ? renderCalendarForm : renderMailForm)({ storedIn: data.storedIn, replaces, way, ai });
    add.querySelector('input:not([type="hidden"])').focus();
    void waitForConnect(add.querySelector('form'));
  }

  /** In the setup, back to the page or to what is connected already. */
  function leaveForm() {
    problem.hidden = true;
    if (setup) return void setup.leave();
    if (isStep && !hasConnected) dialog.close();
    else {
      showNext();
      if (replacing) list.querySelector(`[data-mail="again"][data-id="${CSS.escape(replacing.id)}"]`)?.focus();
      replacing = null;
    }
  }

  const STEPS = { 'sign-in': look, choose: connectAll, again: saveAgain };
  async function submit(form) {
    if (form.querySelector('[type="submit"]').disabled) return;
    // One connect at a time: a form from a dialog opened again meanwhile waits until the first has answered.
    if (connecting) return void waitForConnect(form);
    if (STEPS[form.dataset.step]) return void (await STEPS[form.dataset.step](form));
    const payload = { type: form.dataset.type, ...(form.dataset.id ? { id: form.dataset.id } : {}), ...Object.fromEntries(new FormData(form)) };
    if (form.elements.ai) payload.ai = privacyAnswer(form);
    if (payload.type === 'mail' && !payload.id) payload.sentHeaders = Boolean(form.elements.sentHeaders?.checked);
    if (payload.file instanceof File) {
      Object.assign(payload, { name: payload.file.name, text: await payload.file.text() });
      delete payload.file;
    }
    if (await busy(form, () => load('/api/mail/accounts', payload))) {
      const already = !payload.id && data.existing && data.accounts.find(({ id }) => id === data.existing);
      showNext(already ? already.label : payload.label, [], Boolean(already));
      if (payload.id) list.querySelector(`[data-mail="again"][data-id="${CSS.escape(payload.id)}"]`)?.focus();
    }
  }

  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit(event.target);
  });
  dialog.addEventListener('click', (event) => {
    if (!setup && event.target === dialog) return dialog.close();
    const button = event.target.closest('[data-mail]');
    if (!button) return undefined;
    const { mail: action, id, label, type } = button.dataset;
    if (action === 'close') dialog.close();
    else if (action === 'add') {
      if (isStep) part = 'account';
      showSignIn(button.dataset.part);
    }
    else if (action === 'retry') void retry(button.form, type);
    else if (action === 'back') backToSignIn();
    else if (action === 'choose') void chooseAgain({ id, label });
    else if (action === 'tick-all') tickAll(button);
    else if (action === 'add-calendar') showForm('calendar');
    else if (action === 'calendar-way') showForm('calendar', replacing, button.dataset.way);
    else if (action === 'again') {
      const account = data?.accounts?.find((one) => one.id === id);
      showForm(type, { id, label, aiAnswered: button.dataset.answered === 'yes' }, type === 'calendar' && account?.choosesParts ? 'dav' : undefined);
    }
    else if (action === 'cancel') leaveForm();
    // The tab opens now, while the click counts: a browser blocks one that opens after waiting for the server.
    else if (action === 'sign-in') void signIn(/** @type {any} */ (button.dataset.provider), openSignInTab());
    else if (action === 'sign-in-again') void signIn(/** @type {any} */ (button.dataset.provider), openSignInTab(), { id, type: /** @type {any} */ (type), address: button.dataset.address });
    else if (action === 'sign-in-stop') stopSignIn?.();
    else if (action === 'continue') {
      dialog.close();
      onContinue();
    }
    else if (action === 'check' && !checking) {
      checking = id;
      button.disabled = true;
      said.textContent = 'Checking…';
      void load('/api/mail/check', { id }).then((ok) => {
        if (ok) return;
        checking = null;
        said.textContent = '';
        button.disabled = false;
      });
    }
    else if (action === 'remove') void removeAccount(id, label);
    return undefined;
  });
  dialog.addEventListener('input', (event) => {
    if (event.target.name !== 'address') return undefined;
    if (event.target.form.dataset.step) return fitSignIn(event.target.form);
    const help = dialog.querySelector('#mail-help');
    const found = mailHelpFor(event.target.value);
    // Not at every letter: a screen reader would say it again.
    if (help.dataset.for === (found?.name || '')) return undefined;
    help.dataset.for = found?.name || '';
    help.innerHTML = renderMailHelp(event.target.value);
    return undefined;
  });
  dialog.addEventListener('change', (event) => {
    const { account } = event.target.dataset;
    if (account) void allowAgent(account, event.target);
    const { name, value, checked, form } = event.target;
    if (setup && name === 'part') return setup.choose({ ...setup.choice(), [value]: checked });
    if (setup && name === 'readsAgent') return setup.chooseAgent(checked);
    if (name === 'part') fitSignIn(form);
    return undefined;
  });
  if (setup) {
    // Not `show()`, which takes the focus from the heading of the setup's page.
    dialog.setAttribute('open', '');
    setup.host.append(dialog);
    unsubscribe = setup.subscribe(() => {
      if (!dialog.isConnected) {
        unsubscribe?.();
        return dialog.close();
      }
      const form = add.querySelector('[data-step="sign-in"]');
      if (!form) return;
      const use = setup.choice();
      for (const field of form.querySelectorAll('[name="part"]')) field.checked = Boolean(use[field.value]);
      form.elements.readsAgent.checked = setup.readsAgent();
      fitSignIn(form);
    });
  } else {
    document.body.append(dialog);
    dialog.showModal();
  }
  canSignIn = await call('/api/sign-in/options').catch(() => ({}));
  if (await load('/api/mail/accounts')) {
    if (reconnect) {
      const found = data.accounts.find((account) => account.id === reconnect.id) || reconnect;
      // An account joined by signing in comes back the same way: its own button opens the sign-in page, from the person's click.
      const again = found.signsInWith && list.querySelector(`[data-mail="sign-in-again"][data-id="${CSS.escape(found.id || '')}"]`);
      if (again) return void again.focus();
      const way = found.type === 'calendar' && found.choosesParts ? 'dav' : undefined;
      showForm(found.type || 'mail', { id: found.id, label: found.label || 'Account', aiAnswered: Boolean(found.aiAnswered) }, way);
    } else if (part && data.canAdd) showSignIn();
  }
}

/** All of them, or none when all have one. */
function tickAll(button) {
  const boxes = [...button.closest('fieldset').querySelectorAll('input[type="checkbox"]')];
  const isOn = !boxes.every((box) => box.checked);
  for (const box of boxes) box.checked = isOn;
}
