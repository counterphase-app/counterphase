/** Test 7, B7 and Test 8, decision 3: "Waiting for you" rows act in place, and an item opened from the Brief goes back to the same place. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('Waiting for you cards reply, put off and archive in place, and Back to Brief returns to the same scroll position', { skip: NO_BROWSER }, async (t) => {
  const app = await startMailPage();
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, {
    width: 1440, height: 700, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const rows = '[aria-labelledby="part-needs"] .br';
  await page.until((css) => [...document.querySelectorAll(css)].filter((li) => li.getClientRects().length).length >= 2, rows);
  const cards = () => page.run((css) => [...document.querySelectorAll(css)].filter((li) => li.getClientRects().length).map((li) => li.dataset.id), rows);
  // Each row carries a mail row's actions in its tray: Reply, Later, Archive and ···.
  assert.deepEqual(await page.run((css) => [...document.querySelectorAll(css)].map((li) =>
    [...li.querySelectorAll('.btr [data-action]')].map((button) => button.dataset.menu || button.dataset.action)), rows)
    .then((all) => [...new Set(all.map((one) => String(one).replace('brief-row-more', 'item')))]), ['brief-row-reply,mailLater,brief-row-done,summary-ask,item']);

  // Archive acts in place: the row is gone before anything is drawn again.
  const [first, second] = await cards();
  const row = (id) => `[data-key="br-${id}"]`;
  assert.equal(await page.run((css) => {
    document.querySelector(`${css} .btr [data-action="brief-row-done"]`).click();
    return document.querySelector(css);
  }, row(second)), null);
  await page.until((id) => !document.querySelector(`.bd [data-id="${id}"]`), second);
  assert.equal(await page.run(() => location.pathname), '/brief');

  // Reply on the row: it opens in place, written and sent without leaving the Brief.
  await page.run((css) => document.querySelector(`${css} .btr [data-action="brief-row-reply"]`).click(), row(first));
  await page.until((id) => document.activeElement?.id === 'draft-text' && document.activeElement.closest(`[data-key="br-${id}"]`), first);
  await page.run(() => getSelection().selectAllChildren(document.activeElement));
  await page.call('Input.insertText', { text: 'Yes, that works for me.' });
  await page.click(`${row(first)} [data-action="brief-row-send"]`);
  await page.until(() => /Sending|Sent/.test(document.body.innerText) && !document.querySelector('.bd .bo[data-open]'));
  assert.equal(await page.run(() => location.pathname), '/brief');

  // Opened from the Brief: a labelled way back, to the same place; browser Back does the same.
  const memo = () => page.run(() => document.querySelector('.feed-col .memo').scrollTop);
  // The board fits the window at rest (decision 1); below its 760 px floor it scrolls, and the way back keeps the place.
  await page.resize(1440, 520);
  for (const how of ['button', 'history']) {
    const wanted = await page.run(() => { const m = document.querySelector('.feed-col .memo'); m.scrollTop = m.scrollHeight; return m.scrollTop; });
    assert.ok(wanted > 0, 'the Brief scrolls at this height');
    // O opens the row's mail in Mail, as Open in Mail does.
    await page.run((css) => [...document.querySelectorAll(css)].filter((li) => li.getClientRects().length).at(-1).querySelector('.bo-open').focus({ preventScroll: true }), rows);
    await page.press('o');
    await page.until(() => location.pathname === '/mail');
    await page.until(() => [...document.querySelectorAll('[data-action="back-to-brief"]')].some((b) => b.getClientRects().length && b.innerText.trim() === 'Back to Brief'));
    if (how === 'button') await page.click('[data-action="back-to-brief"]');
    else await page.run(() => history.back());
    await page.until(() => location.pathname === '/brief' && document.querySelector('.feed-col .memo'));
    await page.until((top) => Math.abs(document.querySelector('.feed-col .memo').scrollTop - top) <= 2, wanted).catch(() => {});
    assert.ok(Math.abs((await memo()) - wanted) <= 2, `${how}: ${await memo()} ≠ ${wanted}`);
  }
  assert.deepEqual(page.problems, []);
});
