import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';

const mode = '[data-action="mail-select-mode"]';
const count = '.mail-selection-count';
const bulk = (kind) => `[data-action="mail-act-selected"][data-id="${kind}"]`;
const mail = (subject, ago, headers = {}) => ({
  from: 'Ames <ames@example.test>', subject, ago, headers, text: 'A synthetic message.',
});

async function open(t, options = {}, width = 1440) {
  const app = await startMailPage({ withOffice: false, ...options });
  t.after(() => app.close());
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  await page.until(() => Boolean(document.querySelector('[data-mail-selectable]')));
  return { app, page };
}

const click = (page, selector) => page.run((css) => document.querySelector(css).click(), selector);
const enterSelection = async (page) => {
  await page.click('[data-menu="mailAccounts"]');
  await page.run(() => [...document.querySelectorAll('.pop button')].find((button) => button.querySelector('b')?.textContent === 'Select').click());
};
const selected = (page, n) => page.until((css, expected) => document.querySelector(css)?.textContent === expected, count, `${n} selected`);
const inboxIs = (app, names, box) => app.until(() => names.every((name) => app.home.where(name).join() === box));
const rowClick = (page, subject, modifiers = {}) => page.run((title, keys) => {
  const row = [...document.querySelectorAll('[data-mail-selectable]')].find((item) => item.querySelector('.mrs, .mq, .nlt').textContent.includes(title));
  row.focus();
  row.dispatchEvent(new MouseEvent('click', { ...keys, bubbles: true, cancelable: true }));
}, subject, modifiers);

test('inbox modifiers and keyboard select shown rows, confirm Needs you, and archive with one Undo', { skip: NO_BROWSER }, async (t) => {
  const shown = ['A reply to send', 'First update', 'Second update'];
  const hidden = ['Third update', 'Fourth update', 'Fifth update', 'A folded notice'];
  const folded = hidden.at(-1);
  const appOptions = {
    home: [...shown, ...hidden].map((name, i) => ({ ...mail(name, i + 1), ...(name === shown[0] ? { text: 'Could you please confirm the booking?' } : {}) })),
    modules: [aiStandIn(({ prompt }) => {
      const { mails = [] } = JSON.parse(prompt);
      return { tokens: [10, 10], text: JSON.stringify({ items: mails.map(({ n, subject }) => ({
        n, lane: subject === shown[0] ? 'matters' : subject === folded ? 'held' : 'recent',
        group: subject === shown[0] ? 'reply' : subject === folded ? 'rest' : 'good',
        category: subject === folded ? 'promotion' : 'other',
        line: 'Synthetic update.',
      })) }) };
    })],
  };
  const { app, page } = await open(t, appOptions);
  await page.until(() => document.querySelectorAll('.mail-knowing .item-card').length === 5);
  await rowClick(page, shown[0], { metaKey: true });
  await rowClick(page, shown[1], { shiftKey: true });
  await selected(page, 2);
  await page.press('ArrowDown', { shift: true });
  await selected(page, 3);
  await page.press('ArrowUp', { shift: true });
  await selected(page, 2);
  await rowClick(page, shown[2], { ctrlKey: true });
  await selected(page, 3);

  await page.press('e');
  await page.until(() => document.querySelector('.pop')?.textContent.includes('Archive'));
  await page.press('Escape');
  await selected(page, 3);
  await inboxIs(app, shown, 'INBOX');
  await page.press('e');
  await page.press('Enter');
  await inboxIs(app, shown, 'Archive');
  await inboxIs(app, hidden, 'INBOX');
  assert.equal(await page.run((css) => document.querySelector(css)?.textContent || '', count), '');
  await page.press('z');
  await inboxIs(app, shown, 'INBOX');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Back in Inbox'));
  assert.equal(await page.run(() => document.querySelector('.toast [data-action="undo"]')), null);
});

