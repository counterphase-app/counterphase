/**
 * What the person is told about Feed sorting, Mail sorting, Intelligence and the first Brief: the header pill,
 * the line above each list and the Activity rows. Everything comes from the server's status contract
 * (docs/SORTING-STATUS.md). Counts are the server's own, never estimated; no percentage is ever shown.
 * Words: words-first-run-2026-12-20.md, section C, and words-first-run-2-2026-12-20.md. Plain text only; the caller escapes it.
 */

/** A `held` job that goes on within this time, or that only waits for its turn, still counts as going. */
export const NEAR_MS = 2 * 60_000;

const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const count = (n) => Number.isFinite(n) ? n.toLocaleString('en-GB') : '0';
const known = (job) => Number.isFinite(job?.total) && job.total > 0;
const timeOf = (job) => [job?.resetsAt, job?.resumesAt, job?.until].find(Number.isFinite) ?? null;

function sameCalendarDay(a, b) {
  const da = new Date(a);
  const db = new Date(b);
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
}

/**
 * Format a future resume/reset time cleanly: "at 18:00" when today, "Thursday at 11:00" within the next 6 days,
 * or "Tuesday 29 Dec at 11:00" further ahead so a non-today time is never ambiguous.
 */
export function formatResumeWhen(at, now = Date.now()) {
  if (!Number.isFinite(at)) return '';
  const time = clock(at);
  if (sameCalendarDay(at, now)) return `at ${time}`;
  const dayStart = (ms) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  const days = Math.round((dayStart(at) - dayStart(now)) / 86_400_000);
  const weekday = new Date(at).toLocaleDateString('en-GB', { weekday: 'long' });
  if (days >= 1 && days <= 6) return `${weekday} at ${time}`;
  const dayMonth = new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `${weekday} ${dayMonth} at ${time}`;
}

/** Intelligence settles what a decision-only sorter was unsure of. While it is off or stopped, nothing does. */
const settlesNothing = (intelligence) => ['off', 'failed'].includes(intelligence?.state);
/** A sorting job whose unsure items stay as they are: done, with a remainder (`unsureStays`). */
const withRemainder = (job, intelligence) => (job?.state === 'done' && job.unsure > 0 && settlesNothing(intelligence) ? { ...job, unsureStays: true } : job);

/** The four jobs of the contract. Absent ones are null. */
export function sortingJobsOf(server) {
  const intelligence = server?.ai?.sortingJobs?.intelligence || null;
  const lifted = Boolean(server?.ai?.liftedForFirstBrief);
  const withLift = (job) => (job && lifted && ['working', 'queued'].includes(job.state) ? { ...job, liftedForFirstBrief: true } : job);
  return {
    feed: withLift(withRemainder(server?.ai?.sortingJobs?.feed || null, intelligence)),
    mail: withLift(withRemainder(server?.mail?.sorting?.job || server?.ai?.sortingJobs?.mail || null, intelligence)),
    intelligence,
    labels: server?.ai?.sortingJobs?.labels || null,
    firstRun: server?.brief?.edition?.firstRun || null,
  };
}

/**
 * The stage a job is in, as the person sees it: `working`, `waiting`, `paused`, `stopped`, `done` or `off`.
 * `held` is `waiting` when it goes on within NEAR_MS or only waits for its turn, otherwise `paused`.
 * A held job is never `done`, and neither is a `done` job with `unsure` items left (docs/SORTING-STATUS.md), unless
 * Intelligence is off or stopped (`unsureStays`, from sortingJobsOf): then it is done, with those items left unsorted.
 */
export function stageOf(job, now = Date.now()) {
  if (!job?.state) return null;
  switch (job.state) {
    case 'working': return 'working';
    case 'queued': return 'waiting';
    case 'held': return job.reason === 'fair' || !Number.isFinite(job.resumesAt) || job.resumesAt - now <= NEAR_MS ? 'waiting' : 'paused';
    case 'limit': return 'paused';
    case 'failed': return Number.isFinite(job.resumesAt) ? 'waiting' : 'stopped';
    // Unsure items wait for Intelligence to settle them: not finished yet, and not stuck.
    case 'done': return job.unsure > 0 && !job.unsureStays ? 'waiting' : 'done';
    case 'off': return 'off';
    default: return null;
  }
}

/** Whether a job keeps the page looking again soon: something runs, waits, or goes on shortly. */
export function isBusyJob(job, now = Date.now()) {
  if (!job) return false;
  if (job.state === 'working' || job.state === 'queued') return true;
  return job.state === 'held' && (!Number.isFinite(job.resumesAt) || job.resumesAt - now <= NEAR_MS);
}

