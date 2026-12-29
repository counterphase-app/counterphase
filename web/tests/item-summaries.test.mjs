import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createItemSummaries } from '../server/modules/ai/item-summaries.mjs';
import { reviewLimitFor } from '../server/modules/ai/experience.mjs';
import { normalizeUsageLevel } from '../server/modules/ai/usage-level.mjs';
import { readSaved } from '../server/modules/ai/saved.mjs';
import { readOverview } from '../server/modules/ai/overview.mjs';
import { estimateTokens } from '../server/modules/ai/pack.mjs';

const now = Date.UTC(2026, 11, 20, 12);
const source = 'The regional archive will lend you two recordings. Copies take nine working days and must be requested by Friday.';
const line = 'You can borrow two recordings from the archive. Copies take nine working days.';
const points = ['Two recordings are available to borrow.', 'Copies take nine working days.', 'Requests must arrive by Friday.'];
// A longer summary adds facts the card line does not give.
const deeper = 'The archive lends two recordings, but copies must be requested by Friday and take nine working days.';
const response = ({ items, detail }) => ({ items: items.map(({ n }) => ({ n, overview: line, ...(detail ? { summary: deeper, points } : {}) })) });

function harness({ count = 1, answer = response, mode = 'background', isIdle = () => true, listed = true } = {}) {
  const items = new Map(Array.from({ length: count }, (_, n) => {
    const item = { id: `sample-${n}`, kind: 'reading', title: `Regional bulletin ${n}`, excerpt: source, publishedAt: now - n * 1000 };
    return [item.id, item];
  }));
  const privateIds = new Set();
  const privateSources = new Set();
  const articles = new Map();
  const person = { name: 'person', getItem: id => items.get(id) };
  const agents = { name: 'agents', getItem: id => privateIds.has(id) ? null : items.get(id),
    listAll: () => new Map([...items].map(([id, item]) => [id, { id, kind: item.kind, at: item.publishedAt, isHere: true }])) };
  const sent = [];
  const ai = { supported: true, account: 'claude', key: 'one-model' };
  const data = {
    mode, itemSummaries: Object.create(null), experienceLimit: 0, experienceLimitChosen: false, usageLevel: normalizeUsageLevel({ preset: 'high' }),
    results: Object.fromEntries([...items.keys()].map((id, index) => [id, { lean: true, state: 'ok', score: listed && index < 12 ? 50 : 20 }])),
    ...(listed ? { page: { top: [...items.keys()].slice(0, 12), more: [] } } : {}),
  };
  const sort = { busy: false, mail: 0 };
  let time = now;
  let paused = null;
  const desk = {
    data, config: { ai }, now: () => time, isIdle, items: agents, abort: new AbortController(),
    articleText: item => articles.get(item.id), mailSummaryRank: () => 96, saved: { saveSoon() {} },
    calls: { isSent: () => sort.busy }, mailSortingJob: () => ({ pending: sort.mail }), briefBusy: () => false,
    store: { touch() {}, privacy: { isPrivate: id => privateIds.has(id), isSourceOpen: id => !privateSources.has(id) } },
    limits: { provider: () => ai, pauseOf: () => paused },
    async send(job, provider, request) {
      assert.equal(job, JSON.parse(request.prompt).detail ? 'itemLonger' : 'itemSummary');
      assert.equal(provider, ai);
      if (!request.canDispatch()) throw Object.assign(new Error('Withdrawn'), { kind: 'withdrawn' });
      const input = JSON.parse(request.prompt);
      sent.push({ ...input, inputTokens: estimateTokens(request.prompt + request.systemPrompt + JSON.stringify(request.schema || {})), request });
      const result = await answer(input, sent.length);
      return { text: typeof result === 'string' ? result : JSON.stringify(result) };
    },
  };
  const summaries = createItemSummaries(desk);
  const request = (id, detail = false, retry = false) => summaries.request({ id, detail, retry, door: person, viewer: 'test-viewer' });
  const read = (id, door = person) => summaries.decorate([items.get(id)], door)[0];
  return { data, desk, items, articles, sent, privateIds, privateSources, summaries, request, read, sort, agents, setTime: value => { time = value; }, setPause: value => { paused = value; } };
}

