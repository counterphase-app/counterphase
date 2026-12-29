/** Writing and sending mail, as the page asks for it. Nothing here is for an agent, for Ask or for the phone. */
import { CounterphaseError } from '../../errors.mjs';
import { createDrafts } from './drafts.mjs';
import { outgoingNeeds } from './needs.mjs';
import { createOutbox } from './outbox.mjs';
import { readable } from './reading.mjs';

/** Up to 25 MB file as base64 plus JSON envelope. */
const ATTACH_BODY_BYTES = 36 * 1024 * 1024;

/** In these the person has something to wait for or to decide. */
const ASKING = ['waiting', 'queued', 'sending', 'text', 'refused', 'unsure'];

/** @param {any} parts   As in drafts.mjs and outbox.mjs */
export function createWriting(parts) {
  const { outgoing } = parts.table;
  const drafts = createDrafts(parts);
  const outbox = createOutbox(parts);

  /** @param {'GET' | 'POST'} method @param {(request: any) => Promise<any> | any} work */
  const route = (method, name, work, more = {}) => ({
    method, path: `/api/mail/${name}`, door: /** @type {const} */ ('person'), ...more,
    handle: async ({ body, query }) => ({ body: (await Promise.resolve().then(() => work(method === 'GET' ? query : body || {})).catch((err) => {
      throw readable(err);
    })) || {} }),
  });
  const answer = (row) => ({ draft: drafts.shown(row) });
  /** With nothing done, it is what another window made of it. */
  const orConflict = (row, id) => (row ? answer(row) : { ...answer(drafts.open(id)), isConflict: true });

  return {
    routes: [
      route('GET', 'draft', (query) => answer(drafts.open(query.get('id')))),
      route('POST', 'draft', async (body) => answer(await drafts.start(body))),
      route('POST', 'draft/reply-all', async (body) => answer(await drafts.replyAll(body)), { onlyPage: true }),
      route('POST', 'draft/forward', async (body) => answer(await drafts.forward(body)), { onlyPage: true }),
      route('POST', 'draft/save', async (body) => {
        const { row, isConflict } = await drafts.save(body);
        return { ...answer(row), ...(isConflict ? { isConflict } : {}) };
      }),
      route('POST', 'draft/bin', drafts.bin),
      route('POST', 'draft/unbin', (body) => answer(drafts.unbin(body))),
      route('POST', 'draft/attach', async (body) => answer(await drafts.attach(body)), { maxBodyBytes: ATTACH_BODY_BYTES }),
      route('POST', 'draft/image', drafts.inlineImage, { onlyPage: true }),
      route('POST', 'draft/unattach', (body) => answer(drafts.unattach(body))),
      route('POST', 'draft/reattach', (body) => answer(drafts.reattach(body))),
      {
        method: /** @type {const} */ ('POST'), path: '/api/mail/draft/agent-attach', door: /** @type {const} */ ('agents'),
        async handle({ body, by, agent, door }) {
          if (!['ask', 'agent'].includes(by)) throw new CounterphaseError('Only an agent can use this route.', 'not_allowed');
          const givenName = typeof body?.agentName === 'string' && body.agentName.trim() ? body.agentName.trim() : '';
          const row = await drafts.attachToDraft({ ...(body || {}), door, agentName: agent?.name || givenName || (by === 'ask' ? 'Ask' : 'your agent') }).catch((err) => {
            throw readable(err);
          });
          return { body: { ...answer(row), ...(row.alreadyAttached ? { alreadyAttached: true, fileName: row.attachedName } : {}) } };
        },
      },
      route('GET', 'people', drafts.suggest),
      // For an agent that was asked to write to somebody: who is in the mail that it may see.
      { method: /** @type {const} */ ('GET'), path: '/api/mail/people/known', door: /** @type {const} */ ('agents'), handle: async ({ door }) => ({ body: await drafts.known(door) }) },
      route('POST', 'send', async (body) => orConflict(await outbox.send(body), body.id), { onlyPage: true }),
      route('POST', 'send/undo', (body) => answer(outbox.unsend(body))),
      route('POST', 'send/cancel', (body) => answer(outbox.cancel(body))),
      route('POST', 'send/look', async (body) => answer((await outbox.look(body)) || drafts.open(body.id))),
      route('POST', 'send/arrived', (body) => answer(outbox.arrived(body))),
    ],
    needs: (door) => (door.name === 'person' ? outgoingNeeds(outgoing.all()) : []),
    status: () => outgoing.all().filter(({ state }) => ASKING.includes(state)).map((row) => {
      const { id, version, account, state, to, subject, leftMs, queuedAt, nextTryAt, problem, canAsk, hasLooked } = drafts.shown(row);
      return {
        id, version, account, state, to, subject,
        ...(leftMs === undefined ? {} : { leftMs }),
        ...(queuedAt === undefined ? {} : { queuedAt }),
        ...(nextTryAt === undefined ? {} : { nextTryAt }),
        ...(problem ? { problem } : {}),
        ...(state === 'unsure' ? { canAsk, hasLooked } : {}),
      };
    }),
    attachToDraft: drafts.attachToDraft,
    /** After the mailbox was read. */
    notice: outbox.notice,
    recover: outbox.recover,
    stop: outbox.stop,
  };
}
