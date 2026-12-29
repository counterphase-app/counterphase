/** Test 8.1: what was typed in a reply on a Brief row was gone after leaving the Brief, because it reached the draft only on Send. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('a reply typed on a Brief row is kept as it is typed: after Mail, and after the page is opened again', { skip: NO_BROWSER }, async (t) => {
  const app = await startMailPage();
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, {
    width: 1440, height: 800, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const rows = '[aria-labelledby="part-needs"] .br';
  await page.until((css) => [...document.querySelectorAll(css)].some((li) => li.getClientRects().length), rows);
  const id = await page.run((css) => [...document.querySelectorAll(css)].find((li) => li.getClientRects().length).dataset.id, rows);
  const field = `[data-key="br-${id}"] #draft-text`;
  const text = () => page.run((css) => document.querySelector(css).innerText.trim(), field);
  const openReply = async () => {
    await page.until((id) => document.querySelector(`[data-key="br-${id}"] .btr [data-action="brief-row-reply"]`), id);
    await page.run((id) => document.querySelector(`[data-key="br-${id}"] .btr [data-action="brief-row-reply"]`).click(), id);
    await page.until((css) => document.activeElement?.matches(css), field);
  };

  await openReply();
  await page.run(() => getSelection().selectAllChildren(document.activeElement));
  // Typed in two goes, as a person does: the field keeps its place and the words in between.
  await page.call('Input.insertText', { text: 'Yes, Friday ' });
  await page.call('Input.insertText', { text: 'works for me.' });
  assert.equal(await text(), 'Yes, Friday works for me.');
  assert.equal(await page.run((css) => document.activeElement === document.querySelector(css), field), true);

  // To Mail and back: the reply is there as it was left.
  await page.run(() => document.querySelector('.bd-x, [data-action="brief-row-close"]')?.click());
  await page.run(() => { history.pushState(null, '', '/mail'); dispatchEvent(new PopStateEvent('popstate')); });
  await page.until(() => location.pathname === '/mail' && document.querySelector('[data-part="list"]'));
  await page.run(() => history.back());
  await page.until(() => location.pathname === '/brief');
  await openReply();
  assert.equal(await text(), 'Yes, Friday works for me.');

  // Saved on the server too: the page opened again finds it.
  await page.until(() => !/Saving/.test(document.body.innerText));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await page.goTo(`${app.origin}/brief`);
  await openReply();
  assert.equal(await text(), 'Yes, Friday works for me.');
  assert.deepEqual(page.problems, []);
});
