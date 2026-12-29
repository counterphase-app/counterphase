// A tester opened a mail and read only "A summary could not be written.": honest summaries were refused, with no reason and no way on.
// Every mail here is invented.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buildDiagnostics } from '../server/diagnostics.mjs';
import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { AiError, failureReason, timeUp } from '../server/modules/ai/errors.mjs';
import { stripQuotedAndSignatures } from '../server/modules/ai/field-projection.mjs';
import { createItemSummaries, readRow } from '../server/modules/ai/item-summaries.mjs';
import { createSender } from '../server/modules/ai/jobs.mjs';
import { readOverview } from '../server/modules/ai/overview.mjs';
import { normalizeUsageLevel } from '../server/modules/ai/usage-level.mjs';
import { renderSummary } from '../src/panel/views.js';
import { renderAiSummary } from '../src/reader/aiSummary.js';
import { createOpenedSummaries } from '../src/reader/openedSummary.js';

const mail = (title, text) => ({ mail: true, title, text });
const note = mail('Tonight', 'Hi, can’t make it after all, sorry! Could we do 15:00 on Thursday instead?\nMarta');
const newsletter = mail('The Harbour Letter, issue 41', `Dear readers, the harbour council voted 7 to 2 on Monday to reopen the east pier in March, after 1,200 residents signed a petition.
Repairs will cost 340.000 euros and start on 14/02. The ferry to Skarholm keeps its winter timetable until then, with the last boat at 7:30 pm.
The library lends tools from this week: drills, ladders and a tile cutter, for three days at a time. Book them at Lendbox.example or at the desk.
Finally, Ingrid Solheim retires after thirty years as harbour master. A farewell coffee is planned in the old customs house, and everybody is welcome.`);
const thread = mail('Re: Site visit on Thursday 14 January', stripQuotedAndSignatures(`Works for me, thanks!

On Mon, 4 Jan 2027 at 09:12, Pavel Novak wrote:
> Shall we visit the site on Thursday 14 January at 10:00?
> Bring boots.`));
const spanish = mail('Reunión de vecinos', 'Hola a todos: la reunión de vecinos será el jueves 4 de marzo a las 19:00 en el portal. Hablaremos del ascensor y del presupuesto de 12.500 euros. Un saludo, Lucía Ferrer');
const line = (entry, overview, options) => readRow({ n: 1, overview }, entry, false, '', options);

test('honest short lines of ordinary mail are shown', () => {
  for (const [entry, overview] of [
    [note, 'Marta cannot attend and proposes meeting on Thursday at 3 pm.'],
    [newsletter, 'The east pier reopens in March after 1200 residents petitioned; repairs cost 340,000 euros and start on 14 February.'],
    [newsletter, 'The last boat to Skarholm leaves at 19:30, and tools can be booked at Lendbox.example for 3 days.'],
    [thread, 'The sender agrees to the visit on 14 January.'],
    [newsletter, 'Contact Ingrid Solheim before the farewell coffee at the customs house.'],
    [spanish, 'The neighbours meet on Thursday 4 March at 7 pm to discuss the lift and a budget of 12,500 euros.'],
    [mail('Your parcel', 'Your order 4471-920-18 has left our warehouse and is due on 2027-01-12.'), 'Order 4471-920-18 has shipped and is due on 12 January.'],
    [mail('Parcel', 'The parcel waits at the post office until Friday.'), 'The post office holds the parcel until Friday.'],
  ]) assert.deepEqual(line(entry, overview), { value: { overview } }, overview);
  // The old check refused the translation for sharing too few words with the source.
  assert.equal(readOverview('The neighbours meet to discuss the lift.', spanish.title, spanish.text), '');
});

