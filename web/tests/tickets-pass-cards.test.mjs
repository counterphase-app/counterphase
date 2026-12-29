/**
 * buildPassCards: the final Brief ticket-wallet cards from sender `.pkpass` attachments (with their
 * minimal `event` metadata) and the legacy text/Google items. Synthetic data only — no mail, network,
 * browser, store or full suite.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPassCards } from '../server/modules/brief/pass-cards.mjs';
import { APPLE_PASS_CONTENT_TYPE, createTicketWalletRefs, ticketIndexOf } from '../server/modules/brief/tickets-wallet.mjs';

// -------------------------------------------------------------------------------------------------
// Helpers: a fixed local day, so the tests never depend on the machine's timezone.
// -------------------------------------------------------------------------------------------------

const TODAY = new Date(2026, 11, 20, 12).toLocaleDateString('en-CA');
const atLocal = (hour, minute) => {
  const [year, month, day] = TODAY.split('-').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
};
const tomorrowLocal = () => {
  const [year, month, day] = TODAY.split('-').map(Number);
  return new Date(year, month - 1, day + 1, 20, 0, 0, 0).toISOString();
};

const passEvent = (name, hour, minute, location, seat) => ({
  kind: 'event', name, startsAt: atLocal(hour, minute), location, seat,
});

const passAttachment = (n, filename, event) => ({ attachmentId: String(n), filename, contentType: APPLE_PASS_CONTENT_TYPE, event });

const mail = (overrides = {}) => ({
  id: 'mail-1',
  accountId: 'account-1',
  subject: 'Your tickets',
  text: '',
  html: '',
  attachments: [],
  flags: { private: false, noAI: false },
  ...overrides,
});

/** A legacy text/Google item in the shape `buildTicketWalletBriefItems` returns. */
const legacyItem = (overrides = {}) => ({
  id: 'mail-1:ticket:1',
  sourceMailId: 'mail-1',
  subject: 'Your tickets for Comedy Night',
  event: { name: 'Your tickets for Comedy Night', startsAt: atLocal(19, 30), endsAt: null, location: 'The Apollo Theatre', seat: 'Section B, Row 4, Seat 12', calendarEventId: null },
  wallet: { applePass: null, googleWallet: null },
  excludeFromAgent: false,
  isToday: true,
  ...overrides,
});

// -------------------------------------------------------------------------------------------------
// Pass-only cards
// -------------------------------------------------------------------------------------------------

test('a single same-day pass becomes one card with its own attachment identity and no barcode/bytes', () => {
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({ attachments: [passAttachment(0, 'comedy.pkpass', passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12'))] })],
    calendarEvents: [],
    items: [],
  });

  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.id, 'mail-1:ticket:1');
  assert.equal(ticketIndexOf(card), 0);
  assert.equal(card.sourceMailId, 'mail-1');
  assert.equal(card.event.name, 'Comedy Night');
  assert.equal(card.event.startsAt, atLocal(19, 30));
  assert.equal(card.event.location, 'The Apollo Theatre');
  assert.equal(card.event.seat, 'Section B, Row 4, Seat 12');
  assert.equal(card.event.calendarEventId, null);
  assert.equal(card.isToday, true);

  assert.deepEqual(card.wallet.applePass, { attachmentId: '0', filename: 'comedy.pkpass', contentType: APPLE_PASS_CONTENT_TYPE, size: 0, barcode: null });
  assert.equal('content' in card.wallet.applePass, false);
  assert.equal(card.wallet.googleWallet, null);
});

test('two same-day passes and one tomorrow pass yield two distinct cards, and tomorrow stays out', () => {
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({
      attachments: [
        passAttachment(0, 'comedy.pkpass', passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12')),
        passAttachment(1, 'jazz.pkpass', passEvent('Jazz Evening', 21, 0, 'The Jazz Club', 'Section A, Row 1, Seat 2')),
        passAttachment(2, 'tomorrow.pkpass', { kind: 'event', name: 'Tomorrow Screening', startsAt: tomorrowLocal(), location: 'The Rialto Cinema', seat: null }),
      ],
    })],
    calendarEvents: [],
    items: [],
  });

  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((card) => card.event.name), ['Comedy Night', 'Jazz Evening']);
  assert.deepEqual(cards.map((card) => card.id), ['mail-1:ticket:1', 'mail-1:ticket:2']);
  assert.deepEqual(cards.map((card) => ticketIndexOf(card)), [0, 1]);
  assert.deepEqual(cards.map((card) => card.wallet.applePass.attachmentId), ['0', '1']);
  assert.deepEqual(cards.map((card) => card.wallet.applePass.filename), ['comedy.pkpass', 'jazz.pkpass']);
  assert.ok(cards.every((card) => card.sourceMailId === 'mail-1'));
  assert.ok(cards.every((card) => card.wallet.applePass.barcode === null));
});

