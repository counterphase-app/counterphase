import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import rules from '../server/modules/rules/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn } from './mail-page-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { feed, seedStories, social, story, syndicate } from './story-copies-fixture.mjs';

test('a folded story opens other sources on desktop and phone, and one wish follows its copies', { skip: NO_BROWSER, timeout: 80_000 }, async (t) => {
  let ids;
  const sample = await openReaders(t, { accounts: [], feeds: [feed, syndicate], modules: [aiStandIn(), rules],
    seed: async (store, doors) => { ids = await seedStories(store, undefined, doors.person); } });
  assert.ok(sample.port > 4950);
  const browser = await openBrowser({ flags: ['--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost'] });
  t.after(() => browser.close());

  const visits = [
    { width: 1440, height: 900, file: 'same-story-desktop.png' },
    { width: 390, height: 844, file: 'same-story-phone.png' },
  ];
  const fold = `#item-${ids.lead} .story-copies`;
  for (const { width, height, file } of visits) {
    const page = await browser.page(sample.origin + '/feed', {
      width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(sample.token)});`,
    });
    await page.until((selector) => Boolean(document.querySelector(selector)), fold).catch(async (err) => {
      const { body } = await sample.person('/api/items');
      t.diagnostic(JSON.stringify({ items: body.items.map(({ kind, title, storyCopies }) => ({ kind, title, storyCopies })),
        page: await page.run(() => ({ url: location.pathname, words: document.body.innerText.slice(0, 1000) })), problems: page.problems.slice(0, 3) }));
      throw err;
    });
    assert.equal(await page.run((title) => [...document.querySelectorAll('.feed-col h3')].filter((node) => node.textContent === title).length, story), 1);
    assert.equal(await page.run((id) => Boolean(document.getElementById('item-' + id)), ids.post), false);
    await page.run((selector) => document.querySelector(selector + ' summary').focus(), fold);
    await page.press('Enter');
    await page.until((selector) => document.querySelector(selector)?.open, fold);
    const opener = `${fold} button[data-id="${ids.post}"]`;
    await page.run((selector) => document.querySelector(selector).focus(), opener);
    await page.press('Escape');
    assert.equal(await page.run((selector) => !document.querySelector(selector).open && document.activeElement === document.querySelector(selector + ' summary'), fold), true);
    await page.press('Enter');
    await page.until((selector) => document.querySelector(selector)?.open, fold);
    assert.equal(await page.run(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.COUNTERPHASE_BROWSER_SCREENSHOTS) {
      const target = path.resolve('shots', file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await page.run((selector) => document.querySelector(selector).scrollIntoView({ block: 'center' }), fold);
      await page.picture(target);
    }
    await page.click(opener);
    await page.until(() => document.querySelector('.detail-col')?.textContent.includes('Ferry Watch')).catch(async (err) => {
      t.diagnostic(JSON.stringify({ page: await page.run(() => document.body.innerText.slice(0, 1000)), problems: page.problems.slice(0, 3) }));
      throw err;
    });
    assert.equal(await page.run(() => document.body.textContent.includes('Ferry Watch')), true);
    assert.equal(page.problems.some((problem) => /ReferenceError|TypeError|SyntaxError/.test(problem)), false);
    await page.close();
  }

  for (const wish of ['less', 'more']) {
    const action = await sample.person('/api/rules/feel', { id: ids.lead, wish });
    assert.equal(action.status, 200);
    const { body } = await sample.person('/api/items');
    const other = body.items.find(({ id }) => id === ids.post);
    assert.ok(other.ruledBy);
    assert.equal(Boolean(other.lowered), wish === 'less');
  }
  assert.ok(sample.store.listSource(social).length);
});
