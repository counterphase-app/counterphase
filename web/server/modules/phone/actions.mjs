/**
 * Idempotent phone mutations (`phone.act`), delegated to the exact same functions/routes
 * that the web uses — never a second implementation.
 *
 * Every change carries its own id, and is written down on disk before it is carried out, so one that is sent again
 * after a lost connection or a restart never counts twice. On disk is only whether it worked. What the answer said can
 * be private, so that is kept in memory, and after a restart the phone gets the answer without it.
 */
import { CounterphaseError } from '../../errors.mjs';
import { isObject, parseObject } from '../../phone/encoding.mjs';
import { PhoneLinkError } from '../../phone/errors.mjs';

const CHANGE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const JOURNAL_MS = 30 * 86_400_000;
const MAX_JOURNAL = 5000;
const MAX_ANSWERS = 200;
/** Nothing was done yet, so the same change may simply be sent again. */
const TRY_AGAIN = new Set(['unavailable', 'busy', 'starting', 'unreachable']);
const UNKNOWN = { ok: false, code: 'unknown', message: 'The server stopped during this change. Look whether it was made before you do it again.' };

const answerFrom = ({ ok, code }) => {
  if (ok === undefined) return UNKNOWN;
  return ok ? { ok, result: {} } : { ok, code, message: 'That change was not made.' };
};

/**
 * @param {{
 *   ctx: import('../../contract.mjs').ModuleContext,
 *   state: any,
 *   save: () => Promise<void>,
 *   requireAbility: (deviceID: string, ability: string) => { abilities: string[], door: import('../../door.mjs').Door },
 *   handlers: Record<string, (input: { action: string, payload: any, expected: any, door: import('../../door.mjs').Door, ctx: import('../../contract.mjs').ModuleContext }) => Promise<any>>,
 *   onMutated: () => void,
 * }} options
 */
export function createPhoneActions({ ctx, state, save, requireAbility, handlers, onMutated }) {
  /** @type {Map<string, any>} */
  const answers = new Map();
  const keep = (key, reply) => {
    answers.set(key, reply);
    if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value);
    return reply;
  };

  /** Serialise mutations so two concurrent requests with the same id never race. */
  let turn = Promise.resolve();
  const inTurn = (work) => {
    const run = turn.then(work);
    turn = run.catch(() => {});
    return run;
  };

  function prune() {
    const journal = state.actJournal;
    const cut = ctx.now() - JOURNAL_MS;
    const ids = Object.keys(journal).sort((a, b) => journal[b].at - journal[a].at);
    for (const [index, id] of ids.entries()) {
      if (index >= MAX_JOURNAL || journal[id].at < cut) delete journal[id];
    }
  }

  /**
   * RPC handler for `phone.act`.
   * Payload: `{ id: string, kind: string, action: string, payload?: object, expected?: object, chosenAt?: number }`
   */
  function act(payloadBytes, deviceID) {
    return inTurn(async () => {
      const body = parseObject(payloadBytes);
      if (!body || typeof body.id !== 'string' || !CHANGE_ID_RE.test(body.id) || typeof body.kind !== 'string' || typeof body.action !== 'string') {
        throw new PhoneLinkError('bad_message', 'Expected id, kind and action.');
      }
      if (body.payload !== undefined && !isObject(body.payload)) {
        throw new PhoneLinkError('bad_message', 'Expected payload to be an object.');
      }
      if (body.chosenAt !== undefined && (typeof body.chosenAt !== 'number' || !Number.isFinite(body.chosenAt) || body.chosenAt < 0)) {
        throw new PhoneLinkError('bad_message', 'Expected chosenAt to be a timestamp in milliseconds.');
      }
      if (!Object.hasOwn(handlers, body.kind)) {
        throw new PhoneLinkError('unsupported', 'This server does not support that kind of change yet.');
      }
      const { door } = requireAbility(deviceID, body.kind);

      state.actJournal ??= {};
      const key = `${deviceID}:${body.id}`;
      const prior = Object.hasOwn(state.actJournal, key) && state.actJournal[key];
      if (prior && (prior.kind !== body.kind || prior.action !== body.action)) throw new PhoneLinkError('bad_message', 'This id was used for another change.');
      if (prior) return { ...(answers.get(key) || answerFrom(prior)), duplicate: true };

      const entry = { at: ctx.now(), kind: body.kind, action: body.action };
      state.actJournal[key] = entry;
      prune();
      await save();

      let reply;
      try {
        const result = await handlers[body.kind]({
          action: body.action, payload: body.payload || {}, expected: body.expected, chosenAt: body.chosenAt, changeId: body.id, deviceID, door, ctx, state, save,
        });
        reply = { ok: true, result: result ?? {} };
      } catch (err) {
        if (err instanceof PhoneLinkError || (err instanceof CounterphaseError && TRY_AGAIN.has(err.code))) {
          delete state.actJournal[key];
          await save();
          if (err instanceof PhoneLinkError) throw err;
          return { ok: false, code: err.code, message: err.message };
        }
        reply = err instanceof CounterphaseError
          ? { ok: false, code: err.code, message: err.message }
          : { ok: false, code: 'unexpected', message: 'The server could not complete that change.' };
      }
      keep(key, reply);
      Object.assign(entry, reply.ok ? { ok: true } : { ok: false, code: reply.code });
      await save();
      if (reply.ok) onMutated();
      return reply;
    });
  }

  return { act };
}
