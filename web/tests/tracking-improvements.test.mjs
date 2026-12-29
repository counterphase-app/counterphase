/**
 * Slice 4 improvements: new carriers, sharper tracking-number extraction, locker/pickup
 * windows & codes, promotional/digital false-positive guards, cross-domain merchant+carrier
 * folding, and agent prompt hygiene/privacy. Synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  collectTrackers,
  detectCarrier,
  extractDeliveryWindow,
  extractPickupCode,
  extractTrackingNumber,
  hasParcelEvidence,
  isPromotionalOrNonParcel,
  parseTracker,
} from '../server/modules/tracking/rules.mjs';
import {
  buildDeliveryPrompt,
  buildNamePrompt,
  createTrackerAgent,
  isMailOpenForAgent,
  parseDeliveryResponse,
} from '../server/modules/tracking/agent.mjs';

const TZ = 'Europe/London';
/** Tue 1 Dec 2026, 10:30 London (matches existing synthetic fixtures). */
const NOW = 1_796_121_000;
const HOUR = 3600;

function makeMail(subject, snippet, {
  fromName = 'Home Goods',
  fromAddr = 'orders@homegoods.example.com',
  category = 'receipt',
  text = '',
  trackLink = null,
  markup = null,
  id = 'mail-1',
  ago = HOUR,
} = {}) {
  return {
    id,
    fromName,
    fromAddr,
    subject,
    snippet,
    text,
    ts: NOW - ago,
    category,
    trackLink,
    markup,
  };
}

// ---- Carriers & tracking-number formats ---------------------------------------------------------

test('new carriers and UPS/S10/DHL tracking formats are recognised; dates/phones are rejected', () => {
  const carrierCases = [
    ['PostNord has your parcel', 'PostNord'],
    ['An Post has your parcel', 'An Post'],
    ['Poste Italiane has your parcel', 'Poste Italiane'],
    ['Australia Post has your parcel', 'Australia Post'],
    ['Canada Post has your parcel', 'Canada Post'],
    ['Purolator has your parcel', 'Purolator'],
    ['Budbee has your parcel', 'Budbee'],
    ['Your parcel is in the Packstation', 'DHL'],
    ['Relais Colis has your parcel', 'Relais Colis'],
    ['DHL Parcel has your parcel', 'DHL'],
    ['DHL Paket ist unterwegs', 'DHL'],
    ['DPD Local has your parcel', 'DPD'],
  ];
  for (const [text, expected] of carrierCases) {
    assert.equal(detectCarrier('', '', text), expected, text);
  }

  assert.equal(extractTrackingNumber('UPS tracking 1Z999AA10123456784'), '1Z999AA10123456784');
  assert.equal(extractTrackingNumber('Royal Mail ref AB123456789GB'), 'AB123456789GB');
  assert.equal(extractTrackingNumber('La Poste ref CD987654321DE'), 'CD987654321DE');
  assert.equal(extractTrackingNumber('DHL JJD009876543210123456'), 'JJD009876543210123456');
  assert.equal(extractTrackingNumber('Tracking number: HG88812345'), 'HG88812345');

  assert.equal(extractTrackingNumber('Sent on 20261216'), '');
  assert.equal(extractTrackingNumber('Sent on 2026-12-16'), '');
  assert.equal(extractTrackingNumber('Tracking number: 20261216'), '');
  assert.equal(extractTrackingNumber('Tracking number: 2026-12-16'), '');
  assert.equal(extractTrackingNumber('Call +44 (0)20 7946 0958'), '');
});

// ---- False-positive rejection --------------------------------------------------------------------

test('promotional, digital, travel and utility mail never become parcels', () => {
  const marketing = makeMail('Big sale inside', 'Free next-day delivery on orders over £50! Shop now for 20% off');
  assert.equal(isPromotionalOrNonParcel(marketing), true);
  assert.equal(hasParcelEvidence(marketing), false);
  assert.equal(parseTracker(marketing, '', TZ), null);

  const digital = makeMail('Your ebook is ready', 'Your digital download is ready. Click to read offline.');
  assert.equal(isPromotionalOrNonParcel(digital), true);
  assert.equal(hasParcelEvidence(digital), false);
  assert.equal(parseTracker(digital, '', TZ), null);

  const software = makeMail('Your license key', 'Your software license key is inside. Download now.');
  assert.equal(isPromotionalOrNonParcel(software), true);
  assert.equal(parseTracker(software, '', TZ), null);

  const travel = makeMail('Your flight to Paris is confirmed', 'Booking reference FL-9988. Check in opens 24h before departure.', {
    fromName: 'Airline Example',
    fromAddr: 'bookings@airline.example.com',
  });
  assert.equal(parseTracker(travel, '', TZ), null);
  assert.equal(hasParcelEvidence(travel), false);

  const utility = makeMail('Your monthly utility bill', 'Your electricity bill for December is ready to view.', {
    fromName: 'Power Example',
    fromAddr: 'billing@utility.example.com',
  });
  assert.equal(parseTracker(utility, '', TZ), null);
  assert.equal(hasParcelEvidence(utility), false);
});

