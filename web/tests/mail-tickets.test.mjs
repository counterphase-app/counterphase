/**
 * Slice 5: ticket detection & parsing in mail (server-only). Synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zip } from '../server/zip.mjs';
import {
  MAX_PKPASS_BYTES,
  detectTicketsInMail,
  extractGoogleWalletLinks,
  extractPkpassAttachments,
  matchTicketToCalendarEvents,
  parsePkpass,
  parseTicketMarkup,
  parseTicketText,
} from '../server/modules/mail/tickets.mjs';

/** @param {object} pass @param {{ withManifest?: boolean, withSignature?: boolean }} [options] */
function pkpass(pass, { withManifest = true, withSignature = true } = {}) {
  const files = [{ name: 'pass.json', text: JSON.stringify(pass) }];
  if (withManifest) files.push({ name: 'manifest.json', text: JSON.stringify({ 'pass.json': 'sha', 'icon.png': 'sha' }) });
  if (withSignature) files.push({ name: 'signature', bytes: Buffer.from('signed-bytes') });
  return zip(files);
}

function mimeMessage({ subject = 'Tickets', html = '', parts = [] } = {}) {
  const boundary = 'b1';
  const body = parts.map(([headers, content]) => `--${boundary}\r\n${headers}\r\n\r\n${content}\r\n`).join('') + `--${boundary}--\r\n`;
  return Buffer.from(
    `From: sender@example.org\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${body}`,
    'utf8',
  );
}

// -------------------------------------------------------------------------------------------------
// Signed and unsigned .pkpass parsing
// -------------------------------------------------------------------------------------------------

test('a signed eventTicket .pkpass parses title, time, venue, seat, barcode and Wallet availability', () => {
  const pass = {
    organizationName: 'Funny Events',
    passTypeIdentifier: 'pass.com.example.comedy',
    serialNumber: 'SN-1001',
    relevantDate: '2026-12-20T19:30:00Z',
    eventTicket: {
      primaryFields: [{ key: 'event', label: 'Event', value: 'Comedy Night' }],
      secondaryFields: [
        { key: 'section', value: 'B' },
        { key: 'row', value: '4' },
        { key: 'seat', value: '12' },
      ],
    },
    locations: [{ relevantText: 'The Apollo Theatre' }],
    barcodes: [{ format: 'PKBarcodeFormatQR', message: 'QR-CODE-123', altText: 'Scan to enter' }],
  };

  const ticket = parsePkpass(pkpass(pass));
  assert.ok(ticket);
  assert.equal(ticket.title, 'Comedy Night');
  assert.equal(ticket.organization, 'Funny Events');
  assert.equal(ticket.kind, 'event');
  assert.equal(ticket.startsAt, Date.parse('2026-12-20T19:30:00Z'));
  assert.equal(ticket.dateIso, '2026-12-20');
  assert.equal(ticket.timeText, '19:30');
  assert.equal(ticket.venue, 'The Apollo Theatre');
  assert.equal(ticket.seat, 'Section B, Row 4, Seat 12');
  assert.deepEqual(ticket.barcode, { format: 'PKBarcodeFormatQR', message: 'QR-CODE-123', altText: 'Scan to enter' });
  assert.equal(ticket.passTypeIdentifier, 'pass.com.example.comedy');
  assert.equal(ticket.serialNumber, 'SN-1001');
  assert.equal(ticket.wallet.applePassAvailable, true);
});

