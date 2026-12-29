// SECURITY REVIEW REQUIRED
/**
 * Signing in to Bluesky and Mastodon, to like, boost and reply. In Settings only. A native dialog outside the app root, so
 * that updates of the page do not redraw what is being typed. The app password goes to this server and nowhere else from
 * here, and the field is emptied as soon as it is sent.
 */
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';

const LOOK_AGAIN_MS = 1500;
const APP_PASSWORDS = 'https://bsky.app/settings/app-passwords';

const signedIn = (network, words, account) => `
  <p>${escapeHtml(words)}</p>
  ${account.expired ? '' : `<div class="mail-actions"><button type="button" class="pill-btn compact" data-out="${network}">Sign out</button></div>`}`;

const ended = (network) => `<p class="src-problem">Your sign-in has ended. Sign in again, or sign out.</p>
  <div class="mail-actions"><button type="button" class="pill-btn compact" data-out="${network}">Sign out</button></div>`;

function renderBluesky({ bluesky, canSignIn }) {
  const about = bluesky ? signedIn('bluesky', `Signed in as @${bluesky.handle}.`, bluesky) + (bluesky.expired ? ended('bluesky') : '') : '';
  const form = canSignIn && (!bluesky || bluesky.expired) ? `
    <form data-sign="bluesky">
      <label for="social-handle">Handle</label>
      <input id="social-handle" type="text" required maxlength="260" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="name.bsky.social" />
      <label for="social-app-password">App password</label>
      <input id="social-app-password" type="password" required maxlength="40" autocomplete="off" aria-describedby="social-app-password-about" placeholder="abcd-efgh-ijkl-mnop" />
      <p class="ai-dim" id="social-app-password-about">Never type your main password here. Make an app password on Bluesky, under Settings, Privacy and security, App passwords. <a href="${APP_PASSWORDS}" target="_blank" rel="noopener noreferrer">Open app passwords</a></p>
      <div class="mail-actions"><button type="submit" class="primary-pill">Sign in to Bluesky</button></div>
    </form>` : '';
  return about + form;
}

function renderMastodon({ mastodon, canSignIn }) {
  const about = mastodon ? signedIn('mastodon', `Signed in on ${mastodon.server}.`, mastodon) + (mastodon.expired ? ended('mastodon') : '') : '';
  const form = canSignIn && (!mastodon || mastodon.expired) ? `
    <form data-sign="mastodon">
      <label for="social-server">Server address</label>
      <input id="social-server" type="text" required maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="mastodon.social" aria-describedby="social-server-about" />
      <p class="ai-dim" id="social-server-about">You sign in on your own server. Counterphase asks to search it for the post you act on, to like it, and to post your boosts, replies and shares.</p>
      <div class="mail-actions"><button type="submit" class="primary-pill">Continue</button></div>
    </form>` : '';
  return about + form;
}

/** What Settings shows of the two sign-ins. */
export function renderSocialAccounts(accounts) {
  const { canSignIn, cannot, storedIn } = accounts;
  return `
    ${canSignIn ? '' : `<p class="src-problem">${escapeHtml(cannot)} So you can’t sign in here.</p>`}
    <section aria-label="Bluesky"><h3>Bluesky</h3>${renderBluesky(accounts)}</section>
    <section aria-label="Mastodon"><h3>Mastodon</h3>${renderMastodon(accounts)}<div id="social-waiting"></div></section>
    ${canSignIn ? `<p class="ai-dim">Sign-in details are kept in ${escapeHtml(storedIn)}.</p>` : ''}`;
}

/** @param {{ call: (path: string, payload?: unknown) => Promise<any>, onChange: () => void }} options */
export async function openSocialDialog({ call, onChange }) {
  if (document.querySelector('.social-dialog')) return;
  const anchor = /** @type {HTMLElement | null} */ (document.activeElement);
  const dialog = document.createElement('dialog');
  dialog.className = 'src-dialog social-dialog';
  dialog.setAttribute('aria-labelledby', 'social-title');
  dialog.innerHTML = `
    <div class="src-inner">
      <div class="src-head"><h2 id="social-title">Bluesky and Mastodon</h2><button type="button" class="text-btn" data-close>Done</button></div>
      <p class="src-dim">Sign in to like, boost and reply to posts from Counterphase, and to share to your account. Nothing is sent until you press a button.</p>
      <p class="src-status" id="social-status" role="status"></p>
      <div id="social-body"><p class="src-dim">Loading…</p></div>
    </div>`;
  const body = dialog.querySelector('#social-body');
  let timer = 0;
  const say = (message = '', { isProblem = false } = {}) => {
    const status = dialog.querySelector('#social-status');
    status.classList.toggle('src-problem', isProblem);
    status.textContent = message;
  };
  const draw = (accounts) => {
    if (dialog.isConnected) body.innerHTML = renderSocialAccounts(accounts);
  };
  const load = async () => {
    try {
      draw(await call('/api/social-actions/accounts'));
    } catch (err) {
      say(err.message, { isProblem: true });
    }
  };

  /** Waits for the person to finish on their server, in the other tab. */
  async function wait(id) {
    let answer;
    try {
      answer = await call(`/api/social-actions/progress?${new URLSearchParams({ id })}`);
    } catch (err) {
      say(err.message, { isProblem: true });
      return void load();
    }
    if (!dialog.isConnected) return;
    if (answer.state === 'waiting') {
      timer = window.setTimeout(() => void wait(id), LOOK_AGAIN_MS);
      return;
    }
    say(answer.state === 'failed' ? answer.problem : 'You are signed in to Mastodon.', { isProblem: answer.state === 'failed' });
    await load();
    onChange();
  }

  async function signIn(form) {
    const button = form.querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    window.clearTimeout(timer);
    say();
    try {
      if (form.dataset.sign === 'bluesky') {
        const password = form.querySelector('#social-app-password');
        const sending = call('/api/social-actions/bluesky', { handle: form.querySelector('#social-handle').value, password: password.value });
        password.value = '';
        draw(await sending);
        say('You are signed in to Bluesky.');
        onChange();
        return;
      }
      const { id, url } = await call('/api/social-actions/mastodon', { server: form.querySelector('#social-server').value, origin: window.location.origin });
      if (!isSafeExternalHref(url)) throw new Error('That server did not give a sign-in page.');
      const host = new URL(url).hostname;
      body.querySelector('#social-waiting').innerHTML = `<p><a class="primary-pill" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Sign in on ${escapeHtml(host)}</a></p><p class="ai-dim" role="status">It opens in a new tab. Come back here when you are done.</p>`;
      /** @type {HTMLElement} */ (body.querySelector('#social-waiting a')).focus();
      void wait(id);
    } catch (err) {
      say(err.message, { isProblem: true });
    }
    button.disabled = false;
  }

  async function signOut(button) {
    button.disabled = true;
    say();
    try {
      const answer = await call('/api/social-actions/sign-out', { network: button.dataset.out });
      draw(answer);
      say(answer.note || 'You are signed out.');
      onChange();
    } catch (err) {
      say(err.message, { isProblem: true });
      button.disabled = false;
    }
  }

  // The page's single-key shortcuts must not act on what is behind the dialog.
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    void signIn(event.target);
  });
  dialog.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button');
    if (event.target === dialog || button?.hasAttribute('data-close')) dialog.close();
    else if (button?.dataset.out) void signOut(button);
  });
  dialog.addEventListener('close', () => {
    window.clearTimeout(timer);
    dialog.remove();
    anchor?.focus?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  await load();
}
