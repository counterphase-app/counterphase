/**
 * Suggested actions under an open mail (smart actions, part 1): an invitation's event and a labelled booking read here,
 * never by a model, and Translate for a language the person does not read. Synthetic data only; no model is asked.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { readInvitation } from '../server/modules/mail/invitation.mjs';
import { renderSmartActions, renderTranslated, smartActionsOf } from '../src/places/mail/smartActions.js';
import { detectLanguage } from '../src/shared/language.js';

const NOW = Date.parse('2026-12-22T09:00:00Z');
const ics = (lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Synthetic//EN', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const vevent = (...lines) => ['BEGIN:VEVENT', 'UID:choir-1@example.org', 'DTSTAMP:20261220T100000Z', 'SUMMARY:Choir concert', ...lines, 'END:VEVENT'];

test('an invitation is read from its calendar part: a moment, a whole day, a floating time, and never a cancellation', () => {
  assert.deepEqual(readInvitation(ics(vevent('DTSTART:20270109T180000Z', 'DTEND:20270109T200000Z', 'LOCATION:St Olav, small hall')), { now: NOW }),
    { title: 'Choir concert', place: 'St Olav, small hall', allDay: false, start: Date.parse('2027-01-09T18:00:00Z'), end: Date.parse('2027-01-09T20:00:00Z') });
  assert.deepEqual(readInvitation(ics(vevent('DTSTART;VALUE=DATE:20270110', 'DTEND;VALUE=DATE:20270112')), { now: NOW }),
    { title: 'Choir concert', allDay: true, day: '2027-01-10', endDay: '2027-01-11' });
  assert.deepEqual(readInvitation(ics(vevent('DTSTART:20270109T190000', 'DTEND:20270109T210000')), { now: NOW }),
    { title: 'Choir concert', allDay: false, day: '2027-01-09', time: '19:00', endDay: '2027-01-09', endTime: '21:00' });
  assert.equal(readInvitation(ics(['METHOD:CANCEL', ...vevent('DTSTART:20270109T180000Z')]), { now: NOW }), null);
  assert.equal(readInvitation('not a calendar', { now: NOW }), null);
  assert.equal(readInvitation(ics(vevent('DTSTART:20270109T180000Z', `DESCRIPTION:${'x'.repeat(300_000)}`)), { now: NOW }), null);
});

const FRENCH = 'Bonjour à tous, nous avons le plaisir de vous inviter à la répétition générale du chœur qui aura lieu dans la petite salle. Merci de venir avec vos partitions et de nous dire si vous êtes là pour le dîner après la répétition.';
const ENGLISH = 'Hello everyone, we are pleased to invite you to the dress rehearsal of the choir, which will take place in the small hall. Please bring your scores and tell us if you are there for the dinner after the rehearsal.';
const GERMAN = 'Hallo zusammen, wir laden euch herzlich zur Generalprobe des Chors ein, die im kleinen Saal stattfindet. Bitte bringt eure Noten mit und sagt uns, ob ihr nach der Probe noch zum Essen bleibt, damit wir planen können.';

test('the language is told here, without a model, and short or mixed text is not guessed', () => {
  assert.equal(detectLanguage(FRENCH), 'fr');
  assert.equal(detectLanguage(ENGLISH), 'en');
  assert.equal(detectLanguage(GERMAN), 'de');
  assert.equal(detectLanguage('合唱団のコンサートは一月九日の午後七時から小ホールで行われます。楽譜を持ってきてください。'), 'ja');
  assert.equal(detectLanguage('Merci, see you soon'), null);
  assert.equal(detectLanguage(''), null);
});

/** An account with the agent; `ai: false` for a page without an AI. */
const server = (settings = { readLanguages: ['en'] }, { ai = true } = {}) => ({ ...(ai ? { ai: { state: 'ready' } } : {}), mail: { list: [{ source: 'home', ai: 'agent' }], settings } });
const state = (more = {}) => ({ isServerMode: true, isReadOnly: false, server: server(), mail: {}, translated: {}, ...more });
const box = (more = {}) => ({ box: 'inbox', account: 'home', ...more });
const mail = (more = {}) => ({ id: 'm1', kind: 'mail', title: 'Choir', body: ENGLISH, publishedAt: NOW - 3_600_000, mail: box(), ...more });

