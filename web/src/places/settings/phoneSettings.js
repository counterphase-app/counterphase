/**
 * The iPhone connection of `counterphase serve`: turn it on, show the pairing code, see who is connected, unpair.
 *
 * The pairing code holds the key to the lists on this computer. It is drawn here from a pattern the server sends, shown
 * for a short time, and never written as text. A native dialog outside the app root, like the AI settings.
 */
import { escapeHtml } from '../../shared/html.js';
import { PHONE_APP_AVAILABLE } from '../../shared/release.js';

const AWAY_NOTE =
  'New items and your choices travel only while this computer is awake and Counterphase is running. When it sleeps or is switched off, your iPhone keeps what it has and shows nothing new. Choices you make there wait until it is back.';

/**
 * @param {any} status  What `/api/phone/status` answers
 * @param {{ now?: number, code?: { rows: string[], secondsLeft: number } | null, codeSeen?: boolean, offersPairing?: boolean }} [options]
 */
export function renderPhoneSettings(status, { now = Date.now(), code = null, codeSeen = false, offersPairing = PHONE_APP_AVAILABLE } = {}) {
  const isOn = status.state !== 'off';
  const isPaired = status.devices.length > 0;
  return `
    <section class="ai-section" aria-label="Connection">
      <p class="${status.state === 'problem' ? 'ai-problem' : ''}" role="status"><strong>${escapeHtml(status.message)}</strong></p>
      ${isOn || !offersPairing ? '' : `<p>See the same items on your iPhone. Save, dismiss or undo on one side and the other follows.</p>${renderAddresses(status, isPaired)}`}
      ${
        isOn && status.state !== 'problem'
          ? `<p class="ai-dim">${isTailscale(status) ? 'Connected through Tailscale, at home and away.' : 'Works while your iPhone is on the same network as this computer.'}</p>`
          : ''
      }
      <p class="ai-dim">${AWAY_NOTE}</p>
    </section>
    ${isPaired ? renderDevices(status.devices, now) : ''}
    ${offersPairing && isOn && status.state !== 'problem' ? renderPairing({ code, codeSeen, isPaired }) : ''}
    ${
      isOn || isPaired
        ? `<section class="ai-section" aria-label="Stop">
             <div class="ai-row">
               ${isOn ? '<button type="button" class="pill-btn compact" id="phone-off">Turn off</button>' : '<span></span>'}
               <button type="button" class="pill-btn compact" id="phone-unpair">Unpair all iPhones…</button>
             </div>
             <p class="ai-dim">Turn off stops the connection and keeps the pairing. Unpair makes a new key, so no iPhone and no old code can connect again.</p>
           </section>`
        : ''
    }
  `;
}

function isTailscale({ address, addresses }) {
  return addresses.some(({ host, kind }) => host === address && kind === 'tailscale');
}

function renderAddresses({ addresses }, isPaired) {
  if (!addresses.length) {
    return '<p class="ai-problem">This computer has no private network connection now. Connect it to your Wi-Fi or to Tailscale, then open this again.</p>';
  }
  return `
    <fieldset class="phone-addresses">
      <legend>How should your iPhone reach this computer?</legend>
      ${addresses
        .map(
          ({ host, kind, label }, index) => `
        <label><input type="radio" name="phone-address" value="${escapeHtml(host)}" ${index === 0 ? 'checked' : ''} />
          <span>${escapeHtml(label)} <span class="ai-dim">${escapeHtml(host)} · ${kind === 'tailscale' ? 'also away from home, with Tailscale on your iPhone' : 'only while both are on this network'}</span></span></label>`,
        )
        .join('')}
    </fieldset>
    ${isPaired ? '<p class="ai-dim">With another address than before, scan the code again.</p>' : ''}
    <div class="ai-row"><button type="button" class="pill-btn" id="phone-on">Turn on</button></div>
    <p class="ai-dim">Counterphase then accepts an encrypted connection on this private address only. Your computer may ask whether it may.</p>`;
}

function renderDevices(devices, now) {
  return `
    <section class="ai-section" aria-label="Your iPhone">
      <h3>Your iPhone</h3>
      <ul class="ai-learnt">${devices
        .map(({ name, connected, lastSeen }) => `<li><strong>${escapeHtml(name)}</strong>${connected ? 'Connected now' : `Last connected ${escapeHtml(ago(lastSeen, now))}`}</li>`)
        .join('')}</ul>
    </section>`;
}

function renderPairing({ code, codeSeen, isPaired }) {
  if (!code) {
    return `
      <section class="ai-section" aria-label="Pairing code">
        ${isPaired ? '' : '<h3>Pair your iPhone</h3><p>Open Counterphase on your iPhone, choose “Scan QR code”, then show the code here.</p>'}
        ${codeSeen ? '<p class="ai-dim" role="status">The code is hidden again.</p>' : ''}
        <div class="ai-row"><button type="button" class="pill-btn compact" id="phone-code">${codeSeen ? 'Show the code again' : isPaired ? 'Pair another iPhone' : 'Show the code'}</button></div>
        <p class="ai-dim">An iPhone follows one computer. If it is paired with the Counterphase app on a Mac, this code replaces that pairing.</p>
      </section>`;
  }
  return `
    <section class="ai-section" aria-label="Pairing code">
      <h3>Scan this with Counterphase on your iPhone</h3>
      ${renderCode(code.rows)}
      <p class="ai-dim">Hidden in <span id="phone-seconds">${code.secondsLeft}</span> seconds. The code works like a password: let nobody photograph it.</p>
      <div class="ai-row"><button type="button" class="pill-btn compact" id="phone-hide">Hide now</button></div>
    </section>`;
}

