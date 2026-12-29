/**
 * Incremental, paged delta sync for the phone over the encrypted RPC channel.
 *
 * Only for an app that says it knows the private mark (`'private'` in its `abilities`). Any other app gets nothing at
 * all here, so no domain has to decide what to leave out. It still has its old lists. A phone gets nothing of a domain
 * that it does not name in its `abilities`. When those change it starts anew.
 */
import crypto from 'node:crypto';

import { parseObject } from '../../phone/encoding.mjs';
import { PhoneLinkError } from '../../phone/errors.mjs';
import { keepPlaces } from './order.mjs';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const MAX_DEVICES_STATE = 32;

/** What the phone has of one item. @typedef {{ hash: string, place: number | undefined }} Known */

const hashOf = (value) => crypto.createHash('sha1').update(JSON.stringify(value)).digest('base64url');

/**
 * @param {{
 *   ctx: import('../../contract.mjs').ModuleContext,
 *   state: any,
 *   domains: Record<string, (env: { ctx: import('../../contract.mjs').ModuleContext, door: import('../../door.mjs').Door }) => Promise<Map<string, { sortOrder?: number }>>>,
 * }} options
 */
export function createPhoneSync({ ctx, state, domains }) {
  const epoch = crypto.randomBytes(6).toString('hex');
  /**
   * Per-device sync cursor state.
   * @type {Map<string, { seq: number, abilities: string, from: string, turn: Promise<any>, known: Map<string, Map<string, Known>>, ops: Array<{ domain: string, op: 'put' | 'remove', id: string, entry?: object }> }>}
   */
  const sessions = new Map();

  /** None for an app that does not know the private mark. @returns {string[]} */
  function abilitiesOf(deviceID) {
    const list = state.devices?.[deviceID]?.abilities;
    return Array.isArray(list) && list.includes('private') ? list : [];
  }

  /** @param {string} deviceID */
  const accessOf = (deviceID) => ({ abilities: abilitiesOf(deviceID), door: ctx.doors.phone(true) });

  /**
   * Ensures a phone declared `ability` (or at least one of an array of abilities) before answering a direct domain RPC.
   * @param {string} deviceID
   * @param {string | string[]} ability
   */
  function requireAbility(deviceID, ability) {
    const access = accessOf(deviceID);
    const needed = Array.isArray(ability) ? ability : [ability];
    if (!needed.some((one) => access.abilities.includes(one))) {
      throw new PhoneLinkError('unsupported', 'This app did not declare support for that.');
    }
    return access;
  }

  function parseCursor(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw !== 'string') return null;
    const parts = raw.split(':');
    if (parts.length !== 3) return null;
    const [curEpoch, seqStr, offsetStr] = parts;
    const seq = Number(seqStr);
    const offset = Number(offsetStr);
    if (curEpoch !== epoch || !Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(offset) || offset < 0) return null;
    return { seq, offset };
  }

  const formatCursor = (seq, offset) => `${epoch}:${seq}:${offset}`;

  /**
   * Computes the current entries for each allowed domain and diffs them against `previous`.
   * @param {string[]} allowed
   * @param {Map<string, Map<string, Known>>} previous
   * @param {{ door: import('../../door.mjs').Door }} access
   */
  async function computeDiff(allowed, previous, access) {
    const nextKnown = new Map();
    /** @type {Array<{ domain: string, op: 'put' | 'remove', id: string, entry?: object }>} */
    const ops = [];
    for (const domain of allowed) {
      const collector = domains[domain];
      if (!collector) continue;
      const entries = await collector({ ctx, ...access });
      const prevMap = previous.get(domain) || new Map();
      const currMap = new Map();
      const placed = [...entries].filter(([, { sortOrder }]) => sortOrder !== undefined).sort(([, a], [, b]) => a.sortOrder - b.sortOrder).map(([id]) => id);
      const places = keepPlaces(placed, new Map([...prevMap].flatMap(([id, { place }]) => (place === undefined ? [] : [[id, place]]))));
      for (const [id, entry] of entries) {
        const place = places.get(id);
        const shown = place === undefined ? entry : { ...entry, sortOrder: place };
        const hash = hashOf(shown);
        currMap.set(id, { hash, place });
        if (prevMap.get(id)?.hash !== hash) ops.push({ domain, op: 'put', id, entry: shown });
      }
      for (const id of prevMap.keys()) {
        if (!currMap.has(id)) ops.push({ domain, op: 'remove', id });
      }
      nextKnown.set(domain, currMap);
    }
    // Not asked for this time, so left as it was.
    for (const [domain, prevMap] of previous) if (!nextKnown.has(domain)) nextKnown.set(domain, prevMap);
    return { nextKnown, ops };
  }

  function slicePage(ops, offset, limit) {
    const page = ops.slice(offset, offset + limit);
    const changes = {};
    for (const step of page) {
      const bucket = changes[step.domain] ??= { put: [], remove: [] };
      if (step.op === 'put') bucket.put.push(step.entry);
      else bucket.remove.push(step.id);
    }
    const nextOffset = offset + page.length;
    const hasMore = nextOffset < ops.length;
    return { changes, nextOffset, hasMore };
  }

  function forgetDevice(deviceID) {
    sessions.delete(deviceID);
  }

  function clearAll() {
    sessions.clear();
  }

  /**
   * RPC handler for `sync.changes`. One question of a phone at a time.
   * Payload: `{ kinds?: string[], cursor?: string | null, limit?: number }`
   */
  function syncChanges(payloadBytes, deviceID) {
    let session = sessions.get(deviceID);
    if (!session) {
      if (sessions.size >= MAX_DEVICES_STATE) sessions.delete(sessions.keys().next().value);
      session = { seq: 0, abilities: '', from: '', turn: Promise.resolve(), known: new Map(), ops: [] };
      sessions.set(deviceID, session);
    }
    const run = session.turn.then(() => answer(session, payloadBytes, deviceID));
    session.turn = run.catch(() => {});
    return run;
  }

  async function answer(session, payloadBytes, deviceID) {
    const payload = payloadBytes.length ? parseObject(payloadBytes) : {};
    if (!payload) throw new PhoneLinkError('bad_message', 'Expected a JSON object.');

    const access = accessOf(deviceID);
    const requested = Array.isArray(payload.kinds) ? payload.kinds.filter((k) => typeof k === 'string') : Object.keys(domains);
    // Strict ability gate: never include a domain the phone has not declared.
    const allowed = [...new Set(requested.filter((k) => Object.hasOwn(domains, k) && access.abilities.includes(k)))];
    const limit = Number.isInteger(payload.limit) ? Math.min(MAX_LIMIT, Math.max(1, payload.limit)) : DEFAULT_LIMIT;
    const parsed = parseCursor(payload.cursor);

    const page = (offset, reset) => {
      const { changes, nextOffset, hasMore } = slicePage(session.ops, offset, limit);
      return { ok: true, reset, cursor: formatCursor(session.seq, nextOffset), hasMore, changes, serverTime: ctx.now() };
    };

    // Another app version can know more or less than the one that these pages were made for.
    const abilities = [...access.abilities].sort().join(',');
    const isSameApp = abilities === session.abilities;
    session.abilities = abilities;

    // The answer with the last changes never arrived, so the phone asks from where it was.
    if (isSameApp && parsed && session.from && formatCursor(parsed.seq, parsed.offset) === session.from) return page(0, false);

    // Case 1: first sync, server restarted (unknown epoch), or stale/unknown cursor -> full reset.
    if (!isSameApp || !parsed || parsed.seq !== session.seq) {
      const { nextKnown, ops } = await computeDiff(allowed, new Map(), access);
      session.seq += 1;
      session.known = nextKnown;
      session.ops = ops;
      session.from = '';
      return page(0, true);
    }

    // Case 2: continuing a paged batch (or retrying the same page after a dropped connection).
    if (parsed.offset < session.ops.length) return page(parsed.offset, false);

    // Case 3: the phone has everything up to `session.seq`. Always look again: time alone changes the Brief and reminders.
    const { nextKnown, ops } = await computeDiff(allowed, session.known, access);
    if (!ops.length) {
      session.known = nextKnown;
      return { ok: true, reset: false, cursor: formatCursor(session.seq, parsed.offset), hasMore: false, changes: {}, serverTime: ctx.now() };
    }
    session.from = formatCursor(parsed.seq, parsed.offset);
    session.seq += 1;
    session.known = nextKnown;
    session.ops = ops;
    return page(0, false);
  }

  return { accessOf, requireAbility, syncChanges, forgetDevice, clearAll };
}
