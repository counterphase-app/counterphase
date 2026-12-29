import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createItemNotes, wordsFor } from '../server/modules/ai/item-notes.mjs';
import { createItemSummaries, readRow } from '../server/modules/ai/item-summaries.mjs';
import { JOBS } from '../server/modules/ai/jobs.mjs';
import { readNote } from '../server/modules/ai/note-check.mjs';
import { renderAiSummary } from '../src/reader/aiSummary.js';
import { noteFile, renderNoteView } from '../src/reader/noteView.js';

const now = Date.UTC(2026, 11, 20, 12);
const title = 'Harbour library to lend seeds';
const source = `The harbour library in Oldwick will lend seeds from March 2027, its director Mara Venn said on Tuesday. Readers may take up to six packets a season and bring back seed in autumn.

“We want a shelf that grows back,” said Venn. The scheme costs 4,200 pounds in its first year, and the town council pays half of it. A gardening club of 38 members will sort and dry the seed.

It is not yet decided whether schools can borrow a larger set. The council votes on that in May. The library tried a smaller scheme in 2024, when 90 packets were lent and 61 came back.`;
const note = `## In short
- The library in Oldwick will lend seeds from March 2027.
- Readers may take six packets a season and bring back seed in autumn.
- The town council pays half of the 4,200 pounds.

## How the scheme works
Mara Venn said on Tuesday that readers can take **six packets** a season. A club of 38 members will sort and dry the seed.

## Key facts
- 90 packets were lent in 2024, and 61 came back.

## Quotations
> “We want a shelf that grows back,” — Venn

## Open questions
- Whether schools can borrow a larger set is not yet decided. The council votes in May.`;
const longer = {
  n: 1, overview: 'Readers can borrow up to six packets a season and return seed in autumn.',
  paragraphs: ['The library will lend packets from March 2027, and readers bring back seed in autumn.', 'The town council pays half of the 4,200 pounds. A gardening club will sort and dry the seed.'],
  points: ['The scheme costs 4,200 pounds in its first year.', 'The council pays half.', 'A club of 38 members sorts the seed.', 'In 2024, 61 of 90 packets came back.', 'The council votes on schools in May.'],
};

function harness({ kind = 'reading', isLocal = false, answers = [], transcript = '' } = {}) {
  const item = { id: 'seed', kind, title, body: source, sourceLabel: 'Oldwick Gazette', author: 'Ines Pell', publishedAt: now };
  const items = new Map([[item.id, item]]);
  const privateIds = new Set();
  const sent = [];
  const ai = { supported: true, account: isLocal ? 'llama' : 'claude', key: 'stub', isLocal };
  const data = { mode: 'background', itemSummaries: Object.create(null), results: {} };
  const person = { name: 'person', getItem: (id) => items.get(id) };
  const desk = {
    data, now: () => now, isIdle: () => true, abort: new AbortController(), saved: { saveSoon() {} },
    items: { name: 'agents', getItem: (id) => (privateIds.has(id) ? null : items.get(id)), listAll: () => new Map() },
    transcriptText: () => transcript, calls: { isSent: () => false }, mailSortingJob: () => null, briefBusy: () => false,
    store: { touch() {}, privacy: { isPrivate: (id) => privateIds.has(id), isSourceOpen: () => true } },
    limits: { provider: () => ai, pauseOf: () => null },
    async send(job, _ai, request) {
      assert.ok(request.canDispatch());
      assert.equal(request.origin, 'direct-person');
      sent.push({ job, ...request });
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) throw answer;
      return { text: typeof answer === 'string' ? answer : JSON.stringify(answer) };
    },
  };
  desk.itemSummaries = createItemSummaries(desk);
  desk.itemNotes = createItemNotes(desk);
  const ask = (retry = false) => desk.itemNotes.request({ id: item.id, door: person, retry });
  const written = async () => {
    for (let n = 0; n < 50 && desk.itemNotes.working(); n += 1) await new Promise((resolve) => setImmediate(resolve));
    return ask();
  };
  return { desk, data, item, items, person, privateIds, sent, ask, written };
}

test('each depth is a job of its own, and Longer is written once and then stays', async () => {
  assert.equal(JOBS.itemLonger.door, 'agents');
  assert.equal(JOBS.itemNote.door, 'agents');
  const h = harness({ answers: [{ items: [longer] }] });
  const press = () => h.desk.itemSummaries.request({ id: 'seed', detail: true, door: h.person, viewer: 'test-viewer' });
  assert.equal(press().state, 'waiting');
  await h.desk.itemSummaries.finished();
  assert.deepEqual(h.sent.map(({ job }) => job), ['itemLonger']);
  assert.equal(press().state, 'done');
  assert.equal(h.sent.length, 1, 'the second press asks nobody');
  const [shown] = h.desk.itemSummaries.decorate([h.item], h.person);
  assert.equal(shown.contextSummary.points.length, 5);
  const html = renderAiSummary({ isServerMode: true, server: { ai: {} }, summaryOpen: true, summaryExpanded: 'seed' }, shown);
  assert.equal(html.match(/class="ai-sum-text"/g).length, 2, 'two paragraphs');
  assert.match(html, />Shorter</);
});