test('boardingPass transit types parse as train and flight with gate/seat and barcode', () => {
  const train = parsePkpass(pkpass({
    description: 'London to Edinburgh',
    organizationName: 'Rail Example',
    relevantDate: '2026-12-21T08:45:00Z',
    boardingPass: {
      transitType: 'PKTransitTypeTrain',
      primaryFields: [{ key: 'train', value: 'London to Edinburgh' }],
      secondaryFields: [
        { key: 'gate', value: '4' },
        { key: 'seat', value: '21' },
      ],
    },
    barcode: { format: 'PKBarcodeFormatCode128', message: 'TRAIN-CODE-1' },
  }));
  assert.equal(train?.kind, 'train');
  assert.equal(train?.seat, 'Seat 21, Gate 4');
  assert.equal(train?.barcode?.format, 'PKBarcodeFormatCode128');

  const flight = parsePkpass(pkpass({
    description: 'London to Paris',
    organizationName: 'Air Example',
    relevantDate: '2026-12-22T07:10:00Z',
    boardingPass: {
      transitType: 'PKTransitTypeAir',
      primaryFields: [{ key: 'flight', value: 'London to Paris' }],
      secondaryFields: [{ key: 'gate', value: 'A12' }, { key: 'seat', value: '3F' }],
    },
    barcode: { format: 'PKBarcodeFormatPDF417', message: 'FLIGHT-CODE-1' },
  }));
  assert.equal(flight?.kind, 'flight');
  assert.equal(flight?.seat, 'Seat 3F, Gate A12');
});

test('an unsigned or manifest-less .pkpass still parses but never offers Apple Wallet', () => {
  const pass = {
    description: 'Unsigned Show',
    relevantDate: '2026-12-23T18:00:00Z',
    eventTicket: { primaryFields: [{ key: 'event', value: 'Unsigned Show' }] },
  };

  const noSignature = parsePkpass(pkpass(pass, { withSignature: false }));
  assert.equal(noSignature?.title, 'Unsigned Show');
  assert.equal(noSignature?.wallet.applePassAvailable, false);

  const noManifest = parsePkpass(pkpass(pass, { withManifest: false }));
  assert.equal(noManifest?.title, 'Unsigned Show');
  assert.equal(noManifest?.wallet.applePassAvailable, false);
});

test('hostile and malformed .pkpass input returns null and never throws', () => {
  const validPass = { description: 'Show', relevantDate: '2026-12-24T19:00:00Z' };

  assert.equal(parsePkpass(null), null);
  assert.equal(parsePkpass(Buffer.alloc(0)), null);
  assert.equal(parsePkpass(Buffer.from('random garbage bytes')), null);
  assert.equal(parsePkpass(Buffer.alloc(MAX_PKPASS_BYTES + 1)), null);
  assert.equal(parsePkpass(pkpass(validPass).subarray(0, 24)), null);

  const traversal = zip([
    { name: 'pass.json', text: JSON.stringify(validPass) },
    { name: 'manifest.json', text: '{}' },
    { name: 'signature', bytes: Buffer.from('x') },
    { name: '../pass.json', text: '{}' },
  ]);
  assert.equal(parsePkpass(traversal), null);

  const absolute = zip([
    { name: '/etc/pass.json', text: '{}' },
    { name: 'manifest.json', text: '{}' },
    { name: 'signature', bytes: Buffer.from('x') },
  ]);
  assert.equal(parsePkpass(absolute), null);

  const nulName = zip([
    { name: 'pass.json', text: JSON.stringify(validPass) },
    { name: 'manifest.json', text: '{}' },
    { name: 'signature', bytes: Buffer.from('x') },
    { name: 'pass\u0000.json', text: '{}' },
  ]);
  assert.equal(parsePkpass(nulName), null);

  const corruptJson = zip([
    { name: 'pass.json', text: '{"broken"' },
    { name: 'manifest.json', text: '{}' },
    { name: 'signature', bytes: Buffer.from('x') },
  ]);
  assert.equal(parsePkpass(corruptJson), null);
});

// -------------------------------------------------------------------------------------------------
// Raw MIME .pkpass extraction and end-to-end detection
// -------------------------------------------------------------------------------------------------

