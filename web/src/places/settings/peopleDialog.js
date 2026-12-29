/**
 * Bringing in the people that someone follows on Bluesky or Mastodon: sign in on the page of that network, come back to this
 * same tab, and choose. A native dialog outside the app root, so that updates of the page do not redraw it.
 */
import { escapeHtml } from '../../shared/html.js';
import { withMic } from '../../shared/dictation/mic.js';

export const NETWORKS = /** @type {const} */ ({ bluesky: 'Bluesky', mastodon: 'Mastodon' });
export const MAX_PEOPLE = 300;
/** What this tab was doing when it left for the other site. */
const KEY = 'counterphase.web.people.v1';
const LOOK_AGAIN_MS = 700;

const people = (number) => (number === 1 ? '1 person' : `${number} people`);
const storage = () => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

/** The sign-in that this tab left for, once. @returns {{ id: string, network: 'bluesky' | 'mastodon' } | null} */
export function takeSignIn() {
  try {
    const kept = JSON.parse(storage()?.getItem(KEY) || 'null');
    storage()?.removeItem(KEY);
    return typeof kept?.id === 'string' && kept.network in NETWORKS ? kept : null;
  } catch {
    return null;
  }
}

const renderAsk = (network) => `
  <form data-people="ask">
    ${network === 'mastodon' ? `<label for="people-address">Your Mastodon name</label>
    <input id="people-address" type="text" required maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="@name@mastodon.social" />` : ''}
    <p class="ai-dim">You sign in on ${network === 'mastodon' ? 'your own server' : 'Bluesky’s own page'} and come straight back. Counterphase sees who you are and whom you follow, once. It can’t post, and never sees your password.</p>
    <div class="mail-actions"><button type="submit" class="primary-pill">Sign in to ${NETWORKS[network]}</button><button type="button" class="text-btn" data-people="cancel">Cancel</button></div>
  </form>`;

/** @param {{ people: any[], hidden: number, chosen: Set<string>, followed: Set<string>, go: string }} options */
export function renderPeople({ people: all, hidden, chosen, followed, go }) {
  const free = all.filter(({ id }) => !followed.has(id));
  if (!free.length) {
    return `<p>${all.length ? 'You have everyone already.' : 'You don’t follow anyone there yet.'}</p><div class="mail-actions"><button type="button" class="primary-pill" data-people="cancel">OK</button></div>`;
  }
  return `
    <form data-people="choose">
      <div class="people-tools">${withMic(`<input type="search" id="people-find" aria-label="Find someone" placeholder="Find someone" autocomplete="off" />`, { ai: false })}<button type="button" class="text-btn" data-people="all">Tick all or none</button></div>
      <ul class="people-list">${free.map(({ id, title, handle }) => `<li><label class="mail-pick"><input type="checkbox" value="${escapeHtml(id)}" ${chosen.has(id) ? 'checked' : ''} /><span><b>${escapeHtml(title)}</b><em>${escapeHtml(handle)}</em></span></label></li>`).join('')}</ul>
      ${hidden ? `<p class="ai-dim">${hidden === 1 ? 'One more person only shows' : `${hidden} more people only show`} their posts to people who are signed in to Bluesky, so they can’t come along.</p>` : ''}
      <div class="mail-actions"><button type="submit" class="primary-pill" data-go="${escapeHtml(go)}"></button><button type="button" class="text-btn" data-people="cancel">Cancel</button><span class="ai-dim" id="people-count" role="status"></span></div>
    </form>`;
}

/**
 * @param {{ network: 'bluesky' | 'mastodon', id?: string, call: (path: string, payload?: unknown) => Promise<any>, followed?: string[], chosen?: string[] | null,
 *   go?: string, host?: HTMLElement | null, onClose?: (hasChosen: boolean) => void, onChoose: (answer: { id: string, network: string, people: any[], ids: string[] }) => Promise<void>, leave?: (url: string) => void }} options
 *   In the setup, `host` is the place on its page where this stands instead of a window, and `onClose` hears whether people were chosen.
 *   With `id` the person comes back from the network. `chosen` is what was ticked before, and everyone the first time
 */
