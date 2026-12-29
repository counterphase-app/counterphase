import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('Settings switches the Brief off across a reload and back on without disabling mail', { skip: NO_BROWSER }, async (t) => {
  const app = await startMailPage({ withOffice: false });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/settings#brief.parts`, {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const open = async () => {
    await page.until(() => Boolean(document.querySelector('#module-today')));
  };
  const enabled = async () => Boolean((await app.call('items')).modules.brief.greeting);
  await open();
  assert.equal(await enabled(), true);
  await page.click('#module-today');
  await app.until(async () => !(await enabled()));
  await page.run(() => location.reload());
  await open();
  await page.until(() => document.querySelector('#module-today')?.getAttribute('aria-checked') === 'false');
  await page.click('nav[aria-label="Places"] [data-section="mail"]');
  await page.until(() => location.pathname === '/mail' && document.querySelector('.item-card'));
  const snapshot = await app.call('items');
  assert.ok(snapshot.items.some((item) => item.kind === 'mail'));
  assert.deepEqual(Object.keys(snapshot.modules.brief), ['choices']);
  await page.goTo(`${app.origin}/settings#brief.parts`);
  await open();
  await page.click('#module-today');
  await app.until(enabled);
  await page.until(() => document.querySelector('#module-today')?.getAttribute('aria-checked') === 'true');
  assert.deepEqual(page.problems, []);
});
