/**
 * Tasks and projects that agents sent, and those that the person added. Each belongs to one agent or to the person.
 *
 * What the person changes in an entry of an agent counts at once. It is also kept beside what the agent said, with a number,
 * until that agent confirms it or a week is over. Every entry has a revision, so that a conversation that knows only an old
 * version can't write over a newer one.
 *
 * @typedef {{ n: number, value: any, at: number, toldAt?: number }} Change   `toldAt` is when the agent first heard of it
 * @typedef {{
 *   id: string, kind: 'task' | 'project', agent: string | null, assignee?: 'person' | 'agent', agentName?: string, formerAgent?: string, ref?: string, revision: number,
 *   title: string, state: string, when?: { span: string, day?: string }, place?: number, due?: string, project?: string, link?: string, thread?: string,
 *   now?: string, next?: string, needs?: string, doneBy?: 'agent' | 'person', doneAt?: number, removedAt?: number, removedBy?: 'agent' | 'person',
 *   isLine?: boolean, isLost?: boolean, lineSeen?: string, spot?: any, ids?: string[], changes?: Record<string, Change>, notToldAt?: number, createdAt: number, changedAt: number, heardAt?: number,
 * }} Entry   `agent` is its id, and null for what is the person's own. `ref` is the id that the agent chose. `notToldAt` is when a change stopped waiting.
 *   `isLine`: only what the person changed in a line of their Markdown list, until the list has it, without its words. `lineSeen` is how the line
 *   was then, `spot` how to find it again and `ids` what it was called before. `isLost`: it is not certain any more which line it was
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { agentMessageOnEdit, agentMessageOnNotTheGoal } from '../../../src/shared/doneLooksLike.js';
import { dayAt, groupOf } from './days.mjs';
import { invalid, MAX, readFields, readRef, readRevision, readSome } from './read.mjs';
import { COUNT_ROW } from './tables.mjs';

const DAY_MS = 86_400_000;
const DONE_MS = 365 * DAY_MS;
/** So many finished ones of each agent are kept. */
const MAX_DONE = 1000;
/** So many ids of what was removed are remembered of each agent. */
const MAX_REMOVED = 2000;
/** For as long as Undo can bring it back. */
const REMOVED_MS = 30 * DAY_MS;
/** So long a change waits for an agent that does not come. */
export const WAIT_MS = 7 * DAY_MS;
/** What “Recently changed” calls it. */
const ROW = 'work';
const ENDED = ['done', 'finished'];
/** What the person can change in an entry of an agent, and what Undo puts back. */
const PERSONAL = ['title', 'doneLooksLike', 'goalFlag', 'state', 'when', 'place', 'due', 'project', 'needs'];

const orNull = (value) => (value === '' || value === undefined ? null : value);
const isSame = (a, b) => JSON.stringify(orNull(a)) === JSON.stringify(orNull(b));
const newId = () => `work-${crypto.randomBytes(8).toString('hex')}`;

/** As the person sees it: with their own changes. @param {Entry} entry @returns {Entry} */
export const asSeen = (entry) => Object.keys(entry.changes || {}).reduce((one, name) => settleChange(one, name), entry);

/** The change is no longer something that waits. @param {Entry} entry @param {string} name @returns {Entry} */
export function settleChange(entry, name) {
  const { [name]: change, ...left } = entry.changes;
  const next = { ...entry, changes: left };
  if (!Object.keys(left).length) delete next.changes;
  if (name !== 'removed') return withValue(next, name, change.value, 'person', change.at);
  if (change.value) return { ...next, removedAt: change.at, removedBy: 'person' };
  delete next.removedAt;
  delete next.removedBy;
  return next;
}

