/**
 * tickets-wallet-scope: the person-only `.pkpass`/QR routes are scoped to current, visible,
 * same-day Brief items, fail closed on non-current or renamed references, and never keep whole
 * mail bodies in cache. Synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zip } from '../server/zip.mjs';
import { APPLE_PASS_CONTENT_TYPE, confirmPassDownload, createTicketWalletRefs } from '../server/modules/brief/tickets-wallet.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import choices from '../server/modules/choices/index.mjs';
import { fakeCredentials, message, PASSWORD, startImap, tempDir, T0, until, USER } from './server-mail-helpers.mjs';
import { imapTime } from './mail-server.mjs';

/** A valid, signed `.pkpass` ZIP with a QR barcode on the given day. */
function pkpass({ description = 'Comedy Night', relevantDate = '2026-12-13T19:30:00Z', code = 'QR-CODE-123' } = {}) {
  const files = [
    { name: 'pass.json', text: JSON.stringify({
      description,
      organizationName: 'Funny Events',
      passTypeIdentifier: 'pass.com.example.comedy',
      serialNumber: 'SN-1001',
      relevantDate,
      eventTicket: { primaryFields: [{ key: 'event', value: description }] },
      locations: [{ relevantText: 'The Apollo Theatre' }],
      barcodes: [{ format: 'PKBarcodeFormatQR', message: code, messageEncoding: 'iso-8859-1' }],
    }) },
    { name: 'manifest.json', text: JSON.stringify({ 'pass.json': 'sha', 'icon.png': 'sha' }) },
    { name: 'signature', bytes: Buffer.from('signed-bytes') },
  ];
  return zip(files);
}

/** A multipart mail with one `.pkpass` attachment part. */
function withPass(subject, text, filename, bytes) {
  return message({ From: 'Bo <bo@example.org>', To: USER, Subject: subject, 'Content-Type': 'multipart/mixed; boundary=b1' },
    `--b1\r\nContent-Type: text/plain\r\n\r\n${text}\r\n--b1\r\nContent-Type: application/vnd.apple.pkpass; name="${filename}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${filename}"\r\n\r\n${bytes.toString('base64')}\r\n--b1--\r\n`);
}

const item = (overrides = {}) => ({
  id: 'mail-1:ticket:1',
  sourceMailId: 'mail-1',
  subject: 'Your tickets for Comedy Night',
  event: { name: 'Comedy Night' },
  wallet: { applePass: { attachmentId: '0', filename: 'comedy.pkpass', contentType: APPLE_PASS_CONTENT_TYPE, size: 0, barcode: null }, googleWallet: null },
  ...overrides,
});

// -------------------------------------------------------------------------------------------------
// Resolver scope: only current, visible, same-day Brief items resolve
// -------------------------------------------------------------------------------------------------

test('refs resolve only for a current item, by exact mail, account and attachment', () => {
  const resolve = createTicketWalletRefs(
    [item(), item({ id: 'mail-2:ticket:1', sourceMailId: 'mail-2', wallet: { applePass: null, googleWallet: null } })],
    new Map([['mail-1', 'account-1'], ['mail-2', 'account-2']]),
  );

  assert.deepEqual(resolve.pass('mail-1', '0'), { mailId: 'mail-1', accountId: 'account-1', n: 0, filename: 'comedy.pkpass' });
  assert.deepEqual(resolve.passForTicket('mail-1', 0), { mailId: 'mail-1', accountId: 'account-1', n: 0, filename: 'comedy.pkpass' });
  assert.equal(resolve.pass('mail-2', '0'), null, 'an item without an applePass never resolves');
  assert.equal(resolve.pass('mail-1', '1'), null, 'a different attachment never resolves');
  assert.equal(resolve.pass('other-mail', '0'), null, 'a non-current mail never resolves');
  assert.equal(resolve.passForTicket('mail-1', 1), null);
});