/** Whether any job of the contract is busy, so the page polls at its faster interval. */
export function anyBusyJob(server, now = Date.now()) {
  const { feed, mail, intelligence, firstRun } = sortingJobsOf(server);
  return [feed, mail, intelligence].some((job) => isBusyJob(job, now)) || Boolean(firstRun) || server?.brief?.edition?.state === 'writing';
}

/** Milliseconds until a held, limited or failed job is due to go on again, or null. The page looks again then. */
export function nextResumeIn(server, now = Date.now()) {
  const { feed, mail, intelligence } = sortingJobsOf(server);
  const due = [feed, mail, intelligence].flatMap((job) => ['held', 'limit', 'failed'].includes(job?.state) ? [timeOf(job)] : []);
  due.push(server?.brief?.edition?.resumesAt);
  const future = due.filter((at) => Number.isFinite(at) && at > now);
  return future.length ? Math.min(...future) - now + 1000 : null;
}

const SORTER = 'Your model';
const nameOf = (job) => job?.sorter || job?.model || SORTER;

/** "{What stopped it}." for a failed job, words of C4. */
export function stopReason(job, now = Date.now()) {
  if (job?.message) return job.message;
  const name = nameOf(job);
  const reason = {
    auth: `Sign in to ${name}, then try again.`,
    credit: 'This month’s spending limit is reached.',
    offline: `${name} could not be reached.`,
    no_sorter: 'No model is chosen for sorting.',
    // Mail sorting reports a provider's rate limit as a failure with a retry (server/modules/mail/sorting.mjs).
    rate_limit: `${name} asked Counterphase to slow down.`,
  }[job?.reason] || `${name} returned an error.`;
  const again = Number.isFinite(job?.resumesAt) && job.resumesAt > now ? ` Counterphase will try again ${formatResumeWhen(job.resumesAt, now)}.` : '';
  return reason + again;
}

/** The one button for a failed job. None while a retry is scheduled: nothing needs the person yet. */
export function stopAction(job, now = Date.now()) {
  if (Number.isFinite(job?.resumesAt) && job.resumesAt > now) return null;
  if (['no_sorter', 'no_model'].includes(job?.reason)) return { label: 'Choose a model', target: 'ai' };
  return { label: 'Try again', target: 'sort-retry' };
}

/**
 * Why a held job waits, after "paused until {time}". Words: words-first-run-2-2026-12-20.md, section 2. A held job shows a time
 * only when the server gives one (`resumesAt`); without it the job counts as waiting and no reason is shown (stageOf).
 */
/**
 * Truthful plain-English explanation of a subscription/allowance usage pause, shared by Feed, Mail,
 * Activity, the first-Brief bar, and the Brief place. Says "the limit you set" only when the person changed it.
 */
export function usagePauseDetail(jobOrPause, now = Date.now()) {
  const info = jobOrPause?.usagePause || null;
  const at = timeOf(jobOrPause);
  const when = formatResumeWhen(at, now);
  const resumes = when ? `It resumes ${when}.` : '';
  if (!info) {
    return ['Counterphase pauses by default so it never uses your whole allowance.', resumes].filter(Boolean).join(' ');
  }
  const who = info.provider || 'Your model';
  const period = info.window === 'week'
    ? 'this week’s allowance'
    : info.window === 'session'
      ? 'this session’s allowance'
      : 'your allowance';
  let body;
  if (info.isBilled) {
    body = `Most of your ${who} allowance is used, so background work rests.`;
  } else if (info.exhausted) {
    const span = info.window === 'week' ? ' for this week' : info.window === 'session' ? ' for this session' : '';
    body = `Your ${who} subscription has no allowance left${span}.`;
  } else if (info.isCustomLimit) {
    const cmp = info.usedPercent > info.limitPercent
      ? `past the ${info.limitPercent}% limit you set`
      : `reaching the ${info.limitPercent}% limit you set`;
    body = `Your ${who} subscription has used ${info.usedPercent}% of ${period}, ${cmp}.`;
  } else {
    const stopWhere = info.usedPercent === info.limitPercent ? 'there' : `at ${info.limitPercent}%`;
    body = `Your ${who} subscription has used ${info.usedPercent}% of ${period}, and Counterphase stops ${stopWhere} by default so it never uses it all.`;
  }
  return [body, resumes].filter(Boolean).join(' ');
}

function heldReason(job) {
  if (job.reason === 'credit' && job.message) return job.message;
  return {
    pace: 'Today’s requests are spread over the day.',
    rate_limit: `${nameOf(job)} asked Counterphase to slow down.`,
    usage_pause: 'Counterphase pauses by default so it never uses your whole allowance.',
  }[job?.reason] || '';
}