/** @param {Entry} entry @param {string} name @param {any} value @param {'agent' | 'person'} by @param {number} at @returns {Entry} */
function withValue(entry, name, value, by, at) {
  const next = { ...entry, [name]: value };
  if (orNull(value) === null) delete next[name];
  if (name === 'doneLooksLike') {
    if (!value) {
      delete next.doneLooksLikeChange;
      delete next.goalFlag;
      return next;
    }
    if (by === 'person') {
      next.doneLooksLikeChange = { by: 'person', ...(entry.doneLooksLike && entry.doneLooksLike !== value ? { previous: entry.doneLooksLike } : {}), at };
      delete next.goalFlag;
    } else if (entry.doneLooksLike && entry.doneLooksLike !== value) {
      next.doneLooksLikeChange = { by: 'agent', ...(entry.agentName ? { agent: entry.agentName } : {}), previous: entry.doneLooksLike, at };
      delete next.goalFlag;
    } else {
      delete next.goalFlag;
    }
    return next;
  }
  if ((name === 'latestUpdate' || name === 'now') && value) {
    next.latestUpdateAt = at;
    return next;
  }
  if (name !== 'state') return next;
  delete next.doneBy;
  delete next.doneAt;
  return ENDED.includes(value) ? { ...next, doneBy: by, doneAt: at } : next;
}

/**
 * @param {{ store: any, now: () => number, here: () => string, onChange: () => void, lineOf?: (id: string) => Entry | null, findLine?: (spot: any) => Entry | null | undefined }} options
 *   `lineOf` gives a line of the Markdown list as an entry of the agent that keeps that list, and `findLine` the one at a `spot`: null when it is
 *   gone, undefined when that is not certain
 */
