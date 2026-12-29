/** Refresh in the Brief: a new edition when the person asks. Invented items and a stand-in writer only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createEditions, longerPrompt, REFRESH_HOLD_MS } from '../server/modules/brief/editions.mjs';
import { estimateTokens, maxInputTokensOf } from '../server/modules/ai/pack.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import { boardActions } from '../src/places/brief/boardActions.js';
import { editionName } from '../src/places/brief/editionName.js';
import { renderBoardBrief } from '../src/places/brief/views.js';
import { createServerAdapter, SERVER_API } from '../src/adapter/serverAdapter.js';
import { rowFor } from '../src/frame/keys.js';
import { createStore } from '../src/state/store.js';

const time = (h, m = 0) => +new Date(2026, 11, 18, h, m);
const mail = (id, more = {}) => ({ id, kind: 'mail', status: 'active', title: `Letter ${id}`, gist: `The ${id} plan is ready.`, extra: {}, ...more });

/** The edition worker with a clock and a stand-in writer. */
function setUp(t) {
  const d = { at: time(12, 30), items: [mail('harbour'), mail('orchard')], sent: [], options: [], saved: {}, fails: null, more: null, requests: [], provider: {} };
  const ctx = {
    now: () => d.at, store: { touch() {} }, canWriteEdition: () => true,
    doors: { agents: { getItem: (id) => d.items.find((one) => one.id === id) } },
    editionBlocker: () => d.pause ?? null, editionPaused: () => Boolean(d.pause),
    listView: async () => d.items,
    articleTextOf: (id) => d.stored?.[id],
    askAi: async (job, request, options) => {
      if (typeof request === 'function') request = request(d.provider);
      assert.equal(request.canDispatch(), true);
      request.onDispatch?.('Stand-in');
      const { items } = JSON.parse(request.prompt);
      d.sent.push(items);
      d.options.push({ job, ...options });
      d.requests.push(request);
      d.during?.();
      if (d.fails) throw d.fails;
      if (request.schema.properties.sections.items.required.includes('more')) return { text: JSON.stringify({ sections: d.more(items) }) };
      return { text: JSON.stringify({ sections: [...new Set(items.map((row) => row.section))].map((section) => ({ section, text: items.filter((row) => row.section === section).map((row) => row.text).join(' '),
        items: items.filter((row) => row.section === section).map((row) => row.n), action: 'none', target: 0 })) }) };
    },
  };
  let record = null;
  ctx.editionCache = () => ({ read: () => record, write: (value) => { record = value; } });
  d.write = (value) => { record = value; };
  d.versionOf = (id) => record.refs.find((ref) => ref.id === id).version;
  const worker = createEditions(ctx, d.saved, async () => {});
  t.after(() => worker.stop());
  d.worker = worker;
  d.scheduled = async () => { worker.wake(); await worker.finished(); return worker.read(); };
  d.refresh = async () => { const answer = await worker.refresh(); await worker.finished(); return answer; };
  return d;
}

test('Refresh writes a new edition named by its time, beside the earlier one, and the next scheduled one still comes', async (t) => {
  const d = setUp(t);
  const first = await d.scheduled();
  assert.equal(editionName(first), '12:30 edition');
  const attempts = structuredClone(d.saved.editionAttempts);
  d.at = time(15, 42);
  d.items.push(mail('ferry'));
  let during;
  d.during = () => { during = d.worker.read(); };
  assert.deepEqual(await d.refresh(), { started: true });
  assert.equal(during.refresh.writing, true);
  assert.deepEqual(during.paragraphs, first.paragraphs, 'the current edition stays readable while the new one is written');
  const next = d.worker.read();
  assert.equal(editionName(next), '15:42 edition');
  assert.match(next.paragraphs[0].text, /ferry plan/);
  assert.deepEqual(next.history.map(editionName), ['12:30 edition']);
  assert.deepEqual([d.options[1].job, d.options[1].origin, d.options[1].ledgerAs], ['brief', 'direct-person', 'briefRefresh']);
  assert.deepEqual(d.saved.editionAttempts, attempts, 'the scheduled edition keeps its own tries');
  d.at = time(18);
  const evening = await d.scheduled();
  assert.equal(editionName(evening), '18:00 edition');
  assert.deepEqual(evening.history.map(editionName), ['15:42 edition', '12:30 edition']);
});