test('the reply header of each main language ends the new text, also when it is wrapped', () => {
  for (const header of [
    'Le lun. 4 janv. 2027 à 09:12, Pavel Novak <pavel@site.example> a écrit :',
    'Am Mo., 4. Jan. 2027 um 09:12 Uhr schrieb Pavel Novak\n<pavel@site.example>:',
    'El lun, 4 ene 2027 a las 9:12, Pavel Novak (<pavel@site.example>)\nescribió:',
    'Il giorno lun 4 gen 2027 alle ore 09:12 Pavel Novak ha scritto:',
    'Op ma 4 jan 2027 om 09:12 schreef Pavel van der Berg:',
    'Em seg., 4 de jan. de 2027 às 09:12, Pavel Novak\n<pavel@site.example> escreveu:',
  ]) assert.equal(stripQuotedAndSignatures(`Ok, 10:00.\n\n${header}\n\nEarlier words.`), 'Ok, 10:00.', header);
});

test('the same words inside a sentence of the body drop nothing', () => {
  for (const text of [
    'Bonjour,\nLe 4 janvier 2027 à 09:12, Paul a écrit : « la salle est libre ». Je la réserve donc.\nÀ jeudi.',
    'Hallo,\nAm 4. Januar 2027 um 09:12 schrieb ich dir, dass noch drei Dinge fehlen:\nStühle, Lampen und Kabel.',
  ]) assert.equal(stripQuotedAndSignatures(text), text);
});

test('an invented person, number, date or site still fails, also on the lenient last try', () => {
  for (const [entry, overview] of [
    [note, 'Olga cannot attend and proposes Thursday.'],
    [note, 'Olga will come on Thursday at 15:00.'],
    [note, 'The sender and Olga propose Thursday.'],
    [note, 'The sender proposes meeting on Friday instead.'],
    [note, 'The sender proposes Thursday at 4 pm.'],
    [newsletter, 'The east pier reopens in April after a petition.'],
    [newsletter, 'The council vote followed a petition by 1,300 residents.'],
    [newsletter, 'Tools can be booked at Otherbox.example for three days.'],
    [spanish, 'Diego Ferrer invites the neighbours on Thursday.'],
    [spanish, 'The neighbours meet Maria on Thursday.'],
    [spanish, 'The neighbours meet on Tuesday to discuss the lift.'],
    [spanish, 'The budget for the lift is 15,200 euros.'],
  ]) for (const lenient of [false, true]) assert.deepEqual(line(entry, overview, { lenient }), { why: 'rejected' }, overview);
});

test('Longer: fewer than three takeaways are enough, an invented one is left out, and a short mail keeps its line alone', () => {
  const overview = 'Marta cannot attend and proposes meeting on Thursday.';
  const longer = readRow({ overview, summary: 'The harbour council voted 7 to 2 to reopen the east pier in March.', points: [
    'Repairs cost 340,000 euros.', 'Olga Brandt leads the repairs.', 'Ingrid Solheim retires after thirty years.'] }, newsletter, true, 'The harbour council reopens a pier.');
  assert.deepEqual(longer.value.points, ['Repairs cost 340,000 euros.', 'Ingrid Solheim retires after thirty years.']);
  assert.deepEqual(readRow({ overview, summary: overview, points: [] }, note, true), { overview, why: 'nothing' });
  // The instruction says to leave the line out when there is too little text: doing so is not a failure.
  assert.deepEqual(readRow({ n: 1 }, note, false), { why: 'nothing' });
  assert.deepEqual(readRow({ n: 1 }, newsletter, false), { why: 'empty' });
});