test('attachment n stays the sender file index while ticketIndex is the pass-list position', () => {
  // A non-pass file (n 0) precedes the two passes, so the passes keep their own n = 1 and 2.
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({
      attachments: [
        passAttachment(1, 'comedy.pkpass', passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12')),
        passAttachment(2, 'jazz.pkpass', passEvent('Jazz Evening', 21, 0, 'The Jazz Club', 'Section A, Row 1, Seat 2')),
      ],
    })],
    calendarEvents: [],
    items: [],
  });

  assert.deepEqual(cards.map((card) => card.wallet.applePass.attachmentId), ['1', '2']);
  assert.deepEqual(cards.map((card) => ticketIndexOf(card)), [0, 1]);

  // The resolver, fed the built cards, agrees on both the attachment and the ticket index.
  const resolve = createTicketWalletRefs(cards, new Map([['mail-1', 'account-1']]));
  assert.deepEqual(resolve.pass('mail-1', '1'), { mailId: 'mail-1', accountId: 'account-1', n: 1, filename: 'comedy.pkpass' });
  assert.deepEqual(resolve.passForTicket('mail-1', 0), { mailId: 'mail-1', accountId: 'account-1', n: 1, filename: 'comedy.pkpass' });
  assert.deepEqual(resolve.passForTicket('mail-1', 1), { mailId: 'mail-1', accountId: 'account-1', n: 2, filename: 'jazz.pkpass' });
});

test('a pass on another day alone yields no card', () => {
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({
      attachments: [passAttachment(0, 'tomorrow.pkpass', { kind: 'event', name: 'Tomorrow Screening', startsAt: tomorrowLocal(), location: 'The Rialto Cinema', seat: null })],
    })],
    calendarEvents: [],
    items: [],
  });
  assert.deepEqual(cards, []);
});

test('a same-day pass links its matching calendar event', () => {
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({ attachments: [passAttachment(0, 'comedy.pkpass', passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12'))] })],
    calendarEvents: [{ id: 'evt-1', title: 'Comedy Night', startsAt: Date.parse(atLocal(19, 30)) }],
    items: [],
  });
  assert.equal(cards[0].event.calendarEventId, 'evt-1');
});

// -------------------------------------------------------------------------------------------------
// Legacy text/Google cards are preserved
// -------------------------------------------------------------------------------------------------

test('a text-only item passes through unchanged', () => {
  const item = legacyItem({ wallet: { applePass: null, googleWallet: null } });
  const cards = buildPassCards({ date: TODAY, mailMessages: [mail({ id: 'mail-1' })], calendarEvents: [], items: [item] });
  assert.deepEqual(cards, [item]);
});

test('a Google Wallet item keeps its save URL and gains no pass', () => {
  const item = legacyItem({
    wallet: { applePass: null, googleWallet: { saveUrl: 'https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig' } },
  });
  const cards = buildPassCards({ date: TODAY, mailMessages: [mail({ id: 'mail-1' })], calendarEvents: [], items: [item] });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].wallet.googleWallet.saveUrl, 'https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig');
  assert.equal(cards[0].wallet.applePass, null);
});

// -------------------------------------------------------------------------------------------------
// Pass + text merge (no duplicate cards)
// -------------------------------------------------------------------------------------------------

test('a pass and its text card merge into one card, keeping the text event and adding the pass', () => {
  const item = legacyItem();
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({
      subject: 'Your tickets for Comedy Night',
      attachments: [passAttachment(0, 'comedy.pkpass', passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12'))],
    })],
    calendarEvents: [],
    items: [item],
  });

  assert.equal(cards.length, 1, 'no duplicate card');
  const [card] = cards;
  assert.equal(card.event.name, 'Your tickets for Comedy Night', 'the legacy text event is preserved');
  assert.equal(card.event.location, 'The Apollo Theatre');
  assert.equal(card.wallet.applePass.attachmentId, '0');
  assert.equal(card.wallet.applePass.barcode, null);
});

test('a pass, a Google link and text stay one card with both wallet assets', () => {
  const item = legacyItem({
    wallet: { applePass: null, googleWallet: { saveUrl: 'https://pay.google.com/gp/v/save/abc1234567' } },
  });
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({ attachments: [passAttachment(0, 'comedy.pkpass', passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12'))] })],
    calendarEvents: [],
    items: [item],
  });

  assert.equal(cards.length, 1);
  assert.equal(cards[0].wallet.applePass.attachmentId, '0');
  assert.equal(cards[0].wallet.googleWallet.saveUrl, 'https://pay.google.com/gp/v/save/abc1234567');
});

test('one text card and two same-day passes merge only the matching pass and add the other', () => {
  const item = legacyItem();
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({
      attachments: [
        passAttachment(0, 'comedy.pkpass', passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12')),
        passAttachment(1, 'jazz.pkpass', passEvent('Jazz Evening', 21, 0, 'The Jazz Club', 'Section A, Row 1, Seat 2')),
      ],
    })],
    calendarEvents: [],
    items: [item],
  });

  assert.equal(cards.length, 2);
  const merged = cards.find((card) => card.event.name === 'Your tickets for Comedy Night');
  const added = cards.find((card) => card.event.name === 'Jazz Evening');
  assert.ok(merged && added, 'one merged text card and one added pass card');
  assert.equal(merged.wallet.applePass.attachmentId, '0');
  assert.equal(ticketIndexOf(merged), 0);
  assert.equal(added.wallet.applePass.attachmentId, '1');
  assert.equal(ticketIndexOf(added), 1);
});