const waitAction = (job) => {
  if (job.reason === 'usage_pause' && job.usagePause?.exhausted) return { label: 'Open AI settings', target: 'ai.use' };
  if (job.reason === 'ceiling' || job.reason === 'credit') return { label: 'See usage', target: 'usage' };
  if (job.state === 'limit') return { label: 'Keep sorting today', target: 'sort-today' };
  return { label: 'Sort now', target: 'sort-retry' };
};
const waitSecondaryAction = (job) => (
  job.reason === 'usage_pause' && !job.usagePause?.exhausted
    ? { label: 'Change the limit', target: 'ai.pause' }
    : null
);
export const allowanceTime = (at, now = Date.now()) => Number.isFinite(at) ? `Sorting continues ${formatResumeWhen(at, now)}.` : '';
const PAUSED = 'Sorting paused';
const allowanceWhy = (job) => job.reason === 'ceiling' ? 'The sorter’s daily limit is used.' : 'Today’s limit is used.';
const waitDetail = (job, now = Date.now()) => {
  if (job.state === 'held' && job.reason === 'usage_pause') return usagePauseDetail(job, now);
  return [job.state === 'limit' ? allowanceWhy(job) : heldReason(job), allowanceTime(timeOf(job), now)].filter(Boolean).join(' ');
};
const LEFT_UNSORTED = 'Unsorted items stay under Not sorted yet.';
/** Said when sorting is done but what the sorter was unsure of stays, because Intelligence is off or stopped. */
const REST_UNSORTED = 'The rest stay under Not sorted yet.';
const CHOOSE = { label: 'Choose a model', target: 'ai' };

/** The Feed and Mail sorting jobs account for their own eligible items. */
export function sortingTotals(jobs, now = Date.now()) {
  const counted = jobs.filter(job => job && stageOf(job, now) !== 'off');
  return {
    sorted: counted.reduce((sum, job) => sum + (job.sorted || 0), 0),
    total: counted.reduce((sum, job) => sum + (job.total || 0), 0),
  };
}

const SECOND_LOOK = 'second look to come';

/**
 * Why sorting stands still and until when, in the few words the header pill has room for: the time the server gave when
 * it gave one, else what stopped it. Null for a job that only waits its turn and has no time.
 */
function pillWhy(job, now) {
  // Feed and Mail only take turns: nothing stands in the way.
  if (job.reason === 'fair') return null;
  // A turn or a retry that is moments away is no pause.
  const at = [timeOf(job), job?.state === 'queued' ? job.nextAt : null].find((one) => Number.isFinite(one) && one - now > NEAR_MS);
  if (at) return `${job.state === 'queued' || job.reason === 'retry' || job.state === 'failed' ? 'next try' : 'resumes'} ${formatResumeWhen(at, now)}`;
  if (job.state === 'limit' || ['usage_pause', 'ceiling', 'daily', 'credit'].includes(job.reason)) return 'AI limit reached';
  if (job.reason === 'rate_limit') return 'AI asked to slow down';
  if (job.state === 'done') return SECOND_LOOK;
  return null;
}

/**
 * The header pill. Most important first: something stopped, the Brief being written or just written,
 * sorting at work or waiting (Feed and Mail counted together), sorting paused, summaries being written.
 * Null when every job is done or off and nothing needs saying. `share` is how much is sorted, for the ring that
 * takes the place of a spinner while sorting has items to do.
 * @param {object} server   `state.server`
 * @param {{ now?: number, briefReady?: boolean }} [options]
 * @returns {null | { text: string, label: string, tone: 'work' | 'warn' | 'fail' | 'done' | 'quiet', spinning: boolean, share?: number }}
 */
