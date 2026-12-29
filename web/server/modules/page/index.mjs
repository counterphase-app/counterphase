/**
 * The page in front of the person, for agents: looking at it and using it. One way for Ask and for an approved agent
 * outside Counterphase. The page does everything itself, through its own buttons and fields. Here it is decided who may,
 * which window, and what an agent hears: everything goes through the agents' door. See docs/agent-page.md.
 */
import { sourceOfAccount } from '../../account-book.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { line, paragraphs } from '../ask/answer.mjs';
import { createCleaner, describeThings } from './clean.mjs';
import { findPerson } from './people.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const WAIT_MS = 25_000;
/** A page that is there answers at once. One in the background can take a little. */
const ANSWER_MS = 8000;
/** A window that did not ask for so long is closed, or asleep. */
const GONE_MS = 90_000;
const MAX_STEPS = 12;
const VIEWER_RE = /^[0-9a-f]{16}$/;
/** Between two calls of one agent: together they are one request, with one Undo. */
const SAME_REQUEST_MS = 45_000;
const STOPPED_MS = 10 * 60_000;
export const PLACES = Object.freeze(['brief', 'mail', 'feed', 'calendar', 'saved', 'algorithm', 'settings']);
const SCROLLS = ['top', 'bottom', 'up', 'down'];
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const conflict = (message) => new CounterphaseError(message, 'conflict');

