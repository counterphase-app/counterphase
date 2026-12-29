import test from 'node:test';
import assert from 'node:assert/strict';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab } from './page-helpers.mjs';
import { aiStandIn, letter, startMailPage } from './mail-page-helpers.mjs';

// Test 8, Marc's first finding: in Priority, E on a row under Worth knowing selected a mail further down instead of the
// row below it. A mail set like the tester's: people who wait for an answer, mail worth knowing of several kinds (in an
// order of their own, not by time), a run of the same alert, and mail of lower priority.
const person = (from, subject, ago, text = 'Just so you know.') => ({ from, subject, ago, text });
const ASKS = [
  person('Odile Farrow <odile@farrow.example>', 'Can you take the stall on Friday?', 1, 'Could you take 13:00 to 16:00 on Friday?'),
  person('Tomas Wrenfield <tomas@wrenfield.example>', 'Which worktop?', 3, 'Oak or ash for the worktop? I need to know by Thursday.'),
  person('Nadia Corwell <nadia@corwell.example>', 'Sunday?', 5, 'Shall I bring the letter on Sunday?'),
];
const KNOWING = [
  person('Harbour Library <desk@harbourlibrary.example>', 'Your reservation is ready', 2),
  person('East Pool <lessons@eastpool.example>', 'Lesson moves to lane 4', 9),
  { ...person('Ines Lark <ines@lark.example>', 'Photos from the weekend', 4.5), headers: { 'Message-ID': '<photos@lark.example>' } },
  // The same conversation, answered: one row on screen, for its newest message.
  { ...person('Ines Lark <ines@lark.example>', 'Re: Photos from the weekend', 4, 'And the rest of them.'), headers: { 'Message-ID': '<photos-2@lark.example>', 'In-Reply-To': '<photos@lark.example>', References: '<photos@lark.example>' } },
  person('Bram Holt <bram@holt.example>', 'Back from the coast', 12),
  person('Wren House <hello@wrenhouse.example>', 'Opening hours over the holidays', 6),
  person('Pine Court <office@pinecourt.example>', 'Bins on Monday', 7),
  // An account security notice stands first under Worth knowing, whatever its time.
  person('Fernbank <security@fernbank.example>', 'New sign-in to your account', 10, 'Someone signed in from a new device.'),
];
const ALERTS = Array.from({ length: 5 }, (_, n) => person('Nook Parcels <parcels@nook.example>', 'Parcel needs a delivery choice', 0.5 + n, 'Choose a day.'));
// The same notice four times, between the others in time: one row on screen ("4 similar").
const NOTICES = [2.5, 5.5, 8.5, 11.5].map((ago) => person('Fernbank <alerts@fernbank.example>', 'Your statement is ready', ago, 'Your monthly statement is ready to view.'));
const LOWER = [
  person('Shop offers <offers@shop.example>', 'Flash sale on shoes', 8, 'Use this voucher.'),
  person('Shop offers <offers@shop.example>', 'Weekly clearance', 30, 'Use this voucher.'),
];
const sortOf = (subject) => ASKS.some((one) => one.subject === subject) ? { group: 'reply', category: 'other', line: 'Asks you something.' }
  : ALERTS.some((one) => one.subject === subject) ? { group: 'good', category: 'notification', line: 'Choose a day.' }
    : LOWER.some((one) => one.subject === subject) ? { group: 'news', category: 'promotion', line: 'An offer.' }
      : NOTICES.some((one) => one.subject === subject) ? { group: 'good', category: 'notification', line: 'A statement.' }
        : { group: 'good', category: 'other', line: 'Worth knowing.' };

const ALL = [...ASKS, ...KNOWING, ...NOTICES, ...ALERTS, ...LOWER];

