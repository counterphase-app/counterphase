import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fitsMute } from '../server/modules/rules/mutes.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';
import { openNewServer } from './new-server-helpers.mjs';
import { chooseEntry } from './menu-helpers.mjs';

const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
const stories = [
  { title: 'Harbour winter timetable', author: 'Rosa Bell', kind: 'reading', h: 1, body: 'A timetable for the next six months.', score: 95, url: 'https://journal.example/winter' },
  { title: 'Harbour summer timetable', author: 'Rosa Bell', kind: 'reading', h: 2, body: 'The older timetable.', score: 85, url: 'https://journal.example/summer' },
  { title: 'Surveyor report', kind: 'reading', h: 3, body: 'A report on the harbour wall.', score: 80, url: 'https://survey.example/report' },
];
const mails = ['Summer flash sale', 'Order confirmation', 'Your parcel has been delivered', 'Minutes of our meeting', 'Weekly newsletter'].map((subject, index) => ({
  from: 'Harbour Shop <shop@harbour.example>', subject, ago: index + 1, text: subject,
}));

test('deterministic mutes match only their scope and protect orders and deliveries', () => {
  const item = { kind: 'reading', author: 'Rosa Bell', title: 'Report on winter boats', sources: ['https://a.example/feed'], sourceUrl: 'https://news.a.example/story' };
  assert.equal(fitsMute({ kind: 'feed', value: 'https://a.example/feed' }, item), true);
  assert.equal(fitsMute({ kind: 'creator', value: 'Rosa Bell' }, item), true);
  assert.equal(fitsMute({ kind: 'creator', value: 'winter boats' }, item), false);
  assert.equal(fitsMute({ kind: 'domain', value: 'a.example' }, item), true);
  assert.equal(fitsMute({ kind: 'domain', value: 'example.net' }, item), false);
  assert.equal(fitsMute({ kind: 'word', value: 'winter boats' }, item), true);
  assert.equal(fitsMute({ kind: 'word', value: 'winter boats' }, { ...item, kind: 'mail' }), false);
  const mail = { kind: 'mail', sender: 'shop@harbour.example', private: true, title: 'Spring flash sale', mail: { category: 'promotion' } };
  for (const kind of ['sender', 'promotions']) {
    const rule = { kind, value: mail.sender };
    assert.equal(fitsMute(rule, mail), true);
    assert.equal(fitsMute(rule, { ...mail, title: 'Order confirmation' }), false);
    assert.equal(fitsMute(rule, { ...mail, title: 'We have some news', muteExcerpt: 'Thank you for your order.' }), false);
    assert.equal(fitsMute(rule, { ...mail, title: 'Your parcel was shipped' }), false);
    assert.equal(fitsMute(rule, { ...mail, sender: 'other@harbour.example' }), false);
  }
});

test('mutes share the Rules store, leave Saved alone and stay out of the agent rule list', async (t) => {
  const app = await openNewServer(t, {
    seed: (store) => store.upsertItems('saved:parity', stories.map(({ h, score, ...item }) => ({
      ...item, author: 'Rosa Bell', externalId: item.title, sourceLabel: 'Harbour Journal', publishedAt: Date.now() - h * 3_600_000,
    }))),
  });
  const read = async () => (await app.person('/api/items')).body.items;
  const id = (await read()).find(({ title }) => title === stories[0].title).id;
  const saved = await app.idOf(stories[1].title);
  await app.person('/api/items/state', { changes: [{ id: saved, saved: true }] });
  const response = await app.person('/api/rules/mute', { kind: 'creator', id });
  assert.equal(response.status, 200);
  const rule = response.body.rules.list.find(({ mute }) => mute === 'creator');
  assert.ok(rule);
  const matches = await read();
  assert.equal(matches.find((item) => item.id === id).hiddenBy.id, rule.id);
  assert.equal(matches.find((item) => item.id === saved).hiddenBy, undefined);
  assert.equal((await app.agent('/api/rules/mute', { kind: 'word', words: 'harbour' })).status, 403);
  assert.equal((await app.agent('/api/rules/list')).body.rules.some(({ id: ruleId }) => ruleId === rule.id), false);
  await app.person('/api/rules/change', { id: rule.id, action: 'pause' });
  assert.equal((await read()).find((item) => item.id === id).hiddenBy, undefined);
  assert.equal(app.internet.requests.length, 0);
});

async function pick(page, name) {
  await chooseEntry(page, name);
}

test('Feed and Mail readers can mute locally and Settings can unmute on desktop and phone', { skip: NO_BROWSER, timeout: 240_000 }, async (t) => {
  const app = await startListWorld(t, { stories, mails });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of [[1440, 900], [1100, 850], [390, 844]]) {
    const page = await browser.page(`${app.origin}/feed`, { width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
    const open = (title) => page.until((text) => {
      const row = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((el) => el.getClientRects().length && el.textContent.includes(text));
      row?.click();
      return Boolean(row);
    }, title);
    const hidden = async (title, yes) => app.until(async () => {
      const item = (await app.call('items')).items.find((one) => one.title === title);
      return item && Boolean(item.hiddenBy) === yes;
    });
    try {
      await open(stories[0].title);
      await page.click('[data-part="reader"] [data-menu="item"]');
      await pick(page, 'Mute…');
      await pick(page, 'Mute a word or phrase…');
      await page.type('winter timetable');
      if (shots) await page.picture(path.join(shots, `feed-mute-${width}.png`));
      await page.click('.mute-word-dialog [type="submit"]');
      await hidden(stories[0].title, true);
      await hidden(stories[1].title, false);
      await page.goTo(`${app.origin}/settings#you.rules`);
      await page.until(() => document.querySelector('.rule-list [data-act="pause"]'));
      if (shots) await page.picture(path.join(shots, `settings-mute-${width}.png`));
      await page.click('.rule-list [data-act="pause"]');
      await hidden(stories[0].title, false);
      await page.goTo(`${app.origin}/mail`);
      await page.until(() => document.querySelector('#search-input'));
      await page.run((title) => {
        const search = document.querySelector('#search-input');
        search.value = title;
        search.dispatchEvent(new Event('input', { bubbles: true }));
      }, mails[0].subject);
      await open(mails[0].subject);
      await page.click('[data-mail-toolbar] [data-menu="item"]');
      await pick(page, 'Sender controls…');
      if (shots) await page.picture(path.join(shots, `mail-mute-${width}.png`));
      await pick(page, 'Hide promotions and newsletters');
      await hidden(mails[0].subject, true);
      await hidden(mails[1].subject, false);
      await hidden(mails[2].subject, false);
      await hidden(mails[3].subject, false);
      await page.click('.toast [data-action="undo"]');
      await hidden(mails[0].subject, false);
    } finally {
      await page.close();
    }
  }
});
