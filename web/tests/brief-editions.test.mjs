import test from 'node:test';
import assert from 'node:assert/strict';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createEditions, editionSlot, readEdition } from '../server/modules/brief/editions.mjs';

const time = (h,m=0) => +new Date(2026,11,18,h,m);
test('local edition boundaries include yesterday evening before breakfast', () => {
  for (const [at, slot] of [[time(6,59),time(-6)], [time(7),time(7)], [time(12,29),time(7)], [time(12,30),time(12,30)], [time(18),time(18)]]) assert.equal(editionSlot(at),slot);
});

function fixture(t) {
  const items = ['event','mail','reading','podcast','social','secret','teaser'].map(id => ({
    id, kind: id, status: 'active', title: id, gist: 'Evidence for ' + id, extra: {},
  }));
  items[0].extra.startsAt = time(19);
  Object.assign(items[5], { kind: 'reading', private: true });
  Object.assign(items[6], { kind: 'reading', gist: '' });
  const d = { at: time(7), calls: [], saved: {}, items, enabled: true };
  const ctx = {
    now: () => d.at, store: { touch() {} }, canWriteEdition: () => d.enabled,
    doors: { agents: { getItem: id => items.find(i => i.id === id) } },
    editionPaused: () => d.blocked,
    editionBlocker: () => d.blocker,
    localEdition: () => d.local,
    hasPreparedTranscript: () => d.prepared,
    listView: async () => items,
    askAi: async (job, request, opts) => {
      if (typeof request === 'function') request = request({ isLocal: d.local });
      assert.equal(job, 'brief');
      assert.equal(opts.origin, 'automatic');
      const rows = JSON.parse(request.prompt).items;
      d.calls.push(rows);
      (d.ledger ||= []).push(opts.ledgerAs);
      d.schema = request.schema;
      assert.equal(request.canDispatch(),true);
      request.onDispatch();
      d.change?.();
      return { text: JSON.stringify({ sections: [...new Set(rows.map(row => row.section))].map(section => ({
        ...(d.propose?.(section,rows) || {}),
        section, text: rows.find(row => row.section === section).text,
        items: rows.filter(row => row.section === section).map(row => row.n),
      })) }) };
    },
  };
  d.start = () => {
    const worker = createEditions(ctx,d.saved,async () => {});
    t.after(() => worker.stop());
    d.worker = worker;
  };
  d.start();
  d.run = async () => { d.worker.wake(); d.worker.wake(); await d.worker.finished(); return d.worker.read(); };
  return d;
}

test('one metered request per edition, seen flags, no private or headline-only evidence', async t => {
  const d = fixture(t);
  assert.deepEqual((await d.run()).paragraphs.map(p => p.section), ['day','mail','news','media','social']);
  await d.run();
  assert.equal(d.calls.length,1);
  assert.doesNotMatch(JSON.stringify(d.calls), /secret|teaser/);
  d.at = time(12,30);
  d.items[2].title = 'Revised';
  await d.run();
  assert.deepEqual(d.calls[1].filter(row => !row.seen).map(row => row.title), ['Revised']);
  d.at = time(18);
  await d.run();
  assert.equal(d.calls.length,3);
  // Made private: its paragraph is removed at once, the rest stays, and the Brief says why (Test 8.1, tester run 7).
  d.items[2].private = true;
  assert.deepEqual(d.worker.read().paragraphs.map(p => p.section), ['day','mail','media','social']);
  assert.equal(d.worker.read().withdrawn, 'some');
  assert.doesNotMatch(JSON.stringify(d.worker.read()), /Evidence for reading/);
  assert.equal(d.calls.length,3, 'no request to remove it');
});

test('revocation in flight discards entire response, disabled AI sends nothing', async t => {
  const d = fixture(t);
  d.change = () => { d.items[1].noAi = true; };
  assert.deepEqual((await d.run()).paragraphs,[]);
  d.enabled = false;
  d.at = time(18);
  assert.equal((await d.run()).state,'off');
  assert.equal(d.calls.length,1);
});

test('restart remembers fingerprints without storing prose', async t => {
  const d = fixture(t);
  await d.run();
  assert.doesNotMatch(JSON.stringify(d.saved), /Evidence/);
  await d.worker.stop();
  d.start();
  assert.equal((await d.run()).state,'ready');
  assert.ok(d.calls[1].every(row => row.seen));
});