/** @param {{ waitMs?: number, answerMs?: number }} [options]   For tests @returns {import('../../contract.mjs').ServerModule} */
export function createPageModule({ waitMs = WAIT_MS, answerMs = ANSWER_MS } = {}) {
  return { id: 'page', start: async (ctx) => startPage(ctx, { waitMs, answerMs }) };
}
export default createPageModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
function startPage(ctx, { waitMs, answerMs }) {
  const { doors, now, agents } = ctx;
  const cleaner = createCleaner(ctx);
  /** @typedef {{ usedAt: number, seenAt: number, asks: any[], wake: Set<() => void> }} Window */
  /** @type {Map<string, Window>} */
  const windows = new Map();
  /** @type {Map<number, { viewer: string, take: (answer: any) => void }>} */
  const open = new Map();
  /** @type {Map<string, { n: number, at: number }>} By agent */
  const requests = new Map();
  /** @type {Map<string, number>} Until when an agent has to leave the page alone, because the person pressed Stop */
  const stopped = new Map();
  let last = now();
  let isOver = false;

  function windowOf(viewer) {
    if (!VIEWER_RE.test(viewer || '')) throw invalid('Say which window.');
    if (!windows.has(viewer)) windows.set(viewer, { usedAt: now(), seenAt: now(), asks: [], wake: new Set() });
    for (const [id, one] of windows) if (id !== viewer && now() - one.seenAt > GONE_MS && !one.wake.size) windows.delete(id);
    return windows.get(viewer);
  }

  /** One thing for a window to do. Answers what the page said. */
  function send(viewer, ask) {
    const one = windowOf(viewer);
    const n = (last += 1);
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        open.delete(n);
        one.asks = one.asks.filter((entry) => entry.n !== n);
      };
      const timer = setTimeout(() => {
        finish();
        reject(conflict('The page did not answer. Perhaps it was closed, or the person is in another window.'));
      }, answerMs);
      open.set(n, { viewer, take(answer) {
        finish();
        resolve(answer);
      } });
      one.asks.push({ n, ...ask });
      [...one.wake].forEach((wake) => wake());
      // No line is open while no agent uses the page. The one that always is tells it to open one.
      if (!one.wake.size) agents?.tell();
    });
  }

  /** Fire-and-forget update for the page (e.g. progressive mail reply text). Replaces any older queued stream for the same key. */
  function push(viewer, ask) {
    const one = windowOf(viewer);
    one.asks = one.asks.filter((entry) => !(entry.do === 'stream' && entry.key === ask.key));
    one.asks.push({ n: (last += 1), ...ask });
    [...one.wake].forEach((wake) => wake());
  }

  function stream({ body = {}, by }) {
    if (by !== 'ask') throw new CounterphaseError('Only Ask can stream reply text to the page.', 'not_allowed');
    const who = callerOf({ by, body });
    const text = typeof body.text === 'string' ? paragraphs(body.text).slice(0, 20_000) : '';
    if (!text) return {};
    const reply = typeof body.reply === 'string' && doors.agents.getItem(body.reply)?.kind === 'mail' ? body.reply : undefined;
    const at = ['whole', 'cursor', 'selected'].includes(body.at) ? body.at : 'whole';
    push(who.viewer, { do: 'stream', ...about(who), text, at, ...(reply ? { reply } : {}), ...(body.isNew === true ? { isNew: true } : {}) });
    return {};
  }

  // ---- Who, and which window -----------------------------------------------------------------------

  /** @returns {{ viewer: string, key: string, name: string }} */
  function callerOf({ by, body, agent }) {
    if (by === 'ask') return { viewer: body.viewer, key: `ask:${line(body.key, 40)}`, name: 'Your agent' };
    if (by !== 'agent' || !agent) throw new CounterphaseError(`Only an agent that the person approved by name can use the page. They approve it in Counterphase, under ${directionTo('privacy.connected')}.`, 'not_allowed');
    if (!agent.usesPage) throw new CounterphaseError(`Counterphase is running, but this agent may not use the page. The person can switch on “Can use the page” for it in Counterphase, under ${directionTo('privacy.connected')}.`, 'not_allowed');
    if ((stopped.get(agent.id) || 0) > now()) throw conflict('The person stopped you from using the page. Don’t try again now. Say what you wanted to do.');
    const [viewer] = [...windows].filter(([, one]) => now() - one.seenAt < GONE_MS || one.wake.size).sort(([, a], [, b]) => b.usedAt - a.usedAt)[0] || [];
    if (!viewer) throw conflict('Counterphase is not open in a browser now, so there is no page to look at. Your other tools still work.');
    const before = requests.get(agent.id);
    const n = before && now() - before.at < SAME_REQUEST_MS ? before.n : (last += 1);
    requests.set(agent.id, { n, at: now() });
    return { viewer, key: `agent:${agent.id}:${n}`, name: agent.name, agent: agent.id };
  }
  const about = ({ key, name, agent }) => ({ key, by: name, ...(agent ? { agent } : {}) });

  async function look(request) {
    const who = callerOf(request);
    const { ref, as = 'text' } = request.body || {};
    if (request.body?.part === true || ref !== undefined) {
      const said = cleaner.part(await send(who.viewer, { do: 'part', ...about(who), ref, as }));
      if (said === null) throw new CounterphaseError('There is no such thing on the page now.', 'not_found');
      return { text: said };
    }
    const page = cleaner.page(await send(who.viewer, { do: 'look', ...about(who) }));
    if (!page) throw conflict('The page could not be read.');
    return { page };
  }

  /** Only what is named here gets to the page. */
  function readStep(step) {
    if (!step || typeof step !== 'object') throw invalid('Each step is an object with “do”.');
    const ref = step.ref === undefined ? {} : { ref: line(step.ref, 60) };
    const words = () => {
      if (typeof step.text !== 'string') throw invalid(`“${line(step.do, 20)}” needs text.`);
      return paragraphs(step.text).slice(0, 20_000);
    };
    const needsRef = () => {
      if (!ref.ref) throw invalid(`“${line(step.do, 20)}” needs the ref of something on the page.`);
      return ref;
    };
    switch (step.do) {
      case 'press': return { do: 'press', ...needsRef() };
      case 'type': return { do: 'type', ...ref, text: words() };
      case 'replace': return { do: 'replace', ...ref, text: typeof step.text === 'string' ? paragraphs(step.text).slice(0, 20_000) : words(), ...(step.selected === true ? { selected: true } : {}) };
      case 'choose': return { do: 'choose', ...needsRef(), text: words() };
      case 'tick': return { do: 'tick', ...needsRef(), on: step.on !== false };
      case 'select': return { do: 'select', ...ref, text: words() };
      case 'scroll':
        if (!ref.ref && !SCROLLS.includes(step.to)) throw invalid(`Scroll to a ref, or to one of: ${SCROLLS.join(', ')}.`);
        return { do: 'scroll', ...ref, ...(ref.ref ? {} : { to: step.to }) };
      case 'open':
        // Through the agents' door. What is private is not there.
        if (typeof step.item !== 'string' || !(doors.agents.getItem(step.item) || doors.agents.listAll().has(step.item))) throw new CounterphaseError('There is no such item.', 'not_found');
        return { do: 'open', item: step.item };
      case 'go':
        if (!PLACES.includes(step.place)) throw invalid(`Go to one of: ${PLACES.join(', ')}.`);
        return { do: 'go', place: step.place };
      case 'attach': {
        const name = typeof step.name === 'string' ? line(step.name, 300) : '';
        const file = typeof step.file === 'string' ? line(step.file, 500) : '';
        const fromMail = step.fromMail && typeof step.fromMail === 'object' && typeof step.fromMail.id === 'string' && Number.isInteger(step.fromMail.n) ? { id: line(step.fromMail.id, 100), n: step.fromMail.n } : undefined;
        if (!name && !file && !fromMail) throw invalid('Name the file to attach.');
        return { do: 'attach', ...(name ? { name } : {}), ...(file ? { file } : {}), ...(fromMail ? { fromMail } : {}), ...(typeof step.reply === 'string' ? { reply: line(step.reply, 100) } : {}) };
      }
      default: throw invalid('That is not one of the steps.');
    }
  }

  const normName = (value) => String(value || '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  const isNoFolderError = (err) => err?.code === 'not_allowed' && /No folders are open/i.test(String(err?.message || ''));

  function matchOpenMailFile(openMail, name) {
    const files = Array.isArray(openMail?.files) ? openMail.files : [];
    if (!openMail?.id || !files.length || doors.agents.getItem(openMail.id)?.kind !== 'mail') return null;
    const wanted = String(name || '').trim();
    const lower = wanted.toLowerCase();
    const normWanted = normName(wanted);
    const exact = files.filter((f) => String(f.name || '').toLowerCase() === lower);
    if (exact.length === 1) return exact[0];
    const partial = files.filter((f) => {
      const fn = String(f.name || '').toLowerCase();
      return fn.includes(lower) || (normWanted && normName(f.name).includes(normWanted));
    });
    if (partial.length === 1) return partial[0];
    if (files.length === 1 && /^(the\s+)?(attachment|attached\s+file|file)$/i.test(normWanted)) return files[0];
    return null;
  }

  function normalizeAttachItem(raw) {
    if (typeof raw === 'string') {
      const trimmed = line(raw, 500);
      if (!trimmed) return null;
      return trimmed.startsWith('/') || trimmed.startsWith('~/') ? { file: trimmed } : { name: trimmed };
    }
    if (!raw || typeof raw !== 'object') return null;
    const file = typeof raw.file === 'string' ? line(raw.file, 500) : '';
    const name = typeof raw.name === 'string' ? line(raw.name, 300) : '';
    const fromMail = raw.fromMail && typeof raw.fromMail === 'object' && typeof raw.fromMail.id === 'string' && Number.isInteger(raw.fromMail.n) ? { id: line(raw.fromMail.id, 100), n: raw.fromMail.n } : undefined;
    if (!file && !name && !fromMail) return null;
    return { ...(file ? { file } : {}), ...(name ? { name } : {}), ...(fromMail ? { fromMail } : {}) };
  }

  async function openMailFiles(openMail) {
    const id = openMail?.id;
    if (!id || doors.agents.getItem(id)?.kind !== 'mail') return null;
    if (Array.isArray(openMail.files) && openMail.files.length) return { id, files: openMail.files };
    const detail = await ctx.request('GET', `/api/mail/message?id=${encodeURIComponent(id)}`, undefined, 'person').catch(() => null);
    const files = Array.isArray(detail?.files) ? detail.files.map(({ n, name }) => ({ n, name })) : [];
    return files.length ? { id, files } : null;
  }

  async function attachOne({ who, by, draftId, openMail, item }) {
    const agentName = who.name === 'Your agent' && by === 'ask' ? 'Ask' : who.name;
    const callAttach = (payload) => ctx.request('POST', '/api/mail/draft/agent-attach', { draftId, agentName, ...payload }, by);
    let attached;
    if (item.fromMail) {
      attached = await callAttach({ fromMail: item.fromMail });
    } else if (item.file) {
      attached = await callAttach({ file: item.file });
    } else {
      try {
        attached = await callAttach({ name: item.name });
      } catch (err) {
        const canTryMail = err?.code === 'not_found' || isNoFolderError(err);
        const resolvedMail = canTryMail ? await openMailFiles(openMail) : null;
        const matched = resolvedMail ? matchOpenMailFile(resolvedMail, item.name) : null;
        if (matched) {
          attached = await callAttach({ fromMail: { id: resolvedMail.id, n: matched.n } });
        } else {
          if (isNoFolderError(err)) {
            await send(who.viewer, { do: 'use', ...about(who), steps: [{ do: 'attach', noFolder: true }] }).catch(() => null);
          }
          throw err;
        }
      }
    }
    if (attached.alreadyAttached) {
      return { done: [`${attached.fileName} is already attached.`], didChange: false };
    }
    return send(who.viewer, { do: 'use', ...about(who), steps: [{ do: 'attach', draft: attached.draft }] });
  }

  async function use(request) {
    const { steps } = request.body || {};
    if (!Array.isArray(steps) || !steps.length || steps.length > MAX_STEPS) throw invalid(`Give 1 to ${MAX_STEPS} steps.`);
    const read = steps.map(readStep);
    const who = callerOf(request);
    if (!read.some((step) => step.do === 'attach')) {
      return toldOf(await send(who.viewer, { do: 'use', ...about(who), steps: read }));
    }
    const done = [];
    let didChange = false;
    for (const step of read) {
      if (step.do !== 'attach') {
        const res = toldOf(await send(who.viewer, { do: 'use', ...about(who), steps: [step] }));
        done.push(...res.done);
        if (res.didChange) didChange = true;
        if (res.isStopped) return { done, isStopped: true, didChange };
      } else {
        const info = await send(who.viewer, { do: 'draft', ...about(who), ...(step.reply ? { reply: step.reply } : {}) });
        if (!info?.draftId) {
          done.push(cleaner.scrub(line(info?.problem || 'Open a mail or start writing one before attaching a file.', 400)));
          return { done, isStopped: true, didChange };
        }
        try {
          const item = normalizeAttachItem(step);
          const res = toldOf(await attachOne({ who, by: request.by, draftId: info.draftId, openMail: info.openMail, item }));
          done.push(...res.done);
          if (res.didChange) didChange = true;
          if (res.isStopped) return { done, isStopped: true, didChange };
        } catch (err) {
          done.push(cleaner.scrub(line(err?.message || 'That file could not be attached.', 400)));
          return { done, isStopped: true, didChange };
        }
      }
    }
    return { done, isStopped: false, didChange };
  }
  const toldOf = (said) => ({
    done: Array.isArray(said?.done) ? said.done.slice(0, MAX_STEPS).map((one) => cleaner.scrub(line(one, 400))) : [], isStopped: said?.isStopped === true, didChange: said?.didChange === true,
  });

  /** The reply or the new mail. People are found in mail that the agent may see, and nothing is sent. */
  async function write(request) {
    const { body = {}, by } = request;
    const { reply, at = 'whole' } = body;
    const item = reply === undefined ? null : doors.agents.getItem(reply);
    if (reply !== undefined && (item?.kind !== 'mail' || ['drafts', 'junk'].includes(item.mail?.box))) throw invalid('Only a mail can be answered. Leave it out for a new mail.');
    if (!['whole', 'cursor', 'selected'].includes(at)) throw invalid('Say where the text goes: whole, cursor or selected.');
    const who = callerOf(request);
    // A new mail comes from an account that the agent may see.
    const account = reply ? undefined : ctx.accounts.list('mail').map(sourceOfAccount).find((source) => doors.agents.seesSource(source));
    if (!reply && !account) throw conflict(`There is no mail account that you may use. The person decides that in Counterphase, under ${directionTo('privacy.agents')}.`);
    const step = { do: 'mail', ...(reply ? { reply } : { account }), at, ...(typeof body.text === 'string' ? { text: paragraphs(body.text).slice(0, 20_000) } : {}), ...(typeof body.subject === 'string' ? { subject: line(body.subject, 300) } : {}), ...(body.everyone === true ? { everyone: true } : {}), ...(body.isOnlyThese === true ? { isOnlyThese: true } : {}), to: [], cc: [], offer: [] };
    const notes = [];
    const wanted = /** @type {const} */ (['to', 'cc']).flatMap((field) => (Array.isArray(body[field]) ? body[field].slice(0, 20).map((name) => ({ field, name: line(name, 200) })) : [])).filter(({ name }) => name);
    if (wanted.length) {
      const { people } = await ctx.request('GET', '/api/mail/people/known', undefined, 'ask');
      for (const { field, name } of wanted) {
        const { person, several, problem } = findPerson(name, people, { said: by === 'ask' ? String(body.said || '') : null });
        if (person && by === 'ask') step[field].push(person);
        // An agent outside is asked by somebody whom Counterphase doesn't hear, so the person says yes to each address.
        else if (person) step.offer.push({ field, people: [person] });
        else if (several) step.offer.push({ field, people: several });
        else notes.push(problem);
        if (several || (person && by !== 'ask')) notes.push(`“${name}”: the person sees ${several ? 'the people with that name' : 'the address'} as a button, and chooses. Don’t add one yourself.`);
      }
    }
    const raw = await send(who.viewer, { do: 'use', ...about(who), steps: [step] });
    const said = toldOf(raw);
    const toAttach = Array.isArray(body.attach) ? body.attach.slice(0, 10).map(normalizeAttachItem).filter(Boolean) : [];
    if (!said.isStopped && toAttach.length && raw?.draftId) {
      for (const attachItem of toAttach) {
        try {
          const res = toldOf(await attachOne({ who, by, draftId: raw.draftId, openMail: raw.openMail || (reply ? { id: reply, files: [] } : null), item: attachItem }));
          said.done.push(...res.done);
          if (!res.didChange && res.done.length) notes.push(...res.done);
          if (res.didChange) said.didChange = true;
          if (res.isStopped) {
            said.isStopped = true;
            break;
          }
        } catch (err) {
          said.done.push(cleaner.scrub(line(err?.message || 'That file could not be attached.', 400)));
          said.isStopped = true;
          break;
        }
      }
    }
    // The agent may have sent a name that only private mail has: that stays the word private.
    return { ...said, added: [...step.to, ...step.cc], notes: notes.map((note) => cleaner.scrub(note)) };
  }

  // ---- The page ------------------------------------------------------------------------------------

  async function wait(query) {
    const viewer = query.get('viewer');
    const one = windowOf(viewer);
    one.seenAt = now();
    const patience = Math.min(waitMs, Number(query.get('wait')) || 0);
    if (!one.asks.length && !isOver && patience > 0) {
      await new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          one.wake.delete(finish);
          resolve(undefined);
        };
        const timer = setTimeout(finish, patience);
        one.wake.add(finish);
      });
    }
    one.seenAt = now();
    const asks = one.asks;
    one.asks = [];
    return { asks };
  }

  const post = (name, door, handle, more = {}) => ({ method: /** @type {const} */ ('POST'), path: `/api/page/${name}`, door, ...more, handle: async (request) => ({ body: { ok: true, ...(await handle(request)) } }) });
  return {
    // The page asks for its line only when this module is there.
    status: (door) => (door.name === 'person' ? { isOn: true } : undefined),
    routes: [
      { method: /** @type {const} */ ('GET'), path: '/api/page/wait', door: /** @type {const} */ ('person'), handle: async ({ query }) => ({ body: await wait(query) }) },
      post('answer', 'person', async ({ body }) => {
        const one = open.get(body?.n);
        if (one && one.viewer === body.viewer) one.take(body.answer);
      }),
      /** The person is using this window. */
      post('here', 'person', async ({ body }) => void Object.assign(windowOf(body?.viewer), { usedAt: now(), seenAt: now() })),
      post('stop', 'person', async ({ body }) => void (typeof body?.agent === 'string' && stopped.set(body.agent.slice(0, 40), now() + STOPPED_MS))),
      post('look', 'agents', look),
      post('use', 'agents', use, { asksPerson: true }),
      post('mail', 'agents', write, { asksPerson: true }),
      post('stream', 'agents', stream),
    ],
    async stop() {
      isOver = true;
      for (const one of windows.values()) [...one.wake].forEach((wake) => wake());
      for (const { take } of [...open.values()]) take(null);
    },
  };
}

export { describeThings };
