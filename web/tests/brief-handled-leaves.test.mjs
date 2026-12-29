/** Test 7, B6: what the person archives or dismisses leaves the written Brief at once, without a new edition. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { aboutSentences, createEditions } from '../server/modules/brief/editions.mjs';
import { renderBrief } from '../src/places/brief/views.js';

const NOW = Date.now();
const SLOT = new Date(NOW).setHours(new Date(NOW).getHours() < 7 ? -6 : 7, 0, 0, 0);
const mail = (id, from, title, line) => ({ id, kind: 'mail', status: 'active', title, sourceLabel: from, author: from, publishedAt: NOW - 3_600_000, mail: { box: 'inbox', account: 'home', from, line } });
const story = (id, source, title, gist) => ({ id, kind: 'reading', status: 'active', title, sourceLabel: source, gist, publishedAt: NOW - 3_600_000, url: `https://example.org/${id}` });
const ITEMS = [
  mail('vera', 'Vera Solberg', 'Thursday’s meeting', 'Thursday’s meeting covers the budget, the lift and the summer rota.'),
  mail('henrik', 'Henrik Maas', 'Lift repair, second quote', 'The second firm asks €3,120 and can start two weeks sooner.'),
  story('clock', 'Harbour Journal', 'The new harbour clock keeps its own time', 'The harbour clock was fitted with a new spring in March.'),
];
const PARAGRAPHS = [
  { section: 'mail', ids: ['vera', 'henrik'], suggestion: { action: 'reply', id: 'vera' },
    text: 'Thursday’s meeting covers the budget, the lift and the summer rota. The second firm asks €3,120 and can start two weeks sooner.' },
  { section: 'news', ids: ['clock'], text: 'The harbour clock was fitted with a new spring in March.' },
].map(row => ({ ...row, about: aboutSentences(row.text, row.ids.map(id => {
  const item = ITEMS.find(one => one.id === id);
  return { id, entry: { title: item.title, from: item.sourceLabel, text: item.mail?.line || item.gist } };
})) }));
const state = (items) => ({
  items, statusFilter: 'active', query: '', isServerMode: true, writtenEditionSlot: SLOT, view: {}, feed: {}, mail: {}, chosen: { modules: [] },
  server: { brief: { edition: { state: 'ready', slot: SLOT, at: NOW - 600_000, slots: [SLOT], paragraphs: PARAGRAPHS, history: [] } }, ai: {} },
});

test('the written Brief drops an archived mail’s sentence, citation and action, and a dismissed story’s paragraph, at once', () => {
  const before = renderBrief(state(ITEMS), true);
  assert.match(before, /summer rota/);
  assert.match(before, /data-id="vera"/);
  assert.match(before, /harbour clock/);
  const after = renderBrief(state(ITEMS.map(item => item.id === 'vera' ? { ...item, status: 'done', mail: { ...item.mail, box: 'archive' } }
    : item.id === 'clock' ? { ...item, status: 'done' } : item)), true);
  assert.doesNotMatch(after, /summer rota|data-id="vera"|brief-edition-reply/);
  assert.match(after, /The second firm asks €3,120/);
  assert.match(after, /data-id="henrik"/);
  assert.doesNotMatch(after, /harbour clock|data-id="clock"/);
  // Mail that moved away is no longer in the list at all: the same.
  const moved = renderBrief(state(ITEMS.filter(item => item.id !== 'vera')), true);
  assert.doesNotMatch(moved, /summer rota|data-id="vera"/);
  assert.match(moved, /The second firm asks/);
  // An item made private still withdraws its whole paragraph.
  const secret = renderBrief(state(ITEMS.map(item => item.id === 'vera' ? { ...item, private: true } : item)), true);
  assert.doesNotMatch(secret, /summer rota|The second firm asks/);
});

test('the server keeps the edition, and an answer written meanwhile, when a cited mail is archived and moves away', async (t) => {
  const items = ITEMS.map(item => ({ ...item, extra: {} }));
  const d = { saved: {}, gone: new Set(), onAnswer: () => {} };
  const getItem = id => (d.gone.has(id) ? null : items.find(item => item.id === id) || null);
  const ctx = {
    now: () => NOW, store: { touch() {} }, canWriteEdition: () => true,
    doors: { agents: { getItem }, person: { getItem } },
    listView: async () => items.filter(item => !d.gone.has(item.id)),
    askAi: async (job, request) => {
      const rows = JSON.parse(request.prompt).items;
      request.onDispatch('Stand-in');
      d.onAnswer();
      return { text: JSON.stringify({ sections: [...new Set(rows.map(row => row.section))].map(section => ({
        section, text: rows.find(row => row.section === section).text, items: rows.filter(row => row.section === section).map(row => row.n) })) }) };
    },
  };
  const worker = createEditions(ctx, d.saved, async () => {});
  t.after(() => worker.stop());
  // Archived while the writer was busy: before, the answer was thrown away and the attempt counted.
  d.onAnswer = () => d.gone.add('vera');
  worker.wake(); await worker.finished();
  assert.equal(worker.read().state, 'ready');
  assert.ok(worker.read().paragraphs.length > 0);
  // Archived after: the edition stays.
  d.onAnswer = () => {};
  d.gone.add('henrik');
  assert.ok(worker.read().paragraphs.length > 0);
  // Made private: its paragraph is removed, the rest stays (Test 8.1, tester run 7).
  items.find(item => item.id === 'clock').private = true;
  assert.deepEqual(worker.read().paragraphs.map(p => p.section), ['mail']);
});

/** The worker with a stand-in writer that leaves out `quiet`, which it is shown but never cites. Synthetic data only. */
function quietWorker(t, { blocker = () => null } = {}) {
  const items = [...ITEMS, mail('quiet', 'Ola Brekke', 'Choir rota', 'The choir rota for January is attached.')].map(item => ({ ...item, mail: item.mail && { ...item.mail }, extra: {} }));
  const d = { saved: {}, items, prompts: [], onAnswer: () => {} };
  const getItem = id => items.find(item => item.id === id) || null;
  const ctx = {
    now: () => NOW, store: { touch() {} }, canWriteEdition: () => true, editionBlocker: blocker,
    doors: { agents: { getItem }, person: { getItem } },
    listView: async () => items,
    askAi: async (job, request) => {
      const rows = JSON.parse(request.prompt).items;
      d.prompts.push(rows);
      request.onDispatch('Stand-in');
      d.onAnswer();
      const cited = rows.filter(row => row.title !== 'Choir rota');
      return { text: JSON.stringify({ sections: [...new Set(cited.map(row => row.section))].map(section => ({
        section, text: cited.find(row => row.section === section).text, items: cited.filter(row => row.section === section).map(row => row.n) })) }) };
    },
  };
  d.worker = createEditions(ctx, d.saved, async () => {});
  t.after(() => d.worker.stop());
  d.item = id => items.find(item => item.id === id);
  return d;
}
const sectionsOf = worker => worker.read().paragraphs.map(p => p.section);

