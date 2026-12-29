/**
 * Work: the tasks and projects of the person in the Brief, as their agents send them entry by entry.
 * See docs/agent-work.md. Only an approved agent with its own key can send, and only what is its own.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { isStopProposedWindowActive } from '../../commands/hook-session.mjs';
import { agentMessageOnEdit, agentMessageOnNotTheGoal, DONE_LOOKS_LIKE_LABEL } from '../../../src/shared/doneLooksLike.js';
import { readZone } from '../calendar/wanted.mjs';
import { openWork } from './book.mjs';
import { dayAt, groupOf, mondayOf } from './days.mjs';
import { findList, findSpot, openListFile } from './list-file.mjs';
import { plainLine, USUALLY_CLOSED } from './markdown-list.mjs';
import { invalid, MAX_LISTED, readFields, readGoalNote } from './read.mjs';
import { linesForStart, saidAtStart } from './say.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const DAY_MS = 86_400_000;
const TICK_MS = 20_000;
/** So many changes at once. The rest follows when these are confirmed. */
const MAX_CHANGES = 100;
/** An agent still hears this long what was finished. */
const DONE_LISTED_MS = 7 * DAY_MS;
export const WORK_SCOPES = Object.freeze(['new_chats', 'when_asked', 'off']);
const readScope = (value, isOn) => (WORK_SCOPES.includes(value) ? value : isOn ? 'new_chats' : 'off');

const readNames = (value) => (Array.isArray(value) ? value.filter((one) => typeof one === 'string').map((one) => plainLine(one, 120)).filter(Boolean).slice(0, 100) : []);