test('ranked rows shown first are summarised before lower rows, including backfill and story copies', async () => {
  const h = harness({ count: 40, listed: false });
  const priority = Array.from({ length: 12 }, (_, n) => `sample-${n + 24}`);
  h.items.get(priority[0]).extra = { intakeBackfill: true };
  h.agents.storyLead = id => id === priority[1] ? 'sample-1' : id;
  h.sort.busy = true;
  h.summaries.reportView({ viewer: 'test-viewer', priority, ids: ['sample-0', 'sample-1'], nearby: ['sample-2'], idle: false });
  await h.summaries.finished();
  assert.deepEqual(h.sent[0]?.request.ids, priority);
  assert.ok(priority.every(id => h.read(id).overview === line));
  assert.equal(h.read('sample-0').overview, undefined);
});

test('a large idle library leaves low-ranked items for an open', async () => {
  const h = harness({ count: 700, listed: false });
  h.data.results['sample-9'].score = 80;
  h.items.get('sample-1').publishedAt -= 3 * 86_400_000;
  // While sorting is busy only what it already rated for the top is summarised, at most once per 20 s.
  h.sort.busy = true;
  await h.summaries.wake();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].items.map(({ title }) => title), ['Regional bulletin 9']);
  await h.summaries.wake();
  assert.equal(h.sent.length, 1, 'nothing else waits on top, and the pace holds');
  h.sort.busy = false;
  for (let n = 0; n < 30; n += 1) await h.summaries.wake();
  assert.equal(h.sent.length, 1);
  assert.equal(Object.keys(h.data.itemSummaries).length, 1);
  assert.equal(h.data.results['sample-9'].score, 80);
  assert.equal(h.read('sample-400').overview, undefined);
  h.request('sample-400');
  await h.summaries.finished();
  assert.equal(h.read('sample-400').overview, line);
  assert.equal(h.read('sample-400', h.agents).overview, undefined);
});

test('opening an item prioritises it and Summarise writes a fuller summary on demand while sorting is busy', async () => {
  const h = harness({ count: 40 });
  // The opened item is written at once, before background work and without waiting for Mail sorting.
  h.sort.mail = 1;
  assert.equal(h.request('sample-35').state, 'waiting');
  await h.summaries.finished();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].items.length, 1);
  assert.equal(h.sent[0].items[0].title, 'Regional bulletin 35');
  h.sort.mail = 0;
  assert.equal(h.read('sample-35').overview, line);
  h.sort.busy = true;
  assert.equal(h.request('sample-39', true).state, 'waiting');
  await h.summaries.finished();
  assert.equal(h.sent[1].request.origin, 'direct-person');
  assert.equal(h.sent[1].items[0].title, 'Regional bulletin 39');
  assert.deepEqual(h.read('sample-39').contextSummary, { text: deeper, points });
});

test('the article-stored event rewrites an excerpt summary from the whole article and it survives cache eviction', async () => {
  const h = harness({ answer: ({ items }) => ({ items: items.map(({ n, text }) => ({
    n, overview: text.includes('balcony') ? 'You can now visit the balcony during afternoon rehearsals.' : line,
  })) }) });
  await h.summaries.wake();
  assert.equal(h.read('sample-0').overview, line);
  const whole = `${source}\n\nThe balcony now opens to visitors during afternoon rehearsals.`;
  h.articles.set('sample-0', whole);
  h.summaries.articleStored({ id: 'sample-0' });
  await h.summaries.finished();
  assert.equal(h.sent[1].items[0].text, whole);
  assert.match(h.read('sample-0').overview, /balcony/);
  h.articles.clear();
  await h.summaries.wake();
  assert.equal(h.sent.length, 2);
  assert.match(h.read('sample-0').overview, /balcony/);
});

