/** Mail as the page shows it: what is in the list, and that the text of a mail can never become part of the page. */
import { placeName } from '../src/places/mail/page.js';
import test from 'node:test';
import assert from 'node:assert/strict';

import { boxesIn, countReplies, groupMail, mailTime, visibleMail, worthReadingOf } from '../src/places/mail/list.js';
import { renderMailPage } from '../src/places/mail/page.js';
import { renderBlocks, renderMessageText } from '../src/places/mail/message.js';
import { renderMailCard, renderMailCompact } from '../src/places/mail/rows.js';
import { sourceDeadline, sourceQuestion } from '../src/shared/importance.js';
import { buildTrackingModel } from '../src/places/mail/trackingRoute.js';
import { renderMailVoice } from '../src/places/mail/voice.js';
import { firstRows } from '../src/shared/row.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 15, 12, 0).getTime();

const replyBody = 'Could you return the key?';
const item = (id, { account = 'mail:home', conversation = id, group, category, worthReading, isAnswered, at = NOW - HOUR, author = 'Ines <ines@marsh.example>', ...more } = {}) => ({
  id, kind: 'mail', title: `Letter ${id}`, author, authorHandle: '', sourceLabel: 'Home', avatarInitials: 'I', avatarTone: 'teal', gist: 'First words', body: group === 'reply' ? replyBody : 'First words', status: 'active', publishedAt: at, chips: [],
  mail: {
    account, box: 'inbox', conversation, count: 1,
    ...(group && { group }),
    ...(group === 'reply' && { canFeatureReply: true, sourceQuestion: sourceQuestion(replyBody) }),
    ...(category && { category }),
    ...(worthReading !== undefined && { worthReading }),
    ...(isAnswered !== undefined && { isAnswered }),
  },
  ...more,
});
const HOME = { id: 'home', source: 'mail:home', label: 'Home', ai: 'agent', aiAnswered: true, state: 'ok' };
const OFFICE = { source: 'mail:office', label: 'Office', ai: 'none', aiAnswered: true, state: 'ok' };
const state = (items, { account = '', statusFilter = 'active', query = '', list = [HOME, OFFICE], density = 'balanced', batches = {} } = {}) => ({
  section: 'mail', statusFilter, query, items, place: { id: 'mail' },
  view: { density: { mail: density }, folded: [], whole: [], batches },
  server: { mail: { list } }, mail: { isOn: true, account, lists: {}, details: {}, drafts: {}, folder: null },
});
const ids = (items) => items.map(({ id }) => id);

test('a search result says where it is: done mail in the Inbox is not archived', () => {
  const state = { mail: { folders: [] } };
  assert.equal(placeName(state, { status: 'done', mail: { box: 'inbox' } }), 'Done');
  assert.equal(placeName(state, { status: 'active', mail: { box: 'inbox' } }), '');
  assert.equal(placeName(state, { status: 'done', mail: { box: 'archive' } }), 'Archived');
});

test('an account without an agent is a list of its own, newest first', () => {
  const items = [item('a', { at: NOW - 3 * HOUR, group: 'reply' }), item('b', { at: NOW - HOUR, account: 'mail:office' }), item('c', { at: NOW - 2 * HOUR, account: 'mail:office' })];
  assert.deepEqual(ids(visibleMail(state(items), NOW)), ['a']);
  assert.deepEqual(ids(visibleMail(state(items, { account: 'mail:office' }), NOW)), ['b', 'c']);
  assert.deepEqual(groupMail(state(items, { account: 'mail:office' }), items, NOW).length, 1);
  assert.deepEqual(ids(visibleMail(state(items, { list: [OFFICE] }), NOW)), ['b', 'c'], 'the only account is in view at once');
});

