/**
 * The layout, topics and order of sections, kept on the server so that every browser shows the same, and
 * what the person's own agent may change.
 *
 * An agent can be talked into something by an article. So it can only change what is listed here, every
 * change is checked like a pasted configuration, announced on the page and can be undone, and there is a
 * limit. Labels are written here and never taken from the agent. A new source is only suggested, because
 * the lookup itself sends the address out. See suggestions.mjs.
 */
import { modulesInOrderOf, sectionsInOrderOf } from '../../../src/shared/moduleOrder.js';
import { normalizeSavedShortcuts } from '../../../src/shared/shortcuts.js';
import { DEFAULT_LOOKS } from '../../../src/shared/themes.js';
import { DEFAULT_SERVER_LAYOUT, parseServerLayout } from '../../../src/state/customization.js';
import { isViewField, VIEW_FIELDS } from '../../../src/state/viewSettings.js';
import { EVENTS, MODULES } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { describeLayout, describeSources } from './describe.mjs';
import { loweredBy } from './less.mjs';
import { check, readPageRequest, readTopicRequest } from './requests.mjs';
import { createSettings, MAX_PAUSE_MS } from './settings/engine.mjs';
import { settingOf } from './settings/table.mjs';
import { current, MAX_ADDRESS, pending, readAddress, restoreSuggestions, withSuggestion } from './suggestions.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const FORMAT = 'counterphase-layout-1';
export const MAX_VERSIONS = 10;
const HOUR_MS = 3_600_000;
/** Not more than the versions that are kept, so that everything an agent did in an hour can be undone. */
export const AGENT_CHANGES_PER_HOUR = MAX_VERSIONS;
export const MAX_SOURCES_AT_ONCE = 5;
/** Moving a section three places is one change, not three. */
const SAME_CHANGE_MS = 30_000;
const WAIT_MS = 25_000;

const FIELDS = Object.keys(DEFAULT_SERVER_LAYOUT);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const conflict = (message) => new CounterphaseError(message, 'conflict');
const outdated = () => conflict('Something else changed in the meantime. Look at the latest change first.');
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * @typedef {import('../../../src/state/customization.js').ServerLayout} ServerLayout
 * @typedef {{ action: 'add' | 'remove', id?: string, title: string, address: string }} SourceStep
 * @typedef {{ id: number, at: number, by: 'agent' | 'ask' | 'page', label: string, fields: string[], before?: ServerLayout, sources?: SourceStep[], brief?: BriefStep }} Version
 *   Only the `fields` of `before` are put back. One of them can be `brief`
 * @typedef {{ before: Record<string, any>, after: Record<string, any> }} BriefStep   Choices of the Brief and the side panel
 */