test('article arrival refreshes takeaways when the person already asked for a detailed summary', async () => {
  const later = 'You can attend the workshop in the newly restored observatory.';
  const h = harness({ answer: input => {
    const answer = response(input);
    if (input.items[0].text.includes(later)) {
      const row = answer.items[0];
      row.overview = later;
      row.summary = `${later.slice(0, -1)}, and copies of the two recordings must be requested by Friday.`;
      row.points[2] = 'The workshop meets in the observatory.';
    }
    return answer;
  } });
  assert.equal(h.request('sample-0', true).state, 'waiting');
  await h.summaries.finished();
  assert.equal(h.request('sample-0', true).state, 'done');
  h.articles.set('sample-0', `${source} ${later}`);
  h.summaries.articleStored({ id: 'sample-0' });
  await h.summaries.finished();
  assert.match(h.read('sample-0').contextSummary.text, /observatory/);
  assert.equal(h.read('sample-0').contextSummary.points[2], 'The workshop meets in the observatory.');
});

test('Longer: a model without the schema names the fields from the prompt, and "takeaways" for "points" is still shown', async () => {
  // Test 6 fault: Claude Code sees no schema; Sonnet answered "takeaways" and every Longer was thrown away.
  const h = harness({ count: 2, answer: ({ items, detail }) => ({ items: items.map(({ n }) => ({ n, overview: line, ...(detail ? { summary: deeper, takeaways: points } : {}) })) }) });
  assert.equal(h.request('sample-1', true).state, 'waiting');
  await h.summaries.finished();
  assert.match(h.sent[0].request.systemPrompt, /"paragraphs": an array of one or two short paragraphs/);
  assert.match(h.sent[0].request.systemPrompt, /"points": an array of up to 5 distinct takeaways/);
  assert.equal(h.sent.length, 1, 'one request, not a retry');
  assert.deepEqual(h.read('sample-1').contextSummary, { text: deeper, points });
});

test('Longer keeps the card line and is shown when it adds facts to that line, even if its own new line says the same', async () => {
  // Test 6 (real run): a thin newsletter's longer summary repeated the model's new overview, so it was refused twice.
  const shortLine = 'You can borrow two recordings from the archive.';
  const h = harness({ count: 1, answer: ({ items, detail }) => ({ items: items.map(({ n }) => ({ n,
    overview: detail ? 'You can borrow two recordings; copies take nine working days and requests close Friday.' : shortLine,
    ...(detail ? { summary: deeper, points } : {}) })) }) });
  h.request('sample-0');
  await h.summaries.finished();
  assert.equal(h.read('sample-0').overview, shortLine);
  h.request('sample-0', true);
  await h.summaries.finished();
  assert.equal(h.sent.length, 2, 'one request for Longer');
  assert.equal(h.read('sample-0').overview, shortLine, 'the card line stays');
  assert.deepEqual(h.read('sample-0').contextSummary, { text: deeper, points });
});

test('providers without an output schema can return summary rows directly', async () => {
  const h = harness({ count: 3, answer: ({ items }) => items.map(({ n }) => ({
    n, overview: n === 2 ? 'Regional bulletin 1' : line,
  })) });
  await h.summaries.wake();
  assert.match(h.sent[0].request.systemPrompt, /JSON object with an "items" array/);
  assert.deepEqual(Object.keys(h.data.itemSummaries), ['sample-0', 'sample-2']);
  assert.equal(h.read('sample-0').overview, line);
  assert.equal(h.read('sample-1').overview, undefined);
});

test('bad summary rows are retried without rewriting valid neighbours', async () => {
  const invalid = ['Regional bulletin 0', `${line} archive.example`, line.repeat(4)];
  for (const overview of invalid) assert.equal(readOverview(overview, 'Regional bulletin 0', `${source} archive.example`), '');
  const h = harness({ count: 4, answer: (batch, attempt) => ({ items: batch.items.map(({ n }) => ({
    n, overview: attempt === 1 ? invalid[n - 1] || line : line,
  })) }) });
  await h.summaries.wake();
  assert.equal(Object.keys(h.data.itemSummaries).length, 1);
  await h.summaries.wake();
  assert.equal(h.sent[1].items.length, 3);
  assert.equal(Object.keys(h.data.itemSummaries).length, 4);
});