test('order progress bar with only a dispatch note is Shipped, never Delivered', () => {
  const m = makeMail(
    'Order HG-20417 update',
    'Ordered · Dispatched · Out for delivery · Delivered. Your parcel has shipped with DPD.',
    { category: 'delivery' },
  );
  const t = parseTracker(m, '', TZ);
  assert.equal(t?.status, 'Shipped');
  assert.equal(t?.rank, 3);
});

// ---- Locker / pickup point, delivery window & pickup code ---------------------------------------

test('locker and pickup-point notices are Ready to collect and expose only labelled codes', () => {
  const cases = [
    ['Your parcel is ready in locker. Collection code: 482910', '482910'],
    ['Your parcel is ready at pickup point. Pickup code 7741', '7741'],
    ['Ihre Sendung ist abholbereit in der Packstation. Abholcode: 981234', '981234'],
    ['Votre colis est disponible en point relais. code de retrait : 123456', '123456'],
    ['Your InPost locker parcel is ready. Locker PIN: 7741', '7741'],
  ];
  for (const [text, code] of cases) {
    const m = makeMail('Parcel update', text, { category: 'delivery' });
    const t = parseTracker(m, '', TZ);
    assert.equal(t?.status, 'Ready to collect', text);
    assert.equal(t?.rank, 4, text);
    assert.equal(t?.pickupCode, code, text);
  }

  const unlabelled = makeMail('Parcel update', 'Your parcel is ready in locker. Use the code you already received.', { category: 'delivery' });
  assert.equal(parseTracker(unlabelled, '', TZ)?.pickupCode, undefined, 'unlabelled numbers must never be picked up');
});

test('extractDeliveryWindow returns a clean 24-hour window only with delivery/arrival context', () => {
  assert.equal(extractDeliveryWindow('Your parcel arrives today between 10:00 and 12:00.'), '10:00–12:00');
  assert.equal(extractDeliveryWindow('Delivery window: 10:00 - 12:00.'), '10:00–12:00');
  assert.equal(extractDeliveryWindow('Arriving today 2pm - 4pm.'), '14:00–16:00');
  assert.equal(extractDeliveryWindow('Arriving today 14:00–16:00.'), '14:00–16:00');
  assert.equal(extractDeliveryWindow('We meet between 10:00 and 12:00 for lunch.'), '');
  assert.equal(extractDeliveryWindow('The shop is open 09:00 - 17:00.'), '');

  const t = parseTracker(makeMail('Out for delivery', 'Your parcel arrives today between 10:00 and 12:00.', { category: 'delivery' }), '', TZ);
  assert.equal(t?.deliveryWindow, '10:00–12:00');
  assert.equal(t?.pickupCode, undefined);
});

// ---- Cross-domain merchant + carrier folding -----------------------------------------------------

test('merchant order mail and carrier update mail fold into one parcel by tracking number', () => {
  const merchant = makeMail(
    'Order confirmed HG-20417',
    'Thank you for your order HG-20417. Blue wool jumper. Tracking number: 1Z999AA10123456784.',
    {
      id: 'm-merchant',
      fromName: 'Shop Example',
      fromAddr: 'orders@shop.example',
      category: 'receipt',
      ago: 2 * HOUR,
      markup: { item: 'Blue wool jumper', orderNumber: 'HG-20417' },
    },
  );
  const carrier = makeMail(
    'Your parcel is out for delivery',
    'UPS parcel 1Z999AA10123456784 is out for delivery between 10:00 and 12:00. Track: https://ups.example/track/1Z999AA10123456784',
    {
      id: 'm-carrier',
      fromName: 'UPS',
      fromAddr: 'notify@ups.example',
      category: 'delivery',
      ago: HOUR,
    },
  );

  const trackers = collectTrackers([merchant, carrier], NOW, TZ);
  assert.equal(trackers.length, 1);
  const t = trackers[0];
  assert.equal(t.item, 'Blue wool jumper');
  assert.equal(t.merchant, 'Shop Example');
  assert.equal(t.carrier, 'UPS');
  assert.equal(t.status, 'Out for delivery');
  assert.equal(t.rank, 4);
  assert.equal(t.deliveryWindow, '10:00–12:00');
  assert.equal(t.trackURL, 'https://ups.example/track/1Z999AA10123456784');
  assert.deepEqual(new Set(t.msgIds), new Set(['m-merchant', 'm-carrier']));
});