/**
 * @param {{ waitMs?: number }} [options]  For tests
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createLayoutModule({ waitMs = WAIT_MS } = {}) {
  return { id: 'layout', start: (ctx) => startLayout(ctx, waitMs) };
}
export default createLayoutModule();

async function startLayout(ctx, waitMs) {
  const { settings, store, request, now } = ctx;
  /** The menu has the order of the modules, so the sections follow it, also in what Undo brings back. */
  const inMenuOrder = (layout) => ({ ...layout, sections: sectionsInOrderOf(layout.sections, store.choices.modules()) });
  const stored = restore(await settings.read());
  const first = inMenuOrder(stored.layout);
  ctx.setBriefEnabled?.(first.sections.includes('today'));
  // A browser that was here before the server kept the layout must not bring back another order.
  let data = { ...stored, saved: stored.saved || !same(first, DEFAULT_SERVER_LAYOUT), layout: first, versions: stored.versions.map((version) => (version.before ? { ...version, before: inMenuOrder(version.before) } : version)) };
  let queue = Promise.resolve();
  let sourceQueue = Promise.resolve();
  const agentChanges = [];
  const waiting = new Set();
  const newsNow = () => ctx.agents?.news() ?? 0;
  const stopHearing = ctx.agents?.whenNews(() => { for (const answer of [...waiting]) answer(); });
  /** How many times new mail arrived. A page that waits wakes for it, see `waitForChange`. */
  let mailArrivals = 0;
  const onMailArrived = () => {
    mailArrivals += 1;
    for (const answer of [...waiting]) answer();
  };
  store.events?.on?.(EVENTS.mailArrived, onMailArrived);

  /** The front page is chosen before this feature runs, so it needs the topics themselves. */
  const announceTopics = (by) => store.events.emit(EVENTS.topicsChanged, { interests: data.layout.interests, less: data.layout.less, ...(by ? { by: originOf(by) } : {}) });
  announceTopics();

  // ---- Saving -----------------------------------------------------------------------------------

  /** One change at a time. Memory changes only after the file is written. `change` may throw to refuse. */
  function update(change, by, { isFollowing = false } = {}) {
    const run = queue.then(async () => {
      const before = data.layout.sections;
      const next = change(data);
      if (next === data) return;
      await settings.write(next);
      recordChange(data.layout, next.layout, by);
      data = next;
      ctx.setBriefEnabled?.(data.layout.sections.includes('today'));
      // Only when this change was about the order. A menu that the person changed during the writing must not go back.
      if (!isFollowing && !same(before, next.layout.sections)) await orderModules();
      announceTopics(by);
      store.touch();
      for (const answer of [...waiting]) answer();
    });
    queue = run.catch(() => {});
    return run;
  }

  /** Another order of the sections is another menu. */
  async function orderModules() {
    const modules = store.choices.modules();
    const next = modulesInOrderOf(modules, data.layout.sections);
    if (same(next, modules)) return;
    // What is not built yet is on as soon as it is there.
    const list = next.map(({ ready, ...module }) => (ready === false ? { ...module, on: true } : module));
    await store.choose([['modules', 'list', list]], { isFollowing: true });
  }

  /** The person can also move the modules, in Settings. That is no version here: it is in “Recently changed” by itself. */
  let isFollowWaiting = false;
  store.events.on(EVENTS.choicesChanged, () => {
    // One that waits follows all of them, so that quick changes do not each wait for the disk.
    if (isFollowWaiting) return;
    isFollowWaiting = true;
    // Looked at when its turn comes, because another change can be on its way to the file now.
    void update((value) => {
      isFollowWaiting = false;
      const layout = inMenuOrder(value.layout);
      return same(layout, value.layout) ? value : { ...value, saved: true, seq: value.seq + 1, layout };
    }, undefined, { isFollowing: true }).catch(() => {});
  });

  /** For “Recently changed”, which goes back further than the versions here. */
  function recordChange(before, after, by) {
    const fields = FIELDS.filter((field) => !same(before[field], after[field]));
    if (!by || !fields.length) return;
    const pick = (layout) => Object.fromEntries(fields.map((field) => [`layout:${field}`, layout[field]]));
    store.recordChange({
      kind: 'layout', by: originOf(by), label: describeLayout(before, after), before: pick(before), after: pick(after), merges: true,
      undo: { path: '/api/layout/change', body: Object.fromEntries(fields.map((field) => [field, before[field]])) },
    });
  }

  function addVersion(value, by, version) {
    const seq = value.seq + 1;
    return {
      seq,
      last: { id: seq, by, label: version.label, sources: Boolean(version.sources) },
      versions: [...value.versions, { id: seq, at: now(), by, ...version }].slice(-MAX_VERSIONS),
    };
  }

  /** @param {(current: ServerLayout) => Partial<ServerLayout>} makePatch */
  function changeLayout(by, makePatch) {
    return update((value) => {
      const layout = { ...value.layout, ...check(makePatch(value.layout, store.choices.modules())) };
      const fields = FIELDS.filter((field) => !same(layout[field], value.layout[field]));
      if (!fields.length) return value.saved ? value : { ...value, saved: true };
      const chosenView = withChosen(value.chosenView, fields);
      // Small choices that the person makes themselves, such as a speed, would push everything else out of the versions.
      if (by === 'page' && fields.every(isViewField)) return { ...value, saved: true, seq: value.seq + 1, layout, chosenView, ...forgetFields(value, fields) };

      const last = value.versions.at(-1);
      const continues = by === 'page' && last?.by === 'page' && now() - last.at < SAME_CHANGE_MS &&
        fields.length === 1 && ['sections', 'theme', 'looks'].includes(fields[0]) && same(last.fields, fields);
      if (!continues) {
        const version = { label: describeLayout(value.layout, layout), fields, before: value.layout };
        return { ...value, saved: true, layout, chosenView, ...addVersion(value, by, version) };
      }
      // Back where it started, so there is nothing left to undo.
      const versions = value.versions.slice(0, -1);
      if (same(last.before, layout)) return { ...value, layout, seq: value.seq + 1, versions, last: null };
      return { ...value, layout, ...addVersion({ ...value, versions }, by, { ...last, at: now(), label: describeLayout(last.before, layout) }) };
    }, by);
  }

  /** What an agent changed at once with its settings: one version, with what changed in the Brief next to the layout. */
  function applyDraft(by, { change, brief, label }) {
    return update((value) => {
      const layout = { ...value.layout, ...check(change(value.layout)) };
      const fields = FIELDS.filter((field) => !same(layout[field], value.layout[field]));
      const words = [...(fields.length ? [describeLayout(value.layout, layout)] : []), ...(brief ? [label] : [])].join('. ');
      if (!words) return value;
      const version = { label: words, fields: [...fields, ...(brief ? ['brief'] : [])], before: value.layout, ...(brief ? { brief } : {}) };
      return { ...value, saved: true, layout, chosenView: withChosen(value.chosenView, fields), ...addVersion(value, by, version) };
    }, by);
  }

  /** What a browser had before the server kept it. Only what nobody chose here yet, and that is no change to announce. */
  const carryView = (body) => update((value) => {
    if (!Object.keys(body).every(isViewField)) throw invalid('Only how things are shown can be taken along.');
    const mine = Object.fromEntries(Object.entries(check(body)).filter(([field]) => !value.chosenView.includes(field)));
    if (!Object.keys(mine).length) return value;
    return { ...value, seq: value.seq + 1, layout: { ...value.layout, ...mine }, chosenView: withChosen(value.chosenView, Object.keys(mine)) };
  });

  /** The limit for agents. */
  function countChange() {
    const at = now();
    const list = agentChanges;
    while (list.length && list[0] <= at - HOUR_MS) list.shift();
    if (list.length >= AGENT_CHANGES_PER_HOUR) {
      const minutes = Math.max(1, Math.ceil((list[0] + HOUR_MS - at) / 60_000));
      throw conflict(`An agent can change Counterphase ${AGENT_CHANGES_PER_HOUR} times an hour, and that limit is reached. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}. The person can always change this in Counterphase.`);
    }
    list.push(at);
  }

  // ---- Sources ----------------------------------------------------------------------------------

  const listSources = async (by) => (await request('GET', '/api/sources/list', undefined, originOf(by))).sources;

  /** One at a time and apart from the layout, because a lookup can take a while. */
  function withSources(work) {
    const run = sourceQueue.then(work);
    sourceQueue = run.catch(() => {});
    return run;
  }

  /** Adding is the person's. An agent gets here only to take back a removal, which names an address that was followed. */
  async function addSource(address) {
    const before = new Set((await listSources('page')).map(({ id }) => id));
    const { added, sources } = await request('POST', '/api/sources/add', { address }, 'person');
    const fresh = sources.filter(({ id }) => !before.has(id));
    const source = fresh.find(({ title }) => title === added) || fresh[0];
    return { action: 'add', title: cleanLine(added, 100), address: source?.address || address, id: source?.id || '' };
  }

  async function removeSource(id, by) {
    const { removed } = await request('POST', '/api/sources/remove', { id }, originOf(by));
    return { action: 'remove', title: cleanLine(removed.title, 100), address: removed.address, id };
  }

  const sourceVersion = (steps) => ({ label: describeSources(steps), fields: ['sources'], sources: steps });

  /**
   * Does nothing when the person already did it by hand. Adding back uses the address that was followed, as
   * the sources feature named it at that time, and never anything that an agent wrote.
   */
  async function revert(step, by) {
    const isFollowed = (await listSources('page')).some(({ id }) => id === step.id);
    if (step.action === 'add' && isFollowed) await removeSource(step.id, by);
    if (step.action === 'remove' && !isFollowed) await addSource(step.address);
  }

  /** Does as much as possible. What worked is one version, and what did not is explained. */
  async function removeSources({ remove, ...rest }, by) {
    const ids = readList(remove, rest);
    return withSources(async () => {
      const known = new Set((await listSources(by)).map(({ id }) => id));
      if (!ids.every((id) => known.has(id))) throw invalid('Use the ids in "following" from list_sources. Nothing was changed.');
      countChange();
      const steps = [];
      const problems = [];
      for (const id of ids) {
        try {
          steps.push(await removeSource(id, by));
        } catch (err) {
          problems.push({ source: cleanLine(id, 300), problem: messageOf(err) });
        }
      }
      if (steps.length) await update((value) => ({ ...value, ...addVersion(value, by, sourceVersion(steps)) }));
      return problems;
    });
  }

  // ---- Suggestions ------------------------------------------------------------------------------

  /** Only checks and stores text. Nothing here may use the network, not even to look up a name. */
  async function suggestSources({ addresses, ...rest }, by, agent, { isCounted = false } = {}) {
    const wanted = readList(addresses, rest);
    if (!isCounted) countChange();
    const followed = new Set((await listSources(by)).map(({ address }) => address));
    const problems = [];
    await update((value) => {
      let next = value;
      for (const entry of wanted) {
        try {
          const address = readAddress(entry);
          if (followed.has(address)) throw invalid('The person already follows that address.');
          const id = next.seq + 1;
          next = { ...next, seq: id, suggestions: withSuggestion(next.suggestions, { id, address, at: now(), ...madeBy(agent) }) };
        } catch (err) {
          problems.push({ source: cleanLine(entry, MAX_ADDRESS), problem: messageOf(err) });
        }
      }
      return next;
    });
    return problems;
  }

  /** An agent can only ask. What is learnt is the person's own. */
  async function suggestPause({ until, ...rest }, agent) {
    const at = now();
    if (Object.keys(rest).length || !Number.isSafeInteger(until) || until <= at || until > at + MAX_PAUSE_MS) throw invalid('Give a time in the coming year, until which nothing should be learnt.');
    await agentSettings.checkPause(until);
    countChange();
    await update((value) => ({ ...value, seq: value.seq + 1, suggestions: withSuggestion(value.suggestions, { id: value.seq + 1, pauseUntil: until, at, ...madeBy(agent) }) }));
  }

  /** Which parts of Counterphase are on is the person's choice. Only names from our own list are kept, never a text. */
  async function suggestModules({ on = [], off = [], ...rest }, agent) {
    const named = [on, off].flat();
    const isList = Array.isArray(on) && Array.isArray(off) && named.length && named.every((id) => typeof id === 'string' && Object.hasOwn(MODULES, id) && MODULES[id].isReady !== false);
    if (Object.keys(rest).length || !isList || new Set(named).size !== named.length) throw invalid('Name each part of Counterphase once, to switch on or off.');
    const chosen = new Map((await request('GET', '/api/choices/modules', undefined, 'person')).modules.map((one) => [one.id, one.on]));
    const changes = Object.fromEntries([...on.map((id) => [id, true]), ...off.map((id) => [id, false])].filter(([id, isOn]) => chosen.get(id) !== isOn));
    if (!Object.keys(changes).length) throw invalid('It is already like that.');
    countChange();
    await update((value) => ({ ...value, seq: value.seq + 1, suggestions: withSuggestion(value.suggestions, { id: value.seq + 1, modules: changes, at: now(), ...madeBy(agent) }) }));
  }

  async function switchModules(changes) {
    const { modules } = await request('GET', '/api/choices/modules', undefined, 'person');
    await request('POST', '/api/choices/modules', { modules: modules.map((one) => ({ ...one, on: changes[one.id] ?? one.on })) }, 'person');
  }

  const findSuggestion = (id) => {
    const found = pending(data.suggestions, now()).find((entry) => entry.id === id);
    if (!found) throw conflict('That suggestion is no longer there.');
    return found;
  };

  /** Only for the click of the person. The address is the stored one that the page shows. */
  const acceptSuggestion = (id) =>
    withSources(async () => {
      const suggestion = findSuggestion(id);
      const { address, pauseUntil, modules } = suggestion;
      let step;
      if (suggestion.setting) await agentSettings.accept(suggestion);
      else if (modules) await switchModules(modules);
      else if (pauseUntil) {
        await agentSettings.checkPause(pauseUntil);
        await request('POST', '/api/ai/learning/pause', { until: pauseUntil }, 'person');
      }
      else step = await addSource(address);
      await update((value) => ({
        ...value,
        // The others are no version of the page. The person changes them where they are shown.
        ...(step ? addVersion(value, 'page', sourceVersion([step])) : { seq: value.seq + 1 }),
        suggestions: value.suggestions.filter((entry) => entry.id !== id),
      }));
    });

  async function declineSuggestion(id) {
    findSuggestion(id);
    await update((value) => ({
      ...value,
      seq: value.seq + 1,
      suggestions: current(value.suggestions, now()).map((entry) => (entry.id === id ? { ...entry, declined: true } : entry)),
    }));
  }

  // ---- Undo -------------------------------------------------------------------------------------

  /** Takes back the last version. `id` is the one that was shown, so that nothing else is undone by surprise. */
  async function undo(by, id) {
    await queue;
    const version = data.versions.at(-1);
    if (!version) throw conflict('There is nothing to undo.');
    if (by !== 'page' && version.by !== 'agent' && version.by !== by) {
      throw conflict(`The person made the last change themselves, so an agent cannot undo it. They can do that in Counterphase, in ${directionTo('data.changes')}.`);
    }
    if (by === 'page' && version.id !== id) throw outdated();
    if (by !== 'page') countChange();
    if (version.sources) await withSources(() => revertSources(version, by));
    const isBriefBack = Boolean(version.brief && await agentSettings.revert(version.brief, originOf(by)));
    let undid = isBriefBack || Boolean(version.sources);
    await update((value) => {
      const isThere = version.sources ? value.versions.some((entry) => entry.id === version.id) : value.versions.at(-1)?.id === version.id;
      if (!isThere) throw outdated();
      const layout = version.before ? { ...value.layout, ...Object.fromEntries(version.fields.filter((field) => field in version.before).map((field) => [field, version.before[field]])) } : value.layout;
      undid ||= !same(layout, value.layout);
      const seq = value.seq + 1;
      return {
        ...value,
        seq,
        layout,
        last: { id: seq, by, label: undid ? `Undid: ${version.label}` : `Nothing to put back: ${version.label}`, sources: Boolean(version.sources) },
        versions: value.versions.filter((entry) => entry.id !== version.id),
      };
    }, by);
    return undid;
  }

  /** When a site does not answer, what is left stays in the version and can be tried again. */
  async function revertSources({ id, sources }, by) {
    const left = [...sources];
    while (left.length) {
      const step = left.at(-1);
      try {
        await revert(step, by);
      } catch (err) {
        if (left.length < sources.length) {
          await update((value) => ({
            ...value,
            versions: value.versions.map((entry) => (entry.id === id ? { ...entry, sources: left, label: describeSources(left) } : entry)),
          }));
        }
        throw conflict(`${step.title} could not be ${step.action === 'remove' ? 'added back' : 'removed'}. ${messageOf(err)} You can try again.`);
      }
      left.pop();
    }
  }

  // ---- What others see --------------------------------------------------------------------------

  /** @param {import('../../door.mjs').Door} [door]   Without one as for an agent */
  const status = (door) => {
    // The history names sources, also those that are private or off by now. An agent never reads the names, so that a
    // missing one tells nothing.
    const isPerson = door?.name === 'person';
    const labelOf = ({ label, sources }) => (sources && !isPerson ? 'Changed the sources' : label);
    return {
      saved: data.saved,
      seq: data.seq,
      ...(isPerson ? { news: newsNow() } : {}),
      ...data.layout,
      last: data.last && { ...data.last, label: labelOf(data.last) },
      chosenView: data.chosenView,
      suggestions: pending(data.suggestions, now()).map(({ id, address, pauseUntil, modules, setting, value, from, to, sourceAddress, agent, at }) => ({
        id, at, ...(setting ? { setting, title: settingOf(setting).title, ...noteOf(setting, value) } : modules ? { modules } : pauseUntil ? { pauseUntil } : { address }),
        // Another agent does not hear what this one found out about the person.
        ...(isPerson ? { ...(setting ? { value, from, to, ...(sourceAddress ? { sourceAddress } : {}) } : {}), ...(agent ? { agent: ctx.agents?.nameOf(agent.id) || agent.name } : {}) } : {}),
      })),
      // Newest first.
      versions: data.versions.map((version) => ({ id: version.id, at: version.at, by: version.by, label: labelOf(version), fields: version.fields })).reverse(),
    };
  };
  const answer = (door, extra = {}) => ({ body: { ok: true, layout: status(door), ...extra } });
  /** Changes from the page are the person's own. A program has its own routes, with a limit and an announcement. */
  const fromPage = (name, run) => post(name, run, 'person');
  const post = (name, run, door = 'caller') => ({
    method: 'POST',
    path: `/api/layout/${name}`,
    door,
    // Whatever an agent changes here is seen at once, so one that the person muted changes nothing.
    asksPerson: name.startsWith('agent/'),
    handle: async ({ body, by, agent, door: own }) => {
      if (!isRecord(body)) throw invalid('Expected a JSON object.');
      return answer(own, await run(body, by, agent));
    },
  });

  /** Answers as soon as something changed here, or an agent sent something, so that an open page follows at once. */
  function waitForChange(after, news, mail = mailArrivals) {
    if (data.seq !== after || news !== newsNow() || mail !== mailArrivals) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiting.delete(done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      timer.unref();
      waiting.add(done);
    });
  }

  function decorate(items) {
    const { less } = data.layout;
    if (!less.length) return items;
    const kept = [];
    const lowered = [];
    for (const item of items) {
      // An item of the open page keeps its place when the person did not ask for this themselves.
      const topic = item.pageKeeps || item.private ? undefined : loweredBy(item, less);
      if (topic) lowered.push({ ...item, priority: 'normal', lowered: true, why: `Shown lower, because you asked for less about “${topic}”.` });
      else kept.push(item);
    }
    return [...kept, ...lowered];
  }

  const agentSettings = createSettings({
    ctx, layout: () => data.layout, change: applyDraft, countChange,
    suggest: (entries) => update((value) => entries.reduce((next, entry) => ({ ...next, seq: next.seq + 1, suggestions: withSuggestion(next.suggestions, { id: next.seq + 1, at: now(), ...entry }) }), value)),
    /** Throws when these could not be suggested now. Changes nothing. */
    trySuggest: (entries) => void entries.reduce((list, entry, n) => withSuggestion(list, { id: data.seq + 1 + n, at: now(), ...entry }), data.suggestions),
    refresh: (id, from) => update((value) => ({ ...value, seq: value.seq + 1, suggestions: value.suggestions.map((entry) => (entry.id === id ? { ...entry, from } : entry)) })),
  });

  return {
    /** How much Feed or Mail shows. Sorting follows the same choice, see ai/selectivity.mjs. */
    selectivity: (place) => data.layout[place === 'mail' ? 'mailAmount' : 'feedAmount'],
    routes: [
      { method: 'GET', path: '/api/layout/state', door: 'caller', handle: async ({ door }) => answer(door) },
      {
        method: 'GET',
        path: '/api/layout/wait',
        door: 'none',
        async handle({ query }) {
          const after = Number(query.get('after'));
          await waitForChange(after, query.has('news') ? Number(query.get('news')) : newsNow(), query.has('mail') ? Number(query.get('mail')) : mailArrivals);
          const sources = Boolean(data.last?.sources && data.last.id > after) || data.versions.some(({ id, fields }) => id > after && fields.includes('sources'));
          return { body: { ok: true, seq: data.seq, news: newsNow(), mail: mailArrivals, sources } };
        },
      },
      fromPage('change', async (body) => void (await changeLayout('page', () => body))),
      fromPage('carry', async (body) => void (await carryView(body))),
      fromPage('settings/undo', async (body) => void (await agentSettings.undo(body))),
      fromPage('undo', async ({ id }) => ({ undid: await undo('page', id) })),
      // Programs. `by` says which: Ask at the request of the person, or any other.
      post('agent/page', async (body, by) => {
        const makePatch = readPageRequest(body);
        check(makePatch(data.layout));
        countChange();
        await changeLayout(programOf(by), makePatch);
      }),
      post('agent/topics', async (body, by) => {
        const makePatch = readTopicRequest(body);
        check(makePatch(data.layout));
        countChange();
        await changeLayout(programOf(by), makePatch);
      }),
      // Only the page uses these two. No agent route and no tool accepts a suggestion.
      fromPage('suggestions/add', async ({ id }) => void (await acceptSuggestion(id))),
      fromPage('suggestions/decline', async ({ id }) => void (await declineSuggestion(id))),
      post('agent/suggest', async (body, by, agent) => ({ problems: await suggestSources(body, programOf(by), agent) })),
      post('agent/suggest-pause', async (body, _by, agent) => void (await suggestPause(body, agent))),
      post('agent/suggest-modules', async (body, _by, agent) => void (await suggestModules(body, agent))),
      post('agent/sources', async (body, by) => ({ problems: await removeSources(body, programOf(by)) })),
      post('agent/undo', async (_body, by) => void (await undo(programOf(by)))),
      { method: 'GET', path: '/api/layout/agent/settings', door: 'caller', handle: async ({ by, agent }) => ({ body: { ok: true, ...(await agentSettings.list({ by: programOf(by), agent })) } }) },
      {
        ...post('agent/settings', async () => {}),
        handle: async ({ body, by, agent }) => ({ body: { ok: true, ...(await agentSettings.change(body, { by: programOf(by), agent })) } }),
      },
    ],
    decorate,
    status,
    async stop() {
      stopHearing?.();
      store.events?.off?.(EVENTS.mailArrived, onMailArrived);
      for (const done of [...waiting]) done();
      await sourceQueue;
      await queue;
    },
  };
}