test('only shared mail sends its new body text, with the 1,800-character limit applied after stripping', async () => {
  const h = harness({ count: 3 });
  for (const item of h.items.values()) Object.assign(item, { kind: 'mail', sourceId: 'shared' });
  h.items.get('sample-0').body = `${source}\n>${'Old quoted words '.repeat(160)}\nThe balcony has a second entrance.\n-- \nSIGNATURE FIXTURE`;
  h.items.get('sample-1').sourceId = 'private account';
  h.privateSources.add('private account');
  h.privateIds.add('sample-2');
  await h.summaries.wake();
  assert.equal(h.sent[0].items.length, 1);
  assert.match(h.sent[0].items[0].text, /second entrance/);
  assert.doesNotMatch(h.sent[0].items[0].text, /quoted words|SIGNATURE/);
  assert.equal(h.request('sample-1', true).state, 'private');
  assert.equal(h.request('sample-2', true).state, 'private');
  h.items.get('sample-0').body = `${source}\n${'New paragraph for the fixture. '.repeat(90)}`;
  await h.summaries.wake();
  assert.ok(h.sent[1].items[0].text.length <= 1800);
});

test('a summary paused or switched off reports its state without dispatching', async () => {
  const h = harness({ mode: 'off' });
  assert.equal(h.request('sample-0', true).state, 'off');
  h.data.mode = 'background';
  h.setPause({ reason: 'auth' });
  assert.deepEqual(h.request('sample-0', true), { state: 'paused', message: 'Summaries are paused until Claude is signed in again.' });
  h.setPause(null);
  await h.summaries.wake();
  assert.equal(h.sent.length, 1);
});

test('summary failure pauses its own queue without touching the sorting pause', async () => {
  const h = harness({ answer: () => { throw Object.assign(new Error('Too many requests'), { kind: 'limit' }); } });
  await h.summaries.wake();
  assert.equal(h.request('sample-0', true).state, 'paused');
  assert.equal(h.desk.limits.pauseOf('read'), null);
  await h.summaries.wake();
  assert.equal(h.sent.length, 1);
  h.setTime(now + 61_000);
  await h.summaries.wake();
  assert.equal(h.sent.length, 2);
});

test('the legacy default review limit follows the usage level and an explicit 24 is honoured', async t => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { tempDir } = await import('./server-ai-helpers.mjs');
  const dataDir = await tempDir(t);
  await fs.mkdir(path.join(dataDir, 'modules'));
  await fs.writeFile(path.join(dataDir, 'modules', 'start.json'), JSON.stringify({ setup: { hasBegun: true, experienceLimit: 24 } }));
  const read = async (experienceLimitChosen, extra = {}) => (await readSaved({
    dataDir,
    now: () => now, store: { readRecords: () => ({}) },
    settings: { read: () => ({ format: 'counterphase-ai-1', experienceLimit: 24, experienceLimitChosen, usageLevel: normalizeUsageLevel({ preset: 'high' }), ...extra }) },
  })).data;
  assert.equal(reviewLimitFor({ data: await read(undefined), config: {} }, {}), 144);
  assert.equal(reviewLimitFor({ data: await read(true), config: {} }, {}), 144);
  assert.equal(reviewLimitFor({ data: await read(true, { experienceLimitResolved: true }), config: {} }, {}), 24);
});

