/** P3 D: Save to a knowledge base / notes folder (Obsidian detection, non-destructive updates, path safety, offline queue, private warning). */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import knowledge from '../server/modules/knowledge/index.mjs';
import { safeTargetPath } from '../server/modules/knowledge/folder.mjs';
import { safeFileName } from '../server/modules/knowledge/format.mjs';
import { knowledgeMenuEntries, renderNotesFolderButton } from '../src/places/knowledge/views.js';
import { KEYS } from '../src/frame/keys.js';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { daysAgo, rss, tempDir } from './server-sources-helpers.mjs';
import { openPage } from './agent-page-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';

test('save to notes folder: Obsidian detection, Markdown fields, non-destructive re-save, private warning, and offline queue', async (t) => {
  const vault = await tempDir(t);
  await fs.mkdir(path.join(vault, '.obsidian'), { recursive: true });

  const feedUrl = 'https://timber.example/feed';
  const articlePubDate = daysAgo(2);
  const privatePubDate = daysAgo(1);
  const app = await openReaders(t, {
    accounts: [],
    feeds: [{ url: feedUrl, title: 'Timber Review' }],
    pages: {
      [feedUrl]: rss(
        'Timber Review',
        `<guid>art-1</guid><title>Bridges of Northern Spain</title><link>https://timber.example/bridges</link><description>Stone and timber arches across mountain rivers.</description><pubDate>${articlePubDate}</pubDate>`,
        `<guid>priv-1</guid><title>Personal Reading Note</title><link>https://timber.example/personal</link><description>Private text kept locally.</description><pubDate>${privatePubDate}</pubDate>`,
      ),
    },
    modules: [knowledge],
  });
  await app.refresh();
  const articleId = await app.idOf('Bridges of Northern Spain');
  const privateId = await app.idOf('Personal Reading Note');
  assert.ok(articleId && privateId);
  await app.person(SERVER_API.state, { changes: [{ id: articleId, userNote: 'Check the oak span diagram.' }] });
  await app.person('/api/choices/private', { id: privateId, private: true });

  // Agent cannot touch knowledge routes
  assert.notEqual((await app.agent('/api/knowledge/status')).status, 200);
  assert.notEqual((await app.agent('/api/knowledge/folder', { folder: vault })).status, 200);

  // Saving before choosing a folder returns 409
  assert.equal((await app.person('/api/knowledge/save', { id: articleId })).status, 409);

  // Rejects relative paths
  assert.equal((await app.person('/api/knowledge/folder', { folder: 'relative/path' })).status, 400);

  // Choose Obsidian vault folder
  const setFolder = await app.person('/api/knowledge/folder', { folder: vault });
  assert.equal(setFolder.status, 200);
  assert.equal(setFolder.body.isObsidian, true);
  assert.equal(setFolder.body.isAvailable, true);

  // Save article -> writes Markdown with frontmatter, notes, and Obsidian URI
  const saved = await app.person('/api/knowledge/save', { id: articleId });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.queued, false);
  assert.match(saved.body.obsidianUri, /^obsidian:\/\/open\?vault=/);

  const filePath = path.join(vault, saved.body.fileName);
  const firstText = await fs.readFile(filePath, 'utf8');
  assert.match(firstText, /title: "Bridges of Northern Spain"/);
  assert.match(firstText, /source: "Timber Review"/);
  assert.match(firstText, /link: "https:\/\/timber\.example\/bridges"/);
  assert.match(firstText, new RegExp(`date: ${articlePubDate.slice(0, 10)}`));
  assert.match(firstText, /Check the oak span diagram\./);

  // Person edits the Markdown file directly; saving again must NEVER overwrite their edits
  const userEdit = `${firstText}\n## My own thoughts\nVisited the stone arch in autumn.\n`;
  await fs.writeFile(filePath, userEdit, 'utf8');
  const updated = await app.person('/api/knowledge/save', { id: articleId });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.updated, true);
  const afterResave = await fs.readFile(filePath, 'utf8');
  assert.match(afterResave, /Visited the stone arch in autumn\./);

  // Private item: warns once, then saves after confirmation, and remembers for next time
  const privWarn = await app.person('/api/knowledge/save', { id: privateId });
  assert.equal(privWarn.status, 200);
  assert.equal(privWarn.body.needsPrivateWarning, true);
  assert.match(privWarn.body.message, /other programs on this computer can read/i);

  const privOk = await app.person('/api/knowledge/save', { id: privateId, confirmPrivate: true });
  assert.equal(privOk.status, 200);
  assert.equal(privOk.body.queued, false);
  assert.ok(await fs.stat(path.join(vault, privOk.body.fileName)));

  // Folder away -> queues save and flushes when folder returns
  const awayFolder = path.join(vault, 'unmounted-drive');
  await app.person('/api/knowledge/folder', { folder: awayFolder });
  const queued = await app.person('/api/knowledge/save', { id: articleId });
  assert.equal(queued.status, 200);
  assert.equal(queued.body.queued, true);
  assert.equal(queued.body.pendingCount, 1);

  await fs.mkdir(awayFolder, { recursive: true });
  const flushed = await app.person('/api/knowledge/retry', {});
  assert.equal(flushed.status, 200);
  assert.equal(flushed.body.flushed, 1);
  assert.equal(flushed.body.pendingCount, 0);
});

