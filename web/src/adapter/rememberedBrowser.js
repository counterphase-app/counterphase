/**
 * This browser's half of "Remember this browser". Threat model: docs/remember-this-browser.md.
 *
 * The private key is made here and cannot be read by any script, including this one. The other half is a
 * cookie that scripts cannot see.
 */
export const REMEMBER_API = Object.freeze({
  status: '/api/session/remembered',
  remember: '/api/session/remember',
  forget: '/api/session/forget',
  challenge: '/api/session/challenge',
  resume: '/api/session/resume',
});
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' };
const DB_NAME = 'counterphase-browser';

/** @returns {{ get: () => Promise<CryptoKey | undefined>, set: (key: CryptoKey) => Promise<void>, clear: () => Promise<void> }} */
export function createKeyStore(indexedDb = globalThis.indexedDB) {
  const finish = (request, value = () => request.result) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(value());
    request.onerror = () => reject(request.error);
  });
  async function run(mode, action) {
    const opening = indexedDb.open(DB_NAME, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('keys');
    const db = await finish(opening);
    try {
      return await finish(action(db.transaction('keys', mode).objectStore('keys')));
    } finally {
      db.close();
    }
  }
  return {
    get: () => run('readonly', (store) => store.get('key')),
    set: (key) => run('readwrite', (store) => store.put(key, 'key')),
    clear: () => run('readwrite', (store) => store.delete('key')),
  };
}

const toBase64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));

function post(fetchFn, path, body) {
  return fetchFn(path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(async (response) => (response.ok ? response.json() : null));
}

/**
 * Come back without a one-time link. Null when this browser is not remembered.
 * @returns {Promise<string | null>} This run's token
 */
export async function resumeSession({ origin = globalThis.location?.origin, keys = createKeyStore(), subtle = globalThis.crypto?.subtle, fetchFn = (...args) => globalThis.fetch(...args) } = {}) {
  try {
    const key = subtle && (await keys.get());
    if (!key) return null;
    const asked = await post(fetchFn, REMEMBER_API.challenge, {});
    if (typeof asked?.challenge !== 'string') return null;
    const text = new TextEncoder().encode(`counterphase-resume-1\n${origin}\n${asked.challenge}`);
    const signature = toBase64(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text));
    const answer = await post(fetchFn, REMEMBER_API.resume, { challenge: asked.challenge, signature });
    return typeof answer?.token === 'string' ? answer.token : null;
  } catch {
    return null;
  }
}

/** @param {{ call: (path: string, payload?: unknown) => Promise<any> }} options   `call` sends the token and cookies */
export async function rememberBrowser({ call, keys = createKeyStore(), subtle = globalThis.crypto?.subtle }) {
  if (!subtle) throw new Error('This browser cannot keep a safe key, so it cannot be remembered.');
  const pair = await subtle.generateKey(ALGORITHM, false, ['sign', 'verify']);
  try {
    await keys.set(pair.privateKey);
  } catch {
    throw new Error('This browser does not keep data for this page, so it cannot be remembered. A private window is one reason.');
  }
  return call(REMEMBER_API.remember, { publicKey: toBase64(await subtle.exportKey('spki', pair.publicKey)) });
}

export async function forgetBrowsers({ call, keys = createKeyStore() }) {
  const answer = await call(REMEMBER_API.forget, {});
  await keys.clear().catch(() => {});
  return answer;
}