export async function openPeopleDialog({ network, id = '', call, followed = [], chosen = null, go = 'Add', onChoose, host = null, onClose = () => {}, leave = (url) => window.location.assign(url) }) {
  if (document.querySelector('.ai-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog people-dialog';
  dialog.setAttribute('aria-labelledby', 'people-title');
  dialog.innerHTML = `
    <div class="ai-dialog-inner">
      <div class="ai-dialog-head"><h2 id="people-title" tabindex="-1"></h2></div>
      <p class="ai-problem" id="people-problem" role="alert" hidden></p>
      <div id="people-body"></div>
    </div>`;
  const title = dialog.querySelector('h2');
  const body = dialog.querySelector('#people-body');
  const problem = dialog.querySelector('#people-problem');
  let found = [];
  let timer = 0;
  let hasChosen = false;
  /** On the setup's page its heading keeps the focus, until something was tried. */
  let isFirst = Boolean(host);
  const say = (message = '') => {
    problem.textContent = message;
    problem.hidden = !message;
  };
  const boxes = () => /** @type {HTMLInputElement[]} */ ([...body.querySelectorAll('.people-list input')]);

  function ask(message = '') {
    title.textContent = `Bring in people from ${NETWORKS[network]}`;
    body.innerHTML = renderAsk(network);
    say(message);
    if (!isFirst || message) /** @type {HTMLElement | null} */ (body.querySelector('input') || body.querySelector('button'))?.focus();
    isFirst = false;
  }

  function count() {
    const number = boxes().filter((box) => box.checked).length;
    const button = /** @type {HTMLButtonElement} */ (body.querySelector('[type="submit"]'));
    const room = MAX_PEOPLE - followed.length;
    button.disabled = number === 0 && !chosen?.length || number > room;
    button.textContent = number ? `${button.dataset.go} ${people(number)}` : button.dataset.go;
    body.querySelector('#people-count').textContent = number > room ? `Counterphase follows up to ${MAX_PEOPLE} people. Untick ${number - room}.` : '';
  }

  async function read() {
    title.textContent = `Reading who you follow on ${NETWORKS[network]}…`;
    body.innerHTML = '<p class="ai-dim" role="status">This takes a moment.</p>';
    let answer;
    try {
      answer = await call(`/api/sources/people?${new URLSearchParams({ id })}`);
    } catch (err) {
      if (dialog.isConnected) ask(err.message);
      return;
    }
    if (!dialog.isConnected) return;
    if (answer.state === 'waiting' || answer.state === 'reading') {
      timer = window.setTimeout(() => void read(), LOOK_AGAIN_MS);
      return;
    }
    if (answer.state === 'failed') return void ask(answer.problem);
    found = answer.people;
    title.textContent = 'Choose who to bring in';
    body.innerHTML = renderPeople({ ...answer, followed: new Set(followed), chosen: new Set(chosen || found.slice(0, MAX_PEOPLE).map((one) => one.id)), go });
    if (body.querySelector('.people-list')) count();
    title.focus();
  }

  async function submit(form) {
    const button = form.querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    say();
    try {
      if (form.dataset.people === 'ask') {
        const { id: next, url } = await call('/api/sources/sign-in', { network, address: body.querySelector('input')?.value || '', origin: window.location.origin });
        storage()?.setItem(KEY, JSON.stringify({ id: next, network }));
        leave(url);
        return;
      }
      await onChoose({ id, network, people: found, ids: boxes().filter((box) => box.checked).map((box) => box.value) });
      hasChosen = true;
      dialog.close();
    } catch (err) {
      say(err.message);
      button.disabled = false;
    }
  }

  // The page's single-key shortcuts must not act on the feed behind the dialog.
  // In the setup Escape is the page's own way back.
  dialog.addEventListener('keydown', (event) => { if (!host || event.key !== 'Escape') event.stopPropagation(); });
  dialog.addEventListener('close', () => {
    window.clearTimeout(timer);
    const isHere = dialog.isConnected;
    dialog.remove();
    if (isHere) onClose(hasChosen);
  });
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit(event.target);
  });
  dialog.addEventListener('input', (event) => {
    const target = /** @type {HTMLInputElement} */ (event.target);
    if (target.id !== 'people-find') return void (target.type === 'checkbox' && count());
    const words = target.value.trim().toLowerCase();
    for (const row of /** @type {NodeListOf<HTMLElement>} */ (body.querySelectorAll('.people-list li'))) row.hidden = !row.textContent.toLowerCase().includes(words);
  });
  dialog.addEventListener('click', (event) => {
    const action = /** @type {HTMLElement} */ (event.target).closest('button')?.dataset.people;
    if ((event.target === dialog && !host) || action === 'cancel') dialog.close();
    if (action !== 'all') return;
    const shown = boxes().filter((box) => !box.closest('li').hidden);
    const isOn = !shown.every((box) => box.checked);
    for (const box of shown) box.checked = isOn;
    count();
  });
  // Not `show()`, which takes the focus from the heading of the setup's page.
  if (host) dialog.setAttribute('open', '');
  (host || document.body).append(dialog);
  if (id) void read();
  else ask();
  if (!host) dialog.showModal();
}
