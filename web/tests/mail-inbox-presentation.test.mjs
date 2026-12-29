import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { renderMailPage } from '../src/places/mail/page.js';
import { renderMailVoice, renderReplies } from '../src/places/mail/voice.js';
import { renderTrackingPanel } from '../src/places/tracking/views.js';
import { displayedInboxGroups, inboxReviewRows, newInboxReview } from '../src/places/mail/inboxReview.js';
import { visibleMail } from '../src/places/mail/list.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, letter, startMailPage } from './mail-page-helpers.mjs';

const replyEvidence = { group: 'reply', sourceQuestion: 'Can you confirm by noon?', canFeatureReply: true };
const inbox = (id, author, lane, extra = {}) => ({
  id, author, kind: 'mail', status: 'active', title: `Message ${id}`, gist: 'Synthetic excerpt.',
  publishedAt: Date.now(), chips: [],
  mail: { box: 'inbox', account: 'mail:example', lane, ...(lane === 'matters' && replyEvidence) },
  ...extra,
});
const makeState = (items, ai = {}) => ({
  section: 'mail', statusFilter: 'active', query: '', place: { id: 'mail' },
  view: { density: { mail: 'balanced' }, folded: [], whole: [], batches: {} },
  mail: { isOn: true, account: '', lists: {}, folders: [], details: {} },
  server: { ai, mail: { list: [{ source: 'mail:example', label: 'Gmail', ai: 'agent', state: 'ok' }] } },
  isReadOnly: true, felt: {}, items, visibleItems: items,
});

test('incremental Inbox review agrees with a full review across randomized mailbox changes', () => {
  const base = Date.UTC(2026, 11, 21, 12);
  const hour = 3_600_000;
  const lanes = ['matters', 'recent', 'earlier', 'reading', 'held', undefined];
  let seed = 0x76fe1a95;
  function pick(values) {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return values[Math.floor(seed / 2 ** 32 * values.length)];
  }
  let nextId = 0;
  const second = 'mail:other';
  function message(now, thread = String(nextId % 12), account = pick(['mail:example', 'mail:example', second])) {
    const id = 'random-' + nextId++;
    const lane = pick(lanes);
    const isOrder = nextId % 5 === 0;
    const item = inbox(id, isOrder ? 'store@sender.example' : 'person' + nextId % 4 + '@sender.example', lane, {
      title: isOrder ? 'Parcel needs a delivery choice' : 'Message ' + id,
      body: lane === 'matters' ? 'Can you confirm by noon?' : 'An invented message.',
      publishedAt: now,
    });
    Object.assign(item.mail, {
      account, conversation: thread,
      ...(isOrder ? { kind: 'order', category: 'delivery', isAutomatedOrBulk: true } : {}),
      ...(lane === 'matters' ? { sourceDeadline: { at: base + hour, passage: 'by noon' } } : {}),
      sortState: lane ? 'model' : 'pending',
    });
    return item;
  }

  const items = Array.from({ length: 75 }, (_, i) => message(base - i % 25 * 9 * hour));
  const state = { ...makeState(items), ready: true, isServerMode: true };
  state.server.mail.list.push({ source: second, label: 'Other account', ai: 'agent' });
  const incremental = newInboxReview();
  const full = newInboxReview();
  const archived = new Map();
  let now = base;
  const groupShape = ({ moreLabel, ...group }) => ({ ...group, moreText: moreLabel?.(5) });

  function check(step) {
    const normal = { ...state, mail: { ...state.mail, inboxReview: incremental } };
    const reference = { ...state, mail: { ...state.mail, inboxReview: full } };
    const rows = inboxReviewRows(normal, now);
    const expected = inboxReviewRows(reference, now, { full: true });
    assert.deepEqual(rows, expected, step);
    assert.deepEqual(displayedInboxGroups(normal, rows, now).map(groupShape), displayedInboxGroups(reference, expected, now).map(groupShape), step);
    const reviewShape = ({ records, ...data }) => ({
      ...data,
      records: [...records].map(([id, { group, ...row }]) => [id, { ...row, group: groupShape(group) }]),
    });
    assert.deepEqual(reviewShape(incremental), reviewShape(full), step);
    return rows;
  }

  let rows = check('initial mailbox');
  for (let i = 0; i < 450; i += 1) {
    const action = pick(['open', 'close', 'archive', 'undo', 'arrive', 'reply', 'sort', 'move', 'clock', 'reveal', 'scope', 'details', 'idle']);
    const item = pick(state.items);
    const replace = (newItem) => {
      state.items = state.items.map((old) => old.id === item.id ? newItem : old);
    };
    if (action === 'open') {
      const id = pick(rows)?.id;
      state.selectedId = state.openedId = state.revealId = id;
      incremental.reading = full.reading = true;
    } else if (action === 'close') {
      state.openedId = state.revealId = undefined;
    } else if (action === 'archive' && item) {
      archived.set(item.id, item);
      state.items = state.items.filter(({ id }) => id !== item.id);
    } else if (action === 'undo' && archived.size) {
      const [id, restored] = pick([...archived]);
      state.items.push(restored);
      archived.delete(id);
    } else if (action === 'arrive') {
      state.items = [...state.items, message(now, 'new-' + nextId)];
    } else if (action === 'reply' && item) {
      const reply = message(now, item.mail.conversation, item.mail.account);
      Object.assign(reply.mail, { isReply: true, answersYou: true, canFeatureReply: true, group: 'reply', category: undefined });
      state.items = [...state.items, reply];
    } else if (action === 'sort' && item) {
      const lane = pick(lanes);
      // Some old projections can still be updated in place; neither reopened review may keep a stale lane.
      const mail = { ...item.mail, lane, sortState: lane ? 'model' : 'pending', group: lane === 'matters' ? 'reply' : undefined, canFeatureReply: lane === 'matters' };
      if (i % 2) replace({ ...item, mail });
      else Object.assign(item.mail, mail);
    } else if (action === 'move' && item) {
      replace({ ...item, pinned: !item.pinned, lowered: pick([true, false]), sectionChoice: pick(['recent', 'earlier', undefined]) });
    } else if (action === 'clock') {
      now += pick([-168, -1, 1, 168]) * hour;
    } else if (action === 'reveal') {
      incremental.reveal = full.reveal = pick(['all', 'priority', 'sorted']);
    } else if (action === 'scope') {
      state.mail.account = pick(['', 'mail:example', second]);
      state.mail.inboxLook = pick(['inbox', 'highlights']);
    } else if (action === 'details' && item) {
      state.mail.details[item.id] = { replyTo: { address: pick(['noreply@sender.example', 'person@sender.example']) } };
    }
    const step = `step ${i}, ${action}`;
    rows = check(step);
    if (i % 11 === 0) rows = check(step + ', repeated read');
  }
});

