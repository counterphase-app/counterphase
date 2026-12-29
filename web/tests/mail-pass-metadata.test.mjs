/**
 * Minimal event metadata for sender `.pkpass` attachments, read only from the raw MIME bytes that
 * sync already fetched, and exposed only on the person's `/api/mail/message` file details. Synthetic
 * data only; goes through the real sync and read paths against our own loopback IMAP server.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zip } from '../server/zip.mjs';
import { passEventMetadata } from '../server/modules/mail/pass-metadata.mjs';
import { imapTime } from './mail-server.mjs';
import { fakeCredentials, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

/** @param {object} pass @param {{ withManifest?: boolean, withSignature?: boolean }} [options] */
function pkpass(pass, { withManifest = true, withSignature = true } = {}) {
  const files = [{ name: 'pass.json', text: JSON.stringify(pass) }];
  if (withManifest) files.push({ name: 'manifest.json', text: JSON.stringify({ 'pass.json': 'sha', 'icon.png': 'sha' }) });
  if (withSignature) files.push({ name: 'signature', bytes: Buffer.from('signed-bytes') });
  return zip(files);
}

/** One `.pkpass` MIME part, base64-encoded, with the Apple pass content type. */
const passPart = (filename, bytes) => `Content-Type: application/vnd.apple.pkpass; name=${filename}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=${filename}\r\n\r\n${bytes.toString('base64')}`;

/** A full multipart/mixed raw message with a leading text part and the given pass parts. */
function mimeMessage({ subject = 'Your tickets', parts = [] } = {}) {
  const boundary = 'cp-b';
  const body = [`--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHere are your tickets.\r\n`, ...parts.map((part) => `--${boundary}\r\n${part}\r\n`)].join('') + `--${boundary}--\r\n`;
  return Buffer.from(`From: sender@example.org\r\nTo: ${USER}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nMessage-ID: <${subject.replace(/\W/g, '')}@example.org>\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${body}`, 'utf8');
}

const mail = (uid, subject, raw) => ({ uid, at: imapTime(T0 - uid * 60_000), raw });
const form = (port) => ({ type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port, password: PASSWORD, label: 'Home' });

async function connect(t, imap) {
  const app = await startModule(t, { dataDir: await tempDir(t) });
  const { accounts: [account] } = await app.call('accounts', form(imap.port));
  const source = `mail:${account.id}`;
  await until(async () => (await app.call('accounts')).accounts.every(({ state }) => state === 'ok'), 'the mailbox');
  return { ...app, source };
}

const comedyPass = () => ({
  description: 'Comedy Night',
  organizationName: 'Funny Events',
  passTypeIdentifier: 'pass.com.example.comedy',
  serialNumber: 'SN-1001',
  relevantDate: '2026-12-20T19:30:00Z',
  eventTicket: {
    primaryFields: [{ key: 'event', value: 'Comedy Night' }],
    secondaryFields: [{ key: 'section', value: 'B' }, { key: 'row', value: '4' }, { key: 'seat', value: '12' }],
  },
  locations: [{ relevantText: 'The Apollo Theatre' }],
  barcodes: [{ format: 'PKBarcodeFormatQR', message: 'QR-CODE-123' }],
});

const jazzPass = () => ({
  description: 'Jazz Evening',
  organizationName: 'Jazz Club',
  passTypeIdentifier: 'pass.com.example.jazz',
  serialNumber: 'SN-2002',
  relevantDate: '2026-12-21T20:00:00Z',
  eventTicket: {
    primaryFields: [{ key: 'event', value: 'Jazz Evening' }],
    secondaryFields: [{ key: 'section', value: 'A' }, { key: 'row', value: '1' }, { key: 'seat', value: '2' }],
  },
  locations: [{ relevantText: 'The Jazz Club' }],
  barcodes: [{ format: 'PKBarcodeFormatQR', message: 'QR-CODE-456' }],
});