function harness(entry, answer) {
  const item = { id: 'one', kind: 'mail', title: entry.title, body: entry.text, sourceId: 'box' };
  const door = { name: 'person', getItem: id => id === 'one' ? item : null, listAll: () => new Map() };
  const noted = [];
  const ai = { supported: true, account: 'claude', key: 'model' };
  let sent = 0;
  const summaries = createItemSummaries({
    data: { mode: 'background', itemSummaries: Object.create(null), results: {}, usageLevel: normalizeUsageLevel({ preset: 'high' }), experienceLimit: 0, experienceLimitChosen: false },
    config: { ai }, now: () => 1_000_000, isIdle: () => true, items: door, abort: new AbortController(), saved: { saveSoon() {} },
    calls: { isSent: () => false }, mailSortingJob: () => ({ pending: 0 }), briefBusy: () => false,
    store: { touch() {}, privacy: { isPrivate: () => false, isSourceOpen: () => true } },
    limits: { provider: () => ai, pauseOf: () => null }, allowance: { noteRejected: id => noted.push(id) },
    async send(_job, _ai, { onAttempt }) {
      sent += 1;
      onAttempt?.(`attempt-${sent}`);
      return { text: JSON.stringify({ items: [{ n: 1, ...answer(sent) }] }) };
    },
  });
  const ask = async (detail = false, retry = false) => {
    const state = summaries.request({ id: 'one', viewer: 'viewer', door, detail, retry });
    await summaries.finished();
    return state;
  };
  return { ask, noted, sent: () => sent, shown: () => summaries.decorate([item], door)[0] };
}

test('two refused answers say why, are counted, and Try again asks anew', async () => {
  const good = 'The east pier reopens in March.';
  const h = harness(newsletter, n => ({ overview: n < 3 ? 'Olga Brandt reopens the pier.' : good }));
  await h.ask();
  await h.ask();
  assert.deepEqual(await h.ask(), { state: 'failed', reason: 'rejected' });
  assert.deepEqual(h.noted, ['attempt-1', 'attempt-2']);
  await h.ask(false, true);
  assert.equal(h.shown().overview, good);
});

test('a faithful line that only opens the wrong way or runs on is shown after the second try', async () => {
  const h = harness(newsletter, () => ({ overview: 'The newsletter says that the east pier reopens in March.' }));
  await h.ask();
  await h.ask();
  assert.equal(h.shown().overview, 'The newsletter says that the east pier reopens in March.');
});

test('a short mail asked for Longer keeps its short line, after one request and without a failure', async () => {
  const overview = 'Marta cannot attend and proposes meeting on Thursday.';
  const h = harness(note, () => ({ overview, summary: overview, points: [] }));
  await h.ask(true);
  assert.deepEqual(await h.ask(true), { state: 'none', reason: 'nothing_more' });
  assert.equal(h.sent(), 1);
  assert.equal(h.shown().overview, overview);
});

const state = wait => ({ isServerMode: true, isReadOnly: false, server: { ai: { ok: true } }, summaryExpanded: null, articles: {}, summaryWait: { id: 'one', ...wait } });
const shownMail = { id: 'one', kind: 'mail', title: 'Tonight', mail: {} };
const words = 'The AI’s summary did not match this mail closely enough, so it is not shown.';

