/**
 * tickets-wallet: mail ticket wallet asset extraction, Brief same-day data, the page rendering, and
 * the two person-only local routes. Synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zip } from '../server/zip.mjs';
import { extractTicketWalletAssets } from '../server/modules/mail/tickets.mjs';
import { buildTicketWalletBriefItems } from '../server/modules/brief/glance.mjs';
import { createBriefModule, qrMatrixForBarcode } from '../server/modules/brief/index.mjs';
import { qrCode } from '../server/phone/qr-code.mjs';
import { APPLE_PASS_CONTENT_TYPE, createTicketWalletRefs, readPkpassBarcode } from '../server/modules/brief/tickets-wallet.mjs';
import { renderTicketWallet } from '../src/places/brief/views.js';
import { qrMatrixSvg } from '../src/places/brief/actions.js';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import choices from '../server/modules/choices/index.mjs';
import { fakeCredentials, message, PASSWORD, startImap, tempDir, T0, until, USER } from './server-mail-helpers.mjs';
import { imapTime } from './mail-server.mjs';

/** @param {object} pass @param {{ withManifest?: boolean, withSignature?: boolean }} [options] */
function pkpass(pass, { withManifest = true, withSignature = true } = {}) {
  const files = [{ name: 'pass.json', text: JSON.stringify(pass) }];
  if (withManifest) files.push({ name: 'manifest.json', text: JSON.stringify({ 'pass.json': 'sha', 'icon.png': 'sha' }) });
  if (withSignature) files.push({ name: 'signature', bytes: Buffer.from('signed-bytes') });
  return zip(files);
}

/** @param {object} [overrides] */
function mail(overrides = {}) {
  return {
    id: 'mail-1',
    accountId: 'account-1',
    subject: '',
    text: '',
    html: '',
    attachments: [],
    flags: { private: false, noAI: false },
    ...overrides,
  };
}

test('a valid .pkpass attachment with a QR barcode yields applePass and excludeFromAgent false', () => {
  const bytes = pkpass({
    description: 'Comedy Night',
    organizationName: 'Funny Events',
    passTypeIdentifier: 'pass.com.example.comedy',
    serialNumber: 'SN-1001',
    relevantDate: new Date(2026, 11, 20, 19, 30).toISOString(),
    eventTicket: { primaryFields: [{ key: 'event', value: 'Comedy Night' }] },
    locations: [{ relevantText: 'The Apollo Theatre' }],
    barcodes: [{ format: 'PKBarcodeFormatQR', message: 'QR-CODE-123', messageEncoding: 'iso-8859-1' }],
  });

  const items = extractTicketWalletAssets(mail({
    subject: 'Your tickets for Comedy Night',
    text: 'Your tickets for Comedy Night on 2026-12-20 at 19:30. Venue: The Apollo Theatre.',
    attachments: [
      { attachmentId: 'att-1', filename: 'comedy.pkpass', contentType: 'application/vnd.apple.pkpass', content: bytes },
    ],
  }));

  assert.equal(items.length, 1);
  const [item] = items;
  assert.ok(item.wallet.applePass);
  assert.ok(item.wallet.applePass.attachmentId);
  assert.ok(item.wallet.applePass.filename.endsWith('.pkpass'));
  assert.equal(item.wallet.applePass.contentType, 'application/vnd.apple.pkpass');
  assert.equal(item.wallet.applePass.barcode.format, 'QRCode');
  assert.ok(item.wallet.applePass.barcode.message);
  assert.equal(item.wallet.applePass.barcode.encoding, 'iso-8859-1');
  assert.equal(item.excludeFromAgent, false);
});

test('a plain text event ticket with no .pkpass yields one item and no wallet assets', () => {
  const items = extractTicketWalletAssets(mail({
    subject: 'Your concert tickets',
    text: 'Your concert tickets. Venue: The O2 Arena. 2026-12-22 at 20:00, Section A, Row 2, Seat 5. Booking reference: CON-77123',
  }));

  assert.equal(items.length, 1);
  assert.ok(items[0].event.name);
  assert.equal(items[0].wallet.applePass, null);
  assert.equal(items[0].wallet.googleWallet, null);
});