test('Longer leaves out a paragraph or takeaway with a number that the item does not have', () => {
  const entry = { title, text: source, mail: false };
  const { value } = readRow({ ...longer, paragraphs: [longer.paragraphs[0], 'The library will spend 9,900 pounds on seed and shelves.'], points: ['The scheme has 77 members.', longer.points[0]] }, entry, true);
  assert.equal(value.summary, longer.paragraphs[0]);
  assert.deepEqual(value.points, [longer.points[0]]);
  assert.equal(readRow({ ...longer, paragraphs: ['It costs 9,900 pounds.'] }, entry, true).why, 'rejected');
});

test('a detailed note is written once, kept with the item, and gone when the item is private', async () => {
  const h = harness({ answers: [note] });
  assert.equal(h.ask().state, 'working');
  const done = await h.written();
  assert.equal(done.state, 'done');
  assert.equal(done.note.leftOut, undefined);
  assert.equal(done.note.by, 'Claude');
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].job, 'itemNote');
  assert.equal(h.ask().state, 'done');
  assert.equal(h.sent.length, 1);
  h.privateIds.add('seed');
  assert.deepEqual(h.ask(), { state: 'private' });
  h.desk.itemSummaries.forget((id) => id === 'seed');
  assert.deepEqual(Object.keys(h.data.itemNotes), []);
});

test('a private item is never sent, and a transcript goes to the model the person chose', async () => {
  const hidden = harness({ answers: [note] });
  hidden.privateIds.add('seed');
  assert.equal(hidden.ask().state, 'private');
  assert.equal(hidden.sent.length, 0);
  const spoken = 'Then the host asked about frost.';
  const secret = harness({ kind: 'podcast', transcript: spoken, answers: [note] });
  secret.privateIds.add('seed');
  assert.equal(secret.ask().state, 'private');
  assert.equal(secret.sent.length, 0);
  for (const isLocal of [false, true]) {
    const h = harness({ kind: 'podcast', transcript: spoken, isLocal, answers: [note] });
    h.ask();
    assert.equal((await h.written()).note.basis, 'transcript');
    assert.ok(h.sent[0].prompt.includes(spoken));
  }
});

test('what the source does not say is left out of the note, and too much of it refuses the note', () => {
  const bad = `${note}\n- The council also promised 7,500 pounds.\n- See https://seeds.example/offer for more.`;
  const read = readNote(bad, `${title}\n${source}`);
  assert.equal(read.leftOut, 2);
  assert.doesNotMatch(read.body, /7,500|seeds\.example/);
  const invented = readNote(note.replace('We want a shelf that grows back', 'We want a shelf that never empties'), `${title}\n${source}`);
  assert.equal(invented.leftOut, 1);
  assert.doesNotMatch(invented.body, /never empties|## Quotations/);
  assert.equal(readNote(note.replaceAll('six', '16').replaceAll('38', '39').replaceAll('90', '95').replaceAll('4,200', '4,300').replace('2027', '2029'), `${title}\n${source}`).why, 'rejected');
  assert.equal(readNote('Sorry, I cannot do that.', source).why, 'empty');
});

test('a failure has a reason and is tried again only when the person asks', async () => {
  const h = harness({ answers: ['Nothing.'] });
  h.ask();
  assert.equal((await h.written()).state, 'failed');
  assert.equal(h.sent.length, 2, 'two tries');
  assert.equal(h.ask().state, 'failed');
  assert.equal(h.sent.length, 2);
  assert.equal(h.ask(true).state, 'working');
  await h.written();
  const offline = harness({ answers: [new Error('Connection timed out')] });
  offline.ask();
  assert.equal((await offline.written()).reason, 'offline');
});

test('the length follows the source', () => {
  assert.equal(wordsFor('word '.repeat(200)), 120);
  assert.equal(wordsFor('word '.repeat(2500)), 500);
  assert.equal(wordsFor('word '.repeat(9000)), 900);
});

test('the note opens in a window of its own, can be changed before it is saved, and shows no HTML of its own', () => {
  const item = { id: 'seed', kind: 'reading', title, sourceLabel: 'Oldwick Gazette', author: 'Ines Pell', sourceUrl: 'https://gazette.example/seeds', publishedAt: now };
  const state = { items: [item], server: { knowledge: { folder: 'Notes' } }, noteView: { id: 'seed', state: 'done', note: { body: `${note}\n<script>alert(1)</script>`, at: now, by: 'Claude', leftOut: 1 } } };
  const html = renderNoteView(state);
  assert.match(html, /<h3>In short<\/h3><ul><li>/);
  assert.match(html, /<blockquote>“We want a shelf/);
  assert.match(html, /<strong>six packets<\/strong>/);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /1 sentence that did not match the article was left out\./);
  assert.match(html, /Save to notes[\s\S]*Copy[\s\S]*Edit/);
  const file = noteFile(state, 'My own words.');
  assert.match(file.content, /title: "Harbour library to lend seeds"[\s\S]*link: "https:\/\/gazette\.example\/seeds"[\s\S]*My own words\./);
  assert.match(renderNoteView({ ...state, noteView: { id: 'seed', state: 'failed', reason: 'rejected' } }), /did not match this article closely enough[\s\S]*Try again/);
  assert.match(renderNoteView({ ...state, items: [{ ...item, private: true }] }), /This item is private/);
});