test('nothing new means no request, also when more was there than an edition holds', async (t) => {
  const d = setUp(t);
  d.items = ['harbour', 'orchard', 'ferry', 'garden', 'museum', 'library'].map((id) => mail(id));
  await d.scheduled();
  d.at = time(14);
  assert.deepEqual(await d.refresh(), { started: false, why: 'nothing', since: time(12, 30) });
  assert.equal(d.sent.length, 1);
  assert.equal(d.worker.read().refresh.availableAt, undefined, 'and it does not start the wait');
});

test('after a refresh the next one waits 10 minutes; one at a time', async (t) => {
  const d = setUp(t);
  await d.scheduled();
  d.at = time(15, 42);
  d.items.push(mail('ferry'));
  const both = await Promise.all([d.worker.refresh(), d.worker.refresh()]);
  await d.worker.finished();
  assert.deepEqual(both, [{ started: true }, { started: false, why: 'busy' }]);
  d.items.push(mail('museum'));
  d.at += REFRESH_HOLD_MS - 1;
  assert.deepEqual(await d.refresh(), { started: false, why: 'recent', availableAt: time(15, 52) });
  assert.equal(d.worker.read().refresh.availableAt, time(15, 52));
  assert.equal(d.sent.length, 2);
  d.at = time(15, 52);
  assert.deepEqual(await d.refresh(), { started: true });
  assert.equal(d.sent.length, 3);
});

test('a pause of the subscription is not passed, and the writer is never asked to pass it', async (t) => {
  const d = setUp(t);
  await d.scheduled();
  d.at = time(15);
  d.items.push(mail('ferry'));
  d.pause = { reason: 'usage_pause', message: 'Your usage limit is reached.', until: time(17) };
  assert.deepEqual(await d.refresh(), { started: false, why: 'paused', pause: d.pause });
  assert.equal(d.sent.length, 1);
  d.pause = null;
  await d.refresh();
  // `isAsked` would let the request use the part of the plan that a pause keeps (ai/limits.mjs).
  assert.equal(d.options[1].isAsked, false);
});

test('a private account is not in what the writer receives, and the notice goes with the new edition', async (t) => {
  const d = setUp(t);
  await d.scheduled();
  d.items.find(({ id }) => id === 'orchard').private = true;
  d.items.push(mail('secret', { private: true }), mail('closed', { noAi: true }));
  assert.equal(d.worker.read().withdrawn, 'all', 'the one paragraph cited it');
  d.at = time(15);
  assert.deepEqual(await d.refresh(), { started: true });
  assert.deepEqual(d.sent[1].map(({ title }) => title), ['Letter harbour']);
  assert.equal(d.worker.read().withdrawn, undefined);
  // Made private while a refresh is being written: that answer is not kept, and the edition there loses its part.
  d.at = time(16);
  d.items.push(mail('ferry'));
  d.during = () => { d.items.at(-1).private = true; };
  await d.refresh();
  assert.doesNotMatch(JSON.stringify(d.worker.read()), /ferry/);
  assert.equal(d.worker.read().refresh.failure.reason, 'changed');
});

test('when it fails the current edition stays and Refresh can be used again', async (t) => {
  const d = setUp(t);
  const first = await d.scheduled();
  d.at = time(15);
  d.items.push(mail('ferry'));
  d.fails = new Error('No answer');
  await d.refresh();
  const after = d.worker.read();
  assert.deepEqual([after.at, after.paragraphs, after.state], [first.at, first.paragraphs, 'ready']);
  assert.equal(after.refresh.failure.reason, 'writer');
  assert.equal(after.refresh.availableAt, undefined);
  d.fails = null;
  assert.deepEqual(await d.refresh(), { started: true });
  assert.equal(d.worker.read().refresh.failure, undefined);
});