/** Dark on white in every theme, with the empty border a camera needs. */
export function renderCode(rows) {
  const path = rows.map((row, y) => [...row.matchAll(/1+/g)].map((run) => `M${run.index + 4} ${y + 4}h${run[0].length}v1h-${run[0].length}z`).join('')).join('');
  const size = rows.length + 8;
  return `<svg class="phone-code" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="Pairing code for your iPhone"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${path}"/></svg>`;
}

function ago(time, now) {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'a moment ago';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
}

/**
 * @param {{ call: (path: string, payload?: unknown) => Promise<any>, onChange: () => void }} options
 */
export async function openPhoneSettings({ call, onChange }) {
  if (document.querySelector('.ai-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog';
  dialog.setAttribute('aria-labelledby', 'phone-dialog-title');
  dialog.innerHTML = `
    <div class="ai-dialog-inner">
      <div class="ai-dialog-head"><h2 id="phone-dialog-title">iPhone</h2><button type="button" class="text-btn" id="phone-close">Close</button></div>
      <div id="phone-content" class="ai-section"><p class="ai-dim">Loading…</p></div>
    </div>`;
  const content = dialog.querySelector('#phone-content');
  let status = null;
  let code = null;
  let codeSeen = false;
  let countdown = null;

  function draw() {
    const focused = document.activeElement?.id;
    const secondsLeft = code ? Math.max(0, Math.ceil((code.until - Date.now()) / 1000)) : 0;
    const chosen = content.querySelector('input[name="phone-address"]:checked')?.value;
    content.innerHTML = renderPhoneSettings(status, { code: code && { rows: code.rows, secondsLeft }, codeSeen });
    for (const input of content.querySelectorAll('input[name="phone-address"]')) if (input.value === chosen) input.checked = true;
    if (focused) (document.getElementById(focused) || dialog.querySelector('#phone-close')).focus();
  }

  function hideCode() {
    window.clearInterval(countdown);
    code = null;
  }

  function accept(next) {
    const isNewPhone = next.devices.some(({ connected, lastSeen }) => connected && lastSeen >= (code?.shownAt ?? Infinity));
    if (code && (isNewPhone || next.state === 'off' || next.state === 'problem')) hideCode();
    status = next;
    draw();
  }

  async function ask(path, payload) {
    try {
      const answer = await call(path, payload);
      content.querySelector('.ai-request-problem')?.remove();
      return answer;
    } catch (err) {
      content.querySelector('.ai-request-problem')?.remove();
      content.insertAdjacentHTML('afterbegin', `<p class="ai-problem ai-request-problem" role="alert">${escapeHtml(err.message)}</p>`);
      return null;
    }
  }

  async function act(path, payload) {
    const next = await ask(path, payload);
    if (!next) return;
    accept(next);
    onChange();
  }

  async function showCode() {
    const answer = await ask('/api/phone/code', {});
    if (!answer || !dialog.open) return;
    const shownAt = Date.now();
    code = { rows: answer.rows, shownAt, until: shownAt + answer.hideAfterMs };
    codeSeen = true;
    window.clearInterval(countdown);
    countdown = window.setInterval(() => {
      const left = Math.ceil((code.until - Date.now()) / 1000);
      if (left <= 0) { hideCode(); draw(); } else dialog.querySelector('#phone-seconds').textContent = String(left);
    }, 500);
    draw();
    dialog.querySelector('#phone-hide')?.focus();
  }

  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => { hideCode(); dialog.remove(); });
  dialog.addEventListener('click', (event) => {
    const { id } = event.target;
    if (event.target === dialog || id === 'phone-close') dialog.close();
    else if (id === 'phone-on') void act('/api/phone/start', { address: content.querySelector('input[name="phone-address"]:checked')?.value });
    else if (id === 'phone-off') void act('/api/phone/stop', {});
    else if (id === 'phone-code') void showCode();
    else if (id === 'phone-hide') { hideCode(); draw(); } else if (id === 'phone-unpair' && window.confirm('Unpair all iPhones? They can no longer connect and must scan a new code. Choices still waiting on an iPhone are lost.')) {
      void act('/api/phone/unpair', {});
    }
  });
  document.body.append(dialog);
  dialog.showModal();

  // Stay current while the dialog is open.
  const first = await ask('/api/phone/status');
  if (first) accept(first);
  while (dialog.open) {
    try {
      const seen = status?.version ?? 0;
      const { version } = await call(`/api/phone/wait?seen=${seen}`);
      if (dialog.open && version !== seen) accept(await call('/api/phone/status'));
    } catch {
      await new Promise((resolve) => { window.setTimeout(resolve, 3000); });
    }
  }
}

/**
 * Reports changes made on the phone at once. Runs while the page is visible and the connection is on.
 * @param {{ call: (path: string) => Promise<any>, isWanted: () => boolean, onNews: () => void }} options
 * @returns {() => void} Call it whenever that may have changed
 */
export function watchPhone({ call, isWanted, onNews }) {
  let isWatching = false;
  let seen = 0;
  return async () => {
    if (isWatching) return;
    isWatching = true;
    try {
      while (isWanted()) {
        const { version } = await call(`/api/phone/wait?seen=${seen}`);
        if (version !== seen) onNews();
        seen = version;
      }
    } catch {
      // The ordinary check for new items says what is wrong, and starts this again.
      seen = 0;
    } finally {
      isWatching = false;
    }
  };
}