test('a removed or replaced attachment no longer resolves the old reference', () => {
  const replaced = createTicketWalletRefs(
    [item({ wallet: { applePass: { attachmentId: '1', filename: 'comedy.pkpass', contentType: APPLE_PASS_CONTENT_TYPE, size: 0, barcode: null }, googleWallet: null } })],
    new Map([['mail-1', 'account-1']]),
  );
  assert.equal(replaced.pass('mail-1', '0'), null, 'the replaced attachment id fails closed');
  assert.equal(replaced.pass('mail-1', '1').n, 1);

  const removed = createTicketWalletRefs([], new Map([['mail-1', 'account-1']]));
  assert.equal(removed.pass('mail-1', '0'), null, 'a removed item fails closed');
  assert.equal(removed.passForTicket('mail-1', 0), null);
});

// -------------------------------------------------------------------------------------------------
// Download confirmation: filename and bounded, parseable pass structure
// -------------------------------------------------------------------------------------------------

test('confirmPassDownload accepts a matching name and a bounded parseable pass', () => {
  const bytes = pkpass();
  assert.equal(confirmPassDownload('comedy.pkpass', 'comedy.pkpass', bytes.toString('base64')), 'comedy.pkpass');
});

test('confirmPassDownload fails closed on a wrong or renamed filename', () => {
  const bytes = pkpass();
  assert.equal(confirmPassDownload('comedy.pkpass', 'other.pkpass', bytes.toString('base64')), null);
  assert.equal(confirmPassDownload('comedy.pkpass', 'comedy.png', bytes.toString('base64')), null);
});

test('confirmPassDownload fails closed on bytes that are not a pass', () => {
  assert.equal(confirmPassDownload('comedy.pkpass', 'comedy.pkpass', Buffer.from('not a zip archive').toString('base64')), null, 'renamed bytes are not a pass');
  assert.equal(confirmPassDownload('comedy.pkpass', 'comedy.pkpass', ''), null);
});

// -------------------------------------------------------------------------------------------------
// The two person-only routes fail closed on non-current, renamed and stale references
// -------------------------------------------------------------------------------------------------

