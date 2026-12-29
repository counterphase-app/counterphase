/**
 * The notes folder is kept for each computer, no folder is ever made, the "Choose…" list is the person's alone and holds
 * folder names only, a note has no markers and keeps what the person changed, and a save that had no folder is finished
 * when there is one. Synthetic data and temporary folders only; no model is asked.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { readComputerId } from '../server/modules/knowledge/computer.mjs';
import { folderHint, listSubfolders } from '../server/modules/knowledge/folder.mjs';
import { isNoteOf, mergeKnowledgeMarkdown, renderKnowledgeMarkdown } from '../server/modules/knowledge/format.mjs';
import { createKnowledgeModule } from '../server/modules/knowledge/index.mjs';
import { knowledgeSlice, WAIT_MS } from '../src/places/knowledge/state.js';
import { openReaders } from './server-readers-helpers.mjs';
import { daysAgo, rss, tempDir } from './server-sources-helpers.mjs';

const feed = 'https://larch.example/feed';
const options = (dataDir, computer) => ({
  dataDir, accounts: [], feeds: [{ url: feed, title: 'Larch Notes' }],
  pages: { [feed]: rss('Larch Notes', `<guid>l-1</guid><title>Orchard Walls</title><link>https://larch.example/walls</link><description>Old brick walls.</description><pubDate>${daysAgo(1)}</pubDate>`) },
  modules: [createKnowledgeModule({ computer: async () => computer, isWsl: false })],
});
const kept = async (dataDir) => JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'knowledge.json'), 'utf8'));
const NOT_HERE = /This folder isn’t on this computer\./;

test('one folder for each computer: the old value becomes this one’s, a copy asks, and nothing is created', async (t) => {
  const dataDir = await tempDir(t);
  const vault = await tempDir(t);
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modules', 'knowledge.json'), JSON.stringify({ format: 'counterphase-knowledge-1', folder: vault }));

  const first = await openReaders(t, options(dataDir, 'computer-a'));
  assert.equal((await first.person('/api/knowledge/status')).body.folder, vault);
  assert.deepEqual((await kept(dataDir)).folders, { 'computer-a': vault });
  assert.equal('folder' in await kept(dataDir), false);
  await first.close();

  // The same profile on another computer: no entry, so it says so and asks.
  const second = await openReaders(t, options(dataDir, 'computer-b'));
  await second.refresh();
  const id = await second.idOf('Orchard Walls');
  const status = (await second.person('/api/knowledge/status')).body;
  assert.deepEqual([status.folder, status.isElsewhere], ['', true]);
  assert.doesNotMatch(JSON.stringify(status), /computer-a/);
  const refused = await second.person('/api/knowledge/save', { id });
  assert.equal(refused.status, 409);
  assert.match(refused.body.message, NOT_HERE);

  // A folder that is not there waits and is never made.
  const gone = path.join(await tempDir(t), 'not', 'here');
  await second.person('/api/knowledge/folder', { folder: gone });
  const waiting = (await second.person('/api/knowledge/save', { id })).body;
  assert.equal(waiting.queued, true);
  assert.match(waiting.message, NOT_HERE);
  await assert.rejects(fs.stat(path.dirname(gone)));
  assert.deepEqual((await kept(dataDir)).folders, { 'computer-a': vault, 'computer-b': gone });
});

test('the computer id names nobody, stays the same, and the hint follows the system', async (t) => {
  const home = await tempDir(t);
  const id = await readComputerId({ home });
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(await readComputerId({ home }), id);
  assert.equal(folderHint({ isWsl: true }), '/mnt/c/Users/<name>/Documents/Notes');
  assert.equal(folderHint({ isWsl: false }), '~/Documents/Notes');
});

test('the folder list is for the person only and holds folder names only', async (t) => {
  const root = await tempDir(t);
  await fs.mkdir(path.join(root, 'Notes'));
  await fs.mkdir(path.join(root, '.secret', 'inside'), { recursive: true });
  await fs.writeFile(path.join(root, 'letter.txt'), 'private words');
  await fs.symlink(path.join(root, 'letter.txt'), path.join(root, 'link-to-file'));
  const listed = await listSubfolders(root);
  assert.deepEqual(listed.folders.map(({ name }) => name), ['Notes']);
  assert.equal(listed.parent, path.dirname(root));
  assert.deepEqual((await listSubfolders('', { home: root })).path, root);
  assert.deepEqual((await listSubfolders(path.join(root, '.secret'))).folders.map(({ name }) => name), ['inside']);
  assert.equal((await listSubfolders('relative/path')).ok, false);
  assert.equal((await listSubfolders(path.join(root, 'letter.txt'))).ok, false);

  const app = await openReaders(t, options(await tempDir(t), 'computer-a'));
  const asPerson = await app.person('/api/knowledge/browse', { path: root });
  assert.equal(asPerson.status, 200);
  assert.doesNotMatch(asPerson.text, /letter|private words|\.secret/);
  for (const ask of [app.agent, app.nameless]) {
    const answer = await ask('/api/knowledge/browse', { path: root });
    assert.notEqual(answer.status, 200);
    assert.doesNotMatch(answer.text, /Notes"/);
  }
});

const item = { id: 'n-1', title: 'Orchard Walls' };
const lines = (text) => text.split('\n');

test('a note has no markers; an unedited section is replaced and an edited one is kept', () => {
  const first = renderKnowledgeMarkdown({ item, summary: 'Old summary.', note: 'My note.' });
  assert.doesNotMatch(first, /<!--/);
  assert.equal(isNoteOf(first, 'n-1'), true);

  const unedited = mergeKnowledgeMarkdown(first, { summary: 'New summary.\n\nSecond paragraph.' });
  assert.equal(unedited.keptEdits, false);
  assert.match(unedited.content, /## Summary\nNew summary\.\n\nSecond paragraph\.\n\n## Highlights/);
  assert.doesNotMatch(unedited.content, /Old summary/);
  assert.equal(mergeKnowledgeMarkdown(unedited.content, { summary: 'Third.' }).content.includes('Second paragraph'), false);

  const mine = unedited.content.replace('Second paragraph.', 'Second paragraph, as I read it.');
  const edited = mergeKnowledgeMarkdown(mine, { summary: 'Third.', highlights: [{ quote: 'Brick' }] });
  assert.equal(edited.keptEdits, true);
  assert.match(edited.content, /as I read it\./);
  assert.doesNotMatch(edited.content, /Third\./);
  assert.match(edited.content, /## Highlights\n> Brick\n/);

  // Words added under a section stay, and so do Windows line ends; a section the person took out stays out.
  const below = first.replace('My note.', 'My note.\nAnd a line of my own.').replace(/\n/g, '\r\n');
  const again = mergeKnowledgeMarkdown(below, { note: 'My newer note.' });
  assert.match(again.content, /## Notes\r\nMy newer note\.\r\nAnd a line of my own\./);
  const removed = lines(first).filter((line) => line !== '## Summary' && line !== 'Old summary.').join('\n');
  const stays = mergeKnowledgeMarkdown(removed, { summary: 'Back again.' });
  assert.equal(stays.keptEdits, true);
  assert.doesNotMatch(stays.content, /Back again/);
});

test('a note from before loses its markers and never a word of the person’s', async () => {
  const { createHash } = await import('node:crypto');
  const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);
  const marked = (key, inner) => `<!-- counterphase:${key}:start -->\n${inner}\n<!-- counterphase:${key}:end -->`;
  const note = (summary) => `---\ncounterphase_id: "n-1"\n---\n\n## Summary\n${marked('summary', summary)}\n\n## Highlights\n${marked('highlights', '_No highlights yet._')}\n\n## Notes\n${marked('notes', '_No notes yet._')}\n`;

  const untouched = mergeKnowledgeMarkdown(note('Old summary.'), { summary: 'New summary.' }, { summary: hash('Old summary.') });
  assert.doesNotMatch(untouched.content, /<!--|Old summary/);
  assert.match(untouched.content, /New summary\./);
  assert.match(untouched.content, /counterphase_summary: "[0-9a-f]{12}:1"/);

  const edited = mergeKnowledgeMarkdown(note('Old summary, corrected by me.'), { summary: 'New summary.' }, { summary: hash('Old summary.') });
  assert.equal(edited.keptEdits, true);
  assert.doesNotMatch(edited.content, /<!--|New summary/);
  assert.match(edited.content, /corrected by me/);
  assert.equal(mergeKnowledgeMarkdown(edited.content, { summary: 'Newer.' }).content.includes('corrected by me'), true);

  // The older way recorded the person's words and the app's together as its own.
  const joined = 'My correction.\n\nOld summary.';
  const both = mergeKnowledgeMarkdown(note(joined), { summary: 'New summary.' }, { summary: hash(joined) });
  assert.match(both.content, /My correction\./);
  assert.equal(both.keptEdits, true);
});

test('a note that was deleted is written again, and saving says when edits were kept', async (t) => {
  const vault = await tempDir(t);
  const app = await openReaders(t, options(await tempDir(t), 'computer-a'));
  await app.refresh();
  const id = await app.idOf('Orchard Walls');
  await app.person('/api/knowledge/folder', { folder: vault });
  const saved = (await app.person('/api/knowledge/save', { id, summary: 'Walls hold warmth.' })).body;
  const file = path.join(vault, saved.fileName);
  await fs.rm(file);
  const again = (await app.person('/api/knowledge/save', { id, summary: 'Walls hold warmth.' })).body;
  assert.deepEqual([again.fileName, again.updated, again.keptEdits], [saved.fileName, false, false]);
  await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('Walls hold warmth.', 'My words.'));
  const edited = (await app.person('/api/knowledge/save', { id, summary: 'Another summary.' })).body;
  assert.equal(edited.keptEdits, true);
  assert.match(await fs.readFile(file, 'utf8'), /My words\./);
});

test('a save without a folder is finished when there is one, unless cancelled or left too long', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const posted = [];
  const state = { items: [{ id: 'n-1', title: 'Orchard Walls' }], server: { knowledge: { folder: '' } } };
  const toasts = [];
  const core = {
    state,
    own: { activeAdapter: {
      sync: async () => null,
      callFeature: async (url, body) => {
        posted.push(url.split('/').at(-1));
        return url.endsWith('folder') ? { ok: true, folder: body.folder, isAvailable: true, saved: {} } : { ok: true, saved: {}, folder: '/n' };
      },
    } },
    notify() {},
    setToast(message) {
      state.toast = { message };
      toasts.push(message);
    },
    actions: { openSetting: (id) => posted.push(id) },
  };
  Object.assign(core.actions, knowledgeSlice(core));
  const { saveToNotesFolder, setNotesFolder, cancelNotesSave } = core.actions;

  await saveToNotesFolder('n-1');
  assert.deepEqual(posted, ['data.notesFolder']);
  assert.equal(state.knowledge.waiting.title, 'Orchard Walls');
  await setNotesFolder('/n');
  assert.deepEqual(posted, ['data.notesFolder', 'folder', 'save']);
  assert.deepEqual(state.toast.offer, { action: 'notes-back', id: 'n-1', label: 'Back to Orchard Walls' });

  for (const drop of [() => cancelNotesSave(), () => { now += WAIT_MS + 1; }]) {
    state.server.knowledge = { folder: '' };
    await saveToNotesFolder('n-1');
    drop();
    posted.length = 0;
    await setNotesFolder('/n');
    assert.deepEqual(posted, ['folder']);
  }
});