test('a verified Google Wallet save link yields googleWallet and lookalikes are rejected', () => {
  const verified = 'https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig';

  const items = extractTicketWalletAssets(mail({
    subject: 'Your tickets',
    html: `<a href="${verified}">Save to Google Wallet</a>`,
  }));
  assert.equal(items.length, 1);
  assert.equal(items[0].wallet.googleWallet.saveUrl, verified);

  const lookalike = extractTicketWalletAssets(mail({
    subject: 'Your tickets',
    html: '<a href="https://pay.google.com.evil.example/gp/v/save/abc1234567">Save</a>',
  }));
  assert.deepEqual(lookalike, []);

  const httpVariant = extractTicketWalletAssets(mail({
    subject: 'Your tickets',
    html: '<a href="http://pay.google.com/gp/v/save/abc1234567">Save</a>',
  }));
  assert.deepEqual(httpVariant, []);

  const wrongPath = extractTicketWalletAssets(mail({
    subject: 'Your tickets',
    html: '<a href="https://pay.google.com/gp/v/other/abc1234567">Save</a>',
  }));
  assert.deepEqual(wrongPath, []);
});

test('private and noAI flags mark excludeFromAgent true while ordinary mail stays false', () => {
  const base = {
    subject: 'Your concert tickets',
    text: 'Your concert tickets. Venue: The O2 Arena. 2026-12-22 at 20:00, Section A, Row 2, Seat 5.',
  };

  assert.equal(extractTicketWalletAssets(mail(base))[0].excludeFromAgent, false);
  assert.equal(extractTicketWalletAssets(mail({ ...base, flags: { private: true, noAI: false } }))[0].excludeFromAgent, true);
  assert.equal(extractTicketWalletAssets(mail({ ...base, flags: { private: false, noAI: true } }))[0].excludeFromAgent, true);
});

test('a .pkpass missing its signature never yields applePass', () => {
  const bytes = pkpass({
    description: 'Unsigned Show',
    relevantDate: '2026-12-23T18:00:00Z',
    eventTicket: { primaryFields: [{ key: 'event', value: 'Unsigned Show' }] },
  }, { withSignature: false });

  const items = extractTicketWalletAssets(mail({
    subject: 'Your tickets for Unsigned Show',
    text: 'Your tickets for Unsigned Show. Venue: The Grand Hall. 2026-12-23 at 18:00, Section B, Row 2, Seat 3.',
    attachments: [
      { attachmentId: 'att-1', filename: 'unsigned.pkpass', contentType: 'application/vnd.apple.pkpass', content: bytes },
    ],
  }));

  assert.equal(items.length, 1);
  assert.equal(items[0].wallet.applePass, null);
});

test('a corrupt .pkpass is ignored for applePass while event text still produces a ticket', () => {
  const items = extractTicketWalletAssets(mail({
    subject: 'Your tickets for Comedy Night',
    text: 'Your tickets for Comedy Night. Venue: The Apollo Theatre. 2026-12-20 at 19:30, Section A, Row 1, Seat 4.',
    attachments: [
      { attachmentId: 'att-broken', filename: 'broken.pkpass', contentType: 'application/vnd.apple.pkpass', content: Buffer.from('corrupt pkpass bytes, not a zip') },
    ],
  }));

  assert.equal(items.length, 1);
  assert.equal(items[0].wallet.applePass, null);
  assert.ok(items[0].event.name);
});

// -------------------------------------------------------------------------------------------------
// Run 2 · Brief same-day ticket-wallet data
// -------------------------------------------------------------------------------------------------

function comedyPass() {
  return pkpass({
    description: 'Comedy Night',
    organizationName: 'Funny Events',
    passTypeIdentifier: 'pass.com.example.comedy',
    serialNumber: 'SN-1001',
    relevantDate: new Date(2026, 11, 20, 19, 30).toISOString(),
    eventTicket: { primaryFields: [{ key: 'event', value: 'Comedy Night' }] },
    locations: [{ relevantText: 'The Apollo Theatre' }],
    barcodes: [{ format: 'PKBarcodeFormatQR', message: 'QR-CODE-123', messageEncoding: 'iso-8859-1' }],
  });
}

