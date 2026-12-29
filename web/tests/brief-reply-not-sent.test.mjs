/** Tester run 7: a reply sent from the Brief that the mail server refused says so on its row, keeps the draft and sends again. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('a refused reply from a Brief row says “Not sent” with the reason, keeps the draft and offers Send again', { skip: NO_BROWSER }, async (t) => {
  const app = await startMailPage({ writing: { undoMs: 300 } });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, {
    width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const rows = '[aria-labelledby="part-needs"] .br';
  await page.until((css) => [...document.querySelectorAll(css)].some((li) => li.getClientRects().length), rows);
  const first = await page.run((css) => [...document.querySelectorAll(css)].find((li) => li.getClientRects().length).dataset.id, rows);
  const row = `[data-key="br-${first}"]`;

  // The mail server refuses the sender, as a server does for an address it does not allow.
  app.smtp.refuse.from = '550 5.7.1 Sender not allowed';
  await page.run((css) => document.querySelector(`${css} .btr [data-action="brief-row-reply"]`).click(), row);
  await page.until((id) => document.activeElement?.id === 'draft-text' && document.activeElement.closest(`[data-key="br-${id}"]`), first);
  await page.run(() => getSelection().selectAllChildren(document.activeElement));
  await page.call('Input.insertText', { text: 'Yes, Thursday works for me.' });
  await page.click(`${row} [data-action="brief-row-send"]`);

  // The row closes while the mail can still be undone, then says it was not sent, with the reason, where it stands.
  const flag = `${row}.is-unsent .bun`;
  await page.until((css) => document.querySelector(css)?.textContent.trim().startsWith('Not sent:'), flag);
  assert.equal(await page.run((css) => document.querySelector(css).textContent.trim(), flag), 'Not sent: Your mail server does not let you send from this address.');
  assert.equal(await page.run((css) => document.querySelector(`${css} [data-action="brief-row-again"]`)?.textContent.trim(), row), 'Send again');
  assert.equal(app.smtp.accepted.length, 0);

  // Opened, the row has the draft as written, the reason, and Send again.
  await page.click(`${row} .bo-open`);
  await page.until((id) => document.querySelector(`.bo[data-id="${id}"] #draft-text`), first);
  const opened = `.bo[data-id="${first}"]`;
  assert.match(await page.run((css) => document.querySelector(`${css} #draft-text`).innerText, opened), /Yes, Thursday works for me\./);
  assert.match(await page.run((css) => document.querySelector(`${css} .bo-problem`).textContent, opened), /^Not sent: Your mail server/);
  assert.equal(await page.run((css) => document.querySelector(`${css} [data-action="brief-row-send"]`).textContent.trim(), opened), 'Send again');
  await page.click(`${opened} [data-action="brief-row-close"]`);
  await page.until((css) => document.querySelector(css), `${row}.is-unsent`);

  // The server allows it now: Send again on the row sends the same draft, and the flag goes.
  app.smtp.refuse = {};
  await page.click(`${row} [data-action="brief-row-again"]`);
  await page.until(() => document.body.innerText.includes('Sending') || document.body.innerText.includes('Sent'));
  await app.until(() => app.smtp.accepted.length === 1);
  assert.match(app.smtp.accepted[0].raw, /Yes, Thursday works for me\./);
  await page.until((css) => !document.querySelector(css), `${row}.is-unsent`);
  assert.deepEqual(page.problems, []);
});