test('the reader and the side panel say what happened and offer Try again', () => {
  const failed = state({ state: 'failed', reason: 'rejected', detail: false });
  for (const html of [renderAiSummary(failed, shownMail), renderSummary({ ...failed, section: 'mail', items: [shownMail], selectedItem: shownMail, openedId: 'one', selectedId: 'one', panel: {}, mail: { details: {} } })]) {
    assert.ok(html.includes(words));
    assert.equal(html.match(/<button type="button" class="[^"]*" data-action="summary-retry" data-id="one">Try again<\/button>/g)?.length, 1);
  }
  assert.doesNotMatch(renderAiSummary({ ...failed, isReadOnly: true }, shownMail), /Try again/);
  const longer = renderAiSummary({ ...state({ state: 'failed', reason: 'rejected', detail: true }), summaryExpanded: 'one' }, { ...shownMail, overview: 'Marta cannot attend.' });
  assert.match(longer, /longer summary did not match this mail closely enough/);
  assert.match(longer, /data-action="summary-retry"/);
  assert.match(renderAiSummary({ ...state({ state: 'none', reason: 'nothing_more', detail: true }), summaryExpanded: 'one' }, { ...shownMail, overview: 'Marta cannot attend.' }), /The AI found nothing to add to this summary\./);
});

test('Try again sends one retry at the short length', async () => {
  const calls = [];
  let update;
  let view = { ...state(null), summaryWait: null, summaryRequest: null, section: 'mail', selectedItem: shownMail, openedId: 'one', selectedId: 'one', items: [shownMail], mail: { details: {} } };
  const store = { subscribe(fn) { update = fn; return () => {}; }, setSummaryWait() {} };
  const stop = createOpenedSummaries({ store, refresh: async () => {}, viewer: 'viewer-1', call: async (_path, body) => { calls.push(body); return { state: 'failed', reason: 'rejected' }; } });
  const settle = () => new Promise(resolve => { setTimeout(resolve, 10); });
  update(view);
  await settle();
  view = { ...view, summaryRequest: { id: 'one', detail: false } };
  update(view);
  await settle();
  stop();
  assert.deepEqual(calls.filter(({ id }) => id).map(({ detail, retry }) => [detail, retry]), [[false, false], [false, true]]);
});

test('a failed request keeps a reason code, never its message', () => {
  const late = new AbortController();
  late.abort(timeUp('Agent timed out'));
  assert.equal(failureReason(new AiError('stopped', 'Counterphase is closing.'), { signal: late.signal }), 'timeout');
  assert.equal(failureReason(new AiError('unusable', 'Claude Code took too long to answer.')), 'timeout');
  assert.equal(failureReason(new AiError('stopped', 'Counterphase is closing.')), 'stopped');
  assert.equal(failureReason(new AiError('limit', 'Used up.')), 'limit');
  assert.equal(failureReason(new AiError('attention', 'Codex is not signed in.')), 'auth');
  assert.equal(failureReason(new AiError('temporary', 'Claude did not answer.')), 'provider');
});

test('reasons reach the diagnostic report as counts per job of the last 7 days', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(AI_ATTEMPTS_TABLE);
  let now = Date.UTC(2026, 11, 10, 12);
  let n = 0;
  const attempts = openAttempts(db, work => work());
  const allowance = createAllowance({ attempts, level: () => ({ preset: 'high' }), now: () => now, newId: () => `id-${n += 1}` });
  const send = createSender({ doors: { agents: { getItem: () => ({ id: 'one' }) } }, abort: new AbortController(), allowance });
  const ask = (job, work, options = {}) => send(job, { key: 'model', ask: work }, { ids: [], systemPrompt: 's', prompt: 'PRIVATE_WORDS', origin: 'direct-person', ...options }).catch(() => {});
  const fail = (kind, message) => async () => { throw new AiError(kind, message); };
  await ask('read', fail('limit', 'old'));
  now += 8 * 86_400_000;
  await ask('read', fail('unusable', 'It took too long: PRIVATE_WORDS'));
  await ask('read', async () => ({ text: '{}' }));
  let id;
  await ask('itemSummary', async () => ({ text: '{}' }), { onAttempt: one => { id = one; } });
  assert.equal(allowance.noteRejected(id), true);
  attempts.reserve({ id: 'odd', day: '2026-12-18', at: now, limit: null, automatic: false, job: 'PRIVATE_WORDS' });
  assert.equal(db.prepare('SELECT state FROM ai_attempts WHERE id = ?').get(id).state, 'answered', 'it still counts as answered');
  const { text } = await buildDiagnostics({ store: { aiAttempts: attempts }, now: () => now });
  assert.match(text, /== AI Requests \(last 7 days\) ==/);
  assert.match(text, / {2}read: requests=2, not used: timeout=1\n/);
  assert.match(text, / {2}itemSummary: requests=1, not used: rejected=1\n/);
  assert.match(text, / {2}other: requests=1, all used\n/);
  assert.doesNotMatch(text, /PRIVATE_WORDS/);
});
