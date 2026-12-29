/** Real-state derivation for the Brief "Getting started" checklist. */
import { dueText } from '../progress/model.js';
import { GETTING_STARTED_WORDS } from './gettingStartedWords.js';

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatDueOrWhen(raw, now = Date.now()) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return ISO_DAY_RE.test(trimmed) ? dueText(trimmed, now) : trimmed;
}

/** Newest agent-added task shown on the Brief, or null if no title is available. */
export function latestAgentTask(state, now = Date.now()) {
  const work = state?.server?.work;
  if (!work) return null;
  const agentTasks = (work.tasks || []).filter((task) => !task.isLine && Boolean(task.agent || task.from));
  const lastTitle = typeof work.lastAdded?.title === 'string' ? work.lastAdded.title.trim() : '';
  if (lastTitle) {
    const match = [...agentTasks].reverse().find((task) => task.title?.trim() === lastTitle);
    const due = formatDueOrWhen(match?.due || work.lastAdded?.due, now);
    return { title: lastTitle, due };
  }
  let best = null;
  let bestTime = -1;
  for (const task of agentTasks) {
    const title = typeof task.title === 'string' ? task.title.trim() : '';
    if (!title) continue;
    const at = Number(task.createdAt || task.changedAt || task.heardAt || 0);
    if (at >= bestTime) {
      bestTime = at;
      best = task;
    }
  }
  if (!best) return null;
  return { title: best.title.trim(), due: formatDueOrWhen(best.due, now) };
}

/** Newest Counterphase reminder (open or done), or null if no title is available. */
export function latestReminder(state, now = Date.now()) {
  const reminders = state?.reminders;
  if (!reminders) return null;
  const open = Array.isArray(reminders.open) ? reminders.open : [];
  const done = Array.isArray(reminders.done) ? reminders.done : [];
  const candidates = open.length && !done.some((r) => Number(r.createdAt || r.changedAt || r.doneAt || 0) > 0)
    ? open
    : [...done, ...open];
  let best = null;
  let bestTime = -1;
  for (const one of candidates) {
    const title = typeof one?.title === 'string' ? one.title.trim() : '';
    if (!title) continue;
    const at = Number(one.createdAt || one.changedAt || one.doneAt || 0);
    if (at >= bestTime) {
      bestTime = at;
      best = one;
    }
  }
  if (!best) return null;
  const when = formatDueOrWhen(best.due || best.when || best.day, now);
  return { title: best.title.trim(), when };
}

/** Step 1: ticks when an agent-added task exists (not a person-only task or Markdown list line). */
export function hasAgentAddedTask(state) {
  const work = state?.server?.work;
  if (!work) return false;
  if (work.hasAgentTask || work.lastAdded) return true;
  return (work.tasks || []).some((task) => !task.isLine && Boolean(task.agent || task.from));
}

/** Step 2: ticks when at least one Counterphase reminder exists (open or done). */
export function hasCounterphaseReminder(state) {
  const reminders = state?.reminders;
  if (!reminders) return false;
  return (reminders.open?.length || 0) + (reminders.done?.length || 0) > 0;
}

/** Step 3: ticks when at least one project folder is followed. */
export function hasFollowedProjectFolder(state) {
  return followedFolderCount(state) > 0;
}

/** Number of followed project folders shown in the Getting started result line. */
export function followedFolderCount(state) {
  const progress = state?.server?.progress;
  if (!progress) return 0;
  const folders = progress.folders?.length || 0;
  if (folders > 0) return folders;
  return progress.on ? progress.projects?.length || 0 : 0;
}

/** Step 4: ticks on the first More, Less, or "This mattered". */
export function hasShapedBrief(state) {
  if (Object.keys(state?.felt || {}).length > 0) return true;
  if (Object.keys(state?.rules?.felt || {}).length > 0) return true;
  return (state?.items || []).some((item) => Boolean(item?.mattered));
}

/** Optional step: ticks when Journal is switched on. */
export function hasJournalEnabled(state) {
  return Boolean(state?.server?.journal?.enabled);
}

const DETECTORS = Object.freeze({
  task: hasAgentAddedTask,
  reminder: hasCounterphaseReminder,
  projects: hasFollowedProjectFolder,
  shape: hasShapedBrief,
  journal: hasJournalEnabled,
});

export function dismissedGettingStartedSteps(state) {
  const serverChoice = state?.server?.brief?.choices?.gettingStartedDismissed;
  if (Array.isArray(serverChoice)) return serverChoice;
  return Array.isArray(state?.gettingStarted?.dismissed) ? state.gettingStarted.dismissed : [];
}

/** Visible steps in fixed order (excluding dismissed ones), each derived from real state. */
export function gettingStartedSteps(state) {
  const dismissed = new Set(dismissedGettingStartedSteps(state));
  const journal = state?.server?.journal;
  return GETTING_STARTED_WORDS.steps
    .filter((step) => {
      if (dismissed.has(step.id)) return false;
      if (step.id === 'journal') return Boolean(journal) && !journal.inviteDeclined;
      // Projects is out of navigation for now (docs/DEFERRED.md); its step is there once it is switched on.
      if (step.id === 'projects') return Boolean(state?.server?.progress?.on);
      return true;
    })
    .map((step) => ({
      ...step,
      done: Boolean(DETECTORS[step.id]?.(state)),
    }));
}

export function countGettingStartedDone(state) {
  return gettingStartedSteps(state).filter((step) => !step.optional && step.done).length;
}

export function isGettingStartedHidden(state) {
  const serverChoice = state?.server?.brief?.choices?.gettingStartedHidden;
  if (typeof serverChoice === 'boolean') return serverChoice;
  return Boolean(state?.gettingStarted?.hidden);
}

/**
 * View model for the Getting started panel, or null when it should not render.
 * Stays visible for the rest of a visit once the last remaining step ticks; gone on the next open.
 */
export function gettingStartedView(state) {
  if (!state?.isServerMode || state.isReadOnly || state.ready === false) return null;
  if (isGettingStartedHidden(state)) return null;
  const steps = gettingStartedSteps(state);
  if (!steps.length) return null;
  const required = steps.filter((step) => !step.optional);
  const doneCount = required.filter((step) => step.done).length;
  const total = required.length;
  const allDone = total > 0 && doneCount === total;
  const stayThisVisit = Boolean(state.gettingStarted?.stayThisVisit);
  if (allDone && !stayThisVisit) return null;
  return { steps, doneCount, total, allDone };
}
