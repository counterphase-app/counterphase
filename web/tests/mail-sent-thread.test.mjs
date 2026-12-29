import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('an accepted reply appears once in the open conversation before and after Sent sync', { skip: NO_BROWSER, timeout: 45000 }, async (t) => {
  const mail = await startMailPage({ withOffice: false, writing: { undoMs: 500, copiesMs: [3500, 500] } });
  t.after(() => mail.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(mail.origin + '/mail', { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(mail.token)})` });
  await page.until(() => {
    const card = [...document.querySelectorAll('.item-card')].find((el) => el.innerText.includes('book stall'));
    if (card) card.dataset.target = 'book';
    return !!card;
  });
  await page.click('[data-target=book] .item-open, [data-target=book]');
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('book stall'));
  await page.press('r');
  await page.until(() => document.activeElement.id === 'draft-text');
  assert.equal(await page.run(() => document.querySelector('.compose-account')?.textContent), 'Home');
  await page.type('The blue book is ready.');
  await page.until(() => document.querySelector('.compose-save')?.textContent === 'Saved as a draft');
  const copies = () => [...document.querySelectorAll('.past-mail.is-mine')].filter((row) => row.innerText.includes('The blue book is ready.')).length;
  assert.equal(await page.run(copies), 0);
  await page.click('[data-action=draft-send]');
  await page.until(() => document.querySelector('.toast')?.innerText.includes('Sent'));
  await mail.until(async () => (await page.run(copies)) === 1, 3000);
  assert.equal(await page.run(() => document.querySelector('.past-mail.is-mine').dataset.key.startsWith('out-')), true);
  assert.equal(await page.run(copies), 1);
  assert.equal(await page.run(() => Boolean(document.querySelector('.detail-body .replies'))), false);
  await mail.until(() => mail.home.commands.some((line) => /APPEND /i.test(line)));
  await page.until(() => [...document.querySelectorAll('.past-mail.is-mine')].some((row) => !row.dataset.key.startsWith('out-') && row.innerText.includes('The blue book is ready.')));
  assert.equal(await page.run(copies), 1);
  assert.equal(mail.smtp.accepted.length, 1);
  assert.deepEqual(page.problems, []);
});
