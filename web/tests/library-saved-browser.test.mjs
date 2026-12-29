import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { MAILS, startListWorld, STORIES } from './list-presentation-fixture.mjs';

const SHOTS = process.env.COUNTERPHASE_LIB_SHOTS || '';
const shot = (page, name) => (SHOTS ? page.picture(path.join(SHOTS, `${name}.png`)) : undefined);

test('Library Saved tab unifies saved Feed and Mail items, shows filled bookmark & Saved · Undo, filters by kind, and opens via shortcut ⇧Y', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const fixture = await startListWorld(t, {
    mails: MAILS,
    stories: [
      ...STORIES.slice(0, 3),
      { kind: 'podcast', title: 'Estuary tides weekly', body: 'Harbour pilots talk through the weekend tides.', h: 2, score: 82, durationSec: 1200 },
      { kind: 'social', title: 'Quay crane repaired', body: 'The quay crane is back in service today.', h: 1, score: 80 },
    ],
  });
  const browser = await openBrowser();
  t.after(() => browser.close());

  const page = await browser.page(null, {
    width: 1440, height: 900,
    before: `localStorage.clear(); sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});`,
  });
  t.after(() => page.close().catch(() => {}));

  await page.goTo(fixture.origin + '/feed');
  const articleTitle = STORIES[1].title;
  const articleId = await page.until((title) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.textContent.includes(title))?.dataset.id, articleTitle);

  // Labelled Library control replaces bare bookmark icon at the end of the Feed filter tabs.
  const feedLibLabel = await page.run(() => document.querySelector('.feed-lists .feed-saved')?.textContent?.trim());
  assert.equal(feedLibLabel, 'Library');

  // Open article, press Save: toolbar reads "Saved" with filled bookmark, toast reads "Saved" with Undo.
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), articleId);
  await page.until((id) => document.querySelector(`[data-reader-toolbar] [data-action="save"][data-id="${id}"]`), articleId);
  await page.click(`[data-reader-toolbar] [data-action="save"][data-id="${articleId}"]`);
  await page.until(() => document.querySelector('.toast')?.textContent?.includes('Saved') && Boolean(document.querySelector('.toast [data-action="undo"]')));
  await page.until((id) => {
    const btn = document.querySelector(`[data-reader-toolbar] [data-action="save"][data-id="${id}"]`);
    return btn?.textContent?.trim() === 'Saved' && btn.getAttribute('aria-pressed') === 'true' && Boolean(btn.querySelector('path[fill="currentColor"]'));
  }, articleId);
  await page.until(() => document.querySelector('.feed-lists .feed-saved')?.textContent?.includes('1'));
  await shot(page, 'lib-tab1-feed');

  // Mark the saved article Done — it must stay in Library › Saved until removed.
  await page.click(`[data-reader-toolbar] [data-action="done"][data-id="${articleId}"]`);
  await page.until((id) => !document.querySelector(`[data-part="list"] [data-id="${id}"]`), articleId);

  // Save a podcast too.
  const podId = await page.until(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.textContent.includes('Estuary tides weekly'))?.dataset.id);
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), podId);
  await page.until((id) => document.querySelector(`[data-reader-toolbar] [data-action="save"][data-id="${id}"]`), podId);
  await page.click(`[data-reader-toolbar] [data-action="save"][data-id="${podId}"]`);
  await page.until(() => document.querySelector('.feed-lists .feed-saved')?.textContent?.includes('2'));

  // Go to Mail: Library button is reachable there too; save a mail item and verify same "Saved" wording & Undo.
  await page.click('[data-action="nav"][data-section="mail"]');
  const mailTitle = MAILS[0].subject;
  const mailId = await page.until((title) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.textContent.includes(title))?.dataset.id, mailTitle);
  assert.ok(await page.run(() => document.querySelector('.mail-library-btn')?.textContent?.includes('Library')));
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), mailId);
  await page.until((id) => document.querySelector(`[data-reader-toolbar] [data-action="mail-newsletter-save"][data-id="${id}"]`), mailId);
  await page.click(`[data-reader-toolbar] [data-action="mail-newsletter-save"][data-id="${mailId}"]`);
  await page.until(() => document.querySelector('.toast')?.textContent?.includes('Saved') && Boolean(document.querySelector('.toast [data-action="undo"]')));
  await shot(page, 'lib-tab1-mail');

  // Open Library with the new keyboard shortcut (⇧Y) and verify "?" sheet lists it.
  await page.press('?', { shift: true });
  await page.until(() => document.querySelector('.overlay-card')?.textContent?.includes('Open Library'));
  await page.press('Escape');
  await page.press('Y', { shift: true });
  await page.until(() => location.pathname === '/library' && document.querySelector('.library-head h1')?.textContent?.trim() === 'Library');

  // All 3 saved items (Done article, podcast, mail) appear under Library › Saved.
  await page.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 3);
  await shot(page, 'lib-tab1-saved');

  // Filter by kind: Mail, Articles, Podcasts, Posts.
  await page.click('[data-action="library-kind"][data-kind="mail"]');
  await page.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 1);
  assert.ok((await page.run(() => document.querySelector('[data-library-list="saved"]')?.textContent)).includes(mailTitle));

  await page.click('[data-action="library-kind"][data-kind="reading"]');
  await page.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 1);
  assert.ok((await page.run(() => document.querySelector('[data-library-list="saved"]')?.textContent)).includes(articleTitle));

  await page.click('[data-action="library-kind"][data-kind="podcast"]');
  await page.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 1);

  await page.click('[data-action="library-kind"][data-kind="all"]');
  await page.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 3);

  // Pressing the filled bookmark removes the item from Saved, with Undo.
  await page.click(`[data-library-list="saved"] [data-action="library-remove-saved"][data-id="${podId}"]`);
  await page.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 2);
  await page.click('.toast [data-action="undo"]');
  await page.until(() => document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 3);

  // Reloading /library keeps Library › Saved intact.
  // The page holds a reload back while a write is on its way.
  await page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await page.reload();
  await page.until(() => location.pathname === '/library' && document.querySelectorAll('[data-library-list="saved"] .lib-row').length === 3);

  assert.deepEqual(page.problems.filter((p) => !p.includes('/api/ai/')), []);
});
