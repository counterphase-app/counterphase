/**
 * Save to notes from the reading view: the preview is the file word for word, highlights reach the file, a private item
 * never gets a summary (not even one the page sends), a file the person already has is never written over, and nothing
 * asks a model. Synthetic feed only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import knowledge from '../server/modules/knowledge/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { daysAgo, rss, tempDir } from './server-sources-helpers.mjs';

test('the saved file is the preview, with highlights and note; private gets no summary; another file is never written over', async (t) => {
  const vault = await tempDir(t);
  const feedUrl = 'https://alder.example/feed';
  const app = await openReaders(t, {
    accounts: [],
    feeds: [{ url: feedUrl, title: 'Alder Notes' }],
    pages: {
      [feedUrl]: rss(
        'Alder Notes',
        `<guid>a-1</guid><title>Canals of the Low Fen</title><link>https://alder.example/canals</link><description>Locks and sluices along the fen.</description><pubDate>${daysAgo(2)}</pubDate>`,
        `<guid>a-2</guid><title>A Private Walk</title><link>https://alder.example/walk</link><description>Words kept here.</description><pubDate>${daysAgo(1)}</pubDate>`,
      ),
    },
    modules: [reading, knowledge],
  });
  await app.refresh();
  const id = await app.idOf('Canals of the Low Fen');
  const privateId = await app.idOf('A Private Walk');
  await app.person(SERVER_API.state, { changes: [{ id, userNote: 'Walk the north lock in spring.' }] });
  assert.equal((await app.person('/api/reading/highlight', { id: 'hl-0123456789abcdef', item: id, quote: 'Locks and sluices', before: '', note: '' })).status, 200);
  assert.equal((await app.person('/api/knowledge/folder', { folder: vault })).status, 200);

  // The preview, then the save: the same words, with the passage and the note, and no summary it does not have.
  const preview = (await app.person('/api/knowledge/preview', { id })).body;
  assert.equal(preview.isNew, true);
  assert.equal(preview.wasSaved, false);
  assert.match(preview.content, /^> Locks and sluices$/m);
  assert.match(preview.content, /Walk the north lock in spring\./);
  assert.match(preview.content, /\[Original\]\(https:\/\/alder\.example\/canals\)/);
  assert.doesNotMatch(preview.content, /No highlights yet/);
  const saved = (await app.person('/api/knowledge/save', { id })).body;
  assert.equal(saved.fileName, preview.fileName);
  assert.equal(await fs.readFile(path.join(vault, saved.fileName), 'utf8'), preview.content);

  // A summary the person has (here sent by the page, as after Summarise) goes in for an open item…
  const withSummary = (await app.person('/api/knowledge/preview', { id, summary: 'The fen canals are kept by hand.' })).body;
  assert.match(withSummary.content, /The fen canals are kept by hand\./);
  // …and never for a private one, whatever is sent.
  await app.person('/api/choices/private', { id: privateId, private: true });
  const privatePreview = (await app.person('/api/knowledge/preview', { id: privateId, summary: 'Leaked summary words.' })).body;
  assert.equal(privatePreview.isPrivate, true);
  assert.equal(privatePreview.hasSummary, false);
  assert.doesNotMatch(privatePreview.content, /Leaked summary words/);

  // A file of the same name that the person already had is never written over: the save takes the next name.
  const theirs = (await app.person('/api/knowledge/preview', { id: privateId })).body.fileName;
  await fs.writeFile(path.join(vault, theirs), 'My own file.\n', 'utf8');
  const second = (await app.person('/api/knowledge/preview', { id: privateId })).body;
  assert.equal(second.fileName, theirs.replace(/\.md$/, ' 2.md'));
  const written = (await app.person('/api/knowledge/save', { id: privateId, confirmPrivate: true })).body;
  assert.equal(written.fileName, second.fileName);
  assert.equal(await fs.readFile(path.join(vault, theirs), 'utf8'), 'My own file.\n');
  assert.doesNotMatch(await fs.readFile(path.join(vault, written.fileName), 'utf8'), /Leaked summary words/);

  // Saving again updates the file it wrote, under the same name.
  const again = (await app.person('/api/knowledge/save', { id })).body;
  assert.deepEqual([again.fileName, again.updated], [saved.fileName, true]);
});
