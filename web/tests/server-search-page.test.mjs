/** Find on the page of a server: what comes at once, what the AI adds, and that nothing moves meanwhile. Invented things only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { AiError } from '../server/modules/ai/errors.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createKeepModule } from '../server/modules/keep/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import search from '../server/modules/search/index.mjs';
import { HOME } from './server-choices-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openServerPage } from './page-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';

const browser = { skip: NO_BROWSER, timeout: 90_000 };
const FEED = { url: 'https://notes.example/feed', title: 'Field Notes' };
const at = Date.now() - 3_600_000;
const ok = { lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + 1e9, failures: 0, error: null };
const article = (n, title, body) => ({ guid: `g${n}`, url: `https://notes.example/${n}`, title, author: 'Ada Holm', excerpt: body, body: `${body} `.repeat(12), publishedAt: at - n * 60_000 });
const ARTICLES = [
  article(1, 'Why the footbridge had to close after two days', 'Walkers fell into step and the deck began to move sideways.'),
  article(2, 'Who cleans the bridge?', 'A day with the painters of the bridge.'), article(3, 'A bridge for cyclists', 'It crosses the canal next to the station.'),
  article(4, 'Bread without a scale', 'Flour, water and a warm corner are enough.'),
  article(5, 'A very long headline about a harbour, a ferry that never came and the eleven people who waited for it all night in the rain', 'They had coffee.'),
  ...Array.from({ length: 8 }, (_, n) => article(10 + n, `Bridge number ${n + 1}`, 'One of many.')),
];

/** @param {any} t @param {{ answer?: (request: any) => Promise<string> | string, state?: string }} [options] */
async function open(t, { answer, state = 'ready', size } = {}) {
  const asked = [];
  const ai = { id: 'ai', start: async () => ({
    status: () => ({ state, label: 'Test AI' }),
    askAs: async (job, request) => {
      asked.push(request);
      return { text: await (answer || defaultAnswer)(request), by: 'Test AI' };
    },
  }) };
  const app = await openReaders(t, {
    modules: [reading, reminders, createCalendarModule({ credentials: fakeCredentials() }), ai, createKeepModule({ credentials: fakeCredentials() }), search], feeds: [FEED], accounts: [HOME],
    seed: async (store, doors) => {
      await store.recordFetch(FEED.url, ARTICLES, ok);
      await store.upsertItems(`mail:${HOME.id}`, [{ externalId: 'm1', kind: 'mail', sourceLabel: 'Home', title: 'The bridge party', author: 'Bo Lind <bo@mail.example>', sender: 'bo@mail.example', folder: 'INBOX', thread: ['m1'], body: 'Bring cards.', publishedAt: at }]);
      await doors.person.applyChanges({ notes: [{ id: 'note-local-1', title: 'Paint for the hall', body: 'Warm white.', status: 'active' }] }, { by: 'person' });
    },
  });
  const page = await openServerPage(t, app, '/feed', size);
  return { app, asked, page };
}
const defaultAnswer = ({ prompt }) => {
  const { matches } = JSON.parse(prompt).questions[0];
  if (!matches) return JSON.stringify({ items: [{ n: 1, words: ['footbridge', 'sideways', 'walkers'] }] });
  return JSON.stringify({ items: [{ n: 1, picks: [{ m: matches.findIndex(({ title }) => title.startsWith('Why the footbridge')) + 1, why: 'its deck began to move sideways' }] }] });
};
const rows = () => [...document.querySelectorAll('.find-row')].map((row) => row.querySelector('b').textContent);
const openFind = async (page, words) => {
  await page.press('g');
  await page.until(() => document.activeElement.id === 'find-input');
  if (words) await page.type(words);
};