export function headerPill(server, { now = Date.now(), briefReady = false } = {}) {
  const { feed, mail, intelligence, firstRun } = sortingJobsOf(server);
  const sorting = [feed, mail].filter(Boolean);
  const stage = (job) => stageOf(job, now);
  const spinning = [feed, mail, intelligence].some((job) => job?.state === 'working') || firstRun?.state === 'writing';
  const pill = (text, tone, label = text, share = null) => ({ text, label: `${label}. Open Activity`, tone,
    spinning: share === null && tone === 'work' && spinning, ...(share === null ? {} : { share }) });

  if (firstRun?.state === 'writing') return pill('Writing your Brief', 'work');
  if (briefReady) return pill('Your Brief is ready', 'done');

  const going = sorting.filter((job) => ['working', 'waiting'].includes(stage(job)));
  if (going.length) {
    const { sorted, total } = sortingTotals(sorting, now);
    // Only a job with a request at work is "Sorting"; else it says why nothing runs, and until when.
    const share = total > 0 ? Math.min(1, sorted / total) : null;
    const items = total > 0 ? `, ${count(sorted)} of ${count(total)} items` : '';
    if (going.some((job) => stage(job) === 'working')) {
      return pill(total > 0 ? `Sorting · ${count(sorted)} of ${count(total)}` : 'Sorting', 'work', `Sorting${items}`, share);
    }
    const why = going.map((job) => pillWhy(job, now)).find(Boolean);
    const words = !why ? (total > 0 ? `Sorting · ${count(sorted)} of ${count(total)}` : 'Sorting') : why === SECOND_LOOK ? `Sorting · ${why}` : `${PAUSED} · ${why}`;
    return pill(words, 'work', why ? `${words}${items}` : `Sorting${items}`, share);
  }
  if (sorting.some((job) => stage(job) === 'stopped')) return pill('Sorting stopped', 'fail');
  const paused = sorting.filter((job) => stage(job) === 'paused');
  if (paused.length) {
    const why = paused.map((job) => pillWhy(job, now)).find(Boolean);
    return pill(why ? `${PAUSED} · ${why}` : PAUSED, paused.every((job) => job.state === 'limit') ? 'quiet' : 'warn');
  }
  if (stage(intelligence) === 'stopped') return pill('Intelligence stopped', 'fail');
  if (briefStopped(server?.brief?.edition)) return pill('Brief stopped', 'fail');
  if (['working', 'waiting'].includes(stage(intelligence)) && intelligence.scope === 'lists') {
    return pill(stage(intelligence) === 'working' ? 'Writing summaries' : 'Summaries waiting', 'work');
  }
  if (['working', 'waiting'].includes(stage(intelligence)) && intelligence.visible > 0 && intelligence.covered < intelligence.visible) {
    return pill(`Summaries · ${count(intelligence.covered)} of ${count(intelligence.visible)}`, 'work',
      `Summaries ready for ${count(intelligence.covered)} of ${count(intelligence.visible)} ${intelligence.scope === 'lists' ? 'in the lists' : 'on screen'}`);
  }
  return null;
}

/** A Brief edition that failed and is not only waiting for an allowance. */
export function briefStopped(edition) {
  return edition?.state === 'actionRequired' || edition?.state === 'unavailable' && !['allowance', 'paused'].includes(edition.failure);
}

const LIST = {
  feed: { working: 'Sorting your Feed', waiting: 'Waiting for sources to be checked', sorted: 'Feed sorted', unit: 'items' },
  mail: { working: 'Sorting your inbox', waiting: 'Waiting for mail', sorted: 'Mail sorted', unit: 'conversations' },
};

/**
 * The line above a list in the Priority view, from that list's own job.
 * @param {object | null} job
 * @param {'feed' | 'mail'} kind
 * @param {{ now?: number, finishedAt?: number | null, displayTotal?: number, counted?: boolean }} [options]   `finishedAt`: when the job was seen to finish, while that line still shows.
 *   `counted: false` leaves the running count to the header pill, so the page never shows two different numbers.
 * @returns {null | { tone: 'work' | 'warn' | 'fail' | 'done' | 'quiet', title: string, detail: string, bar: null | { sorted: number, total: number }, action: null | { label: string, target: string } }}
 */
