/** Test 7, B2: an item opened from elsewhere is shown in its list, in whichever group it sits, folded or not. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { HOME, startMailPage } from './mail-page-helpers.mjs';
import { renderStories } from '../src/places/feed/story-view.js';

const BAKERY = { from: 'Mill Lane Bakery <offers@millbakery.example>', subject: 'Two for one on stollen this week', ago: 40,
  headers: { 'List-Id': '<millbakery.example>', 'List-Unsubscribe': '<https://millbakery.example/off>' }, text: 'Two for one on stollen until Sunday.' };

test('opened from Find, a mail under a folded Lower priority group is unfolded and scrolled into view', { skip: NO_BROWSER }, async (t) => {
  const app = await startMailPage({ home: [...HOME, BAKERY] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440, height: 640, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  await page.until(() => document.querySelector('.mail-lower-priority') && !document.querySelector('.mail-lower-priority').open);
  await page.until(() => [...document.querySelectorAll('.mail-lower-priority .item-group.is-folded')].some((group) => /Promotions/.test(group.textContent)));
  await page.click('[data-action="nav"][data-section="today"]');
  await page.until(() => location.pathname === '/brief');
  await page.click('[data-action="open-find"]');
  await page.until(() => document.activeElement?.matches('input'));
  await page.call('Input.insertText', { text: 'stollen' });
  await page.until(() => document.querySelector('[data-action="take-result"][data-act="open-found"]'));
  await page.click('[data-action="take-result"][data-act="open-found"]');
  await page.until(() => location.pathname === '/mail' && document.querySelector('[data-part=list] .item-card.is-selected'));
  await page.until(() => {
    const row = document.querySelector('[data-part=list] .item-card.is-selected');
    const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
    const [r, s] = [row.getBoundingClientRect(), list.getBoundingClientRect()];
    return /stollen/.test(row.textContent) && r.top >= s.top && r.bottom <= s.bottom;
  });
  assert.equal(await page.run(() => document.querySelector('.mail-lower-priority').open), true);
  // It stays as the person now sees it, and folding it again is kept.
  await page.run(() => document.querySelector('[data-part=list] .item-card.is-selected')?.closest('.item-group')?.querySelector('[data-action="fold-group"]')?.click());
  await page.until(() => [...document.querySelectorAll('.mail-lower-priority .item-group.is-folded')].some((group) => /Promotions/.test(group.textContent)));
  assert.deepEqual(page.problems, []);
});

test('a Feed story opened from elsewhere is drawn even past the first 30 rows of its fold', () => {
  const items = Array.from({ length: 80 }, (_, i) => ({
    id: `s${i}`, kind: 'reading', title: `Story ${i}`, sourceLabel: `Source ${i % 20}`, sourceId: `src${i % 20}`,
    publishedAt: Date.UTC(2026, 11, 1) - i * 60000, url: `https://example.org/${i}`,
    sortState: 'sorted', sortedByAgentAt: Date.UTC(2026, 11, 1), feedPlace: { place: 'more', rank: i },
  }));
  const html = renderStories({ visibleItems: items, selectedId: 's55', revealId: 's55', section: 'feed', view: { whole: [] }, flow: { desktopLook: 'priority' }, feed: {}, server: {}, interests: [], query: '' });
  assert.match(html, /<details class="priority-more"[^>]*\bopen\b/);
  assert.match(html, /data-story-id="s55"/);
});
