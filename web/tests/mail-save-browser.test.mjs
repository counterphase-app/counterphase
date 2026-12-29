/**
 * Shipped-server browser tests for saving mail (newsletters and non-newsletter mail):
 * toolbar Save button (including auto-selected after archiving the mail above),
 * row's own Save control, Save keyboard shortcut (`b`), screen-order next selection,
 * Feed › Saved visibility across reload, and Undo. Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { MAILS, NEWSLETTERS, startParityWorld } from './production-parity-fixture.mjs';

const options = { skip: !CHROME, timeout: 120_000 };

async function openMail(t, extra = {}) {
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const server = await startParityWorld(t, { mails: [...MAILS, ...NEWSLETTERS], stories: [], events: false, ...extra });
  const page = await browser.page(null, {
    width: 1440,
    height: 900,
    before: `(() => {
      if (location.origin !== ${JSON.stringify(server.origin)}) return;
      localStorage.clear();
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
    })();`,
  });
  await page.goTo(`${server.origin}/mail`);
  await page.until(() => Boolean(document.querySelector('.route-design.app')));
  await page.until(() => document.querySelectorAll('.mail-shelf article.item-card').length >= 3);
  return { server, page };
}

async function openFeedSaved(page) {
  await page.click('.hd [data-section="feed"], .nav-list [data-section="feed"]');
  await page.until(() => location.pathname === '/feed');
  await page.click('.feed-saved[data-action="open-library"]');
  await page.until(() => location.pathname === '/library');
}

async function visibleNewsletterIds(page) {
  return page.run(() => [...document.querySelectorAll('.mail-shelf > .mail-shelf-grid > article.item-card')].map((el) => el.dataset.id));
}

test('toolbar Save works on an auto-selected newsletter, leaves inbox, selects next, shows Saved in Feed › Saved, and undoes', options, async (t) => {
  const { server, page } = await openMail(t);
  const shelfIds = await visibleNewsletterIds(page);
  assert.ok(shelfIds.length >= 3, `expected at least 3 visible newsletters, got ${shelfIds.length}`);
  const [nl0, nl1, nl2] = shelfIds;

  // Open nl0, then archive it so nl1 becomes auto-selected in the reader without being clicked directly.
  await page.click(`.mail-shelf .open[data-id="${nl0}"]`);
  await page.until((id) => Boolean(document.querySelector(`[data-reader-toolbar] [data-action="mail-newsletter-save"][data-id="${id}"]`)), nl0);
  await page.click(`[data-reader-toolbar] [data-action="done"][data-id="${nl0}"]`);
  await page.until((id) => Boolean(document.querySelector(`[data-reader-toolbar] [data-action="mail-newsletter-save"][data-id="${id}"]`)), nl1);

  // Press toolbar Save on auto-selected nl1.
  await page.click(`[data-reader-toolbar] [data-action="mail-newsletter-save"][data-id="${nl1}"]`);
  await page.until(() => document.querySelector('.toast')?.textContent?.includes('Saved'));
  await page.until((id) => !document.querySelector(`.mail-shelf article.item-card[data-id="${id}"]`), nl1);
  // Next newsletter in screen order (nl2) is now selected and open in the reader.
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, nl2);
  await page.until((id) => Boolean(document.querySelector(`[data-reader-toolbar] [data-action="mail-newsletter-save"][data-id="${id}"]`)), nl2);

  // Server persisted saved + read-later bucket.
  await server.until(async () => {
    const item = (await server.call('items')).items.find((one) => one.id === nl1);
    return item?.saved === true && item?.savedBucket === 'read-later';
  });

  // Press Undo on a second toolbar Save (nl2): returns nl2 to inbox and clears saved on server.
  await page.click(`[data-reader-toolbar] [data-action="mail-newsletter-save"][data-id="${nl2}"]`);
  await page.until((id) => !document.querySelector(`.mail-shelf article.item-card[data-id="${id}"]`), nl2);
  await page.click('.toast [data-action="undo"]');
  await page.until((id) => Boolean(document.querySelector(`.mail-shelf article.item-card[data-id="${id}"]`)), nl2);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, nl2);
  await server.until(async () => {
    const item = (await server.call('items')).items.find((one) => one.id === nl2);
    return item?.saved === false && !item?.savedBucket;
  });

  // nl1 appears under Library › Saved with toolbar button showing Saved, and survives reload.
  const nl1Title = (await server.call('items')).items.find((one) => one.id === nl1).title;
  await openFeedSaved(page);
  await page.until((title) => document.querySelector('[data-group="saved"]')?.textContent?.includes(title), nl1Title);
  await page.run((id) => document.querySelector(`[data-group="saved"] [data-action="select-item"][data-id="${id}"]`)?.click(), nl1);
  await page.until((id) => {
    const btn = document.querySelector(`[data-action="mail-newsletter-save"][data-id="${id}"]`);
    return btn && btn.textContent.trim() === 'Saved' && btn.getAttribute('aria-pressed') === 'true';
  }, nl1);
  await page.reload();
  await page.until((title) => document.querySelector('[data-group="saved"]')?.textContent?.includes(title), nl1Title);
  assert.deepEqual(page.problems, []);
});

test('row Save control saves both newsletter and non-newsletter mail, leaves inbox, selects next, and lists in Feed › Saved', options, async (t) => {
  const { server, page } = await openMail(t);
  const [nl0, nl1] = await visibleNewsletterIds(page);

  // Select nl0 and click the row's own Save button.
  await page.click(`.mail-shelf .open[data-id="${nl0}"]`);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, nl0);
  await page.run((id) => document.querySelector(`article.item-card[data-id="${id}"] .tray-btn[data-action="save"]`).click(), nl0);
  await page.until(() => document.querySelector('.toast')?.textContent?.includes('Saved'));
  await page.until((id) => !document.querySelector(`article.item-card[data-id="${id}"]`), nl0);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, nl1);

  // Now save a non-newsletter mail via its row Save button.
  const items = (await server.call('items')).items;
  const personMail = items.find((one) => one.title === MAILS[0].subject);
  const secondPersonMail = items.find((one) => one.title === MAILS[1].subject);
  assert.ok(personMail && secondPersonMail);
  await page.click(`article.item-card[data-id="${personMail.id}"] .open`);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, personMail.id);
  await page.run((id) => document.querySelector(`article.item-card[data-id="${id}"] .tray-btn[data-action="save"]`).click(), personMail.id);
  await page.until((id) => !document.querySelector(`article.item-card[data-id="${id}"]`), personMail.id);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, secondPersonMail.id);

  await server.until(async () => {
    const cur = (await server.call('items')).items;
    const a = cur.find((one) => one.id === nl0);
    const b = cur.find((one) => one.id === personMail.id);
    return a?.saved && a?.savedBucket === 'read-later' && b?.saved && b?.savedBucket === 'read-later';
  });

  // Both appear in Library › Saved.
  const nl0Title = items.find((one) => one.id === nl0).title;
  await openFeedSaved(page);
  await page.until((t1, t2) => {
    const text = document.querySelector('[data-group="saved"]')?.textContent || '';
    return text.includes(t1) && text.includes(t2);
  }, nl0Title, personMail.title);
  assert.deepEqual(page.problems, []);
});

test('Save keyboard shortcut (b) agrees for newsletter and non-newsletter mail with Undo', options, async (t) => {
  const { server, page } = await openMail(t);
  const [nl0, nl1] = await visibleNewsletterIds(page);

  // Select nl0 and press Save shortcut (b).
  await page.click(`.mail-shelf .open[data-id="${nl0}"]`);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, nl0);
  await page.press('b');
  await page.until(() => document.querySelector('.toast')?.textContent?.includes('Saved'));
  await page.until((id) => !document.querySelector(`article.item-card[data-id="${id}"]`), nl0);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, nl1);

  // Select a non-newsletter mail and press Save shortcut (b).
  const items = (await server.call('items')).items;
  const personMail = items.find((one) => one.title === MAILS[0].subject);
  const secondPersonMail = items.find((one) => one.title === MAILS[1].subject);
  await page.click(`article.item-card[data-id="${personMail.id}"] .open`);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, personMail.id);
  await page.press('b');
  await page.until((id) => !document.querySelector(`article.item-card[data-id="${id}"]`), personMail.id);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, secondPersonMail.id);

  // Undo restores the non-newsletter mail to Mail Inbox and clears its saved state.
  await page.press('z');
  await page.until((id) => Boolean(document.querySelector(`article.item-card[data-id="${id}"]`)), personMail.id);
  await page.until((id) => document.querySelector('.item-card.is-selected')?.dataset?.id === id, personMail.id);

  await server.until(async () => {
    const cur = (await server.call('items')).items;
    const a = cur.find((one) => one.id === nl0);
    const b = cur.find((one) => one.id === personMail.id);
    return a?.saved === true && a?.savedBucket === 'read-later' && b?.saved === false && !b?.savedBucket;
  });

  // nl0 is in Library › Saved; undone personMail is not.
  const nl0Title = items.find((one) => one.id === nl0).title;
  await openFeedSaved(page);
  await page.until((title) => document.querySelector('[data-group="saved"]')?.textContent?.includes(title), nl0Title);
  const savedText = await page.run(() => document.querySelector('[data-group="saved"]')?.textContent || '');
  assert.ok(!savedText.includes(personMail.title));
  assert.deepEqual(page.problems, []);
});
