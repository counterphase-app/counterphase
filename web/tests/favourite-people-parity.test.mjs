import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';
import { aiStandIn, letter, startMailPage } from './mail-page-helpers.mjs';
import { chooseEntry } from './menu-helpers.mjs';

const sender = 'Ana Borel <ana@choir.example>';
const mails = [
  { from: 'Milo Low <milo@choir.example>', subject: 'Programme proof', ago: 1, text: 'A proof is ready.' },
  { from: sender, subject: 'Choir rehearsal', ago: 2, text: 'Rehearsal starts at six.' },
];
const stories = [
  { kind: 'reading', title: 'Harbour bridge inspection', author: 'Rosa Bell', sourceLabel: 'River Chronicle', h: 2, body: 'The winter inspection of the bridge found a loose rail. '.repeat(8), score: 84, why: 'Bridge inspection report.' },
  { kind: 'reading', title: 'Harbour clock repairs', author: 'Ellis Knox', sourceLabel: 'Harbour Journal', h: 1, body: 'The new clock mechanism records time more accurately. '.repeat(8), score: 90, why: 'Clock repairs update.' },
];
const storyEntry = ({ h, score, ...story }, index) => ({
  ...story, externalId: `piece-${index}`, sourceLabel: 'Harbour Journal', url: `https://journal.example/piece-${index}`, publishedAt: Date.now() - h * 3_600_000,
});

test('exact favourite people reach both sorters while private mail stays out of the people store', async (t) => {
  let store;
  const prompts = [];
  const seeder = {
    id: 'parity-people-seed',
    async start(context) {
      store = context.store;
      await store.upsertItems('saved:people-parity', stories.map(storyEntry));
      return {};
    },
  };
  const model = aiStandIn(({ prompt }) => {
    const request = JSON.parse(prompt);
    prompts.push(request);
    const items = request.mails?.map(({ n }) => ({ n, group: 'good', line: 'An update.' }))
      || request.items?.map(({ n }) => ({ n, importance: 88 })) || [];
    return { tokens: [35, 20], text: JSON.stringify({ items }) };
  });
  const app = await startMailPage({ home: mails, withOffice: true, modules: [model, createPeopleModule(), seeder] });
  t.after(() => app.close());
  const first = (await app.call('items')).items;
  const find = (title) => first.find((one) => one.title === title);
  const favourite = (id, on = true) => app.call('people/favourite', { id, on });
  const hidden = find('Agenda for Thursday');
  await assert.rejects(favourite(hidden.id), { status: 403 });
  await favourite(find(mails[1].subject).id);
  await favourite(find(stories[0].title).id);
  const list = await app.call('people/list');
  assert.ok(list.people.people.find(({ name }) => name === 'Ana Borel')?.identities[0].favourite);
  assert.ok(list.people.people.find(({ name }) => name === 'Rosa Bell')?.identities[0].favourite);
  assert.equal(list.people.people.some(({ name }) => name === 'Vera Solberg'), false);
  await app.call('people/reset', {});
  assert.equal((await app.call('people/list')).people.people.filter((p) => p.identities.some(({ favourite }) => favourite)).length, 2);
  const arrival = { from: sender, subject: 'Choir scores ready', ago: 0.1, text: 'The new scores are at the hall.' };
  const next = { ...stories[0], title: 'Harbour bridge follow-up', h: 0.1 };
  app.home.messages.push(letter(arrival, 30));
  const { accounts } = await app.call('mail/accounts');
  await app.call('mail/refresh', { ids: [accounts.find(({ label }) => label === 'Home').id] });
  await store.upsertItems('saved:people-parity', [storyEntry(next, 10)]);
  await app.call('items');
  const askAbout = (name, field) => prompts.flatMap((p) => p[field] || []).find((item) => (item.subject || item.title) === name);
  const mailCue = await app.until(() => askAbout(arrival.subject, 'mails'));
  assert.equal(mailCue.relationship.important, true);
  const feedCue = await app.until(() => askAbout(next.title, 'items'));
  assert.equal(feedCue.personSignal.favourite, true);
  await app.call('choices/private', { id: find(mails[1].subject).id, private: true });
  assert.equal((await app.call('people/list')).people.people.some(({ name, identities }) => name === 'Ana Borel' && identities.some(({ favourite }) => favourite)), false);
});