test('path safety: safeFileName strips traversal and safeTargetPath rejects symlinks outside folder', async (t) => {
  const folder = await tempDir(t);
  const outside = await tempDir(t);
  const outsideFile = path.join(outside, 'secret.md');
  await fs.writeFile(outsideFile, 'outside', 'utf8');

  const name = safeFileName({ id: 'x1', title: '../../../etc/passwd: bad? *name*' });
  assert.ok(!name.includes('/') && !name.includes('\\') && !name.startsWith('.'));
  assert.ok(name.endsWith('.md'));

  const escapeLink = path.join(folder, 'escape.md');
  await fs.symlink(outsideFile, escapeLink);
  const realFolder = await fs.realpath(folder);
  assert.equal((await safeTargetPath(realFolder, 'escape.md')).ok, false);
  assert.equal((await safeTargetPath(realFolder, '../escape.md')).ok, false);
  assert.equal((await safeTargetPath(realFolder, '.hidden.md')).ok, false);
  assert.equal((await safeTargetPath(realFolder, name)).ok, true);
});

test('Save to Obsidian / notes lives in the More menu (no permanent reader bar button), with ticked saved state', () => {
  const store = { saveToNotesFolder() {} };
  const noFolder = {
    isServerMode: true, isReadOnly: false,
    knowledge: { busyId: '' },
    server: { knowledge: { folder: '', isObsidian: false, saved: {} } },
  };
  assert.equal(renderNotesFolderButton(noFolder, { id: 'm1', kind: 'mail' }), '');
  assert.equal(knowledgeMenuEntries(store, noFolder, { id: 'a1', kind: 'reading' })[0].label, 'Save to notes');

  const obsidianState = {
    isServerMode: true, isReadOnly: false,
    knowledge: { busyId: '' },
    server: { knowledge: { folder: '/vault', isObsidian: true, saved: { a1: { obsidianUri: 'obsidian://open?vault=Notes&file=Bridge' } } } },
  };
  assert.equal(renderNotesFolderButton(obsidianState, { id: 'a1', kind: 'reading' }), '', 'no permanent Obsidian button in reader bar');
  const obsidianSaved = knowledgeMenuEntries(store, obsidianState, { id: 'a1', kind: 'reading' });
  assert.equal(obsidianSaved[0].label, 'Saved to Obsidian');
  assert.equal(obsidianSaved[0].isOn, true);
  assert.equal(obsidianSaved[0].isDim, true);
  assert.equal(obsidianSaved[1].label, 'Open in Obsidian');

  const plainFolderState = {
    isServerMode: true, isReadOnly: false,
    knowledge: { busyId: '' },
    server: { knowledge: { folder: '/notes', isObsidian: false, saved: {} } },
  };
  assert.equal(renderNotesFolderButton(plainFolderState, { id: 'm1', kind: 'mail' }), '');
  const plainEntry = knowledgeMenuEntries(store, plainFolderState, { id: 'm1', kind: 'mail' });
  assert.equal(plainEntry[0].label, 'Save to notes');
  assert.equal(plainEntry[0].isOn, undefined);

  assert.ok(KEYS.some((k) => k.label === 'Save to notes folder' && k.keys.includes('S')));
});

test('reader toolbar stays on one line without a permanent notes-folder button, and More menu shows Save/Saved to notes', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const longTitle = 'A Very Long Article Title About Timber Arch Bridges Across Northern Mountain Rivers and How Local Communities Maintain Them Through Every Season';
  const folder = await tempDir(t);
  const { app, open } = await openPage(t, {
    articles: [{ title: longTitle, link: 'https://museums.example/long-bridge', guid: 'long-1', text: 'Stone and timber arches across mountain rivers.' }],
  });

  // Without a configured folder: no kb-save button in toolbar; Save to notes is in More.
  const pageNoFolder = await open('/feed', longTitle, { width: 1280, height: 800 });
  await pageNoFolder.until(() => document.querySelector('[data-reader-toolbar] [data-menu="item"]'));
  assert.equal(await pageNoFolder.run(() => document.querySelectorAll('[data-reader-toolbar] .kb-save').length), 0);
  await pageNoFolder.click('[data-reader-toolbar] [data-menu="item"]');
  await pageNoFolder.until(() => /Save to notes/.test(document.querySelector('[role="menu"]')?.textContent || ''));
  assert.deepEqual(pageNoFolder.problems, []);
  await pageNoFolder.close();

  // Configure a local folder -> still no permanent toolbar button, bar stays on one line, and More shows Save to notes.
  const setRes = await app.call('knowledge/folder', { folder });
  assert.equal(setRes.ok, true);

  for (const [width, height] of [[1280, 800], [1440, 900]]) {
    const page = await open('/feed', longTitle, { width, height });
    await page.until(() => document.querySelector('[data-reader-toolbar] [data-menu="item"]'));
    assert.equal(await page.run(() => document.querySelectorAll('[data-reader-toolbar] .kb-save').length), 0);
    const box = await page.run(() => {
      const pane = document.querySelector('.detail-col').getBoundingClientRect();
      const dots = document.querySelector('[data-reader-toolbar] [data-menu="item"]').getBoundingClientRect();
      const buttons = [...document.querySelectorAll('[data-reader-toolbar] > :is(button, a)')]
        .filter((b) => b.getClientRects().length)
        .map((b) => Math.round(b.getBoundingClientRect().top));
      return {
        paneRight: Math.round(pane.right), dotsRight: Math.round(dots.right), dotsWidth: Math.round(dots.width),
        rows: new Set(buttons).size,
      };
    });
    assert.ok(box.dotsWidth > 0 && box.dotsRight <= box.paneRight, `at ${width}x${height}: ${JSON.stringify(box)}`);
    assert.equal(box.rows, 1, `toolbar stays on one line at ${width}x${height}: ${JSON.stringify(box)}`);
    await page.click('[data-reader-toolbar] [data-menu="item"]');
    await page.until(() => /Save to notes/.test(document.querySelector('[role="menu"]')?.textContent || ''));
    assert.deepEqual(page.problems, []);
    await page.close();
  }
});