test('sorted mail has priority and category sections, a private one keeps the place of its time, and a conversation is one row', () => {
  const items = [
    item('new', { at: NOW - 1 * HOUR }),
    item('unsupported-reply', { at: NOW - 3 * HOUR, mail: { account: HOME.source, box: 'inbox', group: 'reply', ask: 'Answer by noon' } }),
    item('reply', { at: NOW - 9 * HOUR, group: 'reply' }),
    item('private', { at: NOW - 5 * HOUR, private: { by: 'item' } }),
    item('good', { at: NOW - 6 * HOUR, group: 'good' }),
    item('older', { at: NOW - 7 * HOUR, group: 'good', conversation: 'k' }),
    item('newer', { at: NOW - 4 * HOUR, group: 'good', conversation: 'k' }),
    item('earlier', { at: NOW - 9 * DAY, group: 'good' }),
    item('answered', { at: NOW - 2 * HOUR, group: 'good', isAnswered: true }),
    item('reading', { at: NOW - 2 * HOUR, group: 'news', category: 'newsletter', worthReading: true, author: 'Slow Letter <post@slow.example>' }),
    item('paper', { at: NOW - 3 * HOUR, group: 'news', category: 'newsletter', worthReading: false, author: 'Trade Wire <news@trade.example>' }),
    item('promo', { at: NOW - 4 * HOUR, group: 'news', category: 'promotion', author: 'Shop <offers@shop.example>' }),
    item('receipt', { at: NOW - 5 * HOUR, group: 'rest', category: 'receipt', author: 'Billing <receipts@shop.example>' }),
    item('oldnews', { at: NOW - 10 * DAY, group: 'news', category: 'newsletter', worthReading: true, author: 'Old <old@slow.example>' }),
    item('later', { status: 'later' }),
  ];
  const groups = groupMail(state(items), visibleMail(state(items), NOW), NOW);
  assert.deepEqual(groups.map(({ title, items: list }) => [title, ids(list)]), [
    ['Needs a reply', ['reply']],
    ['Updates', ['unsupported-reply', 'newer', 'private', 'good']],
    ['Worth reading', ['reading']],
    ['Not sorted yet', ['new']],
    ['Earlier', ['answered', 'earlier']],
    ['Newsletters', ['paper']],
    ['Promotions', ['promo']],
    ['Older than a week', ['oldnews']],
  ]);
  assert.deepEqual(buildTrackingModel(state(items), NOW).receipts.map(({ mailId }) => mailId), ['receipt']);
  assert.deepEqual(ids(visibleMail(state(items, { statusFilter: 'later' }), NOW)), ['later']);
  assert.deepEqual(ids(visibleMail(state(items, { query: 'letter new' }), NOW)), ['new', 'newer']);
});

test('Worth reading enforces 1 per sender, under 7 days old, excludes promotions, and never duplicates in Held back', () => {
  const items = [
    item('s1-new', { at: NOW - 1 * HOUR, group: 'news', category: 'newsletter', worthReading: true, author: 'Slow Letter <post@slow.example>' }),
    item('s1-old', { at: NOW - 2 * DAY, group: 'news', category: 'newsletter', worthReading: true, author: 'Slow Letter <post@slow.example>' }),
    item('s2', { at: NOW - 3 * HOUR, group: 'news', category: 'newsletter', worthReading: true, author: 'Field <ed@field.example>' }),
    item('too-old', { at: NOW - 8 * DAY, group: 'news', category: 'newsletter', worthReading: true, author: 'Old Writer <old@writer.example>' }),
    item('promo', { at: NOW - 1 * HOUR, group: 'news', category: 'promotion', worthReading: true, author: 'Deals <deals@shop.example>' }),
  ];
  assert.deepEqual(ids(worthReadingOf(items, NOW)), ['s1-new', 's2']);
  const groups = groupMail(state(items), items, NOW);
  const byTitle = Object.fromEntries(groups.map(({ title, items: list }) => [title, ids(list)]));
  assert.deepEqual(byTitle['Worth reading'], ['s1-new', 's2']);
  assert.deepEqual(byTitle['Newsletters'], ['s1-old'], 'second issue from same sender stays in Held back Newsletters');
  assert.deepEqual(byTitle['Promotions'], ['promo']);
  assert.deepEqual(byTitle['Older than a week'], ['too-old']);
  // Strict deduplication: every item appears once across all groups.
  const allIds = groups.flatMap(({ items: list }) => ids(list));
  assert.equal(allIds.length, new Set(allIds).size);
  assert.equal(countReplies(state(items), NOW), 0, 'Worth reading and Held back never inflate reply/unread counts');
});