test('unknown citations, URLs and cross-section references fail closed', () => {
  for (const [section,n,text] of [['news',2,'Test'],['mail',1,'Test'],['news',1,'https://example.test']]) {
    assert.throws(() => readEdition(JSON.stringify({sections:[{section,items:[n],text}]}),[{id:'1',entry:{section:'news'}}]));
  }
});

import { openReaders } from './server-readers-helpers.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { FEED, CLAUDE, ok, entry, good } from './server-ai-helpers.mjs';

test('worker writes through configured Intelligence and serves only the person', async t => {
  let calls = 0;
  // On the first day the first edition waits for sorting, so sorting answers too.
  const ai = createAiModule({ askClaude: async request => {
    if (!request.schema?.properties?.sections) return good(request);
    calls++;
    const {items} = JSON.parse(request.prompt);
    return {text:JSON.stringify({sections:[{section:'news',text:'The ferry will run later.',items:[items[0].n]}]})};
  }});
  const app = await openReaders(t,{modules:[ai,brief],ai:CLAUDE,feeds:[FEED],seed: async store => {
    await store.recordFetch(FEED.url,[{...entry(1),publishedAt:Date.now(),title:'The ferry',excerpt:'The ferry will run later.',body:'The ferry will run later.'}],ok);
  }});
  const get = async () => (await app.person('/api/items')).body.modules.brief.edition;
  for (let tries = 0; tries < 100 && !(await get()).paragraphs?.length; tries += 1) await new Promise(r => setTimeout(r,50));
  assert.equal((await get()).paragraphs?.[0]?.text,'The ferry will run later.',JSON.stringify([app.warnings,await get(),calls]));
  assert.equal(calls,1);
  assert.deepEqual((await app.agent('/api/items')).body.modules.brief,{});
  await app.close();
  const reopened = await openReaders(t,{dataDir:app.dataDir,modules:[ai,brief],ai:CLAUDE,feeds:[FEED]});
  const restored = (await reopened.person('/api/items')).body.modules.brief.edition;
  assert.equal(restored.paragraphs[0]?.text, 'The ferry will run later.');
  assert.equal(calls,1);
});

test('only a local provider can use prepared transcript evidence, and revocation withdraws it', async t => {
  const d = fixture(t);
  Object.assign(d.items[3], { transcriptRevision: 'r1', storyEvidence: { type:'transcript', passages:[{quote:'The fan became audible.'}] } });
  d.prepared = true;
  await d.run();
  assert.doesNotMatch(JSON.stringify(d.calls), /fan became/);
  d.local = true;
  d.at = time(12,30);
  assert.match(JSON.stringify(await d.run()), /fan became/);
  d.prepared = false;
  assert.doesNotMatch(JSON.stringify(d.worker.read()), /fan became/);
  assert.ok(!d.worker.read().paragraphs.some(p => p.ids.includes('podcast')));
});

test('failed verification does not spend the day retrying, and lunch starts on time', async t => {
  const d = fixture(t);
  d.items[2].gist = 'https://example.test';
  d.change = () => { throw Error('Invalid answer'); };
  const first = await d.run();
  assert.equal(first.state, 'waiting');
  assert.equal(first.canRetry, false);
  assert.equal(d.calls.length, 1);
  d.at = time(12,29);
  await d.run();
  const exhausted = await d.run();
  assert.equal(exhausted.state, 'deferred');
  assert.equal(exhausted.canRetry, false);
  assert.equal(exhausted.attemptedAt, time(12,29));
  assert.equal(d.saved.editionFailure.at, time(12,29));
  assert.equal(d.calls.length, 2);
  d.change = null;
  d.items[2].gist = 'The road is open.';
  d.at = time(12,30);
  assert.equal((await d.run()).state, 'ready');
});

test('Brief reuses the single-message sort line without copying a thread summary', async t => {
  const d = fixture(t);
  d.items[1].mail = { line: 'The last boat leaves today.', summary: { text: 'Other conversation material.' }, group: 'reply' };
  await d.run();
  assert.equal(d.calls[0].find(row => row.section === 'mail').text, d.items[1].mail.line);
  assert.doesNotMatch(JSON.stringify(d.calls), /Other conversation/);
});

