// The header pill, the line above each list and the Activity rows, from the sorting status contract. Synthetic jobs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anyBusyJob, headerPill, intelligenceRow, lineText, listLine, nextResumeIn, sortingJobsOf, sortingRow, stageOf,
} from '../src/shared/sortingStatus.js';
import { holdFeedOrder, newHold } from '../src/shared/listHold.js';
import { priorityTiers } from '../src/places/feed/priority-tiers.js';
import { isSortedItem } from '../src/shared/sorted.js';
import { finishedTimes, observeSorting, resetSortingWatch } from '../src/frame/sortingWatch.js';

const NOW = new Date(2026, 11, 20, 15, 30).getTime();
const at = (hour, minute = 0) => new Date(2026, 11, hour >= 15 ? 20 : 21, hour, minute).getTime();
const job = (fields) => ({ sorted: 0, total: 0, pending: 0, failed: 0, windowDays: 14, sorter: 'Jev', ...fields });
const server = ({ feed, mail, intelligence, firstRun, edition } = {}) => ({
  ai: { sortingJobs: { ...(feed ? { feed } : {}), ...(mail ? { mail } : {}), ...(intelligence ? { intelligence } : {}) } },
  mail: mail ? { sorting: { job: mail } } : null,
  brief: { edition: { state: firstRun ? 'waiting' : 'ready', ...(firstRun ? { firstRun } : {}), ...edition } },
});
const pill = (jobs, options) => headerPill(server(jobs), { now: NOW, ...options });

test('the pill counts Feed and Mail together, fills its ring by the share sorted, and says when sorting only waits', () => {
  const working = pill({ feed: job({ state: 'working', sorted: 64, total: 723 }), mail: job({ state: 'queued', sorted: 32, total: 162 }) });
  assert.equal(working.text, 'Sorting · 96 of 885');
  assert.equal(working.label, 'Sorting, 96 of 885 items. Open Activity');
  assert.deepEqual([working.spinning, working.share], [false, 96 / 885]);
  const queued = pill({ feed: job({ state: 'queued', sorted: 64, total: 723 }), mail: job({ state: 'done', sorted: 162, total: 162 }) });
  assert.deepEqual([queued.text, queued.label], ['Sorting waits · 226 of 885', 'Sorting waits, 226 of 885 items. Open Activity']);
  assert.equal(queued.spinning, false);
  assert.equal(pill({ feed: job({ state: 'working', sorted: 3 }) }).text, 'Sorting', 'without a known total, no count');
});

test('a held job that goes on soon still counts as sorting; a long hold or a spent limit pauses with the time', () => {
  const soon = pill({ feed: job({ state: 'held', reason: 'pace', resumesAt: NOW + 60_000, sorted: 10, total: 20 }) });
  assert.equal(soon.text, 'Sorting waits · 10 of 20');
  const fair = pill({ feed: job({ state: 'held', reason: 'fair', resumesAt: NOW + 3_600_000, sorted: 10, total: 20 }) });
  assert.equal(fair.text, 'Sorting waits · 10 of 20');
  const limit = pill({ feed: job({ state: 'limit', reason: 'daily', resetsAt: at(7), sorted: 571, total: 723 }), mail: job({ state: 'done', sorted: 9, total: 9 }) });
  assert.deepEqual([limit.text, limit.tone, limit.spinning], ['Sorting paused', 'quiet', false]);
  assert.equal(pill({ feed: job({ state: 'limit', reason: 'daily', sorted: 1, total: 2 }) }).text, 'Sorting paused', 'no time that is not scheduled');
  assert.equal(stageOf(job({ state: 'held', reason: 'pace', resumesAt: NOW + 3_600_000 }), NOW), 'paused');
  assert.notEqual(stageOf(job({ state: 'held', reason: 'pace', resumesAt: NOW + 3_600_000 }), NOW), 'done', 'never done while held');
});