export function listLine(job, kind, { now = Date.now(), finishedAt = null, displayTotal, counted = true } = {}) {
  const words = LIST[kind];
  const stage = stageOf(job, now);
  if (!stage) return null;
  const bar = known(job) ? { sorted: job.sorted || 0, total: job.total } : null;
  const of = known(job) ? `${count(job.sorted)} of ${count(job.total)}` : '';
  if (stage === 'off') {
    return job.reason === 'no_sorter'
      ? { tone: 'quiet', title: 'Sorting is off', detail: 'Choose a model to put what matters first.', bar: null, action: CHOOSE }
      : null;
  }
  if (job.state === 'held' && !['fair', 'retry'].includes(job.reason) || job.state === 'limit') {
    const isUsagePause = job.state === 'held' && job.reason === 'usage_pause';
    const secondaryAction = waitSecondaryAction(job);
    return {
      tone: job.state === 'limit' ? 'quiet' : 'warn',
      title: isUsagePause ? 'Sorting is paused.' : PAUSED,
      detail: [of && `${of} sorted.`, waitDetail(job, now)].filter(Boolean).join(' '),
      bar,
      action: waitAction(job),
      ...(secondaryAction ? { secondaryAction } : {}),
    };
  }
  if (stage === 'working' || stage === 'waiting') {
    const note = job.liftedForFirstBrief
      ? 'Pause lifted for Feed, Mail and your first Brief. The pause applies again once your first Brief is ready.'
      : job.allowance?.firstBacklog
        ? 'This first sort isn’t counted towards today’s limit.'
        : '';
    if (known(job)) return { tone: 'work', title: words.working, detail: counted ? `${of}, newest first` : 'newest first',
      ...(note ? { note } : {}), bar, action: job.reason === 'retry' ? waitAction(job) : null };
    if (job.sorted > 0) return { tone: 'work', title: `${words.working}, newest first`, detail: counted ? `${count(job.sorted)} so far` : '', ...(note ? { note } : {}), bar: null, action: null };
    return { tone: 'work', title: words.waiting, detail: '', ...(note ? { note } : {}), bar: null, action: null };
  }
  if (stage === 'stopped') {
    return { tone: 'fail', title: 'Sorting stopped.', detail: `${stopReason(job, now)} ${LEFT_UNSORTED}`, bar: null, action: stopAction(job, now) };
  }
  // Shown and read as "Finished · {571} of {723} sorted. The rest stay under Not sorted yet."
  if (stage === 'done' && (job.unsure > 0 || job.failed > 0)) return { tone: 'quiet', title: `Finished · ${of || count(job.sorted)} sorted.`, detail: REST_UNSORTED, bar: null, action: null };
  if (stage === 'done' && Number.isFinite(finishedAt)) {
    const title = kind === 'feed' ? `Feed sorted · ${count(displayTotal ?? job.sorted)} items` : `All ${count(job.sorted)} sorted`;
    return { tone: 'done', title, detail: `Finished ${clock(finishedAt)}`, bar: null, action: null };
  }
  return null;
}

/** "until 21:00", "until midnight" or "until Thursday at 11:00"; empty without a time ahead. */
function untilWhen(at, now) {
  if (!Number.isFinite(at) || at <= now) return '';
  return at === new Date(now).setHours(24, 0, 0, 0) ? ' until midnight' : ` until ${formatResumeWhen(at, now).replace(/^at /, '')}`;
}

/** Why sorting stands still, for the heading of the items that wait. Only what the server's reason codes say. */
function standsStill(job) {
  if (job.reason === 'usage_pause' && job.usagePause?.exhausted) return `your ${job.usagePause.provider || 'AI'} subscription has no allowance left`;
  return {
    auth: `${nameOf(job)} needs you to sign in`,
    credit: 'your spending limit is reached',
    offline: `${nameOf(job)} is not answering`,
    program: `${nameOf(job)} is missing or needs an update on this computer`,
    plan: 'your plan does not include the chosen model',
    rate_limit: `${nameOf(job)} asked Counterphase to slow down`,
    usage_pause: 'Counterphase keeps part of your AI allowance free',
    pace: 'today’s requests are spread over the day',
    retry: 'the last request did not work',
    daily: 'today’s limit is used',
    ceiling: 'the sorter’s daily limit is used',
    no_sorter: 'no AI is set up',
  }[job.reason] || `${nameOf(job)} returned an error`;
}

/** "in under a minute", "in about 4 minutes" or "at 18:00", from a time the server gave. Empty without one. */
function inAbout(at, now) {
  if (!Number.isFinite(at)) return '';
  const left = at - now;
  if (left <= 60_000) return 'in under a minute';
  return left < 3_600_000 ? `in about ${Math.ceil(left / 60_000)} minutes` : formatResumeWhen(at, now);
}

/** Why "Sort now" started nothing, from the job as the server had it when asked. Null when a round starts. */
export function whyNotNow(job, now = Date.now()) {
  if (!job || job.state === 'off' && job.reason !== 'no_sorter') return 'Sorting is off.';
  if (job.state === 'queued') return job.reason === 'fair' ? 'Sorting is already running. Feed and Mail take turns.' : null;
  if (job.state === 'working') return 'Sorting is already running.';
  if (job.state === 'done') return 'Nothing is waiting to be sorted.';
  return [`Not sorted now: ${standsStill(job)}.`, allowanceTime(timeOf(job), now)].filter(Boolean).join(' ');
}

/**
 * The heading of the items that are not sorted yet, in Feed and Mail: always what is happening to them, from the same
 * job and stages as the line above the list. `shown` counts the rows still without a place, `held` the rows that are
 * sorted by now but keep their place until "Update list".
 * @param {object | null} job
 * @param {'feed' | 'mail'} kind
 * @param {{ shown: number, held?: number, now?: number }} options
 * @returns {{ title: string, detail: string, isWorking: boolean, action: null | { label: string, target: string } }}
 */
