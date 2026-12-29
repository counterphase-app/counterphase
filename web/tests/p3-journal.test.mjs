/** P3 B: Journal functionality — time windows, folding, same-day page, search, edit, delete with Undo, Markdown export. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import journal, { createJournalModule, exportJournalMarkdown } from '../server/modules/journal/index.mjs';
import { inspectJournalFolder, safeJournalPath, suggestJournalFolder } from '../server/modules/journal/files.mjs';
import { inspectAudio, MAX_AUDIO_BYTES, MAX_PICTURE_BYTES, processPicture, stripJpegMetadata } from '../server/modules/journal/media.mjs';
import knowledge from '../server/modules/knowledge/index.mjs';
import { briefControls } from '../src/places/brief/settings.js';
import { hiddenPartNames } from '../src/places/brief/parts.js';
import { journalActions } from '../src/places/journal/actions.js';
import { isInJournalWindow, renderBriefJournal, renderJournalFilesSettings, renderJournalPage } from '../src/places/journal/views.js';
import { renderStart } from '../src/places/start/views.js';
import { CLOSED } from '../src/agent/owner.js';
import { CHOICES, FORMS, PRESS } from '../src/agent/table.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

/** Builds a valid tiny 1x1 JPEG, optionally embedding an APP1 EXIF segment with GPS IFD coordinates. */
function makeTinyJpeg({ withGpsExif = false } = {}) {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  // Minimal APP1 EXIF payload containing 'Exif\0\0', TIFF header, GPS IFD pointer (0x8825) and fake GPS coords
  const exifPayload = Buffer.concat([
    Buffer.from('Exif\0\0', 'latin1'),
    Buffer.from('MM\x00\x2a\x00\x00\x00\x08', 'latin1'),
    Buffer.from([0x00, 0x01, 0x88, 0x25, 0x00, 0x04, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x1a, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from('GPS_LAT_51.5074_LON_-0.1278_SECRET', 'latin1'),
  ]);
  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xff;
  app1Header[1] = 0xe1;
  app1Header.writeUInt16BE(exifPayload.length + 2, 2);
  const app1 = Buffer.concat([app1Header, exifPayload]);

  // Valid minimal SOF0 (1x1 grayscale) + DQT + DHT + SOS + EOI
  const dqt = Buffer.from([
    0xff, 0xdb, 0x00, 0x43, 0x00,
    ...new Array(64).fill(16),
  ]);
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
  ]);
  const dht = Buffer.from([
    0xff, 0xc4, 0x00, 0x1f, 0x00,
    0x00, 0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b,
  ]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0x00]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat(withGpsExif ? [soi, app0, app1, dqt, sof0, dht, sos, eoi] : [soi, app0, dqt, sof0, dht, sos, eoi]);
}

