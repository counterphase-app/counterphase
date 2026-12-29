/**
 * Find: ordinary matches at once over everything that the person has, and then the help of an AI for a question that
 * describes something. Only the person's page uses it. See ordinary.mjs and smart.mjs. related.mjs is "More on this".
 */
import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { createOrdinary, findFeed } from './ordinary.mjs';
import { createRelated } from './related.mjs';
import { createSmart } from './smart.mjs';

const MAX_QUERY = 300;
const RUN_RE = /^[\w-]{6,60}$/;
const SHOWN = ['id', 'kind', 'title', 'author', 'source', 'at', 'when', 'status', 'saved', 'url', 'event', 'item', 'place', 'account', 'isAllDay', 'isHere', 'did', 'isWhole', 'isStrong', 'noteMatch', 'isSourceGone'];

/** @param {{ query?: unknown, off?: unknown, zone?: unknown }} [body] */
function readQuestion({ query, off = [], zone } = {}) {
  if (typeof query !== 'string' || query.length > MAX_QUERY || !Array.isArray(off) || !off.every((id) => typeof id === 'string')) throw new CounterphaseError('Type what to look for.', 'invalid_request');
  return { query, off, zone: typeof zone === 'string' ? zone : undefined };
}

/** What the page needs of a match, and nothing that it did not ask for. */
function toResult(entry) {
  return {
    ...Object.fromEntries(SHOWN.filter((name) => entry[name] !== undefined && entry[name] !== '').map((name) => [name, entry[name]])),
    ...(entry.isPrivate ? { isPrivate: true } : {}),
  };
}

/** @type {import('../../contract.mjs').ServerModule} */
export default {
  id: 'search',
  async start(ctx) {
    const ordinary = createOrdinary(ctx);
    const smart = createSmart({ ...ctx, ordinary });
    const more = createRelated({ ...ctx, ordinary });
    /** What the AI is working on, by the page that asked. A page has one question at a time. @type {Map<string, AbortController>} */
    const running = new Map();
    const stop = (run) => {
      running.get(run)?.abort();
      running.delete(run);
    };
    const { events } = ctx.store;
    const forget = [EVENTS.madePrivate, EVENTS.sourceRemoved, EVENTS.historyCleared, EVENTS.choicesChanged];
    forget.forEach((name) => events.on(name, smart.forget));

    async function help(body) {
      const question = readQuestion(body);
      const { run } = body;
      if (typeof run !== 'string' || !RUN_RE.test(run)) throw new CounterphaseError('Say which page asks.', 'invalid_request');
      stop(run);
      const abort = new AbortController();
      running.set(run, abort);
      try {
        const { picks, by } = await smart.help({ ...question, signal: abort.signal });
        return { state: 'done', by, results: picks.map(({ entry, why = '', words = [] }) => ({ ...toResult(entry), why, words })) };
      } catch (err) {
        if (abort.signal.aborted) return { state: 'stopped', results: [] };
        if (err?.name !== 'AiError') throw err;
        return { state: 'away', message: err.message, results: [] };
      } finally {
        if (running.get(run) === abort) running.delete(run);
      }
    }

    const post = (name, work) => ({ method: /** @type {const} */ ('POST'), path: `/api/search/${name}`, door: /** @type {const} */ ('person'), handle: async ({ body }) => ({ body: await work(body || {}) }) });
    return {
      routes: [
        /** The dialog is open, so the first letters will follow. */
        post('open', async ({ zone }) => {
          await ordinary.warm(typeof zone === 'string' ? zone : undefined);
          return {};
        }),
        post('find', async (body) => {
          const { ask, results, isVague } = ordinary.find(readQuestion(body));
          void ordinary.readLines();
          return {
            results: results.map(toResult), isVague, words: ask.words.map(({ word }) => word),
            filters: ask.filters.map(({ id, label, typed }) => ({ id, label, typed })),
          };
        }),
        post('help', help),
        /** For Ask: the same matches, and of those only what the agents' door has, and archived mail that an agent may see. */
        { method: 'POST', path: '/api/search/asked', door: 'agents', handle: async ({ body, by, door }) => {
          if (by !== 'ask') throw new CounterphaseError('Only the person can do this, on the page.', 'not_allowed');
          const question = readQuestion(body);
          if (body.scope === 'feed') return { body: await findFeed(ctx, door, question.query, body) };
          return { body: { ids: ordinary.find(question).results.map(({ id }) => id).filter((id) => door.listAll().has(id) || Boolean(ctx.agentMail?.item(id))) } };
        } },
        /** Under an open item: what else is here about it, and by whoever wrote it. The same for the page and for an agent. */
        { method: 'POST', path: '/api/search/related', door: 'agents', handle: async ({ body }) => ({ body: await more.related(body?.id) }) },
        { method: 'POST', path: '/api/search/author', door: 'agents', handle: async ({ body }) => ({ body: await more.fromAuthor(body?.id) }) },
        post('stop', async ({ run }) => {
          stop(run);
          return {};
        }),
      ],
      async stop() {
        [...running.keys()].forEach(stop);
        forget.forEach((name) => events.off(name, smart.forget));
      },
    };
  },
};
