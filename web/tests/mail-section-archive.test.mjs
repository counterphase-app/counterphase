import test from 'node:test';
import assert from 'node:assert/strict';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, letter, startMailPage } from './mail-page-helpers.mjs';

const offers = ['Flash sale on shoes', 'Weekly clearance offers'];
const offer = (subject, ago) => ({ from: 'Shop offers <offers@shop.example>', subject, ago, text: 'Use this voucher for 15% off.' });
const promotionGroup = '[data-group="held-promotion"]';
const heading = `${promotionGroup} .group-fold`;
const unrelated = { from: 'Sam <sam@example.org>', subject: 'Can you bring the keys?', ago: 4, text: 'Could you bring the keys for the hall?' };

async function open(t, { before = '' } = {}) {
  const app = await startMailPage({
    home: [...offers.map((subject, i) => offer(subject, i + 1)), unrelated],
    withOffice: false,
    modules: [aiStandIn(({ prompt }) => {
      const { mails = [] } = JSON.parse(prompt);
      return { tokens: [10, 10], text: JSON.stringify({ items: mails.map(({ n, subject }) => ({
        n, group: subject === unrelated.subject ? 'reply' : 'news',
        category: subject === unrelated.subject ? 'other' : 'promotion',
        line: 'An account update.',
      })) }) };
    })],
  });
  t.after(() => app.close());
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); ${before}` });
  await page.until((css) => document.querySelector(css)?.querySelector('.group-count')?.textContent === '2', heading);
  await page.click('.mail-lower-priority > summary');
  return { app, page };
}

test('E archives only the focused collapsed Promotions section, with Undo', { skip: NO_BROWSER }, async (t) => {
  const { app, page } = await open(t);
  assert.equal(await page.run((css) => document.querySelector(css).getAttribute('aria-expanded'), heading), 'false');
  const pointer = await page.run((css) => {
    const { x, y, width, height } = document.querySelector(css).getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  }, heading);
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pointer });
  const { items } = await app.call('items');
  const unrelatedId = items.find(({ title }) => title === unrelated.subject).id;
  await page.click(`[data-action="select-item"][data-id="${unrelatedId}"]`);
  await page.press('e');
  await app.until(() => app.home.where(unrelated.subject).join() === 'Archive');
  assert.ok(offers.every((title) => app.home.where(title).join() === 'INBOX'));
  await page.press('z');
  await app.until(() => app.home.where(unrelated.subject).join() === 'INBOX');

  // A focused text field keeps E, even with the section under the pointer.
  await page.run(() => {
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
  });
  await page.press('e');
  assert.equal(await page.run(() => document.activeElement.value), 'e');
  assert.ok(offers.every((title) => app.home.where(title).join() === 'INBOX'));
  await page.run(() => document.activeElement.remove());
  await page.run((css) => { document.querySelector('.mail-lower-priority').open = true; document.querySelector(css).focus(); }, heading);
  await page.press('e');
  await page.until(() => document.querySelector('.pop')?.textContent.includes('Archive 2 conversations'));
  await page.press('Enter');
  await page.until(() => /Archived 2 conversations/.test(document.querySelector('.toast')?.textContent || ''));
  await app.until(() => offers.every((title) => app.home.where(title).join() === 'Archive'));
  assert.deepEqual(app.home.where(unrelated.subject), ['INBOX']);
  await page.until((css) => !document.querySelector(css), promotionGroup);
  assert.equal(await page.run(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'e', repeat: true, bubbles: true, cancelable: true,
  }))), false);
  await page.press('z');
  await app.until(() => offers.every((title) => app.home.where(title).join() === 'INBOX'));
  await page.until((css) => document.querySelector(css)?.querySelector('.group-count')?.textContent === '2', heading);

  // The equivalent action uses the same target. A mailbox refusal brings both rows back.
  app.home.refuse = /^UID MOVE/;
  const button = `${promotionGroup} [data-action="mail-archive-all"]`;
  await page.run((css) => { document.querySelector('.mail-lower-priority').open = true; document.querySelector(css).click(); }, button);
  await page.until(() => document.querySelector('.pop')?.textContent.includes('Archive 2 conversations'));
  await page.press('Enter');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Your mailbox refused this.'));
  await page.until((css) => document.querySelector(css)?.querySelector('.group-count')?.textContent === '2', heading);
  assert.ok(offers.every((title) => app.home.where(title).join() === 'INBOX'));
  assert.deepEqual(app.home.where(unrelated.subject), ['INBOX']);
});

test('archived individual promotions kept in the Brief stay out of Inbox after refresh and reopen', { skip: NO_BROWSER }, async (t) => {
  const { app, page } = await open(t);
  const initial = await app.call('items');
  const kept = initial.items.filter(({ title }) => offers.includes(title));
  assert.equal(kept.length, 2);
  await app.call('items/state', { changes: kept.map(({ id }) => ({ id, briefDay: 'today' })) });
  await page.run((css) => document.querySelector(css).click(), heading);
  await page.until((css) => document.querySelector(css)?.getAttribute('aria-expanded') === 'true', heading);
  for (const { id, title } of kept) {
    const row = `${promotionGroup} [data-action="select-item"][data-id="${id}"]`;
    await page.until((css) => document.querySelector(css), row);
    await page.run((css) => document.querySelector(css).click(), row);
    await page.until((title) => document.querySelector('.detail-title')?.textContent.includes(title), title);
    await page.press('e');
    await app.until(() => app.home.where(title).join() === 'Archive');
    await page.until((css) => !document.querySelector(css), row);
  }
  await app.call('mail/refresh', { ids: [(await app.call('mail/accounts')).accounts[0].id] });
  await page.goTo(`${app.origin}/mail`);
  await page.until(() => document.querySelector('[data-group="matters"]'));
  assert.equal(await page.run((css) => Boolean(document.querySelector(css)), promotionGroup), false);
  const archived = (await app.call('items')).items.filter(({ title }) => offers.includes(title));
  assert.equal(archived.length, 2);
  assert.ok(archived.every(({ briefDay, mail }) => briefDay && mail.box === 'archive'));

  const arrived = offer('A new flash sale', 0);
  app.home.messages.push(letter(arrived, 20));
  await app.call('mail/refresh', { ids: [(await app.call('mail/accounts')).accounts[0].id] });
  await page.goTo(`${app.origin}/mail`);
  await page.until((css) => document.querySelector(css)?.querySelector('.group-count')?.textContent === '1', heading);
  assert.deepEqual(app.home.where(arrived.subject), ['INBOX']);
});

test('an older poll delivered after archive cannot restore the Promotions section', { skip: NO_BROWSER }, async (t) => {
  const { app, page } = await open(t, { before: `
    const realFetch = window.fetch;
    window.fetch = async (url, options) => {
      const pathname = new URL(url, location.href).pathname;
      if (pathname === '/api/mail/act') {
        const response = await realFetch(url, options);
        window.sawArchiveReceipt = true;
        return response;
      }
      if (pathname !== '/api/items') return realFetch(url, options);
      const hold = window.holdNextItems;
      if (hold) {
        window.holdNextItems = false;
        const headers = new Headers(options?.headers);
        headers.delete('X-Counterphase-Revision');
        const response = await realFetch(url, { ...options, headers });
        return new Promise((resolve) => { window.releaseItems = () => resolve(response); });
      }
      return realFetch(url, options);
    };
  ` });
  await page.run(() => {
    window.holdNextItems = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.until(() => typeof window.releaseItems === 'function');
  await page.run((css) => { document.querySelector('.mail-lower-priority').open = true; document.querySelector(css).focus(); }, heading);
  await page.press('e');
  await page.until(() => document.querySelector('.pop')?.textContent.includes('Archive 2 conversations'));
  await page.press('Enter');
  await app.until(() => offers.every((title) => app.home.where(title).join() === 'Archive'));
  await page.until((css) => window.sawArchiveReceipt && !document.querySelector(css), promotionGroup);
  await page.run(async () => {
    window.releaseItems();
    // Give the held fetch and its render a turn to finish.
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  assert.equal(await page.run((css) => Boolean(document.querySelector(css)), promotionGroup), false);
});
