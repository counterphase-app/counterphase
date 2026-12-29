/**
 * Browser verification (desktop + 390x844 mobile dpr 2) for Parcel Tracking panel & Brief deliveries.
 * Uses Chrome headless via tests/browser.mjs (--use-mock-keychain --password-store=basic).
 * Synthetic data only; zero external network requests. Optional screenshots to /tmp via TRACKING_SHOTS=1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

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
import { startMailPage } from './mail-page-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const SHOTS = process.env.TRACKING_SHOTS === '1';

async function startTrackingPageServer(t) {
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
          externalId: 'p-late',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Order LS-7781 dispatched',
          author: 'Lamp Studio <hello@lampstudio.example.com>',
          sender: 'hello@lampstudio.example.com',
          excerpt: `Your parcel left our warehouse with DPD. Estimated delivery ${isoDay(-1)}.`,
          body: `Your parcel left our warehouse with DPD. Estimated delivery ${isoDay(-1)}.`,
          publishedAt: nowMs - 2 * DAY_MS,
          extra: {
            category: 'delivery',
            parcelMarkup: { item: 'Brass desk lamp', orderNumber: 'LS-7781', expectedUntil: isoDay(-1), carrier: 'DPD', status: 'OrderInTransit' },
          },
        },
        {
          externalId: 'p-today',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Order PX-55120 is out for delivery',
          author: 'Parcel Express <hello@parcelexpress.example.com>',
          sender: 'hello@parcelexpress.example.com',
          excerpt: 'Your parcel is with DPD and arriving today between 12:00 and 14:00.',
          body: 'Your parcel is with DPD and arriving today between 12:00 and 14:00.',
          publishedAt: nowMs,
          extra: {
            category: 'delivery',
            trackLink: 'https://parcelexpress.example.com/track/PX-55120',
            parcelMarkup: { item: 'Blue wool jumper', orderNumber: 'PX-55120', expectedUntil: isoDay(0), carrier: 'DPD', status: 'OrderInTransit' },
          },
        },
        {
          externalId: 'p-later',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Order CB-48213 dispatched',
          author: 'Corner Bookshop <news@cornerbookshop.example.com>',
          sender: 'news@cornerbookshop.example.com',
          excerpt: `Royal Mail has your parcel. Estimated delivery ${isoDay(3)}.`,
          body: `Royal Mail has your parcel. Estimated delivery ${isoDay(3)}.`,
          publishedAt: nowMs - DAY_MS,
          extra: {
            category: 'delivery',
            parcelMarkup: { item: 'Hardcover atlas', orderNumber: 'CB-48213', expectedUntil: isoDay(3), carrier: 'Royal Mail', status: 'OrderInTransit' },
          },
        },
        {
          externalId: 'p-delivered',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Order GC-3301 delivered',
          author: 'Garden Centre <orders@gardencentre.example.com>',
          sender: 'orders@gardencentre.example.com',
          excerpt: 'Royal Mail delivered your parcel this morning.',
          body: 'Royal Mail delivered your parcel this morning.',
          publishedAt: nowMs - 5 * HOUR_MS,
          extra: { category: 'delivery' },
        },
        {
          externalId: 'p-return',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Your return label',
          author: 'Outdoor Kit <returns@outdoorkit.example.com>',
          sender: 'returns@outdoorkit.example.com',
          excerpt: 'Print your return label for order OK-99812.',
          body: 'Print your return label for order OK-99812.',
          publishedAt: nowMs - 6 * HOUR_MS,
          extra: { category: 'receipt' },
        },
        {
          externalId: 'ordinary-1',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Tea on Sunday afternoon',
          author: 'Alex <alex@friends.example.com>',
          sender: 'alex@friends.example.com',
          excerpt: 'Let us know if Sunday around 3 works.',
          body: 'Let us know if Sunday around 3 works.',
          publishedAt: nowMs - 3 * HOUR_MS,
        },
      ]);
      return {
        needs({ items }) {
          return items.filter(({ title }) => title === 'Tea on Sunday afternoon').map(({ id, title }) => (
            { id: 'ordinary-need', kind: 'mail', item: id, title }
          ));
        },
      };
    },
  };

  const server = await startServer({
    dataDir,
    port: 0,
    fetchFn: async () => { throw new Error('Network disabled'); },
    modules: [seeder, choices, createAiModule({ detect: async () => ({ clis: [], local: [] }), checkKey: async () => {} }), createCalendarModule({ credentials: fakeCredentials() }), layout, brief, createTrackingModule({ timeZone: tz })],
    refreshInBackground: false,
    onWarning: () => {},
  });
  t.after(() => server.close());
  return server;
}

async function openUpcoming(page) {
  await page.click('[data-action="pick-calendar-view"]');
  await page.until(() => [...document.querySelectorAll('.pop button')].some(({ textContent }) => textContent.trim() === 'Upcoming'));
  await page.run(() => [...document.querySelectorAll('.pop button')].find(({ textContent }) => textContent.trim() === 'Upcoming').click());
  await page.until(() => document.querySelector('.cal.is-upcoming .cal-focus'));
}

test('Tracking panel and Brief deliveries work cleanly on desktop (1280x860)', { skip: NO_BROWSER }, async (t) => {
  const server = await startTrackingPageServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());

  const desktop = await browser.page(server.url, { width: 1280, height: 860, isDark: false, isPhone: false, scale: 2 });
  try {
    await desktop.until(() => document.querySelector('.bd-track .tk'));
    const briefRows = await desktop.run(() => [...document.querySelectorAll('.bd-track .tk')].map(({ dataset }) => dataset.id));
    assert.equal(briefRows.length, 2, 'Brief shows both parcels in Tracking Today');
    const centre = await desktop.run(() => document.querySelector('.bd-centre').textContent);
    assert.match(centre, /Tea on Sunday afternoon/);
    assert.doesNotMatch(centre, /PX-55120|GC-3301/);

    // Switch side panel to Tracking tab
    await desktop.click('.bd-track .bd-all');
    await desktop.until(() => document.querySelector('[data-tracking-panel]'));
    const groups = await desktop.run(() => [...document.querySelectorAll('[data-tracking-group]')].map((el) => el.dataset.trackingGroup));
    assert.deepEqual(groups, ['today', 'onTheWay', 'returns', 'delivered']);
    const todayRows = await desktop.run(() => [...document.querySelectorAll('[data-tracking-group="today"] [data-tracking-card]')].map(({ dataset }) => dataset.trackingCard));
    assert.deepEqual(briefRows, todayRows);

    // Late failsafe bar renders
    const hasLateBar = await desktop.run(() => Boolean(document.querySelector('[data-tracking-late-bar]')));
    assert.equal(hasLateBar, true);

    // Delivered group starts collapsed, expands on click
    const deliveredBefore = await desktop.run(() => document.querySelector('[data-tracking-group="delivered"] [data-tracking-card]') !== null);
    assert.equal(deliveredBefore, false);
    await desktop.click('[data-action="tracking-toggle-delivered"]');
    await desktop.until(() => document.querySelector('[data-tracking-group="delivered"] [data-tracking-card]'));

    if (SHOTS) {
      await desktop.picture(path.join('/tmp', 'parcel-tracking-1280-light.png'));
      await desktop.media({ 'prefers-color-scheme': 'dark', 'prefers-reduced-motion': 'reduce' });
      await desktop.run(() => document.documentElement.setAttribute('data-theme', 'black'));
      await desktop.picture(path.join('/tmp', 'parcel-tracking-1280-dark.png'));
      await desktop.run(() => document.documentElement.setAttribute('data-theme', 'light'));
      await desktop.media({ 'prefers-color-scheme': 'light', 'prefers-reduced-motion': 'reduce' });
    }

    // Mark late parcel delivered via failsafe button -> Undo bar appears -> Undo restores it
    await desktop.click('[data-tracking-late-bar] [data-action="tracking-received"]');
    await desktop.until(() => document.querySelector('[data-tracking-undo]'));
    await desktop.click('[data-action="tracking-undo"]');
    await desktop.until(() => document.querySelector('[data-tracking-late-bar]'));

    // Calendar shows parcels on their day at 1280 light
    await desktop.click('[data-action="nav"][data-section="event"]');
    await openUpcoming(desktop);
    const calHasParcel = await desktop.run(() => (document.querySelector('.cal')?.textContent || '').includes('Blue wool jumper'));
    assert.equal(calHasParcel, true, 'Calendar shows parcel on its day');
    if (SHOTS) {
      await desktop.picture(path.join('/tmp', 'parcel-tracking-calendar-1280-light.png'));
    }

    const desktopOverflow = await desktop.run(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(desktopOverflow <= 1, `Desktop horizontal overflow: ${desktopOverflow}`);
    assert.deepEqual(desktop.problems, [], `Desktop browser errors: ${desktop.problems.join('; ')}`);
  } finally {
    await desktop.close();
  }
});

test('Tracking panel, Brief deliveries and Calendar work cleanly at 390x844 mobile (dpr 2)', { skip: NO_BROWSER }, async (t) => {
  const server = await startTrackingPageServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());

  const mobile = await browser.page(server.url, { width: 390, height: 844, isDark: false, isPhone: true, scale: 2 });
  try {
    await mobile.until(() => document.querySelector('.bd-track .tk'));
    const mobileBriefOverflow = await mobile.run(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileBriefOverflow <= 1, `Mobile Brief overflow at 390px: ${mobileBriefOverflow}`);

    // Clicking a Brief delivery row opens the Tracking panel
    await mobile.click('.bd-track .tk:not(.wide-only)');
    await mobile.until(() => document.querySelector('[data-tracking-panel]'));
    await mobile.click('[data-action="tracking-toggle-delivered"]');
    await mobile.until(() => document.querySelector('[data-tracking-group="delivered"] [data-tracking-card]'));

    const mobilePanelOverflow = await mobile.run(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobilePanelOverflow <= 1, `Mobile Tracking panel overflow at 390px: ${mobilePanelOverflow}`);

    // Verify no unlabelled check/close circles in card actions; single ... menu carries "Track on ..."
    const onlyMore = await mobile.run(() => {
      const acts = document.querySelectorAll('[data-tracking-card] .tracking-act-btn');
      return acts.length > 0 && [...acts].every((btn) => btn.dataset.action === 'tracking-more');
    });
    assert.equal(onlyMore, true, 'Only the ... menu button should sit in card actions');
    await mobile.click('[data-tracking-group="today"] [data-tracking-card]:nth-of-type(2) [data-action="tracking-more"]');
    await mobile.until(() => [...document.querySelectorAll('.pop button, [role="menuitem"]')].some((b) => /Track on /.test(b.textContent || '')));
    await mobile.press('Escape');

    if (SHOTS) {
      await mobile.run(() => { const b = document.querySelector('#panel-body'); if (b) b.scrollTop = 0; });
      await mobile.picture(path.join('/tmp', 'parcel-tracking-390-panel.png'));
    }

    // Close panel and navigate to Calendar at 390x844 light
    await mobile.click('[data-action="toggle-panel"]');
    await mobile.until(() => !document.querySelector('[data-tracking-panel]'));
    await mobile.run(() => {
      const calBtn = document.querySelector('[data-action="nav"][data-section="event"]');
      if (calBtn) calBtn.click();
    });
    // On mobile bottom nav, Calendar may be in the "More" menu if not pinned; navigate via hash if needed
    const hasCal = await mobile.run(() => Boolean(document.querySelector('.cal')));
    if (!hasCal) {
      await mobile.run(() => { location.hash = '#event'; });
    }
    await mobile.until(() => document.querySelector('.cal'));
    await openUpcoming(mobile);
    const mobileCalParcel = await mobile.run(() => (document.querySelector('.cal')?.textContent || '').includes('Blue wool jumper'));
    assert.equal(mobileCalParcel, true, 'Mobile Calendar shows parcel on its day');
    const mobileCalOverflow = await mobile.run(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileCalOverflow <= 1, `Mobile Calendar overflow at 390px: ${mobileCalOverflow}`);

    if (SHOTS) {
      await mobile.picture(path.join('/tmp', 'parcel-tracking-calendar-390-light.png'));
    }

    assert.deepEqual(mobile.problems, [], `Mobile browser errors: ${mobile.problems.join('; ')}`);
  } finally {
    await mobile.close();
  }
});

test('Tracking opens exact archived mail on a phone and leaves the sheet open if it cannot load', { skip: NO_BROWSER }, async (t) => {
  let cards = [];
  const tracking = {
    id: 'tracking',
    async start() {
      return { status: () => ({ cards, groups: [{ group: 'arriving', cards }], dueToday: [] }) };
    },
  };
  const app = await startMailPage({ modules: [tracking] });
  t.after(() => app.close());
  const archived = await app.until(async () => (await app.call('mail/list?box=archive')).items.find(({ title }) => title === 'Keys of the boat shed'));
  const account = archived.mail.account;
  const card = (id, msgId) => ({
    id, group: 'arriving', title: id, stages: [], tracker: { msgId, sourceId: account },
  });
  cards = [card('Unavailable', 'missing-mail'), card('Archived parcel', archived.id)];
  await assert.rejects(app.call(`mail/message?id=${encodeURIComponent(archived.id)}&item=1&source=mail%3Awrong`), { status: 404 });

  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 390, height: 844,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
      const fetchReal = window.fetch;
      window.fetch = async (url, options) => {
        const address = new URL(url, location.href);
        const answer = await fetchReal(url, options);
        if (address.pathname !== '/api/mail/list' || address.searchParams.get('box') !== 'archive' || !answer.ok) return answer;
        const list = await answer.json();
        list.items = list.items.filter(({ id }) => id !== ${JSON.stringify(archived.id)});
        return Response.json(list);
      };`,
  });
  await page.until(() => document.querySelector('.tab[data-section="mail"], .cal, .item-card'));
  await page.press('}', { shift: true });
  await page.until(() => document.querySelector('[data-tracking-panel]'));
  const open = (id) => page.click(`.tracking-card-main[data-id="${id}"]`);
  await open('Unavailable');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Try again'));
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-tracking-panel]'))), true);

  await open('Archived parcel');
  await page.until(() => !document.querySelector('[data-tracking-panel]')
    && document.querySelector('.detail-title')?.textContent.includes('Keys of the boat shed')
    && document.querySelector('.mail-text')?.textContent.includes('behind the door'));
  assert.equal(await page.run(() => document.querySelector('.detail-col').closest('[data-part="reader"]').inert), false);
  assert.equal(await page.run(() => new URLSearchParams(location.search).get('show')), 'done');
  assert.equal(await page.run(() => document.activeElement.matches('.back-pill')), true);
});