test('raw MIME .pkpass extraction decodes base64 attachments and detects by filename too', () => {
  const pass = { description: 'File Named Pass', relevantDate: '2026-12-25T12:00:00Z' };
  const bytes = pkpass(pass);
  const raw = mimeMessage({
    subject: 'Your tickets',
    parts: [
      ['Content-Type: text/html; charset=utf-8', '<p>Your tickets</p>'],
      [
        'Content-Type: application/octet-stream; name=bonus.PKPASS\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=bonus.PKPASS',
        bytes.toString('base64'),
      ],
    ],
  });

  const found = extractPkpassAttachments(raw);
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'bonus.PKPASS');
  assert.ok(Buffer.isBuffer(found[0].bytes));
  assert.equal(parsePkpass(found[0].bytes)?.title, 'File Named Pass');
});

test('a multipart email with a signed .pkpass and a Google Wallet link becomes one combined ticket', () => {
  const pass = {
    description: 'Comedy Night',
    organizationName: 'Funny Events',
    passTypeIdentifier: 'pass.com.example.comedy',
    serialNumber: 'SN-1001',
    relevantDate: '2026-12-20T19:30:00Z',
    eventTicket: { primaryFields: [{ key: 'event', value: 'Comedy Night' }] },
    locations: [{ relevantText: 'The Apollo Theatre' }],
    barcodes: [{ format: 'PKBarcodeFormatQR', message: 'QR-CODE-123' }],
  };
  const raw = mimeMessage({
    subject: 'Your event tickets',
    html: '<p>Your tickets</p><a href="https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig">Save to Google Wallet</a>',
    parts: [
      ['Content-Type: text/html; charset=utf-8', '<p>Your tickets</p><a href="https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig">Save to Google Wallet</a>'],
      [
        'Content-Type: application/vnd.apple.pkpass; name=ticket.pkpass\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=ticket.pkpass',
        pkpass(pass).toString('base64'),
      ],
    ],
  });

  const attachments = extractPkpassAttachments(raw);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].name, 'ticket.pkpass');
  assert.equal(parsePkpass(attachments[0].bytes)?.wallet.applePassAvailable, true);

  const tickets = detectTicketsInMail({ id: 'mail-1', subject: 'Your event tickets', from: 'sender@example.org', raw });
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].source, 'pkpass');
  assert.equal(tickets[0].wallet.applePassAvailable, true);
  assert.equal(tickets[0].wallet.googleWalletUrl, 'https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig');
  assert.equal(tickets[0].highlightDay, '2026-12-20');
});

// -------------------------------------------------------------------------------------------------
// Save to Google Wallet links
// -------------------------------------------------------------------------------------------------

test('Google Wallet links are extracted from HTML (entities decoded) and plain text, and deduplicated', () => {
  const html = '<a href="https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig&amp;utm_source=mail">Save</a>';
  assert.deepEqual(extractGoogleWalletLinks({ html }), [
    'https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.payload.sig&utm_source=mail',
  ]);

  assert.deepEqual(extractGoogleWalletLinks({ text: 'Add it: https://pay.google.com/gp/v/save/abc1234567.' }), [
    'https://pay.google.com/gp/v/save/abc1234567',
  ]);

  assert.deepEqual(extractGoogleWalletLinks({
    html: '<a href="https://pay.google.com/gp/v/save/abc1234567">x</a>',
    text: 'https://pay.google.com/gp/v/save/abc1234567',
  }), ['https://pay.google.com/gp/v/save/abc1234567']);
});

test('spoofed, insecure, and empty Google Wallet links are all rejected', () => {
  const bad = [
    'http://pay.google.com/gp/v/save/abc1234567',
    'https://pay.google.com.evil.example/gp/v/save/abc1234567',
    'https://evilpay.google.com/gp/v/save/abc1234567',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://pay.google.com/gp/v/save/',
    'https://pay.google.com/gp/v/save/abc',
  ];
  for (const link of bad) {
    assert.deepEqual(extractGoogleWalletLinks({ html: `<a href="${link}">x</a>` }), [], link);
    assert.deepEqual(extractGoogleWalletLinks({ text: link }), [], link);
  }
});