test('the matches come at once, the AI adds below them, and nothing moves', browser, async (t) => {
  let release;
  const waits = new Promise((resolve) => (release = resolve));
  const { page, asked } = await open(t, { answer: async (request) => (await waits, defaultAnswer(request)) });
  await openFind(page, 'that bridge that sways a lot');
  await page.until(() => document.querySelector('.find-row.is-busy'));
  const before = await page.run(() => [...document.querySelectorAll('.find-row:not(.is-busy)')].map((row) => [row.textContent, Math.round(row.getBoundingClientRect().top)]));
  assert.equal(before.length, 5, 'few matches, so that there is room for the AI');
  assert.equal(await page.run(() => document.querySelectorAll('.find-row mark').length), 5);
  release();
  await page.until(() => document.querySelector('.find-why'));
  const after = await page.run(() => [...document.querySelectorAll('.find-row')].map((row) => [row.textContent, Math.round(row.getBoundingClientRect().top)]));
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(await page.run(() => document.querySelector('.find-why').textContent), 'Its deck began to move sideways');
  assert.equal(asked.length, 2, 'one for other words, one for the order');
  // The keyboard goes on from the matches to what the AI found.
  for (let n = 0; n < 5; n += 1) await page.press('ArrowDown');
  await page.press('Enter');
  await page.until(() => document.querySelector('.detail-title')?.textContent === 'Why the footbridge had to close after two days');
});

test('a plain word asks no AI, and one key does', browser, async (t) => {
  const { page, asked } = await open(t);
  await openFind(page, 'bread');
  await page.until(() => document.querySelector('.find-row b')?.textContent.startsWith('Bread'));
  await new Promise((resolve) => setTimeout(resolve, 1300));
  assert.equal(asked.length, 0);
  assert.ok((await page.run(rows)).includes('Look further with your AI'));
  await page.press('Enter', { meta: true });
  await page.until(() => document.querySelector('.find-why'));
  assert.equal(asked.length, 2);
  // Typing on takes it away again.
  await page.type(' without');
  await page.until(() => !document.querySelector('.find-why'));
});