/** An edition with a mail and a news paragraph, and what the writer adds to each. */
function setUpLonger(t) {
  const d = setUp(t);
  const article = { ...mail('museum'), kind: 'reading', forYouPick: true, priority: 'lifted', gist: `The museum plan is ready. ${'It opens the old hall to visitors. '.repeat(30)}` };
  d.items.push(article);
  d.writes = (mailMore, newsMore) => {
    d.more = (rows) => [['mail', mailMore], ['news', newsMore]].map(([section, more]) => ({ section, text: 'Not used.', more,
      items: rows.filter((row) => row.section === section).map((row) => row.n), action: 'none', target: 0 }));
  };
  d.edition = async () => {
    const both = { slot: time(12, 30), at: d.at, cutoff: d.at, paragraphs: [
      { section: 'mail', text: 'The harbour plan is ready.', ids: ['harbour'], about: {} }, { section: 'news', text: 'The museum plan is ready.', ids: ['museum'], about: {} }] };
    await d.scheduled();
    const refs = d.items.map(({ id }) => ({ id, version: d.versionOf(id) }));
    d.write({ ...both, refs, history: [] });
    return d.worker.read();
  };
  d.longer = async (key = time(12, 30)) => { const answer = d.worker.longer(key); await d.worker.longerFinished(); return answer; };
  return d;
}

test('Longer writes the fuller text once, keeps it, and leaves the scheduled request as it was', async (t) => {
  const d = setUpLonger(t);
  await d.edition();
  assert.doesNotMatch(d.requests[0].systemPrompt, /"more"/);
  assert.equal(d.requests[0].schema.properties.sections.items.required.includes('more'), false);
  assert.ok(d.sent[0].every(({ text }) => text.length <= 240));
  assert.equal(longerPrompt.replace('"more":"...",', '').replace(/ For each section also write "more":[\s\S]*?hold nothing further\./, ''), d.requests[0].systemPrompt, 'one sentence and the example, and nothing else');
  d.writes('Both the harbour and the orchard plan are ready.\n\nThe orchard plan is ready.', '');
  assert.deepEqual(await d.longer(), { started: true });
  const [letters, news] = d.worker.read().paragraphs;
  assert.deepEqual([letters.text, letters.more.text], ['The harbour plan is ready.', 'Both the harbour and the orchard plan are ready.\nThe orchard plan is ready.']);
  assert.equal(news.more, undefined);
  assert.equal(d.worker.read().isLongerWritten, true);
  assert.equal(Math.max(...d.sent[1].map(({ text }) => text.length)), 600);
  assert.deepEqual([d.options[1].origin, d.options[1].ledgerAs, d.options[1].isAsked], ['direct-person', 'briefLonger', false]);
  assert.deepEqual(await d.longer(), { started: false, why: 'done' });
  assert.equal(d.sent.length, 2);
  // It cites the orchard, which the paragraph above it does not: private now, so it goes and the paragraph stays.
  d.items.find(({ id }) => id === 'orchard').private = true;
  assert.deepEqual(d.worker.read().paragraphs.map(({ text, more }) => [text, more]), [['The harbour plan is ready.', undefined], ['The museum plan is ready.', undefined]]);
  assert.equal(d.worker.read().withdrawn, 'some');
});

test('Longer sends the stored text of public Feed items, never more of a mail, and fetches nothing', async (t) => {
  const fetched = t.mock.method(globalThis, 'fetch', async () => { throw new Error('No request may be made'); });
  const d = setUpLonger(t);
  const words = 'The old hall reopens to visitors after careful repairs. '.repeat(60);
  Object.assign(d.items.at(-1), { feedUrl: 'https://museum.example/feed', body: 'Short notes.' });
  Object.assign(d.items[0], { body: words, sourceId: 'mail:home', mail: { box: 'inbox', line: 'The harbour plan is ready.' } });
  d.stored = { museum: `See https://museum.example/hall ${words}`, harbour: words };
  await d.edition();
  d.writes('', 'Careful repairs came first.');
  await d.longer();
  const textOf = (n, title) => d.sent[n].find((row) => row.title === title).text;
  assert.equal(textOf(0, 'Letter museum').length, 240);
  assert.equal(textOf(1, 'Letter museum').length, 1500);
  assert.match(textOf(1, 'Letter museum'), /^See\s+The old hall reopens/);
  assert.deepEqual([textOf(0, 'Letter harbour'), textOf(1, 'Letter harbour')], ['The harbour plan is ready.', 'The harbour plan is ready.']);
  assert.equal(d.worker.read().paragraphs[1].more.text, 'Careful repairs came first.', 'checked against the text that was sent');
  assert.equal(fetched.mock.callCount(), 0);
});