// -------------------------------------------------------------------------------------------------
// JSON-LD and plain ticket text
// -------------------------------------------------------------------------------------------------

test('JSON-LD EventReservation parses title, venue, date/time, seat, booking ref and barcode token', () => {
  const html = `<html><body><script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "EventReservation",
    "reservationNumber": "EV-8812",
    "reservedTicket": {
      "@type": "Ticket",
      "ticketNumber": "T-100",
      "ticketToken": "barcode-token-xyz",
      "ticketedSeat": { "@type": "Seat", "seatSection": "Stalls", "seatRow": "C", "seatNumber": "9" }
    },
    "reservationFor": {
      "@type": "Event",
      "name": "Radiohead Concert",
      "startDate": "2026-12-20T19:30:00+00:00",
      "location": {
        "@type": "Place",
        "name": "The O2 Arena",
        "address": { "streetAddress": "Peninsula Square", "addressLocality": "London" }
      }
    }
  }
  </script></body></html>`;

  const ticket = parseTicketMarkup(html);
  assert.ok(ticket);
  assert.equal(ticket.title, 'Radiohead Concert');
  assert.equal(ticket.kind, 'concert');
  assert.equal(ticket.dateIso, '2026-12-20');
  assert.equal(ticket.timeText, '19:30');
  assert.equal(ticket.venue, 'The O2 Arena, Peninsula Square, London');
  assert.equal(ticket.seat, 'Section Stalls, Row C, Seat 9');
  assert.equal(ticket.bookingRef, 'EV-8812');
  assert.equal(ticket.barcode.message, 'barcode-token-xyz');
  assert.equal(ticket.wallet.applePassAvailable, false);
  assert.equal('googleWalletUrl' in ticket.wallet, false);

  const viaText = parseTicketText({ html });
  assert.equal(viaText?.title, 'Radiohead Concert');
  assert.equal(viaText?.wallet.applePassAvailable, false);
});

test('JSON-LD @graph arrays are searched for ticket reservations', () => {
  const html = `<script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "MusicEvent", "name": "Something else" },
      {
        "@type": "EventReservation",
        "reservationNumber": "G-1",
        "reservationFor": {
          "@type": "Event",
          "name": "Graph Gig",
          "startDate": "2026-12-21T20:00:00Z",
          "location": "Graph Hall"
        }
      }
    ]
  }
  </script>`;
  const ticket = parseTicketMarkup(html);
  assert.equal(ticket?.title, 'Graph Gig');
  assert.equal(ticket?.dateIso, '2026-12-21');
  assert.equal(ticket?.venue, 'Graph Hall');
});

test('plain-text cinema tickets extract kind, date/time, seat and booking ref', () => {
  const subject = 'Your cinema e-ticket';
  const text = 'Your cinema e-ticket for The Film. Screen 4, Row G, Seat 14, 2026-12-20 at 19:30, Booking ref: CIN-99412';
  const ticket = parseTicketText({ subject, text });
  assert.ok(ticket);
  assert.equal(ticket.kind, 'cinema');
  assert.equal(ticket.dateIso, '2026-12-20');
  assert.equal(ticket.timeText, '19:30');
  assert.equal(ticket.seat, 'Screen 4, Row G, Seat 14');
  assert.equal(ticket.bookingRef, 'CIN-99412');
  assert.equal(ticket.wallet.applePassAvailable, false);

  const [detected] = detectTicketsInMail({ subject, text });
  assert.equal(detected?.kind, 'cinema');
  assert.equal(detected?.highlightDay, '2026-12-20');
  assert.equal(detected?.wallet.applePassAvailable, false);
});