test('a pass-only message exposes minimal event metadata on the person read, and nothing else', async (t) => {
  const imap = await startImap(t, { messages: [mail(1, 'Comedy', mimeMessage({ subject: 'Comedy', parts: [passPart('comedy.pkpass', pkpass(comedyPass()))] }))] });
  const app = await connect(t, imap);
  await until(() => app.items().length === 1, 'the message');
  const [{ id }] = app.items();

  const opened = await app.call(`message?id=${id}`);
  assert.equal(opened.files.length, 1);
  const file = opened.files[0];
  assert.equal(file.n, 0);
  assert.equal(file.name, 'comedy.pkpass');
  assert.deepEqual(file.event, {
    kind: 'event',
    name: 'Comedy Night',
    startsAt: new Date('2026-12-20T19:30:00Z').toISOString(),
    location: 'The Apollo Theatre',
    seat: 'Section B, Row 4, Seat 12',
  });

  // Only the event fields, never a credential or the pass bytes.
  assert.deepEqual(Object.keys(file.event).sort(), ['kind', 'location', 'name', 'seat', 'startsAt']);
  const serialized = JSON.stringify(file);
  assert.equal(serialized.includes('QR-CODE-123'), false, 'no barcode');
  assert.equal(serialized.includes('SN-1001'), false, 'no serial');
  assert.equal(serialized.includes('pass.com.example.comedy'), false, 'no pass type identifier');
  assert.equal(serialized.includes('signed-bytes'), false, 'no pass bytes');

  // Nothing extra was downloaded: only the whole-body fetch, never a part fetch.
  assert.equal(imap.commands.some((command) => /BODY\.PEEK\[\d/.test(command)), false, 'no extra BODY.PEEK');
});

test('two passes in one message keep their own per-file n and metadata', async (t) => {
  const imap = await startImap(t, {
    messages: [mail(1, 'Two passes', mimeMessage({ subject: 'Two passes', parts: [passPart('comedy.pkpass', pkpass(comedyPass())), passPart('jazz.pkpass', pkpass(jazzPass()))] }))],
  });
  const app = await connect(t, imap);
  await until(() => app.items().length === 1, 'the message');
  const [{ id }] = app.items();

  const { files } = await app.call(`message?id=${id}`);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map(({ n, name }) => [n, name]), [[0, 'comedy.pkpass'], [1, 'jazz.pkpass']]);
  assert.deepEqual(files[0].event, { kind: 'event', name: 'Comedy Night', startsAt: new Date('2026-12-20T19:30:00Z').toISOString(), location: 'The Apollo Theatre', seat: 'Section B, Row 4, Seat 12' });
  assert.deepEqual(files[1].event, { kind: 'event', name: 'Jazz Evening', startsAt: new Date('2026-12-21T20:00:00Z').toISOString(), location: 'The Jazz Club', seat: 'Section A, Row 1, Seat 2' });
});

test('an agent is refused the message details, so never sees the event metadata', async (t) => {
  const imap = await startImap(t, { messages: [mail(1, 'Comedy', mimeMessage({ subject: 'Comedy', parts: [passPart('comedy.pkpass', pkpass(comedyPass()))] }))] });
  const app = await connect(t, imap);
  await until(() => app.items().length === 1, 'the message');
  const [{ id }] = app.items();

  await assert.rejects(app.call(`message?id=${id}`, undefined, 'agent'), { code: 'not_allowed' });
  // The agent's item view names attachments but carries no pass event metadata or credentials.
  const item = app.items()[0];
  assert.equal(JSON.stringify(item).includes('Comedy Night'), false, 'no event name in the item');
  assert.equal(JSON.stringify(item).includes('QR-CODE-123'), false, 'no barcode in the item');
});

test('a truncated or invalid pass yields no event metadata (no guessing)', async (t) => {
  const imap = await startImap(t, {
    messages: [
      mail(1, 'Truncated', mimeMessage({ subject: 'Truncated', parts: [passPart('ticket.pkpass', pkpass(comedyPass()).subarray(0, 32))] })),
      mail(2, 'Invalid', mimeMessage({ subject: 'Invalid', parts: [passPart('ticket.pkpass', Buffer.from('this is not a zip archive'))] })),
    ],
  });
  const app = await connect(t, imap);
  await until(() => app.items().length === 2, 'the messages');

  const opened = (title) => app.call(`message?id=${app.items().find(({ title: t }) => t === title).id}`);
  const truncated = await opened('Truncated');
  const invalid = await opened('Invalid');
  assert.equal(truncated.files.length, 1);
  assert.equal(invalid.files.length, 1);
  assert.equal('event' in truncated.files[0], false, 'truncated pass must not guess');
  assert.equal('event' in invalid.files[0], false, 'invalid pass must not guess');
});

test('passEventMetadata never guesses when the raw pass count disagrees with the file list', () => {
  const one = passPart('ticket.pkpass', pkpass(comedyPass()));
  const raw = mimeMessage({ subject: 'x', parts: [one] });
  const passFile = { name: 'ticket.pkpass', mime: 'application/vnd.apple.pkpass' };

  // One pass file but a raw MIME with none: missing, so null.
  assert.equal(passEventMetadata(Buffer.from('From: x@example.org\r\n\r\nno pass here'), [passFile]), null);
  // Two pass files but only one pass in the raw: a mismatch, so null.
  assert.equal(passEventMetadata(raw, [passFile, passFile]), null);
  // No pass files at all: an empty map, and nothing is scanned.
  assert.deepEqual([...passEventMetadata(raw, [{ name: 'x.pdf', mime: 'application/pdf' }])], []);
});
