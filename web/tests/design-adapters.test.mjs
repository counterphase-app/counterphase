import assert from 'node:assert/strict';
import test from 'node:test';
import { currentFeedSummary, titleHash } from '../server/modules/ai/order.mjs';
import { readAnswer } from '../server/modules/ai/prompt.mjs';
import { episodeNotes } from '../src/player/show-notes.js';
import { cleanListSentence, feedPublisher } from '../src/places/feed/row-copy.js';
import { bookingFacts, latestMailUpdates, parcelFacts } from '../src/places/mail/designFacts.js';
import { isNoReply, mailKind } from '../src/places/mail/kinds.js';
import { describeNow } from '../src/places/calendar/entries.js';
import { mailImportance, relativeSourceDeadline } from '../src/shared/importance.js';

test('a video answer and a legacy cached answer need evidence from that video', () => {
  const body = 'The presenter explains how to identify coastal birds by their calls.';
  const unsupported = 'The local council voted to close the coastal footpath.';
  const video = { kind: 'video', title: 'Bird calls', body };
  const answer = summary => JSON.stringify({ items: [{ n: 1, importance: 70, summary }] });
  const batch = [{ ...video, text: body }];
  assert.equal(readAnswer(answer(unsupported), batch, [])[0].summary, undefined);
  assert.equal(readAnswer(answer(body), batch, [])[0].summary, body);
  const cached = summary => ({ titleHash: titleHash(video.title), summary });
  assert.equal(currentFeedSummary(video, cached(unsupported)), '');
  assert.equal(currentFeedSummary(video, cached(body)), body);
  assert.equal(currentFeedSummary({ ...video, body: 'A different video.' }, cached(body)), '');
});

test('list copy drops raw markup and boilerplate and uses the publisher identity', () => {
  for (const text of ['<p>First paragraph</p>', 'View online', 'Support our work', 'Account number 123', 'Visit https://example.test']) {
    assert.equal(cleanListSentence(text), '');
  }
  assert.equal(cleanListSentence('The reading room opens on Monday. :wave:'), 'The reading room opens on Monday.');
  const item = { sourceLabel: 'Harbour Gazette', author: 'Sam Reed' };
  assert.equal(feedPublisher(item, 'article'), 'Harbour Gazette');
  assert.equal(feedPublisher(item, 'video'), 'Sam Reed');
});

test('expiry follows the source date, and no-reply senders never lift', () => {
  const arrival = new Date(2026, 11, 19, 9).getTime();
  const sourceDeadline = relativeSourceDeadline('Can you collect it? We are open till around 13:30 today.', arrival);
  assert.equal(sourceDeadline.at, new Date(2026, 11, 19, 13, 30).getTime());
  const item = { author: 'Shop <staff@example.test>', mail: { group: 'reply', canFeatureReply: true, sourceQuestion: 'Can you collect it?', sourceDeadline } };
  assert.equal(mailImportance(item, arrival).tier, 'first');
  assert.equal(mailImportance(item, sourceDeadline.at).tier, 'second');
  const automated = { ...item, author: 'Shop <no-reply@example.test>' };
  assert.equal(isNoReply(automated), true);
  assert.equal(mailImportance(automated, arrival).tier, 'second');
  assert.equal(mailKind({ title: 'Note to self', mail: { category: 'newsletter' } }), 'other');
  assert.equal(bookingFacts({ title: 'Booking', body: 'Date: 2026-12-19\nTime: 17:00 to 17:40' }).at, new Date(2026, 11, 19, 17, 40).getTime());
});

test('latest parcel update wins across stored representations but stays within its account', () => {
  const earlier = { author: 'Carrier <updates@example.test>', body: 'Tracking number: TEST 123456', publishedAt: 100, mail: { account: 'first' } };
  const latest = { ...earlier, publishedAt: 200, activeParcel: { id: 'carrier:123456' } };
  const other = { ...earlier, mail: { account: 'second' } };
  assert.deepEqual(latestMailUpdates([earlier, latest, other]), [latest, other]);
  earlier.private = true;
  assert.deepEqual(latestMailUpdates([earlier, latest, other]), [earlier, latest, other]);
  earlier.private = false;
  earlier.body = 'Tracking number: TEST 654321';
  assert.deepEqual(latestMailUpdates([earlier, latest, other]), [earlier, latest, other]);
});

test('Feed summaries preserve attribution and cannot borrow a neighbouring item sentence', () => {
  const first = { kind: 'reading', title: 'Harbour repair', body: 'The contractor disputes the claim that the gates failed. An inspection starts on Monday.' };
  const second = { kind: 'podcast', title: 'Garden diary', body: 'The garden opened in April.' };
  const batch = [first, second].map(item => ({ ...item, text: item.body }));
  const records = readAnswer(JSON.stringify({ items: [
    { n: 1, importance: 80, summary: second.body, keyPoints: ['the gates failed.', 'An inspection starts on Monday.'] },
    { n: 2, importance: 70 },
  ] }), batch, []);
  assert.deepEqual(records, [{ score: 80, keyPoints: ['An inspection starts on Monday.'] }, { score: 70 }]);
  const cache = { titleHash: titleHash(first.title), summary: 'the gates failed.' };
  assert.equal(currentFeedSummary(first, cache), '');
  assert.equal(currentFeedSummary(first, { ...cache, summary: second.body }), '');
  assert.equal(currentFeedSummary(first, { ...cache, summary: 'The contractor disputes the claim that the gates failed.' }),
    'The contractor disputes the claim that the gates failed.');
});

