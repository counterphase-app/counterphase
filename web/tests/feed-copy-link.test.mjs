import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { copyFeedLinkEntry } from '../src/places/feed/copyLink.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';
import { focusEntry, showEntry } from './menu-helpers.mjs';

test('Only public Feed items with an eligible original URL offer Copy original link', () => {
  const item = { kind: 'reading', sourceUrl: 'https://publisher.example/article?id=42' };
  assert.equal(copyFeedLinkEntry(item, {}).label, 'Copy original link');
  for (const changes of [
    { kind: 'mail' }, { private: { by: 'rule' } }, { localLabel: { localOnly: true } },
    { sourceUrl: '' }, { sourceUrl: 'javascript:example()' }, { sourceUrl: 'https://reader@publisher.example/article' },
    { sourceUrl: 'https://publisher.example/article?%74oken=placeholder' },
  ]) assert.equal(copyFeedLinkEntry({ ...item, ...changes }, {}), false);
});

test('Copy original link works in the Feed reader at desktop and phone widths', { skip: NO_BROWSER, timeout: 95_000 }, async (t) => {
  const title = 'The tide chart for winter';
  const url = 'https://journal.example/tides?id=42';
  const app = await startListWorld(t, { stories: [{ kind: 'reading', title, url, h: 1, body: 'The harbour has issued winter tide charts.', score: 90, why: 'The tide charts for your harbour are out.' }] });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(`${app.origin}/feed`, {
      width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
    });
    try {
      await page.call('Browser.grantPermissions', { origin: app.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await page.until((headline) => {
        const row = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((el) => el.textContent.includes(headline) && el.checkVisibility());
        row?.click();
        return Boolean(row);
      }, title);
      const trigger = '[data-part="reader"] [data-menu="item"]';
      const control = await page.until((selector) => document.querySelector(selector)?.checkVisibility(), trigger);
      assert.ok(control);
      await page.click(trigger);
      await showEntry(page, 'Copy original link');
      if (shots) await page.picture(path.join(shots, `feed-copy-link-${width}.png`));
      await focusEntry(page, 'Copy original link');
      await page.press('Enter');
      await page.until(() => document.querySelector('.toast')?.textContent.includes('Link copied'));
      assert.equal(await page.run(() => navigator.clipboard.readText()), url);
      assert.equal(await page.run((selector) => document.activeElement.matches(selector), trigger), true);
      if (width === 1440) {
        await page.call('Browser.setPermission', { origin: app.origin, permission: { name: 'clipboard-write' }, setting: 'denied' });
        await page.click(trigger);
        await showEntry(page, 'Copy original link');
        await focusEntry(page, 'Copy original link');
        await page.press('Enter');
        await page.until(() => document.querySelector('.toast')?.textContent.includes('Couldn’t copy the link'));
      }
    } finally {
      await page.close();
    }
  }
});