test('plain-text concert tickets extract venue, date/time, seat and booking ref', () => {
  const ticket = parseTicketText({
    subject: 'Your concert tickets',
    text: 'Your concert tickets. Venue: The O2 Arena. 2026-12-22 at 20:00, Section A, Row 2, Seat 5. Booking reference: CON-77123',
  });
  assert.ok(ticket);
  assert.equal(ticket.kind, 'concert');
  assert.equal(ticket.venue, 'The O2 Arena');
  assert.equal(ticket.dateIso, '2026-12-22');
  assert.equal(ticket.timeText, '20:00');
  assert.equal(ticket.seat, 'Section A, Row 2, Seat 5');
  assert.equal(ticket.bookingRef, 'CON-77123');
  assert.equal(ticket.wallet.applePassAvailable, false);
});

// -------------------------------------------------------------------------------------------------
// False-positive rejection
// -------------------------------------------------------------------------------------------------

test('marketing, parcel, and ordinary personal mail never become tickets', () => {
  assert.equal(parseTicketText({ subject: 'Don\'t miss out', text: 'Tickets on sale now! Book your concert seats for 20% off!' }), null);
  assert.equal(parseTicketText({ subject: 'Your parcel', text: 'Your parcel has been dispatched via DPD' }), null);
  assert.equal(parseTicketText({ subject: 'Bank statement', text: 'Your bank statement for December is ready to view.' }), null);
  assert.equal(parseTicketText({ subject: 'Dinner', text: 'See you at dinner on Sunday at 7pm.' }), null);

  assert.deepEqual(detectTicketsInMail({ subject: 'Sale', text: 'Tickets on sale now! Book your concert seats for 20% off!' }), []);
  assert.deepEqual(detectTicketsInMail({ subject: 'Your parcel', text: 'Your parcel has been dispatched via DPD' }), []);
  assert.deepEqual(detectTicketsInMail({ subject: 'Bank statement', text: 'Your bank statement for December is ready to view.' }), []);
});

// -------------------------------------------------------------------------------------------------
// Calendar event matching
// -------------------------------------------------------------------------------------------------

test('matchTicketToCalendarEvents picks the same-day event with the strongest title/venue/time match', () => {
  const ticket = {
    title: 'Comedy Night',
    dateIso: '2026-12-20',
    startsAt: Date.parse('2026-12-20T19:30:00Z'),
    venue: 'The Apollo Theatre',
  };
  const events = [
    { id: 'e-title', title: 'Comedy Night', startsAt: Date.parse('2026-12-20T20:30:00Z'), endsAt: Date.parse('2026-12-20T22:30:00Z'), location: 'Nowhere' },
    { id: 'e-venue', title: 'Other', startsAt: Date.parse('2026-12-20T21:30:00Z'), endsAt: Date.parse('2026-12-20T22:30:00Z'), location: 'The Apollo Theatre' },
    { id: 'e-time', title: 'Other', startsAt: Date.parse('2026-12-20T19:45:00Z'), endsAt: Date.parse('2026-12-20T20:45:00Z'), location: 'Nowhere' },
    { id: 'e-other-day', title: 'Comedy Night', startsAt: Date.parse('2026-12-21T19:30:00Z'), endsAt: Date.parse('2026-12-21T22:30:00Z'), location: 'The Apollo Theatre' },
  ];
  assert.equal(matchTicketToCalendarEvents(ticket, events)?.id, 'e-title');
  assert.equal(matchTicketToCalendarEvents({ ...ticket, dateIso: '2026-12-21', startsAt: Date.parse('2026-12-21T19:30:00Z') }, events)?.id, 'e-other-day');
  assert.equal(matchTicketToCalendarEvents({ ...ticket, title: 'Unrelated', startsAt: Date.parse('2026-12-20T10:00:00Z'), venue: 'Elsewhere' }, events), null);
});

test('matchTicketToCalendarEvents also accepts start/place calendar event aliases', () => {
  const ticket = { title: 'Train', dateIso: '2026-12-20', startsAt: Date.parse('2026-12-20T08:45:00Z'), venue: 'Platform 9' };
  const event = { id: 'alias', title: 'Train', start: Date.parse('2026-12-20T08:45:00Z'), place: 'Platform 9' };
  assert.equal(matchTicketToCalendarEvents(ticket, [event])?.id, 'alias');
});
