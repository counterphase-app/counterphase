import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chooseEntry, showEntry } from './menu-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { HOME, letter, startMailPage } from './mail-page-helpers.mjs';

const subject = 'Choir winter programme';
const inChoir = letter({ from: 'Choir <sing@example.test>', subject, ago: 18, text: 'The rehearsal is next week.' }, 0);
const binnedTitle = 'Old summer programme';
const inBin = letter({ from: 'Choir <sing@example.test>', subject: binnedTitle, ago: 22, text: 'The old programme.' }, 0);
const menu = '[data-menu="mailAccounts"]';
const newSubject = 'Draft for the winter recital';
const titles = ({ items }) => items.map(({ title }) => title);

async function fixture(t) {
  const sameWord = { from: 'Choir <sing@example.test>', subject: 'Programme in Inbox', ago: 1, text: 'Leave this in Inbox.' };
  const app = await startMailPage({ withOffice: false, home: [sameWord, ...HOME], folders: { Choir: { messages: [inChoir] }, Trash: { mark: '\\Trash', messages: [inBin] } } });
  t.after(() => app.close());
  const { draft } = await app.call('mail/draft', {});
  const saved = (await app.call('mail/draft/save', { ...draft, to: 'choir@example.test', subject: newSubject, text: 'Bring the marked scores.' })).draft;
  const { account } = (await app.call('mail/folders')).accounts[0];
  return { app, account, saved };
}

test('folder search uses the chosen mailbox and the existing composer drafts', async (t) => {
  const { app, account, saved } = await fixture(t);
  const find = (words, scope = {}) => app.call(`mail/search?${new URLSearchParams({ words, account, ...scope })}`);
  const ask = (words, scope) => app.call('mail/search', { words, accounts: [account], ...scope });
  const archived = await app.until(async () => (await app.call('mail/list?box=archive')).items.find(({ title }) => title === 'Keys of the boat shed'));
  assert.deepEqual(titles(await find('boat shed', { box: 'archive' })), [archived.title]);
  const provider = await ask('boat shed', { box: 'archive' });
  assert.ok(titles(provider).includes(archived.title));
  assert.ok(provider.items.every(({ mail }) => mail.box === 'archive'));
  assert.deepEqual(titles(await find('programme', { box: 'archive' })), []);
  assert.ok(titles(await find('Kitchen', { box: 'sent' })).includes('Re: Kitchen plans'));
  assert.deepEqual(titles(await find('marked sco', { box: 'drafts' })), [newSubject]);
  assert.equal((await find('recital', { box: 'drafts' })).items[0].id, saved.id);
  assert.ok(!titles(await find('recital')).includes(newSubject));
  assert.deepEqual(titles(await ask('programme', { folder: 'Choir' })), [subject]);
  await assert.rejects(find('programme', { box: 'archive', folder: 'Choir' }), /Choose where to search/);
});

test('Mail opens named and server folders, searches within them and returns mail to Inbox on desktop and phone', { skip: NO_BROWSER, timeout: 240_000 }, async (t) => {
  const { app } = await fixture(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of [[1440, 900], [1100, 850], [390, 844]]) {
    const page = await browser.page(`${app.origin}/mail`, { width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
    const choose = async (name) => {
      await page.until((selector) => document.querySelector(selector)?.checkVisibility(), menu);
      await page.click(menu);
      await page.until((text) => [...document.querySelectorAll('.pop button b')].some((el) => el.textContent === text), name);
      await page.run((text) => [...document.querySelectorAll('.pop button b')].find((el) => el.textContent === text).closest('button').click(), name);
    };
    const row = (title, open = false) => page.until((name, click) => {
      const item = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((el) => el.textContent.includes(name) && el.checkVisibility());
      if (item && click) item.click();
      return Boolean(item);
    }, title, open);
    const search = (value) => page.run((words) => {
      const input = document.querySelector('#search-input');
      input.value = words;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    try {
      await choose('Sent');
      await row('Re: Kitchen plans');
      await choose('Drafts');
      await search('recital');
      await row(newSubject, true);
      await page.until(() => document.querySelector('#draft-text')?.textContent.includes('Bring the marked scores.'));
      if (shots) await page.picture(path.join(shots, `mail-folder-draft-${width}.png`));
      if (width === 390) await page.press('Escape');
      await choose('Archived');
      await search('boat shed');
      await row('Keys of the boat shed');
      await search('');
      await choose('Bin');
      await page.until(() => document.querySelector('[data-menu="mailAccounts"]')?.textContent.trim() === 'Bin');
      await search('summer programme');
      await row(binnedTitle);
      await search('');
      await choose('Choir');
      await search('winter programme');
      await row(subject);
      assert.equal(await page.run(() => document.querySelector('[data-part="list"]').textContent.includes('Programme in Inbox')), false);
      if (shots) await page.picture(path.join(shots, `mail-folders-search-${width}.png`));
      await row(subject, true);
      // In the toolbar while it fits there, otherwise in the menu. Archive is a different place for it, so the menu keeps that.
      await page.until(() => document.querySelector('[data-mail-toolbar] [data-menu="item"]'));
      await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const back = '[data-mail-toolbar] [data-action="done"]:not([data-overflowed])';
      const inToolbar = await page.run((css) => document.querySelector(css)?.checkVisibility() && document.querySelector(css).textContent.trim() === 'Back to inbox', back);
      await page.click('[data-mail-toolbar] [data-menu="item"]');
      await showEntry(page, 'Archive');
      if (inToolbar) {
        await page.press('Escape');
        await page.click(back);
      } else await chooseEntry(page, 'Back to inbox');
      await app.until(() => app.home.where(subject).join() === 'INBOX');
      await page.until(() => document.querySelector('.toast [data-action="undo"]'));
      await page.click('.toast [data-action="undo"]');
      await app.until(() => app.home.where(subject).join() === 'Choir');
    } finally {
      await page.close();
    }
  }
});