export function unsortedHeading(job, kind, { shown, held = 0, now = Date.now() }) {
  const say = (title, detail = '', { isWorking = false, action = null } = {}) => ({ title, detail, isWorking, action });
  const heldText = held > 0 ? `${count(held)} sorted, waiting for Update list` : '';
  if (!shown && held) return say(heldText);
  const stage = stageOf(job, now);
  // An older server or a snapshot file does not say what sorting does.
  if (!stage || stage === 'off' && job.reason !== 'no_sorter') return say('Not sorted yet', [`${count(shown)}, newest first`, heldText].filter(Boolean).join(' · '));
  if (stage === 'off') return say('Not sorted:', standsStill(job), { action: { label: 'Set up', target: 'ai' } });
  const isPaused = job.state === 'limit' || job.state === 'failed' || job.state === 'held' && !['fair', 'retry'].includes(job.reason);
  if (isPaused) {
    const action = job.state !== 'failed' ? waitAction(job) : job.reason === 'no_sorter' ? { label: 'Set up', target: 'ai' } : stopAction(job, now);
    return say(`Sorting is paused${untilWhen(timeOf(job), now)}:`, [standsStill(job), heldText].filter(Boolean).join(' · '), { action });
  }
  // Items the sorter gave up on, or was unsure of, are not being sorted now.
  const left = Math.min(shown, (job.failed || 0) + (job.unsure || 0));
  const going = job.pending > 0 ? Math.max(1, shown - left) : shown - left;
  const rest = shown - going;
  const failed = Math.min(rest, job.failed || 0);
  const unsure = rest - failed;
  const extra = [
    failed > 0 && `${count(failed)} could not be placed and ${failed === 1 ? 'is' : 'are'} left for you`,
    unsure > 0 && (job.unsureStays ? `${count(unsure)} left for you, as ${nameOf(job)} was not sure` : `${count(unsure)} waiting for a second look`),
    heldText,
  ];
  const line = (title, first, options) => say(title, [first, ...extra].filter(Boolean).join(' · ') || 'newest first', options);
  if (going > 0) {
    if (job.state === 'working') return line(`Sorting ${count(going)} now`, '', { isWorking: true });
    const when = inAbout(job.reason === 'retry' ? job.resumesAt : job.nextAt, now);
    const next = job.reason === 'fair' ? `after your ${kind === 'feed' ? 'mail' : 'Feed'}`
      : job.reason === 'retry' ? (when ? `tried again ${when}` : 'trying again soon')
        : when ? `next round ${when}` : 'waiting for the next round';
    const canStart = job.state === 'queued' && job.reason !== 'fair';
    return line(`${count(going)} waiting to be sorted`, next, canStart ? { action: { label: 'Sort now', target: 'sort-now' } } : {});
  }
  if (!(job.unsure > 0)) return say(`${count(shown)} could not be sorted`, [`${nameOf(job)} gave no usable answer`, 'left for you', heldText].filter(Boolean).join(' · '));
  return say(`${count(shown)} not sorted`, [...(job.unsureStays ? [`${nameOf(job)} was not sure where they belong`, 'left for you'] : [`${nameOf(job)} was not sure, a second look follows`]), heldText].filter(Boolean).join(' · '));
}

/** The plain sentence of a list line, also used for its accessible name. */
export const lineText = (line) => [line.title, line.detail].filter(Boolean).join(line.title.endsWith('.') ? ' ' : ' · ');

const STATE_WORD = { working: 'Working', waiting: 'Waiting', paused: 'Paused', stopped: 'Stopped', done: 'Done', off: 'Off' };
/** The class of a row: the panel draws its mark from it. */
const ROW_STATE = { working: 'working', waiting: 'queued', paused: 'paused', stopped: 'failed', done: 'done', off: 'off' };

const OFF_WORDS = {
  setting_up: 'Off · Starts when setup is finished.',
  ai_off: 'Off · Intelligence is off in Settings.',
  open_only: 'Off · Runs only when you ask.',
  usage_off: 'Off · Automatic requests are off in Settings.',
  unsupported: 'Off · The chosen model can’t do this.',
  learning_off: 'Off · Learning is off in Settings.',
  review_off: 'Off · Reviews are off in Settings.',
};