test('a stop comes first, then the Brief being written, and the pill goes when all is done or off', () => {
  const failed = pill({ feed: job({ state: 'working', sorted: 1, total: 9 }), mail: job({ state: 'failed', reason: 'auth', resumesAt: null, sorter: 'Codex' }) });
  assert.deepEqual([failed.text, failed.tone], ['Sorting · 1 of 9', 'work']);
  assert.equal(pill({ intelligence: { state: 'failed', reason: 'other', covered: 0, visible: 4, model: 'Codex' } }).text, 'Intelligence stopped');
  assert.equal(pill({ edition: { state: 'unavailable', failure: 'writer' } }).text, 'Brief stopped');
  const writing = pill({ feed: job({ state: 'working', sorted: 400, total: 723 }), firstRun: { state: 'writing', sorted: 500, total: 500 } });
  assert.deepEqual([writing.text, writing.spinning], ['Writing your Brief', true]);
  assert.equal(pill({ feed: job({ state: 'done', sorted: 723, total: 723 }) }, { briefReady: true }).text, 'Your Brief is ready');
  assert.equal(pill({ feed: job({ state: 'done', sorted: 723, total: 723 }), mail: job({ state: 'off', reason: 'no_sorter' }), intelligence: { state: 'done', covered: 18, visible: 18 } }), null);
  assert.equal(pill({}), null);
});

test('the line above a list says the same as Activity, with real counts only', () => {
  const working = listLine(job({ state: 'working', sorted: 64, total: 723 }), 'feed', { now: NOW });
  assert.deepEqual([working.title, working.detail, working.bar], ['Sorting your Feed', '64 of 723, newest first', { sorted: 64, total: 723 }]);
  assert.equal(listLine(job({ state: 'working', sorted: 64 }), 'feed', { now: NOW }).title, 'Sorting your Feed, newest first');
  const limit = listLine(job({ state: 'limit', reason: 'daily', resetsAt: at(7), sorted: 571, total: 723 }), 'feed', { now: NOW });
  assert.deepEqual([limit.title, limit.detail, limit.action.label], ['Sorting paused', '571 of 723 sorted. Today’s limit is used. Sorting continues Monday at 07:00.', 'Keep sorting today']);
  const stopped = listLine(job({ state: 'failed', reason: 'auth', sorter: 'Codex', resumesAt: null }), 'mail', { now: NOW });
  assert.equal(stopped.detail, 'Sign in to Codex, then try again. Unsorted items stay under Not sorted yet.');
  assert.deepEqual(stopped.action, { label: 'Try again', target: 'sort-retry' });
  const retry = listLine(job({ state: 'failed', reason: 'offline', resumesAt: at(15, 40) }), 'feed', { now: NOW });
  assert.equal(retry.detail, '');
  assert.equal(retry.action, null, 'a scheduled retry needs nothing from the person');
  assert.equal(listLine(job({ state: 'done', sorted: 723, total: 723 }), 'feed', { now: NOW }), null, 'done without a seen finish says nothing');
  const done = listLine(job({ state: 'done', sorted: 723, total: 723 }), 'feed', { now: NOW, finishedAt: at(15, 42) });
  assert.deepEqual([done.title, done.detail], ['Feed sorted · 723 items', 'Finished 15:42']);
  assert.equal(listLine(job({ state: 'off', reason: 'ai_off' }), 'feed', { now: NOW }), null);
  const off = listLine(job({ state: 'off', reason: 'no_sorter' }), 'feed', { now: NOW });
  assert.deepEqual([off.tone, off.title, off.action.label], ['quiet', 'Sorting is off', 'Choose a model']);
  for (const line of [working, limit, stopped, done]) assert.doesNotMatch(`${line.title} ${line.detail}`, /%/);
});

test('Activity rows name the sorter or model, give one action on the affected job and count private accounts', () => {
  const mail = sortingRow(job({ state: 'limit', reason: 'daily', resetsAt: at(7), sorted: 120, total: 162, privateAccounts: 2, sorter: 'Claude Code' }), 'mail', { now: NOW });
  assert.equal(mail.title, 'Mail sorting');
  assert.equal(mail.detail, '120 of 162 sorted. Today’s limit is used. Sorting continues Monday at 07:00.');
  assert.deepEqual([mail.action, mail.target], ['Keep sorting today', 'sort-today']);
  assert.deepEqual(mail.notes, ['Sorted by Claude Code', '2 private accounts are left out.']);
  const feed = sortingRow(job({ state: 'working', sorted: 64, total: 723 }), 'feed', { now: NOW });
  assert.deepEqual([feed.stateText, feed.detail, feed.action], ['Working', 'Sorting · 64 of 723, newest first', undefined]);
  const intelligence = intelligenceRow({ state: 'failed', reason: 'other', covered: 2, visible: 18, model: 'Codex', resumesAt: null }, { now: NOW });
  assert.equal(intelligence.detail, 'Intelligence stopped. Codex returned an error. Reading, replying and sorting still work.');
  assert.deepEqual([intelligence.action, intelligence.target], ['Try again', 'sort-retry']);
  assert.equal(intelligenceRow({ state: 'working', covered: 18, visible: 24, model: 'Codex' }, { now: NOW }).detail, 'Summaries and suggested actions · 18 of 24 on screen ready');
});

