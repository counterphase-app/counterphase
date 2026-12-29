/**
 * Browser layout test: long (120-char) titles in Tracking rows (Today, On the way, Ordered, Returns, Delivered)
 * and Glance rows truncate cleanly with ellipsis and never overlap or cover the right-hand action button
 * at panel widths from 280px to 480px. Synthetic data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import { createTrackingModule } from '../server/modules/tracking/index.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab, selectPanelMenuItem, showGlanceWidget } from './page-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const DAY_MS = 86_400_000;
const LONG_TITLE_120 = 'Handcrafted Ceramic Pour-Over Coffee Kettle With Extra-Long Goose Neck Spout And Thermometer Lid Edition Number FortyTwo';
assert.ok(LONG_TITLE_120.length >= 120, `fixture title length is ${LONG_TITLE_120.length}`);

async function startLongTitleTrackingServer(t) {
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { type: 'none' },
    interests: { status: 'chosen', topics: [] },
    accounts: 'later',
    feeds: [],
  });
  const nowMs = Date.now();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
  const isoDay = (offsetDays) => {
    const dt = new Date(nowMs + offsetDays * DAY_MS);
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt);
  };

  const seeder = {
    id: 'seed',
    async start(ctx) {
      await ctx.store.upsertItems('mail:demo-home', [
        {
          externalId: 'p-today',
          kind: 'mail',
          sourceLabel: 'Home',
          title: `Ready to collect: ${LONG_TITLE_120}`,
          author: 'Parcel Express <hello@parcelexpress.example.com>',
          sender: 'hello@parcelexpress.example.com',
          excerpt: 'Your parcel is ready to collect at the locker. Collection code: 4471.',
          body: 'Your parcel is ready to collect at the locker. Collection code: 4471.',
          publishedAt: nowMs - 1_800_000,
          extra: {
            category: 'delivery',
            parcelMarkup: { orderNumber: 'PX-10001', expectedUntil: isoDay(0), carrier: 'DPD', status: 'OrderPickupAvailable' },
          },
        },
        {
          externalId: 'p-onway',
          kind: 'mail',
          sourceLabel: 'Home',
          title: `Dispatched: ${LONG_TITLE_120}`,
          author: 'Corner Bookshop <dispatch@cornerbookshop.example.com>',
          sender: 'dispatch@cornerbookshop.example.com',
          excerpt: `Royal Mail has your parcel. Tracking number AB123456789GB. Estimated delivery ${isoDay(3)}.`,
          body: `Royal Mail has your parcel. Tracking number AB123456789GB. Estimated delivery ${isoDay(3)}.`,
          publishedAt: nowMs - 3_600_000,
          extra: {
            category: 'delivery',
            parcelMarkup: { orderNumber: 'CB-20002', expectedUntil: isoDay(3), carrier: 'Royal Mail', status: 'OrderInTransit' },
          },
        },
        {
          externalId: 'p-ordered',
          kind: 'mail',
          sourceLabel: 'Home',
          title: `Ordered: ${LONG_TITLE_120}`,
          author: 'Lamp Studio <orders@lampstudio.example.com>',
          sender: 'orders@lampstudio.example.com',
          excerpt: `Thank you for your order #LS-30003. Expected delivery ${isoDay(4)}.`,
          body: `Thank you for your order #LS-30003. Expected delivery ${isoDay(4)}.`,
          publishedAt: nowMs - 7_200_000,
          extra: {
            category: 'delivery',
            parcelMarkup: { orderNumber: 'LS-30003', expectedUntil: isoDay(4), carrier: 'DPD', status: 'OrderProcessing' },
          },
        },
        {
          externalId: 'p-return',
          kind: 'mail',
          sourceLabel: 'Home',
          title: `Your return label for ${LONG_TITLE_120}`,
          author: 'Nordic Goods <returns@nordicgoods.example.com>',
          sender: 'returns@nordicgoods.example.com',
          excerpt: 'Print your return label for order #NG-40004.',
          body: 'Print your return label for order #NG-40004.',
          publishedAt: nowMs - 10_800_000,
          extra: { category: 'receipt' },
        },
        {
          externalId: 'p-delivered',
          kind: 'mail',
          sourceLabel: 'Home',
          title: `Delivered: ${LONG_TITLE_120}`,
          author: 'Kitchen Shop <delivery@kitchenshop.example.com>',
          sender: 'delivery@kitchenshop.example.com',
          excerpt: 'Your parcel was delivered to your front door with Evri. Tracking number EV9988776655.',
          body: 'Your parcel was delivered to your front door with Evri. Tracking number EV9988776655.',
          publishedAt: nowMs - 14_400_000,
          extra: {
            category: 'delivery',
            parcelMarkup: { orderNumber: 'KS-50005', carrier: 'Evri', status: 'OrderDelivered' },
          },
        },
      ]);
      return {};
    },
  };

  const server = await startServer({
    dataDir,
    port: 0,
    fetchFn: async () => { throw new Error('Network disabled'); },
    modules: [
      seeder,
      choices,
      createAiModule({ detect: async () => ({ clis: [], local: [] }), checkKey: async () => {} }),
      createCalendarModule({ credentials: fakeCredentials() }),
      layout,
      brief,
      createTrackingModule({ timeZone: tz }),
    ],
    refreshInBackground: false,
    onWarning: () => {},
  });
  t.after(() => server.close());
  return server;
}

/** As the resize handle does: the panel has a column of its own, which the list and the reader make room for. */
function setPanelWidth(width) {
  document.querySelector('.app-root').style.setProperty('--pane-panel', `${width}px`);
  const panel = document.querySelector('.ask.panel');
  panel.style.setProperty('--pw', `${width}px`);
  panel.style.width = `${width}px`;
}

