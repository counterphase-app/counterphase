/**
 * Marc, testing today: the reading view with a focus timer, background sound, notes beside the text, and one Markdown file
 * to the notes folder or downloaded. In the page: the timer and sound in the bar, "?" in Focus, a highlight and the note in
 * the drawer, the preview before the first save that is the file word for word, the same file exported, the timer going
 * on to the next item, and no summary for a private item. Invented feed and a temporary folder only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import knowledge from '../server/modules/knowledge/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const LINE = 'The lock keeper opens the north gate at dawn and the barges wait in a line along the towpath. ';
const article = (id) => ({ headers: { 'content-type': 'text/html' }, body: `<article><h1>About ${id}</h1>${`<p>${LINE.repeat(3)}</p>`.repeat(12)}</article>` });
const open = (title) => [...document.querySelectorAll('.open[data-action="select-item"], .item')].find((item) => item.textContent.includes(title)).click();

test('Focus reading: timer and sound, ? in Focus, the note and a highlight, a previewed save, the same export, private has no summary', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const vault = await tempDir(t);
  const { page: openPage, person, idOf } = await openPaperPages(t, {
    entries: [{ id: 'canal', hoursAgo: 1 }, { id: 'walk', hoursAgo: 2 }],
    pages: { 'https://paper.example/canal': article('canal'), 'https://paper.example/walk': article('walk') },
    modules: [knowledge],
  });
  const canal = await idOf('About canal');
  const walk = await idOf('About walk');
  await person(SERVER_API.state, { changes: [{ id: canal, userNote: 'Ask about the dawn opening.' }] });
  await person('/api/choices/private', { id: walk, private: true });
  assert.equal((await person('/api/knowledge/folder', { folder: vault })).status, 200);

  const tab = await openPage('/feed', { width: 1440, height: 900 });
  await tab.run(open, 'About canal');
  await tab.until(() => document.querySelector('.detail-col .is-whole'));
  await tab.press('f');
  await tab.until(() => document.querySelector('.focus .prose.is-whole'));
  assert.deepEqual(await tab.run(() => [document.querySelector('.focus-length').textContent.trim(), document.querySelector('[data-focus-clock]').textContent, document.querySelector('.focus-sound').textContent.trim()]),
    ['25 min', '25:00', 'Sound']);

  // "?" opens the keys, with those of Focus; Esc closes them and Focus stays.
  await tab.press('?');
  await tab.until(() => document.querySelector('[data-action="close-shortcuts"]'));
  const sheet = await tab.run(() => document.querySelector('.overlay').innerText);
  for (const words of ['Start or pause the timer', 'Reset the timer', 'Background sound on or off', 'Next item']) assert.match(sheet, new RegExp(words));
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('[data-action="close-shortcuts"]'));
  assert.ok(await tab.run(() => document.querySelector('.focus')));

  // Sound: Grey noise from the Sound window, remembered on the button.
  await tab.click('.focus-sound');
  await tab.click('.focus-pop [data-noise="grey"]');
  await tab.until(() => document.querySelector('.focus-sound')?.textContent.trim() === 'Grey noise');
  await tab.press('Escape');

  // A highlight from selected text, and the drawer with the note, the highlight and the summary part.
  await tab.run(() => {
    const words = document.querySelector('.focus article .prose p').firstChild;
    const range = document.createRange();
    range.setStart(words, 4);
    range.setEnd(words, 15);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await tab.press('h');
  await tab.press('d');
  await tab.until(() => document.querySelector('#focus-highlights .passage'));
  const drawer = await tab.run(() => document.querySelector('#focus-highlights').innerText);
  assert.match(drawer, /Ask about the dawn opening\./);
  assert.match(drawer, /lock keeper/);
  assert.match(drawer, /Summary/);

  // The page sends a highlight on its own time: the file is asked for once it has arrived.
  while (!(await person('/api/reading/highlights')).body.highlights.length) await new Promise((resolve) => setTimeout(resolve, 50));
  // Save to notes: the file is shown first, and what is written is that, word for word.
  await tab.click('[data-action="focus-save-notes"]');
  await tab.until(() => document.querySelector('.focus-save-preview[open] .focus-save-content'));
  const shown = await tab.run(() => document.querySelector('.focus-save-content').textContent);
  assert.match(shown, /^# About canal$/m);
  assert.match(shown, /^> lock keeper$/m);
  assert.match(shown, /Ask about the dawn opening\./);
  assert.match(shown, /\[Original\]\(https:\/\/paper\.example\/canal\)/);
  await tab.click('.focus-save-preview [value="save"]');
  await tab.until(() => document.querySelector('[data-action="focus-save-notes"]')?.textContent.includes('Update'));
  assert.equal(await tab.run(() => document.querySelector('.focus-title').textContent), 'About canal', 'saving keeps the item that is being read');
  const [file] = (await fs.readdir(vault)).filter((name) => name.endsWith('.md'));
  assert.equal(await fs.readFile(path.join(vault, file), 'utf8'), shown);

  // Export Markdown downloads the same file, under the same name.
  await tab.run(() => {
    globalThis.downloaded = null;
    const blobs = new Map();
    const make = URL.createObjectURL;
    URL.createObjectURL = (blob) => { const href = make(blob); blobs.set(href, blob); return href; };
    HTMLAnchorElement.prototype.click = function click() {
      if (this.download) void blobs.get(this.href)?.text().then((text) => { globalThis.downloaded = { name: this.download, text }; });
    };
  });
  await tab.click('[data-action="focus-export-markdown"]');
  await tab.until(() => globalThis.downloaded);
  assert.deepEqual(await tab.run(() => globalThis.downloaded), { name: file, text: shown });

  // The timer goes on to the next item; the private one has no summary to make.
  await tab.press('t');
  await tab.until(() => document.querySelector('.focus-timer.is-on'));
  await tab.press('j');
  await tab.until(() => document.querySelector('.focus-title')?.textContent === 'About walk');
  assert.ok(await tab.run(() => document.querySelector('.focus-timer.is-on')));
  await tab.until(() => document.querySelector('#focus-highlights .focus-keep-off'));
  assert.match(await tab.run(() => document.querySelector('#focus-highlights').innerText), /This item is private, so no summary is made of it\./);
  assert.equal(await tab.run(() => document.querySelector('[data-action="focus-summarise"]')), null);

  // Esc leaves; the sound stops with it.
  await tab.press('Escape');
  await tab.until(() => !document.querySelector('.focus'));
  assert.deepEqual(tab.problems, []);
});