test('chips: an invitation or a booking (never both), Translate only for a language not read, at most two, and dismissed stays dismissed', () => {
  const invitation = { title: 'Choir concert', allDay: false, start: NOW + 5 * 86_400_000, end: NOW + 5 * 86_400_000 + 7_200_000, place: 'St Olav' };
  const booking = 'Booking date: 9 January 2027\nTime: 19:00\nService: Haircut\nPlace: Main Street 4';
  const one = smartActionsOf(state(), mail({ title: 'Booking confirmed', body: booking, mail: box({ invitation }) }), { now: NOW });
  assert.deepEqual(one.map(({ key }) => key), ['ics']);
  assert.match(one[0].label, /^Add to calendar · .+, St Olav$/);
  const booked = smartActionsOf(state(), mail({ title: 'Booking confirmed', body: booking }), { now: NOW });
  assert.deepEqual(booked.map(({ key }) => key), ['booking']);
  assert.match(booked[0].label, /Add to calendar · Sat 9 Jan 19:00, Main Street 4/);
  // Past events are not offered.
  assert.deepEqual(smartActionsOf(state(), mail({ mail: box({ invitation: { ...invitation, start: NOW - 7_200_000, end: NOW - 3_600_000 } }) }), { now: NOW }), []);
  // French for someone who reads English: Translate; for someone who reads French too: nothing.
  const french = mail({ body: FRENCH, mail: box({ invitation }) });
  assert.deepEqual(smartActionsOf(state(), french, { now: NOW }).map(({ key, label }) => [key, label.split(' · ')[0]]), [['ics', 'Add to calendar'], ['translate', 'Translate from French']]);
  const reads = state({ server: server({ readLanguages: ['en', 'fr'] }) });
  assert.deepEqual(smartActionsOf(reads, french, { now: NOW }).map(({ key }) => key), ['ics']);
  // Private mail and no AI: the invitation still, never Translate.
  assert.deepEqual(smartActionsOf(state(), { ...french, private: true }, { now: NOW }).map(({ key }) => key), ['ics']);
  assert.deepEqual(smartActionsOf(state({ server: server({}, { ai: false }) }), french, { now: NOW }).map(({ key }) => key), ['ics']);
  // Dismissed.
  const dismissed = state({ server: server({ dismissedActions: { m1: ['ics'] } }) });
  assert.deepEqual(smartActionsOf(dismissed, french, { now: NOW }).map(({ key }) => key), ['translate']);
  // Read-only pages offer nothing.
  assert.deepEqual(smartActionsOf(state({ isReadOnly: true }), french, { now: NOW }), []);
});

test('the chip row never acts by itself, and a translation stands in place with Show original', () => {
  const french = mail({ body: FRENCH });
  const html = renderSmartActions(state(), french);
  assert.match(html, /data-action="smart-action" data-id="m1" data-key="translate"/);
  assert.match(html, /data-action="smart-dismiss" data-id="m1" data-key="translate" aria-label="Dismiss: Translate from French"/);
  assert.equal(renderTranslated(state(), french), '');
  const shown = state({ translated: { m1: { language: 'en', text: 'Hello everyone.\n\nPlease bring your scores.' } } });
  assert.match(renderSmartActions(shown, french), /<span>Show original<\/span>/);
  assert.match(renderTranslated(shown, french), /Translated into English by Intelligence\.<\/p>\s*<p>Hello everyone\.<\/p><p>Please bring your scores\.<\/p>/);
  const original = state({ translated: { m1: { language: 'en', text: 'Hello.', isOriginal: true } } });
  assert.equal(renderTranslated(original, french), '');
  assert.match(renderSmartActions(state({ translated: { m1: { pending: true } } }), french), /aria-busy="true"><svg[\s\S]*?<span>Translating…<\/span>/);
});
