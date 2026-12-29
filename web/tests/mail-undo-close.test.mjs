// Test 8.1: a mail that was archived and given back with Undo was gone from the list for good, once in a few runs.
// The page sent the Undo only once the server had answered the archive, which waits for the mailbox (up to 4 seconds).
// A page that was closed in that time never sent it: the mail stayed in Archive. Undo now names the change by a key
// the page chose, so it goes out at once, and the server takes the change back even if the Undo comes first.
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Three mails, so that none is archived more than twice in the page test.
const SUBJECTS = ['Your reservation is ready', 'Today’s lesson moves to lane 4', 'Letter from the clinic'];

async function inboxItem(app, title) {
  return app.until(async () => (await app.call('items')).items.find((item) => item.title === title && item.mail?.box === 'inbox'));
}

async function settled(app, title, id) {
  await app.until(() => app.home.where(title).join() === 'INBOX');
  await app.until(async () => (await app.call('items')).items.some((item) => item.id === id && item.mail?.box === 'inbox'));
  // Nothing is left on its way to the mailbox that could take it away again.
  await app.until(async () => !(await app.call('mail/changes')).changes?.some(({ state }) => state === 'waiting' || state === 'sending'));
  assert.deepEqual(app.home.where(title), ['INBOX']);
}

test('Undo sent with the key of an archive, before its answer, brings the mail back every time', { timeout: 120_000 }, async (t) => {
  const app = await startMailPage({ withOffice: false });
  t.after(() => app.close());
  const { accounts: [account] } = await app.call('mail/accounts');
  for (let round = 0; round < 30; round += 1) {
    const title = SUBJECTS[round % SUBJECTS.length];
    const { id } = await inboxItem(app, title);
    const key = `round-${round}`;
    const archived = app.call('mail/act', { ids: [id], to: 'archive', includeArchived: true, key });
    // The Undo before, while and after the mailbox has the archive, with a check of the mailbox at either side of it.
    const check = round % 3 === 0 ? app.call('mail/refresh', { ids: [account.id] }) : null;
    await pause([0, 2, 10, 40, 120][round % 5]);
    const undone = app.call('mail/undo', { key });
    const checkAfter = round % 3 === 1 ? app.call('mail/refresh', { ids: [account.id] }) : null;
    const [answer, back] = await Promise.all([archived, undone, check, checkAfter]);
    assert.notEqual(answer.state, 'refused', `round ${round}`);
    assert.notEqual(back.state, 'refused', `round ${round}`);
    await settled(app, title, id);
  }
});

test('an Undo whose archive never came is refused, and nothing moves', async (t) => {
  const app = await startMailPage({ withOffice: false });
  t.after(() => app.close());
  const started = Date.now();
  await assert.rejects(app.call('mail/undo', { key: 'never-sent' }), /can no longer be undone/);
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual(app.home.where(SUBJECTS[0]), ['INBOX']);
});

test('closing the page just after Undo of an archive leaves the mail in the Inbox', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const app = await startMailPage({ withOffice: false });
  t.after(() => app.close());
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  for (let round = 0; round < 6; round += 1) {
    const title = SUBJECTS[round % SUBJECTS.length];
    const { id } = await inboxItem(app, title);
    // The answer to the archive comes late, as from a slow mailbox, so the Undo is always clicked before it.
    const page = await browser.page(`${app.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}');
      const realFetch = window.fetch;
      window.fetch = (url, options) => String(url).includes('/api/mail/act')
        ? realFetch(url, options).then((answer) => new Promise((resolve) => setTimeout(() => resolve(answer), 1500)))
        : realFetch(url, options);` });
    try {
      await page.until((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`), id);
      await page.run((id) => [...document.querySelectorAll(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)]
        .find((node) => !node.hasAttribute('aria-label') && node.getClientRects().length).click(), id);
      // The toolbar can still be folding what does not fit: the visible Archive button, after two frames.
      await page.until(() => [...document.querySelectorAll('[data-reader-toolbar] [data-action="done"]')]
        .some((node) => node.textContent.includes('Archive') && node.getClientRects().length));
      await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.run(() => [...document.querySelectorAll('[data-reader-toolbar] [data-action="done"]')]
        .find((node) => node.textContent.includes('Archive') && node.getClientRects().length).click());
      await page.until(() => document.querySelector('.toast')?.textContent.includes('Archived'));
      await page.click('.toast [data-action="undo"]');
      await pause([0, 30, 150][round % 3]);
    } catch (error) {
      t.diagnostic(`round ${round}: ${await page.run(() => document.querySelector('.toast')?.textContent.replace(/\s+/g, ' '))}`);
      throw error;
    } finally {
      await page.close();
    }
    await settled(app, title, id);
  }
});
