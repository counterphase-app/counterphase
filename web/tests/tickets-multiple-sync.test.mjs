/**
 * A pass-only mail with several sender `.pkpass` files: real loopback IMAP sync feeds the Brief's
 * same-day ticket-wallet cards. Two same-day passes appear as their own cards and each route serves
 * only that card's attachment; tomorrow's pass stays out of today's Brief and routes; no pass bytes
 * or barcode values reach status, and no attachment part is fetched in the background. Synthetic
 * loopback IMAP and a temp data/home dir only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zip } from '../server/zip.mjs';
import { APPLE_PASS_CONTENT_TYPE } from '../server/modules/brief/tickets-wallet.mjs';
import { qrCode } from '../server/phone/qr-code.mjs';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import choices from '../server/modules/choices/index.mjs';
import { fakeCredentials, PASSWORD, startImap, tempDir, T0, until, USER } from './server-mail-helpers.mjs';
import { imapTime } from './mail-server.mjs';

/** @param {object} pass */
function pkpass(pass) {
  return zip([
    { name: 'pass.json', text: JSON.stringify(pass) },
    { name: 'manifest.json', text: JSON.stringify({ 'pass.json': 'sha', 'icon.png': 'sha' }) },
    { name: 'signature', bytes: Buffer.from('signed-bytes') },
  ]);
}

/** One `.pkpass` MIME part, base64-encoded, with the Apple pass content type. */
const passPart = (filename, bytes) => `Content-Type: application/vnd.apple.pkpass; name=${filename}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=${filename}\r\n\r\n${bytes.toString('base64')}`;

/** A multipart/mixed message whose only parts are the attached passes: no ticket text to fall back on. */
function passOnlyMessage({ subject, parts }) {
  const boundary = 'cp-multi-pass';
  const body = `${parts.map((part) => `--${boundary}\r\n${part}\r\n`).join('')}--${boundary}--\r\n`;
  return Buffer.from(
    `From: Tickets <tickets@example.org>\r\nTo: ${USER}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nMessage-ID: <${subject.replace(/\W/g, '')}@example.org>\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${body}`,
    'utf8',
  );
}

/** A signed event pass with a QR barcode in ISO-8859-1. */
function eventPass({ description, organization, passType, serial, relevantDate, location, seat, code }) {
  return pkpass({
    description,
    organizationName: organization,
    passTypeIdentifier: passType,
    serialNumber: serial,
    relevantDate,
    eventTicket: {
      primaryFields: [{ key: 'event', value: description }],
      secondaryFields: [
        { key: 'section', value: seat.section },
        { key: 'row', value: seat.row },
        { key: 'seat', value: seat.seat },
      ],
    },
    locations: [{ relevantText: location }],
    barcodes: [{ format: 'PKBarcodeFormatQR', message: code, messageEncoding: 'iso-8859-1' }],
  });
}

const localDay = (ms) => new Date(ms).toLocaleDateString('en-CA');
const atLocal = (day, hour, minute) => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, hour, minute, 0, 0).toISOString();
};
const nextDay = (day) => {
  const [year, month, date] = day.split('-').map(Number);
  return localDay(new Date(year, month - 1, date + 1, 12, 0, 0, 0).getTime());
};
const matrixOf = (code) => qrCode(Buffer.from(code, 'latin1')).map((row) => row.map(Number).join(''));

