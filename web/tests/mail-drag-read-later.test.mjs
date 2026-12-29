/**
 * Mail drag-and-drop between category pills and the "Read later" Saved bucket — synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { laterTimes } from '../src/places/mail/laterTimes.js';
import { mailDropTarget } from '../src/places/mail/drag.js';
import { mailEntries } from '../src/places/mail/actions.js';
import { groupVisibleItems } from '../src/shared/lists.js';
import { createStore } from '../src/state/store.js';
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { startMailPage } from './mail-page-helpers.mjs';
import { dragPointer } from './drag-pointer.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';


const makeMail = (id, extra = {}) => ({
  id,
  kind: 'mail',
  title: `Newsletter ${id}`,
  gist: 'A newsletter gist',
  body: 'A newsletter body',
  author: 'Sender',
  sourceLabel: 'Mail · Test',
  avatarInitials: 'SN',
  avatarTone: 'mail',
  timestampLabel: 'Just now',
  chips: [],
  status: 'active',
  saved: false,
  pinned: false,
  priority: 'normal',
  sortOrder: 1,
  publishedAt: Date.now(),
  userNote: '',
  mail: { box: 'inbox', account: 'mail:test', conversation: id },
  ...extra,
});

test('mailDropTarget maps the three drop pills and refuses everything else', () => {
  const state = { isReadOnly: false, items: [makeMail('mail-n1'), { id: 'read-1', kind: 'reading', title: 'An article', status: 'active' }] };
  const tomorrow = laterTimes()[1].at;
  assert.equal(mailDropTarget(state, 'mail-n1', 'active'), null);
  const later = { items: [makeMail('a', { status: 'later' })] };
  assert.deepEqual(mailDropTarget(later, 'a', 'active'), { method: 'putMailLater', args: ['a', null] });
  const archive = { items: [], mail: { lists: { done: { items: [makeMail('b', { mail: { box: 'archive' } })] } } } };
  assert.deepEqual(mailDropTarget(archive, 'b', 'active'), { method: 'putMail', args: ['b', 'inbox'] });
  assert.equal(mailDropTarget(archive, 'b', 'done'), null);
  assert.deepEqual(mailDropTarget(state, 'mail-n1', 'done'), { method: 'putMail', args: ['mail-n1', 'archive'] });
  assert.deepEqual(mailDropTarget(state, 'mail-n1', 'later'), { method: 'putMailLater', args: ['mail-n1', tomorrow] });
  for (const target of ['drafts', 'sent', 'hidden', 'folder', 'nonsense', undefined, null]) {
    assert.equal(mailDropTarget(state, 'mail-n1', target), null, `target ${String(target)}`);
  }
  for (const box of ['sent', 'drafts', 'unknown']) {
    assert.equal(mailDropTarget({ items: [makeMail('blocked', { mail: { box } })] }, 'blocked', 'saved'), null);
  }
  assert.equal(mailDropTarget({ ...state, isReadOnly: true }, 'mail-n1', 'saved'), null);
  assert.equal(mailDropTarget(state, 'missing', 'active'), null);
  assert.equal(mailDropTarget(state, 'read-1', 'active'), null);
  assert.equal(mailDropTarget({ ...state, isReadOnly: true }, 'mail-n1', 'active'), null);
});

test('a saved newsletter groups under Read later and the mail menu toggles the label', async () => {
  const newsletter = makeMail('mail-n1');
  const topPick = { id: 'tp-1', kind: 'reading', status: 'active', saved: true, savedBucket: 'top-picks', publishedAt: 1, sortOrder: 1 };
  const groups = groupVisibleItems('saved', 'all', [{ ...newsletter, saved: true, savedBucket: 'read-later' }, topPick]);
  assert.equal(groups[0].id, 'read-later');
  assert.deepEqual(groups[0].items.map((i) => i.id), ['mail-n1']);
  assert.equal(groups.find((g) => g.id === 'top-picks').items.some((i) => i.id === 'mail-n1'), false);
  assert.equal(groupVisibleItems('saved', 'all', [topPick]).some((g) => g.id === 'read-later'), false);

  const store = createStore(createDemoAdapter({ storage: null, seedItems: [newsletter] }));
  await store.init();
  const base = () => ({ ...store.getState(), mail: { isOn: true, details: {}, folders: [], lists: {} } });
  const labels = (st, it) => mailEntries({ store, state: st, el: { closest: () => null }, item: it }).filter((e) => e && e.label).map((e) => e.label);

  let state = base();
  assert.ok(labels(state, state.items.find((i) => i.id === 'mail-n1')).includes('Save'));
  assert.ok(!labels(state, makeMail('mail-ghost')).includes('Save'));

  store.toggleReadLater('mail-n1');
  state = base();
  assert.ok(labels(state, state.items.find((i) => i.id === 'mail-n1')).includes('Remove from Saved'));
});

// The page holds a reload back while a write is on its way.
const waitForWrites = (page) => page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

async function openSaved(page, absentTitle) {
  await page.click('.hd [data-section="feed"], .nav-list [data-section="feed"]');
  await page.until(() => location.pathname === '/feed' && !new URLSearchParams(location.search).has('show'));
  if (absentTitle) {
    assert.equal(await page.run((subject) => [...document.querySelectorAll('.item-card, [data-action="select-item"]')].some((row) => row.textContent.includes(subject)), absentTitle), false);
  }
  await page.click('.feed-saved[data-action="open-library"]');
  await page.until(() => location.pathname === '/library');
}

async function openMailBox(page, label) {
  await page.click('[data-menu="mailAccounts"]');
  await page.until((name) => [...document.querySelectorAll('.pop button')].some((el) => el.textContent.includes(name)), label);
  await page.run((name) => [...document.querySelectorAll('.pop button')].find((el) => el.textContent.includes(name)).click(), label);
}

test('browser: save a mail from its toolbar and reload Library', { skip: NO_BROWSER, timeout: 60000 }, async (t) => {
  const app = await startMailPage({ withOffice: false });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  const subject = 'Letter from the clinic';
  const waitMail = () => page.until((s) => [...document.querySelectorAll('.item-card')].some((row) => row.draggable && row.textContent.includes(s)), subject);
  await waitMail();
  await page.run((s) => [...document.querySelectorAll('.item-card')].find((el) => el.textContent.includes(s)).querySelector('[data-action="select-item"]').click(), subject);
  await page.until((s) => document.querySelector('.detail-title')?.textContent.includes(s), subject);
  await page.click('[data-mail-toolbar] [data-action="mail-newsletter-save"]');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Saved'));
  await openSaved(page);
  const saved = () => page.until((s) => document.querySelector('[data-library-list="saved"]')?.textContent.includes(s), subject);
  await saved();
  await waitForWrites(page);
  await page.reload();
  await saved();
  assert.deepEqual(page.problems, []);
});

test('browser: keep an archived message outside the feed, reopen it and undo removal', { skip: NO_BROWSER, timeout: 60000 }, async (t) => {
  const app = await startMailPage({ withOffice: false });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  const subject = 'Keys of the boat shed';
  const open = async () => {
    await page.until((s) => [...document.querySelectorAll('[data-action="select-item"]')].some((el) => el.textContent.includes(s)), subject);
    await page.run((s) => [...document.querySelectorAll('[data-action="select-item"]')].find((el) => el.textContent.includes(s)).click(), subject);
    await page.until((s) => document.querySelector('.detail-title')?.textContent.includes(s), subject);
  };
  const save = '[data-reader-toolbar] [data-action="mail-newsletter-save"]';
  await page.until(() => document.querySelector('[data-menu="mailAccounts"]'));
  await openMailBox(page, 'Archived');
  await open();
  await page.click(save);
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Saved'));
  await openSaved(page, subject);
  const saved = () => page.until((s) => document.querySelector('[data-library-list="saved"]')?.textContent.includes(s), subject);
  await saved();
  await open();
  const id = await page.run(() => new URLSearchParams(location.search).get('item'));
  assert.ok(id);
  await page.goTo(`${app.origin}/saved?item=${encodeURIComponent(id)}`);
  await page.until((item) => location.pathname === '/library' && new URLSearchParams(location.search).get('item') === item, id);
  await saved();
  await page.until((s) => document.querySelector('.detail-title')?.textContent.includes(s), subject);
  await page.click(save);
  await page.until((s) => !document.querySelector('[data-library-list="saved"]')?.textContent.includes(s), subject);
  const savedOnServer = async () => (await app.call('items')).modules.mail.readLater?.some((mail) => mail.id === id) === true;
  await app.until(async () => !await savedOnServer());
  await page.press('z');
  await saved();
  await app.until(savedOnServer);
  await waitForWrites(page);
  await page.reload();
  await saved();
  assert.deepEqual(app.home.where(subject), ['Archive']);
  assert.deepEqual(page.problems, []);
});