async function open(t, { before = '' } = {}) {
  const app = await startMailPage({
    home: ALL,
    withOffice: false,
    modules: [aiStandIn(({ prompt }) => {
      const { mails = [] } = JSON.parse(prompt);
      return { tokens: [10, 10], text: JSON.stringify({ items: mails.map(({ n, subject }) => ({ n, ...sortOf(subject) })) }) };
    })],
  });
  t.after(() => app.close());
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); ${before}` });
  await page.until(() => document.querySelectorAll('[data-action="select-item"]').length >= 10);
  return { app, page };
}

/** The rows as they stand on the screen, top to bottom, leaving out what a closed fold hides. */
const onScreen = (page) => page.run((subjects) => [...document.querySelectorAll('[data-action="select-item"]')]
  .filter((el) => !el.closest('details:not([open])') && el.getClientRects().length)
  .map((el) => {
    const text = el.closest('[data-key]')?.textContent || el.textContent;
    return { id: el.dataset.id, subject: subjects.filter((one) => text.includes(one)).sort((a, b) => b.length - a.length)[0] || '', part: el.closest('.mail-knowing') ? 'knowing' : el.closest('[data-group]')?.dataset.group || '' };
  }), ALL.map(({ subject }) => subject));
const selected = (page) => page.run(() => document.querySelector('[data-action="select-item"][aria-current="true"]')?.dataset.id || '');
const reads = (page, subject) => page.until((text) => document.querySelector('.reader-in')?.textContent.includes(text), subject);
/** The id of a mail by its subject, also when it is not on screen yet (under "N more"). */
const idOf = async (app, subject) => (await app.call('items')).items.find((item) => item.title === subject && item.status === 'active')?.id || '';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Selects a row, archives it with E, and checks the row below it on screen (or above, before a fold) is open next. */
async function archiveAndCheck(page, rows, row, expected, label) {
  await page.click(`[data-action="select-item"][data-id="${row.id}"]`);
  await page.until((id) => document.querySelector('[data-action="select-item"][aria-current="true"]')?.dataset.id === id, row.id);
  await page.press('e');
  await page.until((id) => !document.querySelector(`[data-action="select-item"][data-id="${id}"]`), row.id);
  await pause(200);
  const now = await selected(page);
  const shown = rows.find(({ id }) => id === now);
  assert.equal(now, expected.id, `${label}: after "${row.subject}" the selection went to "${shown?.subject || now}", not "${expected.subject}"`);
  await reads(page, expected.subject);
}

const cases = [
  ['the second row of Worth knowing', (rows) => rows.filter(({ part }) => part === 'knowing')[1], 1],
  ['a middle row of Worth knowing', (rows) => rows.filter(({ part }) => part === 'knowing')[3], 1],
  // The last row of Worth knowing: Lower priority below it is closed, so the row above it.
  ['the last row of Worth knowing', (rows) => rows.filter(({ part }) => part === 'knowing').at(-1), -1],
  // The account security notice stands first under Worth knowing but is older than the rows below it.
  ['the security notice at the top of Worth knowing', (rows) => rows.find(({ subject }) => subject === 'New sign-in to your account'), 1],
  ['the row of four similar statements', (rows) => rows.find(({ subject }) => subject === 'Your statement is ready'), 1],
  ['the row of a conversation of two', (rows) => rows.find(({ subject }) => subject.includes('Photos from the weekend')), 1],
  ['the second row of Needs a reply', (rows) => rows.filter(({ part }) => part === 'matters')[1], 1],
  // The last row Needs a reply shows: the mail under "1 more" moves up into its place and is selected.
  ['the last row shown in Needs a reply', (rows) => rows.filter(({ part }) => part === 'matters').at(-1), 'Sunday?'],
  ['the row of five similar parcel notices', (rows) => rows.find(({ subject }) => subject === 'Parcel needs a delivery choice'), 1],
];

for (const presentation of ['list', 'cards']) {
  test(`Priority, ${presentation}: E selects and opens the row that was next on screen, and Undo brings the mail back selected`, { skip: NO_BROWSER, timeout: 300_000 }, async (t) => {
    for (const [label, pick, step] of cases) {
      await t.test(label, async (t) => {
        const { app, page } = await open(t);
        if (presentation === 'cards') {
          await page.click('[data-action="mail-presentation"][data-view="cards"]');
          await page.until(() => document.querySelector('[data-action="mail-presentation"][data-view="cards"][aria-pressed="true"]'));
        }
        const rows = await onScreen(page);
        const row = pick(rows);
        assert.ok(row, label);
        const expected = typeof step === 'string' ? { id: await idOf(app, step), subject: step } : rows[rows.indexOf(row) + step];
        await archiveAndCheck(page, rows, row, expected, label);
        await page.press('z');
        await page.until((id) => document.querySelector(`[data-action="select-item"][data-id="${id}"][aria-current="true"]`), row.id);
        await reads(page, row.subject);
      });
    }
  });
}

test('E works through Needs a reply: the mail under "1 more" moves up, and then the first row of Worth knowing', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { app, page } = await open(t);
  const rows = await onScreen(page);
  const last = rows.filter(({ part }) => part === 'matters').at(-1);
  const hidden = { id: await idOf(app, 'Sunday?'), subject: 'Sunday?' };
  assert.ok(hidden.id && !rows.some(({ id }) => id === hidden.id), 'Nadia waits under "1 more"');
  await archiveAndCheck(page, rows, last, hidden, 'the last row shown in Needs a reply');
  const now = await onScreen(page);
  assert.equal(now.filter(({ part }) => part === 'matters').at(-1).id, hidden.id, 'it stands where the archived row stood');
  await archiveAndCheck(page, now, now.find(({ id }) => id === hidden.id), now.find(({ part }) => part === 'knowing'), 'nothing left under "N more"');
});

test('Undo of an archived row of five similar notices brings back the list exactly as it was', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { page } = await open(t);
  const rows = await onScreen(page);
  const parcels = rows.find(({ subject }) => subject === 'Parcel needs a delivery choice');
  const text = (css) => page.run((selector) => [...document.querySelectorAll(selector)].filter((el) => !el.closest('details:not([open])')).map((el) => el.closest('[data-key]')?.textContent.replace(/\s+/g, ' ').replace(/\d\d:\d\d/g, '').trim()), css);
  const before = await text('[data-action="select-item"]');
  await archiveAndCheck(page, rows, parcels, rows[rows.indexOf(parcels) + 1], 'the row of five similar parcel notices');
  await page.press('z');
  await page.until((id) => document.querySelector(`[data-action="select-item"][data-id="${id}"][aria-current="true"]`), parcels.id);
  await pause(1500);
  assert.deepEqual(await text('[data-action="select-item"]'), before);
  assert.deepEqual((await onScreen(page)).map(({ id }) => id), rows.map(({ id }) => id));
});

test('J and K follow the rows as they stand under Worth knowing, the security notice first', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { page } = await open(t);
  const rows = await onScreen(page);
  const knowing = rows.filter(({ part }) => part === 'knowing');
  assert.equal(knowing[0].subject, 'New sign-in to your account');
  await page.click(`[data-action="select-item"][data-id="${rows[rows.indexOf(knowing[0]) - 1].id}"]`);
  for (const row of knowing.slice(0, 4)) {
    await page.press('j');
    await page.until((id) => document.querySelector('[data-action="select-item"][aria-current="true"]')?.dataset.id === id, row.id);
  }
  await page.press('k');
  await page.until((id) => document.querySelector('[data-action="select-item"][aria-current="true"]')?.dataset.id === id, knowing[2].id);
});

test('Newest: E selects and opens the row that was below it', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { page } = await open(t, { before: `localStorage.setItem('counterphase.web.view.v1', JSON.stringify({ mailInboxLook: 'newest' }));` });
  await page.until(() => document.querySelector('.item-list.is-plain [data-action="select-item"]'));
  const rows = await onScreen(page);
  for (const at of [1, Math.floor(rows.length / 2)]) {
    const now = await onScreen(page);
    await archiveAndCheck(page, now, now[at], now[at + 1], `Newest, row ${at + 1}`);
  }
  const now = await onScreen(page);
  await archiveAndCheck(page, now, now.at(-1), now.at(-2), 'Newest, the last row');
});

test('E never jolts to top in expanded All newsletters, closed 4th newsletter, expanded Lower priority, pending Update list, Just in, same-frame sort, Tracking/Brief, or scrolled reader', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const nl = (i) => ({
    ...person(`NL Sender ${i} <post${i}@nl${i}.example>`, `Newsletter ${i}: Issue title`, 2.1 + i, 'Newsletter body. '.repeat(25)),
    headers: { 'List-Id': `<nl${i}.example>`, 'List-Unsubscribe': `<https://nl${i}.example/off>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  });
  const newsletters = Array.from({ length: 8 }, (_, i) => nl(i + 1));
  const tracked = person('Paper Tide <orders@papertide.example>', 'Order #88412 confirmed', 1.4, 'Order #88412 has been dispatched with DPD. Estimated delivery tomorrow.');
  const delayed = [
    person('Delayed One <d1@delayed.example>', 'Delayed 1: Pending note', 40, 'Pending body one. '.repeat(20)),
    person('Delayed Two <d2@delayed.example>', 'Delayed 2: Pending note', 41, 'Pending body two. '.repeat(20)),
  ];
  const mailbox = [...ASKS, ...KNOWING, ...NOTICES, ...newsletters, ...LOWER, tracked, ...delayed];

  let holdDelayed = true;
  let releaseDelayed;
  const delayedGate = new Promise((resolve) => { releaseDelayed = resolve; });
  const classify = (subject) => {
    if (subject.startsWith('Newsletter ')) return { group: 'good', category: 'newsletter', kind: 'none', line: 'Newsletter edition.' };
    if (subject.startsWith('Order #88412')) return { group: 'rest', category: 'order', kind: 'order', line: 'Dispatched with DPD.' };
    if (subject.startsWith('Delayed ')) return { group: 'good', category: 'other', kind: 'none', line: 'Sorted later.' };
    return sortOf(subject);
  };

  const app = await startMailPage({
    home: mailbox,
    withOffice: false,
    modules: [aiStandIn(async ({ prompt }) => {
      const { mails = [] } = JSON.parse(prompt);
      if (holdDelayed && mails.some(({ subject }) => subject.startsWith('Delayed '))) {
        await delayedGate;
      }
      return { tokens: [10, 10], text: JSON.stringify({ items: mails.map(({ n, subject }) => ({ n, ...classify(subject) })) }) };
    }, { maxBatch: 8 })],
  });
  t.after(async () => {
    holdDelayed = false;
    releaseDelayed?.();
    await app.close();
  });

  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1280,
    height: 720,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}');`,
  });
  try {
    await page.until(() => document.querySelector('.mail-shelf-more') && document.querySelector('.mail-lower-priority'), undefined, 25_000);
    // Open side panel too, matching desktop reading layout.
    if (await page.run(() => !document.querySelector('[data-part="panel"] .panel'))) {
      await page.press(']');
      await pause(150);
    }

    const listRows = () => page.run(() => {
      const scroller = document.querySelector('.feed-col .lst, .feed-col .memo, .feed-col .ag') || document.querySelector('.feed-col');
      const rows = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
        .filter((el) => !el.closest('details:not([open])') && el.getClientRects().length)
        .map((el) => {
          const card = el.closest('[data-id]');
          return {
            id: el.dataset.id,
            text: (card?.textContent || el.textContent).replace(/\s+/g, ' ').trim(),
            height: Math.round((card || el).getBoundingClientRect().height),
            inDetails: el.closest('details')?.dataset.remember || '',
          };
        });
      const sel = document.querySelector('[data-part="list"] [data-action="select-item"][aria-current="true"]');
      return { scrollTop: Math.round(scroller?.scrollTop || 0), selectedId: sel?.dataset.id || null, rows };
    });

    const expectNoJoltArchive = async (label, match, { expectNextMatch = null, scrollReader = false, blurBeforeKey = false } = {}) => {
      const before = await listRows();
      const target = before.rows.find((r) => r.text.includes(match));
      assert.ok(target, `${label}: row "${match}" should be visible`);
      await page.run((id) => {
        document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
      }, target.id);
      await pause(100);
      await page.click(`[data-part="list"] [data-action="select-item"][data-id="${target.id}"]`);
      await page.until((id) => document.querySelector('[data-part="list"] [data-action="select-item"][aria-current="true"]')?.dataset.id === id, target.id);
      if (scrollReader) {
        await page.run(() => { const rd = document.querySelector('.detail-col'); if (rd) rd.scrollTop = 240; });
      }
      if (blurBeforeKey) {
        await page.run(() => document.activeElement?.blur?.());
      }
      await pause(120);
      const pre = await listRows();
      const idx = pre.rows.findIndex((r) => r.id === target.id);
      const expected = expectNextMatch
        ? { match: expectNextMatch }
        : (pre.rows[idx + 1] && (!pre.rows[idx + 1].inDetails || pre.rows[idx + 1].inDetails === target.inDetails)
          ? pre.rows[idx + 1]
          : pre.rows[idx - 1]);
      await page.press('e');
      await page.until((id) => !document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`), target.id);
      await pause(350);
      const post = await listRows();
      if (expectNextMatch) {
        const picked = post.rows.find((r) => r.id === post.selectedId);
        assert.ok(picked?.text.includes(expectNextMatch), `${label}: expected "${expectNextMatch}", got "${picked?.text}"`);
      } else {
        assert.equal(post.selectedId, expected.id, `${label}: expected next row "${expected.text.slice(0, 45)}", got "${post.rows.find((r) => r.id === post.selectedId)?.text.slice(0, 45) || post.selectedId}"`);
      }
      assert.ok(!(pre.scrollTop > 120 && post.scrollTop < 40), `${label}: list scrollTop jolted to top (${pre.scrollTop} -> ${post.scrollTop})`);
      assert.ok(Math.abs(post.scrollTop - pre.scrollTop) <= target.height + 80, `${label}: scrollTop moved too far (${pre.scrollTop} -> ${post.scrollTop}, h=${target.height})`);
    };

    // Case 3c & 2a: archiving inside expanded "All newsletters" (index >= 4 and last newsletter)
    await page.run(() => { const d = document.querySelector('.mail-shelf-more'); if (d && !d.open) d.querySelector('summary')?.click(); });
    await pause(200);
    await expectNoJoltArchive('expanded All newsletters (middle)', 'Newsletter 6:', { expectNextMatch: 'Newsletter 7:' });
    await expectNoJoltArchive('expanded All newsletters (last)', 'Newsletter 8:', { expectNextMatch: 'Newsletter 7:' });

    // Case 3b: archiving 4th newsletter while "All newsletters" is closed slides the 5th newsletter into its place
    await page.run(() => { const d = document.querySelector('.mail-shelf-more'); if (d && d.open) d.querySelector('summary')?.click(); });
    await pause(200);
    await expectNoJoltArchive('4th newsletter with All newsletters closed', 'Newsletter 4:', { expectNextMatch: 'Newsletter 5:' });

    // Case 1 & 6: release delayed sort while reading so "N newly sorted · Update list" is pending, and archive with focus on body + scrolled reader (Case 8)
    await page.run(() => {
      const s = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
      s.scrollTop = 320;
      s.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }));
    });
    holdDelayed = false;
    releaseDelayed();
    await page.until(() => document.querySelector('[data-action="sorting-update-list"]'), undefined, 15_000).catch(() => {});
    await pause(200);
    await expectNoJoltArchive('Worth knowing with Update list pending + scrolled reader + body focus', 'Opening hours over the holidays', { scrollReader: true, blurBeforeKey: true });

    // Case 5: mail arriving through Just in, opened from Just in popover, then archived with E
    app.home.messages.push(letter(person('JustIn Person <ji@example.test>', 'JustIn Arrival: Quick update', 0.005, 'Fresh body text.'), 301));
    await app.call('refresh', { section: 'mail' }).catch(() => {});
    await page.until(() => document.querySelector('[data-action="mail-just-in"]')?.textContent.includes('JustIn Arrival'), undefined, 15_000);
    await page.click('[data-action="mail-just-in"]');
    await page.until(() => document.querySelector('.jip .jr'));
    const jiId = await page.run(() => [...document.querySelectorAll('.jip .jr')].find((b) => b.textContent.includes('JustIn Arrival'))?.dataset.jiId || '');
    assert.ok(jiId, 'Just in arrival should appear in Just in popover');
    await page.click(`.jip .jr[data-ji-id="${jiId}"]`);
    await page.until((id) => document.querySelector('[data-part="list"] [data-action="select-item"][aria-current="true"]')?.dataset.id === id, jiId);
    await pause(150);
    const preJi = await listRows();
    const jiIdx = preJi.rows.findIndex((r) => r.id === jiId);
    const jiExpected = preJi.rows[jiIdx + 1] || preJi.rows[jiIdx - 1];
    await page.press('e');
    await page.until((id) => !document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`), jiId);
    await pause(300);
    const postJi = await listRows();
    assert.equal(postJi.selectedId, jiExpected.id, 'Just in mail archive selects the next row in screen order');
    assert.ok(Math.abs(postJi.scrollTop - preJi.scrollTop) <= 120, `Just in mail archive kept scrollTop (${preJi.scrollTop} -> ${postJi.scrollTop})`);

    // Case 7a: archiving a routed mail opened from Tracking never jolts the scrolled Mail list back to the top
    const anchorRow = (await listRows()).rows.find((r) => r.text.includes('Bins on Monday'));
    assert.ok(anchorRow, 'anchor row before Tracking open');
    await page.run((id) => {
      document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
    }, anchorRow.id);
    await page.click(`[data-part="list"] [data-action="select-item"][data-id="${anchorRow.id}"]`);
    await pause(150);
    await openPanelTab(page, 'tracking');
    await page.until(() => document.querySelector('[data-tracking-card] button'));
    await page.click('[data-tracking-card] button');
    await pause(300);
    const preTrackList = await listRows();
    await page.press('e');
    await pause(450);
    const postTrackList = await listRows();
    assert.equal(postTrackList.selectedId, anchorRow.id, 'archiving a Tracking-routed mail returns selection to the previously active list row instead of row 0');
    assert.ok(!(preTrackList.scrollTop > 120 && postTrackList.scrollTop < 250), `archiving a Tracking mail did not jolt to top (${preTrackList.scrollTop} -> ${postTrackList.scrollTop})`);
    assert.ok(Math.abs(postTrackList.scrollTop - preTrackList.scrollTop) <= 80, `archiving a Tracking mail kept list scrollTop (${preTrackList.scrollTop} -> ${postTrackList.scrollTop})`);
  } finally {
    await page.close();
  }
});