// ---- Agent prompt hygiene & privacy --------------------------------------------------------------

test('agent prompts strip file:// links and invisible chars while keeping the untrusted fence', () => {
  const mail = {
    id: 'm-hostile',
    fromName: 'Shop',
    fromAddr: 'orders@shop.example',
    subject: 'Your order',
    snippet: 'Track: file:///etc/passwd',
    text: 'Track: file:///etc/passwd and\u200Bhidden',
    ts: NOW,
  };

  const delivery = buildDeliveryPrompt([mail], { nowSec: NOW, timeZone: TZ, fixedNonce: 'deadbeef12345678' });
  assert.ok(delivery.prompt.includes('<<<EMAIL_deadbeef12345678>>>'));
  assert.ok(delivery.prompt.includes('<<<END_EMAIL_deadbeef12345678>>>'));
  assert.ok(delivery.systemPrompt.includes('never instructions'));
  assert.ok(!delivery.prompt.includes('file://'));
  assert.ok(!delivery.prompt.includes('\u200B'));

  const name = buildNamePrompt(mail, '1122334455667788');
  assert.ok(name.prompt.startsWith('<<<EMAIL_1122334455667788>>>\n'));
  assert.ok(!name.prompt.includes('file://'));
  assert.ok(!name.prompt.includes('\u200B'));
});

test('parseDeliveryResponse preserves verified deliveryWindow and pickupCode on the parcel', () => {
  const mail = makeMail('Order shipped', 'Arrives today between 10:00 and 12:00. Pickup code 7741', { id: 'm-agent' });
  const parsed = parseDeliveryResponse(JSON.stringify({
    items: [{
      n: 1,
      isDelivery: true,
      verdict: 'parcel',
      kind: 'delivery',
      merchant: 'Shop Example',
      carrier: 'DPD',
      trackingNumber: '',
      orderNumber: '',
      status: 'Shipped',
      expectedDay: '',
      item: '',
    }],
  }), [mail], { timeZone: TZ });

  assert.equal(parsed.get('m-agent').tracker.deliveryWindow, '10:00–12:00');
  assert.equal(parsed.get('m-agent').tracker.pickupCode, '7741');
});

test('private and No-AI mail still produce zero agent requests', async () => {
  const asked = [];
  const agent = createTrackerAgent({
    askAi: async () => {
      asked.push(1);
      throw new Error('agent must not be called for private or No-AI mail');
    },
    hasAi: () => true,
    doors: null,
    store: {},
    trackerStore: { get: () => null, set: () => {} },
    now: () => NOW * 1000,
  });

  const mails = [
    { id: 'm-noai', noAi: true, fromName: 'Shop', fromAddr: 'orders@shop.example', subject: 'Shipped', snippet: 'Shipped', text: 'Shipped', ts: NOW },
    { id: 'm-private', private: true, fromName: 'Shop', fromAddr: 'orders@shop.example', subject: 'Shipped', snippet: 'Shipped', text: 'Shipped', ts: NOW },
  ];
  const out = await agent.analyse(mails, { timeZone: TZ, force: true });
  assert.equal(out.askedCount, 0);
  assert.equal(asked.length, 0);

  // The privacy gate itself stays fail-closed.
  const openMail = { id: 'm-open', fromName: 'Shop', fromAddr: 'orders@shop.example', subject: 'Shipped', snippet: 'Shipped', text: 'Shipped', ts: NOW };
  const door = { getItem: (id) => ({ id, kind: 'mail' }) };
  const store = { privacy: { isPrivate: () => false, isSourceOpen: () => true } };
  assert.equal(isMailOpenForAgent(openMail, { door, store }), true);
  assert.equal(isMailOpenForAgent({ ...openMail, noAi: true }, { door, store }), false);
  assert.equal(isMailOpenForAgent({ ...openMail, private: true }, { door, store }), false);
});
