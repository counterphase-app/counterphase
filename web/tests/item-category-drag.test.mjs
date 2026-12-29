import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { dragPointer } from './drag-pointer.mjs';
import { HOME, startMailPage } from './mail-page-helpers.mjs';
import { openPaper } from './server-reading-helpers.mjs';

const rowFor = (page, title) => page.until((text) => {
  const row = [...document.querySelectorAll('.item-card, [data-feed-type]')].find((one) => one.textContent.includes(text));
  return row && `#${CSS.escape(row.id)}`;
}, title);
const inGroup = (page, row, name) => page.until((css, group) => {
  const el = document.querySelector(css);
  const section = el?.closest('[data-drop-section], [data-group]');
  return (section?.dataset.dropSection || section?.dataset.group) === group;
}, row, name);
const browserFlags = ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
const browserOptions = (token) => ({ before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${token}')` });
const feedSaved = '.feed-saved[data-save-drop]';

const waitForState = (page, id, key, expected) => page.until(async (itemId, field, value) => {
  const token = sessionStorage.getItem('counterphase.web.server.token.v1');
  const response = await fetch('/api/items', { headers: { 'X-Counterphase-Token': token } });
  const item = (await response.json()).items.find((one) => one.id === itemId);
  return item?.[field] === value;
}, id, key, expected);

// The server can expose an intermediate write while the browser still has changes queued.
const waitForWrites = (page) => page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

async function reloadAfterSave(page, pathname) {
  await page.until((path) => location.pathname === path, pathname);
  await waitForWrites(page);
  await page.reload();
}

async function dragTo(page, row, destination, { valid = true } = {}) {
  await dragPointer(page, row, destination, async () => {
    if (valid) await page.until((css) => [...document.querySelectorAll(css)].some((el) => el.classList.contains('is-drop-hover')), destination);
    else assert.equal(await page.run(() => Boolean(document.querySelector('.is-drop-hover'))), false);
  });
  await page.until(() => !document.querySelector('.is-drop-available, .is-drop-hover'));
}

test('Mail drag into an empty Matters now section fails because [data-drop-section="matters"] is not rendered', { skip: NO_BROWSER, timeout: 60000 }, async (t) => {
  const subject = 'Your reservation is ready';
  const app = await startMailPage({ withOffice: false, home: HOME.filter((entry) => entry.subject === subject) });
  t.after(() => app.close());
  await app.until(async () => (await app.call('items')).items.some((item) => item.title === subject));
  const browser = await openBrowser({ flags: browserFlags });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, browserOptions(app.token));
  const row = await rowFor(page, subject);
  await inGroup(page, row, 'recent');
  const matters = '[data-drop-section="matters"]';
  assert.ok(await page.run((css) => Boolean(document.querySelector(css)), matters), 'empty Matters now drop target ([data-drop-section="matters"]) is missing from Mail');
  assert.equal(await page.run((css) => document.querySelector(css).getClientRects().length, matters), 0);
  await dragTo(page, row, matters);
  await inGroup(page, row, 'matters');
  const id = await page.run((css) => document.querySelector(css).dataset.id, row);
  const item = async () => (await app.call('items')).items.find((one) => one.id === id);
  await app.until(async () => (await item())?.sectionChoice === 'matters');
  await page.press('z');
  await inGroup(page, row, 'recent');
  await waitForWrites(page);
  await app.until(async () => !(await item())?.sectionChoice);

  await page.click(`${row} [data-action="select-item"]`);
  await page.click(`[data-reader-toolbar] [data-menu="item"][data-id="${id}"]`);
  assert.ok(await page.run(() => [...document.querySelectorAll('.pop button')].some((el) => el.textContent.includes('Move to Matters now'))), await page.run(() => document.querySelector('.pop')?.innerText));
  await page.run(() => [...document.querySelectorAll('.pop button')].find((el) => el.textContent.includes('Move to Matters now')).focus());
  await page.press('Enter');
  await inGroup(page, row, 'matters');
  await waitForWrites(page);
  await app.until(async () => (await item())?.sectionChoice === 'matters');
  await reloadAfterSave(page, '/mail');
  await inGroup(page, row, 'matters');
  assert.deepEqual(app.home.where(subject), ['INBOX']);
});

test('native Feed drag saves from Cards and List, with undo and reload', { skip: NO_BROWSER, timeout: 60000 }, async (t) => {
  const paper = await openPaper(t, { entries: [{ id: 'boat' }] });
  const browser = await openBrowser({ flags: browserFlags });
  t.after(() => browser.close());
  const page = await browser.page(`${paper.origin}/feed`, browserOptions(paper.token));
  const id = await paper.idOf('About boat');
  const row = await rowFor(page, 'About boat');
  await dragTo(page, row, feedSaved);
  await waitForState(page, id, 'saved', true);
  await page.press('z');
  await waitForState(page, id, 'saved', false);
  await rowFor(page, 'About boat');

  await page.click('[data-action="feed-presentation"][data-view="list"]');
  await page.until((css) => document.querySelector(css)?.dataset.presentation === 'list', row);
  await dragTo(page, row, feedSaved);
  await waitForState(page, id, 'saved', true);
  await page.click(feedSaved);
  await page.until(() => location.pathname === '/library' && document.querySelector('[data-library-list="saved"]'));
  await rowFor(page, 'About boat');
  await reloadAfterSave(page, '/library');
  await rowFor(page, 'About boat');
});
