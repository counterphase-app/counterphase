/** TEST ONLY. Helpers for testing the extended phone sync and action protocol. */
import { fromBase64, toBase64 } from '../server/phone/encoding.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { connectPhone, newID } from './phone-link/node-phone.mjs';

/**
 * Redeems the one-time launch code in `server.url` to get a real browser ("person") API caller.
 * @param {{ url: string }} server
 */
export async function openPersonApi(server) {
  const parsed = new URL(server.url);
  const origin = parsed.origin;
  const cap = new URLSearchParams(parsed.hash.slice(1)).get('cap');
  const session = await fetch(`${origin}${SERVER_API.session}`, {
    method: 'POST',
    headers: { Origin: origin, [SERVER_API.launchHeader]: cap },
  });
  const { token } = await session.json();
  return async (route, body) => {
    const response = await fetch(`${origin}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        [SERVER_API.tokenHeader]: token,
        ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, ...(await response.json()) };
  };
}

/**
 * Connects a stand-in phone with `rpc`, `syncAll`, `act`, and ability registration.
 * @param {string} link
 * @param {{ deviceID?: string, abilities?: string[] | null }} [options]
 */
export async function connectSyncPhone(link, { deviceID = 'sync-phone', abilities = null } = {}) {
  const phone = await connectPhone(link, { deviceID });

  /** Calls an encrypted RPC method and decodes its JSON reply, or returns `{ error }`. */
  async function rpc(method, payload = {}) {
    const answer = await phone.ask({ rpc: { method, payload: toBase64(Buffer.from(JSON.stringify(payload))) } });
    if (answer.error) return { error: answer.error };
    const bytes = fromBase64(answer.rpcResult?.payload);
    return JSON.parse(bytes.toString('utf8'));
  }

  /** Registers this phone's abilities in its `device` record. */
  async function declare(nextAbilities) {
    const reply = await phone.put('device', deviceID, {
      id: deviceID, name: deviceID, platform: 'ios', appVersion: '2.0', abilities: nextAbilities,
    });
    if (!reply.ok) throw new Error(JSON.stringify(reply));
  }

  if (abilities !== null) await declare(abilities);

  /** Pulls all pages of `sync.changes` from `cursor` until `hasMore` is false. */
  async function syncAll({ kinds, cursor = null, limit = 100 } = {}) {
    const combined = {};
    let current = cursor;
    let pages = 0;
    let reset = false;
    let totalBytes = 0;
    for (;;) {
      const answer = await rpc('sync.changes', { ...(kinds ? { kinds } : {}), cursor: current, limit });
      if (answer.error) return answer;
      totalBytes += Buffer.byteLength(JSON.stringify(answer));
      pages += 1;
      if (answer.reset) reset = true;
      for (const [domain, diff] of Object.entries(answer.changes || {})) {
        const bucket = combined[domain] ??= { put: [], remove: [] };
        if (diff.put?.length) bucket.put.push(...diff.put);
        if (diff.remove?.length) bucket.remove.push(...diff.remove);
      }
      current = answer.cursor;
      if (!answer.hasMore) return { ok: true, cursor: current, reset, pages, totalBytes, changes: combined };
    }
  }

  /** Sends an idempotent action via `phone.act`. */
  function act(kind, action, payload = {}, { id = newID(), expected, chosenAt } = {}) {
    return rpc('phone.act', {
      id, kind, action, payload,
      ...(expected !== undefined ? { expected } : {}),
      ...(chosenAt !== undefined ? { chosenAt } : {}),
    });
  }

  return Object.assign(phone, { rpc, declare, syncAll, act });
}