test('acting on an item, or a change to one the Brief does not cite, never takes the edition away (Test 8.1)', async (t) => {
  const d = quietWorker(t);
  d.worker.wake(); await d.worker.finished();
  assert.deepEqual(sectionsOf(d.worker), ['mail', 'news']);
  // Shown to the writer, not cited: a re-sorted line used to withdraw the whole edition.
  d.item('quiet').mail.line = 'Re-sorted: the January choir rota.';
  assert.deepEqual(sectionsOf(d.worker), ['mail', 'news']);
  // Archived but still in the person's list, with what it says changed: handled, the edition stays.
  Object.assign(d.item('vera'), { status: 'done', mail: { ...d.item('vera').mail, box: 'archive', line: 'Archived.' } });
  assert.deepEqual(sectionsOf(d.worker), ['mail', 'news']);
  // A cited item that changed takes only its own paragraph.
  d.item('clock').gist = 'The harbour clock stopped again.';
  assert.deepEqual(sectionsOf(d.worker), ['mail']);
  assert.equal(d.worker.read().state, 'ready');
  // Made private: its paragraph goes too, and it was the last one left.
  d.item('henrik').private = true;
  assert.deepEqual(d.worker.read().paragraphs, []);
});

test('a change to an item the answer does not cite, while it is written, keeps the answer and spends one try', async (t) => {
  const d = quietWorker(t);
  d.onAnswer = () => { d.item('quiet').title = 'Choir rota, revised'; };
  d.worker.wake(); await d.worker.finished();
  assert.equal(d.worker.read().state, 'ready');
  assert.deepEqual(sectionsOf(d.worker), ['mail', 'news']);
  assert.equal(d.saved.editionAttempts.count, 1);
  assert.equal(d.prompts.length, 1);
});

test('answered mail is not written about as waiting on the person', async (t) => {
  const d = quietWorker(t);
  d.item('henrik').mail.isAnswered = true;
  d.worker.wake(); await d.worker.finished();
  const titles = d.prompts[0].map(row => row.title);
  assert.ok(titles.includes('Thursday’s meeting'));
  assert.ok(!titles.includes('Lift repair, second quote'));
});

test('the edition says when the next one comes, and a usage pause is said even with an edition on screen', async (t) => {
  let pause = null;
  const d = quietWorker(t, { blocker: () => pause });
  d.worker.wake(); await d.worker.finished();
  const ready = d.worker.read();
  assert.equal(ready.state, 'ready');
  assert.ok(ready.nextAt > NOW && ready.nextAt - NOW <= 13 * 3_600_000);
  assert.equal(ready.writingPaused, undefined);
  pause = { until: NOW + 3_600_000, reason: 'usage_pause', message: 'Claude usage reached 75% of your allowance. Background work is paused.' };
  const paused = d.worker.read();
  assert.equal(paused.state, 'ready');
  assert.ok(paused.paragraphs.length > 0);
  assert.deepEqual(paused.writingPaused, { message: pause.message, reason: 'usage_pause', until: pause.until });
  // A return edition is not written while paused.
  assert.deepEqual(d.worker.fresh(), { started: false, why: 'paused' });
  assert.equal(d.prompts.length, 1);
  // Any other hold is not this line's to say.
  pause = { until: NOW + 60_000, reason: 'rate_limit', message: 'Busy.' };
  assert.equal(d.worker.read().writingPaused, undefined);
});