test('a fresh development can reach a full section without enlarging the prompt', async t => {
  const d = fixture(t);
  d.items[2].pagePlace = 0;
  for (let i = 1; i <= 3; i++) d.items.push({ ...d.items[2], id: 'lead'+i, pagePlace: i });
  await d.run();
  d.at = time(12,30);
  d.items.push({ ...d.items[2], id: 'late', title: 'Late report', publishedAt: d.at });
  await d.run();
  const news = d.calls[1].filter(row => row.section === 'news');
  assert.equal(news.length, 4);
  assert.equal(news[0].title, 'Late report');
  assert.equal(news.filter(row => row.seen).length, 3);
});

test('edition proposals target cited sources and never accept invented controls or arguments', () => {
  const facts = ['first','second','other'].map(id => ({id,entry:{section:'news',text:'The ferry will run later.'}}));
  const read = (action,target) => readEdition(JSON.stringify({sections:[{
    section:'news',text:'The ferry will run later.',items:[1,2],action,target,url:'https://untrusted.example',
  }]}),facts)[0];
  assert.deepEqual(read('notes',2).suggestion,{action:'notes',id:'second'});
  for (const [action,target] of [['reply',1],['send',1],['notes',3],['notes','2'],['none',0]]) {
    const row = read(action,target);
    assert.equal(row.suggestion,null);
    assert.deepEqual(row.ids,['first','second']);
    assert.equal(row.url,undefined);
  }
});

test('the same metered edition selects and caches a second-source action until permission changes', async t => {
  const d = fixture(t);
  d.items.push({...d.items[2],id:'ferry',title:'Ferry update',gist:'The ferry will run later.'});
  d.propose = (section,rows) => section === 'news'
    ? {action:'notes',target:rows.find(r => r.title === 'Ferry update').n}
    : {action:'none',target:0};
  const news = edition => edition.paragraphs.find(p => p.section === 'news');
  const initial = news(await d.run());
  // Test 6: Feed stories reach the Brief in the Feed's own order; these two are copies, so their order is the Feed's call.
  assert.deepEqual([...initial.ids].sort(),['ferry','reading']);
  assert.deepEqual(initial.suggestion,{action:'notes',id:'ferry'});
  assert.ok(d.schema.properties.sections.items.required.includes('target'));
  assert.deepEqual(news(await d.run()),initial);
  assert.equal(d.calls.length,1);
  d.items.at(-1).private = true;
  assert.equal(news(d.worker.read()),undefined);
});

test('a writer wait clears automatically without burning an edition attempt', async t => {
  const d = fixture(t);
  d.blocked = true;
  assert.equal((await d.run()).state, 'paused');
  assert.equal(d.calls.length, 0);
  d.blocked = false;
  assert.equal((await d.run()).state, 'ready');
  assert.equal(d.saved.editionAttempts.count, 1);
});

test('retrying a Brief during a provider wait writes it immediately without spending a refused attempt', async t => {
  const d = fixture(t);
  const until = d.at + 60_000;
  d.change = () => {
    d.blocker = { reason: 'rate_limit', until, message: 'The writer asked to wait.' };
    throw new AiError('limit', d.blocker.message, { until });
  };
  const held = await d.run();
  assert.deepEqual([held.state, held.resumesAt, held.canRetry, d.saved.editionAttempts.count], ['paused', until, true, 0]);
  d.change = null;
  d.blocker = null;
  d.worker.retry();
  await d.worker.finished();
  assert.equal(d.worker.read().state, 'ready');
  assert.equal(d.saved.editionAttempts.count, 1);
});

test('the worker retains today’s editions and withdraws earlier copies when their sources change', async t => {
  const d = fixture(t);
  const morning = await d.run();
  d.at = time(12, 30);
  const afternoon = await d.run();
  assert.deepEqual(afternoon.slots, [time(7), time(12, 30), time(18)]);
  assert.deepEqual(afternoon.history.map(({ slot }) => slot), [morning.slot]);
  assert.equal(afternoon.cutoff, time(12, 30));
  d.at = time(18);
  const evening = await d.run();
  assert.deepEqual(evening.history.map(({ slot }) => slot), [afternoon.slot, morning.slot]);
  d.items[2].private = true;
  const { history } = d.worker.read();
  assert.deepEqual(history.map(({ slot }) => slot), [afternoon.slot, morning.slot]);
  assert.ok(history.every(record => !record.paragraphs.some(p => p.ids.includes('reading'))), 'earlier copies lose its paragraph too');
});