test('the person-only routes serve only the current same-day pass and fail closed otherwise', async (t) => {
  const valid = pkpass();
  const loyalty = pkpass({ description: 'Loyalty Card', relevantDate: '2020-01-01T00:00:00Z' });
  const imap = await startImap(t, { messages: [
    { uid: 1, at: imapTime(T0 - 60_000), raw: withPass('Your tickets for Comedy Night', 'Your tickets for Comedy Night. Venue: The Apollo Theatre. 2026-12-13 at 19:30, Section A, Row 1, Seat 4.', 'comedy.pkpass', valid) },
    { uid: 2, at: imapTime(T0 - 60_000), raw: withPass('Your monthly statement', 'Here is your monthly statement and your loyalty card. Nothing is on today.', 'loyalty.pkpass', loyalty) },
    { uid: 3, at: imapTime(T0 - 60_000), raw: withPass('Your train tickets', 'Your train tickets. Venue: Kings Cross. 2026-12-20 at 09:00, Section B, Row 3, Seat 7.', 'train.pkpass', pkpass({ relevantDate: '2026-12-20T09:00:00Z' })) },
    { uid: 4, at: imapTime(T0 - 60_000), raw: withPass('Your cinema tickets', 'Your cinema tickets. Venue: The Odeon. 2026-12-13 at 20:00, Section A, Row 2, Seat 5.', 'fake.pkpass', Buffer.from('this is not a zip archive at all')) },
  ] });

  const dataDir = await tempDir(t);
  let clock = T0;
  const now = () => clock;
  const store = await openFeedStore({ dataDir, now });
  t.after(() => store.close());
  const doors = openDoors(store);
  const warnings = [];
  const brief = createBriefModule();
  let afterRead = null;
  let removed = null;
  const started = await startModules([
    choices,
    { ...brief, start: ctx => brief.start({
      ...ctx,
      doors: { ...ctx.doors, person: { ...ctx.doors.person,
        getItem: id => id === removed ? null : ctx.doors.person.getItem(id),
      } },
      async request(...args) {
        const response = await ctx.request(...args);
        if (args[1] === '/api/mail/file') afterRead?.();
        return response;
      },
    }) },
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

  const { accounts } = (await invoke('POST', '/api/mail/accounts', form(imap.port))).body;
  assert.ok(accounts[0]);

  await until(async () => Boolean(started.status(doors.person).brief?.ticketWallet?.items?.length >= 2), 'the Brief to build ticket-wallet data');
  await until(async () => (await invoke('GET', '/api/mail/list?box=inbox')).body?.items?.length >= 4, 'the mailbox to list all four mails');

  const status = started.status(doors.person);
  const items = status.brief.ticketWallet.items;
  const bySubject = new Map(items.map((one) => [one.subject, one]));
  assert.ok(bySubject.has('Your tickets for Comedy Night'));
  assert.ok(bySubject.has('Your cinema tickets'), 'the renamed-bytes item still shows by name');
  assert.ok(!bySubject.has('Your monthly statement'), 'a non-ticket mail never becomes an item');
  assert.ok(!bySubject.has('Your train tickets'), 'a stale (other-day) mail never becomes an item');

  const list = (await invoke('GET', '/api/mail/list?box=inbox')).body;
  const idBySubject = new Map(list.items.map((one) => [one.title, one.id]));

  const good = bySubject.get('Your tickets for Comedy Night');
  const sourceMailId = good.sourceMailId;
  const attachmentId = good.wallet.applePass.attachmentId;
  assert.equal(attachmentId, '0');

  // No background fetch: the pass bytes are only read when the person asks.
  assert.equal(imap.commands.filter((command) => /BODY\.PEEK\[2\]/.test(command)).length, 0, 'the pass bytes are not fetched in the background');

  // Happy path is preserved: the raw sender bytes and the barcode are served on demand.
  const pass = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=${encodeURIComponent(attachmentId)}`);
  assert.equal(pass.body.ok, true);
  assert.equal(pass.body.name, 'comedy.pkpass');
  assert.equal(pass.body.data, valid.toString('base64'));
  const qr = await invoke('GET', `/api/brief/ticket-wallet/qr?sourceMailId=${encodeURIComponent(sourceMailId)}&ticketIndex=0`);
  assert.deepEqual(qr.body.barcode, { format: 'QRCode', message: 'QR-CODE-123', encoding: 'iso-8859-1' });

  // Wrong attachment fails closed.
  const wrong = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=99`);
  assert.equal(wrong.status, 404);

  // Non-ticket and stale mails never resolve.
  const nonTicket = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(idBySubject.get('Your monthly statement'))}&attachmentId=0`);
  assert.equal(nonTicket.status, 404);
  const stale = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(idBySubject.get('Your train tickets'))}&attachmentId=0`);
  assert.equal(stale.status, 404);

  // Renamed bytes fail closed: the filename is a `.pkpass` but the bytes are not a pass.
  const renamed = bySubject.get('Your cinema tickets');
  const renamedRes = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(renamed.sourceMailId)}&attachmentId=${encodeURIComponent(renamed.wallet.applePass.attachmentId)}`);
  assert.equal(renamedRes.status, 404);

  // Status never carries the barcode payload or a non-ticket mail's body.
  assert.doesNotMatch(JSON.stringify(status.brief.ticketWallet), /QR-CODE-123/);
  assert.doesNotMatch(JSON.stringify(status.brief.ticketWallet), /monthly statement/);

  // Lose visibility while a successful mailbox read is in flight, without a status refresh.
  afterRead = () => { removed = sourceMailId; };
  const passPath = `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=0`;
  assert.equal((await invoke('GET', passPath)).status, 404);
  assert.equal(removed, sourceMailId);
  removed = null;
  const lost = await invoke('GET', `/api/brief/ticket-wallet/qr?sourceMailId=${encodeURIComponent(sourceMailId)}&ticketIndex=0`);
  assert.equal(removed, sourceMailId);
  assert.deepEqual(lost.body, { ok: true, barcode: null, matrix: null });
  removed = null;
  afterRead = () => { clock += 86400000; };
  assert.equal((await invoke('GET', passPath)).status, 404);
  assert.equal(clock, T0 + 86400000);
});