// -------------------------------------------------------------------------------------------------
// Safe single-pass fallback when the pass carries no metadata
// -------------------------------------------------------------------------------------------------

test('a single pass without event metadata still attaches to its one text card', () => {
  const item = legacyItem();
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({ attachments: [{ attachmentId: '0', filename: 'comedy.pkpass', contentType: APPLE_PASS_CONTENT_TYPE }] })],
    calendarEvents: [],
    items: [item],
  });

  assert.equal(cards.length, 1);
  assert.equal(cards[0].event.name, 'Your tickets for Comedy Night');
  assert.equal(cards[0].wallet.applePass.attachmentId, '0');
  assert.equal(ticketIndexOf(cards[0]), 0);
});

test('a pass with metadata but no date falls back safely to a single text card', () => {
  const item = legacyItem();
  const cards = buildPassCards({
    date: TODAY,
    mailMessages: [mail({
      attachments: [passAttachment(0, 'comedy.pkpass', { kind: 'event', name: 'Comedy Night', startsAt: null, location: 'The Apollo Theatre', seat: null })],
    })],
    calendarEvents: [],
    items: [item],
  });

  assert.equal(cards.length, 1);
  assert.equal(cards[0].wallet.applePass.attachmentId, '0');
});

// -------------------------------------------------------------------------------------------------
// No bytes or barcode values ever reach status
// -------------------------------------------------------------------------------------------------

test('attachment bytes and barcode fields never appear in the returned items', () => {
  const bytes = Buffer.from('signed pass bytes that must never leak');
  const attachment = {
    attachmentId: '0',
    filename: 'comedy.pkpass',
    contentType: APPLE_PASS_CONTENT_TYPE,
    event: passEvent('Comedy Night', 19, 30, 'The Apollo Theatre', 'Section B, Row 4, Seat 12'),
    content: bytes,
    barcode: { format: 'QRCode', message: 'QR-CODE-123' },
  };
  const cards = buildPassCards({ date: TODAY, mailMessages: [mail({ attachments: [attachment] })], calendarEvents: [], items: [] });

  assert.equal(cards.length, 1);
  const serialized = JSON.stringify(cards);
  assert.equal(serialized.includes(bytes.toString('base64')), false, 'pass bytes never leak');
  assert.equal(serialized.includes('QR-CODE-123'), false, 'barcode payload never leaks');
  assert.equal(cards[0].wallet.applePass.barcode, null);
  assert.equal(cards[0].wallet.applePass.size, 0);
});

test('a legacy item carrying a barcode in its applePass is sanitized on the way through', () => {
  const item = legacyItem({
    wallet: {
      applePass: { attachmentId: '0', filename: 'comedy.pkpass', contentType: APPLE_PASS_CONTENT_TYPE, size: 1234, barcode: { format: 'QRCode', message: 'LEAK-ME' } },
      googleWallet: null,
    },
  });
  const cards = buildPassCards({ date: TODAY, mailMessages: [mail({ id: 'mail-1' })], calendarEvents: [], items: [item] });

  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].wallet.applePass, { attachmentId: '0', filename: 'comedy.pkpass', contentType: APPLE_PASS_CONTENT_TYPE, size: 0, barcode: null });
  assert.equal(JSON.stringify(cards).includes('LEAK-ME'), false);
});

test('empty or absent inputs return an empty array', () => {
  assert.deepEqual(buildPassCards({ date: TODAY, mailMessages: [], calendarEvents: [], items: [] }), []);
  assert.deepEqual(buildPassCards({ date: TODAY, mailMessages: null, calendarEvents: null, items: null }), []);
  assert.deepEqual(buildPassCards({}), []);
});

test('an unrelated same-day pass and text event keep separate identities and actions', () => {
  const attachment = passAttachment(3, 'other.pkpass', passEvent('Evening Jazz', 21, 0, 'Jazz Club', 'A1'));
  const cards = buildPassCards({ date: TODAY, mailMessages: [mail({ attachments: [attachment] })], items: [legacyItem()] });
  assert.equal(cards.length, 2);
  assert.equal(new Set(cards.map(card => card.id)).size, 2);
  assert.equal(cards.find(card => card.event.name === 'Evening Jazz').wallet.applePass.attachmentId, '3');
  assert.equal(cards.find(card => card.event.name.includes('Comedy')).wallet.applePass, null);
});