test('a single cloud sorter finishes its lean first run and low-tier summaries wait until visible', async t => {
  const { setUp, OPENAI, FEED, until } = await import('./server-ai-helpers.mjs');
  const { LEAN_SYSTEM_PROMPT } = await import('../server/modules/ai/prompt.mjs');
  let leanCalls = 0;
  let summaryCalls = 0;
  const setup = await setUp(t, { config: { ai: OPENAI },
    options: { summaryTickMs: 25, isIdle: () => true },
    replies: { openai: ({ systemPrompt, prompt }) => {
      const input = JSON.parse(prompt);
      if (systemPrompt === LEAN_SYSTEM_PROMPT) leanCalls += 1;
      if (systemPrompt.startsWith('Write summaries for the reader')) {
        summaryCalls += 1;
        return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, overview: 'Something happened last week in a town by the sea.' })) }) };
      }
      return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, importance: 18 })) }) };
    } },
  });
  await setup.credentials.set('openai', 'stub-tokens-only');
  const app = await setup.start();
  await app.add(...Array.from({ length: 26 }, (_, n) => n + 1));
  const items = () => app.decorate(setup.store.listItems([FEED]), app.doors.person);
  try {
    await until(() => items().length === 26 && items().every(item => item.sortState === 'model'), 'the 26 recent Feed decisions');
  } catch (error) {
    t.diagnostic(JSON.stringify({ leanCalls, summaryCalls, counts: app.status(app.doors.person).sortingJobs, seen: items().length }));
    throw error;
  }
  assert.ok(leanCalls >= 1);
  assert.equal(summaryCalls, 0);
  const [show] = items();
  await app.call('POST /api/ai/visible-summaries', { viewer: 'test-reader', ids: [show.id], idle: false });
  await until(() => items().find(({ id }) => id === show.id)?.overview, 'the visible low-tier summary');
  assert.equal(summaryCalls, 1);
  assert.equal(items().filter(({ overview }) => overview).length, 1);
});

test('the actual Mail review sends cleaned body text only from open accounts and non-private items', async t => {
  const { aiStandIn, startMailPage } = await import('./mail-page-helpers.mjs');
  const title = 'Lending arrangements';
  const privateTitle = 'Fictional private mail';
  const reviews = [];
  const home = [
    { from: 'Ruben Alder <ruben@alder.example>', subject: title, ago: 0.1,
      text: `Ruben can lend you two recordings.\nCopies take nine working days.\n>${'Quoted fixture '.repeat(150)}\nAsk the archive about the balcony before Friday.\n-- \nSIGNATURE FIXTURE` },
    { from: 'Ruben Alder <ruben@alder.example>', subject: privateTitle, ago: 0.2,
      text: 'Private item fixture marker. The board has a confidential announcement.' },
  ];
  const app = await startMailPage({ home, hasAgent: false, modules: [aiStandIn(({ systemPrompt, prompt }) => {
    const input = JSON.parse(prompt);
    if (systemPrompt.startsWith('Review which items')) reviews.push(...input.items);
    return { text: JSON.stringify({ items: (input.mails || []).map(({ n }) => ({ n, lane: 'matters', group: 'reply', rank: 82, line: 'Ruben can lend you two recordings.' })) }) };
  })] });
  t.after(() => app.close());
  const items = async () => (await app.call('items')).items;
  const privateItem = await app.until(async () => (await items()).find(item => item.title === privateTitle));
  const closedAccountItem = await app.until(async () => (await items()).find(item => item.title === 'Agenda for Thursday'));
  await app.call('choices/private', { id: privateItem.id, private: true });
  const { accounts } = await app.call('mail/accounts');
  await app.call('choices/account', { account: accounts.find(({ label }) => label === 'Home').id, ai: 'agent' });
  const open = await app.until(async () => (await items()).find(item => item.title === title && item.mail?.sortState === 'model'));
  assert.equal((await app.call('mail/asks', { id: privateItem.id })).state, 'none');
  assert.equal((await app.call('mail/asks', { id: closedAccountItem.id })).state, 'none');
  assert.equal((await app.call('mail/asks', { id: open.id })).state, 'working');
  const review = await app.until(() => reviews.find(row => row.title === title));
  assert.match(review.text, /Ask the archive about the balcony before Friday/);
  assert.doesNotMatch(review.text, /Quoted fixture|SIGNATURE FIXTURE/);
  assert.ok(review.text.length <= 1800);
  for (const id of [privateItem.id, closedAccountItem.id]) {
    assert.equal((await app.call('ai/summary', { id, viewer: 'summary-test', itemSummary: true, detail: true })).state, 'private');
  }
  assert.deepEqual(reviews.map(row => row.title), [title]);
});