test('unsure items keep a job from reading as finished or stuck; Intelligence with one model can wait, hold or reach a limit', () => {
  const feed = job({ state: 'done', sorted: 291, unsure: 20, total: 311 });
  assert.equal(stageOf(feed, NOW), 'waiting');
  assert.deepEqual(pill({ feed }), { text: 'Sorting waits · 291 of 311', label: 'Sorting waits, 291 of 311 items. Open Activity', tone: 'work', spinning: false, share: 291 / 311 });
  assert.equal(listLine(feed, 'feed', { now: NOW, finishedAt: NOW }).detail, '291 of 311, newest first');
  assert.deepEqual([sortingRow(feed, 'feed', { now: NOW }).stateText, sortingRow(feed, 'feed', { now: NOW }).detail], ['Waiting', 'Sorting · 291 of 311, newest first']);
  assert.equal(stageOf(job({ state: 'done', sorted: 311, unsure: 0, total: 311 }), NOW), 'done');
  const intelligence = (fields) => ({ covered: 6, visible: 12, unsure: 4, model: 'Claude Code', source: 'sorting', ...fields });
  assert.equal(intelligenceRow(intelligence({ state: 'queued' }), { now: NOW }).stateText, 'Waiting');
  assert.equal(intelligenceRow(intelligence({ state: 'held', reason: 'pace', resumesAt: at(18) }), { now: NOW }).stateText, 'Paused');
  assert.equal(intelligenceRow(intelligence({ state: 'limit', reason: 'daily', resetsAt: at(7) }), { now: NOW }).detail, 'Paused until Monday at 07:00 · Today’s limit is used. Items show without summaries.');
  assert.equal(pill({ intelligence: intelligence({ state: 'queued' }) }).text, 'Summaries · 6 of 12');
});

test('with Intelligence off or stopped, unsure items no longer keep sorting waiting: it is done, with the rest left unsorted', () => {
  const feed = job({ state: 'done', sorted: 291, unsure: 20, total: 311 });
  const mail = job({ state: 'done', sorted: 40, unsure: 2, total: 42, windowDays: 7 });
  for (const intelligence of [{ state: 'off', reason: 'no_model' }, { state: 'failed', reason: 'auth', covered: 0, visible: 12 }]) {
    const jobs = sortingJobsOf(server({ feed, mail, intelligence }));
    assert.equal(stageOf(jobs.feed, NOW), 'done');
    assert.equal(stageOf(jobs.mail, NOW), 'done');
    assert.deepEqual(listLine(jobs.feed, 'feed', { now: NOW }), { tone: 'quiet', title: 'Finished · 291 of 311 sorted.', detail: 'The rest stay under Not sorted yet.', bar: null, action: null });
    assert.equal(lineText(listLine(jobs.feed, 'feed', { now: NOW })), 'Finished · 291 of 311 sorted. The rest stay under Not sorted yet.');
    assert.equal(lineText(listLine(jobs.mail, 'mail', { now: NOW })), 'Finished · 40 of 42 sorted. The rest stay under Not sorted yet.');
    assert.deepEqual([sortingRow(jobs.feed, 'feed', { now: NOW }).stateText, sortingRow(jobs.feed, 'feed', { now: NOW }).detail], ['Done', 'Finished · 291 of 311 sorted. The rest stay under Not sorted yet.']);
    assert.notEqual(pill({ feed, mail, intelligence })?.text, 'Sorting · 331 of 353', 'the pill no longer counts it as sorting');
  }
  const queued = sortingJobsOf(server({ feed, intelligence: { state: 'queued', covered: 0, visible: 12, unsure: 20 } }));
  assert.equal(stageOf(queued.feed, NOW), 'waiting', 'while Intelligence can still settle them, sorting waits');
});

test('the page polls fast while a job works, waits or goes on soon, and looks again when a pause ends', () => {
  assert.equal(anyBusyJob(server({ mail: job({ state: 'queued', sorted: 1, total: 9 }) }), NOW), true, 'Mail waiting speeds up polling');
  assert.equal(anyBusyJob(server({ feed: job({ state: 'held', resumesAt: NOW + 30_000 }) }), NOW), true);
  assert.equal(anyBusyJob(server({ feed: job({ state: 'held', resumesAt: NOW + 3_600_000 }) }), NOW), false);
  assert.equal(anyBusyJob(server({ feed: job({ state: 'done' }), intelligence: { state: 'done' } }), NOW), false);
  assert.equal(nextResumeIn(server({ feed: job({ state: 'limit', resetsAt: NOW + 3_600_000 }) }), NOW), 3_601_000);
});