/** @param {{ tickMs?: number, pollMs?: number }} [options]   For tests @returns {import('../../contract.mjs').ServerModule} */
export function createWorkModule({ tickMs = TICK_MS, pollMs } = {}) {
  return { id: 'work', start: (ctx) => startWork(ctx, { tickMs, pollMs }) };
}
export default createWorkModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx @param {{ tickMs: number, pollMs?: number }} options */
async function startWork(ctx, { tickMs, pollMs }) {
  const { store, now, agents } = ctx;
  const saved = await ctx.settings.read();
  /** `isOn` is the yes of the person to tasks and projects from agents. `scope` is when agents may update them. `zone` is where they were last. */
  const savedScope = readScope(saved?.scope, saved?.isOn === true);
  let settings = {
    isOn: savedScope !== 'off', scope: savedScope, zone: readZone(saved?.zone), isShared: saved?.isShared === true,
    /** The Markdown list, its sections that keep their words, and the agent that hears of changes in it. */
    file: typeof saved?.file === 'string' ? saved.file : '', closed: saved?.closed ? readNames(saved.closed) : [...USUALLY_CLOSED], listAgent: typeof saved?.listAgent === 'string' ? saved.listAgent : '',
    salt: typeof saved?.salt === 'string' ? saved.salt : crypto.randomBytes(16).toString('hex'),
  };
  async function write(next) {
    const after = { ...settings, ...next };
    await ctx.settings.write(after);
    settings = after;
    store.touch();
  }
  const here = () => settings.zone;
  // ---- The Markdown list of the person: only ever read -------------------------------------------
  const file = openListFile({ salt: settings.salt, now, pollMs, onChange: () => {
    if (file.readAt && !file.problem) book.followLines();
    store.touch();
  } });
  const listAgent = () => agents?.list().find(({ id, state }) => id === settings.listAgent && state === 'approved');
  const lineEntries = () => file.tasks().map(lineEntry);
  const lineEntry = ({ id, seen, spot, title, doneLooksLike, project, state, today: day, week, due }) => /** @type {import('./book.mjs').Entry} */ ({
    id, kind: 'task', agent: listAgent()?.id || null, agentName: listAgent()?.name, ref: id, isLine: true, lineSeen: seen, spot, revision: 1, title, state,
    when: day ? { span: 'today', day: day.day } : { span: 'week', day: mondayOf(week) }, ...(day?.place ? { place: day.place } : {}), ...(doneLooksLike ? { doneLooksLike } : {}), ...(project ? { project } : {}), ...(due ? { due } : {}), createdAt: 0, changedAt: file.readAt,
  });
  /** What is kept of a line: never its words. A section can be closed later, and the list itself has them. @param {import('./book.mjs').Entry | undefined} line */
  const withoutWords = (line) => {
    if (!line) return line;
    const { project: _project, due: _due, doneLooksLike: _doneLooksLike, ...rest } = line;
    return { ...rest, title: 'A task in your list' };
  };
  const book = openWork({ store, now, here, onChange: () => store.touch(), lineOf: (id) => {
    const line = id.startsWith('file-') && lineEntries().find((one) => one.id === id);
    if (line && !line.agent) throw new CounterphaseError(`Choose first which agent keeps this list, in ${directionTo('brief.work')}. Counterphase only reads it.`, 'conflict');
    return withoutWords(line || undefined) || null;
  }, findLine: (spot) => {
    const line = findSpot(spot, file.tasks());
    return line ? withoutWords(lineEntry(line)) : line;
  } });
  const { today } = book;

  // ---- Agents that are gone: what they sent belongs to the person ---------------------------------
  if (agents) {
    const approved = new Set(agents.list().filter(({ state }) => state === 'approved').map(({ id }) => id));
    for (const id of book.agents()) if (id !== 'ask' && !approved.has(id)) book.leave(id);
  }
  book.handLines(listAgent());
  const stopListening = agents?.whenRemoved((id) => {
    book.leave(id);
    book.handLines(listAgent());
  });

  // ---- Midnight: nothing moves, but what is left over is shown as that ----------------------------
  book.stopWaiting();
  let shownDay = today();
  const timer = setInterval(() => {
    book.stopWaiting();
    if (today() === shownDay) return;
    shownDay = today();
    store.touch();
  }, tickMs);
  timer.unref();

  // ---- What the page shows ------------------------------------------------------------------------

  /** What was finished today counts for today, wherever it stood. Null is not shown. */
  function groupFor({ state, when, doneAt }) {
    const group = groupOf(when, today());
    if (state === 'proposed') return 'proposed';
    if (state !== 'done') return group;
    if (doneAt && dayAt(doneAt, here()) === today()) return 'today';
    return ['today', 'week'].includes(group) ? group : null;
  }
  function viewOf({ kind, isLine, agent, formerAgent, agentName, ref: _ref, revision: _revision, changedAt: _changedAt, ...rest }) {
    const source = agent || formerAgent;
    return { ...rest, ...(isLine ? { isLine } : {}), ...(kind === 'task' ? { group: groupFor(rest) } : {}), ...(source ? { from: agents?.nameOf(source) || agentName } : {}), ...(agent ? { agent } : {}) };
  }
  const byPlace = (a, b) => (a.place ?? 1000) - (b.place ?? 1000) || (a.createdAt ?? 0) - (b.createdAt ?? 0);
  function lines() {
    const changed = new Map(book.lines().map((one) => [one.id, one]));
    return lineEntries().map((line) => {
      const mine = changed.get(line.id);
      const { lineSeen: _seen, spot: _spot, createdAt: _at, agentName: _name, ...one } = mine ? { ...line, ...Object.fromEntries(['state', 'when', 'place', 'doneAt', 'doneBy', 'notToldAt', 'isWaiting'].map((name) => [name, mine[name]])) } : line;
      return { ...viewOf(one), from: 'Your list', ...(mine?.notToldAt ? { keptBy: mine.agentName } : listAgent() ? { keptBy: listAgent().name } : {}), isWaiting: Boolean(mine && !mine.notToldAt), heardAt: file.readAt };
    });
  }
  /** The words only when they are in the list now. */
  const lostLines = () => book.lost().map(({ id, spot }) => ({ id, title: file.tasks().find((one) => one.spot.text === spot?.text)?.title || '' }));
  const tasks = () => [...book.list().filter(({ kind }) => kind === 'task').map(viewOf), ...lines()].filter(({ group }) => group).sort(byPlace);
  const projects = () => book.list().filter(({ kind, state, doneAt }) => kind === 'project' && (state !== 'finished' || (doneAt && dayAt(doneAt, here()) === today()))).map(viewOf);

  // ---- What the person does -----------------------------------------------------------------------

  const LABELS = { state: { done: 'Ticked off a task', todo: 'Opened a task again', doing: 'Started a task', waiting: 'Put a task on hold' }, when: { today: 'Moved a task to today', week: 'Moved a task to this week', later: 'Moved a task to later' } };
  function changeOne(body) {
    const { id, ...given } = body || {};
    const entry = book.find(id);
    const { kind, place, state, isLine } = entry;
    const { isMeant: _isMeant, ...fields } = readFields(kind, given, { today: today(), forPerson: true });
    const names = Object.keys(fields);
    if (!names.length) throw invalid('Say what to change.');
    if (isLine && names.some((name) => !['state', 'when'].includes(name))) throw invalid('Change that in the list itself.');
    // A new day gives a new place, at the end.
    if (fields.when && fields.place === undefined && place !== undefined) fields.place = null;
    if (state === 'proposed' && fields.state === undefined) fields.state = kind === 'task' ? 'todo' : 'running';
    const label = fields.doneLooksLike !== undefined && names.length === 1
      ? `${fields.doneLooksLike ? 'Edited' : 'Removed'} “${DONE_LOOKS_LIKE_LABEL}”`
      : state === 'proposed' ? `Kept a proposed ${kind}` : kind === 'project' ? (fields.state === 'finished' ? 'Finished a project' : 'Changed a project') : LABELS.state[fields.state] || LABELS.when[fields.when?.span] || 'Changed a task';
    const done = book.change(label, { [id]: fields });
    if (isLine) book.followLines();
    if (fields.doneLooksLike && entry.agent && entry.agent !== 'ask') {
      store.events?.emit?.('agent-goal-notice', {
        agentId: entry.agent,
        ref: `${kind}:${entry.ref || entry.id}`,
        title: entry.title,
        project: kind === 'project' ? entry.title : (entry.project || ''),
        message: agentMessageOnEdit(fields.doneLooksLike),
      });
      agents?.tell();
    }
    return { undo: done };
  }

  function notTheGoal(body) {
    const { id, note: rawNote } = body || {};
    const entry = book.find(id);
    if (entry.isLine) throw invalid('Change that in the list itself.');
    const note = readGoalNote(rawNote);
    const at = now();
    const done = book.change(`Marked “${DONE_LOOKS_LIKE_LABEL}” as not the goal`, {
      [id]: { goalFlag: { at, ...(note ? { note } : {}) } },
    });
    if (entry.agent && entry.agent !== 'ask') {
      store.events?.emit?.('agent-goal-notice', {
        agentId: entry.agent,
        ref: `${entry.kind}:${entry.ref || entry.id}`,
        title: entry.title,
        project: entry.kind === 'project' ? entry.title : (entry.project || ''),
        message: agentMessageOnNotTheGoal(note),
      });
      agents?.tell();
    }
    return { undo: done };
  }

  function remove(body) {
    if (book.forgetLost(body?.id)) return {};
    const { kind, state, isLine } = book.find(body?.id);
    if (isLine) throw invalid('Remove it in the list itself.');
    return { undo: book.change(`${state === 'proposed' ? 'Dropped a proposed' : 'Removed a'} ${kind}`, { [body.id]: { removed: true } }) };
  }

  /** One place up or down among what is still open today. Only as many get another number as it takes. */
  function move(body) {
    const open = tasks().filter(({ group, state }) => group === 'today' && state !== 'done');
    const from = open.findIndex(({ id }) => id === body?.id);
    if (from < 0) throw new CounterphaseError('That task is no longer on the list of today.', 'conflict');
    const to = body.direction === 'up' ? from - 1 : body.direction === 'down' ? from + 1 : -1;
    if (!open[to]) throw invalid('It can go no further.');
    const order = [...open];
    order.splice(to, 0, ...order.splice(from, 1));
    const patches = {};
    let last = 0;
    order.forEach((task, at) => {
      const isEnd = at > Math.max(from, to) && order.slice(at).every(({ place }) => place === undefined);
      if (isEnd) return;
      if (task.place > last) { last = task.place; return; }
      last += 1;
      patches[task.id] = { place: last };
    });
    return { undo: book.change('Moved a task', patches) };
  }

  function undo(body) {
    book.undo(body?.id);
    return {};
  }

  async function choose(body) {
    const { isOn, scope, isShared, zone, agent, listAgent: keeper, close, open, ...more } = body || {};
    const badScope = scope !== undefined && !WORK_SCOPES.includes(scope);
    const conflictOn = isOn !== undefined && scope !== undefined && isOn !== (scope !== 'off');
    const wantsOn = scope !== undefined ? scope !== 'off' : isOn;
    if (Object.keys(more).length || badScope || conflictOn || ![isOn, isShared].every((value) => value === undefined || typeof value === 'boolean') || (agent !== undefined && !wantsOn)) throw invalid('That cannot be chosen here.');
    if (agent !== undefined) {
      const known = agents?.list().find(({ id, state }) => id === agent && state !== 'removed');
      if (!known) throw new CounterphaseError('That agent is no longer there.', 'conflict');
      // One yes is for both: it may come in, and it may send these.
      if (known.state === 'waiting') await agents.approve(agent);
    }
    const next = {};
    if (keeper !== undefined) {
      if (keeper !== '' && !agents?.list().some(({ id, state }) => id === keeper && state === 'approved')) throw new CounterphaseError('Approve that agent first.', 'conflict');
      next.listAgent = keeper;
    }
    if (close !== undefined || open !== undefined) {
      const opening = readNames([open]);
      next.closed = [...new Set([...settings.closed.filter((name) => !opening.includes(name)), ...readNames([close])])];
    }
    if (scope !== undefined) {
      next.scope = scope;
      next.isOn = scope !== 'off';
    } else if (isOn !== undefined) {
      next.isOn = isOn;
      next.scope = isOn ? (settings.scope === 'off' ? 'new_chats' : settings.scope) : 'off';
    }
    if (isShared !== undefined) next.isShared = isShared;
    if (zone !== undefined) next.zone = readZone(zone);
    if (Object.keys(next).length) await write(next);
    if (next.listAgent !== undefined) book.handLines(listAgent());
    if (next.closed) await file.use(settings.file, settings.closed);
    return {};
  }

  async function chooseFile(body) {
    const path = body?.path === '' ? '' : await findList(body?.path);
    const isOther = path !== settings.file;
    if (!path) book.leaveLines();
    await write({ file: path });
    await file.use(path, settings.closed);
    // The same list can have another place. What has no line in this one ends.
    if (isOther && file.readAt) book.followLines({ isOther });
    return {};
  }

  // ---- What an agent does -------------------------------------------------------------------------

  /** @param {{ agent: { id: string, name: string } | null, by: string }} about */
  function callerOf({ agent, by }) {
    if (by === 'person') throw new CounterphaseError('Only an agent that the person approved uses this.', 'invalid_request');
    if (by === 'ask') {
      if (!settings.isOn) throw new CounterphaseError(`The person did not switch on tasks and projects from agents, so nothing was read or stored. They can do that in Counterphase under ${directionTo('brief.work')}. Say so once, and not again after a no.`, 'conflict');
      return { id: 'ask', name: 'Your agent' };
    }
    if (!agent) throw new CounterphaseError('The person must approve you first, in Counterphase.', 'conflict');
    if (!settings.isOn) throw new CounterphaseError(`The person did not switch on tasks and projects from agents, so nothing was read or stored. They can do that in Counterphase under ${directionTo('brief.work')}. Say so once, and not again after a no.`, 'conflict');
    return agent;
  }
  const isListed = ({ state, doneAt, notToldAt }) => !['done', 'finished'].includes(state) || Boolean(notToldAt) || doneAt > now() - DONE_LISTED_MS;
  const forAgent = ({ kind, title, doneLooksLike, latestUpdate, goalFlag, state, when, place, due, project, link, thread, now: current, next, needs, doneBy }) => ({
    title,
    state,
    ...(kind === 'project' ? {} : { when: when.span, ...(when.day ? { day: when.day } : {}), ...(when.day && !['done'].includes(state) && groupOf(when, today()) === 'left' ? { isLeftOver: true } : {}) }),
    ...Object.fromEntries(Object.entries({ doneLooksLike, latestUpdate, goalFlag, place, due, project, link, thread, now: current, next, needs, doneBy }).filter(([, value]) => value !== undefined && value !== null)),
  });
  /** For a line of the list: where it is now, because only the agent changes it. */
  const waitingFor = (agentId) => book.changesFor(agentId).filter(({ isLine }) => !isLine || file.readAt);
  const changesFor = (agentId) => waitingFor(agentId).slice(0, MAX_CHANGES).map(({ isLine, ...change }) => {
    if (!isLine) return change;
    const line = file.tasks().find(({ id }) => id === change.id);
    return line ? { ...change, title: line.title, list: file.path, line: line.line + 1 } : { ...change, title: 'A task that is no longer in the list' };
  });
  const entryFor = (one) => ({ id: one.ref, revision: one.revision, ...forAgent(one) });
  /** @param {{ id: string }} agent @param {number} from   How many of each kind it has already */
  function listFor(agent, from = 0) {
    const left = {};
    const part = (name, list) => {
      if (list.length > from + MAX_LISTED) left[name] = list.length - from - MAX_LISTED;
      return list.slice(from, from + MAX_LISTED);
    };
    const all = book.list().filter(isListed).sort((a, b) => (a.state === 'done' ? 1 : 0) - (b.state === 'done' ? 1 : 0) || (a.when?.day || '9').localeCompare(b.when?.day || '9') || byPlace(a, b));
    const cut = (kind, of) => all.filter((one) => one.kind === kind && of(one));
    const isMine = (one) => one.agent === agent.id;
    const mine = (kind) => part(`${kind}s`, cut(kind, isMine)).map(entryFor);
    const changes = changesFor(agent.id);
    if (waitingFor(agent.id).length > changes.length) left.changes = waitingFor(agent.id).length - changes.length;
    const result = { changes, today: today(), scope: settings.scope, tasks: mine('task'), projects: mine('project'), left };
    if (!settings.isShared) return result;
    const theirs = (kind) => cut(kind, (one) => !isMine(one)).map((one) => ({ ...forAgent(one), from: one.agent ? agents?.nameOf(one.agent) || 'Another agent' : 'The person' }));
    const inList = lines().filter(({ state, group }) => group && state !== 'done').map((one) => ({ ...forAgent({ ...one, kind: 'task' }), from: 'The person' }));
    return { ...result, others: { tasks: part('tasks of others', [...theirs('task'), ...inList]), projects: part('projects of others', theirs('project')) } };
  }

  // The list is read when everything has started, so that a slow disk or a strange file can't hold that up.
  let hasStopped = false;
  if (settings.file) setImmediate(() => { if (!hasStopped) void file.use(settings.file, settings.closed); });

  const post = (name, work) => ({ method: /** @type {const} */ ('POST'), path: `/api/work/${name}`, door: /** @type {const} */ ('person'), handle: async ({ body }) => ({ body: { ok: true, ...(await work(body)) } }) });
  const forAgents = { door: /** @type {const} */ ('none'), asksPerson: true };
  return {
    routes: [
      {
        method: 'POST', path: '/api/work/update', ...forAgents,
        handle: async ({ body, ...about }) => {
          const agent = callerOf(about);
          const reg = agents?.list().find(({ id }) => id === agent.id);
          // Anything an agent sends in response to the Stop hook arrives as proposed, never confirmed.
          let effectiveBody = body;
          if (reg?.program && body && typeof body === 'object' && await isStopProposedWindowActive(ctx.dataDir, reg.program, now())) {
            const asProposed = (list) => (Array.isArray(list)
              ? list.map((entry) => (entry && typeof entry === 'object' && entry.revision === undefined ? { ...entry, state: 'proposed' } : entry))
              : list);
            effectiveBody = {
              ...body,
              ...(body.tasks !== undefined ? { tasks: asProposed(body.tasks) } : {}),
              ...(body.projects !== undefined ? { projects: asProposed(body.projects) } : {}),
            };
          }
          const { refused, ...result } = book.update(agent, effectiveBody);
          if (result.stored?.length) {
            const refs = new Set(result.stored.map(({ id }) => id));
            const entries = book.list().filter((one) => one.agent === agent.id && refs.has(one.ref));
            if (entries.length) {
              const reg = agents?.list().find(({ id }) => id === agent.id);
              store.events?.emit?.('agent-mcp-update', {
                agentId: agent.id,
                agentName: agent.name,
                program: reg?.program || '',
                at: now(),
                entries: entries.map(({ kind, ref, title, project, state, doneLooksLike, latestUpdate, now: current, next, needs, changedAt }) => ({
                  kind,
                  ref,
                  title,
                  ...(project ? { project } : {}),
                  state,
                  ...(doneLooksLike ? { doneLooksLike } : {}),
                  ...(latestUpdate ? { latestUpdate } : {}),
                  ...(current ? { now: current } : {}),
                  ...(next ? { next } : {}),
                  ...(needs ? { needs } : {}),
                  at: changedAt || now(),
                })),
              });
            }
          }
          const changes = changesFor(agent.id);
          book.told(agent.id, changes);
          if (file.readAt && !file.problem) book.followLines();
          agents?.tell();
          return { body: { ok: true, changes, ...result, refused: refused.map(({ id, why, entry }) => ({ id, why, ...(entry ? { now: entryFor(entry) } : {}) })) } };
        },
      },
      {
        method: 'GET', path: '/api/work/list', ...forAgents,
        handle: async (about) => {
          const agent = callerOf(about);
          const from = Number(about.query?.get('from') || 0);
          if (!Number.isSafeInteger(from) || from < 0) throw invalid('"from" must be a whole number: how many you have already.');
          const body = listFor(agent, from);
          book.told(agent.id, body.changes, [...body.tasks, ...body.projects]);
          return { body };
        },
      },
      {
        method: 'GET', path: '/api/work/start', ...forAgents,
        handle: async (about) => {
          const agent = callerOf(about);
          const list = listFor(agent);
          const lines = linesForStart(list, ({ when, day }) => groupOf({ span: when, day }, today()));
          book.told(agent.id, saidAtStart(list));
          return { body: { lines } };
        },
      },
      post('add', async (body) => book.add(body || {})),
      post('change', changeOne),
      post('not-the-goal', notTheGoal),
      post('remove', remove),
      post('move', move),
      post('undo', undo),
      post('settings', choose),
      post('file', chooseFile),
      // After the person removed an agent, and did not want to keep what it had sent.
      post('drop', async (body) => ({ undo: book.removeFormer(String(body?.agent ?? '')) })),
    ],
    status(door) {
      if (door?.name !== 'person') return {};
      const latestAgentTask = book.list()
        .filter((one) => one.kind === 'task' && !one.isLine && Boolean(one.agent) && Number.isFinite(one.createdAt) && one.createdAt > 0 && dayAt(one.createdAt, here()) === today())
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      const lastAdded = latestAgentTask
        ? { agent: agents?.nameOf(latestAgentTask.agent) || latestAgentTask.agentName || 'Your agent', title: latestAgentTask.title, at: latestAgentTask.createdAt }
        : null;
      const hasAgentTask = book.list().some((one) => one.kind === 'task' && !one.isLine && Boolean(one.agent || one.formerAgent));
      return {
        today: today(), zone: here(), tasks: tasks(), projects: projects(), isOn: settings.isOn, scope: settings.scope, isShared: settings.isShared, isUsed: Boolean(settings.file) || book.list().length > 0, hasTasks: book.list().some(({ kind }) => kind === 'task') || file.tasks().length > 0 || book.lost().length > 0, hasAgentTask,
        ...(lastAdded ? { lastAdded } : {}),
        ...(settings.file ? { list: { path: settings.file, agent: listAgent()?.id || '', sections: file.sections(), unclear: file.unclear(), lost: lostLines(), readAt: file.readAt, ...(file.problem ? { problem: file.problem } : {}) } } : {}),
        counts: Object.fromEntries(book.agents().map((id) => [id, book.countOf(id)]).filter(([, count]) => count)),
      };
    },
    async stop() {
      hasStopped = true;
      clearInterval(timer);
      stopListening?.();
      // A disk that does not answer must not hold up the end.
      await Promise.race([file.stop(), new Promise((resolve) => { setTimeout(resolve, 1000).unref(); })]);
    },
  };
}