/** An Activity row for Feed sorting or Mail sorting, words of C5. */
export function sortingRow(job, kind, { now = Date.now(), finishedAt = null } = {}) {
  const title = kind === 'feed' ? 'Feed sorting' : 'Mail sorting';
  const stage = stageOf(job, now);
  const notes = [];
  if (job?.sorter) notes.push(`Sorted by ${job.sorter}`);
  if (kind === 'mail' && job?.privateAccounts > 0 && !(job.state === 'off' && job.reason === 'private')) notes.push(privateLine(job.privateAccounts));
  const row = (detail, extra = {}) => ({ title, state: ROW_STATE[stage] || 'off', stateText: STATE_WORD[stage] || 'Off', detail, notes, ...extra });
  if (!stage) return row(kind === 'feed' ? 'Nothing sorted yet.' : 'No mail sorted yet.');
  const of = known(job) ? `${count(job.sorted)} of ${count(job.total)}` : '';
  if (stage === 'off') {
    if (job.reason === 'no_sorter') return row(kind === 'feed' ? 'Off · No model is chosen for sorting.' : 'Off · Mail is placed by simple rules.', { action: 'Choose a model', target: 'ai' });
    if (job.reason === 'private') return row('Off · All mail accounts are private. Mail is placed by simple rules.', { action: 'Change privacy', target: 'privacy' });
    return row(OFF_WORDS[job.reason] || 'Off');
  }
  if (job.state === 'limit' || job.state === 'held' && !['fair', 'retry'].includes(job.reason)) {
    const action = waitAction(job);
    return row([of && `${of} sorted.`, waitDetail(job, now)].filter(Boolean).join(' '),
      { ...(job.state === 'limit' ? { state: 'queued', stateText: 'Paused' } : {}), action: action.label, target: action.target });
  }
  if (stage === 'working' || stage === 'waiting') {
    if (known(job)) return row(`Sorting · ${of}, newest first`, job.reason === 'retry' ? { action: 'Sort now', target: 'sort-retry' } : {});
    if (job.sorted > 0) return row(`Sorting, newest first · ${count(job.sorted)} so far`);
    return row(kind === 'feed' ? 'Waiting for sources' : 'Waiting for mail');
  }
  if (stage === 'stopped') {
    const action = stopAction(job, now);
    return row(`Sorting stopped. ${stopReason(job, now)} ${LEFT_UNSORTED}`, action ? { action: action.label, target: action.target } : {});
  }
  if (job.unsure > 0 || job.failed > 0) return row(`Finished · ${of || count(job.sorted)} sorted. ${REST_UNSORTED}`);
  return row(`All ${count(job.sorted)} sorted${Number.isFinite(finishedAt) ? ` · Finished ${clock(finishedAt)}` : ''}`);
}

/** "{2} private accounts are left out." One account has no name in the contract, so it is counted too. */
export const privateLine = (n) => n === 1 ? '1 private account is left out.' : `${count(n)} private accounts are left out.`;

/** The Activity row for Intelligence, words of C5. */
export function intelligenceRow(job, { now = Date.now(), privateAccounts = 0 } = {}) {
  const title = 'Intelligence';
  const stage = stageOf(job, now);
  const notes = [];
  if (job?.model) notes.push(`Written by ${job.model}`);
  if (job?.allowance && Number.isFinite(job.allowance.limit)) notes.push(`${count(job.allowance.used)} of ${count(job.allowance.limit)} reviews used today`);
  if (privateAccounts > 0) notes.push(privateLine(privateAccounts));
  const row = (detail, extra = {}) => ({ title, state: ROW_STATE[stage] || 'off', stateText: STATE_WORD[stage] || 'Off', detail, notes, ...extra });
  if (!stage) return row('Nothing written yet.');
  const onScreen = job.visible > 0;
  const scope = job.scope === 'lists' ? 'in the lists' : 'on screen';
  if (stage === 'off') {
    return ['no_model', 'no_sorter'].includes(job.reason)
      ? row('Off · Choose a model for summaries and suggested actions.', { action: 'Choose a model', target: 'ai' })
      : row(OFF_WORDS[job.reason] || 'Off');
  }
  if (job.state === 'held' && job.reason === 'learning_paused') return row('You paused learning');
  if (job.state === 'held' && job.reason === 'rate_limit') return row(
    `${heldReason(job)} ${Number.isFinite(job.resumesAt) ? `Summaries continue ${formatResumeWhen(job.resumesAt, now)}.` : ''}`.trim(),
    { action: 'Try again', target: 'sort-retry' });
  const tally = () => [
    job.covered > 0 && `Summaries ready for ${count(job.covered)} of ${count(job.visible)} ${scope}`,
    job.nothing > 0 && `${count(job.nothing)} too short to summarise`,
    job.pending > 0 && `${count(job.pending)} still to do`,
    job.failed > 0 && `${count(job.failed)} could not be summarised`,
  ].filter(Boolean).join(' · ');
  if (stage === 'waiting' && (job.reason === 'sorting_first' || !job.scope && !(job.covered > 0))) {
    return row('Waiting for sorting', { notes: [...notes, tally()].filter(Boolean) });
  }
  if (stage === 'working' || stage === 'waiting') {
    return row(job.scope === 'lists' && onScreen ? tally() : onScreen ? `Summaries and suggested actions · ${count(job.covered)} of ${count(job.visible)} ${scope} ready` : 'Writing summaries and suggested actions');
  }
  if (stage === 'paused') {
    if (job.state === 'held' && job.reason === 'usage_pause') {
      return row(`${usagePauseDetail(job, now)} Items show without summaries.`, { action: 'Change the limit', target: 'ai.pause' });
    }
    const at = timeOf(job);
    const why = job.state === 'limit' ? ' · Today’s limit is used.' : '';
    return row(`${at ? `Paused until ${formatResumeWhen(at, now).replace(/^at /, '')}` : 'Paused'}${why || ' ·'} Items show without summaries.`, { action: 'See usage', target: 'usage' });
  }
  if (stage === 'stopped') {
    const action = stopAction(job, now);
    return row(`Intelligence stopped. ${stopReason(job, now)} Reading, replying and sorting still work.`, action ? { action: action.label, target: action.target } : {});
  }
  if (job.scope === 'lists' && (job.nothing > 0 || job.failed > 0)) return row(tally(), job.failed > 0 ? { action: 'Try again', target: 'sort-retry' } : {});
  if (job.failed > 0) return row(`Summaries ready for ${count(job.covered)} of ${count(job.visible)} ${scope}`, { action: 'Try again', target: 'sort-retry' });
  return row(onScreen ? `Ready for all ${count(job.visible)} ${scope}` : 'Up to date');
}