export function openWork({ store, now, here, onChange, lineOf = () => null, findLine = () => null }) {
  const { [COUNT_ROW]: counter, ...saved } = store.readRecords('work');
  /** @type {Record<string, Entry>} */
  let entries = saved;
  let count = counter?.n || 0;
  /** No entry has a revision of `base` or lower that an agent could know from before a restore. `top` is the highest that was ever given. */
  const base = counter?.base || 0;
  let top = Math.max(base, counter?.top || 0);
  const today = () => dayAt(now(), here());
  const isEnded = (one) => ENDED.includes(one.state);

  /** What was finished long ago goes. Of what the person removed only the id stays, so that its agent can't bring it back. */
  function keep(all) {
    const at = now();
    return Object.fromEntries(Object.entries(all).flatMap(([id, one]) => {
      if (!one) return [];
      if (one.removedAt && !one.changes && one.removedAt <= at - REMOVED_MS) {
        const { kind, agent, formerAgent, ref, revision, removedAt, removedBy, createdAt } = one;
        return ref ? [[id, { id, kind, agent, ...(formerAgent ? { formerAgent } : {}), ref, revision, title: '', state: 'proposed', removedAt, removedBy, createdAt, changedAt: removedAt }]] : [];
      }
      if (one.isLost && one.changedAt <= at - REMOVED_MS) return [];
      return isEnded(one) && !one.changes && (one.doneAt ?? one.changedAt) <= at - DONE_MS ? [] : [[id, one]];
    }));
  }
  /** Without the oldest, when an agent has very many. What the person removed stays longest. @param {Record<string, Entry>} all */
  function trim(all) {
    const mine = Object.values(all).filter(({ ref, isLine }) => ref && !isLine);
    if (mine.length <= MAX_DONE) return all;
    const groups = Map.groupBy(mine, (one) => {
      const kind = one.removedAt ? `removed by ${one.removedBy}` : isEnded(one) && !one.changes ? 'ended' : '';
      return kind && `${kind} ${one.agent || one.formerAgent}`;
    });
    groups.delete('');
    const gone = new Set([...groups].flatMap(([name, list]) => list.sort((a, b) => b.changedAt - a.changedAt).slice(name.startsWith('ended') ? MAX_DONE : MAX_REMOVED).map(({ id }) => id)));
    return gone.size ? Object.fromEntries(Object.entries(all).filter(([id]) => !gone.has(id))) : all;
  }
  const isGone = (one) => !one || Boolean(asSeen(one).removedAt);
  function write(patch) {
    const next = trim(keep({ ...entries, ...patch }));
    for (const one of Object.values(patch)) if (one?.revision > top) top = one.revision;
    store.saveRecords({ work: { ...next, [COUNT_ROW]: { n: count, base, top } } });
    // A backup must not bring back what was removed.
    for (const id of Object.keys(patch)) if (!(entries[id] || next[id])?.isLine && isGone(entries[id]) !== isGone(next[id])) store.markDeleted(ROW, id, isGone(next[id]));
    entries = next;
    onChange();
  }

  function record(label, patch, by) {
    const id = crypto.randomBytes(8).toString('hex');
    const ids = Object.keys(patch);
    const was = Object.fromEntries(ids.map((one) => [one, entries[one] || lineOf(one)]));
    const first = Object.values(patch).find(Boolean) || Object.values(was).find(Boolean);
    const gone = ids.filter((one) => isGone(patch[one]) && !isGone(entries[one]));
    const keyed = (value) => Object.fromEntries(ids.map((one) => [`${ROW}:${one}`, value]));
    write(patch);
    store.recordChange({
      kind: ROW, by, label, title: asSeen(first).title, ...(ids.length > 1 ? { count: ids.length } : {}), before: keyed(null), after: keyed(id), merges: by === 'agent',
      undo: { path: '/api/work/undo', body: { id }, was, ...(gone.length ? { gone } : {}) },
    });
    return id;
  }

  function find(id) {
    let entry = typeof id === 'string' ? (Object.hasOwn(entries, id) ? entries[id] : lineOf(id)) : null;
    // Nobody keeps the list now, and `lineOf` says so.
    if (entry?.isLine && !entry.agent) entry = entry.isLost ? null : lineOf(id);
    if (!entry || asSeen(entry).removedAt) throw new CounterphaseError('That is no longer there.', 'conflict');
    return entry;
  }

  /** @param {Entry} entry @param {Record<string, any>} fields   Also `removed` @returns {Entry} */
  function byPerson(entry, fields) {
    const at = now();
    const { notToldAt: _notToldAt, ...plain } = /** @type {Entry} */ ({ ...entry, changedAt: at, revision: entry.revision + 1 });
    let next = /** @type {Entry} */ (plain);
    const set = (one, name, value) => settleChange({ ...one, changes: { ...one.changes, [name]: { n: 0, value, at } } }, name);
    if (!entry.agent) return Object.entries(fields).reduce((one, [name, value]) => set(one, name, value), next);
    for (const [name, value] of Object.entries(fields)) {
      const { [name]: waiting, ...left } = next.changes || {};
      const said = name === 'removed' ? Boolean(entry.removedAt) : entry[name];
      if (!isSame(value, said)) next.changes = { ...left, [name]: { n: (count += 1), value, at } };
      // The agent has it like this. Only when it already heard something else does it have to hear this too.
      else if (waiting?.toldAt) next.changes = { ...left, [name]: { n: (count += 1), value, at } };
      else {
        next.changes = left;
        // It said that this is done, and the person agrees.
        if (name === 'state' && ENDED.includes(value)) next = withValue(next, name, value, 'person', at);
      }
    }
    if (!Object.keys(next.changes || {}).length) delete next.changes;
    return next;
  }

  const ofAgent = (id) => Object.values(entries).filter(({ agent }) => agent === id);
  const changesFor = (agentId) => ofAgent(agentId).flatMap((entry) => Object.entries(entry.changes || {}).map(([field, { n, value, at }]) => ({
    n,
    id: entry.ref,
    revision: entry.revision,
    kind: entry.kind,
    title: asSeen(entry).title,
    ...(entry.isLine ? { isLine: true } : {}),
    field,
    ...(field === 'when'
      ? { value: value.span, ...(value.day ? { day: value.day } : {}) }
      : field === 'goalFlag'
        ? { value: { notTheGoal: true, ...(value?.note ? { note: value.note } : {}) }, message: agentMessageOnNotTheGoal(value?.note) }
        : field === 'doneLooksLike'
          ? { value, message: agentMessageOnEdit(value) }
          : { value }),
    at,
  }))).sort((a, b) => a.n - b.n);

  /**
   * What an agent says about one entry.
   * @param {Entry | undefined} old @returns {{ entry?: Entry, refused?: string, note?: string }}
   */
  function byAgent(agent, kind, ref, { revision, ...body }, old) {
    if (old?.isLine) return { refused: 'It is a line of the person’s Markdown list. Change it there, and then send only "confirm".' };
    // Ask records both personal errands and delegated work. Authorship stays separate.
    const askTask = agent.id === 'ask' && kind === 'task';
    const assignee = askTask ? body.assignee : undefined;
    if (assignee !== undefined) {
      if (!['person', 'agent'].includes(assignee) || (old && old.assignee !== assignee)) throw invalid('A task’s assignee can only be set when it is created.');
      delete body.assignee;
    }
    const personal = askTask && (old?.assignee ?? assignee) === 'person';
    if (personal) delete body.doneLooksLike;
    const { isMeant, ...fields } = readFields(kind, body, { today: today() });
    const at = now();
    if (old && old.kind !== kind) throw invalid(`"${ref}" is the id of a ${old.kind}. Choose another id for this ${kind}.`);
    const former = !old && Object.values(entries).filter((one) => one.formerAgent === agent.id && one.ref === ref);
    if (former && former.some((one) => !one.removedAt)) return { refused: 'It belongs to the person now, because they removed you once. Use another id for something new.' };
    const seen = old ? asSeen(old) : former?.[0];
    if (seen?.removedAt) return { refused: `${seen.removedBy === 'person' ? 'The person dropped or removed it. Do not send it again.' : 'You removed it.'} This id is not used again, so use a new id for something new.` };
    if (!seen) {
      if (revision !== undefined) return { refused: 'There is no such entry here now. If the person still wants it, send it as a new one: with a "title" and "doneLooksLike", and without "revision".' };
      if (!fields.title) throw invalid(`"${ref}" is new, so it needs a "title".`);
      if (!personal && !fields.doneLooksLike) throw invalid(`"${ref}" is new, so it needs "doneLooksLike": 1 to 3 short lines saying what done looks like so the person can check you are heading the right way.`);
      const start = { id: newId(), kind, ...(assignee ? { assignee } : {}), agent: agent.id, ref, revision: base, title: '', state: kind === 'task' ? 'todo' : 'running', ...(kind === 'task' ? { when: { span: 'later' } } : {}), createdAt: at };
      return { entry: Object.entries(fields).reduce((one, [name, value]) => withValue(one, name, value, 'agent', at), /** @type {Entry} */ ({ ...start, revision: start.revision + 1, agentName: agent.name, changedAt: at, heardAt: at })) };
    }
    const heard = { ...old, agentName: agent.name, heardAt: at };
    const changed = Object.entries(fields).filter(([name, value]) => !isSame(value, seen[name]));
    // Also the same call for a second time.
    if (!changed.length) return { entry: heard };
    if (revision === undefined) return { refused: 'It is there already. Name the "revision" that you saw.' };
    if (revision !== old.revision) return { refused: 'It was changed since you read it.' };
    const waiting = [...new Set([
      ...changed.map(([name]) => old.changes?.[name]?.n),
      ...(fields.doneLooksLike !== undefined && old.changes?.goalFlag?.n ? [old.changes.goalFlag.n] : []),
    ].filter(Boolean))];
    if (waiting.length) return { refused: `The person changed the same. Confirm ${waiting.join(', ')} first, and change it again only when they want that.` };
    // What is left of an earlier day moves only when the person wants it.
    if (fields.when && !isMeant && fields.when.span !== 'later' && groupOf(seen.when, today()) === 'left') {
      return { refused: `It is left over from ${seen.when.day}, and is never moved by itself. Ask the person. If they want it, send "when" again together with "day": "${fields.when.day}".` };
    }
    if (fields.state === 'proposed') return { refused: 'It is no proposal any more.' };
    // It named the present revision, so it knows how this stands.
    const { notToldAt: _notToldAt, ...known } = heard;
    const next = changed.reduce((one, [name, value]) => withValue(one, name, value, 'agent', at), /** @type {Entry} */ ({ ...known, changedAt: at, revision: old.revision + 1 }));
    // Another day gives another place, at the end.
    if (fields.when && fields.place === undefined && !next.changes?.place) delete next.place;
    return { entry: next };
  }

  return {
    today,
    /** Everything that is shown, as the person sees it. */
    list: () => Object.values(entries).filter((one) => !one.isLine && !asSeen(one).removedAt).map((one) => ({ ...asSeen(one), ...(one.changes ? { isWaiting: true } : {}) })),
    find: (id) => asSeen(find(id)),
    /** What the person changed in lines of the Markdown list, as they see it. */
    lines: () => Object.values(entries).filter(({ isLine, isLost }) => isLine && !isLost).map((one) => ({ ...asSeen(one), ...(one.changes ? { isWaiting: true } : {}) })),
    /** Changes whose line can't be told from another one any more. They count for none of them. */
    lost: () => Object.values(entries).filter(({ isLost }) => isLost),
    /** The person read that. @param {unknown} id */
    forgetLost(id) {
      if (typeof id !== 'string' || !entries[id]?.isLost) return false;
      write({ [id]: null });
      return true;
    },
    /** After the list was read: each change goes with its own line, and ends when the list has it. @param {{ isOther?: boolean }} [about]   Another file */
    followLines({ isOther = false } = {}) {
      const gone = {};
      const kept = {};
      const lose = (one) => {
        gone[one.id] = null;
        if (!one.changes && !one.notToldAt) return;
        const id = newId();
        kept[id] = { id, kind: 'task', agent: null, isLine: true, isLost: true, revision: 1, title: 'A task in your list', state: 'todo', spot: one.spot, createdAt: one.createdAt, changedAt: now() };
      };
      for (const one of Object.values(entries).filter(({ isLine, isLost }) => isLine && !isLost)) {
        const line = findLine(one.spot);
        if (line === undefined) {
          lose(one);
          continue;
        }
        const changes = Object.values(one.changes || {});
        if (line === null) {
          if (isOther || !changes.length) gone[one.id] = null;
          continue;
        }
        const hasIt = ['state', 'when', 'place'].every((name) => isSame(asSeen(one)[name], line[name])) && !changes.some(({ toldAt }) => toldAt);
        // Its agent confirmed it, and somebody wrote in that line since. What nobody was told of stays.
        if (hasIt || (!changes.length && !one.notToldAt && line.lineSeen !== one.lineSeen)) gone[one.id] = null;
        else if (line.id !== one.id || !isSame(line.spot, one.spot)) {
          gone[one.id] = null;
          if (kept[line.id]) lose(one);
          else kept[line.id] = { ...one, id: line.id, ref: line.id, spot: line.spot, ...(line.id === one.id ? {} : { ids: [...(one.ids || []), one.id].slice(-10) }) };
        }
      }
      const patch = { ...gone, ...kept };
      if (Object.keys(patch).length) write(patch);
    },
    /** Another agent keeps the list, or nobody. What still waits is for the next one. @param {{ id: string, name: string } | null | undefined} agent */
    handLines(agent) {
      const patch = Object.fromEntries(Object.values(entries).filter((one) => one.isLine && !one.isLost && one.agent !== (agent?.id || '')).map((one) => [one.id, {
        ...one, agent: agent?.id || '', ...(agent && !one.notToldAt ? { agentName: agent.name } : {}),
        ...(one.changes ? { changes: Object.fromEntries(Object.entries(one.changes).map(([name, { toldAt: _toldAt, ...change }]) => [name, change])) } : {}),
      }]));
      if (Object.keys(patch).length) write(patch);
    },
    agents: () => [...new Set(Object.values(entries).map(({ agent }) => agent).filter(Boolean))],
    countOf: (agentId) => ofAgent(agentId).filter((one) => !one.isLine && !asSeen(one).removedAt).length,
    changesFor,

    /**
     * What an agent sends in one call. Something that is not right in it stores nothing. An entry that it knows only an old
     * version of is refused alone, with how it is now.
     * @param {{ id: string, name: string }} agent @param {any} body
     */
    update(agent, body) {
      if (!body || typeof body !== 'object' || Object.keys(body).some((name) => !['tasks', 'projects', 'remove', 'confirm'].includes(name))) throw invalid('Use: tasks, projects, remove, confirm.');
      const lists = { project: readSome(body.projects, 'projects', MAX.projectsAtOnce), task: readSome(body.tasks, 'tasks', MAX.tasksAtOnce) };
      const remove = readSome(body.remove, 'remove', MAX.tasksAtOnce);
      const confirm = readSome(body.confirm, 'confirm', MAX.confirmAtOnce);
      if (![lists.task, lists.project, remove, confirm].some(({ length }) => length)) throw invalid('Send at least one task, project, entry to remove or number to confirm.');
      if (!confirm.every(Number.isSafeInteger)) throw invalid('"confirm" must be a list of the numbers from "changes".');

      const known = new Map(ofAgent(agent.id).map((one) => [one.ref, one]));
      const was = new Map(known);
      const notes = [];
      const stored = [];
      const refused = [];
      // First, because the rest of the call can build on it.
      const confirmed = [...new Set(confirm)].filter((n) => {
        const [ref, entry] = [...known].find(([, one]) => Object.values(one.changes || {}).some((change) => change.n === n)) || [];
        if (entry) known.set(ref, { ...settleChange(entry, Object.keys(entry.changes).find((name) => entry.changes[name].n === n)), heardAt: now() });
        else notes.push(`Change ${n} does not wait for you any more.`);
        return Boolean(entry);
      });
      for (const kind of /** @type {const} */ (['project', 'task'])) {
        for (const one of lists[kind]) {
          const ref = readRef(one?.id);
          const result = byAgent(agent, kind, ref, { ...one, revision: readRevision(one.revision) }, known.get(ref));
          if (result.entry) {
            known.set(ref, result.entry);
            stored.push({ id: ref, revision: result.entry.revision });
          } else refused.push({ id: ref, why: result.refused, entry: known.has(ref) && !asSeen(known.get(ref)).removedAt ? asSeen(known.get(ref)) : null });
        }
      }
      const removed = [];
      for (const one of remove) {
        const ref = readRef(one?.id);
        const entry = known.get(ref);
        if (Object.keys(one).some((name) => !['id', 'revision'].includes(name))) throw invalid('Each entry of "remove" has an "id" and the "revision" that you saw.');
        if (!entry || entry.isLine || asSeen(entry).removedAt) notes.push(`There is no "${ref}" of yours.`);
        else if (readRevision(one.revision) !== entry.revision) refused.push({ id: ref, why: 'It was changed since you read it. Name its present "revision" to remove it.', entry: asSeen(entry) });
        else {
          const { changes: _changes, ...rest } = asSeen(entry);
          known.set(ref, { ...rest, revision: entry.revision + 1, removedAt: now(), removedBy: 'agent', changedAt: now(), heardAt: now() });
          removed.push(ref);
        }
      }
      const isNew = [...known.keys()].some((ref) => !was.has(ref));
      // What was finished in the last day counts too. Otherwise everything could be sent as done.
      const countOf = (all, kind, isProposed) => [...all.values()].map(asSeen).filter((one) => one.kind === kind && !one.isLine && !one.removedAt && (!isEnded(one) || one.doneAt > now() - DAY_MS) && (one.state === 'proposed') === isProposed).length;
      const isMore = (max, kinds, isProposed) => {
        const [before, after] = [was, known].map((all) => kinds.reduce((sum, kind) => sum + countOf(all, kind, isProposed), 0));
        return after > max && after > before;
      };
      if (isMore(MAX.proposed, ['task', 'project'], true)) throw invalid(`At most ${MAX.proposed} proposals can wait for the person. Nothing was stored.`);
      for (const [kind, max] of /** @type {const} */ ([['task', MAX.tasks], ['project', MAX.projects]])) if (isMore(max, [kind], false)) throw invalid(`There can be ${max} ${kind}s from one agent, with those that were finished today. Nothing was stored. Finish or remove some first.`);

      const patch = Object.fromEntries([...known].filter(([ref, one]) => one !== was.get(ref)).map(([, one]) => [one.id, one]));
      // That it was heard from again is no change that somebody would undo.
      const isReal = Object.values(patch).some((one) => one.revision !== was.get(one.ref)?.revision);
      if (isReal) record(removed.length && !stored.length ? 'Removed tasks or projects' : isNew ? 'Added to your tasks and projects' : 'Updated your tasks and projects', patch, 'agent');
      else if (Object.keys(patch).length) write(patch);
      return { stored, removed, confirmed, refused, notes };
    },
    /**
     * The agent has now heard of these changes, and how these entries stand.
     * @param {string} agentId @param {{ n: number }[]} changes @param {{ id: string }[]} [seen]
     */
    told(agentId, changes, seen = []) {
      const at = now();
      const [numbers, refs] = [new Set(changes.map(({ n }) => n)), new Set(seen.map(({ id }) => id))];
      const isNews = ({ n, toldAt }) => !toldAt && numbers.has(n);
      const hasHeard = (one) => Boolean(one.notToldAt && !one.isLine && refs.has(one.ref));
      const patch = Object.fromEntries(ofAgent(agentId).filter((one) => hasHeard(one) || Object.values(one.changes || {}).some(isNews)).map((one) => {
        const { notToldAt, ...rest } = one;
        return [one.id, {
          ...rest, ...(notToldAt && !hasHeard(one) ? { notToldAt } : {}),
          ...(one.changes ? { changes: Object.fromEntries(Object.entries(one.changes).map(([name, change]) => [name, isNews(change) ? { ...change, toldAt: at } : change])) } : {}),
        }];
      }));
      if (Object.keys(patch).length) write(patch);
    },
    /** Changes do not wait for ever. Nothing in what the person sees changes by it. */
    stopWaiting() {
      const at = now();
      const isOver = (change) => change.at <= at - WAIT_MS;
      const patch = Object.fromEntries(Object.values(entries).filter(({ changes }) => Object.values(changes || {}).some(isOver))
        .map((one) => [one.id, { ...Object.keys(one.changes).filter((name) => isOver(one.changes[name])).reduce(settleChange, one), notToldAt: at }]));
      if (Object.keys(patch).length) write(patch);
    },

    /** @param {any} fields   A task of the person themselves, for today unless they say otherwise */
    add(fields) {
      if (Object.values(entries).filter((one) => !one.agent && !one.isLine && !one.removedAt && !isEnded(one)).length >= MAX.tasks) throw invalid(`There can be ${MAX.tasks} open tasks. Tick some off first.`);
      const { isMeant: _isMeant, ...read } = readFields('task', { when: 'today', ...fields }, { today: today(), forPerson: true });
      if (!read.title) throw invalid('Say what there is to do.');
      const at = now();
      const id = newId();
      const start = /** @type {Entry} */ ({ id, kind: 'task', agent: null, revision: 1, title: '', state: 'todo', createdAt: at, changedAt: at });
      return { undo: record('Added a task', { [id]: Object.entries(read).reduce((one, [name, value]) => withValue(one, name, value, 'person', at), start) }, 'person'), id };
    },
    /** Changes of the person, all of them with one Undo. @param {string} label @param {Record<string, Record<string, any>>} patches   By id */
    change: (label, patches) => record(label, Object.fromEntries(Object.entries(patches).map(([id, fields]) => [id, byPerson(find(id), fields)])), 'person'),

    /** The agent was removed. What it sent is the person's now. @param {string} agentId */
    leave(agentId) {
      const patch = Object.fromEntries(ofAgent(agentId).filter(({ isLine }) => !isLine).map((one) => {
        const { changes: _changes, notToldAt: _notToldAt, ...plain } = asSeen(one);
        // Also what was removed: its id is not used again when this agent comes back.
        return [one.id, { ...plain, agent: null, formerAgent: agentId }];
      }));
      if (Object.keys(patch).length) write(patch);
    },
    /** No list is read any more. */
    leaveLines() {
      const patch = Object.fromEntries(Object.values(entries).filter(({ isLine }) => isLine).map(({ id }) => [id, null]));
      if (Object.keys(patch).length) write(patch);
    },
    /** @param {string} agentId   One that was removed */
    removeFormer(agentId) {
      const all = Object.values(entries).filter((one) => one.formerAgent === agentId && !one.agent && !one.removedAt);
      return all.length ? record('Removed what an agent had sent', Object.fromEntries(all.map((one) => [one.id, byPerson(one, { removed: true })])), 'person') : null;
    },

    /** Puts back what one change did, when nothing changed the same since. @param {unknown} id */
    undo(id) {
      const rows = store.findChanges(ROW);
      const at = rows.findIndex(({ undo }) => undo.body.id === id);
      if (at < 0) throw new CounterphaseError('That change can no longer be undone.', 'conflict');
      const { n, keys, undo: { was } } = rows[at];
      if (rows.slice(at + 1).some((later) => later.keys.some((key) => keys.includes(key)))) throw new CounterphaseError('This was changed again since. Undo that first.', 'conflict');
      const patch = {};
      for (const [one, before] of Object.entries(was)) {
        if (before?.isLine) {
          // The list can have it by now. Then this is a new change for its agent.
          const line = Object.values(entries).find((other) => other.isLine && !other.isLost && (other.id === one || other.ids?.includes(one))) || findLine(before.spot);
          if (!line) throw new CounterphaseError('Your list was changed since, so this can no longer be undone here. Change it in the list itself.', 'conflict');
          if (!line.agent) find(line.id);
          const [then, seen] = [asSeen(before), asSeen(line)];
          patch[line.id] = byPerson(line, Object.fromEntries(['state', 'when', 'place'].filter((name) => !isSame(then[name], seen[name])).map((name) => [name, orNull(then[name])])));
          continue;
        }
        const entry = entries[one];
        if (!entry) continue;
        if (!before) patch[one] = entry.ref ? byPerson(entry, { removed: true }) : null;
        else if (!entry.agent) {
          const { changes: _changes, ...plain } = asSeen(before);
          patch[one] = { ...plain, agent: null, ...(entry.formerAgent ? { formerAgent: entry.formerAgent } : {}), revision: entry.revision + 1, changedAt: now() };
        } else {
          const [then, seen] = [asSeen(before), asSeen(entry)];
          const fields = Object.fromEntries(PERSONAL.filter((name) => !isSame(then[name], seen[name])).map((name) => [name, orNull(then[name])]));
          const next = byPerson(entry, { ...fields, ...(Boolean(then.removedAt) === Boolean(seen.removedAt) ? {} : { removed: Boolean(then.removedAt) }) });
          // Who said that it is done is put back too, along with any earlier "Done looks like" change record.
          const restored = !next.changes?.state && then.doneBy && next.doneBy ? { ...next, doneBy: then.doneBy, doneAt: then.doneAt } : next;
          if (!restored.changes?.doneLooksLike) {
            if (then.doneLooksLikeChange) restored.doneLooksLikeChange = then.doneLooksLikeChange;
            else delete restored.doneLooksLikeChange;
          }
          patch[one] = restored;
        }
      }
      if (Object.keys(patch).length) write(patch);
      store.endChange(n, { isUndone: true });
    },
  };
}
