/** Tasks and projects as the page shows them. Their words come from agents, so every caller escapes them. */
import { FINISHED_STATES } from '../progress/model.js';

const DAY = 86_400_000;
/** After this long without a word, what is shown can be out of date. */
export const QUIET_MS = 3 * DAY;

/** With what is still on its way to the server. @param {any} state */
export function tasksOf(state) {
  const { unsent } = state.work;
  return (state.server?.work?.tasks || []).map((task) => (unsent[task.id] ? { ...task, ...unsent[task.id].shows, isUnsent: unsent[task.id].isStuck } : task));
}

/** @param {any} state */
export function groupsOf(state) {
  const tasks = tasksOf(state);
  const of = (name) => tasks.filter(({ group }) => group === name);
  const today = of('today');
  // What is done stays in sight, below what is not.
  const isDone = ({ state: at }) => at === 'done';
  return { proposed: of('proposed'), left: of('left'), today: [...today.filter((one) => !isDone(one)), ...today.filter(isDone)], done: today.filter(isDone).length, week: of('week').filter((one) => !isDone(one)), later: of('later') };
}

/** One list from agents, folders with a STATUS.md, and local agent sessions. What waits for the person is first, then the latest. @param {any} state */
export function projectsOf({ server }, now) {
  const sent = (server?.work?.projects || []).map((one) => ({ ...one, isQuiet: Boolean(one.agent) && now - one.heardAt > QUIET_MS }));
  const progress = server?.progress;
  const folders = (progress?.on ? progress.projects || [] : []).filter(({ finished }) => !finished).map((one) => {
    const steps = one.steps || [];
    const titles = (...states) => steps.filter(({ state }) => states.includes(state)).map(({ title }) => title);
    const [need, ...more] = one.needs || [];
    const isOver = steps.length > 0 && steps.every(({ state }) => FINISHED_STATES.includes(state));
    return {
      id: one.id, isFolder: true, title: one.title, state: isOver ? 'finished' : titles('now').length ? 'running' : 'paused', now: titles('now').join('; ') || one.goal, next: titles('todo')[0],
      doneLooksLike: one.doneLooksLike || '', doneLooksLikeChange: one.doneLooksLikeChange || null, latestUpdate: one.latestUpdate || '', latestUpdateAt: one.latestUpdateAt || null, goalFlag: one.goalFlag || null,
      needs: need && `${need.title}${more.length ? `, and ${more.length} more` : ''}`, due: one.due, from: one.owner, heardAt: one.updated, isQuiet: Boolean(one.stale || one.statusOutOfDate), statusOutOfDate: Boolean(one.statusOutOfDate),
    };
  });
  const sessions = (server?.sessions?.sessions || []).map((s) => ({
    id: s.id,
    isSession: true,
    sessionId: s.id,
    title: s.place,
    state: s.needsYou ? 'waiting' : 'running',
    now: s.lastLine || '',
    needs: s.needsYou ? s.question : '',
    needsYou: Boolean(s.needsYou),
    question: s.question || '',
    from: s.agent,
    agent: s.agent,
    model: s.model || '',
    link: s.link || '',
    canOpenFolder: Boolean(s.canOpenFolder),
    folderName: s.folderName || '',
    heardAt: s.lastActiveAt,
    isQuiet: false,
  }));
  const rank = ({ state, needs }) => (state === 'proposed' ? 0 : needs || state === 'waiting' ? 1 : { running: 2, paused: 3, finished: 4 }[state] ?? 2);
  return [...sent, ...folders, ...sessions].sort((a, b) => rank(a) - rank(b) || (b.heardAt || b.createdAt || 0) - (a.heardAt || a.createdAt || 0));
}

/** @param {string} day @param {string} today */
export function leftFrom(day, today) {
  const days = Math.round((Date.parse(day) - Date.parse(today)) / DAY);
  if (days === -1) return 'yesterday';
  return new Date(`${day}T12:00Z`).toLocaleDateString('en-GB', days > -7 ? { weekday: 'long', timeZone: 'UTC' } : { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

/** Who could send tasks and projects. @param {any} state @returns {{ id: string, name: string, state: string }[]} */
export const agentsFor = (state) => (state.server?.agents?.list || []).filter(({ state: at, isMuted }) => (at === 'approved' ? !isMuted : at === 'waiting'));

/** Older Ask entries did not distinguish the person doing a task from the agent entering it. */
export function showsTaskGoal(task) {
  if (task.kind === 'reminder' || task.assignee === 'person') return false;
  if (task.assignee === 'agent') return true;
  if (task.agent === 'ask') return Boolean(task.project || task.thread || task.latestUpdate || task.goalFlag || task.doneLooksLikeChange?.by === 'person');
  return Boolean(task.agent || task.isLine || task.doneLooksLike || task.project || task.thread);
}
