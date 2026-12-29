/**
 * tickets-timezone: floating local dates/times stay on the reader's own day and clock in every
 * zone, while explicit offsets stay real instants. Each zone runs in its own `node` process with
 * `TZ` set, using the production extraction (`extractTicketWalletAssets`), parsing (`parseTicketText`,
 * `parseTicketMarkup`) and Brief (`buildTicketWalletBriefItems`). Synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ticketsUrl = new URL('../server/modules/mail/tickets.mjs', import.meta.url).href;
const glanceUrl = new URL('../server/modules/brief/glance.mjs', import.meta.url).href;

const WORKER = `
import { matchTicketToCalendarEvents, extractTicketWalletAssets, parseTicketMarkup, parseTicketText } from ${JSON.stringify(ticketsUrl)};
import { buildTicketWalletBriefItems } from ${JSON.stringify(glanceUrl)};

const localDay = (ms) => new Date(ms).toLocaleDateString('en-CA');
const localClock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

const subject = 'Your concert tickets';
const text = 'Your concert tickets. Venue: The O2 Arena. 2026-12-20 at 20:00, Section A, Row 2, Seat 5.';
const asset = extractTicketWalletAssets({ id: 'mail-1', subject, text })[0];
const floating = Date.parse(asset?.event?.startsAt);

// Brief keeps the floating ticket on its local day, and links a same-local-time calendar event.
const brief = buildTicketWalletBriefItems({ date: '2026-12-20', mailMessages: [{ id: 'mail-1', subject, text }], calendarEvents: [] });
const eventStart = new Date(2026, 11, 20, 20, 0).getTime();
const linked = buildTicketWalletBriefItems({
  date: '2026-12-20',
  mailMessages: [{ id: 'mail-1', subject, text }],
  calendarEvents: [{ id: 'evt', title: subject, startsAt: eventStart, location: 'The O2 Arena' }],
});

// Explicit offsets are real instants, identical in every zone.
const offset = parseTicketMarkup('<script type="application/ld+json">{"@type":"EventReservation","reservationFor":{"@type":"Event","name":"Offset Gig","startDate":"2026-12-20T20:00:00+11:00","location":"Offset Hall"}}</script>');
const zoned = parseTicketMarkup('<script type="application/ld+json">{"@type":"EventReservation","reservationFor":{"@type":"Event","name":"Z Gig","startDate":"2026-12-20T19:30:00Z","location":"Z Hall"}}</script>');

// Midnight and a DST-season (July) time both resolve on their own local day and clock.
const midnight = extractTicketWalletAssets({ id: 'mid', subject, text: 'Your concert tickets. 2026-12-20 at 00:00.' })[0];
const summer = extractTicketWalletAssets({ id: 'sum', subject, text: 'Your concert tickets. 2026-07-20 at 20:00.' })[0];
const midnightMs = Date.parse(midnight?.event?.startsAt);
const summerMs = Date.parse(summer?.event?.startsAt);

console.log(JSON.stringify({
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  floatingDay: localDay(floating),
  floatingClock: localClock(floating),
  briefKept: Boolean(brief),
  linked: linked?.items?.[0]?.event?.calendarEventId ?? null,
  sameInstant: matchTicketToCalendarEvents(zoned, [{ id:'same', startsAt:zoned.startsAt }])?.id,
  invalidDate: parseTicketText({subject, text:'Your concert tickets. 2026-02-30 at 20:00.'}).startsAt ?? null,
  offsetStart: offset?.startsAt,
  zonedStart: zoned?.startsAt,
  midnightDay: localDay(midnightMs),
  midnightClock: localClock(midnightMs),
  summerDay: localDay(summerMs),
  summerClock: localClock(summerMs),
}));
`;

const ZONES = ['America/New_York', 'Australia/Sydney', 'UTC'];

function runIn(zone) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', WORKER], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, TZ: zone },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `worker failed in ${zone}: ${result.stderr}`);
  return JSON.parse(result.stdout.trim());
}

test('floating local ticket times stay on their local day and clock in every zone', () => {
  const results = Object.fromEntries(ZONES.map((zone) => [zone, runIn(zone)]));
  for (const zone of ZONES) {
    const r = results[zone];
    assert.equal(r.zone, zone);
    assert.equal(r.sameInstant, 'same', zone);
    assert.equal(r.invalidDate, null, zone);
    assert.equal(r.floatingDay, '2026-12-20', `${zone} floating day`);
    assert.equal(r.floatingClock, '20:00', `${zone} floating clock`);
    assert.equal(r.briefKept, true, `${zone} brief keeps the ticket`);
    assert.equal(r.linked, 'evt', `${zone} brief links the same-day calendar event`);
    assert.equal(r.offsetStart, Date.parse('2026-12-20T09:00:00Z'), `${zone} explicit +11:00 instant`);
    assert.equal(r.zonedStart, Date.parse('2026-12-20T19:30:00Z'), `${zone} explicit Z instant`);
    assert.equal(r.midnightDay, '2026-12-20', `${zone} midnight day`);
    assert.equal(r.midnightClock, '00:00', `${zone} midnight clock`);
    assert.equal(r.summerDay, '2026-07-20', `${zone} summer day`);
    assert.equal(r.summerClock, '20:00', `${zone} summer clock`);
  }
});