test('Enter waits for the answer to what was typed', browser, async (t) => {
  const { page } = await open(t);
  await openFind(page);
  await page.run(() => {
    const input = document.getElementById('find-input');
    input.value = 'bread without';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await page.until(() => document.querySelector('.detail-title')?.textContent === 'Bread without a scale');
});

test('a filter that was not meant goes with a click, and notes, commands and settings are there too', browser, async (t) => {
  const { page } = await open(t);
  await openFind(page, 'mail about the bridge');
  await page.until(() => document.querySelector('.find-filters button')?.textContent === 'Mail');
  assert.equal((await page.run(rows))[0], 'The bridge party');
  await page.click('.find-filters button');
  await page.until(() => !document.querySelector('.find-filters'));
  assert.ok((await page.run(rows)).length > 3);
  assert.equal(await page.run(() => document.activeElement.id), 'find-input');
  const look = async (words, first) => {
    await page.run(() => document.getElementById('find-input').select());
    await page.type(words);
    await page.until((title) => document.querySelector('.find-row b')?.textContent === title, first);
  };
  // Ask can come first for typed words, so the note is looked for among all the rows.
  await page.run(() => document.getElementById('find-input').select());
  await page.type('paint hall');
  await page.until(() => [...document.querySelectorAll('.find-row[data-act="open-found"] b')].some((one) => one.textContent === 'Paint for the hall'));
  await look('add reminder', 'Add an event or a reminder');
  await look('keyboard shortcuts', 'Keyboard shortcuts');
  await page.press('Enter');
  await page.until(() => document.querySelector('.overlay .keys'));
});

test('an AI that is away says so in one line, and the matches stay', browser, async (t) => {
  const { page } = await open(t, { answer: () => { throw new AiError('limit', 'Your allowance is used up until 15:00.'); } });
  await openFind(page, 'that bridge that sways a lot');
  await page.until(() => document.querySelector('.find-note'));
  assert.equal(await page.run(() => document.querySelector('.find-note').textContent), 'Your allowance is used up until 15:00.');
  assert.equal((await page.run(rows)).length, 6);
  const none = await open(t, { state: 'none' });
  await openFind(none.page, 'that bridge that sways a lot');
  await none.page.until(() => document.querySelectorAll('.find-row mark').length);
  assert.ok(!(await none.page.run(() => document.querySelector('.find').textContent)).includes('AI'), 'nothing about an AI that is not there');
});

test('what is found opens where it belongs: filed mail, a reminder far away, a passage', browser, async (t) => {
  const app = await startMailPage({ withOffice: false });
  t.after(() => app.close());
  const day = new Date(Date.now() + 70 * 86_400_000).toLocaleDateString('sv');
  await app.call('reminders/add', { title: 'Varnish the oars', day });
  await app.until(async () => (await app.call('search/find', { query: 'keys shed' })).results.some(({ title }) => title === 'Keys of the boat shed'));
  const page = await openServerPage(t, app, '/mail');
  // Ask comes first for typed words, so what was found is chosen with a click.
  const take = async (words, title, on = page) => {
    await openFind(on, words);
    await on.until((name) => document.querySelector('.find-row[data-act="open-found"] b')?.textContent === name, title);
    await on.click('.find-row[data-act="open-found"]');
    await on.until(() => !document.getElementById('find-input'));
  };
  await take('keys shed', 'Keys of the boat shed');
  await page.until(() => document.querySelector('.detail-title')?.textContent === 'Keys of the boat shed');
  await page.until(() => /The keys hang behind the door/.test(document.querySelector('.detail-col')?.textContent));
  await page.press('Escape');
  await take('varnish oars', 'Varnish the oars');
  await page.until(() => location.pathname.startsWith('/calendar') && [...document.querySelectorAll('[role="dialog"], .card')].some((one) => /Varnish the oars/.test(one.textContent)));

  const { app: feeds } = await open(t);
  const item = await feeds.idOf('Bread without a scale');
  const made = await feeds.person('/api/reading/highlight', { id: 'hl-0000000000000001', item, quote: 'a warm corner are enough', note: '' });
  assert.equal(made.status, 200, made.text);
  const reader = await openServerPage(t, feeds, '/feed');
  await take('warm corner enough', 'a warm corner are enough', reader);
  await reader.until(() => document.querySelector('.detail-title')?.textContent === 'Bread without a scale');
  // An own note opens as itself.
  await take('paint hall', 'Paint for the hall', reader);
  await reader.until(() => /Warm white/.test(document.querySelector('.detail-col')?.textContent || '') || document.querySelector('#note-edit-body')?.value.includes('Warm white'));

  // The feed is removed: what the person wrote and marked is still found, says so, and opens in the Library.
  assert.equal((await feeds.person('/api/items/state', { changes: [{ id: item, userNote: 'Sourdough for the harbour picnic' }], notes: [], deletedNotes: [] })).status, 200);
  await feeds.store.removeSource(FEED.url, { keepSaved: false, keepOwn: true });
  await reader.goTo(`${feeds.origin}/feed`);
  await reader.until(() => document.querySelector('[data-action="open-find"]'));
  await openFind(reader, 'harbour picnic');
  await reader.until(() => /Source removed/.test(document.querySelector('.find-row[data-act="open-found"]')?.textContent || ''));
  assert.match(await reader.run(() => document.querySelector('.find-row[data-act="open-found"]').textContent), /Bread without a scale.*Note: Sourdough for the harbour picnic/);
  await reader.click('.find-row[data-act="open-found"]');
  await reader.until(() => location.pathname.startsWith('/library/notes') && /Sourdough for the harbour picnic/.test(document.querySelector('[data-library-list="notes"]')?.textContent || ''));
  await take('warm corner enough', 'a warm corner are enough', reader);
  await reader.until(() => location.pathname.startsWith('/library/notes') && /a warm corner are enough/.test(document.querySelector('[data-library-list="notes"]')?.textContent || ''));
});