const comedyMail = (id = 'mail-1') => mail({
  id,
  subject: 'Your tickets for Comedy Night',
  text: 'Your tickets for Comedy Night on 2026-12-20 at 19:30. Venue: The Apollo Theatre.',
  attachments: [
    { attachmentId: 'att-1', filename: 'comedy.pkpass', contentType: 'application/vnd.apple.pkpass', content: comedyPass() },
  ],
});

test('same-day valid .pkpass ticket with a matching calendar event returns one item with calendarEventId', () => {
  const result = buildTicketWalletBriefItems({
    date: '2026-12-20',
    mailMessages: [comedyMail()],
    calendarEvents: [{ id: 'evt-1', title: 'Comedy Night', startsAt: new Date(2026, 11, 20, 19, 30).getTime() }],
  });
  assert.ok(result);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].event.calendarEventId, 'evt-1');
  assert.equal(result.items[0].isToday, true);
});

test('a plain ticket dated tomorrow yields null for today', () => {
  const result = buildTicketWalletBriefItems({
    date: '2026-12-20',
    mailMessages: [mail({
      id: 'mail-2',
      subject: 'Your concert tickets',
      text: 'Your concert tickets. Venue: The O2 Arena. 2026-12-21 at 20:00, Section A, Row 2, Seat 5.',
    })],
    calendarEvents: [],
  });
  assert.equal(result, null);
});

test('same-day private/No AI ticket is dropped for agents and kept for the person', () => {
  const base = {
    id: 'mail-3',
    subject: 'Your concert tickets',
    text: 'Your concert tickets. Venue: The O2 Arena. 2026-12-20 at 20:00, Section A, Row 2, Seat 5.',
  };
  const privateMail = mail({ ...base, flags: { private: true, noAI: false } });

  const forAgent = buildTicketWalletBriefItems({ date: '2026-12-20', mailMessages: [privateMail], calendarEvents: [], forAgent: true });
  assert.equal(forAgent, null);

  const forPerson = buildTicketWalletBriefItems({ date: '2026-12-20', mailMessages: [privateMail], calendarEvents: [], forAgent: false });
  assert.ok(forPerson);
  assert.equal(forPerson.items.length, 1);
});

test('same-day ticket with no calendar match has calendarEventId null', () => {
  const result = buildTicketWalletBriefItems({
    date: '2026-12-20',
    mailMessages: [mail({
      id: 'mail-4',
      subject: 'Your concert tickets',
      text: 'Your concert tickets. Venue: The O2 Arena. 2026-12-20 at 20:00, Section A, Row 2, Seat 5.',
    })],
    calendarEvents: [{ id: 'evt-other', title: 'Unrelated', startsAt: new Date(2026, 11, 20, 10).getTime() }],
  });
  assert.ok(result);
  assert.equal(result.items[0].event.calendarEventId, null);
});

test('empty mail input yields null', () => {
  assert.equal(buildTicketWalletBriefItems({ date: '2026-12-20', mailMessages: [], calendarEvents: [] }), null);
});

// -------------------------------------------------------------------------------------------------
// Run 3 · Brief ticket-wallet rendering on the page, and the local routes
// -------------------------------------------------------------------------------------------------

/** The smallest state that the page renderer reads. */
const pageState = (ticketWallet) => ({ server: { brief: { ticketWallet } } });

test('a valid .pkpass with a QR barcode renders the pass action, the QR action and the calendar link', () => {
  const brief = buildTicketWalletBriefItems({
    date: '2026-12-20',
    mailMessages: [comedyMail()],
    calendarEvents: [{ id: 'evt-1', title: 'Comedy Night', startsAt: new Date(2026, 11, 20, 19, 30).getTime() }],
  });
  const html = renderTicketWallet(pageState(brief));
  assert.ok(html.length > 0);
  assert.ok(html.includes('Download Apple Wallet pass'));
  assert.ok(html.includes('data-action="brief-ticket-qr"'), 'the QR is an action, not a JSON link');
  assert.ok(html.includes('data-source-mail-id="mail-1"'));
  assert.ok(html.includes('data-ticket-index="0"'));
  assert.ok(html.includes('data-action="brief-ticket-pass"'), 'the pass is an action, not a JSON link');
  assert.ok(html.includes('data-attachment-id="att-1"'));
  assert.ok(html.includes('data-action="select-item" data-id="evt-1"'), 'the card links to the matching calendar event');
});