test('pass-only mail with two same-day passes and a third tomorrow yields two Brief cards, own bytes and own QR, and no tomorrow', async (t) => {
  const today = localDay(T0);
  const tomorrow = nextDay(today);
  assert.notEqual(tomorrow, today);

  const comedyBytes = eventPass({
    description: 'Comedy Night',
    organization: 'Funny Events',
    passType: 'pass.com.example.comedy',
    serial: 'SN-1001',
    relevantDate: atLocal(today, 19, 30),
    location: 'The Apollo Theatre',
    seat: { section: 'B', row: '4', seat: '12' },
    code: 'QR-CODE-123',
  });
  const jazzBytes = eventPass({
    description: 'Jazz Evening',
    organization: 'Jazz Club',
    passType: 'pass.com.example.jazz',
    serial: 'SN-2002',
    relevantDate: atLocal(today, 21, 0),
    location: 'The Jazz Club',
    seat: { section: 'A', row: '1', seat: '2' },
    code: 'QR-CODE-456',
  });
  const tomorrowBytes = eventPass({
    description: 'Tomorrow Screening',
    organization: 'Rialto Cinema',
    passType: 'pass.com.example.rialto',
    serial: 'SN-3003',
    relevantDate: atLocal(tomorrow, 20, 0),
    location: 'The Rialto Cinema',
    seat: { section: 'C', row: '7', seat: '9' },
    code: 'QR-CODE-789',
  });
  assert.equal(comedyBytes.equals(jazzBytes), false);
  assert.equal(jazzBytes.equals(tomorrowBytes), false);

  const raw = passOnlyMessage({
    subject: 'Your tickets',
    parts: [
      passPart('comedy.pkpass', comedyBytes),
      passPart('jazz.pkpass', jazzBytes),
      passPart('tomorrow.pkpass', tomorrowBytes),
    ],
  });
  const imap = await startImap(t, { messages: [{ uid: 1, at: imapTime(T0 - 60_000), raw }] });

  const dataDir = await tempDir(t);
  const now = () => T0;
  const store = await openFeedStore({ dataDir, now });
  t.after(() => store.close());
  const doors = openDoors(store);
  const warnings = [];
  const started = await startModules([
    choices,
    createBriefModule(),
    createMailModule({ credentials: fakeCredentials(), tickMs: 5, imapOptions: { plainLoopback: true } }),
  ], {
    dataDir, store, doors, now,
    readConfig: async () => ({}),
    getFeeds: async () => [],
    onWarning: (message) => { warnings.push(message); },
    fetchFn: async () => assert.fail('no network'),
  });
  t.after(() => started.stop());

  const invoke = (method, path, body = undefined, by = 'person') => {
    const [clean, query = ''] = path.split('?');
    return started.getRoutes(clean)[method].handle({ body, query: new URLSearchParams(query), by });
  };
  const form = (port) => ({ type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port, password: PASSWORD, label: 'Home' });

  const account = await invoke('POST', '/api/mail/accounts', form(imap.port));
  assert.ok(account.body.accounts[0]);
  await until(async () => {
    const { accounts } = (await invoke('GET', '/api/mail/accounts')).body;
    return accounts.length === 1 && accounts.every(({ state }) => state === 'ok');
  }, 'the mailbox');

  const read = () => started.status(doors.person).brief?.ticketWallet;
  await until(() => read()?.items?.length === 2, `the Brief to build two same-day cards${warnings.length ? ` (warnings: ${warnings.join('; ')})` : ''}`);

  // No background download of any attachment part: only the whole-body sync and metadata reads.
  assert.equal(imap.commands.filter((command) => /BODY\.PEEK\[\d/.test(command)).length, 0, 'no attachment part is fetched in the background');

  const status = started.status(doors.person);
  const ticketWallet = status.brief.ticketWallet;
  assert.equal(ticketWallet.date, today);
  assert.equal(ticketWallet.items.length, 2, 'only the two same-day passes become cards');

  const [comedy, jazz] = ticketWallet.items;
  assert.deepEqual(
    ticketWallet.items.map((item) => item.event.name),
    ['Comedy Night', 'Jazz Evening'],
    'the two cards keep their own pass identities',
  );
  assert.deepEqual(
    ticketWallet.items.map((item) => [item.event.location, item.event.seat]),
    [['The Apollo Theatre', 'Section B, Row 4, Seat 12'], ['The Jazz Club', 'Section A, Row 1, Seat 2']],
  );
  assert.deepEqual(
    ticketWallet.items.map((item) => item.event.startsAt),
    [atLocal(today, 19, 30), atLocal(today, 21, 0)],
  );
  assert.equal(comedy.isToday, true);
  assert.equal(jazz.isToday, true);
  assert.equal(comedy.wallet.applePass.attachmentId, '0');
  assert.equal(jazz.wallet.applePass.attachmentId, '1');
  assert.equal(comedy.wallet.applePass.filename, 'comedy.pkpass');
  assert.equal(jazz.wallet.applePass.filename, 'jazz.pkpass');
  assert.equal(comedy.wallet.applePass.contentType, APPLE_PASS_CONTENT_TYPE);
  assert.equal(jazz.wallet.applePass.contentType, APPLE_PASS_CONTENT_TYPE);

  // Nothing secret or bulky is in status: no barcode values, serials, pass bytes or tomorrow's card.
  assert.equal(comedy.wallet.applePass.barcode, null, 'the barcode is never in status');
  assert.equal(jazz.wallet.applePass.barcode, null, 'the barcode is never in status');
  const statusText = JSON.stringify(status);
  for (const secret of ['QR-CODE-123', 'QR-CODE-456', 'QR-CODE-789', 'SN-1001', 'SN-2002', 'SN-3003', 'Tomorrow Screening']) {
    assert.equal(statusText.includes(secret), false, `${secret} must not be in status`);
  }
  for (const bytes of [comedyBytes, jazzBytes, tomorrowBytes]) {
    assert.equal(statusText.includes(bytes.toString('base64')), false, 'the pass bytes must not be in status');
  }
  assert.equal(statusText.includes('signed-bytes'), false, 'the pass archive internals must not be in status');

  const sourceMailId = comedy.sourceMailId;
  assert.equal(jazz.sourceMailId, sourceMailId, 'both cards come from the same pass-only mail');

  // Each card downloads its own exact .pkpass bytes, from its own MIME part.
  const comedyPass = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(comedy.sourceMailId)}&attachmentId=${encodeURIComponent(comedy.wallet.applePass.attachmentId)}`);
  assert.equal(comedyPass.body.ok, true);
  assert.equal(comedyPass.body.contentType, APPLE_PASS_CONTENT_TYPE);
  assert.equal(comedyPass.body.name, 'comedy.pkpass');
  assert.equal(comedyPass.body.data, comedyBytes.toString('base64'));

  const jazzPass = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(jazz.sourceMailId)}&attachmentId=${encodeURIComponent(jazz.wallet.applePass.attachmentId)}`);
  assert.equal(jazzPass.body.ok, true);
  assert.equal(jazzPass.body.contentType, APPLE_PASS_CONTENT_TYPE);
  assert.equal(jazzPass.body.name, 'jazz.pkpass');
  assert.equal(jazzPass.body.data, jazzBytes.toString('base64'));
  assert.notEqual(comedyPass.body.data, jazzPass.body.data, 'the two cards never share bytes');
  assert.equal(imap.commands.some((command) => /BODY\.PEEK\[1\]/.test(command)), true, 'the first card reads its own part');
  assert.equal(imap.commands.some((command) => /BODY\.PEEK\[2\]/.test(command)), true, 'the second card reads its own part');

  // Each card's QR is its own barcode, drawn from its own bytes with that pass's encoding.
  const expectedQr = [
    { ticketIndex: 0, code: 'QR-CODE-123' },
    { ticketIndex: 1, code: 'QR-CODE-456' },
  ];
  for (const { ticketIndex, code } of expectedQr) {
    const qr = await invoke('GET', `/api/brief/ticket-wallet/qr?sourceMailId=${encodeURIComponent(sourceMailId)}&ticketIndex=${ticketIndex}`);
    assert.equal(qr.body.ok, true);
    assert.deepEqual(qr.body.barcode, { format: 'QRCode', message: code, encoding: 'iso-8859-1' });
    assert.deepEqual(qr.body.matrix, matrixOf(code), 'the matrix encodes this card\'s own code');
  }
  assert.notDeepEqual(matrixOf('QR-CODE-123'), matrixOf('QR-CODE-456'));

  // Tomorrow's pass is not served by either Brief route, even when asked for directly.
  const tomorrowPass = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=2`);
  assert.equal(tomorrowPass.status, 404, 'tomorrow\'s pass bytes are not served');
  assert.notEqual(tomorrowPass.body?.ok, true);
  assert.notEqual(tomorrowPass.body?.data, tomorrowBytes.toString('base64'));
  const tomorrowQr = await invoke('GET', `/api/brief/ticket-wallet/qr?sourceMailId=${encodeURIComponent(sourceMailId)}&ticketIndex=2`);
  assert.equal(tomorrowQr.body?.barcode ?? null, null, 'tomorrow\'s QR barcode is not served');
  assert.equal(tomorrowQr.body?.matrix ?? null, null, 'tomorrow\'s QR matrix is not served');
});
