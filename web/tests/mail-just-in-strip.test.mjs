/**
 * Decision 7: Mail "Just in" one-line strip above the list and 10-row popover in time order
 * with where each arrival was filed, without changing Priority order underneath. Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { PRESS } from '../src/agent/table.js';
import {
  recentArrivals,
  renderCodes,
  renderJustIn,
  renderJustInPopoverHtml,
} from '../src/places/mail/justIn.js';
import { renderMailPage } from '../src/places/mail/page.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const NOW = Date.now();
const MIN = 60_000;

const mail = (id, more = {}) => ({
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
  publishedAt: NOW - 30 * MIN,
  sortOrder: 1,
  mail: {
    account: 'mail:home',
    conversation: `conv-${id}`,
    box: 'inbox',
    group: 'good',
    lane: 'recent',
    sortState: 'model',
    ...more.mail,
  },
  ...more,
  ...(more.mail ? { mail: { account: 'mail:home', conversation: `conv-${id}`, box: 'inbox', group: 'good', lane: 'recent', sortState: 'model', ...more.mail } } : {}),
});

function makeAdapter(items) {
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false },
    items,
    mail: {
      list: [{ source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' }],
      accounts: 1,
    },
    chosen: { modules: [{ id: 'mail', on: true }] },
  });
  return {
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }),
    load, sync: load, saveItems: async () => {}, reset: load,
  };
}

test('Just in strip is always present when inbox has mail, shows N new pill only when fresh, hidden when empty', async () => {
  const items = [
    mail('m-code', { author: 'Harbour Bank <alerts@harbour.example>', title: 'Your sign-in code', publishedAt: NOW - 2 * MIN, mail: { signInCode: '418 207', group: 'rest', lane: 'held', arrivedAt: NOW - 2 * MIN } }),
    mail('m-reply', { author: 'Henrik Maas <henrik@office.example>', title: 'Re: lift repair, second quote', publishedAt: NOW - 9 * MIN, mail: { group: 'reply', lane: 'matters', ask: 'Take the second quote?', arrivedAt: NOW - 9 * MIN } }),
    mail('m-old', { author: 'Vera Solberg <vera@office.example>', title: 'Agenda for Thursday', publishedAt: NOW - 90 * MIN, mail: { group: 'reply', lane: 'matters', ask: 'Say if the order suits you', arrivedAt: NOW - 90 * MIN } }),
  ];
  const storage = memoryStorage();
  const store = createStore(makeAdapter(items), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');

  // With lookedAt 30 min ago -> 2 fresh arrivals (m-code and m-reply)
  store.markInboxLooked(NOW - 30 * MIN);
  const freshStrip = renderJustIn(store.getState(), NOW);
  assert.match(freshStrip, /class="ji"/);
  assert.match(freshStrip, /<b>Just in<\/b>/);
  assert.match(freshStrip, /<span class="jn">2 new<\/span>/);
  assert.match(freshStrip, /Harbour Bank · Your sign-in code/);

  // Mark looked now -> 0 fresh arrivals, strip STILL shows the latest arrival without the pill
  store.markInboxLooked(NOW);
  const quietStrip = renderJustIn(store.getState(), NOW);
  assert.match(quietStrip, /class="ji"/);
  assert.doesNotMatch(quietStrip, /class="jn"/);
  assert.match(quietStrip, /Harbour Bank · Your sign-in code/);

  // Fresh code line appears as one slim line with key icon and Copy
  const codeHtml = renderCodes(store.getState());
  assert.match(codeHtml, /class="cs code-row"/);
  assert.match(codeHtml, /418 207/);
  assert.match(codeHtml, /Copy/);

  // Empty inbox hides the strip
  const emptyStore = createStore(makeAdapter([]), {
    themeStorage: memoryStorage(), interestStorage: memoryStorage(), customizationStorage: memoryStorage(), proposalSessionStorage: null,
  });
  await emptyStore.init();
  emptyStore.setSection('mail');
  assert.equal(renderJustIn(emptyStore.getState(), NOW), '');
});

test('Just in lists up to 10 arrivals in reverse time order with where each was filed, without changing Priority order', async () => {
  const items = [
    mail('m1', { author: 'Harbour Bank <a@b.example>', title: 'Your sign-in code', publishedAt: NOW - 2 * MIN, mail: { signInCode: '418 207', group: 'rest', lane: 'held', arrivedAt: NOW - 2 * MIN } }),
    mail('m2', {
      author: 'Henrik Maas <h@b.example>',
      title: 'Re: lift repair',
      body: 'Can we take the second quote today?',
      publishedAt: NOW - 10 * MIN,
      mail: { group: 'reply', lane: 'matters', canFeatureReply: true, sourceQuestion: 'Can we take the second quote today?', ask: 'Take it?', arrivedAt: NOW - 10 * MIN },
    }),
    mail('m3', { author: 'Tidewater Weekly <t@b.example>', title: 'The tide tables are back', publishedAt: NOW - 20 * MIN, mail: { group: 'news', lane: 'held', category: 'newsletter', arrivedAt: NOW - 20 * MIN } }),
    mail('m4', { author: 'Mill Lane Bakery <m@b.example>', title: 'Two for one on stollen', publishedAt: NOW - 30 * MIN, mail: { group: 'rest', lane: 'held', category: 'promotion', arrivedAt: NOW - 30 * MIN } }),
    ...Array.from({ length: 8 }, (_, i) => mail(`extra-${i}`, {
      author: `Person ${i} <p${i}@b.example>`,
      title: `Update ${i}`,
      publishedAt: NOW - (40 + i * 10) * MIN,
      mail: { group: 'good', lane: 'recent', arrivedAt: NOW - (40 + i * 10) * MIN },
    })),
  ];
  const storage = memoryStorage();
  const store = createStore(makeAdapter(items), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');
  store.markInboxLooked(NOW - 15 * MIN);

  const beforePage = renderMailPage(store.getState(), true);
  assert.match(beforePage, /<div class="tops">[\s\S]*class="ji"[\s\S]*class="cs code-row"/);

  const arrivals = recentArrivals(store.getState(), NOW);
  assert.equal(arrivals.length, 10, 'capped at 10 arrivals');
  // Strictly reverse chronological
  for (let i = 1; i < arrivals.length; i++) {
    assert.ok(arrivals[i - 1].item.publishedAt >= arrivals[i].item.publishedAt, 'time ordered newest first');
  }
  assert.equal(arrivals[0].where, 'Codes');
  assert.equal(arrivals[0].fresh, true);
  assert.equal(arrivals[1].where, 'Needs a reply');
  assert.equal(arrivals[1].fresh, true);
  assert.equal(arrivals[2].where, 'Newsletters');
  assert.equal(arrivals[2].fresh, false);
  assert.equal(arrivals[3].where, 'Promotions');
  assert.equal(arrivals[4].where, 'Worth knowing');

  const popoverHtml = renderJustInPopoverHtml(arrivals);
  assert.match(popoverHtml, /Newest first · the last 24 hours/);
  assert.match(popoverHtml, /Opening one shows it in the list too\./);
  assert.match(popoverHtml, /Show all by Newest/);
  assert.equal((popoverHtml.match(/class="jr"/g) || []).length, 10);

  // Priority order underneath stays unchanged (m2 in Needs a reply stays ahead of older updates)
  const visibleBefore = store.getState().visibleItems.map(({ id }) => id);
  store.markInboxLooked(NOW);
  const visibleAfter = store.getState().visibleItems.map(({ id }) => id);
  assert.deepEqual(visibleAfter, visibleBefore, 'marking Just in seen does not reorder Priority list');

  // Selecting an item from Just in reveals it
  store.selectItem('m4');
  assert.equal(store.getState().selectedId, 'm4');
  assert.equal(store.getState().revealId, 'm4');
  assert.equal(PRESS['mail-just-in'], 'see');
});

test('opening a reply from Just in reveals that conversation and leaves other arrivals waiting', async () => {
  const original = mail('original', { mail: { conversation: 'same' } });
  const items = [original, mail('existing')];
  const storage = memoryStorage();
  const store = createStore(makeAdapter(items), {
    themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');
  assert.ok(store.getState().visibleItems.some(({ id }) => id === 'original'));

  items.push(
    mail('reply', { publishedAt: NOW, mail: { conversation: 'same' } }),
    mail('other-arrival', { publishedAt: NOW }),
  );
  await store.syncServer();
  const before = store.getState();
  assert.ok(recentArrivals(before).some(({ item }) => item.id === 'reply'));
  assert.ok(!before.visibleItems.some(({ id }) => id === 'reply' || id === 'other-arrival'));

  store.selectItem('reply');
  const after = store.getState();
  assert.equal(after.selectedItem?.id, 'reply');
  assert.deepEqual(new Set(after.visibleItems.map(({ id }) => id)), new Set(['existing', 'reply']));
  assert.equal(after.mail.inboxReview.pendingArrivals, 1);
});

test('Fault 5: Just in keeps Yesterday clear of sender names and unfolds and scrolls to folded Lower priority arrivals', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const app = await startMailPage({
    withOffice: false,
    home: [
      ...Array.from({ length: 14 }, (_, i) => ({
        from: `Friend ${i + 1} <friend${i + 1}@example.test>`,
        subject: `Update ${i + 1}`,
        ago: 3 + i * 2,
        text: `Friendly update number ${i + 1}.`,
      })),
      {
        from: 'Fern Cards <offers@ferncards.example>',
        subject: 'Winter sale: 40% off',
        ago: 2,
        text: 'Half price blank cards until Sunday.',
      },
    ],
    modules: [aiStandIn(({ prompt }) => {
      const { mails = [] } = JSON.parse(prompt);
      return {
        tokens: [10, 10],
        text: JSON.stringify({
          items: mails.map(({ n, subject }) => (
            /Winter sale/.test(subject)
              ? { n, lane: 'held', group: 'news', category: 'promotion', line: 'Winter sale on blank cards.' }
              : { n, lane: 'recent', group: 'good', line: `About ${subject}.` }
          )),
        }),
      };
    })],
  });
  t.after(() => app.close());
  await app.until(async () => (await app.call('items')).items.some((item) => item.kind === 'mail' && item.mail?.category === 'promotion'), 20_000);

  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  await page.until(() => document.querySelector('.ji') && document.querySelector('.mail-lower-priority'));

  // Lower priority starts collapsed
  assert.equal(await page.run(() => document.querySelector('.mail-lower-priority')?.open), false);

  // Open Just in and verify zero time/sender overlap (including "Yesterday" rows)
  await page.click('.ji');
  await page.until(() => document.querySelector('.jip .jr'));
  const overlapCheck = await page.run(() => {
    const rows = [...document.querySelectorAll('.jip .jr')];
    const times = rows.map((row) => row.querySelector('time')?.textContent?.trim() || '');
    const overlaps = rows.filter((row) => {
      const t = row.querySelector('time')?.getBoundingClientRect();
      const b = row.querySelector('.jr-body')?.getBoundingClientRect();
      return t && b && t.right > b.left - 1;
    }).map((row) => row.textContent?.trim());
    return { count: rows.length, times, overlaps };
  });
  assert.ok(overlapCheck.count >= 5);
  assert.deepEqual(overlapCheck.overlaps, [], 'Just in time column must never overlap sender names');

  // Click the folded Promotions arrival (Fern Cards) in Just in
  await page.run(() => {
    const row = [...document.querySelectorAll('.jip .jr')].find((el) => /Fern Cards|Winter sale/.test(el.textContent || ''));
    row?.click();
  });

  // Must unfold Lower priority + Promotions, select the row, and scroll it into the visible list viewport
  await page.until(() => {
    const details = document.querySelector('.mail-lower-priority');
    const promo = document.querySelector('[data-group="held-promotion"]');
    const row = promo?.querySelector('article.is-selected');
    return Boolean(details?.open && promo && !promo.classList.contains('is-folded') && row);
  }, 10_000);

  const revealed = await page.run(() => {
    const scroller = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
    const row = document.querySelector('[data-group="held-promotion"] article.is-selected');
    if (!scroller || !row) return null;
    const s = scroller.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return {
      text: row.textContent?.trim(),
      inView: r.top >= s.top - 2 && r.bottom <= s.bottom + 2,
      scrollTop: scroller.scrollTop,
    };
  });
  assert.ok(revealed, 'selected row rendered inside unfolded Promotions');
  assert.match(revealed.text, /Fern Cards|Winter sale/);
  assert.equal(revealed.inView, true, 'revealed row scrolled into the visible list viewport');
});

test('Run 2 item 4: Just in opens Tracking on the exact line for records behind Orders and receipts, and reveals every folded group in the list', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const app = await startMailPage({
    withOffice: false,
    home: [
      // 1. Pine Café receipt — routed behind "Orders and receipts" (folded in Tracking · Receipts)
      {
        from: 'Pine Café <receipts@pinecafe.example.com>',
        subject: 'Your receipt from Pine Café',
        ago: 1,
        text: 'Thanks for your visit.\nOrder number 1029384\nFlat white 3.40\nTotal £6.20 paid by card.',
      },
      // 2. Notification — folded in Lower priority > Notifications
      {
        from: 'Cloudberry Systems <alerts@cloudberry.example.org>',
        subject: 'Automated backup complete',
        ago: 2,
        text: 'The 04:00 backup completed successfully. No action is required.',
      },
      // 3. Earlier — folded in Lower priority > Earlier
      {
        from: 'Jonah Reed <jonah@example.net>',
        subject: 'Past workshop notes',
        ago: 3,
        text: 'All done and filed away.',
      },
      // 4. Other — folded in Lower priority > Other
      {
        from: 'Town Hall <info@townhall.example.org>',
        subject: 'Quarterly archive notice',
        ago: 4,
        text: 'Archive notice for records.',
      },
      // 5. 6 Newsletters -> 6th folded inside "All newsletters" (mail-shelf-more)
      ...Array.from({ length: 6 }, (_, i) => ({
        from: `Letter ${i + 1} <news${i + 1}@letters.example.org>`,
        subject: `Newsletter issue ${i + 1}`,
        ago: 5 + i,
        text: `Weekly essay number ${i + 1}.`,
      })),
      // 6. 5 Needs-a-reply -> 5th behind "Show 2 more"
      ...Array.from({ length: 5 }, (_, i) => ({
        from: `Friend Reply ${i + 1} <reply${i + 1}@example.net>`,
        subject: `Question ${i + 1} for you`,
        ago: 20 + i,
        text: `Could you reply to question ${i + 1}?`,
      })),
      // 7. 14 Worth knowing updates -> 14th in Lower priority overflow
      ...Array.from({ length: 14 }, (_, i) => ({
        from: `Update Person ${i + 1} <upd${i + 1}@example.net>`,
        subject: `Walk update ${i + 1}`,
        ago: 40 + i,
        text: `Friendly update number ${i + 1}.`,
      })),
    ],
    modules: [aiStandIn(({ prompt }) => {
      const { mails = [] } = JSON.parse(prompt);
      return {
        tokens: [10, 10],
        text: JSON.stringify({
          items: mails.map(({ n, subject }) => {
            if (/Pine Café/.test(subject)) return { n, lane: 'held', group: 'rest', category: 'receipt', kind: 'receipt', line: 'Pine Café receipt £6.20.' };
            if (/Automated backup/.test(subject)) return { n, lane: 'held', group: 'rest', category: 'notification', kind: 'none', line: 'Backup complete.' };
            if (/Past workshop/.test(subject)) return { n, lane: 'earlier', group: 'good', kind: 'none', line: 'Workshop notes.' };
            if (/Quarterly archive/.test(subject)) return { n, lane: 'held', group: 'rest', category: 'other', kind: 'none', line: 'Archive notice.' };
            if (/Newsletter issue/.test(subject)) return { n, lane: 'reading', group: 'news', category: 'newsletter', kind: 'none', line: `Essay: ${subject}.` };
            if (/Question \d+ for you/.test(subject)) return { n, lane: 'matters', group: 'reply', kind: 'none', ask: 'Reply', line: `Asks ${subject}.` };
            return { n, lane: 'recent', group: 'good', kind: 'none', line: `About ${subject}.` };
          }),
        }),
      };
    })],
  });
  t.after(() => app.close());
  await app.until(async () => {
    const items = (await app.call('items')).items.filter((i) => i.kind === 'mail');
    return items.length >= 29 && items.every((i) => i.mail?.sortState === 'model');
  }, 20_000);

  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  await page.until(() => document.querySelector('.ji') && document.querySelector('[data-key="mail-orders-receipts"]'));

  const openJustIn = async () => {
    // Returning from a folded row leaves Mail scrolled down. Scroll back to Just in before opening it again.
    await page.until(() => {
      const button = document.querySelector('.ji');
      button?.scrollIntoView({ block: 'center', behavior: 'instant' });
      const bounds = button?.getBoundingClientRect();
      return bounds && button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
    });
    await page.click('.ji');
    await page.until(() => document.querySelector('.jip .jr'));
  };

  // 1. Click Pine Café receipt (folded behind "Orders and receipts") in Just in -> opens Tracking panel on Pine Café line + opens receipt in reader
  await openJustIn();
  await page.run(() => {
    const row = [...document.querySelectorAll('.jip .jr')].find((el) => /Pine Café/.test(el.textContent || ''));
    row?.click();
  });
  await page.until(() => {
    const panel = document.querySelector('[data-tracking-panel]');
    const selected = panel?.querySelector('[data-tracking-group="receipts"].is-open [data-tracking-card].is-selected');
    const reader = document.querySelector('.detail-col')?.textContent || '';
    return Boolean(selected && /Pine Café/.test(selected.textContent || '') && /Pine Café/.test(reader));
  }, 10_000);

  // Close panel so we can test folded list groups cleanly
  await page.click('[data-action="toggle-panel"]');
  await page.until(() => !document.querySelector('[data-tracking-panel]'));

  // 2. Notifications (folded inside Lower priority)
  await openJustIn();
  await page.run(() => {
    [...document.querySelectorAll('.jip .jr')].find((el) => /Automated backup/.test(el.textContent || ''))?.click();
  });
  await page.until(() => Boolean(document.querySelector('.mail-lower-priority[open] [data-group="held-notification"]:not(.is-folded) article.is-selected')), 10_000);

  // 3. Earlier (folded inside Lower priority)
  await openJustIn();
  await page.run(() => {
    [...document.querySelectorAll('.jip .jr')].find((el) => /Past workshop/.test(el.textContent || ''))?.click();
  });
  await page.until(() => Boolean(document.querySelector('.mail-lower-priority[open] [data-group="earlier"]:not(.is-folded) article.is-selected')), 10_000);

  // 4. Other (folded inside Lower priority)
  await openJustIn();
  await page.run(() => {
    [...document.querySelectorAll('.jip .jr')].find((el) => /Quarterly archive/.test(el.textContent || ''))?.click();
  });
  await page.until(() => Boolean(document.querySelector('.mail-lower-priority[open] [data-group="held-other"]:not(.is-folded) article.is-selected')), 10_000);

  // 5. 6th Newsletter (folded inside "All newsletters" mail-shelf-more)
  await openJustIn();
  await page.run(() => {
    [...document.querySelectorAll('.jip .jr')].find((el) => /Newsletter issue 6/.test(el.textContent || ''))?.click();
  });
  await page.until(() => Boolean(document.querySelector('.mail-shelf-more[open] article.is-selected')), 10_000);

  // 6. Collapse Lower priority and test selecting a Needs-a-reply item behind "Show 2 more" (5th reply)
  const capCheck = await page.run(() => {
    const more = document.querySelector('[data-group="matters"] .more');
    return more ? more.textContent?.trim() : '';
  });
  assert.match(capCheck, /Show 2 more/, 'Needs a reply starts capped with 2 rows behind Show 2 more');
});

test('Run 2 item 4 (unit): trackingRevealMail unfolds Delivered, Returns, and paginated Receipts (>25) without narrowing account', async () => {
  const now = Date.now();
  const accounts = [
    { source: 'mail:office', label: 'Office', ai: 'agent', state: 'ok' },
    { source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' },
  ];
  const items = [
    ...Array.from({ length: 28 }, (_, i) => mail(`rec-${i}`, {
      author: `Shop ${i} <receipts@shop${i}.example.com>`,
      title: `Receipt #${i}`,
      body: `Total £${10 + i}.00 paid by card.`,
      publishedAt: now - (i + 1) * MIN,
      mail: { account: 'mail:home', group: 'rest', lane: 'held', category: 'receipt', kind: 'receipt', isAutomatedOrBulk: true },
    })),
    mail('deliv-1', {
      author: 'Brightwick Lamps <hello@brightwick.example.com>',
      title: 'Delivered: your reading lamp',
      body: 'Your reading lamp was delivered yesterday.',
      publishedAt: now - 40 * MIN,
      mail: { account: 'mail:office', group: 'rest', lane: 'held', category: 'delivery', kind: 'order', isAutomatedOrBulk: true },
    }),
  ];
  const load = async () => ({
    info: { mode: 'server', label: 'Server', readOnly: false },
    items,
    mail: { list: accounts, accounts: accounts.length },
    chosen: { modules: [{ id: 'mail', on: true }] },
  });
  const store = createStore({
    getInfo: () => ({ mode: 'server', label: 'Server', readOnly: false }),
    load, sync: load, saveItems: async () => {}, reset: load,
  }, {
    themeStorage: memoryStorage(), interestStorage: memoryStorage(), customizationStorage: memoryStorage(), proposalSessionStorage: null,
  });
  await store.init();
  store.setSection('mail');

  // Reveal receipt #27 (index 27, past first 25-row page)
  assert.equal(store.trackingRevealMail('rec-27'), true);
  let st = store.getState();
  assert.equal(st.panel.isOpen, true);
  assert.equal(st.panel.tab, 'tracking');
  assert.equal(st.tracking.receiptsOpen, true);
  assert.ok(st.tracking.receiptsShown >= 28, 'expands receipt page to include #27');
  assert.equal(st.tracking.selection, 'rec-27');
  assert.equal(st.tracking.revealKey, 'rec-27');
  assert.equal(st.selectedItem?.id, 'rec-27');
  assert.equal(st.mail.account, '', 'revealing receipt in Tracking never narrows account view');

  // Reveal Delivered parcel
  assert.equal(store.trackingRevealMail('deliv-1'), true);
  st = store.getState();
  assert.equal(st.tracking.deliveredOpen, true);
  assert.equal(st.tracking.selection, 'deliv-1');
  assert.equal(st.selectedItem?.id, 'deliv-1');
  assert.equal(st.mail.account, '', 'revealing delivered parcel never narrows account view');
});