test('a verified Google Wallet link with no .pkpass renders the save URL and no apple action', () => {
  const verified = 'https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig';
  const brief = buildTicketWalletBriefItems({
    date: '2026-12-20',
    mailMessages: [mail({
      id: 'mail-g',
      subject: 'Your tickets',
      html: `<a href="${verified}">Save to Google Wallet</a>`,
      text: 'Your tickets. Venue: The O2 Arena. 2026-12-20 at 20:00, Section A, Row 2, Seat 5.',
    })],
    calendarEvents: [],
  });
  assert.ok(brief);
  const html = renderTicketWallet(pageState(brief));
  assert.ok(html.includes(verified));
  assert.ok(!html.includes('Download Apple Wallet pass'));
  assert.ok(!html.includes('brief-ticket-pass'));
  assert.ok(!html.includes('brief-ticket-qr'));
});

test('a plain text ticket renders event details and no wallet actions', () => {
  const brief = buildTicketWalletBriefItems({
    date: '2026-12-20',
    mailMessages: [mail({
      id: 'mail-p',
      subject: 'Your concert tickets',
      text: 'Your concert tickets. Venue: The O2 Arena. 2026-12-20 at 20:00, Section A, Row 2, Seat 5.',
    })],
    calendarEvents: [],
  });
  const html = renderTicketWallet(pageState(brief));
  assert.ok(html.includes('The O2 Arena'));
  assert.ok(!html.includes('Download Apple Wallet pass'));
  assert.ok(!html.includes('brief-ticket-pass'));
  assert.ok(!html.includes('brief-ticket-qr'));
});