/** Builds a valid tiny WAV file with controllable nominal duration in header. */
function makeTinyWav({ durationSec = 2, sampleRate = 8000 } = {}) {
  const bytesPerSample = 2;
  const byteRate = sampleRate * bytesPerSample;
  const actualDataBytes = 32;
  const declaredDataBytes = durationSec > 10 ? durationSec * byteRate : actualDataBytes;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + actualDataBytes, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(bytesPerSample, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(declaredDataBytes, 40);
  return Buffer.concat([header, Buffer.alloc(actualDataBytes)]);
}

test('journal CRUD: multiple entries on one day, edit, delete with Undo, and Markdown export', async (t) => {
  const app = await openReaders(t, { accounts: [], modules: [journal] });
  await app.person('/api/journal/settings', { enabled: true, window: 'morning', showPrompt: true });

  const e1 = await app.person('/api/journal/add', { text: 'Morning coffee by the window.', day: '2026-12-14', time: '08:05', prompt: 'What caught your attention today?' });
  const e2 = await app.person('/api/journal/add', { text: 'Finished tuning the guitar.', day: '2026-12-14', time: '19:40', prompt: '' });
  const e3 = await app.person('/api/journal/add', { text: 'Rainy train ride into town.', day: '2026-12-13', time: '09:10', prompt: '' });
  assert.equal(e1.status, 200);
  assert.equal(e2.status, 200);
  assert.equal(e3.status, 200);

  // Edit
  const edited = await app.person('/api/journal/edit', { id: e1.body.entry.id, text: 'Morning coffee and toast by the window.' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.entry.text, 'Morning coffee and toast by the window.');

  // Delete + Undo
  const del = await app.person('/api/journal/delete', { id: e2.body.entry.id });
  assert.equal(del.status, 200);
  assert.ok(del.body.undo);
  assert.equal((await app.person('/api/journal/list')).body.entries.length, 2);

  const undone = await app.person('/api/journal/undo', { id: del.body.undo });
  assert.equal(undone.status, 200);
  assert.equal((await app.person('/api/journal/list')).body.entries.length, 3);

  // Export Markdown groups same-day entries under one day heading
  const exported = await app.person('/api/journal/export');
  assert.equal(exported.status, 200);
  assert.match(exported.text, /# 2026-12-14[\s\S]*## 08:05[\s\S]*Morning coffee and toast by the window\.[\s\S]*## 19:40[\s\S]*Finished tuning the guitar\./);
  assert.match(exported.text, /# 2026-12-13[\s\S]*## 09:10[\s\S]*Rainy train ride into town\./);
});

test('journal time windows, Brief folding, dictation mic, and Saved → Journal day pages + search', () => {
  assert.equal(isInJournalWindow('morning', 8), true);
  assert.equal(isInJournalWindow('morning', 15), false);
  assert.equal(isInJournalWindow('afternoon', 14), true);
  assert.equal(isInJournalWindow('afternoon', 20), false);
  assert.equal(isInJournalWindow('evening', 21), true);
  assert.equal(isInJournalWindow('evening', 9), false);
  assert.equal(isInJournalWindow('all', 3), true);

  const head = () => '<header>Journal</header>';
  const state = {
    query: '',
    journal: { isFolded: false, editingId: '', error: '', isBusy: false },
    server: {
      journal: {
        enabled: true, window: 'morning', showPrompt: true, shareWithAgent: false,
        todayPrompt: 'What caught your attention today?',
        entries: [
          { id: 'j1', day: '2026-12-14', at: 1000, time: '08:05', prompt: 'What caught your attention today?', text: 'Blue sky over the park.' },
          { id: 'j2', day: '2026-12-14', at: 2000, time: '18:30', prompt: '', text: 'Cooked soup from scratch.' },
        ],
      },
    },
  };

  // Hidden outside chosen window
  assert.equal(renderBriefJournal(state, head, new Date('2026-12-14T15:00:00')), '');

  // Open inside chosen window with prompt, input and dictation mic
  const openHtml = renderBriefJournal(state, head, new Date('2026-12-14T09:00:00'));
  assert.match(openHtml, /What caught your attention today\?/);
  assert.match(openHtml, /id="brief-journal-input"/);
  assert.match(openHtml, /Private on this computer/);
  assert.doesNotMatch(openHtml, /streak/i);

  // Folded after saving
  const foldedHtml = renderBriefJournal({ ...state, journal: { ...state.journal, isFolded: true } }, head, new Date('2026-12-14T09:00:00'));
  assert.match(foldedHtml, /data-action="journal-open"/);
  assert.match(foldedHtml, /Write more/);
  assert.doesNotMatch(foldedHtml, /id="brief-journal-input"/);

  // Saved → Journal page groups both entries under one day
  const savedHtml = renderJournalPage(state);
  assert.equal((savedHtml.match(/class="journal-day"/g) || []).length, 1);
  assert.match(savedHtml, /Blue sky over the park\./);
  assert.match(savedHtml, /Cooked soup from scratch\./);
  assert.match(savedHtml, /Export Markdown/);

  // Search filters entries
  const filtered = renderJournalPage({ ...state, query: 'soup' });
  assert.match(filtered, /Cooked soup from scratch\./);
  assert.doesNotMatch(filtered, /Blue sky over the park\./);

  assert.equal(exportJournalMarkdown([]), '# Journal\n');
});

test('journal files copy: nothing written before yes, default suggestion uses notes folder, non-destructive re-save, path safety, and Open folder', async (t) => {
  const base = await tempDir(t);
  const vault = path.join(base, 'MyVault');
  await fs.mkdir(path.join(vault, '.obsidian'), { recursive: true });
  const suggestedInVault = path.join(vault, 'Journal');
  const revealed = [];

  const mod = createJournalModule({
    canRevealFolder: () => true,
    revealFolder: async (folder) => { revealed.push(folder); },
  });
  const app = await openReaders(t, { accounts: [], modules: [knowledge, mod] });

  // Configure notes folder -> default journal suggestion points to <vault>/Journal, NOT created yet
  assert.equal((await app.person('/api/knowledge/folder', { folder: vault })).status, 200);
  await app.person('/api/journal/settings', { enabled: true });
  const beforeYes = (await app.person('/api/journal/list')).body;
  assert.equal(beforeYes.copyToFiles, false);
  assert.equal(beforeYes.suggestedFolder, suggestedInVault);
  await assert.rejects(fs.stat(suggestedInVault), 'must never create Journal folder before person says yes');

  // Writing an entry before enabling copyToFiles does NOT create any files
  const added = await app.person('/api/journal/add', { text: 'First entry before files.', day: '2026-12-15', time: '08:30', prompt: '' });
  assert.equal(added.status, 200);
  await assert.rejects(fs.stat(suggestedInVault), 'must still not create folder silently');

  // Path safety: hidden folder, relative path, and symlinked folder are all refused
  const hiddenDir = path.join(base, '.hidden-journal');
  assert.equal((await app.person('/api/journal/settings', { copyToFiles: true, copyFolder: hiddenDir })).status, 400);
  assert.equal((await app.person('/api/journal/settings', { copyToFiles: true, copyFolder: 'relative/journal' })).status, 400);

  const outside = await tempDir(t);
  const symFolder = path.join(base, 'sym-journal');
  await fs.symlink(outside, symFolder);
  assert.equal((await app.person('/api/journal/settings', { copyToFiles: true, copyFolder: symFolder })).status, 400);
  assert.equal((await app.person('/api/journal/settings', { copyToFiles: true, copyFolder: path.join(symFolder, 'nested') })).status, 400);

  // Person says yes with suggested vault/Journal -> folder created, Obsidian detected, existing entry written
  const enabledRes = await app.person('/api/journal/settings', { copyToFiles: true, copyFolder: suggestedInVault });
  assert.equal(enabledRes.status, 200);
  assert.equal(enabledRes.body.copyToFiles, true);
  assert.equal(enabledRes.body.folderAvailable, true);
  assert.equal(enabledRes.body.folderIsObsidian, true);
  assert.equal(enabledRes.body.folderVaultName, 'MyVault');

  const dayFile = path.join(suggestedInVault, '2026-12-15.md');
  const firstMd = await fs.readFile(dayFile, 'utf8');
  assert.match(firstMd, /# 2026-12-15/);
  assert.match(firstMd, /First entry before files\./);

  // Person adds hand-written notes to the day file; editing and adding in Counterphase keeps them intact
  const handNote = '\n## My own afternoon note\nSketched the bridge from the south bank.\n';
  await fs.writeFile(dayFile, `${firstMd}${handNote}`, 'utf8');

  const edited = await app.person('/api/journal/edit', { id: added.body.entry.id, text: 'First entry updated cleanly.' });
  assert.equal(edited.status, 200);
  const afterEdit = await fs.readFile(dayFile, 'utf8');
  assert.match(afterEdit, /First entry updated cleanly\./);
  assert.match(afterEdit, /Sketched the bridge from the south bank\./);

  const second = await app.person('/api/journal/add', { text: 'Evening tea by the window.', day: '2026-12-15', time: '20:10', prompt: '' });
  assert.equal(second.status, 200);
  const afterSecond = await fs.readFile(dayFile, 'utf8');
  assert.match(afterSecond, /Sketched the bridge from the south bank\./);
  assert.match(afterSecond, /Evening tea by the window\./);

  // Deleting all Counterphase entries on that day still keeps the person's hand-added text!
  await app.person('/api/journal/delete', { id: added.body.entry.id });
  await app.person('/api/journal/delete', { id: second.body.entry.id });
  const afterDelete = await fs.readFile(dayFile, 'utf8');
  assert.match(afterDelete, /Sketched the bridge from the south bank\./);
  assert.doesNotMatch(afterDelete, /First entry updated cleanly\./);
  assert.doesNotMatch(afterDelete, /Evening tea by the window\./);

  // Symlink inside journal folder for a day file is refused
  const realSuggested = await fs.realpath(suggestedInVault);
  const escapeMd = path.join(realSuggested, '2026-12-16.md');
  const secretFile = path.join(outside, 'secret.md');
  await fs.writeFile(secretFile, 'do not touch', 'utf8');
  await fs.symlink(secretFile, escapeMd);
  assert.equal((await safeJournalPath(realSuggested, realSuggested, '2026-12-16.md')).ok, false);
  assert.equal((await app.person('/api/journal/add', { text: 'Should be refused.', day: '2026-12-16', time: '09:00' })).status, 400);
  assert.equal(await fs.readFile(secretFile, 'utf8'), 'do not touch');

  // Open folder works for person, refused for agent
  const openRes = await app.person('/api/journal/open-folder', {});
  assert.equal(openRes.status, 200);
  assert.deepEqual(revealed, [realSuggested]);
  assert.notEqual((await app.agent('/api/journal/open-folder', {})).status, 200);

  // Default suggestion without a notes folder points to ~/Documents/Counterphase Journal
  assert.match(suggestJournalFolder(''), /Documents[\\/]Counterphase Journal$/);
  assert.equal((await inspectJournalFolder(hiddenDir, { create: false })).ok, false);

  // Settings UI renders "Where entries are kept" control cleanly
  const settingsHtml = renderJournalFilesSettings({
    journal: { filesError: '' },
    server: { journal: enabledRes.body, knowledge: { folder: vault } },
  });
  assert.match(settingsHtml, /Keep a copy as files/);
  assert.match(settingsHtml, /Obsidian vault found \(MyVault\)/);
  assert.match(settingsHtml, /data-action="journal-open-folder"/);
  assert.match(settingsHtml, /Export Markdown/);

  // New actions and form are person-only in agent/table.js
  assert.equal(PRESS['journal-files-toggle'], 'person');
  assert.equal(PRESS['journal-open-folder'], 'person');
  assert.equal(FORMS['journal-files-form'], 'person');
});

test('journal pictures: EXIF GPS stripped, size/count limits, thumbnails, file copies, and delete + Undo keeps hand-added files', async (t) => {
  const folder = await tempDir(t);
  const jpegWithGps = makeTinyJpeg({ withGpsExif: true });
  assert.ok(jpegWithGps.includes('GPS_LAT_51.5074'), 'fixture contains GPS EXIF bytes');
  assert.ok(jpegWithGps.includes('Exif'), 'fixture contains Exif header');

  // Unit check: pure JPEG stripper removes APP1/EXIF/GPS while preserving SOI + EOI
  const stripped = stripJpegMetadata(jpegWithGps);
  assert.equal(stripped[0], 0xff);
  assert.equal(stripped[1], 0xd8);
  assert.equal(stripped[stripped.length - 2], 0xff);
  assert.equal(stripped[stripped.length - 1], 0xd9);
  assert.equal(stripped.includes('Exif'), false);
  assert.equal(stripped.includes('GPS_LAT_51.5074'), false);

  // Size limit (> 10 MB refused)
  await assert.rejects(() => processPicture(Buffer.alloc(MAX_PICTURE_BYTES + 1)), (err) => err.code === 'payload_too_large');

  const app = await openReaders(t, { accounts: [], modules: [createJournalModule({ copyPicture: async () => null })] });
  await app.person('/api/journal/settings', { enabled: true, copyToFiles: true, copyFolder: folder });

  // Non-image / SVG refused
  const svgRes = await app.person('/api/journal/upload', { kind: 'picture', name: 'bad.svg', data: Buffer.from('<svg></svg>').toString('base64') });
  assert.equal(svgRes.status, 400);

  // Upload JPEG with GPS EXIF -> stripped on disk, in media endpoint, and in files-folder copy
  const up = await app.person('/api/journal/upload', { kind: 'picture', name: 'walk.jpg', data: jpegWithGps.toString('base64'), day: '2026-12-15' });
  assert.equal(up.status, 200);
  assert.match(up.body.thumbDataUrl, /^data:image\/jpeg;base64,/);

  const added = await app.person('/api/journal/add', {
    text: 'Morning light along the river.',
    day: '2026-12-15',
    time: '08:15',
    pictureIds: [up.body.attachment.id],
  });
  assert.equal(added.status, 200);
  const entry = added.body.entry;
  assert.equal(entry.pictures.length, 1);

  // Verify GPS stripped in served full image + thumbnail + files folder copy
  const fullRes = await app.person(`/api/journal/media?id=${entry.pictures[0].id}&size=full`);
  const thumbRes = await app.person(`/api/journal/media?id=${entry.pictures[0].id}&size=thumb`);
  assert.equal(fullRes.status, 200);
  assert.equal(thumbRes.status, 200);
  const fullBuf = Buffer.from(fullRes.body.dataUrl.split(',')[1], 'base64');
  assert.equal(fullBuf.includes('Exif'), false, 'served picture has no EXIF');
  assert.equal(fullBuf.includes('GPS_LAT_51.5074'), false, 'served picture has no GPS');

  const copiedPath = path.join(folder, 'attachments', entry.pictures[0].fileName);
  const copiedBuf = await fs.readFile(copiedPath);
  assert.equal(copiedBuf.includes('Exif'), false, 'copied picture in attachments/ has no EXIF');
  assert.equal(copiedBuf.includes('GPS_LAT_51.5074'), false, 'copied picture in attachments/ has no GPS');

  // Day Markdown references the picture in attachments/
  const dayMd = await fs.readFile(path.join(folder, '2026-12-15.md'), 'utf8');
  assert.match(dayMd, new RegExp(`attachments/${entry.pictures[0].fileName}`));

  // Put a hand-added file inside attachments/ -> deleting attachment or entry must NEVER delete it!
  const handFile = path.join(folder, 'attachments', 'my-sketch.txt');
  await fs.writeFile(handFile, 'kept by hand', 'utf8');

  // Count limit: adding up to 10 pictures works, 11th is refused
  const tinyClean = makeTinyJpeg({ withGpsExif: false }).toString('base64');
  for (let i = 2; i <= 10; i += 1) {
    const r = await app.person('/api/journal/upload', { kind: 'picture', name: `p${i}.jpg`, data: tinyClean, entryId: entry.id });
    assert.equal(r.status, 200, `picture ${i} should succeed`);
  }
  const eleventh = await app.person('/api/journal/upload', { kind: 'picture', name: 'p11.jpg', data: tinyClean, entryId: entry.id });
  assert.equal(eleventh.status, 400);

  // Delete single picture -> removed from attachments/ and journal-media/, Undo brings it back
  const delAtt = await app.person('/api/journal/attachment/delete', { entryId: entry.id, kind: 'picture', attachmentId: entry.pictures[0].id });
  assert.equal(delAtt.status, 200);
  await assert.rejects(fs.stat(copiedPath), 'deleted picture copy removed from attachments/');
  assert.equal(await fs.readFile(handFile, 'utf8'), 'kept by hand', 'hand-added file untouched');
  assert.equal((await app.person(`/api/journal/media?id=${entry.pictures[0].id}&size=full`)).status, 404);

  const undoAtt = await app.person('/api/journal/undo', { id: delAtt.body.undo });
  assert.equal(undoAtt.status, 200);
  assert.ok(await fs.stat(copiedPath), 'undo restores picture copy in attachments/');

  // Delete whole entry -> deletes all its picture copies, leaves hand-added file intact; Undo restores
  const delEntry = await app.person('/api/journal/delete', { id: entry.id });
  assert.equal(delEntry.status, 200);
  await assert.rejects(fs.stat(copiedPath), 'deleting entry removes picture copies');
  assert.equal(await fs.readFile(handFile, 'utf8'), 'kept by hand');

  const undoEntry = await app.person('/api/journal/undo', { id: delEntry.body.undo });
  assert.equal(undoEntry.status, 200);
  assert.ok(await fs.stat(copiedPath), 'undo entry restores picture copies');
});

test('journal audio limits, transcripts, and Write it out visibility based on local speech model', async (t) => {
  // Size limit (> 25 MB refused) and duration limit (> 10 minutes refused)
  assert.throws(() => inspectAudio(Buffer.alloc(MAX_AUDIO_BYTES + 1)), (err) => err.code === 'payload_too_large');
  assert.throws(() => inspectAudio(makeTinyWav({ durationSec: 2 }), { durationSec: 601 }), (err) => err.code === 'payload_too_large');
  assert.throws(() => inspectAudio(makeTinyWav({ durationSec: 700 })), (err) => err.code === 'payload_too_large');
  assert.throws(() => inspectAudio(Buffer.from('not audio at all')), (err) => err.code === 'invalid_request');

  const folder = await tempDir(t);
  const app = await openReaders(t, { accounts: [], modules: [journal] });
  await app.person('/api/journal/settings', { enabled: true, copyToFiles: true, copyFolder: folder });

  // Upload valid short WAV and too-long duration
  const wav = makeTinyWav({ durationSec: 3 });
  assert.equal((await app.person('/api/journal/upload', { kind: 'audio', name: 'too-long.wav', durationSec: 650, data: wav.toString('base64') })).status, 413);

  const up = await app.person('/api/journal/upload', { kind: 'audio', name: 'walk-note.wav', durationSec: 12, data: wav.toString('base64'), day: '2026-12-15' });
  assert.equal(up.status, 200);

  const added = await app.person('/api/journal/add', { text: 'Voice memo from the park.', day: '2026-12-15', time: '09:30', audioIds: [up.body.attachment.id] });
  assert.equal(added.status, 200);
  const clip = added.body.entry.audio[0];
  assert.equal(clip.durationSec, 12);
  assert.ok(await fs.stat(path.join(folder, 'attachments', clip.fileName)));

  // Save local transcript -> persisted and written to day Markdown
  const tr = await app.person('/api/journal/transcript', { entryId: added.body.entry.id, attachmentId: clip.id, transcript: 'The ducks were loud by the bridge.' });
  assert.equal(tr.status, 200);
  assert.equal(tr.body.entry.audio[0].transcript, 'The ducks were loud by the bridge.');
  const dayMd = await fs.readFile(path.join(folder, '2026-12-15.md'), 'utf8');
  assert.match(dayMd, /The ducks were loud by the bridge\./);

  // UI: "Write it out" is HIDDEN when local speech model is not ready, SHOWN when ready; camera capture on picture input
  const entryWithoutTranscript = { ...added.body.entry, audio: [{ ...clip, transcript: '' }] };
  const baseState = {
    query: '',
    journal: { isFolded: false, editingId: '', error: '', mediaCache: {}, draftPictures: [], draftAudio: [], draftLinks: [] },
    server: {
      journal: { enabled: true, window: 'all', showPrompt: false, shareWithAgent: false, entries: [entryWithoutTranscript] },
      speech: { state: 'missing' },
    },
  };
  const briefHtml = renderBriefJournal(baseState, () => '<header>Journal</header>', new Date('2026-12-15T10:00:00'));
  assert.match(briefHtml, /accept="image\/\*" capture/);
  assert.doesNotMatch(renderJournalPage(baseState), />Transcribe</);

  const readyState = { ...baseState, server: { ...baseState.server, speech: { state: 'ready' } } };
  assert.match(renderJournalPage(readyState), />Transcribe</);
});

test('journal links: safe fetch keeps URL + title only, refuses private addresses, and agent table/owner stay closed', async (t) => {
  const app = await openReaders(t, {
    accounts: [],
    pages: {
      'https://bridges.example/north': '<!doctype html><html><head><title>North Bridge History</title></head><body><p>Body should never be stored.</p></body></html>',
    },
    modules: [journal],
  });
  await app.person('/api/journal/settings', { enabled: true });

  // Public link preview returns ONLY url + title
  const preview = await app.person('/api/journal/link-preview', { url: 'https://bridges.example/north' });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.link, { url: 'https://bridges.example/north', title: 'North Bridge History' });

  // Private / local / non-HTTP addresses are refused on preview AND on add
  for (const bad of ['http://127.0.0.1/secret', 'http://localhost:3000/admin', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://169.254.169.254/latest', 'file:///etc/passwd', 'javascript:alert(1)']) {
    assert.equal((await app.person('/api/journal/link-preview', { url: bad })).status, 400, `preview must refuse ${bad}`);
    assert.equal((await app.person('/api/journal/add', { text: 'Test', links: [{ url: bad, title: 'Bad' }] })).status, 400, `add must refuse ${bad}`);
  }

  // Add entry with link -> stores only id, url, title
  const added = await app.person('/api/journal/add', {
    text: 'Worth revisiting.',
    day: '2026-12-15',
    time: '11:00',
    links: [preview.body.link],
  });
  assert.equal(added.status, 200);
  assert.equal(added.body.entry.links.length, 1);
  assert.deepEqual(Object.keys(added.body.entry.links[0]).sort(), ['id', 'title', 'url']);

  // All new controls are person-only in agent/table.js and closed in owner.js
  for (const act of ['journal-add-picture', 'journal-add-audio', 'journal-record-audio', 'journal-stop-audio', 'journal-cancel-audio', 'journal-toggle-link', 'journal-open-picture', 'journal-close-lightbox', 'journal-delete-attachment', 'journal-transcribe-audio']) {
    assert.equal(PRESS[act], 'person', act);
  }
  assert.equal(FORMS['journal-link-form'], 'person');
  assert.equal(CHOICES['journal-picture-input'], 'person');
  assert.equal(CHOICES['journal-audio-input'], 'person');
  assert.match(CLOSED, /\.journal-lightbox/);
});
