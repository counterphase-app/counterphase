/** The front page together with changes through the person's own agent: a whole server, a real MCP client and an open page. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAiModule } from '../server/modules/ai/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { renderNextPage } from '../src/places/brief/views.js';
import { renderAppHtml } from '../src/ui/render.js';
import { ALPHA, BETA, connect, launch, PAGES } from './server-tell-agent-helpers.mjs';
import { rss } from './server-sources-helpers.mjs';

const entry = (id, title, minutes) =>
  `<guid>${id}</guid><title>${title}</title><link>https://site.example/${id}</link><description>About ${title}</description><pubDate>${new Date(Date.now() - minutes * 60_000).toUTCString()}</pubDate>`;
const many = (name, extra = []) => rss(name, ...Array.from({ length: 18 }, (_, n) => entry(`${name}${n}`, `${name} ${n}`, n + 1)), ...extra);

async function openAll(t) {
  const pages = { ...PAGES(), [ALPHA.url]: many('Alpha', [entry('h', 'A harpsichord workshop', 30 * 60)]), [BETA.url]: many('Beta', [entry('c', 'Crypto prices', 0)]) };
  const { dataDir, openPage } = await launch(t, { pages, modules: [sources, createAiModule({ settleMs: 0 }), createLayoutModule({ waitMs: 60 })] });
  const page = await openPage();
  await page.refresh();
  for (let i = 0; i < 100 && page.state().frontPage?.preparing !== false; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await page.store.syncServer();
  }
  const shown = () => page.state().visibleItems.map(({ title }) => title);
  // The one-page Brief follows the Feed's top by itself and draws no such button. The other forms of the Brief do.
  const nextPage = () => renderNextPage(page.state());
  return { page, agent: connect(t, dataDir), shown, nextPage, html: () => renderAppHtml(page.state()) };
}

test('topics from an agent are for the next page, and those of the person work at once', async (t) => {
  const { page, agent, shown, nextPage } = await openAll(t);
  const before = shown();
  // Test 6: the front page chooses only from the Feed's top (shared/feed-decision.js: 3 leads and 9 picks on Standard).
  assert.ok(before.length >= 10 && before.length <= 12, `${before.length} on the page`);
  assert.ok(before.includes('Crypto prices') && !before.includes('A harpsichord workshop'));
  const reading = page.state().items.find(({ title }) => title === before[5]).id;
  page.store.selectItem(reading);
  const { selectedId } = page.state();

  assert.equal((await agent.call('change_topics', { less: ['crypto'], more: ['harpsichord'] })).isError, false);
  await page.store.syncServer();
  assert.deepEqual(shown(), before, 'the open page does not change');
  assert.equal(page.state().selectedId, selectedId);
  assert.match(page.state().toast.message, /^Your agent: /);
  assert.match(nextPage(), /Picked for your topics <span>Show/);

  await page.store.showNextPage();
  assert.ok(shown().includes('A harpsichord workshop') && !shown().includes('Crypto prices'));
  assert.equal(nextPage(), '');

  const [gone] = shown().filter((title) => title.startsWith('Alpha'));
  page.store.selectItem(page.state().items.find(({ title }) => title === gone).id);
  await page.ask('/api/layout/change', { less: ['crypto', gone] });
  await page.store.syncServer();
  assert.ok(!shown().includes(gone), 'what the person asks for shows at once');
  await page.store.undoInterests();
  await page.store.syncServer();
  assert.ok(shown().includes(gone), 'with undo');
});

test('a source suggested by an agent changes the page only through "n new"', async (t) => {
  const { page, agent, shown, nextPage, html } = await openAll(t);
  const before = shown();
  await agent.call('suggest_sources', { addresses: ['gamma.example'] });
  await page.store.syncServer();
  assert.match(html(), /Some-agent suggested this source/);
  assert.deepEqual(shown(), before);

  const [{ id }] = page.state().server.layout.suggestions;
  assert.equal(await page.store.answerSuggestion(id, true), true);
  for (let i = 0; i < 100 && !page.state().items.some(({ title }) => title === 'Hello'); i += 1) await page.refresh();
  assert.deepEqual(shown(), before, 'what arrived waits');
  assert.equal(page.state().nextPage.newCount, 1);
  assert.match(nextPage(), /1 new <span>Show/);
  await page.store.showNextPage();
  assert.ok(shown().includes('Hello'));
});
