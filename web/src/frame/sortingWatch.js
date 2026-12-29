/**
 * What this page saw of the sorting jobs over time, which the snapshot alone cannot say: when Feed or Mail sorting
 * finished (the finished line shows until the list is left after being seen, or for one minute), when the first Brief
 * was written ("Your Brief is ready" for ten seconds), and the screen-reader announcements for stage changes
 * (words of C7; never a count on its own).
 */
import { formatResumeWhen, headerPill, sortingJobsOf, stageOf, stopReason, usagePauseDetail } from '../shared/sortingStatus.js';

export const FINISHED_MS = 60_000;
export const BRIEF_READY_MS = 10_000;

const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** @returns {{ finished: Record<string, { at: number, seen: boolean }>, stages: null | Record<string, string | null>, briefReadyAt: number | null, firstRun: boolean, section: string | null, waiting: Record<string, number> }} */
export const newWatch = () => ({ finished: {}, stages: null, briefReadyAt: null, firstRun: false, section: null, waiting: {} });

let memory = newWatch();

/** For tests: start again. */
export function resetSortingWatch() {
  memory = newWatch();
}

/** The sorting stage of Feed and Mail together: stopped, then going, then paused, then done, then off. */
function sortingStage(feed, mail, now) {
  const stages = [stageOf(feed, now), stageOf(mail, now)].filter(Boolean);
  for (const stage of ['going', 'stopped', 'paused', 'done', 'off']) {
    if (stages.some((one) => (stage === 'going' ? ['working', 'waiting'].includes(one) : one === stage))) return stage;
  }
  return null;
}

/**
 * Look at the new state. Returns what to announce, `{ text, assertive }[]`. The first look only remembers.
 * @param {object} state   The app state
 * @param {{ now?: number }} [options]
 */
export function observeSorting(state, { now = Date.now() } = {}) {
  const jobs = sortingJobsOf(state.server);
  const said = [];
  const first = !memory.stages;
  const stages = {
    feed: stageOf(jobs.feed, now),
    mail: stageOf(jobs.mail, now),
    sorting: sortingStage(jobs.feed, jobs.mail, now),
    intelligence: stageOf(jobs.intelligence, now),
    brief: jobs.firstRun?.state || null,
  };
  const before = memory.stages || {};

  for (const kind of ['feed', 'mail']) {
    const was = before[kind];
    const job = jobs[kind];
    if (!first && job?.total > 0 && stages[kind] === 'done' && was && !['done', 'off'].includes(was)) {
      memory.finished[kind] = { at: now, seen: false };
      // With unsure items left (Intelligence is off or stopped), not all of them. Words: words-first-run-2-2026-12-20.md, section 2.
      if (job.unsure > 0 || job.failed > 0) said.push({ text: `${kind === 'feed' ? 'Feed' : 'Mail'} sorting finished. ${job.sorted} of ${job.total} sorted.` });
      else said.push({ text: kind === 'feed' ? `Feed sorted. ${job.sorted} items.` : `Mail sorted. All ${job.sorted} conversations.` });
    }
    if (stages[kind] !== 'done') delete memory.finished[kind];
    const finished = memory.finished[kind];
    if (finished && now - finished.at > FINISHED_MS) delete memory.finished[kind];
  }
  // Shown until the list is left after it was seen.
  if (memory.section !== state.section) {
    for (const [kind, finished] of Object.entries(memory.finished)) if (finished.seen && kind !== state.section) delete memory.finished[kind];
  }
  if (memory.finished[state.section]) memory.finished[state.section].seen = true;
  memory.section = state.section;

  if (!first && stages.sorting !== before.sorting) {
    const paused = [jobs.feed, jobs.mail].find((job) => stageOf(job, now) === 'paused');
    const stopped = [jobs.feed, jobs.mail].find((job) => stageOf(job, now) === 'stopped');
    if (stages.sorting === 'going') said.push({ text: before.sorting === 'paused' || before.sorting === 'stopped' ? 'Sorting resumed.' : 'Sorting started, newest first.' });
    if (stages.sorting === 'paused') {
      const at = paused?.resetsAt ?? paused?.resumesAt;
      said.push({ text: paused?.state === 'limit'
        ? `Today’s limit is used.${Number.isFinite(at) ? ` Sorting continues ${formatResumeWhen(at, now)}.` : ''}`
        : paused?.reason === 'usage_pause'
          ? `Sorting is paused. ${usagePauseDetail(paused, now)}`
          : 'Sorting paused.' });
    }
    if (stages.sorting === 'stopped') said.push({ text: `Sorting stopped. ${stopReason(stopped, now)}`, assertive: true });
  }
  if (!first && stages.intelligence !== before.intelligence) {
    if (stages.intelligence === 'done' && ['working', 'waiting'].includes(before.intelligence) && jobs.intelligence?.visible > 0) said.push({ text: 'Summaries ready for the items on screen.' });
    if (stages.intelligence === 'stopped') said.push({ text: `Intelligence stopped. ${stopReason(jobs.intelligence, now)}`, assertive: true });
  }
  if (!first && stages.brief === 'writing' && before.brief !== 'writing') said.push({ text: 'Writing your Brief.' });
  const edition = state.server?.brief?.edition;
  if (memory.firstRun && !jobs.firstRun && (edition?.state === 'ready' || edition?.paragraphs?.length)) {
    memory.briefReadyAt = now;
    said.push({ text: 'Your Brief is ready.' });
  }
  memory.firstRun = Boolean(jobs.firstRun);

  memory.stages = stages;
  return said;
}

/** After the lists were drawn: how many newly sorted wait per list. Announced when "Update list" appears. */
export function observeWaiting(holds) {
  const said = [];
  for (const [list, waiting] of Object.entries(holds)) {
    if (waiting > 0 && !(memory.waiting[list] > 0)) said.push({ text: `${waiting} newly sorted. Update list to see them.` });
    memory.waiting[list] = waiting;
  }
  return said;
}

/** When this page saw Feed or Mail sorting finish, for the lines that still show it. */
export function finishedTimes(now = Date.now()) {
  return Object.fromEntries(Object.entries(memory.finished)
    .filter(([, { at }]) => now - at <= FINISHED_MS).map(([kind, { at }]) => [kind, at]));
}

/** Whether "Your Brief is ready" still shows. */
export const briefJustReady = (now = Date.now()) => Number.isFinite(memory.briefReadyAt) && now - memory.briefReadyAt < BRIEF_READY_MS;

/** The header pill as this page sees it now. */
export const pillNow = (state, now = Date.now()) => headerPill(state.server, { now, briefReady: briefJustReady(now) });

/** In how many milliseconds something shown by time ends, or null. */
export function nextChange(now = Date.now()) {
  const ends = [
    ...Object.values(memory.finished).map(({ at }) => at + FINISHED_MS),
    ...(Number.isFinite(memory.briefReadyAt) ? [memory.briefReadyAt + BRIEF_READY_MS] : []),
  ].filter((at) => at > now);
  return ends.length ? Math.min(...ends) - now + 50 : null;
}