test('the live server replaces the excerpt summary after the reader caches a new detail at the end of an article', async t => {
  const { startAsk, ARTICLES } = await import('./ask-helpers.mjs');
  const item = ARTICLES[0];
  const before = 'Volunteers and evening openings brought small museums 14 per cent more visitors.';
  const after = 'You can book an evening tour of the newly restored observatory.';
  const sent = [];
  const app = await startAsk(t, { articles: [item], letters: [], withOffice: false, ai: {
    summaryTickMs: 60_000, isIdle: () => true,
    async askClaude({ systemPrompt, prompt }) {
      const input = JSON.parse(prompt);
      if (systemPrompt.startsWith('Write summaries for the reader')) {
        sent.push(...input.items.map(({ text }) => text));
        return { text: JSON.stringify({ items: input.items.map(({ n, text }) => ({
          n, overview: text.includes('newly restored observatory') ? after : before,
        })) }) };
      }
      return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 18 })) }) };
    },
  } });
  await app.call('ai/settings', { mode: 'open' });
  const id = await app.idOf(item.title);
  const ask = () => app.call('ai/summary', { id, viewer: 'summary-test', itemSummary: true });
  const read = async () => (await app.items()).find(one => one.id === id)?.overview;
  await app.until(async () => {
    await ask();
    return (await read()) === before;
  });
  await app.call('ai/settings', { mode: 'background' });
  await app.until(async () => (await app.items()).find(one => one.id === id)?.sortState === 'model');
  app.internet.pages[item.link] = { headers: { 'content-type': 'text/html' }, body: `<article><h1>${item.title}</h1>
    <p>${item.text} The researchers began the interviews in January and spoke to curators and visitors from towns across the region.</p>
    <p>They published a follow-up explaining how voluntary staff and quieter galleries helped to make the visits easier for families, and how the organisers could learn from the results.</p>
    <ul><li>You can book an evening tour of the newly restored observatory.</li></ul></article>` };
  assert.equal((await app.call(`reading/article?id=${id}`)).state, 'ready');
  await app.until(async () => (await read()) === after);
  assert.ok(sent.some(text => text.includes(item.text) && text.includes(after)));
});

test('a long article is read to the end, resuming after a summary pause without repeating completed sections', async () => {
  const sectionCalls = [];
  const h = harness({ answer: input => {
    if (typeof input === 'string') {
      const index = sectionCalls.length;
      sectionCalls.push(input);
      if (index === 1) throw Object.assign(new Error('Too many requests'), { kind: 'limit' });
      return input.includes('newly restored observatory') ? 'You can visit the newly restored observatory.' : source;
    }
    assert.ok(input.items[0].text.includes('newly restored observatory'));
    return { items: [{ n: 1, overview: 'You can visit the newly restored observatory.' }] };
  } });
  h.articles.set('sample-0', `The station has a blue front door. ${source.repeat(440)} You can visit the newly restored observatory.`);
  await h.summaries.wake();
  assert.equal(h.read('sample-0').overview, undefined);
  h.setTime(now + 61_000);
  await h.summaries.wake();
  assert.notEqual(sectionCalls[0], sectionCalls[1]);
  assert.equal(sectionCalls[1], sectionCalls[2], 'only the interrupted section is retried');
  assert.match(sectionCalls.at(-1), /newly restored observatory/);
  assert.match(h.read('sample-0').overview, /newly restored observatory/);
});

test('a mail summary refreshes after the reader supplies previously unavailable text', async () => {
  const newer = 'You can collect the copies from the balcony entrance after rehearsal.';
  const h = harness({ answer: ({ items }) => ({ items: items.map(({ n, text }) => ({
    n, overview: text.includes(newer) ? newer : line,
  })) }) });
  Object.assign(h.items.get('sample-0'), { kind: 'mail', body: source, sourceId: 'shared' });
  await h.summaries.wake();
  assert.equal(h.read('sample-0').overview, line);
  h.desk.mailSummaryBody = () => `${source} ${newer}`;
  await h.summaries.wake();
  assert.equal(h.read('sample-0').overview, newer);
  h.desk.mailSummaryBody = () => undefined;
  assert.equal(h.read('sample-0').overview, newer);
  h.privateSources.add('shared');
  assert.equal(h.read('sample-0').overview, undefined);
});