const article = (html, id) => html.match(new RegExp(`<article [^>]*id="item-${id}"[\\s\\S]*?</article>`))?.[0] || '';
const senderMark = (html) => html.match(/<span class="mail-sender-mark" data-tone="\d" aria-hidden="true">[^<]+<\/span>/)?.[0];

test('the Mail page shows sender identities in priority and compact inbox groups', () => {
  const items = [
    inbox('priority', 'Élodie Rivers <elodie@sender.example>', 'matters'),
    inbox('recent', 'Élodie Rivers With A Very Long Sender Name <ELODIE@sender.example>', 'recent', { read: true }),
    inbox('reading', 'harbour-news@sender.example', 'reading'),
  ];
  const state = { ...makeState(items), selectedItem: items[1] };
  const newsletter = article(renderMailPage(state), 'reading');
  assert.match(newsletter, /is-compact/);
  assert.match(senderMark(newsletter), />HN</);
  state.mail.presentation = 'cards';
  const html = renderMailPage(state);
  assert.match(html, /Needs a reply/);
  assert.match(html, /Worth knowing/);
  assert.match(html, /Newsletters/);
  const priority = article(html, 'priority');
  const recent = article(html, 'recent');
  const reading = article(html, 'reading');
  assert.match(priority, /is-card/);
  assert.match(priority, /Unread\./);
  assert.match(recent, /is-compact[^"]*is-read is-selected/);
  assert.match(recent, /aria-current="true"/);
  assert.doesNotMatch(recent, /Unread\./);
  assert.match(senderMark(priority), />ÉR</);
  assert.equal(senderMark(priority), senderMark(recent));
  assert.match(senderMark(reading), />HN</);
  assert.notEqual(senderMark(priority).match(/data-tone="\d"/)[0], senderMark(reading).match(/data-tone="\d"/)[0]);
  assert.doesNotMatch(recent, /origin-mark/);
  assert.match(recent, /mail-sender-mark[\s\S]*mail-row-content[\s\S]*Élodie Rivers With A Very Long Sender Name/);
});

test('receipts route to Tracking while Priority keeps the Orders and receipts row and the reader renders only available AI actions', () => {
  const held = inbox('receipt', 'Synthetic Store <receipts@store.example>', 'held', {
    mail: { box: 'inbox', account: 'mail:example', lane: 'held', category: 'receipt' },
  });
  const item = inbox('decision', 'Synthetic Sender', 'matters');
  Object.assign(item.mail, {
    ask: 'Confirm the booking',
    line: 'A new time is available.',
    replies: [{ label: 'Draft a yes', text: 'Yes, that works.' }],
  });
  const state = { ...makeState([item, held]), isReadOnly: false };
  Object.assign(state.mail, { details: {}, drafts: {} });
  const page = renderMailPage(state);
  assert.doesNotMatch(page, /id="item-receipt"/, 'receipt leaves Mail Priority rows');
  assert.match(page, /class="fold tr"[\s\S]*Orders and receipts[\s\S]*1[\s\S]*Tracking/, 'Priority foot links to Tracking');
  const trackingClosed = renderTrackingPanel(state);
  assert.match(trackingClosed, /data-tracking-group="receipts"[\s\S]*Receipts[\s\S]*Show/);
  const trackingOpen = renderTrackingPanel({ ...state, tracking: { receiptsOpen: true, receiptsShown: 25 } });
  assert.match(trackingOpen, /data-tracking-card="receipt"[\s\S]*Message receipt/);
  const summary = renderMailVoice(state, item) + renderReplies(state, item);
  assert.match(summary, /Confirm the booking[\s\S]*A new time is available\.[\s\S]*data-action="mail-reply" data-id="decision" data-n="0"[^>]*>Draft a yes/);
  assert.doesNotMatch(renderReplies({ ...state, isReadOnly: true }, item), /data-action="mail-reply"/);
  assert.equal(renderMailVoice(state, { ...item, private: { by: 'item' } }), '');
});

test('the Inbox leads with actionable evidence and keeps unsorted mail reachable below it', () => {
  const pending = inbox('pending', 'Unsorted Sender');
  const item = inbox('booking', 'Harbour Hall', 'matters', { why: 'This follows your booking request.', overview: 'The booking moved to 14:00.' });
  Object.assign(item.mail, {
    ask: 'Confirm by noon',
    line: 'The original time is unavailable.',
    summary: { text: 'The booking moved to 14:00.' },
  });
  const update = inbox('update', 'Pool Office', 'recent', { why: 'An update to your regular lesson.' });
  update.mail.line = 'The lesson moved to lane four.';
  const privateItem = inbox('private', 'Private Sender', 'matters', {
    pinned: true, private: { by: 'item' }, why: 'Stale private reason',
  });
  Object.assign(privateItem.mail, { ask: 'Stale private request', line: 'Stale private summary' });
  const state = { ...makeState([pending, update, item, privateItem]), isReadOnly: false };
  state.mail.presentation = 'cards';
  const html = renderMailPage(state);

  assert.match(html, /Needs a reply[\s\S]*id="item-booking"[\s\S]*Worth knowing[\s\S]*id="item-update"[\s\S]*Not sorted yet[\s\S]*id="item-pending"/);
  assert.match(article(html, 'booking'), /Harbour Hall[\s\S]*Can you confirm by noon[\s\S]*The booking moved to 14:00\.[\s\S]*This follows your booking request\.[\s\S]*Open to reply/);
  assert.doesNotMatch(article(html, 'booking'), /The original time is unavailable|Synthetic excerpt/);
  assert.match(article(html, 'update'), /The lesson moved to lane four\./);
  assert.doesNotMatch(html, /Stale private (?:request|summary|reason)/);
  assert.doesNotMatch(article(html, 'pending'), /mail-row-(?:request|reason|summary|next)/);
  assert.match(article(renderMailPage({ ...state, isReadOnly: true }), 'booking'), /Read request/);
});

test('Inbox reranking and quiet arrivals wait for a deliberate reveal, while new priority arrivals appear at the top without reordering existing rows', () => {
  const old = inbox('old', 'Existing Sender', 'recent');
  const existingPriority = inbox('existing-priority', 'First Priority', 'matters', { publishedAt: old.publishedAt - 5 });
  const ranked = { ...old, mail: { ...old.mail, ...replyEvidence, lane: 'matters', ask: 'Verify the revised times' } };
  const priority = inbox('priority', 'Priority Sender', 'matters', { publishedAt: old.publishedAt + 2 });
  const quiet = inbox('quiet', 'Update Sender', 'recent', { publishedAt: old.publishedAt + 1 });
  const state = { ...makeState([existingPriority, old]), ready: true, openedId: old.id, selectedId: old.id };
  const review = state.mail.inboxReview = newInboxReview();
  const shown = () => displayedInboxGroups(state, visibleMail(state)).map(({ id, items }) => [id, items.map((item) => item.id)]);

  assert.deepEqual(shown(), [['matters', ['existing-priority']], ['recent', ['old']]]);
  state.items = [existingPriority, old, quiet];
  assert.deepEqual(shown(), [['matters', ['existing-priority']], ['recent', ['old']]]);
  assert.equal(review.pendingPriority, 0);
  // New priority arrival prepends at the top of Needs a reply without moving existing rows; reranked `old` waits.
  state.items = [existingPriority, ranked, quiet, priority];
  assert.deepEqual(shown(), [['matters', ['priority', 'existing-priority']], ['recent', ['old']]]);
  assert.equal(review.pendingPriority, 1);
  review.reveal = 'priority';
  assert.deepEqual(shown(), [['matters', ['old', 'priority', 'existing-priority']]]);
  assert.deepEqual(shown(), [['matters', ['old', 'priority', 'existing-priority']]]);
  assert.equal(review.pendingPriority, 0);
  review.reveal = 'all';
  assert.deepEqual(shown(), [['matters', ['priority', 'old', 'existing-priority']], ['recent', ['quiet']]]);
});

test('showing a priority reply keeps the selected message of the conversation available and promotes to the newest message once unselected', () => {
  const open = inbox('open', 'Original Sender', 'recent');
  open.mail.conversation = 'same';
  const reply = inbox('reply', 'Reply Sender', 'matters', { publishedAt: open.publishedAt + 1 });
  reply.mail.conversation = 'same';
  reply.mail.line = 'Reply asks a new question before Sunday.';
  const other = inbox('other', 'Other Sender', 'recent', { publishedAt: open.publishedAt - 10 });
  const state = { ...makeState([open, other]), ready: true, openedId: open.id, selectedId: open.id };
  const review = state.mail.inboxReview = newInboxReview();
  assert.deepEqual(visibleMail(state).map(({ id }) => id), ['open', 'other']);
  state.items = [open, other, reply];
  assert.deepEqual(visibleMail(state).map(({ id }) => id), ['open', 'other']);
  assert.equal(review.pendingPriority, 1);
  review.reveal = 'priority';
  const [group] = displayedInboxGroups(state, visibleMail(state));
  assert.equal(group.id, 'matters');
  assert.deepEqual(group.items.map(({ id }) => id), ['open']);
  assert.equal(review.pendingPriority, 0);
  // Once the user selects another mail, the conversation row immediately follows its newest message (group, summary, time).
  state.openedId = other.id;
  state.selectedId = other.id;
  const afterGroups = displayedInboxGroups(state, visibleMail(state));
  const matters = afterGroups.find(({ id }) => id === 'matters');
  assert.deepEqual(matters.items.map(({ id }) => id), ['reply']);
  assert.equal(matters.items[0].mail.line, 'Reply asks a new question before Sunday.');
  assert.equal(matters.items[0].publishedAt, reply.publishedAt);
  state.query = 'Message reply';
  assert.deepEqual(visibleMail(state).map(({ id }) => id), ['reply']);
});

test('Fault 3: a new reply in an existing conversation rises immediately to the top of Needs a reply even while held, without reordering existing rows', () => {
  const yesterday = Date.now() - 20 * 3_600_000;
  const now = Date.now();
  const existing1 = inbox('existing-1', 'Existing One', 'matters', { publishedAt: yesterday + 120_000 });
  const existing2 = inbox('existing-2', 'Existing Two', 'matters', { publishedAt: yesterday + 60_000 });
  const jonahOld = inbox('jonah-old', 'Jonah Reed', 'recent', {
    title: 'Re: The flat keys',
    publishedAt: yesterday,
    mail: {
      account: 'mail:example', box: 'inbox', conversation: 'conv-keys', group: 'good', lane: 'recent',
      line: 'Jonah has received the flat keys and will drop them back next week.',
    },
  });
  const saltmarsh = inbox('saltmarsh', 'Saltmarsh Kitchen', 'recent', { publishedAt: yesterday + 60_000 });
  const jonahNew = inbox('jonah-new', 'Jonah Reed', 'matters', {
    title: 'Re: The flat keys',
    publishedAt: now,
    body: 'One more thing: could you tell me before Sunday which day the bins go out?',
    mail: {
      account: 'mail:example', box: 'inbox', conversation: 'conv-keys', group: 'reply', lane: 'matters',
      canFeatureReply: true, ask: 'Reply before Sunday',
      sourceQuestion: 'could you tell me before Sunday which day the bins go out?',
      line: 'Jonah asks for a reply before Sunday on which day the bins go out.',
    },
  });

  const state = { ...makeState([existing1, existing2, jonahOld, saltmarsh]), ready: true, openedId: saltmarsh.id, selectedId: saltmarsh.id };
  const review = state.mail.inboxReview = newInboxReview();
  assert.deepEqual(visibleMail(state, now).map(({ id }) => id), ['existing-1', 'existing-2', 'saltmarsh', 'jonah-old']);
  // Hold the current order as if the person is actively reading.
  review.reading = true;

  // New reply arrives in the same conversation
  state.items = [existing1, existing2, jonahOld, saltmarsh, jonahNew];
  // In Newest view, Jonah's thread immediately follows its newest message (time and summary)
  state.mail.inboxLook = 'newest';
  const newestRows = visibleMail(state, now);
  assert.equal(newestRows[0].id, 'jonah-new');
  assert.equal(newestRows[0].publishedAt, now);
  assert.match(newestRows[0].mail.line, /before Sunday/);

  // In Priority (even with review.reading = true and without clicking Show N new),
  // Jonah's new reply rises immediately to the top of Needs a reply without reordering existing rows.
  state.mail.inboxLook = 'inbox';
  const revealed = visibleMail(state, now);
  const groups = displayedInboxGroups(state, revealed, now);
  const matters = groups.find(({ id }) => id === 'matters');
  const recent = groups.find(({ id }) => id === 'recent');
  assert.deepEqual(matters?.items.map(({ id }) => id), ['jonah-new', 'existing-1', 'existing-2'], 'Jonah prepends at top of Needs a reply without reordering existing rows');
  assert.equal(matters?.items[0]?.publishedAt, now, 'Jonah row uses newest timestamp');
  assert.match(matters?.items[0]?.mail?.line || '', /before Sunday/, 'Jonah row uses newest summary');
  assert.ok(!recent?.items.some((i) => i.mail?.conversation === 'conv-keys'), 'old message leaves Worth knowing');
  assert.equal(review.pendingPriority, 0, 'newly arrived reply does not stay stuck behind Show N new');
});

test('a plain inbox uses local sender marks and escapes untrusted display names', () => {
  const items = [
    inbox('hostile', '<img src="https://tracker.example/x"> <from@sender.example>'),
    inbox('unknown', '…'),
  ];
  const state = makeState(items);
  state.server.mail.list[0].ai = 'none';
  const html = renderMailPage(state);
  const hostile = article(html, 'hostile');
  assert.match(hostile, /is-line/);
  assert.ok(senderMark(hostile));
  assert.match(hostile, /&lt;img/);
  assert.doesNotMatch(html, /<(?:img|iframe)\b|\bsrc="/);
  assert.match(article(html, 'unknown'), /mail-sender-mark[^>]+aria-hidden="true"><svg/);
});

test('Mail omits daily exhaustion and retains other sorting states and errors', () => {
  const exhausted = { active: true, budgetUsedUp: true, budgetLine: 'Daily limit detail', budgetCompact: 'Daily limit compact' };
  const items = [inbox('recent', 'Row Sender', 'recent')];
  for (const fallback of [exhausted, { ...exhausted, areas: { mail: exhausted } }]) {
    const state = makeState(items, { fallback });
    assert.doesNotMatch(renderMailPage(state), /Daily limit|Change limit|open-ai-daily|feed-fallback-meta/);
    state.server.mail.sorting = { problem: 'Could not sort messages.' };
    assert.match(renderMailPage(state), /Could not sort messages\./);
    state.server.mail.sorting = { usagePause: true, waiting: 2 };
    assert.match(renderMailPage(state), /Automatic sorting paused at your usage setting\./);
  }
  const fallback = { areas: { mail: { active: true, note: 'Sorted without your agent.' } } };
  assert.match(renderMailPage(makeState(items, { fallback })), /feed-fallback-meta[^>]*>Sorted without your agent\./);
});

test('sender marks fit beside long names in light and dark Mail lists', { skip: NO_BROWSER }, async (t) => {
  const css = (await Promise.all(['shared/values.css', 'shared/row.css', 'places/mail/mail.css'].map(
    (file) => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8'),
  ))).join('\n');
  const items = [
    inbox('recent', 'Elodie Rivers With An Exceptionally Long Sender Name', 'recent'),
    inbox('second', 'Harbour News', 'recent', { read: true }),
  ];
  const html = renderMailPage({ ...makeState(items), selectedItem: items[0] });
  const browser = await openBrowser();
  t.after(() => browser.close());
  for (const [width, theme, pane] of [[1100, 'light', 360], [320, 'black', 320], [1100, 'light', 940], [1100, 'black', 940]]) {
    const content = `<!DOCTYPE html><html data-theme="${theme}"><meta name="viewport" content="width=device-width"><style>${css}</style><main data-place="mail" style="max-width: ${pane}px">${html}</main></html>`;
    const page = await browser.page(`data:text/html,${encodeURIComponent(content)}`, { width, isDark: theme === 'black' });
    const rows = await page.run(() => [...document.querySelectorAll('.has-mail-sender')].map((row) => {
      const button = row.querySelector('.item');
      const mark = row.querySelector('.mail-sender-mark');
      const name = row.querySelector('.item-author');
      const subject = row.querySelector('.item-title').getBoundingClientRect();
      const time = row.querySelector('.item-time').getBoundingClientRect();
      return {
        columns: name.getBoundingClientRect().right < subject.left && subject.right < time.left,
        subjectLeft: subject.left,
        stacked: subject.top >= name.getBoundingClientRect().bottom,
        markBeforeName: mark.getBoundingClientRect().right < name.getBoundingClientRect().left,
        nameFits: name.getBoundingClientRect().right <= button.getBoundingClientRect().right,
        markWidth: mark.getBoundingClientRect().width,
        nameTruncates: name.scrollWidth > name.clientWidth,
        background: getComputedStyle(button).backgroundColor,
      };
    }));
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.ok(pane > 700 ? row.columns : row.stacked, JSON.stringify({ width, pane, row }));
      assert.ok(row.markBeforeName && row.nameFits && row.markWidth >= 24, JSON.stringify({ width, row }));
    }
    assert.equal(rows[0].subjectLeft, rows[1].subjectLeft);
    assert.ok(rows[0].nameTruncates);
    assert.notEqual(rows[0].background, rows[1].background);
  }
});

test('background mail leaves the viewport, reader and draft focus in place until asked to show arrivals', { skip: NO_BROWSER }, async (t) => {
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const message = (subject, ago) => ({ from: 'Taylor <taylor@sender.example>', subject, ago, text: 'Synthetic message.' });
  const home = [message('Waiting for an answer', 1), ...Array.from({ length: 12 }, (_, i) => message(`Update ${i + 1}`, i + 2))];
  let promote = false;
  const lanes = {
    id: 'inbox-arrivals-test',
    start: () => ({
      decorate(items) {
        return items.map((item) => {
          if (item.kind !== 'mail') return item;
          const priority = item.title === home[0].subject || item.title === 'Priority arrival' || (promote && item.title === 'Update 2');
          return { ...item, mail: { ...item.mail, ...(priority && replyEvidence), lane: priority ? 'matters' : 'recent' } };
        });
      },
    }),
  };
  const app = await startMailPage({ home, withOffice: false, modules: [aiStandIn(), lanes] });
  t.after(() => app.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1280, height: 600,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  await page.until(() => document.querySelectorAll('.mail-knowing .is-compact').length === 12);
  await page.run(() => {
    const row = [...document.querySelectorAll('.mail-knowing .item-card')].find(({ textContent }) => textContent.includes('Update 5'));
    row.querySelector('[data-action="select-item"]').click();
  });
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('Update 5'));
  await page.press('r');
  await page.until(() => document.activeElement.id === 'draft-text');
  await page.type('A draft stays here.');
  await page.until(() => document.querySelector('.compose-save')?.textContent === 'Saved as a draft');
  await page.run(() => { document.querySelector('[data-part="list"] .lst').scrollTop = 250; });
  const view = () => page.run(() => {
    const list = document.querySelector('[data-part="list"] .lst');
    const listTop = list.getBoundingClientRect().top;
    const rows = [...list.querySelectorAll('.item-card')];
    const row = rows.find((one) => one.getBoundingClientRect().bottom > listTop);
    return {
      ids: rows.map(({ id }) => id),
      top: list.scrollTop,
      anchor: row?.id,
      offset: row?.getBoundingClientRect().top - listTop,
      reader: document.querySelector('.detail-title')?.textContent,
      draft: document.querySelector('#draft-text')?.value,
      focus: document.activeElement.id,
    };
  });
  const before = await view();
  assert.ok(before.top > 0);
  assert.equal(before.focus, 'draft-text');
  assert.equal(before.draft, 'A draft stays here.');

  promote = true;
  app.home.messages.push(letter(message('Quiet arrival', 0.5), 30), letter(message('Priority arrival', 0.25), 31));
  const { accounts: [account] } = await app.call('mail/accounts');
  await app.call('mail/refresh', { ids: [account.id] });
  // Priority arrival appears at the top of Needs a reply without reordering existing rows or moving the viewport/draft;
  // reranked Update 2 waits behind "Show 1 new in Needs a reply".
  await page.until(() =>
    document.querySelector('[data-group="matters"]')?.textContent.includes('Priority arrival')
    && document.querySelector('[data-show-priority]')?.getAttribute('aria-label') === 'Show 1 new in Needs a reply');
  const after = await view();
  assert.equal(after.anchor, before.anchor, 'visible scroll anchor stays on the same row');
  assert.ok(Math.abs(after.offset - before.offset) <= 1, `List row moved from ${before.offset} to ${after.offset}`);
  assert.equal(after.reader, before.reader);
  assert.equal(after.draft, before.draft);
  assert.equal(after.focus, before.focus);
  const needs = () => page.run(() => document.querySelector('[data-group="matters"]')?.textContent);
  assert.match(await needs(), /Priority arrival[\s\S]*Waiting for an answer/);

  await page.click('[data-show-priority]');
  assert.match(await needs(), /Update 2[\s\S]*Priority arrival|Priority arrival[\s\S]*Update 2/);
  assert.doesNotMatch(await page.run(() => document.querySelector('[data-part="list"] .lst').textContent), /Quiet arrival/);
  assert.equal((await view()).draft, before.draft);
  assert.equal((await view()).reader, before.reader);
  assert.equal(await page.run(() => document.activeElement.dataset.action), 'fold-group');

  await page.run(() => {
    document.querySelector('#draft-text').focus();
    document.querySelector('[data-action="mail-inbox-arrivals"]').click();
  });
  await page.until(() => document.querySelector('.mail-knowing')?.textContent.includes('Quiet arrival'));
  assert.equal((await view()).draft, before.draft);
  assert.equal((await view()).reader, before.reader);
  assert.equal((await view()).focus, 'draft-text');
  assert.equal(await page.run(() => document.querySelector('[data-show-priority]')), null);
  assert.deepEqual(page.problems, []);
});

test('archiving an "N similar" row keeps remaining similar mails on screen instead of hiding them behind Show N new', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const similar = (n, lane = 'recent') => ({
    id: `sim-${lane}-${n}`,
    kind: 'mail',
    status: 'active',
    title: lane === 'matters' ? `Parcel needs a delivery choice — #${100 + n}` : `System alert notice — #${100 + n}`,
    author: lane === 'matters' ? 'Post Office <parcel@post-office.example>' : 'Harbour Monitor <alerts@monitor.example>',
    body: lane === 'matters' ? 'Your parcel did not fit in the box. Please pick a new delivery choice.' : 'Automated alert status update.',
    gist: lane === 'matters' ? 'Parcel needs a delivery choice.' : 'Automated alert status update.',
    publishedAt: now - n * 60_000,
    mail: {
      account: 'mail:home',
      box: 'inbox',
      conversation: `conv-sim-${lane}-${n}`,
      group: lane === 'matters' ? 'reply' : 'good',
      lane,
      ...(lane === 'matters' ? { sourceQuestion: 'Pick a new delivery slot?', canFeatureReply: true } : {}),
      ask: lane === 'matters' ? 'Pick a delivery choice' : '',
      line: lane === 'matters' ? 'Parcel needs a delivery choice.' : 'Automated alert status update.',
      isAutomatedOrBulk: true,
      sortState: 'model',
    },
  });
  const other = {
    id: 'normal-1',
    kind: 'mail',
    status: 'active',
    title: 'Book club on Thursday',
    author: 'Nora <nora@club.example>',
    body: 'Can you bring chairs?',
    gist: 'Can you bring chairs?',
    publishedAt: now - 30_000,
    mail: { account: 'mail:home', box: 'inbox', conversation: 'conv-n1', lane: 'matters', ...replyEvidence, sortState: 'model' },
  };
  const stateOf = (items, review) => ({
    ready: true,
    isServerMode: true,
    section: 'mail',
    statusFilter: 'active',
    query: '',
    selectedId: null,
    openedId: null,
    items,
    server: { mail: { list: [{ source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' }] } },
    mail: { isOn: true, account: '', lists: {}, folders: [], details: {}, inboxReview: review },
  });

  // Worth knowing ("recent"): archiving 16-similar row must keep 15-similar on screen with 0 held arrivals.
  const knowingReview = newInboxReview();
  const knowingAll = Array.from({ length: 16 }, (_, idx) => similar(idx + 1, 'recent'));
  const kBefore = inboxReviewRows(stateOf([other, ...knowingAll], knowingReview), now);
  assert.equal(kBefore.find((r) => r.id === 'sim-recent-1')?.mail?.repeatCount, 16);
  assert.equal(knowingReview.pendingArrivals, 0);

  const kAfter = inboxReviewRows(stateOf([other, ...knowingAll.slice(1)], knowingReview), now);
  assert.equal(kAfter.find((r) => r.id === 'sim-recent-2')?.mail?.repeatCount, 15, 'Worth knowing 15-similar row stays on screen');
  assert.equal(knowingReview.pendingArrivals, 0, 'Worth knowing archiving must not create Show 15 new');

  // Undo brings sim-recent-1 back and re-collapses all 16 under sim-recent-1 with 0 pending arrivals.
  const kUndone = inboxReviewRows(stateOf([other, ...knowingAll], knowingReview), now);
  assert.equal(kUndone.find((r) => r.id === 'sim-recent-1')?.mail?.repeatCount, 16);
  assert.equal(kUndone.some((r) => r.id === 'sim-recent-2'), false);
  assert.equal(knowingReview.pendingArrivals, 0);

  // Needs a reply ("matters"): archiving 16-similar row keeps 15-similar in place (not top, not Show 15 new).
  const mattersReview = newInboxReview();
  const mattersAll = Array.from({ length: 16 }, (_, idx) => similar(idx + 1, 'matters'));
  const mBefore = inboxReviewRows(stateOf([other, ...mattersAll], mattersReview), now);
  assert.deepEqual(mBefore.map((r) => r.id), ['normal-1', 'sim-matters-1']);
  assert.equal(mBefore[1].mail?.repeatCount, 16);

  const mAfter = inboxReviewRows(stateOf([other, ...mattersAll.slice(1)], mattersReview), now);
  assert.deepEqual(mAfter.map((r) => r.id), ['normal-1', 'sim-matters-2'], '15-similar stays in its slot below normal-1');
  assert.equal(mAfter[1].mail?.repeatCount, 15);
  assert.equal(mattersReview.pendingArrivals, 0);
});

test('undo (Z) restores a Needs-a-reply mail to its old place rather than the top, while brand-new replies still prepend', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const replyMail = (id, minsAgo) => ({
    id,
    kind: 'mail',
    status: 'active',
    title: `Reply ${id}`,
    author: `${id} <${id}@example.com>`,
    body: `Question from ${id}?`,
    gist: `Question from ${id}?`,
    publishedAt: now - minsAgo * 60_000,
    mail: { account: 'mail:home', box: 'inbox', conversation: `conv-${id}`, lane: 'matters', ...replyEvidence, sortState: 'model' },
  });
  const m1 = replyMail('m1', 10);
  const m2 = replyMail('m2', 20);
  const m3 = replyMail('m3', 30);
  const m4 = replyMail('m4', 40);
  const review = newInboxReview();
  const stateOf = (items) => ({
    ready: true,
    isServerMode: true,
    section: 'mail',
    statusFilter: 'active',
    query: '',
    selectedId: null,
    openedId: null,
    items,
    server: { mail: { list: [{ source: 'mail:home', label: 'Home', ai: 'agent', state: 'ok' }] } },
    mail: { isOn: true, account: '', lists: {}, folders: [], details: {}, inboxReview: review },
  });

  // Initial order: [m1, m2, m3, m4].
  assert.deepEqual(inboxReviewRows(stateOf([m1, m2, m3, m4]), now).map((r) => r.id), ['m1', 'm2', 'm3', 'm4']);

  // Archive m3 (3rd row).
  assert.deepEqual(inboxReviewRows(stateOf([m1, m2, m4]), now).map((r) => r.id), ['m1', 'm2', 'm4']);

  // Undo (Z) brings m3 back -> must return to index 2 ([m1, m2, m3, m4]), NOT the top!
  assert.deepEqual(inboxReviewRows(stateOf([m1, m2, m3, m4]), now).map((r) => r.id), ['m1', 'm2', 'm3', 'm4']);

  // A brand-new reply m5 arriving later still prepends at the top ([m5, m1, m2, m3, m4]).
  const m5 = replyMail('m5', 1);
  assert.deepEqual(inboxReviewRows(stateOf([m1, m2, m3, m4, m5]), now).map((r) => r.id), ['m5', 'm1', 'm2', 'm3', 'm4']);
});