test('retry uses the existing allowance and preserves a verified edition while writing', async t => {
  const d = fixture(t);
  const morning = await d.run();
  d.at = time(12, 30);
  d.change = () => { throw Error('Synthetic writer failure'); };
  const failed = await d.run();
  assert.equal(failed.state, 'waiting');
  assert.equal(failed.slot, morning.slot);
  assert.equal(failed.stale, true);
  assert.deepEqual(failed.paragraphs, morning.paragraphs);
  d.change = undefined;
  d.worker.retry();
  await d.worker.finished();
  assert.equal(d.worker.read().state, 'ready');
  assert.equal(d.calls.length, 3);
});

import { NO_BROWSER, openBrowser } from './browser.mjs';

test('Brief retries a rejected citation and preserves reading controls and citations at desktop and phone widths', { skip: NO_BROWSER }, async t => {
  let finishWriting;
  let calls = 0;
  let fuller = 0;
  const pause = new Promise(resolve => { finishWriting = resolve; });
  t.after(() => finishWriting());
  const text = 'Marsh Archive will open on Friday. Volunteers will record oral histories in the reading room.';
  const audioText = 'The archivists discuss how they catalogue recordings.';
  const ai = createAiModule({ askClaude: async request => {
    // On the first day the first edition waits for sorting, so sorting answers too.
    if (!request.schema?.properties?.sections) return good(request);
    const { items } = JSON.parse(request.prompt);
    await pause;
    // The first response has the right shape but cites a source the worker never supplied.
    const news = items.find(item => item.section === 'news').n;
    const media = items.find(item => item.section === 'media').n;
    if (request.schema.properties.sections.items.properties.more) fuller += 1;
    const citation = ++calls === 1 ? items.length + 1 : news;
    return { text: JSON.stringify({ sections: [
      { section: 'news', text, items: [citation] },
      { section: 'media', text: audioText, items: [media], action: 'later', target: media },
    ] }) };
  } });
  const story = { ...entry(1), title: 'Marsh Archive', excerpt: text, body: text, publishedAt: Date.now() };
  const episode = { ...entry(2), kind: 'podcast', title: 'Archive voices', excerpt: audioText, body: audioText, publishedAt: Date.now(),
    media: { url: 'https://x.example/archive.mp3', mimeType: 'audio/mpeg', durationSec: 600 } };
  const app = await openReaders(t, {
    modules: [ai, brief, reading, sources], ai: CLAUDE, feeds: [FEED],
    pages: { [story.url]: `<article><h1>${story.title}</h1><p>${text}</p></article>` },
    seed: store => store.recordFetch(FEED.url, [story, episode], ok),
  });
  const episodeId = await app.idOf(episode.title);
  assert.equal((await app.person('/api/sources/position', { id: episodeId, positionSec: 240 })).status, 200);
  const browser = await openBrowser({ flags: ['--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  const output = process.env.PHASE6_CAPTURES;
  const frames = [];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(app.origin, { width, height, before: `
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
    ` });
    const openFeed = '.edition-open [data-section="feed"]';
    await page.until(css => document.querySelector(css)?.textContent === 'Open Feed', openFeed);
    if (output) await page.picture(`${output}/brief-preparing-${width}.png`);
    await page.click(openFeed);
    await page.until(() => Boolean(document.querySelector('[data-section="feed"][aria-current="page"]')));
    await page.click(`${width === 390 ? '.route-design-tabs' : '.hd'} [data-section="today"]`);
    await page.until(css => document.querySelector(css)?.textContent === 'Open Feed', openFeed);
    frames.push([width, page]);
  }
  finishWriting();
  const [, desktop] = frames[0];
  await desktop.call('Page.bringToFront');
  // The lead paragraph shows each row's first sentence; Longer shows the whole edition.
  const lead = '.memo .bl .bl-text';
  await desktop.until(css => document.querySelector(css)?.textContent.includes('Marsh Archive will open on Friday'), lead).catch(async error => {
    const { state, failure, verification, resumesAt } = (await app.person('/api/items')).body.modules.brief.edition;
    assert.fail(`${error.message} | writer: ${state} ${failure || ''} ${verification || ''} ${resumesAt || ''} | calls: ${calls}`);
  });
  assert.equal(calls, 2, 'a bad citation was discarded and the worker retried by itself');
  for (const [width, page] of frames) {
    await page.call('Page.bringToFront');
    if (width === 390) await page.reload();
    await page.until(css => document.querySelector(css)?.textContent.includes('Marsh Archive will open on Friday'), lead);
    const activity = '.hd [data-menu="design-activity"]';
    await page.click(activity);
    await page.until(() => document.querySelector('.acp .jb:last-child .jws')?.textContent === 'Done');
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('.acp .jb b')].map(node => node.textContent)),
      ['Sources', 'Feed sorting', 'Mail sorting', 'Intelligence', 'What items are about', 'Brief']);
    assert.equal(await page.run(() => Boolean(document.activeElement.closest('[role="dialog"]'))), true);
    if (output) await page.picture(`${output}/activity-${width}.png`);
    await page.press('Escape');
  }
  for (const [width, page] of frames) {
    await page.call('Page.bringToFront');
    if (width === 390) await page.reload();
    await page.until(css => document.querySelector(css)?.textContent.includes('Marsh Archive will open on Friday'), lead).catch(async error => {
      const edition = (await app.person('/api/items')).body.modules.brief.edition;
      assert.fail(`${error.message} | width: ${width} | worker: ${edition.state} | calls: ${calls}`);
    });
    assert.equal(await page.run(() => document.documentElement.scrollWidth > innerWidth), false);
    // Only this edition exists, so there is no Earlier menu; the short lead leaves out the second sentence.
    assert.equal(await page.run(() => document.querySelector('.memo .bl-earlier')), null);
    assert.equal(await page.run(css => document.querySelector(css).textContent.includes('oral histories'), lead), false);
    if (output) await page.picture(`${output}/brief-short-${width}.png`);
    await page.click('.memo .bl-more[data-action="brief-longer"]');
    await page.until(css => document.querySelector(css)?.textContent.includes('oral histories'), lead);
    if (output) await page.picture(`${output}/brief-${width}.png`);
    await page.click('.memo .bl-text .cite');
    await page.until(() => document.querySelector('.detail-title')?.textContent.includes('Marsh Archive'));
    assert.equal(await page.run(() => document.querySelector('[data-reader-toolbar] .source-link-pill')?.href), story.url);
    await page.click('button[data-action="back-to-brief"]');
    await page.until(css => document.querySelector(css), lead);
    assert.equal(await page.run(() => document.querySelector('.memo .bl-more')?.getAttribute('aria-expanded')), 'true');
    // The first press on Longer asks for the fuller text of this edition, once: the second window's press does not.
    for (let n = 0; n < 200 && !fuller; n += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual([calls, fuller], [3, 1]);
    if (width === 1440) {
      const save = '.bl-act [data-action="save"]';
      assert.equal(await page.run(selector => document.querySelector(selector)?.textContent.trim(), save), 'Listen later');
      await page.click(save);
      await page.until(selector => !document.querySelector(selector), save);
      const snapshot = (await app.person('/api/items')).body;
      assert.ok(snapshot.items.find(item => item.title === 'Archive voices')?.saved);
      assert.equal(calls, 3, 'saving the cited item does not contact the writer');
    } else {
      const id = await app.idOf('Marsh Archive');
      const change = await app.person('/api/choices/private', { id, private: true });
      assert.equal(change.status, 200);
      assert.ok(change.body.changed.includes(id));
      const snapshot = (await app.person('/api/items')).body;
      assert.ok(snapshot.items.find(item => item.id === id)?.private);
      // Only the paragraph that cited it goes; the rest of the edition stays, and says why.
      const kept = snapshot.modules.brief.edition;
      assert.deepEqual(kept.paragraphs.map(({ section }) => section), ['media']);
      assert.ok(kept.paragraphs.every(({ ids }) => !ids.includes(id)));
      assert.equal(kept.withdrawn, 'some');
      assert.doesNotMatch(JSON.stringify(kept), new RegExp(`Marsh Archive|oral histories|${id}`));
      await page.reload();
      await page.until(() => document.querySelector('.memo .bh'));
      assert.doesNotMatch(await page.run(() => document.querySelector('.memo').innerText), /Marsh Archive|oral histories/);
      assert.equal(await page.run(gone => Boolean(document.querySelector(`.memo [data-id="${gone}"]`)), id), false);
      assert.match(await page.run(() => document.querySelector('.memo').innerText), /source is now private/);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  }
});

test('independent verified sections survive an unsupported claim in another section', () => {
  const facts = [{ id: '1', entry: { section: 'news', text: 'The ferry sailed.' } }, { id: '2', entry: { section: 'mail' } }];
  const paragraphs = readEdition(JSON.stringify({ sections: [
    { section: 'news', text: 'The ferry sailed.', items: [1] },
    { section: 'mail', text: 'Meet at 15:30.', items: [2] },
  ] }), facts);
  assert.deepEqual(paragraphs.map(row => row.section), ['news']);
});

test('the writer is told a podcast by its show, not by the company that produces it', async t => {
  const d = fixture(t);
  Object.assign(d.items[3], { sourceLabel: 'The Rest Is History', author: 'Goalhanger' });
  await d.run();
  const row = d.calls[0].find(entry => entry.kind === 'podcast');
  assert.equal(row.from, 'The Rest Is History');
  assert.doesNotMatch(JSON.stringify(d.calls[0]), /Goalhanger/);
});

test('a fresh edition when asked: one Brief request in the same slot, at most one in 30 minutes, never by itself', async t => {
  const { FRESH_EDITION_EVERY_MS } = await import('../server/modules/brief/editions.mjs');
  const d = fixture(t);
  // Nothing written yet: the scheduled edition is due, not a fresh one.
  assert.deepEqual(d.worker.fresh(), { started: false, why: 'scheduled' });
  const first = await d.run();
  assert.equal(d.calls.length, 1);
  const attempts = structuredClone(d.saved.editionAttempts);
  d.at = time(7, 40);
  d.items.push({ id: 'mail2', kind: 'mail', status: 'active', title: 'A newer mail', gist: 'Evidence for mail2', extra: {} });
  assert.deepEqual(d.worker.fresh(), { started: true });
  await d.worker.finished();
  const fresh = d.worker.read();
  assert.equal(d.calls.length, 2, 'one request, through the Brief job (asserted in askAi), metered as a Brief edition');
  assert.deepEqual(d.ledger, [undefined, 'briefOnReturn'], 'the ledger counts the fresh one apart, as “Brief edition, on return”');
  assert.ok(d.calls[1].some(row => row.title === 'A newer mail'), 'written from what is there now');
  assert.equal(fresh.slot, first.slot, 'the scheduled slot is unchanged');
  assert.deepEqual(fresh.slots, first.slots);
  assert.ok(fresh.at > first.at);
  assert.deepEqual(d.saved.editionAttempts, attempts, 'the scheduled edition keeps its own tries');
  // Within 30 minutes: no second one.
  d.at = time(7, 40) + FRESH_EDITION_EVERY_MS - 1;
  assert.deepEqual(d.worker.fresh(), { started: false, why: 'recent' });
  assert.equal(d.calls.length, 2);
  // Never in the background: the minute timer and wake() write nothing more in this slot.
  d.worker.wake();
  await d.worker.finished();
  assert.equal(d.calls.length, 2);
  d.at = time(7, 40) + FRESH_EDITION_EVERY_MS;
  assert.deepEqual(d.worker.fresh(), { started: true });
  await d.worker.finished();
  assert.equal(d.calls.length, 3);
  // An edition of an earlier slot is not freshened: the scheduled one for this slot comes first.
  d.at = time(12, 40);
  assert.deepEqual(d.worker.fresh(), { started: false, why: 'scheduled' });
  assert.equal(d.calls.length, 3);
});

test('a fresh edition is never written while the writer is paused or off, and a failure keeps the edition there', async t => {
  const d = fixture(t);
  const first = await d.run();
  d.at = time(8);
  d.blocked = true;
  assert.deepEqual(d.worker.fresh(), { started: false, why: 'paused' });
  d.blocked = false;
  d.enabled = false;
  assert.deepEqual(d.worker.fresh(), { started: false, why: 'off' });
  d.enabled = true;
  d.propose = () => { throw new Error('writer failed'); };
  assert.deepEqual(d.worker.fresh(), { started: true });
  await d.worker.finished();
  const after = d.worker.read();
  assert.deepEqual(after.paragraphs, first.paragraphs);
  assert.equal(after.state, 'ready');
  assert.equal(d.calls.length, 2);
});
