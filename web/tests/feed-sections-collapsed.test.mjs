// Finding 58: the Feed poured its Lower priority into the list. The sections under the best picks are closed until the
// person opens them, and only the person's own press on the bar is remembered. Invented data only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { feedSectionOpen, viewSlice } from '../src/frame/view.js';
import { renderStories } from '../src/places/feed/story-view.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';

const items = Array.from({ length: 12 }, (_, i) => ({
  id: `s${i}`, kind: 'feed', title: `Story ${i}`, sourceLabel: `Source ${i}`, sourceId: `src${i}`,
  publishedAt: new Date(Date.UTC(2026, 11, 1) - i * 60000).toISOString(), url: `https://example.org/${i}`,
  sortState: 'sorted', sortedByAgentAt: Date.UTC(2026, 11, 1), feedPlace: { place: i < 6 ? 'more' : 'lower', rank: i },
}));
const draw = (extra = {}, disclosed = {}) => renderStories({ visibleItems: items, section: 'feed', view: { whole: [], disclosed },
  flow: { desktopLook: 'priority' }, feed: {}, server: {}, interests: [], query: '', ...extra });
const barOf = (html, cls) => html.match(new RegExp(`<details class="${cls}"[\\s\\S]*?</summary>`))[0];

test('both lower sections start as a closed bar, also with the selected item inside', () => {
  for (const extra of [{}, { selectedId: 's8' }, { selectedId: 's2' }, { selectedId: 's8', revealId: 's8', revealIsInitial: true }]) {
    for (const cls of ['priority-more', 'priority-lower']) {
      const bar = barOf(draw(extra), cls);
      assert.doesNotMatch(bar, /^<details[^>]*\sopen\b/);
      assert.match(bar, /aria-expanded="false"/);
      assert.match(bar, />Show<.*>Hide</);
    }
  }
  assert.match(barOf(draw({}, { 'feed-lower-priority': true }), 'priority-lower'), /^<details[^>]*\sopen\b[\s\S]*aria-expanded="true"/);
});

test('an open state that an older build stored by itself is dropped once; a choice is kept', () => {
  const stored = new Map([['disclosed', { 'feed-lower-priority': true, 'feed-show-more': false, 'mail-lower-priority': true }]]);
  const prefs = { get: (name, fallback) => stored.get(name) ?? fallback, set: (name, value) => stored.set(name, value) };
  const start = () => { const state = {}; return { state, view: viewSlice({ state, prefs, notify() {}, actions: {} }) }; };
  const { state, view } = start();
  assert.deepEqual(state.view.disclosed, { 'feed-show-more': false, 'mail-lower-priority': true });
  // Shown for an item opened from elsewhere: for this visit only.
  view.keepRevealed({ keys: ['feed-lower-priority'] });
  assert.equal(feedSectionOpen(state, 'feed-lower-priority', []), true);
  view.rememberDisclosure('feed-show-more', true);
  assert.deepEqual(start().state.view.disclosed, { 'feed-show-more': true, 'mail-lower-priority': true });
});

test('in the page: closed at first, keys and press toggle, and reloads and new items leave the choice alone', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  let items = null;
  const server = await startListWorld(t, { modules: [{ id: 'late-arrivals', async start({ store }) { items = store; return {}; } }] });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${server.origin}/feed`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});` });
  const read = () => page.run(() => Object.fromEntries(['more', 'lower'].map((name) => {
    const section = document.querySelector(`.priority-${name}`);
    const bar = section?.querySelector('summary');
    return [name, section && [section.open, bar.getAttribute('aria-expanded'), document.activeElement === bar]];
  })));
  const ready = () => page.until(() => document.querySelector('.priority-more') && document.querySelector('.priority-lower') && document.querySelector('[data-feed-type].on'));
  const settle = () => page.run(() => new Promise((resolve) => setTimeout(resolve, 300)));
  await ready();
  await settle();
  assert.deepEqual(await read(), { more: [false, 'false', false], lower: [false, 'false', false] });

  // J walks the best picks and then stops on each closed bar.
  for (let i = 0; i < 30 && !(await read()).more[2]; i += 1) { await page.press('j'); await settle(); }
  assert.deepEqual(await read(), { more: [false, 'false', true], lower: [false, 'false', false] });
  await page.press('ArrowRight'); await settle();
  assert.deepEqual((await read()).more, [true, 'true', true], 'Right opens');
  await page.press('ArrowLeft'); await settle();
  assert.deepEqual((await read()).more, [false, 'false', true], 'Left closes');
  await page.press('j'); await settle();
  assert.deepEqual((await read()).lower, [false, 'false', true], 'J goes on to the next bar');
  await page.press('k'); await settle();
  await page.press('Enter'); await settle();
  assert.deepEqual((await read()).more, [true, 'true', true], 'Enter opens');
  await page.press('j'); await settle();
  assert.equal(await page.run(() => Boolean(document.querySelector('.priority-more [data-feed-type].on'))), true, 'J goes into the open section');

  const chosen = async (more, lower, where) => {
    const now = await read();
    assert.deepEqual([now.more.slice(0, 2), now.lower.slice(0, 2)], [[more, String(more)], [lower, String(lower)]], where);
  };
  await page.reload(); await ready(); await settle();
  await chosen(true, false, 'after a reload');
  // Close the one with the open item in it, open the other.
  await page.click('.priority-more > summary');
  await page.click('.priority-lower > summary');
  await settle();
  await chosen(false, true, 'after the presses');

  // New items arrive and are sorted in the background.
  await page.run(() => { window.__drawn = 0; new MutationObserver(() => { window.__drawn += 1; }).observe(document.querySelector('[data-part="list"]'), { subtree: true, childList: true, attributes: true, characterData: true }); });
  await items.upsertItems('saved:late', Array.from({ length: 5 }, (_, i) => ({ externalId: `late-${i}`, kind: 'reading', title: `Late harbour report ${i}`,
    body: 'The harbour office posts the new times.', author: 'Rosa Bell', sourceLabel: 'Late Wire', url: `https://paper.example/late-${i}`, publishedAt: Date.now() - i * 1000 })));
  await page.until(() => window.__drawn > 0);
  await settle();
  await chosen(false, true, 'after a background update');
  await page.reload(); await ready(); await settle();
  await chosen(false, true, 'after the update and a reload');
  assert.deepEqual(page.problems, []);
});
