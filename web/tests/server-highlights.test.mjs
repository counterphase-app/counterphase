/** Passages that the person highlights are theirs: on all their devices, with Undo, and never for an agent. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { exportData } from '../server/commands/export.mjs';
import { forgetMarks } from '../server/modules/reading/marks.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openPaper, openPaperPages } from './server-reading-helpers.mjs';

const LINE = 'The ferry leaves at seven and nobody on the quay is in a hurry to be anywhere else at all. ';
const PAGE = { headers: { 'content-type': 'text/html' }, body: `<article><h1>About boat</h1><p>First comes the <b>bread</b> and then the butter.</p>${`<p>${LINE.repeat(4)}</p>`.repeat(20)}<p>The last words are about the lamp.</p></article>` };
const pages = { 'https://paper.example/boat': PAGE };
const ID = 'hl-0123456789abcdef';
const open = (title) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"], .item')].find((item) => item.textContent.includes(title)).click();

/** Selects words in the open text, as a person does with the mouse. */
const select = ([from, to]) => {
  const root = document.querySelector('.focus-scroll .prose, .focus-scroll .tx, .focus-scroll .article-text, .reader-in .tx, .reader-in .prose, .reader-in .article-text');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let hasStart = false;
  while (walker.nextNode()) {
    const { data } = walker.currentNode;
    if (!hasStart && data.includes(from)) {
      range.setStart(walker.currentNode, data.indexOf(from));
      hasStart = true;
    }
    if (hasStart && data.includes(to)) {
      range.setEnd(walker.currentNode, data.indexOf(to) + to.length);
      break;
    }
  }
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
};
const painted = () => [...(CSS.highlights.get('kept') || [])].map(String);

test('a highlight is only for the person, and goes with its item when they remove the source', async (t) => {
  const { person, agent, idOf, dataDir } = await openPaper(t, { pages });
  const item = await idOf('About boat');
  const highlight = { id: ID, item, quote: 'then the butter', before: 'bread and', note: ' Buy some. ' };
  assert.equal((await person('/api/reading/highlight', highlight)).status, 200);
  const folder = path.join(dataDir, 'out');
  await exportData({ dataDir, folder });
  assert.equal(JSON.parse(await fs.readFile(path.join(folder, 'counterphase.json'), 'utf8')).reading.highlights[0].note, 'Buy some.', 'it is in the export');
  const [kept] = (await person('/api/reading/highlights')).body.highlights;
  assert.deepEqual([kept.quote, kept.note, kept.title, kept.source, kept.url], ['then the butter', 'Buy some.', 'About boat', 'The Invented Paper', 'https://paper.example/boat']);

  for (const [path, body] of [['/api/reading/highlights'], ['/api/reading/highlight', highlight], ['/api/reading/highlight/remove', { id: ID }]]) assert.equal((await agent(path, body)).status, 403, path);
  const seen = await agent('/api/items');
  assert.ok(!seen.text.includes('then the butter') && !seen.text.includes('Buy some') && !JSON.stringify(seen.body.modules || {}).includes('highlights'));

  for (const wrong of [{ id: 'x' }, { item: 'feed-nothing' }, { quote: ' ' }, { quote: 'a'.repeat(4001) }, { note: 'a'.repeat(5001) }, { before: 7 }]) {
    assert.ok((await person('/api/reading/highlight', { ...highlight, ...wrong })).status >= 400, JSON.stringify(wrong).slice(0, 40));
  }
  assert.equal((await person('/api/reading/highlights')).body.highlights.length, 1);
  assert.equal((await person('/api/reading/highlight/remove', { id: ID })).status, 200);
  assert.deepEqual((await person('/api/reading/highlights')).body.highlights, []);
});

test('a copy of the file loses the highlights of what is gone, and no others', () => {
  const one = { id: ID, item: 'a', quote: 'x' };
  const two = { ...one, item: 'b' };
  assert.deepEqual(forgetMarks({ places: { a: 1 }, highlights: [one, two] }, new Set(['a'])), { places: {}, highlights: [two], queue: [] });
});