test('narrow Inbox supports checkbox selection, Mark as read, Move to Bin and mailbox refusal', { skip: NO_BROWSER }, async (t) => {
  const names = ['Newest letter', 'Another letter', 'Leave in Inbox'];
  const { app, page } = await open(t, { hasAgent: false, withOffice: true, home: names.map((name, i) => mail(name, i + 1)) }, 390);
  await enterSelection(page);
  const checkbox = '[data-action="mail-select-row"]';
  await page.run((css) => document.querySelector(css).focus(), checkbox);
  await page.press(' ');
  assert.equal(await page.run((css) => document.querySelector(css).textContent, count), '1 selected');
  const next = `${checkbox}[aria-checked="false"]`;
  await page.run((css) => document.querySelector(css).scrollIntoView({ block: 'center' }), next);
  const hit = await page.run((css) => {
    const el = document.querySelector(css);
    const { x, y, width, height } = el.getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button')?.dataset.action;
  }, next);
  assert.equal(hit, 'mail-select-row');
  await page.click(next);
  assert.equal(await page.run((css) => document.querySelector(css)?.textContent, count), '2 selected');
  await selected(page, 2);
  assert.equal(await page.run(() => Boolean(document.activeElement.closest('.detail-col'))), false);
  assert.equal(await page.run(() => document.documentElement.scrollWidth), 390);
  await click(page, bulk('read'));
  const read = async (which) => (await app.call('items')).items.filter(({ title }) => names.includes(title) && title !== names[2]).every((item) => item.read === which);
  await app.until(() => read(true));
  await page.press('z');
  await app.until(() => read(false));
  await enterSelection(page);
  await page.run((css) => [...document.querySelectorAll(css)].slice(0, 2).forEach((entry) => entry.click()), checkbox);
  await selected(page, 2);
  await page.press('Escape');
  assert.equal(await page.run((css) => document.querySelectorAll(css).length, checkbox), 0);
  await enterSelection(page);
  await page.run((css) => [...document.querySelectorAll(css)].slice(0, 2).forEach((entry) => entry.click()), checkbox);
  await selected(page, 2);
  await click(page, bulk('bin'));
  await page.until(() => document.querySelector('.pop')?.textContent.includes('Move 2 selected conversations'));
  await page.press('Enter');
  await inboxIs(app, names.slice(0, 2), 'Trash');
  await inboxIs(app, names.slice(2), 'INBOX');
  await page.press('z');
  await inboxIs(app, names, 'INBOX');
  app.home.refuse = /^UID MOVE/;
  await page.until((css) => !document.querySelector(css), mode);
  await rowClick(page, names[0], { metaKey: true });
  await rowClick(page, names[1], { metaKey: true });
  await selected(page, 2);
  await click(page, bulk('archive'));
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Your mailbox refused this.'));
  await page.until(() => document.querySelectorAll('[data-mail-selectable]').length === 3);
  await inboxIs(app, names, 'INBOX');

  await rowClick(page, names[0], { metaKey: true });
  await selected(page, 1);
  await click(page, '[data-menu="mailAccounts"]');
  await page.run(() => [...document.querySelectorAll('.pop button')].find((button) => button.querySelector('b')?.textContent === 'Office').click());
  await page.until(() => document.querySelector('[data-menu="mailAccounts"]')?.textContent.trim() === 'Office');
  assert.equal(await page.run((css) => document.querySelector(css)?.textContent || '', count), '');
  await rowClick(page, 'Agenda for Thursday');
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('Agenda for Thursday'));
  assert.deepEqual(app.office.where('Agenda for Thursday'), ['INBOX']);
});

test('selected inbox batch rejects stale IDs and leaves the later sibling of a selected conversation in Inbox', { skip: NO_BROWSER }, async (t) => {
  const parent = '<parent@example.test>';
  const home = [
    mail('Thread head', 1, { 'In-Reply-To': parent, References: parent }),
    mail('Thread on hold', 3, { 'In-Reply-To': parent, References: parent }),
    mail('Thread parent', 2, { 'Message-ID': parent }),
    mail('Separate note', 4),
  ];
  const { app, page } = await open(t, { hasAgent: false, home });
  const items = (await app.call('items')).items;
  const id = (title) => items.find((item) => item.title === title).id;
  assert.equal(items.find(({ title }) => title === home[0].subject).mail.conversation, items.find(({ title }) => title === home[1].subject).mail.conversation);
  await app.call('mail/later', { ids: [id(home[1].subject)], until: Date.now() + 3_600_000 });
  await assert.rejects(app.call('mail/act', {
    ids: [id(home[0].subject), id(home[1].subject)], to: 'archive', selectedInbox: true,
  }), /The inbox changed/);
  await inboxIs(app, home.map(({ subject }) => subject), 'INBOX');
  await page.goTo(`${app.origin}/mail`);
  await page.until(() => Boolean(document.querySelector('[data-mail-selectable]')));
  await rowClick(page, home[0].subject, { metaKey: true });
  await rowClick(page, home[3].subject, { metaKey: true });
  await selected(page, 2);
  await click(page, bulk('archive'));
  await inboxIs(app, [home[0].subject, home[2].subject, home[3].subject], 'Archive');
  await inboxIs(app, [home[1].subject], 'INBOX');
});