test('while the person reads, newly sorted items wait for Update list; before that they apply at once', () => {
  const NOW_MS = Date.UTC(2026, 11, 20, 12);
  const item = (id, fields) => ({ id, kind: 'reading', status: 'active', title: id, publishedAt: NOW_MS - Number(id.slice(1)) * 60_000, ...fields });
  // Sorted below the Lower priority line, so the Feed's top-up leaves them in Lower priority.
  const before = [item('s1', { sortState: 'model', sortOrder: 0, lowPriority: true }), item('s2', { sortState: 'provisional' }), item('s3', { sortState: 'provisional' })];
  const after = [item('s1', { sortState: 'model', sortOrder: 1, lowPriority: true }), item('s2', { sortState: 'model', sortOrder: 0, lowPriority: true, gist: 'A new summary.' }), item('s3', { sortState: 'provisional' })];
  const arrange = (list) => priorityTiers(list, []);
  const hold = newHold();
  holdFeedOrder(hold, before, arrange, isSortedItem);
  hold.reading = true;
  const held = holdFeedOrder(hold, after, arrange, isSortedItem);
  assert.equal(held.waiting, 1);
  // Nothing on top is sorted yet, so the newest unsorted items stand in as provisional picks (Test 6, feed-decision.js).
  assert.deepEqual(held.tiers.knowing.map(({ id }) => id), ['s2', 's3'], 'the list keeps its place');
  assert.equal(held.tiers.knowing[0].gist, 'A new summary.', 'what is not a place shows at once');
  hold.apply = true;
  const applied = holdFeedOrder(hold, after, arrange, isSortedItem);
  assert.equal(applied.waiting, 0);
  assert.deepEqual(applied.tiers.lower.map(({ id }) => id), ['s2', 's1']);
  const fresh = newHold();
  holdFeedOrder(fresh, before, arrange, isSortedItem);
  assert.deepEqual(holdFeedOrder(fresh, after, arrange, isSortedItem).tiers.lower.map(({ id }) => id), ['s2', 's1'], 'untouched lists apply at once');
});

test('visible Priority keeps its ranked order without a click and offers new items', () => {
  const item = (id, rank, place = 'pick') => ({ id, kind: 'reading', status: 'active', sortState: 'model',
    feedPlace: { place, rank }, title: id, publishedAt: NOW });
  const before = [item('one', 0), item('two', 1)];
  const after = [item('new', 0, 'lead'), { ...item('two', 1), gist: 'The updated line.' }, item('one', 2)];
  const hold = newHold();
  const arrange = (items) => priorityTiers(items, []);
  holdFeedOrder(hold, before, arrange, isSortedItem, { visible: true });

  const held = holdFeedOrder(hold, after, arrange, isSortedItem, { visible: true });
  assert.deepEqual(held.tiers.knowing.map(({ id }) => id), ['one', 'two']);
  assert.deepEqual(held.tiers.first, []);
  assert.equal(held.tiers.knowing[1].gist, 'The updated line.');
  assert.equal(held.waiting, 1);
  hold.apply = true;
  const shown = holdFeedOrder(hold, after, arrange, isSortedItem, { visible: true });
  assert.deepEqual(shown.tiers.first.map(({ item }) => item.id), ['new']);
  assert.deepEqual(shown.tiers.knowing.map(({ id }) => id), ['two', 'one']);
  assert.equal(shown.waiting, 0);
});