test('Longer: at most eight long texts, and a small model gets fewer, from the last one back', async (t) => {
  for (const [isLocal, script] of [[false, 'a'], [true, '語']]) {
    const d = setUpLonger(t);
    d.provider = { isLocal };
    d.items = Array.from({ length: 12 }, (_, n) => ({ ...mail(`story${n}`), kind: ['reading', 'video', 'social'][n % 3], forYouPick: true, priority: 'lifted', feedUrl: 'https://site.example/feed', body: `${'New facts about repairs. '.repeat(3)}${script.repeat(3000)}` }));
    await d.scheduled();
    d.writes('', '');
    await d.longer();
    const cited = d.worker.read().paragraphs.flatMap(({ ids }) => ids);
    const isLong = cited.map((id) => d.sent[1].find(({ title }) => title === `Letter ${id}`).text.length === 1500);
    const count = isLong.filter(Boolean).length;
    assert.deepEqual(isLong, cited.map((_, n) => n < count), 'the first-cited keep theirs');
    if (isLocal) assert.ok(count > 0 && count < 8, `${count} fit`);
    else assert.equal(count, 8);
    assert.ok(estimateTokens(d.requests[1].systemPrompt + JSON.stringify(d.requests[1].schema) + d.requests[1].prompt) <= maxInputTokensOf(d.provider));
  }
});

test('Longer: a private item is not in the request, and a section that fails the check goes without', async (t) => {
  const d = setUpLonger(t);
  await d.edition();
  d.items.find(({ id }) => id === 'orchard').private = true;
  d.writes('Call Beatrix before 17:45.', 'The old hall is for visitors.');
  assert.deepEqual(await d.longer(), { started: true });
  assert.deepEqual(d.sent[1].map(({ title }) => title), ['Letter harbour', 'Letter museum']);
  assert.doesNotMatch(d.requests[1].prompt + d.requests[1].ids, /orchard/);
  assert.deepEqual(d.worker.read().paragraphs.map(({ more }) => more?.text), [undefined, 'The old hall is for visitors.']);
});

test('Longer: a pause or a failure leaves the text there, and only the next press asks again', async (t) => {
  const d = setUpLonger(t);
  const before = await d.edition();
  d.pause = { reason: 'usage_pause', message: 'Your usage limit is reached.', until: time(17) };
  assert.deepEqual(await d.longer(), { started: false, why: 'paused' });
  assert.equal(d.sent.length, 1);
  assert.deepEqual(d.worker.read().paragraphs, before.paragraphs);
  assert.equal(d.worker.read().longer.pause.reason, 'usage_pause');
  d.pause = null;
  d.fails = new Error('No answer');
  await d.longer();
  d.worker.wake();
  await d.worker.finished();
  assert.equal(d.sent.length, 2, 'no retry by itself');
  assert.deepEqual([d.worker.read().longer.reason, d.worker.read().paragraphs], ['writer', before.paragraphs]);
});

test('only the person’s page can ask', async () => {
  const settings = { read: async () => null, write: async () => {} };
  const running = await createBriefModule().start(/** @type {any} */ ({ now: Date.now, settings, onWarning() {}, canWriteEdition: () => false, listView: async () => [],
    store: { touch() {}, getRevision: () => 1, listItems: () => [], events: { on() {}, off() {} } }, doors: { person: { name: 'person', getItem: () => null }, agents: { name: 'agents', getItem: () => null } } }));
  await running.stop();
  for (const name of ['refresh', 'longer']) {
    const route = running.routes.find(({ path }) => path === `/api/brief/edition/${name}`);
    assert.deepEqual([route.door, route.onlyPage], ['person', true]);
  }
});