test('calmness caps apply to Needs a reply (2/3/6), Updates (3/5/10) and Worth reading (3/5/8), with batches for opened categories', () => {
  const mk = (prefix, count, more) => Array.from({ length: count }, (_, i) =>
    item(`${prefix}${i}`, { at: NOW - (i + 1) * HOUR, author: `Sender ${i} <s${i}@${prefix}.example>`, ...more }));
  const items = [
    ...mk('m', 8, { group: 'reply' }),
    ...mk('r', 12, { group: 'good' }),
    ...mk('w', 10, { group: 'news', category: 'newsletter', worthReading: true }),
    ...mk('h', 15, { group: 'news', category: 'newsletter', worthReading: false }),
  ];
  const countsFor = (density) => {
    const s = state(items, { density });
    const groups = groupMail(s, items, NOW);
    return Object.fromEntries(groups.map((g) => {
      const { shown, more } = firstRows(s, g, `mail:${g.part}`);
      return [g.id, { shown: shown.length, more, label: g.moreLabel(more) }];
    }));
  };
  const calm = countsFor('calm');
  const balanced = countsFor('balanced');
  const more = countsFor('more');
  assert.deepEqual([calm.matters.shown, balanced.matters.shown, more.matters.shown], [2, 3, 6]);
  assert.equal(calm.matters.label, 'Show 6 more');
  assert.deepEqual([calm.recent.shown, balanced.recent.shown, more.recent.shown], [3, 5, 10]);
  assert.equal(balanced.recent.label, 'Show 7 more');
  assert.deepEqual([calm.reading.shown, balanced.reading.shown, more.reading.shown], [3, 5, 8]);
  assert.match(balanced.reading.label, /^More worth reading/);
  assert.deepEqual([calm['held-newsletter'].shown, balanced['held-newsletter'].shown, more['held-newsletter'].shown], [5, 8, 12]);
  assert.equal(balanced['held-newsletter'].label, 'Show 7 more');
  // Clicking Show more reveals a batch, not uncapped for huge groups.
  const huge = mk('p', 30, { group: 'news', category: 'promotion' });
  const s1 = state(huge, { density: 'balanced', batches: { 'mail:held-promotion': 1 } });
  const promoGroup = groupMail(s1, huge, NOW)[0];
  assert.deepEqual(firstRows(s1, promoGroup, 'mail:held-promotion'), { shown: promoGroup.items.slice(0, 18), more: 12 });
});

test('a sparse inbox offers folded categories and keeps connected actions discoverable', () => {
  const items = [
    item('answered', { at: Date.now() - HOUR, group: 'reply', isAnswered: true }),
    item('newsletter', { at: Date.now() - HOUR, group: 'news' }),
    item('private-account', { account: OFFICE.source }),
  ];
  const view = { ...state(items), isServerMode: true, felt: {} };
  view.visibleItems = visibleMail(view);
  const folded = renderMailPage(view);
  assert.doesNotMatch(folded, /Needs a reply/);
  assert.match(folded, /<details class="mail-lower-priority"[^>]*>[\s\S]*Lower priority<span class="mute"[^>]*>1<\/span>/);
  assert.match(folded, /data-id="open:mail:earlier" aria-expanded="false"/);
  assert.match(folded, /data-look="inbox"[^>]*>Priority</);
  assert.doesNotMatch(folded, /id="item-answered"/);
  assert.match(folded, /Choose a private account/);
  assert.match(folded, /data-look="newest"[^>]*>Newest</);
  assert.match(folded, /aria-label="Compose new message"/);

  view.view.folded = ['open:mail:earlier'];
  assert.match(renderMailPage(view), /id="item-answered"/);
  const readOnly = renderMailPage({ ...view, isReadOnly: true });
  assert.match(readOnly, /Read-only mail/);
  assert.doesNotMatch(readOnly, /data-action="(?:section-refresh|mail-write)"/);
});

test('Lower priority keeps its quiet kinds while receipts and deliveries go to Tracking', () => {
  const items = [
    item('n1', { at: NOW - HOUR, group: 'news', category: 'newsletter', worthReading: false }),
    item('p1', { at: NOW - 2 * HOUR, group: 'news', category: 'promotion' }),
    item('o1', { at: NOW - 3 * HOUR, group: 'rest', category: 'notification' }),
    item('r1', { at: NOW - 4 * HOUR, group: 'rest', category: 'receipt', author: 'Billing <receipts@shop.example>' }),
    item('d1', { at: NOW - 5 * HOUR, group: 'rest', category: 'delivery', author: 'Shipping <orders@shop.example>' }),
    item('x1', { at: NOW - 6 * HOUR, group: 'rest', category: 'other' }),
  ];
  const groups = groupMail(state(items), items, NOW);
  assert.deepEqual(groups.map(({ title, isQuiet }) => [title, Boolean(isQuiet)]), [
    ['Newsletters', true],
    ['Promotions', true],
    ['Notifications', true],
    ['Other', true],
  ]);
  assert.deepEqual([...buildTrackingModel(state(items), NOW).routedIds].sort(), ['d1', 'r1']);
  assert.equal(countReplies(state(items), NOW), 0);
});

