/**
 * "Search X for …" in Find: nothing goes to xAI before the press, one press is one run of the budget, only real posts
 * come back, and nothing is kept. Invented data, a stand-in for Grok and for X. Nothing asks xAI or X.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import search from '../server/modules/search/index.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { takeXRow, xGroups } from '../src/frame/find/x.js';
import { agentAction } from '../src/shared/agentAction.js';
import { NO_BROWSER } from './browser.mjs';
import { openServerPage } from './page-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const statusUrl = (handle, hoursAgo) => `https://x.com/${handle}/status/${BigInt(Date.now() - hoursAgo * 3_600_000 - 1_288_834_974_657) << 22n}`;
const notable = (url, gist, handle = 'ines_harbour') => ({ url, author_handle: handle, display_name: 'Ines Harbour', gist, time: '', kind: 'post', in_reply_to: null, quoted: null, images: [] });

async function openX(t) {
  const real = statusUrl('ines_harbour', 1);
  const gone = statusUrl('ines_harbour', 2);
  const uncited = statusUrl('ines_harbour', 3);
  const found = [
    notable(real, 'The tide tables for spring are out'), notable(gone, 'A post that X no longer has'), notable(uncited, 'A link that no search found'),
    notable('https://x.com/ines_harbour', 'Talk about an account, which is no post'), notable(statusUrl('someone_else', 4), 'Under another name'),
  ];
  const asked = [];
  const x = createXModule({ credentials: fakeCredentials(), sendRequest: async ({ kind, body }) => {
    asked.push({ kind, body });
    const posts = kind === 'topic' ? found : [];
    return JSON.stringify({
      id: 'r1', status: 'completed', citations: [real, gone, found[4].url], usage: { cost_in_usd_ticks: 0.4 * 1e10 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(kind === 'topic' ? { headline: '', summary: '', key_points: [], notable_posts: posts } : { people: [] }) }] }],
    });
  } });
  // X's oEmbed: the second post is gone, and for the others X does not answer.
  const fetchFn = async (address) => ({ status: decodeURIComponent(address).includes(gone.split('/').at(-1)) ? 404 : 500, body: Buffer.from('') });
  const app = await openReaders(t, { accounts: [], modules: [search, { ...x, start: (ctx) => x.start({ ...ctx, fetchFn }) }] });
  const send = async (name, body, ask = app.person) => ask(`/api/x/${name}`, body);
  await send('limit', { limitUsd: 1 });
  const enabled = await send('enable', { key: 'invented-key-for-tests', agreedStatement: CONSENT_STATEMENT });
  assert.equal(enabled.status, 200, enabled.text);
  return { ...app, send, asked, real };
}

const viewOf = (x) => ({ isServerMode: true, isReadOnly: false, server: { x }, find: {} });
const onX = (state) => xGroups(state, 'tide tables')[0];
const ON = { canSearch: true, hasKey: true, searchesLeft: 6, people: [], budget: { resetsAt: Date.UTC(2027, 0, 1, 12) } };

test('the row is there only with X on and a key, says what it takes, and is off when the month is used up', () => {
  assert.equal(onX(viewOf({ ...ON, canSearch: false })), undefined);
  assert.equal(onX(viewOf({ ...ON, hasKey: false })), undefined);
  assert.equal(onX(viewOf(undefined)), undefined);
  const [row] = onX(viewOf(ON)).results;
  assert.deepEqual([row.act, row.title, row.sub], ['x-search', 'Search X for “tide tables”', 'Uses 1 of about 6 X searches left this month']);
  const [off] = onX(viewOf({ ...ON, searchesLeft: 0 })).results;
  assert.deepEqual([off.act, off.id, off.isOff], ['open-setting', 'feed.x', true]);
  assert.equal(off.sub, 'Not enough is left of this month’s X allowance. It starts again on 1 January. Open the X setting.');
  // An agent that presses it gets nothing.
  let searched = 0;
  const store = { searchX: () => (searched += 1) };
  agentAction({ dataset: {} }, () => takeXRow({ store, act: 'x-search' }));
  assert.equal(takeXRow({ store, act: 'open-found' }), false);
});

test('one search is one request to xAI, only real posts come back, and none is kept', async (t) => {
  const app = await openX(t);
  assert.equal((await app.send('search', { query: 'tide tables' }, app.agent)).status, 403, 'an agent cannot spend it');
  assert.equal((await app.send('search', { query: '   ' })).status, 400);
  assert.equal(app.asked.length, 0);

  const before = (await app.person('/api/x/status')).body;
  assert.equal(before.searchesLeft, 6, '$1 at $0.15 each');
  const { body } = await app.send('search', { query: 'tide tables' });
  assert.equal(body.state, 'done');
  assert.deepEqual(body.results.map(({ url, handle, text, isExact }) => [url, handle, text, isExact]), [[app.real, 'ines_harbour', 'The tide tables for spring are out', false]]);
  assert.equal(app.asked.length, 1);
  assert.equal(app.asked[0].kind, 'topic');
  assert.match(app.asked[0].body.input[0].content, /^Topic: tide tables\nPeriod: posts since .* \(UTC\)\.\nReturn at most 8 notable posts\.$/);
  const after = (await app.person('/api/x/status')).body;
  assert.deepEqual([after.budget.spentUsd, after.searchesLeft, after.topics], [0.4, 1, []], 'the dearest of late is what one is expected to cost');
  assert.equal((await app.person('/api/items')).body.items.filter(({ extra }) => extra?.network === 'X').length, 0);

  await app.send('search', { query: 'harbour' });
  assert.equal((await app.send('search', { query: 'quay' })).body.state, 'budget');
  assert.equal(app.asked.length, 2);

  await app.send('disable', {});
  assert.equal((await app.send('search', { query: 'tide tables' })).status, 409);
});

test('the page: typing sends nothing, a press searches, and a result can be followed and opened', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const app = await openX(t);
  // Room for the searches and for the look-up that following an account starts.
  await app.send('limit', { limitUsd: 5 });
  const page = await openServerPage(t, app, '/feed?item=none').catch(() => openServerPage(t, app, '/settings'));
  await page.press('k', { meta: true });
  await page.until(() => document.activeElement?.id === 'find-input');
  await page.type('tide tables');
  await page.until(() => document.querySelector('.find-row[data-act="x-search"]'));
  assert.equal(app.asked.length, 0, 'typing asks xAI nothing');
  await page.click('.find-row[data-act="x-search"]');
  await page.until(() => document.querySelector('.find-row[data-act="x-open"]'));
  assert.equal(app.asked.length, 1);
  await page.click('.find-row[data-act="x-follow"]');
  await page.until(() => !document.querySelector('.find-row[data-act="x-follow"]'));
  assert.deepEqual((await app.person('/api/x/status')).body.people, ['ines_harbour']);
  await page.click('.find-row[data-act="x-open"]');
  await page.until(() => document.querySelector('.link-page .x-post'));
  assert.equal(await page.run(() => document.querySelector('.link-page .x-post a[data-open-browser]').textContent.trim()), 'Open on X');

  // Back in Find, the same words show what was paid for. Other words do not, and only "Search again" costs another run.
  const find = async (words) => {
    await page.press('k', { meta: true });
    await page.until(() => document.activeElement?.id === 'find-input' && !document.activeElement.value);
    await page.type(words);
  };
  await page.click('.link-page [data-link-back]');
  await page.until(() => !document.querySelector('.link-page .x-post'));
  await find('tide tables');
  await page.until(() => document.querySelector('.find-row[data-act="x-open"]'));
  assert.equal(await page.run(() => document.querySelector('.find-row[data-act="x-search"] b').textContent), 'Search again');
  await page.type(' tomorrow');
  await page.until(() => document.querySelector('.find-row[data-act="x-search"] b')?.textContent === 'Search X for “tide tables tomorrow”');
  assert.equal(await page.run(() => document.querySelector('.find-row[data-act="x-open"]')), null);
  await page.press('Escape');
  await find('tide tables');
  await page.until(() => document.querySelector('.find-row[data-act="x-open"]'));
  assert.equal(app.asked.filter(({ kind }) => kind === 'topic').length, 1);
  await page.click('.find-row[data-act="x-search"]');
  const searches = () => app.asked.filter(({ kind }) => kind === 'topic').length;
  for (const end = Date.now() + 10_000; searches() < 2 && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(searches(), 2);
});
