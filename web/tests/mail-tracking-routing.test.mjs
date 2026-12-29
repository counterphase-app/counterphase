/**
 * Decision 6: Orders, bookings, confirmations and receipts leave Mail Priority for Tracking
 * (Today, On the way, Bookings, Receipts, Returns, Delivered), while Mail keeps Just in, fresh Code
 * line, Due today line and Orders and receipts footer row. Synthetic data and fake model answers only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { openDoors } from '../server/door.mjs';
import { LEAN_SORT_PROMPT, readSorting, SORT_PROMPT } from '../server/modules/mail/sort-prompt.mjs';
import { parseDeliveryResponse } from '../server/modules/tracking/agent.mjs';
import { buildTrackingView, checkedItemName, collectTrackers, parseTracker } from '../server/modules/tracking/rules.mjs';
import { buildTrackingModel, trackingLabelOf, trackingTodayCount } from '../src/places/mail/trackingRoute.js';
import { recentArrivals, renderDueToday } from '../src/places/mail/justIn.js';
import { accountMenu } from '../src/places/mail/actions.js';
import { renderMailPage } from '../src/places/mail/page.js';
import { boardParts } from '../src/places/brief/views.js';
import { renderTrackingDot, renderTrackingPanel } from '../src/places/tracking/views.js';
import { renderRouteHeader } from '../src/design/production.js';
import { renderPanel } from '../src/panel/views.js';
import { createStore } from '../src/state/store.js';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

function makeMailItem(id, more = {}) {
  const now = more.now ?? Date.now();
  return {
    id,
    kind: 'mail',
    status: 'active',
    pinned: false,
    read: false,
    title: `Subject ${id}`,
    gist: `Gist ${id}`,
    body: `Body of ${id}`,
    author: `Sender ${id} <${id}@example.org>`,
    sourceLabel: 'Home',
    avatarInitials: 'SE',
    avatarTone: 'mail',
    timestampLabel: '12:00',
    publishedAt: now - 30 * MIN,
    sortOrder: 1,
    ...more,
    mail: {
      account: 'mail:home',
      conversation: `conv-${id}`,
      box: 'inbox',
      group: 'good',
      lane: 'recent',
      sortState: 'model',
      ...more.mail,
    },
  };
}

function makeAdapter(items, { tracking = null, accounts = [{ source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' }] } = {}) {
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false },
    items,
    mail: { list: accounts, accounts: accounts.length },
    ...(tracking ? { tracking } : {}),
    chosen: { modules: [{ id: 'mail', on: true }] },
  });
  return {
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }),
    load, sync: load, saveItems: async () => {}, reset: load,
  };
}

test('sorting prompt documents kind values and reply-wins rule; parser accepts all five values, missing kind and sloppy kind', () => {
  assert.match(SORT_PROMPT, /- kind:.*"order".*"booking".*"receipt".*"confirmation".*"none"/);
  assert.match(SORT_PROMPT, /ONLY for automated transactional records from a company or service/i);
  assert.match(SORT_PROMPT, /always "none" for personal mail/i);
  assert.match(SORT_PROMPT, /needs a reply or an action/i);
  assert.match(LEAN_SORT_PROMPT, /- kind:.*"order".*"booking".*"receipt".*"confirmation".*"none"/);

  const sent = [
    { from: 'Shop <orders@shop.example>', title: 'Order dispatched', at: T0, text: 'Your order is on the way.' },
    { from: 'Pool <info@pool.example>', title: 'Swimming lane', at: T0, text: 'Booked for tomorrow 17:00.' },
    { from: 'Paper Tide <billing@papertide.example>', title: 'Your receipt', at: T0, text: 'Total paid £18.00.' },
    { from: 'Ferries <book@ferries.example>', title: 'Ferry confirmation', at: T0, text: 'Booking confirmed.' },
    { from: 'Friend <ina@friends.example>', title: 'Walk on Sunday', at: T0, text: 'Fancy a walk?' },
    { from: 'Legacy <old@example.org>', title: 'No kind field', at: T0, text: 'Ordinary mail without kind.' },
    { from: 'Sloppy <sloppy@example.org>', title: 'Unknown kind', at: T0, text: 'Ordinary mail with bogus kind.' },
    { from: 'Clinic <desk@clinic.example>', title: 'Please confirm your check-up', at: T0, text: 'Reply to confirm Thursday.' },
    { from: 'Desk <desk@example.org>', title: 'Null kind field', at: T0, text: 'Ordinary mail.' },
  ];

  const parsed = readSorting(JSON.stringify({
    items: [
      { n: 1, lane: 'held', group: 'rest', category: 'delivery', kind: 'order', line: 'Order dispatched.' },
      { n: 2, lane: 'held', group: 'rest', category: 'notification', kind: 'booking', line: 'Swimming lane booked.' },
      { n: 3, lane: 'held', group: 'rest', category: 'receipt', kind: 'receipt', line: 'Receipt for £18.00.' },
      { n: 4, lane: 'held', group: 'rest', category: 'notification', kind: 'confirmation', line: 'Ferry booking confirmed.' },
      { n: 5, lane: 'recent', group: 'good', kind: 'none', line: 'Ina suggests a walk.' },
      { n: 6, lane: 'recent', group: 'good', line: 'No kind returned.' },
      { n: 7, lane: 'recent', group: 'good', kind: 'bogus-value', line: 'Sloppy kind still parses.' },
      { n: 8, lane: 'matters', group: 'reply', kind: 'booking', ask: 'Confirm check-up', line: 'Clinic asks to confirm Thursday.' },
      { n: 9, lane: 'recent', group: 'good', kind: null, line: 'A null kind is accepted.' },
    ],
  }), sent);

  assert.equal(parsed[0]?.kind, 'order');
  assert.equal(parsed[1]?.kind, 'booking');
  assert.equal(parsed[2]?.kind, 'receipt');
  assert.equal(parsed[3]?.kind, 'confirmation');
  assert.equal(parsed[4]?.kind, 'none');
  assert.equal(parsed[5]?.kind, undefined, 'missing kind is accepted and treated as none');
  assert.equal(parsed[6]?.kind, undefined, 'sloppy kind does not fail the batch');
  assert.equal(parsed[7]?.lane, 'matters');
  assert.equal(parsed[7]?.kind, 'booking');
  assert.equal(parsed[8]?.kind, undefined, 'a null kind does not fail the batch');
});

test('server sorting propagates model kind without re-sorting prior mail, and never sends private mail or sign-in codes', async (t) => {
  const CODE = '739412';
  const asked = [];
  const fakeAi = {
    id: 'ai',
    start: async () => ({
      askAs: async (job, request) => {
        asked.push(request);
        const { mails } = JSON.parse(request.prompt);
        return {
          by: 'FakeSorter',
          text: JSON.stringify({
            items: mails.map(({ n, subject }) => {
              if (/Parcel shipped/i.test(subject)) return { n, lane: 'held', group: 'rest', category: 'delivery', kind: 'order', line: 'Your parcel shipped.' };
              if (/Pool booking/i.test(subject)) return { n, lane: 'held', group: 'rest', category: 'notification', kind: 'booking', line: 'Pool lane booked.' };
              if (/Coffee receipt/i.test(subject)) return { n, lane: 'held', group: 'rest', category: 'receipt', kind: 'receipt', line: 'Paid £12.00.' };
              if (/Hotel confirmation/i.test(subject)) return { n, lane: 'held', group: 'rest', category: 'notification', kind: 'confirmation', line: 'Hotel confirmed.' };
              if (/Confirm dental/i.test(subject)) return { n, lane: 'matters', group: 'reply', kind: 'booking', ask: 'Confirm appointment', line: 'Clinic asks you to confirm.' };
              return { n, lane: 'recent', group: 'good', kind: 'none', line: `About ${subject}.` };
            }),
          }),
        };
      },
    }),
  };

  const rawMsg = (uid, subject, body, from = 'Sender <s@example.org>') => ({
    uid,
    at: imapTime(T0 - uid * MIN),
    raw: message({ From: from, To: USER, Subject: subject, 'Message-ID': `<m${uid}@example.org>` }, body),
  });

  const messages = [
    rawMsg(1, 'Parcel shipped', 'Your order #8821 left the warehouse.'),
    rawMsg(2, 'Pool booking', 'Swimming lane confirmed for tomorrow.'),
    rawMsg(3, 'Coffee receipt', 'Total paid: £12.00.'),
    rawMsg(4, 'Hotel confirmation', 'Your hotel room is confirmed.'),
    rawMsg(5, 'Confirm dental appointment', 'Please confirm your appointment for Thursday?'),
    rawMsg(6, 'Private clinic note', 'Confidential booking details.'),
    rawMsg(7, 'Your Harbour code', `Your verification code is ${CODE}. It expires in 15 minutes.`, 'Harbour <no-reply@harbour.example>'),
  ];

  const imap = await startImap(t, { messages });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [fakeAi], sorting: { tickMs: 20, settleMs: 5 } });
  const { accounts: [account] } = await app.call('accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  await until(() => app.items().length === messages.length, 'messages');

  // Mark private BEFORE opening the account to the agent so it is never sent.
  const priv = app.items().find((i) => i.title === 'Private clinic note');
  await app.choose('private', { id: priv.id, private: true });
  await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().find((i) => i.title === 'Pool booking')?.mail?.kind === 'booking', 'sorted with kind');

  const allSent = JSON.stringify(asked);
  assert.doesNotMatch(allSent, /Private clinic note|Confidential booking/, 'private mail never appears in a model request');
  assert.doesNotMatch(allSent, new RegExp(CODE), 'sign-in code never appears in a model request');

  const personItems = app.decorateFor(openDoors(app.store).person);
  const storage = memoryStorage();
  const browserStore = createStore(makeAdapter(personItems, { accounts: [{ source: account.id, ai: 'agent' }] }), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await browserStore.init();
  const byTitle = (title) => browserStore.getState().items.find((i) => i.title === title);
  assert.equal(byTitle('Parcel shipped').mail.kind, 'order');
  assert.equal(byTitle('Pool booking').mail.kind, 'booking');
  assert.equal(byTitle('Coffee receipt').mail.kind, 'receipt');
  assert.equal(byTitle('Hotel confirmation').mail.kind, 'confirmation');
  assert.equal(byTitle('Confirm dental appointment').mail.kind, 'booking');
  assert.equal(byTitle('Confirm dental appointment').mail.lane, 'matters');
  assert.equal(byTitle('Private clinic note').mail.kind, undefined);
});

test('Decision 6 routes orders, bookings, confirmations and receipts to Tracking while keeping reply-needed mail, codes, search, Newest and reader open intact', async () => {
  const now = Date.now();
  const tomorrow = new Date(now + DAY);
  const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  const yesterday = new Date(now - DAY);
  const yesterdayIso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

  const items = [
    // Needs a reply — stays in Mail Priority
    makeMailItem('m-reply', {
      now,
      author: 'Vera Solberg <vera@office.example>',
      title: 'Agenda for Thursday',
      body: 'Could you confirm whether the order suits you?',
      publishedAt: now - 40 * MIN,
      mail: { group: 'reply', lane: 'matters', canFeatureReply: true, sourceQuestion: 'Could you confirm whether the order suits you?', ask: 'Confirm order' },
    }),
    // Reply-needed booking — MUST stay in Mail Priority even though kind === 'booking'!
    makeMailItem('m-confirm-booking', {
      now,
      author: 'Greenway Dental <desk@dental.example>',
      title: 'Please confirm your check-up',
      body: 'Please confirm your appointment for Thursday at 10:00.',
      publishedAt: now - 35 * MIN,
      mail: { group: 'reply', lane: 'matters', kind: 'booking', canFeatureReply: true, ask: 'Confirm check-up' },
    }),
    // Security notice — MUST stay in Mail Priority (not a record)
    makeMailItem('m-security', {
      now,
      author: 'Account Security <no-reply@cloud.example>',
      title: 'New sign-in to your account',
      body: 'A new sign-in from macOS was detected.',
      publishedAt: now - 25 * MIN,
      mail: { group: 'good', lane: 'recent', category: 'notification', kind: 'none' },
    }),
    // Fresh sign-in code — stays in Codes strip, NEVER in Tracking
    makeMailItem('m-code', {
      now,
      author: 'Harbour Bank <alerts@harbour.example>',
      title: 'Your sign-in code',
      publishedAt: now - 3 * MIN,
      mail: { signInCode: '418 207', group: 'rest', lane: 'held', arrivedAt: now - 3 * MIN },
    }),
    // Order (parcel card in Today with pickup code)
    makeMailItem('m-collect', {
      now,
      author: 'First Post <parcel@firstpost.example>',
      title: 'Parcel ready to collect',
      body: 'Pickup address: Corner Photo, 12 Mill Lane\nCollection code: 4471',
      publishedAt: now - 20 * MIN,
      mail: { group: 'rest', lane: 'held', category: 'delivery', kind: 'order', arrivedAt: now - 20 * MIN },
    }),
    // Order (model kind === 'order', no server parcel card -> On the way)
    makeMailItem('m-order', {
      now,
      author: 'Paper Tide <orders@papertide.example>',
      title: 'Two notebooks dispatched',
      body: 'Your order is on the way.',
      publishedAt: now - 50 * MIN,
      mail: { group: 'rest', lane: 'held', kind: 'order' },
    }),
    // Booking (tomorrow -> Bookings)
    makeMailItem('m-booking', {
      now,
      author: 'East Pool <bookings@eastpool.example>',
      title: 'Booking confirmation',
      body: `Service: Swimming lane, East Pool\nDate: ${tomorrowIso}\nTime: 17:00\nTotal: €24.00`,
      publishedAt: now - 60 * MIN,
      mail: { group: 'rest', lane: 'held', kind: 'booking', arrivedAt: now - 60 * MIN },
    }),
    // Confirmation (booking-like -> Bookings)
    makeMailItem('m-confirmation', {
      now,
      author: 'Selby Ferries <book@ferries.example>',
      title: 'Ferry ticket confirmation',
      body: 'Your return ticket to Marle is confirmed.',
      publishedAt: now - 70 * MIN,
      mail: { group: 'rest', lane: 'held', kind: 'confirmation' },
    }),
    // Past booking — should NOT appear in Tracking · Bookings
    makeMailItem('m-past-booking', {
      now,
      author: 'Old Gym <book@gym.example>',
      title: 'Past booking confirmation',
      body: `Service: Yoga\nDate: ${yesterdayIso}\nTime: 09:00`,
      publishedAt: now - 2 * DAY,
      mail: { group: 'rest', lane: 'held', kind: 'booking' },
    }),
    // Private mail with no local booking/receipt/parcel signal — MUST stay in Mail list
    makeMailItem('m-private-plain', {
      now,
      private: true,
      author: 'Doctor <office@clinic.example>',
      title: 'Follow-up notes',
      body: 'Summary from our visit.',
      publishedAt: now - 45 * MIN,
      mail: { group: 'good', lane: 'recent' },
    }),
    // 28 receipts so we also test 25-at-a-time pagination in Receipts!
    ...Array.from({ length: 28 }, (_, i) => makeMailItem(`m-receipt-${i}`, {
      now,
      author: `Shop ${i} <billing@shop${i}.example>`,
      title: `Receipt #${1000 + i}`,
      body: `Total paid: £${10 + i}.00`,
      publishedAt: now - (80 + i * 5) * MIN,
      mail: { group: 'rest', lane: 'held', category: 'receipt', kind: 'receipt' },
    })),
  ];

  const tracking = {
    cards: [
      {
        id: 'card-collect',
        group: 'arriving',
        briefDay: 'collect',
        title: 'Parcel to collect',
        subtitle: 'First Post',
        etaPhrase: 'Ready to collect',
        delivered: false,
        late: false,
        tracker: { msgId: 'm-collect', sourceId: 'mail:home', carrier: 'First Post', status: 'Ready to collect', pickupCode: '4471', ts: Math.floor((now - 20 * MIN) / 1000) },
      },
      {
        id: 'card-delivered',
        group: 'delivered',
        title: 'Garden shears',
        subtitle: 'Royal Mail',
        delivered: true,
        tracker: { msgId: 'm-delivered-old', sourceId: 'mail:home', carrier: 'Royal Mail', status: 'Delivered', ts: Math.floor((now - 5 * HOUR) / 1000) },
      },
    ],
    groups: [
      { group: 'arriving', cards: [{ id: 'card-collect' }] },
      { group: 'delivered', cards: [{ id: 'card-delivered' }] },
    ],
    counts: { arriving: 1, onTheWay: 0, delivered: 1, returns: 0 },
  };

  const storage = memoryStorage();
  const store = createStore(makeAdapter(items, { tracking }), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');

  const state = store.getState();
  const model = buildTrackingModel(state, now);

  // 1. Routing accuracy: passive parcel to collect is in Today; Thursday's dental check-up is in Bookings (NOT Today)
  assert.equal(model.today.length, 1);
  assert.equal(model.today[0].title, 'Parcel to collect');
  assert.equal(model.today[0].pickupCode, '4471');
  assert.equal(model.onTheWay.length, 1);
  assert.equal(model.onTheWay[0].mailId, 'm-order');
  assert.ok(model.bookings.some((b) => b.mailId === 'm-confirm-booking'), 'Thursday dental confirmation belongs in Bookings, not Today');
  assert.ok(model.bookings.some((b) => b.mailId === 'm-booking'));
  assert.ok(model.bookings.some((b) => b.mailId === 'm-confirmation'));
  assert.ok(!model.bookings.some((b) => b.mailId === 'm-past-booking'), 'past booking omitted from Bookings');
  assert.equal(model.receipts.length, 28);
  assert.equal(model.delivered.length, 1);

  // 2. Mail Priority excludes routed Tracking mails, keeps reply-needed booking, security notice, private mail
  const visibleIds = new Set(state.visibleItems.map(({ id }) => id));
  assert.ok(visibleIds.has('m-reply'), 'normal reply stays');
  assert.ok(visibleIds.has('m-confirm-booking'), 'reply-needed booking stays in Mail Priority');
  assert.ok(visibleIds.has('m-security'), 'security notice stays in Mail Priority');
  assert.ok(visibleIds.has('m-private-plain'), 'unclassified private mail stays in Mail Priority');
  assert.ok(!visibleIds.has('m-collect'), 'tracked parcel leaves Priority');
  assert.ok(!visibleIds.has('m-order'), 'order leaves Priority');
  assert.ok(!visibleIds.has('m-booking'), 'booking leaves Priority');
  assert.ok(!visibleIds.has('m-confirmation'), 'confirmation leaves Priority');
  assert.ok(!visibleIds.has('m-receipt-0'), 'receipt leaves Priority');

  // 3. Mail Priority top strips (Just in, Code, Due today) and foot row (Orders and receipts)
  const pageHtml = renderMailPage(state, true);
  assert.match(pageHtml, /class="ji"/);
  assert.match(pageHtml, /class="cs code-row"/);
  assert.match(pageHtml, /class="tb"[\s\S]*Due today · 1[\s\S]*Parcel to collect/);
  assert.match(pageHtml, /class="fold tr"[\s\S]*Orders and receipts[\s\S]*Tracking/);
  assert.match(renderDueToday(state, now), /Due today · 1/);

  // 4. Header panel dot shows when Today > 0 and panel is hidden; clears when panel is open
  assert.equal(trackingTodayCount(state, now), 1);
  assert.match(renderRouteHeader(state), /panel-toggle[^>]*>[\s\S]*class="dot"/);
  assert.match(renderTrackingDot(state, true), /<i aria-hidden="true">1<\/i>/);

  // 5. Tracking panel renders groups in order, pickup code + Copy, folded Receipts (25 at a time), foot note
  store.openPanel('tracking');
  const openState = store.getState();
  assert.doesNotMatch(renderRouteHeader(openState), /panel-toggle on[^>]*>[\s\S]*class="dot"/);
  const panelShell = renderPanel(openState);
  assert.match(panelShell, /pn-tracking/);
  const panelHtml = renderTrackingPanel(openState);
  const groupOrder = [...panelHtml.matchAll(/data-tracking-group="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(groupOrder, ['today', 'onTheWay', 'bookings', 'receipts', 'delivered']);
  assert.match(panelHtml, /class="pc1"[\s\S]*4471[\s\S]*tracking-copy-code/);
  assert.match(panelHtml, /Receipts[\s\S]*28 this month[\s\S]*Show/);
  assert.doesNotMatch(panelHtml, /Receipt #1000/, 'Receipts start folded');
  assert.match(panelHtml, /Found in your mail\. Each line opens its mail\. Changes here never touch your mailbox\./);

  // Expand Receipts -> shows 25 at a time + "Show 3 more"
  store.trackingToggleReceipts(true);
  const expandedReceipts = renderTrackingPanel(store.getState());
  assert.equal((expandedReceipts.match(/data-tracking-kind="receipt"/g) || []).length, 25);
  assert.match(expandedReceipts, /Show 3 more/);
  store.trackingMoreReceipts();
  const allReceipts = renderTrackingPanel(store.getState());
  assert.equal((allReceipts.match(/data-tracking-kind="receipt"/g) || []).length, 28);

  // 6. Every line in Tracking opens its mail in the reader (booking, receipt, parcel)
  assert.equal(await store.trackingOpenMail('m-booking'), true);
  assert.equal(store.getState().selectedItem?.id, 'm-booking');
  assert.equal(await store.trackingOpenMail('m-receipt-0'), true);
  assert.equal(store.getState().selectedItem?.id, 'm-receipt-0');
  assert.equal(await store.trackingOpenMail('card-collect'), true);
  assert.equal(store.getState().selectedItem?.id, 'm-collect');

  // 7. Just in labels routed items with Tracking group
  assert.equal(trackingLabelOf(store.getState(), items.find((i) => i.id === 'm-collect'), now), 'Tracking · Today');
  assert.equal(trackingLabelOf(store.getState(), items.find((i) => i.id === 'm-booking'), now), 'Tracking · Bookings');
  assert.equal(trackingLabelOf(store.getState(), items.find((i) => i.id === 'm-receipt-0'), now), 'Tracking · Receipts');
  const arrivals = recentArrivals(store.getState(), now);
  assert.equal(arrivals.find((a) => a.item.id === 'm-collect')?.where, 'Tracking · Today');
  assert.equal(arrivals.find((a) => a.item.id === 'm-booking')?.where, 'Tracking · Bookings');

  // 8. Nothing disappears from Search or Newest view!
  store.setQuery('Receipt #1000');
  assert.ok(store.getState().visibleItems.some((i) => i.id === 'm-receipt-0'), 'receipt is still found by search');
  store.setQuery('Swimming lane');
  assert.ok(store.getState().visibleItems.some((i) => i.id === 'm-booking'), 'booking is still found by search');
  store.setQuery('');
  store.setInboxLook('newest');
  const newestIds = new Set(store.getState().visibleItems.map(({ id }) => id));
  assert.ok(newestIds.has('m-booking'), 'booking appears in Newest view');
  assert.ok(newestIds.has('m-receipt-0'), 'receipt appears in Newest view');
  assert.ok(newestIds.has('m-collect'), 'parcel appears in Newest view');
});

test('Fault 2: action-needed mail stays in Priority AND appears in Tracking Today; repeated records group into one row with count', async () => {
  const now = Date.now();
  const places = ['Aster Library', 'Moss Lane', 'Foxmere Hall', 'Juniper Bridge', 'Willow Park', 'Cedar Steps', 'Bramble Studio', 'Kingfisher Wharf', 'Wren House', 'Otter Lane', 'Larch Theatre', 'Rowan Garden', 'Silver Birch Square', 'Fernhill', 'Orchard Road', 'Hawthorn Mill'];
  const items = [
    // 16x "Parcel needs a delivery choice - <place>" from Nook Parcels
    ...places.map((place, idx) => makeMailItem(`nook-${idx}`, {
      now,
      author: 'Nook Parcels <delivery@example.org>',
      title: `Parcel needs a delivery choice - ${place}`,
      body: `Hello Ada,\n\nThe parcel did not fit in the box. Please pick a new delivery date in three days or it goes back. This concerns ${place}.`,
      publishedAt: now - (idx + 1) * MIN,
      mail: { group: 'reply', lane: 'matters', kind: 'order', isAutomatedOrBulk: true, ask: 'Pick delivery date' },
    })),
    // "Out for delivery today: oak worktop" — someone must be home to sign for it
    makeMailItem('oak-worktop', {
      now,
      author: 'Oakline Timber <deliveries@oakline.example.com>',
      title: 'Out for delivery today: oak worktop',
      body: 'Your oak worktop is out for delivery today between 14:00 and 18:00. Someone must be home to sign for it.',
      publishedAt: now - 20 * MIN,
      mail: { group: 'reply', lane: 'matters', kind: 'order', isAutomatedOrBulk: true, ask: 'Be home to sign' },
    }),
    // Collect by a date — must stay in Priority AND appear in Tracking Today
    makeMailItem('collect-by', {
      now,
      author: 'Corner Post <parcel@cornerpost.example>',
      title: 'Parcel awaiting collection',
      body: 'Please collect your parcel by Friday or it goes back to sender.',
      publishedAt: now - 25 * MIN,
      mail: { group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
    // Unpaid invoice due — stays in Priority AND appears in Tracking Today
    makeMailItem('bill-due', {
      now,
      author: 'Atelier Print <billing@atelier.example>',
      title: 'Invoice #9012 payment overdue',
      body: 'Your invoice payment is due by Friday. Total £48.00.',
      publishedAt: now - 30 * MIN,
      mail: { group: 'rest', lane: 'held', category: 'receipt', kind: 'receipt', isAutomatedOrBulk: true },
    }),
    // Unsure confirmation with no booking/order cues — must stay in Priority
    makeMailItem('unsure-confirm', {
      now,
      author: 'Civic Club <hello@civic.example>',
      title: 'Confirmation of your note',
      body: 'Thanks for writing to us about the garden bench.',
      publishedAt: now - 35 * MIN,
      mail: { group: 'good', lane: 'recent', kind: 'confirmation' },
    }),
    // Passive dispatched parcel — needs nothing -> leaves Priority for Tracking On the way
    makeMailItem('passive-parcel', {
      now,
      author: 'Nook Parcels <delivery@example.org>',
      title: 'Your parcel is on its way',
      body: 'Tracking number 7741 2290 5531. Expected delivery tomorrow between 9 and 1. No action needed.',
      publishedAt: now - 40 * MIN,
      mail: { group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
  ];

  const storage = memoryStorage();
  const store = createStore(makeAdapter(items), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');

  const state = store.getState();
  const model = buildTrackingModel(state, now);

  // Action-needed items are NOT routed out of Priority
  assert.ok(!model.routedIds.has('nook-0'), 'delivery choice stays in Priority');
  assert.ok(!model.routedIds.has('oak-worktop'), 'out for delivery requiring someone home stays in Priority');
  assert.ok(!model.routedIds.has('collect-by'), 'collect-by-date parcel stays in Priority');
  assert.ok(!model.routedIds.has('bill-due'), 'unpaid due invoice stays in Priority');
  assert.ok(!model.routedIds.has('unsure-confirm'), 'unsure confirmation stays in Priority');
  // Passive parcel leaves Priority for Tracking
  assert.ok(model.routedIds.has('passive-parcel'), 'passive parcel with no action needed leaves Priority');

  // Action-needed items ALSO appear in Tracking under Today (and 16x Nook Parcels collapses to 1 grouped entry)
  const todayMailIds = new Set(model.today.map((e) => e.mailId));
  assert.ok(todayMailIds.has('nook-0'), 'delivery choice appears in Tracking Today');
  assert.equal(model.today.filter((e) => e.title.includes('Parcel needs a delivery choice')).length, 1, '16x delivery choices collapse to 1 Today entry');
  assert.ok(todayMailIds.has('oak-worktop'), 'oak worktop appears in Tracking Today (not On the way)');
  assert.ok(todayMailIds.has('collect-by'), 'collect-by parcel appears in Tracking Today');
  assert.ok(todayMailIds.has('bill-due'), 'overdue bill appears in Tracking Today');
  assert.ok(model.onTheWay.some((e) => e.mailId === 'passive-parcel'), 'passive parcel appears in Tracking On the way');

  // In Mail Priority, 16x Nook Parcels collapses into ONE row with count 16, and pendingArrivals stays 0
  const nookRows = state.visibleItems.filter((i) => i.id.startsWith('nook-'));
  assert.equal(nookRows.length, 1, '16 near-identical Nook Parcels rows collapse into 1 row in Priority');
  assert.equal(nookRows[0].mail.repeatCount, 16, 'collapsed row carries count 16');
  assert.ok(state.visibleItems.some((i) => i.id === 'oak-worktop'), 'oak worktop is visible in Priority');
  assert.equal(state.mail.inboxReview.pendingArrivals, 0, 'collapsed duplicates do not create phantom pending arrivals');

  const html = renderMailPage(state, true);
  assert.match(html, /Nook Parcels[\s\S]*class="mail-count"[^>]*>16/, 'count badge 16 renders on grouped row');
  assert.match(html, /Out for delivery today: oak worktop/, 'oak worktop row renders in Priority');

  // Search still finds any of the 16 individual Nook Parcels mails (e.g. Hawthorn Mill)
  store.setQuery('Hawthorn Mill');
  assert.ok(store.getState().visibleItems.some((i) => i.id === 'nook-15'), 'collapsed duplicate is still found by search');
});

test('Fault 4: account security notice ("New sign-in...") stays in Worth knowing above Lower priority even with 20 other updates or held lane', async () => {
  const now = Date.now();
  const items = [
    // 20 personal updates in Worth knowing (more than KNOWING_CAP = 12)
    ...Array.from({ length: 20 }, (_, i) => makeMailItem(`walk-${i}`, {
      now,
      author: `Ewan Slate <ewan@example.org>`,
      title: `A photo from our walk - Place ${i}`,
      body: 'The rowan trees have turned red.',
      publishedAt: now - (i + 1) * MIN,
      mail: { group: 'good', lane: 'recent', kind: 'none' },
    })),
    // Security notice even when older than the 20 updates AND even when model filed it in held/notification
    makeMailItem('larkspur-signin', {
      now,
      author: 'Larkspur <security@larkspur.example.com>',
      title: 'New sign-in to your Larkspur account',
      body: 'We noticed a new sign-in to your Larkspur account from Firefox on Windows near Rotterdam, today at 07:12.',
      publishedAt: now - 3 * HOUR,
      mail: { group: 'rest', lane: 'held', category: 'notification', kind: 'none', isAutomatedOrBulk: true },
    }),
  ];

  const storage = memoryStorage();
  const store = createStore(makeAdapter(items), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');

  const html = renderMailPage(store.getState(), true);
  const knowingStart = html.indexOf('Worth knowing');
  const lowerStart = html.indexOf('mail-lower-priority');
  const securityPos = html.indexOf('New sign-in to your Larkspur account');
  assert.ok(knowingStart >= 0, 'Worth knowing section renders');
  assert.ok(securityPos > knowingStart, 'security notice appears under Worth knowing');
  assert.ok(lowerStart < 0 || securityPos < lowerStart, 'security notice is NOT buried under Lower priority');
});

test('Run 2 item 1: personal mail from real people never enters Tracking regardless of model kind, and Today holds only items due or arriving today', async () => {
  // Fixed Tuesday 22 December 2026 09:00 local time
  const now = new Date(2026, 11, 22, 9, 0, 0).getTime();
  const items = [
    // Personal plans from real people — model wrongly tagged booking/confirmation -> MUST NEVER enter Tracking
    makeMailItem('mira-lunch', {
      now,
      author: 'Mira Thorn <mira@example.org>',
      title: 'Lunch with Mum - Aster Library',
      body: 'Hello Ada,\n\nCould you confirm by tomorrow if you can bring soup? I can collect Mum and arrive at twelve. This concerns Aster Library.\n\nMira',
      publishedAt: now - 2 * HOUR,
      mail: { group: 'reply', lane: 'matters', kind: 'confirmation', ask: 'Confirm soup' },
    }),
    makeMailItem('cora-rehearsal', {
      now,
      author: 'Cora Alder <cora@example.org>',
      title: 'Need your decision on the rehearsal - Aster Library',
      body: 'Hello Ada,\n\nThe hall can give us Tuesday at six or Saturday at ten. Please choose by 5 pm tomorrow so I can book it. This concerns Aster Library.\n\nCora',
      publishedAt: now - 3 * HOUR,
      mail: { group: 'reply', lane: 'matters', kind: 'booking', ask: 'Pick rehearsal slot' },
    }),
    makeMailItem('dara-ceramics', {
      now,
      author: 'Dara Fen <dara@example.org>',
      title: 'Calendar invitation: ceramics class - Aster Library',
      body: 'Hello Ada,\n\nI reserved two places at seven next Thursday. Please tell me if I should keep your place. This concerns Aster Library.\n\nDara',
      publishedAt: now - 4 * HOUR,
      mail: { group: 'reply', lane: 'matters', kind: 'booking', ask: 'Keep ceramics place?' },
    }),
    // Future dental check-up (Thursday 24 Dec) — stays in Priority AND belongs under Bookings with its date, NOT Today
    makeMailItem('greenway-dental', {
      now,
      author: 'Greenway Dental <appointments@greenwaydental.example.com>',
      title: 'Please confirm your check-up on Thursday 24 December',
      body: 'Hello Ada,\n\nYou have a check-up on Thursday 24 December at 08:40. Please reply YES to confirm by tomorrow at noon, or we will release the slot to the waiting list.\n\nGreenway Dental',
      publishedAt: now - 4 * HOUR,
      mail: { group: 'reply', lane: 'matters', kind: 'booking', ask: 'Confirm check-up' },
    }),
    // Future restaurant table (Saturday 26 Dec) — Bookings with date, NOT Today
    makeMailItem('saltmarsh-table', {
      now,
      author: 'Saltmarsh Kitchen <tables@saltmarsh.example.com>',
      title: 'Your table is booked: Saturday 26 December, 19:30',
      body: 'Your table for 4 at Saltmarsh Kitchen is booked for Saturday 26 December at 19:30. Booking reference SK-3301.',
      publishedAt: now - 7 * HOUR,
      mail: { group: 'rest', lane: 'held', kind: 'booking', isAutomatedOrBulk: true },
    }),
    // Booking happening TODAY (Tuesday 22 Dec) — belongs in Today
    makeMailItem('pool-today', {
      now,
      author: 'East Pool <bookings@eastpool.example.com>',
      title: 'Booking confirmed: lane swim today',
      body: 'Service: Lane swim\nDate: 2026-12-22\nTime: 17:30',
      publishedAt: now - 1 * HOUR,
      mail: { group: 'rest', lane: 'held', kind: 'booking', isAutomatedOrBulk: true },
    }),
    // Payment due in the future (Friday 25 Dec) — NOT Today
    makeMailItem('bill-future', {
      now,
      author: 'Atelier Print <billing@atelier.example.com>',
      title: 'Invoice #9020 due Friday 25 December',
      body: 'Your invoice payment is due on Friday 25 December. Total £48.00.',
      publishedAt: now - 2 * HOUR,
      mail: { group: 'rest', lane: 'held', category: 'receipt', kind: 'receipt', isAutomatedOrBulk: true },
    }),
    // Payment due TODAY — belongs in Today
    makeMailItem('bill-today', {
      now,
      author: 'City Water <billing@citywater.example.com>',
      title: 'Invoice #9021 payment due today',
      body: 'Your invoice payment is due today. Total £32.00.',
      publishedAt: now - 90 * MIN,
      mail: { group: 'rest', lane: 'held', category: 'receipt', kind: 'receipt', isAutomatedOrBulk: true },
    }),
    // Delivery arriving TODAY — belongs in Today
    makeMailItem('oak-today', {
      now,
      author: 'Oakline Timber <deliveries@oakline.example.com>',
      title: 'Out for delivery today: oak worktop',
      body: 'Your oak worktop is out for delivery today, Tuesday 22 December, between 14:00 and 18:00. Someone must be home to sign for it.',
      publishedAt: now - 5 * HOUR,
      mail: { group: 'reply', lane: 'matters', kind: 'order', isAutomatedOrBulk: true, ask: 'Be home to sign' },
    }),
  ];

  const storage = memoryStorage();
  const store = createStore(makeAdapter(items), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');

  const model = buildTrackingModel(store.getState(), now);
  const allTrackingIds = new Set([
    ...model.today, ...model.onTheWay, ...model.bookings, ...model.receipts, ...model.returns, ...model.delivered,
  ].map((e) => e.mailId));

  // Personal plans NEVER enter Tracking
  assert.ok(!allTrackingIds.has('mira-lunch'), 'Mira Lunch with Mum must never enter Tracking');
  assert.ok(!allTrackingIds.has('cora-rehearsal'), 'Cora rehearsal decision must never enter Tracking');
  assert.ok(!allTrackingIds.has('dara-ceramics'), 'Dara ceramics class must never enter Tracking');

  // Today holds ONLY things due or arriving today
  const todayIds = new Set(model.today.map((e) => e.mailId));
  assert.ok(todayIds.has('oak-today'), 'delivery arriving today is in Today');
  assert.ok(todayIds.has('pool-today'), 'booking happening today is in Today');
  assert.ok(todayIds.has('bill-today'), 'payment due today is in Today');
  assert.ok(!todayIds.has('greenway-dental'), 'Thursday dental check-up is NOT in Today');
  assert.ok(!todayIds.has('saltmarsh-table'), 'Saturday table booking is NOT in Today');
  assert.ok(!todayIds.has('bill-future'), 'future invoice due Friday is NOT in Today');

  // Thursday dental check-up belongs under Bookings with its date, AND stays in Priority
  const dental = model.bookings.find((e) => e.mailId === 'greenway-dental');
  assert.ok(dental, 'Greenway Dental appears under Bookings');
  assert.match(dental.subtitle, /Thursday 24 December/i, 'Greenway Dental booking shows its Thursday date');
  assert.match(dental.subtitle, /08:40/, 'Greenway Dental booking shows its time');
  assert.ok(!model.routedIds.has('greenway-dental'), 'Greenway Dental still stays in Mail Priority');

  const saltmarsh = model.bookings.find((e) => e.mailId === 'saltmarsh-table');
  assert.ok(saltmarsh, 'Saltmarsh Kitchen appears under Bookings');
  assert.match(saltmarsh.subtitle, /Saturday 26 December/i, 'Saltmarsh booking shows its date');
});

test('Run 2 item 2: delivery-choice parcels say Needs a delivery choice, reject place-name titles, collapse server cards, offer open-mail choice, and never show Did this arrive? without a passed ETA', async () => {
  const now = new Date(2026, 11, 22, 9, 0, 0).getTime();
  const nowSec = Math.floor(now / 1000);
  const places = ['Bramble Studio', 'Kingfisher Wharf', 'Wren House', 'Hawthorn Mill'];
  const rawMails = places.map((place, i) => ({
    id: `nook-srv-${i}`,
    sourceId: 'mail:office',
    fromName: 'Nook Parcels',
    fromAddr: 'delivery@example.org',
    subject: `Parcel needs a delivery choice - ${place}`,
    snippet: `The parcel did not fit in the box. Please pick a new delivery date in three days or it goes back. This concerns ${place}.`,
    text: `Hello Ada,\n\nThe parcel did not fit in the box. Please pick a new delivery date in three days or it goes back. This concerns ${place}.\n\nNook Parcels`,
    ts: nowSec - (48 + i * 6) * 3600,
    category: 'delivery',
  }));

  // 1. Server checkedItemName rejects bare place names that only appear after "This concerns <place>" / " - <place>"
  const fullText0 = `${rawMails[0].subject}\n${rawMails[0].text}`;
  assert.equal(checkedItemName('Bramble Studio', fullText0), null, 'place name after "This concerns" is not an item name');
  assert.equal(checkedItemName('oak worktop', 'Out for delivery today: oak worktop\nYour oak worktop is out for delivery today.'), 'oak worktop', 'real item name still passes');

  // 2. Server rules & agent parser both classify delivery-choice mail as "Needs a delivery choice" (never Out for delivery / Shipped) and never mark needsCheck/late without an ETA
  const ruleTracker = parseTracker(rawMails[0], rawMails[0].text, 'UTC');
  assert.ok(ruleTracker, 'rules recognise delivery-choice parcel');
  assert.equal(ruleTracker.status, 'Needs a delivery choice');

  const agentParsed = parseDeliveryResponse(JSON.stringify({
    items: places.map((place, i) => ({
      n: i + 1,
      isDelivery: true,
      verdict: 'parcel',
      kind: 'delivery',
      merchant: 'Nook Parcels',
      carrier: '',
      trackingNumber: '',
      orderNumber: '',
      status: i % 2 === 0 ? 'Out for delivery' : 'Shipped',
      expectedDay: '',
      item: place,
    })),
  }), rawMails, { timeZone: 'UTC' });

  for (let i = 0; i < places.length; i++) {
    const res = agentParsed.get(rawMails[i].id);
    assert.ok(res?.tracker, `agent parsed ${places[i]}`);
    assert.equal(res.tracker.status, 'Needs a delivery choice', 'agent status normalised to Needs a delivery choice');
    assert.equal(res.tracker.item, null, `place name "${places[i]}" rejected as item`);
  }

  const collected = collectTrackers(rawMails, nowSec, 'UTC', (m) => agentParsed.get(m.id).tracker);
  const srvView = buildTrackingView(collected, {}, { nowSec, timeZone: 'UTC', hasAi: false });
  assert.ok(srvView.cards.every((c) => !c.late && !c.needsCheck), 'delivery-choice parcels without ETA are neither late nor needsCheck');

  // 3. Even if older/cached server cards still carry place-name titles, Shipped/Out for delivery status, and needsCheck: true,
  // client Tracking groups them, shows subject + Nook Parcels · Needs a delivery choice, offers open-mail choice, and hides "Did this arrive?"
  const mailItems = [
    ...places.map((place, i) => makeMailItem(`nook-srv-${i}`, {
      now,
      author: 'Nook Parcels <delivery@example.org>',
      title: `Parcel needs a delivery choice - ${place}`,
      body: rawMails[i].text,
      publishedAt: now - (48 + i * 6) * HOUR,
      mail: { account: 'mail:office', group: 'reply', lane: 'matters', kind: 'order', isAutomatedOrBulk: true, ask: 'Pick delivery date' },
    })),
    // A single ungrouped delivery-choice mail from another carrier: title must be mail subject, NOT place name
    makeMailItem('solo-choice', {
      now,
      author: 'Swift Courier <delivery@swift.example.com>',
      title: 'Parcel needs a delivery choice - Otter Lane',
      body: 'The parcel did not fit in the box. Please pick a new delivery date in three days or it goes back. This concerns Otter Lane.',
      publishedAt: now - 40 * HOUR,
      mail: { account: 'mail:office', group: 'reply', lane: 'matters', kind: 'order', isAutomatedOrBulk: true, ask: 'Pick delivery date' },
    }),
    // A parcel with NO delivery date and needsCheck: true must NOT show "Did this arrive?"
    makeMailItem('no-eta-quiet', {
      now,
      author: 'Quiet Shop <orders@quiet.example.com>',
      title: 'Your wool scarf has shipped',
      body: 'Your wool scarf is on its way.',
      publishedAt: now - 7 * DAY,
      mail: { account: 'mail:office', group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    // A parcel whose delivery date HAS passed (2026-12-18) MUST still show "Did this arrive?"
    makeMailItem('passed-eta', {
      now,
      author: 'Lamp Studio <orders@lampstudio.example.com>',
      title: 'Brass desk lamp dispatched',
      body: 'Your brass desk lamp was due 2026-12-18.',
      publishedAt: now - 5 * DAY,
      mail: { account: 'mail:office', group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
  ];

  const tracking = {
    cards: [
      ...places.map((place, i) => ({
        id: `nook-card-${i}`,
        group: i % 2 === 0 ? 'arriving' : 'onTheWay',
        title: place, // stale place-name title!
        subtitle: 'Nook Parcels',
        delivered: false,
        late: false,
        needsCheck: true, // stale needsCheck!
        tracker: {
          msgId: `nook-srv-${i}`,
          sourceId: 'mail:office',
          merchant: 'Nook Parcels',
          carrier: '',
          status: i % 2 === 0 ? 'Out for delivery' : 'Shipped',
          eta: '',
          item: place,
          ts: nowSec - (48 + i * 6) * 3600,
        },
      })),
      {
        id: 'solo-choice-card',
        group: 'arriving',
        title: 'Otter Lane',
        subtitle: 'Swift Courier',
        delivered: false,
        late: false,
        needsCheck: true,
        tracker: {
          msgId: 'solo-choice',
          sourceId: 'mail:office',
          merchant: 'Swift Courier',
          carrier: '',
          status: 'Out for delivery',
          eta: '',
          item: 'Otter Lane',
          ts: nowSec - 40 * 3600,
        },
      },
      {
        id: 'no-eta-card',
        group: 'onTheWay',
        title: 'Wool scarf',
        subtitle: 'Quiet Shop',
        delivered: false,
        late: false,
        needsCheck: true,
        tracker: {
          msgId: 'no-eta-quiet',
          sourceId: 'mail:office',
          merchant: 'Quiet Shop',
          status: 'Shipped',
          eta: '',
          item: 'Wool scarf',
          ts: nowSec - 7 * 86_400,
        },
      },
      {
        id: 'passed-eta-card',
        group: 'arriving',
        briefDay: 'late',
        title: 'Brass desk lamp',
        subtitle: 'Lamp Studio',
        etaPhrase: 'Was due Fri',
        delivered: false,
        late: true,
        needsCheck: false,
        tracker: {
          msgId: 'passed-eta',
          sourceId: 'mail:office',
          merchant: 'Lamp Studio',
          status: 'Shipped',
          eta: '2026-12-18',
          item: 'Brass desk lamp',
          ts: nowSec - 5 * 86_400,
        },
      },
    ],
  };

  const storage = memoryStorage();
  const store = createStore(makeAdapter(mailItems, { tracking, accounts: [{ source: 'mail:office', label: 'Office', ai: 'agent', state: 'ok' }] }), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');
  store.openPanel('tracking');

  const model = buildTrackingModel(store.getState(), now);
  const nookEntries = [...model.today, ...model.onTheWay].filter((e) => /Nook Parcels/.test(e.subtitle));
  assert.equal(nookEntries.length, 1, '4 Nook Parcels server cards collapse into 1 grouped Tracking line');
  assert.equal(nookEntries[0].title, 'Parcel needs a delivery choice', 'grouped delivery-choice title is clean subject stem, not a place name');
  assert.match(nookEntries[0].subtitle, /^Nook Parcels · Needs a delivery choice · 4 messages$/, 'subtitle shows carrier, Needs a delivery choice, and count');
  assert.doesNotMatch(nookEntries[0].subtitle, /out for delivery|shipped/i);

  const soloEntry = [...model.today, ...model.onTheWay].find((e) => e.mailId === 'solo-choice');
  assert.ok(soloEntry, 'single delivery-choice parcel present');
  assert.equal(soloEntry.title, 'Parcel needs a delivery choice - Otter Lane', 'single delivery-choice title falls back to mail subject, not bare place name');
  assert.match(soloEntry.subtitle, /^Swift Courier · Needs a delivery choice$/);

  const panelHtml = renderTrackingPanel(store.getState());
  // "Did this arrive?" appears ONLY for passed-eta-card (1 bar total), NOT for Nook Parcels, solo-choice, or no-eta-card!
  const lateBars = [...panelHtml.matchAll(/data-tracking-late-bar="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(lateBars, ['passed-eta-card'], 'Did this arrive? appears ONLY when a delivery date has passed');
  // Delivery-choice lines offer an open-mail choice action
  assert.match(panelHtml, /data-tracking-choice-bar="nook-card-0"[\s\S]*data-action="tracking-open-mail"/, 'delivery-choice line offers open-mail choice action');
  assert.match(panelHtml, /data-tracking-choice-bar="solo-choice-card"[\s\S]*data-action="tracking-open-mail"/);
});

test('Tracking uses the linked subject for a card named only by its tracking number', () => {
  const now = new Date(2026, 11, 22, 9).getTime();
  const parcel = makeMailItem('parcel-reference', {
    now, author: 'Parcel Service <tracking@parcels.example>',
    title: 'Your field notebook has shipped', body: 'Parcel tracking 7741 2290 5531.',
    mail: { account: 'mail:office', kind: 'order', isAutomatedOrBulk: true },
  });
  for (const title of ['7741-2290-5531', 'Parcel tracking 7741 2290 5531']) {
    const tracker = { msgId: parcel.id, merchant: 'Parcel Service', trackingNumber: '774122905531', status: 'Shipped' };
    const model = buildTrackingModel({ items: [parcel], server: { tracking: { cards: [{ id: 'tracking-ref', title, tracker }] } } }, now);
    assert.equal(model.onTheWay[0].title, parcel.title);
  }
});

test('Run 2 item 3: opening mail from Tracking, Brief or Just in never changes the account view, and Menu > Inbox returns to all accounts', async () => {
  const now = Date.now();
  const accounts = [
    { source: 'mail:office', label: 'Office', ai: 'agent', state: 'ok' },
    { source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' },
  ];
  const items = [
    makeMailItem('oak-office', {
      now,
      author: 'Oakline Timber <deliveries@oakline.example.com>',
      title: 'Out for delivery today: oak worktop',
      body: 'Your oak worktop is out for delivery today between 14:00 and 18:00. Someone must be home to sign for it.',
      publishedAt: now - 10 * MIN,
      mail: { account: 'mail:office', group: 'reply', lane: 'matters', kind: 'order', isAutomatedOrBulk: true, ask: 'Be home to sign' },
    }),
    makeMailItem('tari-office', {
      now,
      author: 'Tari Oak <tari@example.net>',
      title: 'Re: Friday supper?',
      body: 'Should I bring dessert or wine?',
      publishedAt: now - 20 * MIN,
      mail: { account: 'mail:office', group: 'reply', lane: 'matters', canFeatureReply: true, ask: 'Decide dessert or wine' },
    }),
    makeMailItem('ines-home', {
      now,
      author: 'Ines Moreau <ines@example.net>',
      title: 'Birthday plans for Saturday',
      body: 'Can you bring the folding table?',
      publishedAt: now - 15 * MIN,
      mail: { account: 'mail:home', group: 'reply', lane: 'matters', canFeatureReply: true, ask: 'Bring folding table?' },
    }),
    makeMailItem('greenway-home', {
      now,
      author: 'Greenway Dental <appointments@greenwaydental.example.com>',
      title: 'Please confirm your check-up on Thursday 24 December',
      body: 'You have a check-up on Thursday 24 December at 08:40. Please reply YES to confirm.',
      publishedAt: now - 25 * MIN,
      mail: { account: 'mail:home', group: 'reply', lane: 'matters', kind: 'booking', canFeatureReply: true, ask: 'Confirm check-up' },
    }),
  ];
  const tracking = {
    cards: [
      {
        id: 'card-oak',
        group: 'arriving',
        briefDay: 'today',
        title: 'oak worktop',
        subtitle: 'Oakline Timber',
        delivered: false,
        late: false,
        tracker: { msgId: 'oak-office', sourceId: 'mail:office', merchant: 'Oakline Timber', status: 'Out for delivery', ts: Math.floor((now - 10 * MIN) / 1000) },
      },
      {
        id: 'card-archived',
        group: 'delivered',
        title: 'reading lamp',
        subtitle: 'Brightwick Lamps',
        delivered: true,
        tracker: { msgId: 'lamp-archived', sourceId: 'mail:office', merchant: 'Brightwick Lamps', status: 'Delivered', ts: Math.floor((now - 5 * HOUR) / 1000) },
      },
    ],
  };

  const baseAdapter = makeAdapter(items, { tracking, accounts });
  const adapter = {
    ...baseAdapter,
    async callFeature(url) {
      if (url.startsWith('/api/mail/message')) {
        return {
          id: 'lamp-archived',
          title: 'Delivered: your reading lamp',
          text: 'Your reading lamp was delivered yesterday.',
          item: makeMailItem('lamp-archived', {
            now,
            status: 'done',
            author: 'Brightwick Lamps <hello@brightwick.example.com>',
            title: 'Delivered: your reading lamp',
            mail: { account: 'mail:office', box: 'archive', group: 'rest', lane: 'held', kind: 'order' },
          }),
        };
      }
      return null;
    },
  };

  const storage = memoryStorage();
  const store = createStore(adapter, {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');

  // Starts on all agent accounts (account === ''), all 4 Needs-a-reply mails visible
  assert.equal(store.getState().mail.account, '');
  assert.equal(store.getState().counts.mail, 4);
  assert.equal(store.getState().visibleItems.length, 4);

  // 1. Opening a Tracking line must NOT narrow the inbox to Office
  store.openPanel('tracking');
  assert.equal(await store.trackingOpenMail('card-oak'), true);
  let st = store.getState();
  assert.equal(st.selectedItem?.id, 'oak-office', 'oak worktop opens in reader');
  assert.equal(st.mail.account, '', 'opening Tracking line keeps all-accounts view');
  assert.ok(st.visibleItems.some((i) => i.id === 'ines-home'), 'Home mail stays visible after opening Office Tracking line');
  assert.ok(st.visibleItems.some((i) => i.id === 'greenway-home'), 'Greenway Home mail stays visible');
  assert.equal(st.visibleItems.length, st.counts.mail, 'Needs a reply count still matches Mail badge');
  assert.match(renderMailPage(st, true), /<span>Inbox<\/span>/, 'inbox title stays Inbox, not Office');

  // 2. Opening an archived Tracking line must NOT narrow the inbox to Office either
  assert.equal(await store.trackingOpenMail('card-archived'), true);
  st = store.getState();
  assert.equal(st.selectedItem?.id, 'lamp-archived');
  assert.equal(st.mail.account, '', 'opening archived Tracking line keeps all-accounts view');

  // 3. If the user explicitly narrowed to Home, opening an Office mail from Brief or Tracking must NOT change account view
  store.setMailAccount('mail:home');
  assert.equal(store.getState().mail.account, 'mail:home');
  store.setSection('today');
  store.openInPlace('tari-office');
  st = store.getState();
  assert.equal(st.selectedItem?.id, 'tari-office', 'Brief opens Office mail in reader');
  assert.equal(st.mail.account, 'mail:home', 'opening mail from Brief never changes the account view');

  assert.equal(await store.trackingOpenMail('card-oak'), true);
  st = store.getState();
  assert.equal(st.selectedItem?.id, 'oak-office');
  assert.equal(st.mail.account, 'mail:home', 'opening Tracking line while narrowed to Home never switches account view');

  // 4. Choosing Inbox in the Mail menu always returns to all accounts
  store.setMailAccount('mail:office');
  st = store.getState();
  assert.equal(st.mail.account, 'mail:office');
  assert.equal(st.visibleItems.length, 2, 'narrowed to Office shows only 2 Office mails');
  // Test 8.1: the Brief's Waiting for you and the Mail badge cover every account shared with the agent, whatever
  // account Mail shows. Only the Mail list and its headings follow the chosen account.
  assert.equal(st.counts.mail, 4, 'the Mail badge still counts Home and Office');
  assert.ok(st.waitingMail.some(({ id }) => id === 'ines-home') && st.waitingMail.some(({ id }) => id === 'greenway-home'), 'Home mail stays in the shared Waiting');
  assert.equal(st.waitingMail.length, 4);
  const briefWaiting = boardParts({ ...st, section: 'today' }).waiting.map(({ id }) => id);
  assert.ok(briefWaiting.includes('ines-home') && briefWaiting.includes('greenway-home'), `the Brief keeps Home mail: ${briefWaiting}`);
  const mailHeading = renderMailPage(st, true).match(/Needs (?:a reply|attention)[^]*?<\/h2>/)?.[0] || '';
  assert.doesNotMatch(mailHeading, />4</, 'the Mail list heading counts only Office');
  for (const [section, account] of [['mail', 'mail:office'], ['today', 'mail:office'], ['today', '']]) {
    store.setMailAccount(account);
    store.setSection(section);
    assert.equal(store.getState().counts.mail, 4, `badge in ${section} with ${account || 'all accounts'}`);
  }
  store.setSection('mail');
  store.setMailAccount('mail:office');
  st = store.getState();
  const menu = accountMenu({ store, state: st, el: null });
  const inboxEntry = menu.entries.find((e) => e && e.label === 'Inbox');
  assert.ok(inboxEntry, 'Inbox entry present in menu');
  assert.equal(inboxEntry.isOn, false, 'Inbox is not falsely checked when narrowed to one of two accounts');
  inboxEntry.act();
  st = store.getState();
  assert.equal(st.mail.account, '', 'Menu > Inbox returns to all accounts');
  assert.equal(st.statusFilter, 'active');
  assert.equal(st.visibleItems.length, 4, 'all Office + Home mails are back');
});

test('Tracking leaves personal correspondence in Mail even when classification or a cached parcel says otherwise', () => {
  const now = Date.now();
  const personal = makeMailItem('personal-courier', {
    now,
    author: 'Dara Fen <bright.kite+workshop@example.org>',
    title: 'Re: Parcel for our workshop',
    body: 'I can bring your parcel on Friday. I’ll look up the tracking number later.',
    mail: { category: 'delivery', kind: 'order' },
    activeParcel: { id: 'cached-personal', status: 'Shipped' },
  });
  const shop = makeMailItem('shop-from-a-person', {
    now,
    author: 'Rae Tern <rae.tern@worktop.example.org>',
    title: 'Your order has shipped',
    body: 'Order number WT-9215. Your worktop has shipped.',
    mail: { group: 'rest', kind: 'order' },
  });
  const card = { id: 'cached-personal', group: 'arriving', tracker: { msgId: personal.id, status: 'Shipped' } };
  const state = {
    items: [personal, shop], mail: {},
    server: { tracking: { cards: [card] }, mail: { list: [{ source: 'mail:home', ai: 'agent' }] } },
  };
  const model = buildTrackingModel(state, now);
  const tracked = [...model.today, ...model.onTheWay, ...model.bookings, ...model.receipts, ...model.returns, ...model.delivered];
  assert.ok(!tracked.some(({ mailId }) => mailId === personal.id), 'the personal message stays outside Tracking despite a cached card');
  assert.ok(!model.routedIds.has(personal.id), 'the personal message stays in Mail');
  assert.ok(tracked.some(({ mailId }) => mailId === shop.id), 'a real order reference works even from a named sender');
});

test('a parcel that could not be delivered awaits a choice in both Tracking parsers', () => {
  const mail = {
    id: 'failed-parcel', sourceId: 'mail:home', fromName: 'Parcel Shop', fromAddr: 'delivery@shop.example.org',
    subject: 'Your parcel could not be delivered',
    snippet: 'Your parcel could not be delivered. Please choose a new delivery date.',
    ts: Math.floor(Date.now() / 1000), category: 'delivery',
  };
  mail.text = mail.snippet + ' Tracking number XP123456789GB.';
  const claimed = { n: 1, isDelivery: true, verdict: 'parcel', kind: 'delivery', status: 'Delivered', trackingNumber: 'XP123456789GB' };
  assert.equal(parseTracker(mail)?.status, 'Needs a delivery choice');
  const parseAgent = (raw, result) => parseDeliveryResponse(JSON.stringify({ items: [result] }), [raw]).get(raw.id)?.tracker;
  assert.equal(parseAgent(mail, claimed)?.status, 'Needs a delivery choice');
  const delivered = { ...mail, subject: 'Your parcel has been delivered', snippet: 'The parcel has been delivered. It could not be delivered yesterday.' };
  delivered.text = delivered.snippet + ' Tracking number XP123456789GB.';
  assert.equal(parseTracker(delivered)?.status, 'Delivered');
  assert.equal(parseAgent(delivered, claimed)?.status, 'Delivered');
});

test('Test 9: On the way holds only shipped parcels; unshipped orders stay in Receipts; welcome/service mails and school payments stay out; no department titles or duplicates', () => {
  const now = new Date(2026, 11, 22, 9, 0, 0).getTime();
  const nowSec = Math.floor(now / 1000);
  const items = [
    // 1. Account welcome mail — even if model tagged kind: 'order' and a stale server card called it Ordered
    makeMailItem('welcome-acc', {
      now,
      author: 'Northstar Store <welcome@northstar.example.com>',
      title: 'Welcome to Northstar Store',
      body: 'Your new account is ready. View your order history anytime.',
      publishedAt: now - 2 * HOUR,
      mail: { group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    // 2. Two customer-service mails from a shop with department name as sender
    makeMailItem('shop-cs-1', {
      now,
      author: 'Customer Service <support@meadowgoods.example.com>',
      title: 'Re: Question about your order',
      body: 'Thank you for contacting Customer Service. Ticket #MG-204 is open and our team will reply soon.',
      publishedAt: now - 3 * HOUR,
      mail: { conversation: 'conv-cs', group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    makeMailItem('shop-cs-2', {
      now,
      author: 'Customer Service <support@meadowgoods.example.com>',
      title: 'Re: Question about your order',
      body: 'Following up on your request #MG-204. Please let us know if you need anything else.',
      publishedAt: now - 2 * HOUR,
      mail: { conversation: 'conv-cs', group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    // 3. School payment — never a parcel in On the way (stays in Receipts at most)
    makeMailItem('school-pay', {
      now,
      author: 'Oakridge Primary School <payments@parentpay.example.org>',
      title: 'School lunch payment received',
      body: 'Thank you for your school lunch payment. Total paid: £42.00.',
      publishedAt: now - 4 * HOUR,
      mail: { group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    // 4. Order confirmation with NO shipment — stays under Receipts, NOT On the way
    makeMailItem('unshipped-order', {
      now,
      author: 'Paper Tide <orders@papertide.example.com>',
      title: 'Order confirmation #PT-4410',
      body: 'Thank you for your order #PT-4410. Total paid: £24.00. We will email you when it ships.',
      publishedAt: now - 5 * HOUR,
      mail: { group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    // 5. Genuine shipped parcel sent from a department display name + duplicate mail in same order -> ONE entry in On the way, clean title
    makeMailItem('real-shipped-1', {
      now,
      author: 'Customer Service <shipping@nordic-goods.example.com>',
      title: "Your 'Wool blanket' has shipped",
      body: 'Your order #NG-7712 has been dispatched with DPD. Tracking number: EV5566778899.',
      publishedAt: now - 6 * HOUR,
      mail: { conversation: 'conv-ng', group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
    makeMailItem('real-shipped-2', {
      now,
      author: 'Nordic Goods Shipping <dispatch@nordic-goods.example.com>',
      title: 'Dispatch update for order #NG-7712',
      body: 'Your order #NG-7712 is in transit with DPD.',
      publishedAt: now - 1 * HOUR,
      mail: { conversation: 'conv-ng', group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
  ];

  // Include stale/mistaken server cards to prove client guards also clean up cached server entries
  const tracking = {
    cards: [
      {
        id: 'stale-welcome',
        group: 'onTheWay',
        title: 'Northstar Store',
        subtitle: 'Northstar Store · Ordered',
        tracker: { msgId: 'welcome-acc', merchant: 'Northstar Store', status: 'Ordered', rank: 2, ts: nowSec - 7200 },
      },
      {
        id: 'stale-cs-1',
        group: 'onTheWay',
        title: 'Customer Service',
        subtitle: 'Customer Service · Ordered',
        tracker: { msgId: 'shop-cs-1', merchant: 'Customer Service', status: 'Ordered', rank: 2, ts: nowSec - 10800 },
      },
      {
        id: 'stale-cs-2',
        group: 'onTheWay',
        title: 'Customer Service',
        subtitle: 'Customer Service · Ordered',
        tracker: { msgId: 'shop-cs-2', merchant: 'Customer Service', status: 'Ordered', rank: 2, ts: nowSec - 7200 },
      },
      {
        id: 'stale-school',
        group: 'onTheWay',
        title: 'School lunch payment received',
        subtitle: 'Oakridge Primary School · Ordered',
        tracker: { msgId: 'school-pay', merchant: 'Oakridge Primary School', status: 'Ordered', rank: 2, ts: nowSec - 14400 },
      },
      {
        id: 'unshipped-card',
        group: 'onTheWay',
        title: 'Paper Tide',
        subtitle: 'Paper Tide · Ordered',
        tracker: { msgId: 'unshipped-order', merchant: 'Paper Tide', order: 'PT-4410', status: 'Ordered', rank: 2, ts: nowSec - 18000 },
      },
      {
        id: 'shipped-card-dept',
        group: 'onTheWay',
        title: 'Customer Service',
        subtitle: 'Customer Service · DPD',
        tracker: { msgId: 'real-shipped-1', merchant: 'Customer Service', carrier: 'DPD', order: 'NG-7712', trackingNumber: 'EV5566778899', status: 'Shipped', rank: 3, sender: 'nordic-goods.example.com', ts: nowSec - 21600 },
      },
    ],
  };

  const state = {
    items,
    mail: {},
    server: { tracking, mail: { list: [{ source: 'mail:home', ai: 'agent' }] } },
  };
  const model = buildTrackingModel(state, now);
  const allEntries = [...model.today, ...model.onTheWay, ...model.bookings, ...model.receipts, ...model.returns, ...model.delivered];

  // Welcome and customer-service mails are NOT in Tracking at all
  assert.ok(!allEntries.some((e) => ['welcome-acc', 'shop-cs-1', 'shop-cs-2'].includes(e.mailId)), 'welcome and customer-service mails stay completely out of Tracking');
  assert.ok(!model.routedIds.has('welcome-acc') && !model.routedIds.has('shop-cs-1') && !model.routedIds.has('shop-cs-2'));

  // School payment is NEVER in On the way or Today (stays in Receipts)
  assert.ok(!model.onTheWay.some((e) => e.mailId === 'school-pay') && !model.today.some((e) => e.mailId === 'school-pay'), 'school payment is never a parcel');
  assert.ok(model.receipts.some((e) => e.mailId === 'school-pay'), 'school payment sits under Receipts');

  // Unshipped order confirmation stays under Receipts, NOT On the way or Today
  assert.ok(!model.onTheWay.some((e) => e.mailId === 'unshipped-order') && !model.today.some((e) => e.mailId === 'unshipped-order'), 'unshipped order confirmation never enters On the way or Today');
  assert.ok(model.receipts.some((e) => e.mailId === 'unshipped-order'), 'unshipped order confirmation stays under Receipts');

  // Genuine shipped parcel appears ONCE in On the way, with clean title/shop (never "Customer Service")
  assert.equal(model.onTheWay.length, 1, 'exactly one shipped parcel appears in On the way');
  assert.doesNotMatch(model.onTheWay[0].title, /Customer Service/i, 'title never uses sender department name');
  assert.doesNotMatch(model.onTheWay[0].subtitle, /Customer Service/i, 'subtitle never uses sender department name');
  assert.match(model.onTheWay[0].subtitle, /Nordic Goods/i, 'shop name derived cleanly from domain');
});

test('Test 9: developer programme, console, app-review/testers, and cloud invoice mails never enter Tracking', () => {
  const now = new Date(2026, 11, 22, 10, 0, 0).getTime();
  const nowSec = Math.floor(now / 1000);
  const items = [
    // (a) Developer programme newsletter mentioning ship, release, delivery, rollout
    makeMailItem('dev-newsletter', {
      now,
      author: 'Northstar Developer Program <developer@northstar.example.com>',
      title: 'Developer News: Ship SDK 4.2 faster with continuous delivery and staged rollout',
      body: 'How teams ship releases weekly and automate software delivery across platforms.',
      publishedAt: now - 1 * HOUR,
      mail: { group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
    // (a2) Exact Marc report: "Welcome to the <company> Developer Program" with state "Ordered"
    makeMailItem('dev-welcome', {
      now,
      author: 'Northstar Developer Program <developer@northstar.example.com>',
      title: 'Welcome to the Northstar Developer Program',
      body: 'Welcome to the Northstar Developer Program. Your membership order #DEV-50192 is confirmed.',
      publishedAt: now - 90 * MIN,
      mail: { group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    // (b) Developer console notice with order / transaction / status words about API / app release
    makeMailItem('dev-console', {
      now,
      author: 'CloudForge Developer Console <no-reply@console.cloudforge.example.com>',
      title: 'API v3 rollout status: transaction order status endpoint updated',
      body: 'Developer Console notice: your API release updates transaction order status and webhook delivery.',
      publishedAt: now - 2 * HOUR,
      mail: { group: 'rest', lane: 'held', kind: 'order', isAutomatedOrBulk: true },
    }),
    // (c) App-store style update on its way to review / delivered to testers
    makeMailItem('app-review', {
      now,
      author: 'App Store Connect <no-reply@appconnect.example.com>',
      title: 'Your app update 2.4 is on its way to review',
      body: 'Build 2.4 (412) has been delivered to external testers and is on its way to App Review.',
      publishedAt: now - 3 * HOUR,
      mail: { group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
    // (d) Cloud invoice with an order number and no carrier
    makeMailItem('cloud-invoice', {
      now,
      author: 'Nebula Cloud Billing <billing@nebulacloud.example.com>',
      title: 'Your Nebula Cloud invoice for December (Order #CLD-90421)',
      body: 'Invoice #INV-2026-12 for cloud compute and API usage. Order number: CLD-90421. Total due: $42.50.',
      publishedAt: now - 4 * HOUR,
      mail: { group: 'rest', lane: 'held', category: 'receipt', kind: 'order', isAutomatedOrBulk: true },
    }),
    // Control: genuine physical shipment MUST still appear in Tracking On the way
    makeMailItem('physical-parcel', {
      now,
      author: 'Paper Tide <dispatch@papertide.example.com>',
      title: "Your 'Desk lamp' has shipped",
      body: 'Your order #PT-8841 has been dispatched with Royal Mail. Tracking number: AB123456789GB.',
      publishedAt: now - 5 * HOUR,
      mail: { group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
  ];

  // Even stale cached server cards for (a)-(d) must be blocked from Tracking
  const tracking = {
    cards: [
      { id: 'c-dev-news', group: 'onTheWay', title: 'SDK 4.2', subtitle: 'Northstar Developer Program · Shipped', tracker: { msgId: 'dev-newsletter', merchant: 'Northstar Developer Program', status: 'Shipped', rank: 3, ts: nowSec - 3600 } },
      { id: 'c-dev-welcome', group: 'onTheWay', title: 'Welcome to the Northstar Developer Program', subtitle: 'Northstar Developer Program · Ordered', tracker: { msgId: 'dev-welcome', merchant: 'Northstar Developer Program', status: 'Ordered', rank: 2, ts: nowSec - 5400 } },
      { id: 'c-dev-console', group: 'onTheWay', title: 'API v3', subtitle: 'CloudForge · Ordered', tracker: { msgId: 'dev-console', merchant: 'CloudForge', status: 'Ordered', rank: 2, ts: nowSec - 7200 } },
      { id: 'c-app-review', group: 'delivered', title: 'app update 2.4', subtitle: 'App Store Connect · Delivered', delivered: true, tracker: { msgId: 'app-review', merchant: 'App Store Connect', status: 'Delivered', rank: 5, ts: nowSec - 10800 } },
      { id: 'c-cloud-inv', group: 'onTheWay', title: 'Nebula Cloud', subtitle: 'Nebula Cloud · Ordered', tracker: { msgId: 'cloud-invoice', merchant: 'Nebula Cloud', order: 'CLD-90421', status: 'Ordered', rank: 2, ts: nowSec - 14400 } },
    ],
  };

  const state = {
    items,
    mail: {},
    server: { tracking, mail: { list: [{ source: 'mail:home', ai: 'agent' }] } },
  };
  const model = buildTrackingModel(state, now);
  const allEntries = [...model.today, ...model.onTheWay, ...model.bookings, ...model.receipts, ...model.returns, ...model.delivered];

  for (const id of ['dev-newsletter', 'dev-welcome', 'dev-console', 'app-review', 'cloud-invoice']) {
    assert.ok(!allEntries.some((e) => e.mailId === id), `${id} must never enter any Tracking group`);
    assert.ok(!model.routedIds.has(id), `${id} must stay out of Tracking routedIds`);
  }
  assert.equal(model.onTheWay.length, 1, 'only the physical parcel enters Tracking On the way');
  assert.equal(model.onTheWay[0].mailId, 'physical-parcel');
});
