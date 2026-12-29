import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { PRESS } from '../src/agent/table.js';
import { savedHighlightGroups } from '../src/reader/highlights/groups.js';
import { highlightsMarkdown } from '../src/reader/highlights/markdown.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';

const button = '[data-action="download-highlights"]';

test('Saved Markdown follows visible groups and treats user text as literal', () => {
  const state = {
    query: 'ferry',
    items: [
      { id: 'boat', kind: 'reading', title: 'Boat', sourceLabel: 'Paper', sourceUrl: 'https://paper.example/(boat)?a=1&b=2#deck', userNote: 'Unrelated note\n\nFerry note', body: 'Unrelated article body' },
      { id: 'standalone', kind: 'note', title: 'Ferry journal', userNote: 'Ferry secret' },
    ],
    highlights: [
      { item: 'boat', quote: 'ferry\r\n<img src="https://unsafe.example">\r\n\r\n![[local file]]', note: '[click](javascript:alert(1))', before: 'Unrelated context', at: 4 },
      { item: 'boat', quote: 'older ferry', at: 2 },
      { item: 'boat', quote: 'Unrelated highlight', at: 10 },
      { item: 'gone', title: 'Removed item', source: 'Old Paper', quote: 'last ferry', at: 3, url: 'https://user:secret@paper.example/' },
    ],
  };
  const groups = savedHighlightGroups(state);
  assert.deepEqual(groups.map(({ id }) => id), ['boat', 'gone']);
  assert.deepEqual(groups[0].notes, [{ index: 1, text: 'Ferry note' }]);
  assert.equal(PRESS['download-highlights'], 'person');
  assert.equal(highlightsMarkdown(groups), [
    '# Highlights and notes', '## Boat', 'Paper · [Original](<https://paper.example/%28boat%29?a=1&amp;b=2#deck>)',
    '**Notes**', '> Ferry note', '**Highlights**',
    '> ferry\n> &lt;img src\\="https\\://unsafe.example"&gt;\n>\n> \\!\\[\\[local file\\]\\]',
    '**Note on this highlight**\n\n> \\[click\\]\\(javascript\\:alert\\(1\\)\\)', '> older ferry',
    '## Removed item', 'Old Paper', '**Highlights**', '> last ferry\n',
  ].join('\n\n'));
  for (const url of ['javascript:alert(1)', 'file:///private/file', 'data:text/html,x', '//paper.example/boat', 'https://u:p@paper.example/']) {
    assert.doesNotMatch(highlightsMarkdown([{ title: 'Boat', url, notes: [], highlights: [] }]), /Original/);
  }
});