test('rules preserve recency within sections, less removes amber, and what a rule hides has a list of its own', () => {
  const items = [
    item('plain', { at: NOW - 3 * HOUR, group: 'reply' }), { ...item('less', { at: NOW - 1 * HOUR, group: 'reply' }), lowered: true, ruledBy: 'r' }, { ...item('more', { at: NOW - 5 * HOUR, group: 'reply' }), ruledBy: 's' },
    { ...item('never', { at: NOW - 2 * HOUR, group: 'reply' }), lowered: true, hiddenBy: { id: 't', label: 'Never golf' } },
  ];
  assert.deepEqual(ids(visibleMail(state(items), NOW)), ['plain', 'more', 'less']);
  assert.deepEqual(ids(visibleMail(state(items, { statusFilter: 'hidden' }), NOW)), ['never']);
  assert.equal(countReplies(state(items), NOW), 2);
  assert.deepEqual(boxesIn(state(items)).map(({ id }) => id).at(-1), 'hidden');
  assert.deepEqual(boxesIn(state(items.slice(0, 3))).map(({ id }) => id).at(-1), 'done');
});

test('inbox sections remain newest first with person, rule and reading scores present', () => {
  const withMail = (id, opts, extraMail = {}) => {
    const base = item(id, opts);
    return { ...base, mail: { ...base.mail, ...extraMail } };
  };
  const items = [
    // Needs you: dates vary independently of rules and relationship scores.
    { ...withMail('m-rule', { at: NOW - 6 * HOUR, group: 'reply' }, { personScore: 0 }), ruledBy: 'rule-1' },
    withMail('m-family', { at: NOW - 5 * HOUR, group: 'reply' }, { personTier: 'explicit', personScore: 12 }),
    withMail('m-learnt', { at: NOW - 1 * HOUR, group: 'reply' }, { personTier: 'normal', personScore: 18 }),
    withMail('m-stranger', { at: NOW - 2 * HOUR, group: 'reply' }, { personTier: 'normal', personScore: 0 }),
    withMail('m-notimp', { at: NOW - 10 * 60_000, group: 'reply' }, { personTier: 'notImportant', personScore: 0 }),
    // Important routine mail stays in Updates.
    withMail('r-vip', { at: NOW - 4 * HOUR, group: 'good' }, { personTier: 'explicit', personScore: 15 }),
    withMail('r-plain', { at: NOW - 1 * HOUR, group: 'good' }),
    // Earlier: older mail keeps its chronological order.
    withMail('e-learnt', { at: NOW - 10 * DAY, group: 'good' }, { personTier: 'normal', personScore: 14 }),
    withMail('e-plain', { at: NOW - 8 * DAY, group: 'good' }),
    // Worth reading: two different senders with different reading scores.
    withMail('w-read', { at: NOW - 5 * HOUR, group: 'news', category: 'newsletter', worthReading: true, author: 'Deep Essay <ed@deep.example.com>', read: false }, { readingScore: 3.5, personScore: 0 }),
    withMail('w-imp-unread', { at: NOW - 1 * HOUR, group: 'news', category: 'newsletter', worthReading: true, author: 'VIP News <vip@news.example.com>', read: true }, { readingScore: 0, personTier: 'explicit', personScore: 20 }),
  ];

  const groups = groupMail(state(items), items, NOW);
  const byId = Object.fromEntries(groups.map((g) => [g.id, ids(g.items)]));
  assert.deepEqual(byId.matters, ['m-notimp', 'm-learnt', 'm-stranger', 'm-family', 'm-rule']);
  assert.deepEqual(byId.recent, ['r-plain', 'r-vip']);
  assert.deepEqual(byId.earlier, ['e-plain', 'e-learnt']);
  assert.deepEqual(byId.reading, ['w-imp-unread', 'w-read']);
});