/** Start from what was saved, as far as it is still valid. */
function restore(saved) {
  const layout = { ...DEFAULT_SERVER_LAYOUT };
  const stored = saved?.format === FORMAT ? saved : {};
  for (const field of FIELDS) {
    try {
      if (field === 'shortcuts') layout.shortcuts = normalizeSavedShortcuts(stored.layout?.shortcuts);
      else Object.assign(layout, parseServerLayout({ [field]: stored.layout[field] }));
    } catch {
      // Keep the default for this field.
    }
  }
  // Before the looks, light was only what a page began with, unless someone chose it.
  const isOld = isRecord(stored.layout) && !stored.layout.looks;
  const known = (Array.isArray(stored.versions) ? stored.versions : []).map((version) => (isOld && isRecord(version?.before) ? { ...version, before: { looks: { ...DEFAULT_LOOKS }, ...version.before } } : version));
  if (isOld && layout.theme === 'light' && !known.some((version) => version?.fields?.includes?.('theme'))) layout.theme = DEFAULT_SERVER_LAYOUT.theme;
  // Nor did they have how things are shown or custom keyboard shortcuts.
  const versions = known.map((version) => (isRecord(version?.before) ? { ...version, before: { shortcuts: {}, ...Object.fromEntries(VIEW_FIELDS.map((field) => [field, layout[field]])), ...version.before } } : version)).filter(isVersion).slice(-MAX_VERSIONS);
  const chosenView = (Array.isArray(stored.chosenView) ? stored.chosenView : []).filter(isViewField);
  return { format: FORMAT, chosenView, saved: stored.saved === true, seq: Number.isSafeInteger(stored.seq) ? stored.seq : 0, layout, last: isRecord(stored.last) ? stored.last : null, versions, suggestions: restoreSuggestions(stored.suggestions) };
}

