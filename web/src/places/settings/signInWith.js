/**
 * Signing in with Google or Microsoft from the page: the provider's page opens in another tab of the person's own browser, this
 * page says what is happening while that tab is away, and then connects mail and calendar with the result. The page never sees a
 * password or a token: the server keeps them, and answers here only how far it is.
 *
 * Words are placeholders until Comms has them, see NEW-WORDS-SIGN-IN.md.
 */
export const SIGN_IN_NAMES = Object.freeze({ google: 'Google', microsoft: 'Microsoft' });
/** What each can bring. Microsoft calendars are not connected yet. */
export const SIGN_IN_PARTS = Object.freeze({ google: ['mail', 'calendar'], microsoft: ['mail'] });
const LOOK_MS = 800;
const GIVE_UP_MS = 10 * 60_000;

export const SIGN_IN_WORDS = Object.freeze({
  opening: (name) => `Opening ${name}’s sign-in page…`,
  waiting: (name) => `Waiting for you to sign in to ${name} in the other tab.`,
  blocked: (name) => `Your browser didn’t open a new tab. Open ${name}’s sign-in page to go on.`,
  connecting: 'Connecting your account…',
  done: (address) => `Connected ${address}.`,
  stopped: 'Signing in was stopped. Nothing was connected.',
  tooLong: 'Signing in took too long. Start again.',
  onlyMail: 'Your calendar wasn’t allowed, so only your mail was connected.',
  onlyCalendar: 'Your mail wasn’t allowed, so only your calendar was connected.',
});

/**
 * A tab for the provider's page, opened while the click still counts, so that the browser does not block it. It knows nothing
 * of this page.
 * @returns {Window | null}
 */
export function openSignInTab() {
  try {
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    return tab;
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   provider: 'google' | 'microsoft', parts: ('mail' | 'calendar')[], call: (path: string, payload?: unknown) => Promise<any>, tab: Window | null,
 *   ai?: 'none' | 'agent', reconnect?: { id: string, type: 'mail' | 'calendar', address?: string } | null,
 *   onStep: (step: { state: 'opening' | 'waiting' | 'connecting' | 'done' | 'failed', text: string, url?: string }) => void,
 *   isStopped?: () => boolean, wait?: (ms: number) => Promise<void>,
 * }} options   `reconnect`: an account that needs signing in again. New accounts are private, as with every other way
 * @returns {Promise<{ ok: boolean, connected: string[], text: string }>}
 */
export async function signInWith({ provider, parts, call, tab, ai = 'none', reconnect = null, onStep, isStopped = () => false, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const name = SIGN_IN_NAMES[provider];
  const wanted = reconnect ? [reconnect.type] : parts.filter((part) => SIGN_IN_PARTS[provider].includes(part));
  const fail = (text) => {
    onStep({ state: 'failed', text });
    return { ok: false, connected: [], text };
  };
  onStep({ state: 'opening', text: SIGN_IN_WORDS.opening(name) });
  let started;
  try {
    started = await call('/api/sign-in/start', { provider, origin: window.location.origin, parts: wanted, ...(reconnect?.address ? { address: reconnect.address } : {}) });
  } catch (err) {
    tab?.close();
    return fail(err.message);
  }
  let isOpen = false;
  try {
    if (tab && !tab.closed) {
      tab.location.href = started.url;
      isOpen = true;
    }
  } catch {
    // Said below, with a link the person can open.
  }
  onStep({ state: 'waiting', text: isOpen ? SIGN_IN_WORDS.waiting(name) : SIGN_IN_WORDS.blocked(name), url: started.url });

  const until = Date.now() + GIVE_UP_MS;
  let progress;
  for (;;) {
    await wait(LOOK_MS);
    if (isStopped()) {
      await call('/api/sign-in/cancel', { id: started.id }).catch(() => {});
      return fail(SIGN_IN_WORDS.stopped);
    }
    if (Date.now() > until) return fail(SIGN_IN_WORDS.tooLong);
    try {
      progress = await call(`/api/sign-in/progress?${new URLSearchParams({ id: started.id })}`);
    } catch (err) {
      return fail(err.message);
    }
    if (progress.state === 'failed') return fail(progress.problem);
    if (progress.state === 'ready') break;
  }

  onStep({ state: 'connecting', text: SIGN_IN_WORDS.connecting });
  const connected = [];
  const problems = [];
  for (const part of wanted.filter((one) => progress.granted?.[one])) {
    try {
      await call('/api/mail/accounts', { type: part, signIn: started.id, ...(reconnect ? { id: reconnect.id } : { ai }) });
      connected.push(part);
    } catch (err) {
      problems.push(err.message);
    }
  }
  await call('/api/sign-in/cancel', { id: started.id }).catch(() => {});
  if (!connected.length) return fail([...new Set(problems)].join(' '));
  const missing = wanted.filter((part) => !connected.includes(part));
  const text = [SIGN_IN_WORDS.done(progress.address), ...(missing.length && !problems.length ? [missing.includes('calendar') ? SIGN_IN_WORDS.onlyMail : SIGN_IN_WORDS.onlyCalendar] : []), ...problems].join(' ');
  onStep({ state: 'done', text });
  return { ok: true, connected, text };
}
