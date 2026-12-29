/**
 * P2 B proof: received attachments, draft attachments (accents, 25 MB limit, restart, Undo, SMTP + Sent copy),
 * agent `attachToDraft` (mail + Settings folders + hidden/key/symlink refusals + agent mark),
 * and delete-data, export, backup/restore and space used. Invented mail servers and data only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { deleteOwnFiles } from '../server/commands/delete-data.mjs';
import { collectExport, exportData } from '../server/commands/export.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { finish, putInPlace } from '../server/modules/keep/restore.mjs';
import { folderSize } from '../server/modules/keep/space.mjs';
import { MAX_ATTACHMENTS_BYTES, resolveAgentFile } from '../server/modules/mail/attachments.mjs';
import { composeMail } from '../server/modules/mail/compose.mjs';
import { parseMessage } from '../server/modules/mail/mime.mjs';
import { zip } from '../server/zip.mjs';
import { inSent, pause, startWriting } from './send-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const multipartMail = (subject, filename, payload, contentType = 'text/plain') => Buffer.from([
  'Date: Mon, 14 Dec 2026 09:00:00 +0000',
  'From: Nora <nora@farrow.example>',
  'To: Ada <ada@example.org>',
  `Subject: ${subject}`,
  `Message-ID: <${Math.random().toString(16).slice(2)}@farrow.example>`,
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="BOUND"',
  '',
  '--BOUND',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Please see the attached file.',
  '--BOUND',
  `Content-Type: ${contentType}; name="${filename}"`,
  `Content-Disposition: attachment; filename="${filename}"`,
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from(payload).toString('base64'),
  '--BOUND--',
  '',
].join('\r\n'));

test('received attachment is fetched only on click, name is made safe, and mismatched preview is refused', async (t) => {
  const { mail } = await startWriting(t, {
    inbox: [
      multipartMail('Quarterly notes', '../evil:name?.txt', 'Hello from attachment'),
      multipartMail('Spoofed', 'fake.pdf', 'not actually a pdf', 'application/pdf'),
    ],
  });
  const notes = mail.items().find((one) => one.title === 'Quarterly notes');
  const opened = await mail.call(`message?id=${encodeURIComponent(notes.id)}`);
  assert.equal(opened.files.length, 1);
  assert.ok(opened.files[0].size);

  // Save fetches bytes on demand and sanitises the filename.
  const saved = await mail.call('file', { id: notes.id, n: 0, toSave: true });
  assert.ok(!saved.name.includes('/') && !saved.name.includes('..') && !saved.name.includes(':'), saved.name);
  assert.equal(Buffer.from(saved.data, 'base64').toString('utf8'), 'Hello from attachment');

  // Preview of plain text works.
  const looked = await mail.call('file', { id: notes.id, n: 0 });
  assert.equal(looked.text, 'Hello from attachment');

  // Spoofed PDF (wrong magic bytes) is refused on preview, never opened or run.
  const spoofed = mail.items().find((one) => one.title === 'Spoofed');
  await assert.rejects(mail.call('file', { id: spoofed.id, n: 0 }), /not what its name says/);
  const savedSpoofed = await mail.call('file', { id: spoofed.id, n: 0, toSave: true });
  assert.equal(Buffer.from(savedSpoofed.data, 'base64').toString('utf8'), 'not actually a pdf');
});

test('composeMail encodes accented filenames (RFC 2231) and round-trips through MIME parser', () => {
  const payload = Buffer.from('PDF-bytes-résumé-content');
  const raw = composeMail({
    from: { name: 'Ada', address: 'ada@example.org' },
    to: [{ name: 'Nora', address: 'nora@farrow.example' }],
    cc: [],
    subject: 'Draft with accent',
    text: 'Attached is the file.',
    at: Date.UTC(2026, 11, 14, 12, 0, 0),
    messageId: '<accent-test@example.org>',
    attachments: [{ name: 'résumé-été.pdf', type: 'application/pdf', bytes: payload }],
  });
  assert.match(raw, /Content-Type: multipart\/mixed;\s+boundary=/);
  assert.match(raw, /filename\*=UTF-8''r%C3%A9sum%C3%A9-%C3%A9t%C3%A9\.pdf/);
  const parsed = parseMessage(Buffer.from(raw, 'latin1'));
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].name, 'résumé-été.pdf');
  assert.equal(parsed.attachments[0].bytes, payload.length);
});

test('draft attachments: attach, remove + Undo, 25 MB limit, restart, 10s Undo, SMTP delivery and Sent copy', async (t) => {
  const { mail, write, open, smtp, imap, stateOf } = await startWriting(t, { undoMs: 80, copiesMs: [10, 20, 40] });
  const draft = await write({ to: 'nora@farrow.example', subject: 'With files', text: 'Here are the files.' });

  // Attach an accented file and a second file.
  const pdfBytes = Buffer.from('%PDF-1.4\nhello accented file');
  const attached1 = (await mail.call('draft/attach', { id: draft.id, name: 'résumé-été.pdf', type: 'application/pdf', data: pdfBytes.toString('base64') })).draft;
  assert.equal(attached1.files.length, 1);
  assert.equal(attached1.files[0].name, 'résumé-été.pdf');

  const txtBytes = Buffer.from('Second attachment');
  const attached2 = (await mail.call('draft/attach', { id: draft.id, name: 'notes.txt', type: 'text/plain', data: txtBytes.toString('base64') })).draft;
  assert.equal(attached2.files.length, 2);

  await assert.rejects(mail.call('draft/attach', { id: draft.id, version: attached1.version, name: 'stale.txt', data: txtBytes.toString('base64') }), { code: 'conflict' });
  assert.equal((await mail.call(`draft?id=${draft.id}`)).draft.files.length, 2);

  // Remove second file, then restore with Undo (reattach).
  const file2Id = attached2.files[1].id;
  const afterRemove = (await mail.call('draft/unattach', { id: draft.id, fileId: file2Id })).draft;
  assert.equal(afterRemove.files.length, 1);
  const afterUndo = (await mail.call('draft/reattach', { id: draft.id, fileId: file2Id })).draft;
  assert.equal(afterUndo.files.length, 2);

  // 25 MB limit enforced before sending.
  const tooBig = Buffer.alloc(MAX_ATTACHMENTS_BYTES + 1, 65);
  await assert.rejects(
    mail.call('draft/attach', { id: draft.id, name: 'huge.bin', data: tooBig.toString('base64') }),
    { code: 'payload_too_large' },
  );

  // Survives a restart with both attachments intact.
  const restarted = await open();
  const afterRestart = (await restarted.call(`draft?id=${draft.id}`)).draft;
  assert.equal(afterRestart.files.length, 2);
  assert.equal(afterRestart.files[0].name, 'résumé-été.pdf');

  // 10-second Undo works with attachments.
  const waiting = (await restarted.call('send', { id: draft.id, version: afterRestart.version })).draft;
  assert.equal(waiting.state, 'waiting');
  const undone = (await restarted.call('send/undo', { id: draft.id })).draft;
  assert.equal(undone.state, 'draft');
  assert.equal(undone.files.length, 2);
  assert.equal(smtp.accepted.length, 0);

  // Send for real to invented SMTP server and verify Sent copy on invented IMAP server.
  await restarted.call('send', { id: draft.id, version: undone.version });
  for (let i = 0; i < 60 && smtp.accepted.length < 1; i += 1) await pause(20);
  assert.equal(smtp.accepted.length, 1);
  const sentRaw = smtp.accepted[0].raw;
  assert.match(sentRaw, /filename\*=UTF-8''r%C3%A9sum%C3%A9-%C3%A9t%C3%A9\.pdf/);
  assert.match(sentRaw, /filename="notes\.txt"/);
  const parsedSent = parseMessage(Buffer.from(sentRaw, 'latin1'));
  assert.deepEqual(parsedSent.attachments.map((a) => a.name), ['résumé-été.pdf', 'notes.txt']);

  // Wait for Sent copy to land in IMAP Sent folder.
  for (let i = 0; i < 60 && !inSent(imap).length; i += 1) await pause(20);
  assert.equal(inSent(imap).length, 1);
  assert.match(inSent(imap)[0], /filename\*=UTF-8''r%C3%A9sum%C3%A9-%C3%A9t%C3%A9\.pdf/);
});

test('attachToDraft: mail attachment (respecting privacy), Settings folders, hidden/key/symlink refusals, agent mark', async (t) => {
  const { mail, write } = await startWriting(t, {
    inbox: [
      multipartMail('Open mail', 'public-doc.txt', 'Public attachment body'),
      multipartMail('Private mail', 'secret-doc.txt', 'Private attachment body'),
    ],
  });
  // Open this account to the agent, and mark one mail private.
  const [{ id: accountId }] = (await mail.call('accounts')).accounts;
  await mail.choose('account', { account: accountId, ai: 'agent' });
  const openItem = mail.items().find((i) => i.title === 'Open mail');
  const privateItem = mail.items().find((i) => i.title === 'Private mail');
  await mail.call('private', { id: privateItem.id, private: true });

  const draft = await write({ to: 'nora@farrow.example', subject: 'Agent attach', text: 'See attached.' });
  const agentAttach = (body, by = 'ask') => mail.call('draft/agent-attach', body, by);

  // 1. Agent attaches from a mail it may see -> succeeds and is marked with addedBy.
  const res1 = await agentAttach({ draftId: draft.id, fromMail: { id: openItem.id, n: 0 } }, 'ask');
  assert.equal(res1.draft.files.length, 1);
  assert.equal(res1.draft.files[0].name, 'public-doc.txt');
  assert.equal(res1.draft.files[0].addedBy, 'Ask');

  // 2. Agent tries to attach from a private mail -> refused!
  await assert.rejects(
    agentAttach({ draftId: draft.id, fromMail: { id: privateItem.id, n: 0 } }, 'ask'),
    { code: 'not_found' },
  );

  // 3. Before any folder is configured in Settings ("none to begin with") -> refused!
  const allowedDir = await tempDir(t);
  const outsideDir = await tempDir(t);
  await fs.writeFile(path.join(allowedDir, 'budget-plan.txt'), 'Plan text');
  await fs.writeFile(path.join(allowedDir, 'notes-é.txt'), 'Accented file');
  await fs.writeFile(path.join(allowedDir, '.env'), 'SECRET=1');
  await fs.writeFile(path.join(allowedDir, 'server.pem'), 'PRIVATE KEY');
  await fs.writeFile(path.join(allowedDir, 'id_rsa'), 'SSH KEY');
  await fs.mkdir(path.join(allowedDir, '.hidden'), { recursive: true });
  await fs.writeFile(path.join(allowedDir, '.hidden', 'inside.txt'), 'hidden');
  await fs.writeFile(path.join(outsideDir, 'outside.txt'), 'outside');
  await fs.symlink(path.join(outsideDir, 'outside.txt'), path.join(allowedDir, 'escape-link.txt'));

  await assert.rejects(agentAttach({ draftId: draft.id, name: 'budget-plan.txt' }), { code: 'not_allowed' });

  // 4. Add allowed folder in Settings.
  const updated = await mail.call('attach-folders', { add: allowedDir });
  assert.deepEqual(updated.settings.attachFolders, [await fs.realpath(allowedDir)]);

  // Find by name -> succeeds with addedBy mark.
  const res2 = await agentAttach({ draftId: draft.id, name: 'budget-plan.txt' }, 'ask');
  assert.equal(res2.draft.files.length, 2);
  assert.equal(res2.draft.files[1].name, 'budget-plan.txt');
  assert.equal(res2.draft.files[1].addedBy, 'Ask');

  // Outside agent gives explicit file path inside allowed folder -> succeeds.
  const res3 = await agentAttach({ draftId: draft.id, file: path.join(allowedDir, 'notes-é.txt') }, 'agent');
  assert.equal(res3.draft.files.length, 3);
  assert.equal(res3.draft.files[2].name, 'notes-é.txt');
  assert.equal(res3.draft.files[2].addedBy, 'your agent');

  // Security refusals: hidden file, hidden dir, keys, symlink outside, outside path.
  for (const bad of [
    { file: path.join(allowedDir, '.env') },
    { name: '.env' },
    { file: path.join(allowedDir, 'server.pem') },
    { name: 'server.pem' },
    { file: path.join(allowedDir, 'id_rsa') },
    { name: 'id_rsa' },
    { file: path.join(allowedDir, '.hidden', 'inside.txt') },
    { name: 'inside.txt' },
    { file: path.join(allowedDir, 'escape-link.txt') },
    { name: 'escape-link.txt' },
    { file: path.join(outsideDir, 'outside.txt') },
  ]) {
    await assert.rejects(resolveAgentFile([allowedDir], bad), (err) => ['not_allowed', 'not_found'].includes(err.code), JSON.stringify(bad));
  }

  // Removing folder in Settings blocks future attaches.
  const removed = await mail.call('attach-folders', { remove: await fs.realpath(allowedDir) });
  assert.deepEqual(removed.settings.attachFolders, []);
  await assert.rejects(agentAttach({ draftId: draft.id, name: 'budget-plan.txt' }), { code: 'not_allowed' });
});

test('delete data, export, backup/restore and space used all take attachment files into account', async (t) => {
  const { mail, write, dataDir } = await startWriting(t);
  const draft = await write({ to: 'nora@farrow.example', subject: 'Lifecycle', text: 'Testing files.' });
  const bytes = Buffer.alloc(12_345, 77);
  const attached = (await mail.call('draft/attach', { id: draft.id, name: 'report-é.bin', data: bytes.toString('base64') })).draft;
  const fileId = attached.files[0].id;

  // 1. Space used includes attachments folder.
  assert.equal(await folderSize(path.join(dataDir, 'attachments')), 12_345);

  // 2. Export (both folder and zip) includes the attachment bytes.
  const exported = await collectExport({ dataDir });
  const expFile = exported.files.find((f) => f.name === `attachments/${draft.id}/report-é.bin`);
  assert.ok(expFile, 'attachment present in collectExport');
  assert.deepEqual(expFile.bytes, bytes);
  const zipBuf = zip(exported.files);
  assert.ok(zipBuf.length > 100);
  const outFolder = path.join(await tempDir(t), 'out');
  await exportData({ dataDir, folder: outFolder });
  assert.deepEqual(await fs.readFile(path.join(outFolder, `attachments/${draft.id}/report-é.bin`)), bytes);

  // 3. Backup copies attachments/, and restore brings back a deleted attachment file.
  const backups = await openBackups({ dataDir, store: mail.store });
  await backups.daily();
  const [latest] = await backups.list();
  assert.deepEqual(await fs.readFile(path.join(latest.dir, 'attachments', fileId)), bytes);
  await fs.rm(path.join(dataDir, 'attachments', fileId));
  await putInPlace({ dataDir, backup: latest, at: Date.now() });
  await finish(dataDir);
  assert.deepEqual(await fs.readFile(path.join(dataDir, 'attachments', fileId)), bytes);

  // 4. Delete data removes attachments/ completely.
  await deleteOwnFiles(dataDir);
  assert.ok(!(await fs.readdir(dataDir).catch(() => [])).includes('attachments'));
});