const card = (more = {}) => {
  const due = new Date();
  due.setDate(due.getDate() + 1);
  due.setHours(12, 0, 0, 0);
  const date = [due.getFullYear(), String(due.getMonth() + 1).padStart(2, '0'), String(due.getDate()).padStart(2, '0')].join('-');
  const body = `Could you return the key by ${date} 12:00?`;
  const base = item('a', { group: 'reply', body });
  const mail = { ...base.mail, sourceQuestion: sourceQuestion(body), sourceDeadline: sourceDeadline(body, due.getTime()), ask: 'Answer by noon', line: 'Ines wants the key' };
  return renderMailCard({ ...state([]), felt: {} }, { ...base, mail, ...more }, { id: 'matters' });
};

test('verified reply cards display the source question and deadline, with at most three lifted cards', () => {
  assert.match(card(), /is-lifted[\s\S]*Could you return the key by[\s\S]*mail-card-deadline[\s\S]*Ines wants the key[\s\S]*Open to reply/);
  assert.doesNotMatch(card(), /Answer by noon/);
  const view = { ...state(Array.from({ length: 6 }, (_, i) => item(String(i), { group: 'reply' })), { density: 'more' }), isServerMode: true, felt: {} };
  // Lifted reply cards are the Cards view; Mail opens in List (design of 21 December).
  view.mail = { ...view.mail, presentation: 'cards' };
  view.visibleItems = visibleMail(view, NOW);
  const html = renderMailPage(view);
  assert.equal((html.match(/\bis-lifted\b/g) || []).length, 3);
  // The other three are plain cards in Cards view: not lifted, no quick replies (Test 7, B1; was rows before).
  assert.equal((html.match(/class="item-card is-row-card is-card/g) || []).length, 3);
});

test('private and local-only rows suppress cached agent copy and lift', () => {
  for (const privacy of [{ private: { by: 'item' } }, { localLabel: { label: 'family', localOnly: true } }]) {
    const html = card(privacy);
    assert.match(html, /Letter a[\s\S]*First words/);
    assert.doesNotMatch(html, /is-lifted|Answer by noon|wants the key|mail-card-deadline|Open to reply|mail-card-replies/);
    const base = item('a', { group: 'reply' });
    const mail = { ...base.mail, summary: { text: 'Cached agent summary' }, replies: [{ label: 'Yes', text: 'Cached agent reply' }] };
    assert.equal(renderMailVoice(state([]), { ...base, mail, ...privacy }), '');
  }
  const compact = renderMailCompact({ selectedItem: null, felt: {} }, item('b', { group: 'good' }), { showWhy: true });
  assert.match(compact, /is-compact/);
  assert.doesNotMatch(compact, /is-lifted/);
});

test('the time of a mail is short', () => {
  const now = new Date(2026, 11, 14, 12);
  const at = (...parts) => new Date(...parts).getTime();
  assert.deepEqual([at(2026, 11, 14, 8, 12), at(2026, 11, 13, 23), at(2026, 11, 9, 9), at(2026, 10, 27), at(2025, 10, 27)].map((one) => mailTime(one, now)), ['08:12', 'Yesterday', 'Wednesday', '27 Nov', '27 Nov 2025']);
  assert.equal(mailTime(at(2026, 11, 13, 23), now, true), 'Yesterday, 23:00');
  assert.equal(mailTime(at(2026, 11, 14, 0, 5), now), '00:05');
  assert.equal(mailTime(at(2025, 8, 27, 23, 5), now, true), '27 Sept 2025, 23:05');
});

test('the text of a mail stays text, and a link reads as its words with where it goes in its title', () => {
  const draw = (blocks) => renderBlocks(blocks, { pictures: {} });
  assert.equal(draw([{ t: 'p', c: ['<img src=x onerror=alert(1)>'] }]), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.equal(draw([{ t: 'p', c: [{ t: 'a', href: 'javascript:alert(1)', c: ['here'] }] }]), '<p>here</p>');
  assert.equal(draw([{ t: 'p', c: [{ t: 'script', c: ['alert(1)'] }, { t: 'a', href: 'https://x.example/"onclick="', c: ['a'] }] }]).includes('"onclick'), false);
  const link = (href, words) => draw([{ t: 'p', c: [{ t: 'a', href, c: [words] }] }]);
  // The text prints no web address after a link (owner, 21 Dec 2026). The address is the link's title, and opening
  // it shows the site it really leads to in the reading pane. Only words that name another site than the real one get a
  // warning (Test 6 brief).
  assert.equal(link('https://bank.example/x', 'Sign in'), '<p><a href="https://bank.example/x" target="_blank" rel="noopener noreferrer" title="https://bank.example/x">Sign in</a></p>');
  assert.match(link('https://tracker.example/x', 'www.bank.example'), /title="https:\/\/tracker\.example\/x">www\.bank\.example<\/a> <span class="link-host is-other">goes to tracker\.example<\/span><\/p>$/);
  assert.doesNotMatch(link('https://www.bank.example/x', 'bank.example'), /link-host/);
  const row = (...all) => draw(all.map((href) => ({ t: 'p', c: [{ t: 'a', href, c: ['Read'] }] })));
  assert.doesNotMatch(row('https://a.example/1', 'https://a.example/2', 'https://b.example/1'), /link-host/);
  assert.match(link('mailto:ines@marsh.example', 'Write to Ines'), /link-host">ines@marsh\.example/);

  const plain = renderMessageText({ mail: { pictures: {} } }, 'a', { text: 'See https://x.example/a?b=1&c=2.\n> Before\n<b>' });
  assert.match(plain, /href="https:\/\/x\.example\/a\?b=1&amp;c=2"/);
  assert.match(plain, /&gt; Before/);
  assert.doesNotMatch(plain, /<details/);
  assert.match(plain, /&lt;b&gt;/);
});

test('reading mail in the page: accounts, folders, files, pictures and a conversation', { skip: NO_BROWSER }, async (t) => {
  const app = await startMailPage();
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(async () => {
    await browser.close();
    await app.close();
  });
  const page = await browser.page(`${app.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  const choose = async (label) => {
    await page.click('[data-menu="mailAccounts"]');
    await page.until((name) => [...document.querySelectorAll('.pop button')].find((button) => button.textContent.includes(name)) || null, label);
    await page.run((name) => [...document.querySelectorAll('.pop button')].find((button) => button.textContent.includes(name)).click(), label);
  };
  const open = async (title) => {
    await page.until(words => [...document.querySelectorAll('.feed-col .open[data-action="select-item"]')]
      .some(row => row.textContent.includes(words) || (words === 'Kitchen plans' && row.textContent.includes('Tomas Wrenfield'))), title);
    await page.run(words => [...document.querySelectorAll('.feed-col .open[data-action="select-item"]')]
      .find(row => row.textContent.includes(words) || (words === 'Kitchen plans' && row.textContent.includes('Tomas Wrenfield'))).click(), title);
    await page.until((words) => document.querySelector('.detail-title')?.textContent.includes(words), title);
  };
  for (const width of [320, 900]) {
    await page.resize(width, 720);
    if (width === 320 && await page.run(() => document.querySelector('[data-mail-toolbar] .back-pill')?.getClientRects().length)) {
      await page.click('[data-mail-toolbar] .back-pill');
    }
    await page.until(() => document.querySelector('.mail-design-head [data-action="mail-write"]'));
    const geometry = await page.run(() => {
      const header = document.querySelector('.mail-design-head');
      const bounds = element => {
        const { left, right } = element.getBoundingClientRect();
        return [left, right];
      };
      return {
        width: innerWidth,
        scrollLeft: document.querySelector('.app-root').scrollLeft,
        controls: [...header.querySelectorAll('[data-action="mail-write"], [data-menu="mailAccounts"], #search-input')].map(bounds),
      };
    });
    assert.equal(geometry.controls.length, 3);
    assert.equal(geometry.scrollLeft, 0);
    assert.ok(geometry.controls.every(([left, right]) => right > left
      && left >= 0 && right <= geometry.width + 1), JSON.stringify(geometry));
  }
  await page.resize(1440, 900);
  await open('Kitchen plans');
  await page.until(() => document.querySelectorAll('[data-action="mail-look"]').length === 2);
  assert.match(await page.run(() => document.querySelector('.rd > .bx > .row .mute').textContent), /tomas@wrenfield\.example to ada@example\.org/);
  await page.click('[data-action="mail-look"]');
  await page.until(() => document.querySelector('.mail-look img')?.naturalWidth === 2);
  await page.run(() => {
    const id = document.querySelector('[data-action="mail-unfold"]').dataset.id;
    const fetch = window.fetch;
    let failed = false;
    window.fetch = async (input, options) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (!failed && url.pathname === '/api/mail/message' && url.searchParams.get('id') === id) {
        failed = true;
        await new Promise((resolve) => { window.failEarlierMessage = resolve; });
        throw new Error('Synthetic connection failure');
      }
      return fetch(input, options);
    };
  });
  await page.click('[data-action="mail-unfold"]');
  await page.until(() => window.failEarlierMessage && document.querySelector('.past-mail [role="status"]')?.textContent.includes('Loading the full message'));
  assert.match(await page.run(() => document.querySelector('.mail-thread-preview').textContent), /Preview.*Could the sink go/s);
  await page.run(() => { window.failEarlierMessage(); });
  await page.until(() => document.querySelector('.past-mail [role="status"]')?.textContent.includes('Could not load the full message'));
  await page.run(() => document.querySelector('[data-action="mail-detail-retry"]').focus());
  await page.press('Enter');
  await page.until(() => document.querySelector('.past-mail:not(.is-selected) > .mail-text')?.textContent.includes('Could the sink go'));
  assert.equal(await page.run(() => document.activeElement.dataset.action), 'mail-unfold');

  const headings = () => page.run(() => [...document.querySelectorAll('[data-group] .group-title, .mail-category-heading')].map((title) => title.textContent));
  await page.until(() => document.querySelector('[data-key="mail-orders-receipts"]'));
  assert.deepEqual(await headings(), ['Needs a reply', 'Worth knowing']);
  await page.until(() => document.querySelector('.mail-current-message .mail-frame')?.contentDocument?.body?.textContent.includes('The sink moves under the window'));
  await page.click('[data-mail-toolbar] [data-action="mail-answer"]');
  await page.until(() => document.querySelector('#draft-text[contenteditable="true"]'));
  await page.until(() => document.querySelector('.mail-shelf h3')?.textContent.includes('Newsletters'));
  await open('On mending things');
  // A newsletter opens in its sender's layout (owner, 21 Dec 2026), its pictures waiting for a click.
  await page.until(() => document.querySelector('.m-news .ppr [data-action="mail-pictures"]'));
  await page.until(() => document.querySelector('iframe.mail-frame')?.contentDocument?.body?.textContent?.includes('chair with three legs'));
  assert.equal(await page.run(() => document.querySelector('iframe.mail-frame').contentDocument.querySelectorAll('img, script').length), 0);
  await page.click('[data-action="mail-pictures"]');
  await page.until(() => document.querySelector('iframe.mail-frame')?.contentDocument?.querySelector('img')?.naturalWidth === 2);

  await choose('Choir');
  await open('Winter programme');
  await choose('Archived');
  await open('Keys of the boat shed');
  await page.until(() => document.querySelector('.mail-text').textContent.length > 600);
  await choose('Office');
  await page.until(() => document.querySelector('.no-ai')?.textContent.includes('Private.'));
  assert.equal(await page.run(() => document.querySelectorAll('.feed-col .item-card').length), 8);

  // Search: every list at once, and older mail only after a click.
  await choose('Home');
  const rows = () => page.run(() => [...document.querySelectorAll('.item-card')].map((row) => row.querySelector('.mrs').textContent.trim().replace('Unread. ', '')));
  const type = (words) => page.run((text) => {
    const field = document.querySelector('#search-input');
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, words);
  await type('the sh');
  await page.until(() => document.querySelector('[data-action="mail-find"]'));
  await type('boat shed');
  await page.until(() => document.querySelector('.item-place')?.textContent === 'Archived' || [...document.querySelectorAll('.item-place')].some((one) => one.textContent === 'Drafts'));
  assert.deepEqual((await rows()).sort(), ['Boat shed', 'Keys of the boat shed']);
  await page.click('[data-action="mail-find"]');
  await page.until(() => document.querySelector('.list-end')?.textContent.includes('Your mailbox has nothing else'));
  assert.deepEqual((await rows()).sort(), ['Boat shed', 'Keys of the boat shed', 'Paint for the hull']);
  await open('Paint for the hull');
  await page.until(() => document.querySelector('.mail-text').textContent.includes('behind the oars'));
  await type('zeppelin');
  await page.until(() => document.querySelector('.list-end')?.textContent.includes('in the last 14 days'));
  await type('');
  await page.until(() => document.querySelector('[data-key="mail-orders-receipts"]'));
  assert.deepEqual(await headings(), ['Needs a reply', 'Worth knowing']);
  assert.deepEqual(page.problems, []);
});