const withChosen = (list, fields) => [...new Set([...list, ...fields.filter(isViewField)])];
const madeBy = (agent) => (agent ? { agent: { id: agent.id, name: agent.name } } : {});

/** The person chose these again themselves, so Undo of an earlier version leaves them alone. */
function forgetFields({ versions, last }, fields) {
  const kept = versions.map((version) => ({ ...version, fields: version.fields.filter((field) => !fields.includes(field)) })).filter((version) => version.fields.length);
  return { versions: kept, last: last && versions.some(({ id }) => id === last.id) && !kept.some(({ id }) => id === last.id) ? null : last };
}

function isVersion(version) {
  if (!Number.isSafeInteger(version?.id) || typeof version.label !== 'string' || !Array.isArray(version.fields)) return false;
  if (Array.isArray(version.sources)) return true;
  try {
    return Object.keys(parseServerLayout(version.before)).length === FIELDS.length;
  } catch {
    return false;
  }
}

const noteOf = (setting, value) => {
  const { note } = settingOf(setting);
  const text = typeof note === 'function' ? note(value) : note;
  return text ? { note: text } : {};
};
const originOf = (by) => (by === 'page' ? 'person' : by);
const programOf = (by) => (by === 'ask' ? 'ask' : 'agent');

function readList(list, rest) {
  if (Object.keys(rest).length || !Array.isArray(list) || !list.length || list.length > MAX_SOURCES_AT_ONCE || !list.every((entry) => typeof entry === 'string' && entry.length <= 2000)) {
    throw invalid(`Give 1 to ${MAX_SOURCES_AT_ONCE} sources.`);
  }
  return [...new Set(list)];
}

const messageOf = (err) => (err instanceof CounterphaseError ? err.message : 'Something went wrong.');