test('selecting text in the designed Feed article reader highlights, notes, undoes, and syncs across Library Notes & highlights', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage, person } = await openPaperPages(t, { pages });
  const kept = async () => (await person('/api/reading/highlights')).body.highlights;
  const until = async (check) => {
    for (let i = 0; i < 500; i += 1) {
      const list = await kept();
      if (check(list)) return list;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return assert.fail(JSON.stringify(await kept()));
  };
  const tab = await openPage();
  await tab.run(open, 'About boat');
  await tab.until(() => document.querySelector('.tx.is-whole, .article-text.is-whole, .prose.is-whole'));

  // Over a bold word, with the button.
  await tab.run(select, ['comes', 'and then']);
  await tab.until(() => !document.querySelector('.selection-bar').hidden);
  await tab.click('.selection-bar [data-do="highlight"]');
  await tab.until(() => CSS.highlights.get('kept')?.size === 1);
  assert.deepEqual(await tab.run(painted), ['comes the bread and then']);
  assert.equal((await until((list) => list.length === 1))[0].quote, 'comes the bread and then');
  assert.equal((await person('/api/items')).body.items[0].saved, true, 'what is highlighted is saved');

  // What touches it becomes one with it, and Undo brings both back.
  await tab.run(select, ['then', 'butter']);
  await tab.press('h');
  await tab.until(() => [...CSS.highlights.get('kept')].join('|') === 'comes the bread and then the butter');
  await until((list) => list.length === 1 && list[0].quote.endsWith('butter'));
  await tab.press('z');
  await tab.until(() => [...CSS.highlights.get('kept')].join('|') === 'comes the bread and then');
  await until((list) => list.length === 1 && list[0].quote.endsWith('then'));

  await tab.run(select, ['about the', 'lamp']);
  await tab.until(() => !document.querySelector('.selection-bar').hidden);
  await tab.click('.selection-bar [data-do="note"]');
  await tab.until(() => document.activeElement.matches('.passage-note textarea'));
  await tab.run(() => {
    document.activeElement.value = 'Buy <b>one</b>';
    document.activeElement.form.requestSubmit();
  });
  await until((list) => list.some(({ note }) => note === 'Buy <b>one</b>'));
  await tab.until(() => CSS.highlights.get('noted').size === 1);

  // The list, and back to the place in the text.
  await tab.press('f');
  await tab.until(() => document.querySelector('[data-action="toggle-highlights"]')?.textContent.trim() === '2');
  await tab.press('d');
  await tab.until(() => document.querySelectorAll('.focus-drawer .passage').length === 2);
  await tab.press('Escape');
  await tab.click('[data-menu="phone-places"]');
  await tab.until(() => [...document.querySelectorAll('[role="menuitem"]')].some((one) => one.textContent.trim() === 'Library'));
  await tab.run(() => [...document.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent.trim() === 'Library').click());
  await tab.until(() => document.querySelector('[data-action="library-tab"][data-tab="notes"]'));
  await tab.click('[data-action="library-tab"][data-tab="notes"]');
  await tab.until(() => document.querySelectorAll('.passages .passage').length === 2);
  assert.ok((await tab.run(() => document.querySelector('.passages').innerText)).includes('Buy <b>one</b>'));
  await tab.run(() => [...document.querySelectorAll('.passage-words')].find((one) => one.textContent.includes('lamp')).click());
  await tab.until(() => (document.querySelector('.rd')?.scrollTop ?? 0) > 500 || (document.querySelector('.detail-col')?.scrollTop ?? 0) > 500);

  // Another page of the same person hears of it.
  const other = await openPage('/saved/notes');
  await other.until(() => document.querySelectorAll('.passages .passage').length === 2);
  await tab.run(() => document.querySelector('.passages [data-action="remove-highlight"]').click());
  await until((list) => list.length === 1);
  await other.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await other.until(() => document.querySelectorAll('.passages .passage').length === 1);
  assert.deepEqual(tab.problems.filter((problem) => !problem.includes('/api/ai/')), []);
});

test('item notes and passage highlights work together in the designed Feed reader and Library Notes & highlights', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage, person } = await openPaperPages(t, { pages });
  const noteOf = async () => (await person('/api/items')).body.items[0].userNote;
  const until = async (expected) => {
    for (let i = 0; i < 300 && (await noteOf()) !== expected; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(await noteOf(), expected);
  };
  const shown = () => [...document.querySelectorAll('.item-notes .passage-words')].map((note) => note.textContent);
  const tab = await openPage();
  await tab.run(open, 'About boat');
  await tab.until(() => document.querySelector('.tx.is-whole, .article-text.is-whole, .prose.is-whole'));
  const write = async (text) => {
    await tab.until(() => document.activeElement.matches('.passage-note textarea'));
    await tab.run((value) => {
      document.activeElement.value = value;
      document.activeElement.form.requestSubmit();
    }, text);
  };
  await tab.click('[data-reader-toolbar] [data-menu="item"]');
  await tab.until(() => [...document.querySelectorAll('.pop button')].some((one) => one.textContent.trim().startsWith('Note')));
  await tab.run(() => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.trim().startsWith('Note')).click());
  await write('Ask Tomas.\n\nHe knows <b>boats</b>.');
  await until('Ask Tomas.\nHe knows <b>boats</b>.');
  await tab.click('[data-reader-toolbar] [data-menu="item"]');
  await tab.until(() => [...document.querySelectorAll('.pop button')].some((one) => one.textContent.includes('1 note')));
  await tab.press('Escape');
  await tab.press('n');
  await write('Seven o’clock');
  await tab.until(() => document.querySelectorAll('.item-notes .passage').length === 2);
  assert.deepEqual(await tab.run(shown), ['Ask Tomas.\nHe knows <b>boats</b>.', 'Seven o’clock']);
  await until('Ask Tomas.\nHe knows <b>boats</b>.\n\nSeven o’clock');

  await tab.click('.item-notes .passage:last-of-type [data-action="change-item-note"]');
  await write('Eight o’clock');
  await until('Ask Tomas.\nHe knows <b>boats</b>.\n\nEight o’clock');
  await tab.click('.item-notes [data-action="remove-item-note"]');
  await until('Eight o’clock');
  await tab.run(() => document.activeElement.blur());
  await tab.press('z');
  await until('Ask Tomas.\nHe knows <b>boats</b>.\n\nEight o’clock');

  await tab.run(select, ['about the', 'lamp']);
  await tab.until(() => !document.querySelector('.selection-bar').hidden);
  await tab.click('.selection-bar [data-do="note"]');
  await write('Buy one');
  await tab.run(select, ['comes', 'and then']);
  await tab.press('h');
  await tab.until(() => CSS.highlights.get('noted').size === 1 && CSS.highlights.get('kept').size === 1);

  await tab.run(() => document.querySelector('[data-action="open-library"][data-tab="saved"]').click());
  await tab.until(() => document.querySelector('[data-action="library-tab"][data-tab="notes"]'));
  await tab.run(() => document.querySelector('[data-action="library-tab"][data-tab="notes"]').click());
  await tab.until(() => document.querySelectorAll('.passages .passage').length === 4);
  assert.deepEqual(await tab.run(() => [document.querySelector('.passages-from em').textContent, document.querySelectorAll('.passages .is-noted').length]), ['The Invented Paper · 2 highlights, 2 notes', 3]);
});
