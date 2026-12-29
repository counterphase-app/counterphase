/**
 * Follow-up Tracking rules (Marc's real-use findings):
 * 1. One order, one line: merge by order number OR (same shop + same item within 30 days); newest/furthest stage wins;
 *    "Delivered" / "Your parcel was handed to..." / "Collected" closes the line in any intake order.
 * 2. Today holds only arriving today, needs the person today, or booking today; bare "Ordered" is never Today.
 * 3. Ageing: > 2 days past stated delivery date/window OR > 10 days old with no stated date -> Delivered ("Probably delivered",
 *    folded, with "Not arrived?" to bring back), never Today, no "Did this arrive?". "Did this arrive?" only within last 2 days.
 * 4. First intake: already-done lines never appear active or count in badge, Due today, or Brief Tracking block.
 * 5. Opening a Tracking line opens its mail in the reader; "Track on <site>" opens directly in browser (never reader pane).
 * 6. Dates use the mail's own dates and stated dates, never the time Counterphase read it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildTrackingView,
  collectTrackers,
  parseTracker,
} from '../server/modules/tracking/rules.mjs';
import { parseDeliveryResponse } from '../server/modules/tracking/agent.mjs';
import { buildTrackingModel, trackingTodayCount } from '../src/places/mail/trackingRoute.js';
import { renderDueToday } from '../src/places/mail/justIn.js';
import { renderBoard } from '../src/places/brief/board.js';
import { renderTrackingDot, renderTrackingPanel } from '../src/places/tracking/views.js';
import { createStore } from '../src/state/store.js';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const TZ = 'UTC';
const DAY_MS = 86_400_000;
const DAY_SEC = 86_400;
// Tue 22 Dec 2026 10:00 UTC (matching Marc's 15 Dec -> 17 Dec -> 22 Dec scenario).
const DEC_22 = Date.UTC(2026, 11, 22, 10, 0, 0);
const DEC_22_SEC = Math.floor(DEC_22 / 1000);
const DEC_21 = Date.UTC(2026, 11, 21, 10, 0, 0);
const DEC_21_SEC = Math.floor(DEC_21 / 1000);

function rawMail({ id, fromName = 'BigShop', fromAddr = 'auto-confirm@bigshop.example.com', subject, text, atMs, category = 'delivery', trackLink = null }) {
  return {
    id,
    sourceId: 'mail:home',
    fromName,
    fromAddr,
    subject,
    snippet: text.slice(0, 200),
    text,
    ts: Math.floor(atMs / 1000),
    category,
    trackLink,
  };
}

function clientMail({ id, fromName = 'BigShop', fromAddr = 'auto-confirm@bigshop.example.com', subject, text, atMs, kind = 'order', category = 'delivery', lane = 'held', group = 'rest', activeParcel = null }) {
  return {
    id,
    kind: 'mail',
    status: 'active',
    pinned: false,
    read: false,
    title: subject,
    gist: text.slice(0, 160),
    body: text,
    author: `${fromName} <${fromAddr}>`,
    sourceLabel: 'Home',
    avatarInitials: 'BS',
    avatarTone: 'mail',
    timestampLabel: '10:00',
    publishedAt: atMs,
    sortOrder: 1,
    ...(activeParcel ? { activeParcel } : {}),
    mail: {
      account: 'mail:home',
      conversation: `conv-${id}`,
      box: 'inbox',
      group,
      lane,
      category,
      kind,
      isAutomatedOrBulk: true,
      sortState: 'model',
    },
  };
}

function makeStore(items, tracking) {
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false },
    items,
    mail: { list: [{ source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' }], accounts: 1 },
    tracking,
    chosen: { modules: [{ id: 'mail', on: true }] },
  });
  const storage = memoryStorage();
  return createStore(
    { getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }), load, sync: load, saveItems: async () => {}, reset: load },
    { themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null },
  );
}

test('(i) first intake: 8 orders from one shop with Ordered, Dispatched and Delivered mails read newest-first and oldest-first produce zero active lines', async () => {
  const productNames = [
    'Ceramic pour-over kettle',
    'Merino wool beanie',
    'Stainless garlic press',
    'Cast iron skillet 26cm',
    'Oak desk lamp base',
    'Linen bread bag set',
    'Brass watering can',
    'Bamboo dish brush pack',
  ];

  const srvMails = [];
  const uiMails = [];
  for (let i = 0; i < productNames.length; i += 1) {
    const item = productNames[i];
    const withOrderNo = i < 4; // Half share an order number, half rely on same shop + same item within 30 days!
    const ref = withOrderNo ? ` Order #BS-900${i + 1}.` : '';
    const orderedAt = DEC_22 - 7 * DAY_MS - i * 3600_000;   // 15 Dec
    const dispatchedAt = DEC_22 - 6 * DAY_MS - i * 3600_000; // 16 Dec
    const deliveredAt = DEC_22 - 5 * DAY_MS - i * 3600_000;  // 17 Dec
    const trackLink = `https://www.bigshop.example.com/track/item-${i + 1}`;

    const deliveredText = i % 2 === 0
      ? `Delivered: '${item}…' Your parcel was delivered on 17 December.${ref}`
      : `Update for '${item}…': Your parcel was handed to a neighbour at number 14.${ref}`;

    const entries = [
      { id: `ord-${i}`, fromAddr: 'auto-confirm@bigshop.example.com', subject: `Ordered: '${item}…'`, text: `Thank you for your order of ${item}.${ref} Estimated delivery 17 December.`, atMs: orderedAt, trackLink },
      { id: `dsp-${i}`, fromAddr: 'ship-confirm@bigshop.example.com', subject: `Dispatched: '${item}…'`, text: `Your ${item} has been dispatched with DPD.${ref} Estimated delivery 17 December.`, atMs: dispatchedAt, trackLink },
      { id: `dlv-${i}`, fromAddr: 'order-update@bigshop.example.com', subject: i % 2 === 0 ? `Delivered: '${item}…'` : `Delivery update: '${item}…'`, text: deliveredText, atMs: deliveredAt, trackLink },
    ];
    for (const e of entries) {
      srvMails.push(rawMail(e));
      uiMails.push(clientMail(e));
    }
  }

  for (const [label, ordered] of [['oldest-first', [...srvMails]], ['newest-first', [...srvMails].reverse()]]) {
    const trackers = collectTrackers(ordered, DEC_22_SEC, TZ);
    const view = buildTrackingView(trackers, {}, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false });
    const activeCards = view.cards.filter((c) => c.group === 'arriving' || c.group === 'onTheWay');
    assert.equal(activeCards.length, 0, `${label}: zero active server cards for 8 delivered orders`);
    assert.equal(view.dueToday.length, 0, `${label}: zero server dueToday`);

    const store = makeStore(label === 'newest-first' ? [...uiMails].reverse() : uiMails, view);
    await store.init();
    store.setSection('mail');
    const state = store.getState();
    const model = buildTrackingModel(state, DEC_22);
    assert.equal(model.today.length, 0, `${label}: zero Today lines in client model`);
    assert.equal(model.onTheWay.length, 0, `${label}: zero On the way lines in client model`);
    assert.equal(trackingTodayCount(state, DEC_22), 0, `${label}: badge is 0`);
    assert.equal(renderDueToday(state, DEC_22), '', `${label}: no Due today strip`);
  }
});

test('(ii) ageing: Ordered 7 days ago with delivery date 5 days ago (and undated >10 days old) move to folded Delivered as Probably delivered with Not arrived?, never Today, and Did this arrive? only within last 2 days', async () => {
  const mails = [
    // 7 days old, stated delivery 5 days ago (17 Dec) -> > 2 days past -> Probably delivered
    rawMail({
      id: 'aged-eta',
      subject: "Ordered: 'Pour-over coffee carafe…'",
      text: 'Thank you for your order #BS-7001 of Pour-over coffee carafe. Estimated delivery 17 December.',
      atMs: DEC_22 - 7 * DAY_MS,
      trackLink: 'https://www.bigshop.example.com/track/BS-7001',
    }),
    // 11 days old, NO stated delivery date -> > 10 days quiet -> Probably delivered
    rawMail({
      id: 'aged-quiet',
      subject: "Ordered: 'Wooden salad tongs…'",
      text: 'Thank you for your order #BS-7002 of Wooden salad tongs. We will let you know when it ships.',
      atMs: DEC_22 - 11 * DAY_MS,
    }),
    // Delivery date passed 3 days ago (19 Dec) -> > 2 days past -> Probably delivered, NO "Did this arrive?"
    rawMail({
      id: 'aged-3d',
      subject: 'Your order #BS-7003 has shipped',
      text: 'Your Wool throw is on its way with DPD. Estimated delivery 19 December.',
      atMs: DEC_22 - 5 * DAY_MS,
    }),
    // Delivery date passed 1 day ago (21 Dec) -> within last 2 days -> DOES ask "Did this arrive?"
    rawMail({
      id: 'late-1d',
      subject: 'Your order #BS-7004 has shipped',
      text: 'Your Brass desk lamp is on its way with DPD. Estimated delivery 21 December.',
      atMs: DEC_22 - 3 * DAY_MS,
      trackLink: 'https://www.bigshop.example.com/track/BS-7004',
    }),
  ];

  const trackers = collectTrackers(mails, DEC_22_SEC, TZ);
  const view = buildTrackingView(trackers, {}, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false });
  const cardOf = (id) => view.cards.find((c) => c.tracker.msgId === id);

  for (const agedId of ['aged-eta', 'aged-quiet', 'aged-3d']) {
    const c = cardOf(agedId);
    assert.ok(c, `${agedId} is kept in view under Delivered`);
    assert.equal(c.group, 'delivered', `${agedId} moves to folded Delivered`);
    assert.equal(c.probablyDelivered, true, `${agedId} is marked probablyDelivered`);
    assert.equal(c.late, false, `${agedId} is not late/Did-this-arrive`);
    assert.equal(c.briefDay, null, `${agedId} never reaches Brief`);
  }
  assert.equal(cardOf('late-1d')?.late, true, '1-day-past delivery date asks Did this arrive?');
  assert.equal(cardOf('late-1d')?.probablyDelivered, false);

  // Client Tracking panel renders "Probably delivered" + "Not arrived?" inside folded Delivered, and "Did this arrive?" ONLY on late-1d
  const uiMails = mails.map((m) => clientMail({ id: m.id, fromName: m.fromName, fromAddr: m.fromAddr, subject: m.subject, text: m.text, atMs: m.ts * 1000 }));
  const store = makeStore(uiMails, view);
  await store.init();
  store.setSection('mail');
  store.openPanel('tracking');
  // Unfold Delivered to inspect Probably delivered + Not arrived?
  store.trackingToggleDelivered(true);

  const model = buildTrackingModel(store.getState(), DEC_22);
  assert.ok(!model.today.some((e) => ['aged-eta', 'aged-quiet', 'aged-3d'].includes(e.mailId)), 'aged orders never appear in Today');
  assert.ok(!model.onTheWay.some((e) => ['aged-eta', 'aged-quiet', 'aged-3d'].includes(e.mailId)), 'aged orders are not active in On the way');
  for (const agedId of ['aged-eta', 'aged-quiet', 'aged-3d']) {
    const entry = model.delivered.find((e) => e.mailId === agedId);
    assert.ok(entry, `${agedId} is under Delivered`);
    assert.match(entry.subtitle, /Probably delivered/, `${agedId} says Probably delivered`);
  }

  const panelHtml = renderTrackingPanel(store.getState());
  const lateBars = [...panelHtml.matchAll(/data-tracking-late-bar="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(lateBars.length, 1, 'only 1 card (within last 2 days) shows Did this arrive?');
  assert.match(lateBars[0], /bs-7004/i);
  assert.match(panelHtml, /Probably delivered/);
  assert.match(panelHtml, /data-action="tracking-not-arrived"[\s\S]*Not arrived\?/);

  // Bringing a Probably delivered card back via "Not arrived?" returns it to active On the way (not Today)
  const restoredView = buildTrackingView(trackers, { [cardOf('aged-eta').id]: { state: 'not_arrived', at: DEC_22_SEC } }, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false });
  const restored = restoredView.cards.find((c) => c.tracker.msgId === 'aged-eta');
  assert.equal(restored.group, 'onTheWay', 'Not arrived? brings card back to On the way');
  assert.equal(restored.probablyDelivered, false);
});

test('(iii) + (iv) + (v) + Rule 5 & 6: Ordered arriving tomorrow stays On the way then moves to Today on the day; bare Ordered never Today; carrier collect is Today; badge = Due today = Brief; Track on <site> opens directly in browser', async () => {
  const orderedTomorrow = rawMail({
    id: 'ord-tomorrow',
    fromName: 'BigShop',
    fromAddr: 'auto-confirm@bigshop.example.com',
    subject: "Ordered: 'Stainless kettle…'",
    text: 'Thank you for your order #BS-8001 of Stainless kettle. Estimated delivery tomorrow.',
    atMs: DEC_21, // Sent Dec 21 -> "tomorrow" means Dec 22!
    trackLink: 'https://www.bigshop.example.com/track/BS-8001',
  });
  const bareOrdered = rawMail({
    id: 'ord-bare',
    fromName: 'BigShop',
    fromAddr: 'auto-confirm@bigshop.example.com',
    subject: "Ordered: 'Ceramic mug set…'",
    text: 'Thank you for your order #BS-8002 of Ceramic mug set. Need help with your order? Visit our help page.',
    atMs: DEC_21,
    trackLink: 'https://www.bigshop.example.com/track/BS-8002',
  });
  const carrierCollect = rawMail({
    id: 'carrier-collect',
    fromName: 'QuickPost',
    fromAddr: 'parcel@quickpost.example.com',
    subject: 'Please collect your delivery',
    text: 'Your parcel (tracking number QP8811223344) is ready to collect at Corner Shop, 14 High Street. Collection code: 9124.',
    atMs: DEC_22 - 2 * 3600_000,
    trackLink: 'https://track.quickpost.example.com/QP8811223344',
  });

  // On Dec 21 (the day orderedTomorrow was sent): orderedTomorrow (with expected delivery tomorrow) is On the way, NOT Today;
  // bareOrdered (an order confirmation with no shipment or delivery date) stays under Receipts, NOT On the way or Today.
  const viewDec21 = buildTrackingView(collectTrackers([orderedTomorrow, bareOrdered], DEC_21_SEC, TZ), {}, { nowSec: DEC_21_SEC, timeZone: TZ, hasAi: false });
  const uiDec21 = [orderedTomorrow, bareOrdered].map((m) => clientMail({ id: m.id, fromName: m.fromName, fromAddr: m.fromAddr, subject: m.subject, text: m.text, atMs: m.ts * 1000 }));
  const store21 = makeStore(uiDec21, viewDec21);
  await store21.init();
  store21.setSection('mail');
  const model21 = buildTrackingModel(store21.getState(), DEC_21);
  assert.equal(model21.today.length, 0, 'Dec 21: neither arriving-tomorrow Ordered nor bare Ordered is Today');
  assert.equal(model21.onTheWay.length, 1, 'Dec 21: only the order with expected delivery sits in On the way');
  assert.ok(model21.receipts.some((e) => e.mailId === 'ord-bare'), 'Dec 21: order confirmation with no shipment stays under Receipts');
  const tom21 = model21.onTheWay.find((e) => e.mailId === 'ord-tomorrow');
  assert.match(tom21.subtitle, /Arrives tomorrow/i, 'shows expected date in On the way');

  // On Dec 22 ("on the day"): orderedTomorrow moves to Today, carrierCollect is Today, bareOrdered stays under Receipts!
  const allDec22 = [orderedTomorrow, bareOrdered, carrierCollect];
  const viewDec22 = buildTrackingView(collectTrackers(allDec22, DEC_22_SEC, TZ), {}, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false });
  const uiDec22 = allDec22.map((m) => clientMail({ id: m.id, fromName: m.fromName, fromAddr: m.fromAddr, subject: m.subject, text: m.text, atMs: m.ts * 1000 }));
  const store22 = makeStore(uiDec22, viewDec22);
  await store22.init();
  store22.setSection('mail');
  const st22 = store22.getState();
  const model22 = buildTrackingModel(st22, DEC_22);

  assert.equal(model22.today.length, 2, 'Dec 22: Today holds arriving-today order + carrier collect');
  assert.ok(model22.today.some((e) => e.mailId === 'ord-tomorrow'), 'orderedTomorrow moved to Today on Dec 22');
  assert.ok(model22.today.some((e) => e.mailId === 'carrier-collect'), 'carrier "Please collect your delivery" is Today');
  assert.ok(!model22.today.some((e) => e.mailId === 'ord-bare'), 'bare Ordered is NEVER Today');
  assert.ok(!model22.onTheWay.some((e) => e.mailId === 'ord-bare'), 'bare Ordered with no shipment is NEVER On the way');
  assert.ok(model22.receipts.some((e) => e.mailId === 'ord-bare'), 'bare Ordered stays under Receipts');

  // (v) Badge, Due today line, and Brief Tracking block ALL equal Today count (2)
  assert.equal(trackingTodayCount(st22, DEC_22), 2);
  assert.match(renderTrackingDot(st22, true), /<i aria-hidden="true">2<\/i>/);
  assert.match(renderDueToday(st22, DEC_22), /Due today · 2/);
  const briefHtml = renderBoard(st22, { now: DEC_22 });
  assert.match(briefHtml, /id="part-tracking">Tracking<\/h2><span class="bd-count">2 today<\/span>/);

  // Rule 5: Panel offers separate "Track on <site>" link opening directly in browser (data-open-browser target="_blank")
  const panelHtml = renderTrackingPanel(st22);
  assert.match(panelHtml, /data-open-browser[^>]*href="https:\/\/www\.bigshop\.example\.com\/track\/BS-8001"[^>]*target="_blank"[\s\S]*Track on bigshop\.example\.com/);
  assert.match(panelHtml, /data-open-browser[^>]*href="https:\/\/track\.quickpost\.example\.com\/QP8811223344"[^>]*target="_blank"[\s\S]*Track on track\.quickpost\.example\.com/);

  // Clicking the Tracking line opens the mail in the reader (never a web page)
  assert.equal(await store22.trackingOpenMail(model22.today.find((e) => e.mailId === 'ord-tomorrow').id), true);
  assert.equal(store22.getState().selectedItem?.id, 'ord-tomorrow');

  // Rule 6: when the model leaves expectedDay blank on a relative date ("Estimated delivery tomorrow"),
  // parseDeliveryResponse resolves it against m.ts (the mail's own date), never against read time.
  const agentParsed = parseDeliveryResponse(JSON.stringify({
    items: [{
      n: 1, isDelivery: true, verdict: 'parcel', kind: 'delivery',
      merchant: 'BigShop', carrier: '', orderNumber: 'BS-8001',
      status: 'Ordered', expectedDay: '', item: 'Stainless kettle',
    }],
  }), [orderedTomorrow], { timeZone: TZ });
  assert.equal(agentParsed.get('ord-tomorrow')?.tracker?.eta, '2026-12-22', 'blank model expectedDay resolves "tomorrow" against mail date Dec 21 -> Dec 22');
});

test('Item D (server merge): delivered order folds unquoted-subject, Order-ID/#-prefixed, and expired same-shop order mails so no second raw-subject line survives', () => {
  // D1a: Delivered (1d ago) with quoted item + Ordered from same org domain ("BigShop Orders") with unquoted subject containing the item name.
  const delRecent = rawMail({
    id: 'd1-del',
    fromName: 'BigShop',
    fromAddr: 'order-update@bigshop.example.com',
    subject: "Delivered: 'Ceramic kettle'",
    text: 'Your parcel was delivered on 21 December.',
    atMs: DEC_22 - 1 * DAY_MS,
  });
  const ordUnquoted = rawMail({
    id: 'd1-ord',
    fromName: 'BigShop Orders',
    fromAddr: 'orders@bigshop.example.com',
    subject: 'Your order of Ceramic kettle has been received',
    text: 'Thank you for your order of Ceramic kettle. We will email you when it ships.',
    atMs: DEC_22 - 3 * DAY_MS,
  });
  const viewRecent = buildTrackingView(collectTrackers([ordUnquoted, delRecent], DEC_22_SEC, TZ), {}, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false });
  assert.equal(viewRecent.cards.length, 1, 'D1a: delivered + unquoted-subject order fold into 1 card');
  assert.equal(viewRecent.cards[0].group, 'delivered');
  assert.ok(viewRecent.cards[0].tracker.msgIds.includes('d1-ord'), 'D1a: order mail merged into delivered card');

  // D1b: Same pair, but Delivered is >48h old (5d ago) + generic same-shop update without item name -> folds before expiry and retires into closedMailIds!
  const delExpired = rawMail({
    id: 'd1b-del',
    fromName: 'BigShop',
    fromAddr: 'order-update@bigshop.example.com',
    subject: "Delivered: 'Ceramic kettle'",
    text: 'Your parcel was delivered on 17 December.',
    atMs: DEC_22 - 5 * DAY_MS,
  });
  const ordGeneric = rawMail({
    id: 'd1b-ord',
    fromName: 'BigShop Orders',
    fromAddr: 'orders@bigshop.example.com',
    subject: 'Order confirmation from BigShop',
    text: 'Thank you for your order. We are preparing your parcel.',
    atMs: DEC_22 - 7 * DAY_MS,
  });
  const viewExpired = buildTrackingView(collectTrackers([ordGeneric, delExpired], DEC_22_SEC, TZ), {}, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false });
  assert.equal(viewExpired.cards.length, 0, 'D1b: expired delivered order absorbs same-shop item-less order mail before expiry');
  assert.ok(viewExpired.closedMailIds.includes('d1b-ord'), 'D1b: absorbed order mail is in closedMailIds');
  assert.ok(viewExpired.closedMailIds.includes('d1b-del'), 'D1b: delivered mail is in closedMailIds');

  // D2: Order ID: BS-77412 vs #BS-77412 (including when agent leaves leading # on orderNumber)
  const delOrderId = rawMail({
    id: 'd2-del',
    fromName: 'BigShop',
    fromAddr: 'order-update@bigshop.example.com',
    subject: "Delivered: 'Linen apron'",
    text: 'Order ID: BS-77412 has been delivered.',
    atMs: DEC_22 - 1 * DAY_MS,
  });
  const ordHash = rawMail({
    id: 'd2-ord',
    fromName: 'BigShop Dispatch',
    fromAddr: 'dispatch@bigshop.example.com',
    subject: 'Your BigShop dispatch update',
    text: 'Your parcel for Order #BS-77412 is on its way.',
    atMs: DEC_22 - 3 * DAY_MS,
  });
  const agentDel = parseDeliveryResponse(JSON.stringify({
    items: [{ n: 1, isDelivery: true, verdict: 'parcel', kind: 'delivery', merchant: 'BigShop', carrier: '', orderNumber: '#BS-77412', status: 'Delivered', expectedDay: '', item: 'Linen apron' }],
  }), [delOrderId], { timeZone: TZ }).get('d2-del').tracker;
  const parsedOrd = parseTracker(ordHash, ordHash.text, TZ);
  const viewD2 = buildTrackingView([parsedOrd, agentDel], {}, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: true });
  assert.equal(viewD2.cards.length, 1, 'D2: #BS-77412 and BS-77412 fold into 1 delivered card');
  assert.equal(viewD2.cards[0].group, 'delivered');

  // D2b: Subject starting with "Order confirmed" must not stop order-number extraction before the real ref in the body.
  const ordConfirmedSubj = rawMail({
    id: 'd2b-ord',
    fromName: 'BigShop',
    fromAddr: 'orders@bigshop.example.com',
    subject: 'Order confirmed — your BigShop purchase',
    text: 'Thank you for your order. Order #BS-99401 will be packed soon.',
    atMs: DEC_22 - 3 * DAY_MS,
  });
  const delConfirmedSubj = rawMail({
    id: 'd2b-del',
    fromName: 'DPD',
    fromAddr: 'notify@dpd.example.com',
    subject: "Delivered: 'Coffee grinder'",
    text: 'DPD delivered your parcel for Order #BS-99401 on 21 December.',
    atMs: DEC_22 - 1 * DAY_MS,
  });
  const viewD2b = buildTrackingView(collectTrackers([ordConfirmedSubj, delConfirmedSubj], DEC_22_SEC, TZ), {}, { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false });
  assert.equal(viewD2b.cards.length, 1, 'D2b: "Order confirmed" subject still extracts #BS-99401 from body and folds into delivered card');
  assert.equal(viewD2b.cards[0].group, 'delivered');
  assert.ok(viewD2b.cards[0].tracker.msgIds.includes('d2b-ord'));
});

test('Item D (client merge): delivered server card or closedMailIds absorbs orphan mail-only order confirmations so no second raw-subject line appears', async () => {
  // Server produced a Delivered card for 'mail-del-1' (with order BS-77412) and 'mail-del-2' (with item Merino wool beanie, no order number),
  // but did NOT include the earlier order confirmation mails ('mail-ord-1', 'mail-ord-2') in card.tracker.msgIds.
  const srvDelivered1 = rawMail({
    id: 'mail-del-1',
    fromName: 'BigShop',
    fromAddr: 'order-update@bigshop.example.com',
    subject: "Delivered: 'Ceramic kettle'",
    text: 'Your parcel for Order #BS-77412 was delivered on 21 December.',
    atMs: DEC_22 - 1 * DAY_MS,
  });
  const srvDelivered2 = rawMail({
    id: 'mail-del-2',
    fromName: 'BigShop',
    fromAddr: 'order-update@bigshop.example.com',
    subject: "Delivered: 'Merino wool beanie'",
    text: 'Your parcel was delivered on 21 December.',
    atMs: DEC_22 - 1 * DAY_MS,
  });
  const srvExpiredDelivered3 = rawMail({
    id: 'mail-del-3',
    fromName: 'BigShop',
    fromAddr: 'order-update@bigshop.example.com',
    subject: "Delivered: 'Oak cutting board'",
    text: 'Your parcel for Order #BS-88123 was delivered on 17 December.',
    atMs: DEC_22 - 5 * DAY_MS,
  });

  const serverView = buildTrackingView(
    collectTrackers([srvDelivered1, srvDelivered2, srvExpiredDelivered3], DEC_22_SEC, TZ),
    {},
    { nowSec: DEC_22_SEC, timeZone: TZ, hasAi: false },
  );

  // Client inbox contains the delivered mails PLUS orphan order confirmation mails not in server tracker msgIds.
  const uiMails = [
    clientMail({ id: 'mail-del-1', subject: srvDelivered1.subject, text: srvDelivered1.text, atMs: DEC_22 - 1 * DAY_MS }),
    clientMail({
      id: 'mail-ord-1',
      fromName: 'BigShop Orders',
      fromAddr: 'orders@bigshop.example.com',
      subject: 'Order confirmed: your BigShop purchase — #BS-77412',
      text: 'Thank you for your order. Order ref: BS-77412. Estimated delivery 21 December.',
      atMs: DEC_22 - 3 * DAY_MS,
      kind: 'confirmation',
    }),
    clientMail({ id: 'mail-del-2', subject: srvDelivered2.subject, text: srvDelivered2.text, atMs: DEC_22 - 1 * DAY_MS }),
    clientMail({
      id: 'mail-ord-2',
      fromName: 'BigShop Orders',
      fromAddr: 'orders@bigshop.example.com',
      subject: 'Your order of Merino wool beanie has been received',
      text: 'Thank you for ordering Merino wool beanie from BigShop.',
      atMs: DEC_22 - 3 * DAY_MS,
      kind: 'order',
    }),
    clientMail({ id: 'mail-del-3', subject: srvExpiredDelivered3.subject, text: srvExpiredDelivered3.text, atMs: DEC_22 - 5 * DAY_MS }),
    clientMail({
      id: 'mail-ord-3',
      fromName: 'BigShop Orders',
      fromAddr: 'orders@bigshop.example.com',
      subject: 'Order confirmation #BS-88123 from BigShop',
      text: 'Thank you for your order #BS-88123 of Oak cutting board.',
      atMs: DEC_22 - 7 * DAY_MS,
      kind: 'order',
    }),
  ];

  const store = makeStore(uiMails, serverView);
  await store.init();
  store.setSection('mail');
  const model = buildTrackingModel(store.getState(), DEC_22);

  assert.equal(model.today.length, 0, 'no orphan order mail enters Today');
  assert.equal(model.onTheWay.length, 0, 'no orphan order mail creates a second On the way line titled with raw subject');
  assert.equal(model.delivered.length, 2, 'only the 2 recent Delivered server cards appear, never duplicated by raw-subject order confirmations');
  assert.deepEqual(
    model.delivered.map((e) => e.title).sort(),
    ['Ceramic kettle', 'Merino wool beanie'],
  );
  assert.equal(model.byMailId.get('mail-ord-1')?.group, 'delivered');
  assert.equal(model.byMailId.get('mail-ord-2')?.group, 'delivered');
  assert.equal(model.byMailId.get('mail-ord-3')?.group, 'delivered');

  // Mail-only fallback (no server cards): Delivered with quoted item + Ordered with unquoted subject containing item name
  const mailOnly = [
    clientMail({
      id: 'mo-del',
      fromName: 'CraftShop',
      fromAddr: 'updates@craftshop.example.com',
      subject: "Delivered: 'Cast iron skillet'",
      text: 'Your parcel was delivered on 21 December.',
      atMs: DEC_22 - 1 * DAY_MS,
      kind: 'order',
    }),
    clientMail({
      id: 'mo-ord',
      fromName: 'CraftShop Orders',
      fromAddr: 'orders@craftshop.example.com',
      subject: 'Your order of Cast iron skillet has been received',
      text: 'Thank you for your order of Cast iron skillet.',
      atMs: DEC_22 - 3 * DAY_MS,
      kind: 'order',
    }),
  ];
  const store2 = makeStore(mailOnly, { cards: [], closedMailIds: [] });
  await store2.init();
  store2.setSection('mail');
  const model2 = buildTrackingModel(store2.getState(), DEC_22);
  assert.equal(model2.onTheWay.length, 0, 'mail-only: unquoted order merges into delivered order');
  assert.equal(model2.delivered.length, 1, 'mail-only: exactly 1 delivered line');
  assert.equal(model2.delivered[0].title, 'Cast iron skillet');
});