test('the words of the second pass: held reasons, off reasons, never run, notes and the Intelligence pill', () => {
  const held = (reason, extra = {}) => sortingRow(job({ state: 'held', reason, resumesAt: at(18), sorted: 571, total: 723, sorter: 'Codex', ...extra }), 'feed', { now: NOW }).detail;
  assert.equal(held('pace'), '571 of 723 sorted. Today’s requests are spread over the day. Sorting continues at 18:00.');
  assert.equal(held('rate_limit'), '571 of 723 sorted. Codex asked Counterphase to slow down. Sorting continues at 18:00.');
  assert.equal(held('usage_pause'), '571 of 723 sorted. Counterphase pauses by default so it never uses your whole allowance. It resumes at 18:00.');
  assert.equal(sortingRow(job({ state: 'held', reason: 'rate_limit', resumesAt: null, sorter: null }), 'feed', { now: NOW }).stateText, 'Waiting', 'without a time from the server no time and no reason are shown');
  const mailRetry = listLine(job({ state: 'held', reason: 'rate_limit', sorter: 'Codex', resumesAt: at(15, 40) }), 'mail', { now: NOW });
  assert.equal(mailRetry.detail, 'Codex asked Counterphase to slow down. Sorting continues at 15:40.');
  const off = (reason) => sortingRow(job({ state: 'off', reason }), 'feed', { now: NOW }).detail;
  assert.deepEqual(['setting_up', 'ai_off', 'open_only', 'unsupported', 'learning_off', 'review_off'].map(off), [
    'Off · Starts when setup is finished.', 'Off · Intelligence is off in Settings.', 'Off · Runs only when you ask.',
    'Off · The chosen model can’t do this.', 'Off · Learning is off in Settings.', 'Off · Reviews are off in Settings.']);
  assert.deepEqual([sortingRow(null, 'feed').detail, sortingRow(null, 'mail').detail, intelligenceRow(null).detail], ['Nothing sorted yet.', 'No mail sorted yet.', 'Nothing written yet.']);
  const intelligence = intelligenceRow({ state: 'working', covered: 18, visible: 24, model: 'Codex', allowance: { used: 12, limit: 24 } }, { now: NOW });
  assert.deepEqual(intelligence.notes, ['Written by Codex', '12 of 24 reviews used today']);
  assert.deepEqual(pill({ intelligence: { state: 'working', covered: 18, visible: 24 } }), { text: 'Summaries · 18 of 24', label: 'Summaries ready for 18 of 24 on screen. Open Activity', tone: 'work', spinning: true });
});

test('the summaries pill does not present all list items as queued for a summary', () => {
  const result = pill({ intelligence: { state: 'working', scope: 'lists', covered: 236, visible: 1060, pending: 9 } });
  assert.equal(result.text, 'Writing summaries');
  assert.equal(result.label, 'Writing summaries. Open Activity');
});

test('a finished sort with a remainder is announced as finished, never as all', () => {
  resetSortingWatch();
  const look = (feed, intelligence) => observeSorting({ server: server({ feed, intelligence }), section: 'brief' }, { now: NOW }).map(({ text }) => text);
  const off = { state: 'off', reason: 'no_model' };
  look(job({ state: 'working', sorted: 500, total: 723 }), off);
  assert.deepEqual(look(job({ state: 'done', sorted: 571, unsure: 152, total: 723 }), off), ['Feed sorting finished. 571 of 723 sorted.']);
  resetSortingWatch();
  look(job({ state: 'working', sorted: 500, total: 723 }), off);
  assert.deepEqual(look(job({ state: 'done', sorted: 723, total: 723 }), off), ['Feed sorted. 723 items.']);
  resetSortingWatch();
});

test('an empty queue while Feed sources connect does not announce completion', () => {
  resetSortingWatch();
  const look = (state) => observeSorting({ server: server({ feed: job({ state }) }), section: 'feed' }, { now: NOW });
  look('queued');
  assert.deepEqual(look('done'), []);
  assert.deepEqual(finishedTimes(NOW), {});
  resetSortingWatch();
});

test('list coverage describes missing summaries across expanded rows and copies', () => {
  const job = { state: 'done', scope: 'lists', visible: 643, covered: 640, nothing: 2, failed: 1 };
  assert.equal(intelligenceRow(job).detail, 'Summaries ready for 640 of 643 in the lists · 2 too short to summarise · 1 could not be summarised');
  assert.equal(intelligenceRow({ ...job, state: 'queued', covered: 639, pending: 1 }).detail,
    'Summaries ready for 639 of 643 in the lists · 2 too short to summarise · 1 still to do · 1 could not be summarised');
  assert.equal(intelligenceRow({ ...job, state: 'queued', reason: 'sorting_first', pending: 1 }).detail, 'Waiting for sorting');
});

test('the first backlog note is visible only during exempt sorting', () => {
  const working = job({ state: 'working', sorted: 4, total: 170 });
  assert.equal(listLine(working, 'feed').note, undefined);
  assert.equal(listLine({ ...working, allowance: { firstBacklog: { used: 1, limit: 400 } } }, 'feed').note,
    'This first sort isn’t counted towards today’s limit.');
});