test('the page: Refresh, what it says, everything under Longer, and the notice in full', async () => {
  const at = Date.now() - 60_000;
  const base = { avatarInitials: 'SO', avatarTone: 'teal', status: 'active', priority: 'normal', chips: [], extra: {}, author: 'Someone', sourceLabel: 'Site', body: 'Text',
    gist: '', timestampLabel: 'Now', saved: false, pinned: false, read: false, sortOrder: 0 };
  const items = [{ ...base, id: 'a', kind: 'reading', title: 'Marsh Archive' }, { ...base, id: 'b', kind: 'event', title: 'Choir practice', extra: { startsAt: at, endsAt: at + 7_200_000 } }];
  const edition = { state: 'ready', slot: at, at, timed: true, writer: 'Stand-in', slots: [], history: [], refresh: {},
    paragraphs: [{ section: 'day', text: 'Choir practice is under way.', ids: ['b'] }, { section: 'news', text: 'Marsh Archive opens. It holds old maps.', ids: ['a'] }] };
  let answer = { ok: true, started: false, why: 'nothing', since: new Date(2026, 11, 18, 12, 30).getTime() };
  const asked = [];
  let revision = 0;
  const fetchFn = async (path) => {
    if (path !== SERVER_API.items) asked.push(path);
    return new Response(JSON.stringify(path !== SERVER_API.items ? answer : { format: 'counterphase-server-snapshot-1', revision: `r${revision += 1}`, greeting: 'Good morning', briefDateLabel: 'Friday', atAGlance: 'Plain.', refreshing: false, checks: [], needs: [], items,
      modules: { brief: { edition }, ai: { state: 'ready', mode: 'background', label: 'AI', message: '', frontPage: { id: 'p', preparing: false, top: ['a'], more: [], newCount: 0 } } } }));
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const html = () => renderBoardBrief(store.getState());
  assert.match(html(), /class="bl-refresh" data-action="brief-refresh" title="Write a new edition now/);
  assert.doesNotMatch(html(), /class="bl-again"|under way/);
  assert.equal(rowFor('R', store.getState())?.id, 'refreshBrief', '⇧R');
  const longerAsked = () => asked.filter((path) => path === '/api/brief/edition/longer').length;
  boardActions['brief-longer']({ store, event: { isTrusted: false } });
  assert.equal(longerAsked(), 0, 'a press that is not the person’s own asks no AI');
  store.toggleBriefLonger();
  const pressed = store.toggleBriefLonger({ mayWrite: true });
  assert.match(html(), /old maps[\s\S]*Writing more…/);
  await pressed;
  assert.equal(longerAsked(), 1);
  edition.isLongerWritten = true;
  edition.paragraphs[1].more = { text: 'Marsh Archive is open to all.\nThe maps are old.', ids: ['a'], about: {} };
  await store.syncServer();
  // Each paragraph ends with its own More and less buttons.
  assert.match(html(), /is open to all\.<span class="bfb is-end" role="group"(?:(?!<\/p>)[\s\S])*<\/span><\/p><p>The maps are old/);
  await store.toggleBriefLonger();
  await store.toggleBriefLonger({ mayWrite: true });
  assert.equal(longerAsked(), 1, 'written already');
  assert.match(html(), /under way[\s\S]*It holds old maps[\s\S]*class="bl-again"/);
  await store.refreshBriefEdition();
  assert.equal(asked.filter((path) => path === '/api/brief/edition/refresh').length, 1);
  assert.match(html(), /class="bl-note" role="status"><span>Nothing new since 12:30\.</);
  const shown = async (more) => {
    Object.assign(edition, more);
    await store.syncServer();
    return html();
  };
  assert.match(await shown({ refresh: { writing: true } }), /Writing a new edition…[\s\S]*Marsh Archive/);
  assert.match(await shown({ refresh: { availableAt: Date.now() + 300_000 } }), /title="You can refresh again at \d\d:\d\d\." aria-disabled="true"/);
  await store.refreshBriefEdition();
  assert.equal(asked.filter((path) => path === '/api/brief/edition/refresh').length, 1, 'held: the server is not asked');
  assert.match(await shown({ withdrawn: 'some', refresh: {} }), /<\/div>\s*<p class="bl-under" role="status"><span[^>]*>Part of this edition was removed/);
});
