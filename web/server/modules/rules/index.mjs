/**
 * What the person wants more or less of, from one click or in their own words, with exceptions.
 *
 * - Only the person makes, changes or confirms a rule. An agent can suggest one. No text of an item ever becomes a rule.
 * - A rule lowers an item or moves it out of view. Nothing is deleted, and nothing happens in a mailbox.
 * - Unsure, or the AI is away: the item is shown. What the person saved, pinned or kept for later always is.
 * - Of a private mail only the sender and the subject are read, on this computer.
 */
import { describeRule, describeWhat, fitsAll } from '../../../src/shared/moreLess/match.js';
import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { createAgentFirst } from '../ai/agent-first.mjs';
import { openBook } from './book.mjs';
import { createClicks } from './clicks.mjs';
import { createDrafts } from './drafts.mjs';
import { canMove, createItems, RULED_KINDS } from './items.mjs';
import { createHidden } from './hidden.mjs';
import { createJudge } from './judge.mjs';
import { makeMute } from './mutes.mjs';
import { isAboutMail } from './parse.mjs';
import { createProposals } from './proposals.mjs';
import { forgetInRules } from './tables.mjs';
import { createVerdicts } from './verdicts.mjs';
import { want } from './want.mjs';

const MAX_SHOWN = 1000;
const DONE = { pause: 'Paused', resume: 'Resumed', delete: 'Deleted' };
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** @param {{ quietMs?: number, retryMs?: number, agentFirst?: ReturnType<typeof createAgentFirst>, timeoutMs?: number }} [options]  For tests @returns {import('../../contract.mjs').ServerModule} */
export function createRulesModule({ quietMs = 1500, retryMs = 5 * 60_000, agentFirst, timeoutMs } = {}) {
  return { id: 'rules', start: async (ctx) => startRules(ctx, { quietMs, retryMs, agentFirst, timeoutMs }) };
}
export default createRulesModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
function startRules(ctx, options) {
  const { store, now, onWarning, askAi, hasAi = () => true, getAgentFirst } = ctx;
  const localRunner = createAgentFirst({
    now,
    door: ctx.doors.agents,
    store,
    hasAi,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
  const resolveAgentFirst = () => options.agentFirst || getAgentFirst?.() || localRunner;
  const items = createItems(ctx);
  const feedbackOf = () => new Map(book.rules().filter(({ paused }) => !paused).flatMap(({ items = {}, effect }) =>
    Object.entries(items).filter(([, item]) => Number.isFinite(item.feedbackAt)).map(([id, item]) => [id, { wish: effect, at: item.feedbackAt }])));
  const announce = () => {
    const next = feedbackOf();
    const changes = new Map();
    for (const id of new Set([...feedback.keys(), ...next.keys()])) {
      const before = feedback.get(id);
      const after = next.get(id);
      if (before?.wish !== after?.wish || before?.at !== after?.at) changes.set(id, after ?? null);
    }
    feedback = next;
    store.events.emit(EVENTS.rulesChanged, { ruleOf, feedback: changes });
    store.touch();
    hidden.wake();
  };
  const book = openBook({ store, now, onChange: announce });
  let feedback = feedbackOf();
  const judge = createJudge(book.verdict, {
    isOffline: () => {
      const af = resolveAgentFirst();
      return !hasAi() || af.isOverBudget() || Boolean(af.fallbackFor('rules')?.active);
    },
  });
  const verdicts = createVerdicts({ book, judge, items, askAi, now, onWarning, onStatus: store.touch, getAgentFirst: resolveAgentFirst, ...options });
  const hidden = createHidden({ store, book, items, ruleOf, now, onWarning, quietMs: options.quietMs });
  const clicks = createClicks({ book, judge, items, askAi, now });
  const drafts = createDrafts({ book, judge, items, verdicts, askAi, now, getAgentFirst: resolveAgentFirst });
  const proposals = createProposals({ book, now });

  // ---- The order ---------------------------------------------------------------------------------

  /** What the rules say about an item as clients see it. `madeAt` is when the rule was made, `since` when its answer came. */
  function ruleOf(item) {
    if (!book.rules().length || !canMove(item)) return null;
    const seen = items.look(item);
    const copies = new Set(ctx.doors.person.storyMembers(item.id));
    const shared = copies.size > 1 && book.rules().filter((rule) => !rule.paused && rule.origin === 'click'
      && [...copies].some((id) => Object.hasOwn(rule.items || {}, id))).sort(newestFirst)[0];
    const found = shared ? { rule: shared, since: shared.changedAt } : seen && judge.decide(book.rules(), seen);
    return found && { id: found.rule.id, effect: found.rule.effect, madeAt: found.rule.changedAt, since: found.since, rule: found.rule, why: found.why };
  }

  function decorate(list) {
    if (!book.rules().length) return list;
    const kept = [];
    const lowered = [];
    for (const item of list) {
      const found = RULED_KINDS.includes(item.kind) ? ruleOf(item) : null;
      const what = found && describeWhat(found.rule);
      // An item of the open page keeps its place when the rule is older than the page.
      if (!found || (item.pageKeeps && found.effect !== 'more' && !found.rule.mute)) (item.lowered ? lowered : kept).push(item);
      else if (found.effect === 'more') (item.lowered ? lowered : kept).push({ ...item, ruledBy: found.id, ...(item.why ? {} : { why: `You asked for more of ${what}.` }) });
      else {
        const why = found.effect === 'never' ? `Hidden by your rule “${describeRule(found.rule)}”.` : `Shown lower, because you asked for less of ${what}.`;
        // Only what the rule is about, and never its exception: that can name something that this reader may not know.
        lowered.push({ ...item, priority: 'normal', lowered: true, why, ruledBy: found.id, ...(found.effect === 'never' ? { hiddenBy: { id: found.id, label: describeRule(found.rule) } } : {}) });
      }
    }
    return [...kept, ...lowered];
  }

  // ---- What clients are told ----------------------------------------------------------------------

  const viewOf = (rule) => ({
    id: rule.id, at: rule.at, origin: rule.origin, effect: rule.effect, label: describeRule(rule), what: describeWhat(rule), isMail: isAboutMail(rule),
    ...(rule.unless ? { unless: rule.unless.text, ...(rule.unless.words ? { words: rule.unless.words } : {}) } : {}), ...(rule.text ? { text: rule.text } : {}),
    ...(rule.paused ? { paused: true } : {}), ...(rule.proposed ? { proposed: true } : {}),
    ...(rule.mute ? { mute: rule.mute.kind, isMail: ['sender', 'promotions'].includes(rule.mute.kind) } : {}),
  });
  const newestFirst = (a, b) => b.changedAt - a.changedAt;

  /** An agent hears nothing here, also not that there is something. It has `list`. */
  function status(door) {
    if (door?.name !== 'person') return undefined;
    const fallback = resolveAgentFirst().fallbackFor('rules');
    return {
      list: book.rules().sort(newestFirst).map(viewOf), felt: clicks.felt(), proposals: proposals.pending().map(({ id, text, by, at }) => ({ id, text, by, at })), ...verdicts.status(),
      ...(fallback ? { fallback } : {}),
    };
  }

  /** Rules that say nothing an agent could not see: not about private mail, and not about a source it may not know. */
  async function listFor(door) {
    if (door.name === 'person') return book.rules().sort(newestFirst).map(viewOf);
    const all = await items.all();
    const isKnown = ({ what }) => {
      const covered = all.filter((item) => fitsAll(what, item));
      const source = what.find(({ by }) => by === 'source');
      return covered.every(({ id }) => items.isOpen(id)) && (covered.length > 0 || (source && door.seesSource(source.value)));
    };
    const secret = await items.privateNames();
    const found = [];
    for (const rule of book.rules().sort(newestFirst)) {
      if (rule.mute) continue;
      const { id, at, effect, label, what, unless, paused } = viewOf(rule);
      if (isKnown(rule) && !secret.areIn([rule.text, unless, rule.unless?.words, label].flat().join(' '))) found.push({ id, at, effect, label, what, ...(unless ? { unless } : {}), ...(paused ? { paused } : {}) });
    }
    return found;
  }

  // ---- Changes by the person ------------------------------------------------------------------------

  function changeRule({ id, action }) {
    const rule = typeof id === 'string' ? book.rule(id) : null;
    if (!rule) throw new CounterphaseError('That rule is no longer there.', 'conflict');
    const { paused: _paused, ...running } = rule;
    const next = { pause: { ...rule, paused: true }, resume: { ...running, changedAt: now() }, delete: null };
    if (!Object.hasOwn(next, action)) throw invalid('Choose pause, resume or delete.');
    return { change: book.change(`${DONE[action]}: ${describeRule(rule)}`, { [id]: next[action] }, { row: { label: `${DONE[action]} a rule` } }) };
  }

  /** Items are shown again, and the rule stays. `ids` is Undo of what a rule hid, which has its own row in “Recently changed”. */
  async function showItems({ id, ids }) {
    const asked = Array.isArray(ids) ? ids : [id];
    const found = (await items.all()).filter((item) => asked.includes(item.id) && ['less', 'never'].includes(judge.decide(book.rules(), item)?.rule.effect));
    if (!found.length) throw new CounterphaseError(ids ? 'No rule hides this any more.' : 'No rule hides this item.', 'conflict');
    const patch = {};
    // Behind a stricter rule there can be another one.
    for (const rule of book.rules().filter(({ effect, paused }) => effect !== 'more' && !paused)) {
      const held = found.filter((item) => judge.apply(rule, item)?.holds).map((item) => item.id);
      if (held.length) patch[rule.id] = { ...rule, shown: [...(rule.shown || []), ...held].slice(-MAX_SHOWN) };
    }
    return { change: book.change('Showed one item again', patch, { row: ids ? null : { label: 'Showed again', title: found[0].title, item: id } }) };
  }

  function undo({ change }) {
    if (typeof change !== 'string') throw invalid('Say what to undo.');
    const { label } = book.undo(change);
    clicks.undone(change);
    return { undone: label };
  }

  const route = (name, door, work, method = /** @type {'GET' | 'POST'} */ ('POST')) => ({
    method, path: `/api/rules/${name}`, door,
    handle: async (request) => {
      if (method === 'POST' && !isRecord(request.body)) throw invalid('Expected a JSON object.');
      const body = await work(request.body, request);
      if (door === 'person' && method === 'POST') verdicts.wake();
      return { body: { ok: true, ...body, ...(door === 'person' ? { rules: status(request.door) } : {}) } };
    },
  });

  // ---- What happens elsewhere ------------------------------------------------------------------------

  const onAdded = () => {
    verdicts.wake();
    hidden.wake();
  };
  const forget = (isGone, isDeleted) => {
    clicks.forgetItems(isGone);
    drafts.forgetAll();
    book.tidy((records) => forgetInRules(records, { isGone, isDeleted }));
  };
  const isPrivate = (id) => store.privacy.isPrivate(id);
  const onPrivate = () => forget(isPrivate);
  const onRemoved = ({ ids }) => {
    const gone = new Set(ids);
    forget((id) => gone.has(id) || isPrivate(id), (id) => gone.has(id));
  };
  const onBriefMissedReady = () => { store.events.emit(EVENTS.rulesChanged, { ruleOf }); };
  const listeners = { [EVENTS.itemsAdded]: onAdded, [EVENTS.choicesChanged]: onAdded, [EVENTS.madePrivate]: onPrivate, [EVENTS.sourceRemoved]: onRemoved, 'brief-missed-ready': onBriefMissedReady };
  for (const [name, listener] of Object.entries(listeners)) store.events.on(name, listener);
  // An earlier version can have run in between, and it does not know these tables. Items also leave by their age.
  const isGone = (id) => !store.hasItem(id);
  forget((id) => isGone(id) || isPrivate(id), isGone);
  announce();
  verdicts.wake();

  return {
    routes: [
      route('list', 'caller', async (_body, { door }) => ({ rules: await listFor(door), suggested: proposals.pending().map(({ text, at }) => ({ text, at })) }), 'GET'),
      { ...route('propose', 'caller', async (body, { by }) => ({ suggested: proposals.add(body, by === 'ask' ? 'ask' : 'agent').text })), asksPerson: true },
      route('feel', 'person', async (body) => ({ said: await clicks.feel(body) })),
      route('refined', 'person', async ({ id }) => ({ said: await clicks.refined(id) })),
      route('forget', 'person', async ({ id }) => ({ change: await clicks.forget(id) })),
      route('want', 'person', async (body) => want({ book, now }, body)),
      route('mute', 'person', async (body) => makeMute({ book, items, now }, body)),
      route('draft', 'person', async (body) => ({ draft: await drafts.make(body) })),
      route('look', 'person', async ({ draft }) => ({ draft: await drafts.look(draft) })),
      route('save', 'person', async ({ draft }) => drafts.save(draft)),
      route('change', 'person', async (body) => changeRule(body)),
      route('show', 'person', showItems),
      route('undo', 'person', async (body) => undo(body)),
      route('decline', 'person', async ({ id }) => void proposals.decline(id)),
    ],
    decorate,
    status,
    async stop() {
      for (const [name, listener] of Object.entries(listeners)) store.events.off(name, listener);
      await Promise.all([verdicts.stop(), hidden.stop()]);
      await clicks.finished();
    },
  };
}