/**
 * The Activity row "What items are about": what each sorted Feed item is about, worked out behind sorting and the
 * Brief (docs/SORTING-STATUS.md, `labels`). Words: words-first-run-2-2026-12-20.md, section 4.
 * At a limit the pass stops while part of the day's total is still kept back for sorting (`kept`), or because the total
 * is used (`daily`); each says only what is true of it.
 */
export function labelsRow(job, { now = Date.now() } = {}) {
  const title = 'What items are about';
  const stage = stageOf(job, now);
  const notes = [];
  // Not from Comms: the pattern of "Sorted by" and "Written by".
  if (job?.model) notes.push(`Labelled by ${job.model}`);
  const row = (detail, extra = {}) => ({ title, state: ROW_STATE[stage] || 'off', stateText: STATE_WORD[stage] || 'Off', detail, notes, ...extra });
  if (!stage) return null;
  const of = known(job) ? `${count(job.labelled)} of ${count(job.total)}` : '';
  if (stage === 'off') return row(OFF_WORDS[job.reason] || (job.reason === 'no_model' ? 'Off · No model is chosen.' : 'Off'));
  if (job.state === 'held' && job.reason === 'sorting_first') return row(`Waiting for sorting to finish${of ? ` · ${of} labelled` : ''}`);
  if (job.state === 'held' && job.reason === 'brief_first') return row(`Waiting for your Brief${of ? ` · ${of} labelled` : ''}`);
  if (job.state === 'held' && job.reason === 'learning_paused') return row('You paused learning');
  if (job.state === 'held' && job.reason === 'rate_limit') {
    const when = Number.isFinite(job.resumesAt) ? `Labelling continues at ${clock(job.resumesAt)}.` : '';
    return row([of && `${of} labelled.`, heldReason(job), when].filter(Boolean).join(' '), { action: 'Try again', target: 'sort-retry' });
  }
  if (stage === 'working' || stage === 'waiting') return row(`Labelling${of ? ` · ${of}, starting with items you used` : ''}`);
  if (stage === 'paused') {
    const at = timeOf(job);
    const why = job.state === 'limit' ? (job.reason === 'kept' ? 'The rest is kept for sorting.' : 'Today’s limit is used.') : heldReason(job);
    return row(`${at ? `Paused until ${clock(at)}` : 'Paused'}${of ? ` · ${of} labelled.` : ' ·'} ${why}`.trim(), { action: 'See usage', target: 'usage' });
  }
  if (stage === 'stopped') return row(stopReason(job, now), { action: 'Try again', target: 'sort-retry' });
  // Items whose labelling failed twice stay without labels, so "All" only when every one has them.
  if (job.total > 0) return row(job.labelled >= job.total ? `All ${count(job.labelled)} labelled` : `${count(job.labelled)} of ${count(job.total)} labelled`);
  return row('Up to date');
}