test('browser: 120-char titles in Tracking rows never cover action buttons at 280px–480px and clicks execute the action', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const server = await startLongTitleTrackingServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());

  const page = await browser.page(server.url, { width: 1440, height: 900 });
  await page.until(() => document.querySelector('.hd'));

  await openPanelTab(page, 'tracking');
  await page.until(() => document.querySelectorAll('.tracking-panel [data-tracking-card]').length >= 3);

  // Open folded Returns and Delivered sections so every row type is measured.
  for (const action of ['tracking-toggle-returns', 'tracking-toggle-delivered']) {
    const exists = await page.run((a) => Boolean(document.querySelector(`[data-action="${a}"]`)), action);
    if (exists) await page.click(`[data-action="${action}"]`);
  }
  await page.until(() => document.querySelectorAll('.tracking-panel .tr1 .tracking-act-btn').length >= 5);

  for (const width of [280, 330, 480]) {
    await page.run(setPanelWidth, width);
    // Allow layout to settle.
    await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const at = await page.run(() => {
      const box = document.querySelector('.ask.panel').getBoundingClientRect();
      return { width: Math.round(box.width), isInWindow: box.right <= innerWidth + 1 };
    });
    assert.deepEqual(at, { width, isInWindow: true }, `the panel is ${width} wide and all of it is in the window`);

    const report = await page.run(() => {
      const rows = [...document.querySelectorAll('.tracking-panel .tr1')];
      return rows.map((row) => {
        row.scrollIntoView({ block: 'nearest' });
        const card = row.closest('[data-tracking-card]')?.dataset.trackingCard || '';
        const openBtn = row.querySelector('.tr1-open');
        const titleEl = row.querySelector('.tr1-body b');
        const actBtn = row.querySelector('.tracking-act-btn');
        const copyBtn = row.querySelector('.pc1 button');
        const tcard = row.closest('.tcard');
        const openRect = openBtn.getBoundingClientRect();
        const actRect = actBtn.getBoundingClientRect();
        const cx = actRect.left + actRect.width / 2;
        const cy = actRect.top + actRect.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        const hitAct = Boolean(hit && (hit === actBtn || actBtn.contains(hit)));
        let hitCopy = true;
        let copyOverlap = false;
        if (copyBtn) {
          const copyRect = copyBtn.getBoundingClientRect();
          const cHit = document.elementFromPoint(copyRect.left + copyRect.width / 2, copyRect.top + copyRect.height / 2);
          hitCopy = Boolean(cHit && (cHit === copyBtn || copyBtn.contains(cHit)));
          copyOverlap = openRect.right > copyRect.left + 0.5;
        }
        const titleStyle = getComputedStyle(titleEl);
        return {
          card,
          titleLen: titleEl.textContent.trim().length,
          ellipsis: titleStyle.textOverflow === 'ellipsis' && titleStyle.overflowX === 'hidden',
          actWidth: Math.round(actRect.width),
          actHeight: Math.round(actRect.height),
          overlapsAct: openRect.right > actRect.left + 0.5,
          hitAct,
          hitTag: hit ? `${hit.tagName}.${hit.className}` : 'null',
          hitCopy,
          copyOverlap,
          cardOverflow: tcard.scrollWidth > tcard.clientWidth + 1,
        };
      });
    });

    assert.ok(report.length >= 5, `width ${width}: expected at least 5 rows`);
    for (const r of report) {
      assert.equal(r.ellipsis, true, `width ${width} ${r.card}: title must truncate with ellipsis`);
      assert.ok(r.actWidth >= 32 && r.actHeight >= 32, `width ${width} ${r.card}: action button hit area ${r.actWidth}x${r.actHeight} < 32x32`);
      assert.equal(r.overlapsAct, false, `width ${width} ${r.card}: title link overlaps action button`);
      assert.equal(r.hitAct, true, `width ${width} ${r.card}: elementFromPoint hit ${r.hitTag} instead of action button`);
      assert.equal(r.hitCopy, true, `width ${width} ${r.card}: pickup copy button covered`);
      assert.equal(r.copyOverlap, false, `width ${width} ${r.card}: title overlaps pickup copy button`);
      assert.equal(r.cardOverflow, false, `width ${width} ${r.card}: card overflows horizontally`);
    }
  }

  // At 330px wide, clicking the action button on the 120-char On the way row opens its menu and "Not a delivery" removes it.
  await page.run(setPanelWidth, 330);
  const targetId = await page.run(() => document.querySelector('[data-tracking-group="onTheWay"] [data-tracking-card]')?.dataset.trackingCard);
  assert.ok(targetId, 'found an On the way card');
  await page.click(`[data-tracking-card="${targetId}"] .tracking-act-btn`);
  await page.until(() => document.querySelector('[role="menu"]'));
  await selectPanelMenuItem(page, 'Not a delivery');
  await page.until((id) => !document.querySelector(`[data-tracking-card="${id}"]`), targetId);

  // Also check Glance widget row (Countdown with long name) at 330px panel width.
  await openPanelTab(page, 'glance');
  await showGlanceWidget(page, 'Countdown');
  await page.click('[data-action="edit-glance"]');
  await page.click('[data-widget="countdowns"] [data-action="widget-inline-open"]');
  await page.until(() => document.querySelector('form[data-form="glance-countdown-form"]'));
  await page.run(() => {
    const form = document.querySelector('form[data-form="glance-countdown-form"]');
    form.elements.name.value = 'Very Long Milestone Event Title FortyCh';
    form.elements.day.value = '2028-06-15';
  });
  await page.click('form[data-form="glance-countdown-form"] button[type="submit"]');
  await page.until(() => document.querySelector('[data-widget="countdowns"] .widget-row-remove'));
  const glanceRow = await page.run(() => {
    const row = document.querySelector('[data-widget="countdowns"] .widget-item-row');
    const label = row.querySelector('span');
    const btn = row.querySelector('.widget-row-remove');
    const lr = label.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
    return {
      width: Math.round(br.width),
      height: Math.round(br.height),
      overlaps: lr.right > br.left + 0.5,
      hitBtn: Boolean(hit && (hit === btn || btn.contains(hit))),
    };
  });
  assert.ok(glanceRow.width >= 32 && glanceRow.height >= 32, `Glance remove button ${glanceRow.width}x${glanceRow.height} < 32x32`);
  assert.equal(glanceRow.overlaps, false, 'Glance title must not overlap remove button');
  assert.equal(glanceRow.hitBtn, true, 'Glance remove button centre is hittable');
  await page.click('[data-widget="countdowns"] .widget-row-remove');
  await page.until(() => !document.querySelector('[data-widget="countdowns"] .widget-item-row'));

  assert.deepEqual(page.problems, []);
});