test('retrying Intelligence makes set-aside takeaways eligible again', async () => {
  const h = harness({ answer: (batch, attempt) => attempt < 3 ? { items: [] } : response(batch) });
  assert.equal(h.request('sample-0', true).state, 'waiting');
  await h.summaries.finished();
  await h.summaries.wake();
  assert.equal(h.request('sample-0', true).state, 'failed');
  await h.summaries.retry();
  assert.equal(h.sent.length, 3);
  assert.equal(h.read('sample-0').contextSummary.text, deeper);
});

test('after two rejected replies, retain the better supported detail and never store the source as a generated line', async () => {
  const title = 'The old ferry path is open again';
  const h = harness({ count: 4, answer: ({ items }, attempt) => ({ items: items.map(({ n, title }) => ({
    n, overview: n === 1 && attempt === 1 ? title + ' since Monday.' : title,
  })) }) });
  const [first, thin, headline, discussion] = h.items.values();
  Object.assign(first, { title, excerpt: 'The old ferry path is open again since Monday. Volunteers fitted a ramp.' });
  Object.assign(thin, { title: 'Town hall meeting', body: 'Town hall meeting', excerpt: '8 pm' });
  Object.assign(headline, { title: 'Headline only!', body: 'Headline only.', excerpt: 'HEADLINE ONLY' });
  Object.assign(discussion, { title: 'Forum story', body: 'Article URL: https://site.example/article\n\nComments URL: https://site.example/forum\n\nPoints: 16\n\n# Comments: 1', excerpt: 'Comments' });
  function coverage() {
    return h.summaries.coverage([...h.items.keys()].map(id => ({ ...h.read(id), status: 'active' }))).feed;
  }
  assert.deepEqual(coverage(), { covered: 0, visible: 4, nothing: 2, pending: 2, failed: 0 });
  assert.deepEqual(h.request(headline.id), { state: 'none' });
  await h.summaries.wake();
  await h.summaries.wake();
  assert.deepEqual(h.sent.map(({ items }) => items.length), [2, 2]);
  assert.equal(h.read(first.id).overview, title + ' since Monday.');
  // The short description stays the extract the card already shows; it is not stored as written by the model.
  assert.equal(h.read(thin.id).overview, undefined);
  assert.equal(h.read(headline.id).overview, undefined);
  assert.deepEqual(coverage(), { covered: 1, visible: 4, nothing: 2, pending: 0, failed: 1 });
});

test('the Brief and top items lead the visible rows and an unseen item waits for an open', async () => {
  const h = harness({ count: 8, isIdle: () => false, listed: false });
  h.data.page = { top: ['sample-3'], more: [] };
  h.data.results['sample-3'].score = 60;
  h.data.results['sample-4'].score = 70;
  h.summaries.reportView({ viewer: 'test-reader', ids: ['sample-6', 'sample-2'], idle: false });
  await h.summaries.finished();
  assert.deepEqual(h.sent.flatMap(({ items }) => items.map(({ title }) => title)), [
    'Regional bulletin 3', 'Regional bulletin 4', 'Regional bulletin 6', 'Regional bulletin 2',
  ]);
  await h.summaries.wake();
  assert.equal(h.read('sample-7').overview, undefined);
  assert.equal(h.request('sample-7').state, 'waiting');
  await h.summaries.finished();
  assert.equal(h.read('sample-7').overview, line);
});

test('the idle queue covers nearby and visible rows while leaving other items for an open', async () => {
  let idle = false;
  const h = harness({ count: 5, isIdle: () => idle, listed: false });
  h.items.get('sample-0').extra = { intakeBackfill: true };
  h.summaries.reportView({ viewer: 'test-reader', ids: ['sample-3'], nearby: ['sample-2', 'sample-4'], idle: true });
  await h.summaries.finished();
  assert.equal(Object.keys(h.data.itemSummaries).length, 3);
  idle = true;
  await h.summaries.wake();
  assert.equal(h.read('sample-0').overview, undefined);
  assert.equal(h.read('sample-1').overview, undefined);
  assert.equal(h.request('sample-0').state, 'waiting');
  await h.summaries.finished();
  assert.equal(h.read('sample-0').overview, line);
});