test('favourite a sender or creator from the item and change it from Settings on desktop and phone', { skip: NO_BROWSER, timeout: 160_000 }, async (t) => {
  const app = await startListWorld(t, { stories, mails });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of [[1440, 900], [1100, 850], [390, 844]]) {
    const page = await browser.page(`${app.origin}/mail`, { width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
    async function favouriteIn(title, menu) {
      await page.until((text) => {
        const row = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((el) => el.checkVisibility() && el.textContent.includes(text));
        row?.click();
        return Boolean(row);
      }, title);
      await page.until((text, selector) => {
        const reader = document.querySelector('[data-part="reader"]');
        const btn = document.querySelector(selector);
        if (!reader?.textContent.includes(text) || !btn?.checkVisibility()) return false;
        const r = btn.getBoundingClientRect();
        return r.width > 0 && r.left >= 0 && r.right <= window.innerWidth;
      }, title, menu);
      // Wait two frames so reader/toolbar.js ResizeObserver settles button positions before clicking.
      await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.click(menu);
      await chooseEntry(page, 'Add to favourites');
      await app.until(async () => (await app.call('items')).items.find((item) => item.title === title)?.personFavourite);
    }
    try {
      await favouriteIn(mails[1].subject, '[data-mail-toolbar] [data-menu="item"]');
      if (width < 760) await page.press('Escape');
      await page.until(() => document.querySelector('[data-part="list"] .item-star')?.checkVisibility());
      await page.until((first, second) => {
        const rows = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')];
        const fav = rows.findIndex((el) => el.textContent.includes(first));
        const other = rows.findIndex((el) => el.textContent.includes(second));
        return fav >= 0 && other > fav;
      }, mails[1].subject, mails[0].subject);
      if (shots) await page.picture(path.join(shots, `mail-favourite-people-${width}.png`));
      await page.goTo(`${app.origin}/feed`);
      await favouriteIn(stories[0].title, '[data-part="reader"] [data-menu="item"]');
      if (width < 760) await page.press('Escape');
      await page.until(() => document.querySelector('[data-part="list"] .fav')?.checkVisibility());
      // What is on screen does not jump under the person. A move of fewer than three places is not worth offering
      // (shared/listHold.js): there is no Show button, and the new within-group order applies when Feed is next opened.
      assert.ok(await page.run((title) => document.querySelector('.priority-list .pcs [data-action="select-item"]')?.textContent.includes(title), stories[1].title), 'visible order holds before reopening');
      assert.equal(await page.run(() => document.querySelector('[data-action="sorting-update-list"]')), null, 'a small move is not offered');
      await page.click('[data-action="nav"][data-section="mail"]');
      await page.until(() => document.querySelector('[data-place="mail"]'));
      await page.click('[data-action="nav"][data-section="feed"]');
      await page.until(() => document.querySelector('[data-place="feed"]'));
      await page.until((title) => document.querySelector('.priority-list .pcs [data-action="select-item"]')?.textContent.includes(title), stories[0].title);
      if (shots) await page.picture(path.join(shots, `feed-favourite-people-${width}.png`));
      await page.goTo(`${app.origin}/settings#you.people`);
      await page.run(() => {
        const fetcher = window.fetch;
        window.fetch = async (...args) => {
          const result = await fetcher(...args);
          if (new URL(args[0], location.href).pathname === '/api/people/favourite') {
            window.favouriteChange = { status: result.status, body: await result.clone().json() };
          }
          return result;
        };
      });
      for (const name of ['Ana Borel', 'Rosa Bell']) {
        await page.until((text) => {
          const person = [...document.querySelectorAll('[data-action="people-open"]')].find((el) => el.textContent.includes(text));
          person?.click();
          return Boolean(person);
        }, name);
        const control = '[data-action="people-favourite"][aria-pressed="true"]';
        await page.until((selector) => document.querySelector(selector)?.checkVisibility(), control);
        if (shots && name === 'Ana Borel') {
          await page.run((selector) => document.querySelector(selector).scrollIntoView({ block: 'center' }), control);
          await page.picture(path.join(shots, `settings-favourite-people-${width}.png`));
        }
        await page.run(() => { window.favouriteChange = null; });
        await page.click(control);
        const update = await page.until(() => window.favouriteChange);
        assert.equal(update.status, 200, update.body.message);
        await app.until(async () => !(await app.call('people/list')).people.people.find((person) => person.name === name)?.identities.some(({ favourite }) => favourite));
      }
    } finally {
      await page.close();
    }
  }
});