test('podcast Context keeps useful source links and show notes omit promotion and link lists', () => {
  const notes = episodeNotes('The presenter visits the lighthouse.\n\nSponsors:\nhttps://sponsor.example/\n\nUpcoming events:\nhttps://tickets.example/\n\nUseful links:\n- Visitor guide: https://lighthouse.example/visit');
  assert.equal(notes.text, 'The presenter visits the lighthouse.');
  assert.deepEqual(notes.links, [['https://lighthouse.example/visit', 'lighthouse.example']]);
});

test('parcel dates expire and stale relative labels are resolved from the sender notice', () => {
  const received = new Date(2026, 11, 23, 9).getTime();
  const now = new Date(2026, 11, 25, 9).getTime();
  const parcel = { title: 'Your parcel is ready to collect', publishedAt: received, body: 'Collect by: tomorrow\nPickup code: A123\nCollection address: Station Road' };
  assert.equal(parcelFacts(parcel, parcel.body, received).deadline, 'Thursday 24 December');
  assert.deepEqual(parcelFacts(parcel, parcel.body, now), {
    status: 'Collection deadline passed', address: 'Station Road', deadline: 'Thursday 24 December',
  });
  const delivery = { publishedAt: received, activeParcel: { status: 'Out for delivery', etaDate: '2026-12-24', etaPhrase: 'Arrives tomorrow' } };
  assert.equal(parcelFacts(delivery, '', now).deadline, 'Was due Thursday 24 December');
  assert.equal(parcelFacts(delivery, '', new Date(2026, 11, 24).getTime()).deadline, 'Arrives today');
  const window = { ...delivery, activeParcel: { ...delivery.activeParcel, deliveryWindow: '10:00–12:00' } };
  assert.equal(parcelFacts(window, '', new Date(2026, 11, 24, 12).getTime()).deadline, 'Was due by 12:00');
  assert.equal(parcelFacts(parcel, 'Collect by: 09:30 today', received + 60 * 60_000).status, 'Collection deadline passed');
});

test('offset booking end times expire at the sender’s instant, and self mail stays out of reply and newsletter rows', () => {
  assert.equal(bookingFacts({ title: 'Your booking', body: 'Date: 2026-12-19\nTime: 17:00 to 17:40 +02:00' }).at,
    Date.UTC(2026, 11, 19, 15, 40));
  const own = { mail: { isSelf: true, group: 'reply', category: 'newsletter', canFeatureReply: true, sourceQuestion: 'Can you check?' } };
  assert.equal(mailKind(own), 'other');
  assert.equal(mailImportance(own).tier, 'second');
});

test('Agenda Now describes the next busy event and ignores explicitly free entries', () => {
  const day = '2026-12-20';
  const event = { kind: 'event', day, lastDay: day, from: 720, to: 780, title: 'Editing session', source: {} };
  const free = { ...event, from: null, to: null, source: { isBusy: false } };
  assert.equal(describeNow([free], day, 600), 'Clear all day');
  assert.equal(describeNow([free, event], day, 600), 'Clear until 12:00 · Editing session');
  assert.equal(describeNow([free, event], day, 750), 'Busy until 13:00');
  assert.equal(describeNow([free, event], day, 800), 'Clear for the rest of today');
});

test('verified booking and order references stay account-local and privacy-scoped', () => {
  for (const label of ['Booking reference', 'Order number']) {
    const original = { author: 'Shop <bookings@example.test>', publishedAt: 1, body: `${label}: BOOK123456`, mail: { account: 'home' } };
    const latest = { ...original, publishedAt: 2 };
    const hidden = { ...original, publishedAt: 3, private: true };
    const other = { ...original, publishedAt: 4, mail: { account: 'other' } };
    assert.deepEqual(latestMailUpdates([original, latest, hidden, other]), [latest, hidden, other]);
  }
});

test('an order notice joins a single tracked shipment but preserves separate shipments', () => {
  const order = { author: 'Shop <updates@example.test>', body: 'Order number: ORDER123', publishedAt: 1, mail: { account: 'home' } };
  const first = { ...order, body: 'Order number: ORDER123\nTracking number: TRACK123', publishedAt: 2 };
  const second = { ...order, body: 'Order number: ORDER123\nTracking number: TRACK456', publishedAt: 3 };
  assert.deepEqual(latestMailUpdates([order, first]), [first]);
  assert.deepEqual(latestMailUpdates([order, first, second]), [order, first, second]);
});

test('ambiguous deadlines cannot expire a booking or a personal request', () => {
  const arrival = new Date(2026, 11, 19, 9).getTime();
  const booking = { title: 'Booking', body: 'Date: 2026-12-19\nTime: 17:00 to 17:40 CST' };
  assert.ok(Number.isNaN(bookingFacts(booking).at));
  assert.equal(relativeSourceDeadline('Please reply by 12:00 today CST.', arrival), undefined);
  assert.equal(relativeSourceDeadline('Reply by 12:00 today. Collect by 17:00 tomorrow.', arrival), undefined);
  assert.equal(mailImportance({
    title: 'Re: Revised plan', body: 'Please confirm the revised plan.',
    mail: { group: 'reply', canFeatureReply: true },
  }, arrival).tier, 'first');
});

test('conflicting labelled reference numbers do not merge unrelated updates', () => {
  const one = { author: 'Shop <updates@example.test>', body: 'Order number: ORDER123', publishedAt: 1, mail: { account: 'home' } };
  const two = { ...one, body: 'Order number: ORDER123\nOrder number: ORDER456', publishedAt: 2 };
  assert.deepEqual(latestMailUpdates([one, two]), [one, two]);
});