test('Saved, article and Focus download the requested Markdown at phone width', { skip: NO_BROWSER }, async (t) => {
  const entries = [{ id: 'boat', text: 'The ferry leaves before dawn.' }, { id: 'train', text: 'The train arrives after dark.' }];
  const knowledge = (await import('../server/modules/knowledge/index.mjs')).default;
  const { page, idOf, person } = await openPaperPages(t, { entries, modules: [(await import('./mail-page-helpers.mjs')).aiStandIn(), knowledge] });
  const [boat, train] = await Promise.all([idOf('About boat'), idOf('About train')]);
  for (const [id, item, quote, note] of [
    ['hl-0123456789abcdef', boat, 'The ferry leaves', 'Bring a coat'],
    ['hl-fedcba9876543210', train, 'The train arrives', 'Bring a map'],
  ]) {
    assert.equal((await person('/api/reading/highlight', { id, item, quote, before: '', note })).status, 200);
  }

  assert.equal((await person('/api/items/state', {
    changes: [{ id: boat, userNote: 'Check the tide\n\nFind the ferry timetable' }],
  })).status, 200);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-markdown-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const tab = await page('/feed', { width: 360, height: 780 });
  await tab.call('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });

  const download = async (selector, filename, { keyboard = false } = {}) => {
    await tab.until((css) => Boolean(document.querySelector(css)?.getClientRects().length), selector);
    const control = await tab.run((css) => {
      const el = document.querySelector(css);
      const { left, right, height } = el.getBoundingClientRect();
      return { fits: left >= 0 && right <= innerWidth, height, scope: document.getElementById(el.getAttribute('aria-describedby')).textContent };
    }, selector);
    assert.equal(control.fits, true);
    assert.ok(control.height >= 44);
    assert.match(control.scope, /as a local file/);

    if (keyboard) await tab.run((css) => document.querySelector(css).focus(), selector);
    // Chrome can create the destination before it has finished writing the file.
    let started;
    let timer;
    let stopProgress;
    const stopStart = tab.on('Page.downloadWillBegin', (event) => { started ??= event; });
    const completed = new Promise((resolve, reject) => {
      stopProgress = tab.on('Page.downloadProgress', ({ guid, state }) => {
        if (guid !== started?.guid) return;
        if (state === 'completed') resolve(started.suggestedFilename);
        if (state === 'canceled') reject(new Error(`Browser download canceled for ${selector}`));
      });
      timer = setTimeout(() => reject(new Error(`Browser download did not complete for ${selector}`)), 4_000);
    });
    try {
      const [suggestedFilename] = await Promise.all([completed, keyboard ? tab.press('Enter') : tab.click(selector)]);
      assert.equal(suggestedFilename, filename);
    } finally {
      clearTimeout(timer);
      stopStart();
      stopProgress();
    }

    const file = path.join(folder, filename);
    const contents = await fs.readFile(file, 'utf8');
    assert.notEqual(contents, '', `Browser downloaded an empty file for ${selector}`);
    await fs.unlink(file);
    return contents;
  };

  await tab.click('[data-menu="phone-places"]');
  const libraryIndex = await tab.until(() => [...document.querySelectorAll('[role="menuitem"]')]
    .find((item) => item.textContent.trim().startsWith('Library'))?.dataset.index);
  await tab.click(`[role="menuitem"][data-index="${libraryIndex}"]`);
  await tab.until(() => document.querySelector('[data-action="library-tab"][data-tab="notes"]'));
  await tab.click('[data-action="library-tab"][data-tab="notes"]');
  await tab.until(() => document.querySelectorAll('.passages-of').length === 2);
  const saved = await download(`.passages ${button}`, 'counterphase-highlights.md', { keyboard: true });
  assert.match(saved, /## About boat[\s\S]*Bring a coat[\s\S]*## About train[\s\S]*Bring a map/);

  await tab.click('#search-input');
  await tab.type('ferry');
  await tab.until(() => document.querySelectorAll('.passages .passage').length === 2);
  const filtered = await download(`.passages ${button}`, 'counterphase-highlights.md');
  assert.match(filtered, /Find the ferry timetable[\s\S]*The ferry leaves/);
  assert.doesNotMatch(filtered, /Check the tide|train|Bring a map/);

  await tab.click(`.passages-from[data-id="${boat}"]`);
  const article = await download(`.reader-in ${button}`, 'counterphase-article-highlights.md');
  assert.match(article, /^# About boat\n\nThe Invented Paper · \[Original\]\(<https:\/\/paper.example\/boat>\)\n/);
  assert.match(article, /> Check the tide[\s\S]*> Find the ferry timetable/);
  assert.match(article, /> The ferry leaves[\s\S]*> Bring a coat/);
  assert.doesNotMatch(article, /train|after dark|before dawn|Bring a map/);

  await tab.press('f');
  await tab.until(() => document.querySelector('.focus'));
  await tab.click('[data-action="toggle-highlights"]');
  // In Focus it is the item's whole file, as Save to notes writes it: the title, the link, the highlights and the note.
  const name = (await person('/api/knowledge/preview', { id: boat })).body.fileName;
  const file = await download('.focus-drawer [data-action="focus-export-markdown"]', name);
  assert.match(file, /^# About boat$/m);
  assert.match(file, /^> The ferry leaves$/m);
  assert.match(file, /Check the tide/);
  assert.doesNotMatch(file, /The train arrives|Bring a map/);
});