test('event fields are escaped in the page, so mail text is never raw HTML', () => {
  const brief = buildTicketWalletBriefItems({
    date: '2026-12-20',
    mailMessages: [mail({
      id: 'mail-x',
      subject: 'Your tickets',
      text: 'Your tickets. Venue: <script>alert(1)</script> & Sons. 2026-12-20 at 20:00, Section A, Row 2, Seat 5.',
    })],
    calendarEvents: [],
  });
  assert.ok(brief);
  const html = renderTicketWallet(pageState(brief));
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('empty items render exactly an empty string', () => {
  assert.equal(renderTicketWallet(pageState({ date: '2026-12-20', items: [] })), '');
  assert.equal(renderTicketWallet(pageState({ date: '2026-12-20', items: null })), '');
  assert.equal(renderTicketWallet(pageState(null)), '');
});

test('the resolver names only .pkpass attachments by account, message and attachment', () => {
  const items = ['comedy.pkpass', 'photo.png'].map((filename, i) => ({
    id: `mail-1:ticket:${i + 1}`, sourceMailId: 'mail-1',
    wallet: { applePass: { attachmentId: String(i), filename } },
  }));
  assert.equal(createTicketWalletRefs(items, new Map()).pass('mail-1', '0'), null);
  const resolve = createTicketWalletRefs(items, new Map([['mail-1', 'account-1']]));
  const ref = { mailId: 'mail-1', accountId: 'account-1', n: 0, filename: 'comedy.pkpass' };
  assert.deepEqual(resolve.pass('mail-1', '0'), ref);
  assert.deepEqual(resolve.passForTicket('mail-1', 0), ref);
  assert.equal(resolve.pass('mail-1', '1'), null, 'a non-.pkpass attachment is never served');
  assert.equal(resolve.pass('mail-1', '99'), null);
  assert.equal(resolve.pass('other-mail', '0'), null);
  assert.equal(resolve.passForTicket('mail-1', 1), null);
});

test('readPkpassBarcode returns the barcode of a validated, signed pass only', () => {
  const bytes = comedyPass();
  assert.deepEqual(readPkpassBarcode(bytes), { format: 'QRCode', message: 'QR-CODE-123', encoding: 'iso-8859-1' });

  const unsigned = pkpass({
    description: 'Unsigned Show',
    relevantDate: '2026-12-23T18:00:00Z',
    eventTicket: { primaryFields: [{ key: 'event', value: 'Unsigned Show' }] },
    barcodes: [{ format: 'PKBarcodeFormatQR', message: 'UNSIGNED-CODE' }],
  }, { withSignature: false });
  assert.equal(readPkpassBarcode(unsigned), null, 'an unsigned pass is not trusted');

  assert.equal(readPkpassBarcode(Buffer.from('not a zip archive')), null);
});

// -------------------------------------------------------------------------------------------------
// Normal startup: the Brief reads the running store, without a test-only provider
// -------------------------------------------------------------------------------------------------

test('the Brief builds same-day ticket-wallet data from real mail and calendar items on normal startup', async (t) => {
  const dataDir = await tempDir(t);
  const now = () => T0;
  const store = await openFeedStore({ dataDir, now });
  t.after(() => store.close());
  const date = new Date(T0).toLocaleDateString('en-CA');

  await store.upsertItems('mail:1', [{
    externalId: 'ticket-mail',
    kind: 'mail',
    sourceLabel: 'Home',
    title: 'Your concert tickets',
    body: `Your concert tickets. Venue: The O2 Arena. ${date} at 20:00, Section A, Row 2, Seat 5. Booking reference: CON-77123`,
    publishedAt: T0,
  }]);
  await store.upsertItems('calendar:mail', [{
    externalId: 'concert-event',
    kind: 'event',
    sourceLabel: 'Calendar',
    title: 'Your concert tickets',
    publishedAt: T0,
    extra: { startsAt: Date.parse(`${date}T20:00:00`), endsAt: Date.parse(`${date}T22:00:00`), place: 'The O2 Arena' },
  }]);

  const doors = openDoors(store);
  const warnings = [];
  const started = await startModules([createBriefModule()], {
    dataDir,
    store,
    doors,
    now,
    readConfig: async () => ({}),
    getFeeds: async () => [],
    // A transient failed save of the Brief's own settings warns and keeps going; it must not fail the test.
    onWarning: (message) => { warnings.push(message); },
    fetchFn: async () => assert.fail('no network'),
  });
  t.after(() => started.stop());

  assert.ok(started.status(doors.person).brief, `the Brief module started${warnings.length ? ` (warnings: ${warnings.join('; ')})` : ''}`);
  const read = () => started.status(doors.person).brief?.ticketWallet;
  await until(() => read() != null, 'the Brief to build ticket-wallet data');

  const ticketWallet = read();
  assert.equal(ticketWallet.date, date);
  assert.equal(ticketWallet.items.length, 1);
  const [item] = ticketWallet.items;
  assert.equal(item.event.name, 'Your concert tickets');
  assert.equal(item.event.location, 'The O2 Arena');
  assert.equal(item.isToday, true);
  assert.ok(item.event.calendarEventId, 'the matching calendar event is linked');
  assert.equal(item.wallet.applePass, null);
  assert.equal(item.wallet.googleWallet, null);
});

// -------------------------------------------------------------------------------------------------
// The two person-only routes read the sender-supplied pass from the mailbox on demand
// -------------------------------------------------------------------------------------------------

test('the person-only routes read the .pkpass from the mailbox on demand, verified by account/message/attachment', async (t) => {
  const payload = '  QR-CODE-123  é\n\x1d' + 'X'.repeat(501) + '  ';
  const bytes = pkpass({
    description: 'Comedy Night',
    organizationName: 'Funny Events',
    passTypeIdentifier: 'pass.com.example.comedy',
    serialNumber: 'SN-1001',
    relevantDate: '2026-12-13T12:00:00Z',
    eventTicket: { primaryFields: [{ key: 'event', value: 'Comedy Night' }] },
    locations: [{ relevantText: 'The Apollo Theatre' }],
    barcodes: [{ format: 'PKBarcodeFormatQR', message: payload, messageEncoding: 'iso-8859-1' }],
  });
  const body = `--b1\r\nContent-Type: text/plain\r\n\r\nYour tickets for Comedy Night. Venue: The Apollo Theatre. 2026-12-13 at 12:00, Section A, Row 1, Seat 4.\r\n--b1\r\nContent-Type: application/vnd.apple.pkpass; name="comedy.pkpass"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="comedy.pkpass"\r\n\r\n${bytes.toString('base64')}\r\n--b1--\r\n`;
  const imap = await startImap(t, { messages: [{ uid: 1, at: imapTime(T0 - 60_000), raw: message({ From: 'Bo <bo@example.org>', To: USER, Subject: 'Your tickets for Comedy Night', 'Content-Type': 'multipart/mixed; boundary=b1' }, body) }] });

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

  const { accounts } = (await invoke('POST', '/api/mail/accounts', form(imap.port))).body;
  assert.ok(accounts[0]);
  await until(async () => Boolean(started.status(doors.person).brief?.ticketWallet?.items?.length), 'the Brief to build the ticket-wallet data from the mailbox');

  const status = started.status(doors.person);
  const [item] = status.brief.ticketWallet.items;
  assert.equal(item.event.name, 'Your tickets for Comedy Night');
  assert.ok(item.wallet.applePass, 'the .pkpass is detected by name, without fetching its bytes');
  assert.equal(item.wallet.applePass.attachmentId, '0');
  assert.equal(item.wallet.applePass.filename, 'comedy.pkpass');
  assert.equal(item.wallet.applePass.barcode, null, 'the barcode is never in status');
  assert.doesNotMatch(JSON.stringify(status.brief.ticketWallet), /QR-CODE-123/, 'the barcode payload never reaches status');

  // No background fetch: the attachment part is only read when the person asks.
  assert.equal(imap.commands.filter((command) => /BODY\.PEEK\[2\]/.test(command)).length, 0, 'the pass bytes are not fetched in the background');

  const sourceMailId = item.sourceMailId;
  const attachmentId = item.wallet.applePass.attachmentId;

  const pass = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=${encodeURIComponent(attachmentId)}`);
  assert.equal(pass.body.ok, true);
  assert.equal(pass.body.contentType, APPLE_PASS_CONTENT_TYPE);
  assert.equal(pass.body.name, 'comedy.pkpass');
  assert.equal(pass.body.data, bytes.toString('base64'), 'the raw sender-supplied bytes are served');
  assert.ok(imap.commands.some((command) => /BODY\.PEEK\[2\]/.test(command)), 'the pass is read from the mailbox on demand');

  const qr = await invoke('GET', `/api/brief/ticket-wallet/qr?sourceMailId=${encodeURIComponent(sourceMailId)}&ticketIndex=0`);
  assert.equal(qr.body.ok, true);
  assert.deepEqual(qr.body.barcode, { format: 'QRCode', message: payload, encoding: 'iso-8859-1' });
  assert.ok(Array.isArray(qr.body.matrix) && qr.body.matrix.length, 'the route returns a real QR matrix');
  assert.deepEqual(qr.body.matrix, qrCode(Buffer.from(payload, 'latin1')).map((row) => row.map(Number).join('')), 'the matrix encodes the exact sender bytes');

  // Ownership: only the exact account/message/attachment is served.
  const wrongAttachment = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=99`);
  assert.equal(wrongAttachment.status, 404);
  const wrongMail = await invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent('src-nothing')}&attachmentId=0`);
  assert.equal(wrongMail.status, 404);

  // Person-only: an agent is refused by the door.
  await assert.rejects(invoke('GET', `/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=${encodeURIComponent(attachmentId)}`, undefined, 'agent'), { code: 'not_allowed' });
});

// -------------------------------------------------------------------------------------------------
// QR matrix: exact sender bytes, only the QR format, and the actual rendered geometry
// -------------------------------------------------------------------------------------------------

test('qrMatrixForBarcode preserves the exact ISO-8859-1 and UTF-8 sender bytes', () => {
  // 'é' is one byte (0xE9) in Latin-1 and two bytes (0xC3 0xA9) in UTF-8, so the two differ.
  const latin1 = qrMatrixForBarcode({ format: 'QRCode', message: 'é', encoding: 'iso-8859-1' });
  assert.deepEqual(latin1, qrCode(Buffer.from([0xe9])).map((row) => row.map(Number).join('')));

  const utf8 = qrMatrixForBarcode({ format: 'QRCode', message: 'é', encoding: 'utf-8' });
  assert.deepEqual(utf8, qrCode(Buffer.from([0xc3, 0xa9])).map((row) => row.map(Number).join('')));
  assert.notDeepEqual(latin1, utf8, 'the sender encoding changes the bytes, so the matrices differ');

  // No encoding means Apple's default, ISO-8859-1.
  assert.deepEqual(qrMatrixForBarcode({ format: 'QRCode', message: 'é', encoding: null }), latin1);
  // ASCII is the same in both encodings.
  assert.deepEqual(qrMatrixForBarcode({ format: 'QRCode', message: 'A', encoding: 'iso-8859-1' }), qrCode('A').map((row) => row.map(Number).join('')));
});

test('qrMatrixForBarcode fails safely on other formats, unknown encodings, unrepresentable and oversize payloads', () => {
  assert.equal(qrMatrixForBarcode(null), null);
  assert.equal(qrMatrixForBarcode({ format: 'PDF417', message: 'x', encoding: 'iso-8859-1' }), null);
  assert.equal(qrMatrixForBarcode({ format: 'Aztec', message: 'x', encoding: 'iso-8859-1' }), null);
  assert.equal(qrMatrixForBarcode({ format: 'Code128', message: 'x', encoding: 'iso-8859-1' }), null);
  assert.equal(qrMatrixForBarcode({ format: 'QRCode', message: 'x', encoding: 'shift-jis' }), null);
  assert.equal(qrMatrixForBarcode({ format: 'QRCode', message: '€', encoding: 'iso-8859-1' }), null, '€ is not representable in Latin-1');
  assert.equal(qrMatrixForBarcode({ format: 'QRCode', message: 'x'.repeat(900), encoding: 'utf-8' }), null, 'too large for a QR code');
  assert.equal(qrMatrixForBarcode({ format: 'QRCode', message: '', encoding: 'iso-8859-1' }), null);
});

test('qrMatrixSvg renders a crisp black-on-white code with a four-module quiet border', () => {
  const matrix = qrMatrixForBarcode({ format: 'QRCode', message: 'QR-CODE-123', encoding: 'iso-8859-1' });
  assert.ok(matrix);
  const size = matrix.length;
  const svg = qrMatrixSvg(matrix);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes(`viewBox="0 0 ${size + 8} ${size + 8}"`), 'four quiet modules on every side');
  assert.ok(svg.includes('fill="#ffffff"'), 'white background');
  assert.ok(svg.includes('fill="#000000"'), 'black modules');
  assert.ok(svg.includes('<rect x="4" y="4" width="1" height="1"/>'), 'the finder starts exactly at the quiet border');
  const darkCount = matrix.reduce((sum, row) => sum + [...row].filter((c) => c === '1').length, 0);
  assert.equal((svg.match(/<rect /g) || []).length, darkCount + 1, 'one white background plus one rect per dark module');
  assert.equal(qrMatrixSvg([]), '');
  assert.equal(qrMatrixSvg(null), '');
});

test('pass barcode data is opaque and never shortened into a different valid code', () => {
  const read = message => readPkpassBarcode(pkpass({
    description: 'Comedy Night', serialNumber: 'test', passTypeIdentifier: 'pass.com.example.test',
    eventTicket: { primaryFields: [{ key: 'event', value: 'Comedy Night' }] },
    barcodes: [{ format: 'PKBarcodeFormatQR', message, messageEncoding: 'utf-8' }],
  }));
  for (const message of ['  AB  CD  ', 'A\nB', 'é\x1d🎫', 'X'.repeat(501)]) {
    const barcode = read(message);
    assert.equal(barcode?.message, message);
    assert.deepEqual(qrMatrixForBarcode(barcode), qrCode(Buffer.from(message, 'utf8')).map(row => row.map(Number).join('')));
  }
  for (const message of ['X'.repeat(900), 'é'.repeat(450), '\ud800', 123]) {
    assert.equal(qrMatrixForBarcode(read(message)), null);
  }
  assert.equal(read('X'.repeat(4097)), null);
});
