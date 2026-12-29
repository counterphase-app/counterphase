import assert from 'node:assert/strict';
import test from 'node:test';
import { mailActions } from '../src/places/mail/actions.js';
import { followMail } from '../src/places/mail/follow.js';
import { newInboxReview } from '../src/places/mail/inboxReview.js';
import { listQuery, visibleMail } from '../src/places/mail/list.js';
import { renderMailPage } from '../src/places/mail/page.js';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';
import { imapTime } from './mail-server.mjs';

const HOUR = 3_600_000;
const home = { source: 'home', label: 'Home', ai: 'agent', state: 'ok' };
const office = { source: 'office', label: 'Office', ai: 'none', state: 'ok' };

function letter(id, options = {}, meta = {}) {
  return {
    id, kind: 'mail', status: 'active', title: id, author: 'Sam & Lee <sam@example.test>', sourceLabel: 'Home',
    publishedAt: T0 - HOUR, body: 'Hello,\n\nPlease bring the <blue> copy.\n\nOn Monday,\nJamie wrote:\nOlder words belong to Jamie.',
    gist: 'First words', chips: [], ...options,
    mail: { account: home.source, box: 'inbox', conversation: id, ...meta },
  };
}

function state(items, inboxLook = 'highlights') {
  return {
    section: 'mail', statusFilter: 'active', query: '', ready: true, isServerMode: true, felt: {},
    server: { mail: { list: [home, office] } }, items,
    view: { density: {}, folded: [], whole: [], batches: {} },
    mail: { isOn: true, account: '', inboxLook, lists: {}, details: {}, inboxReview: newInboxReview() },
  };
}

function render(view) {
  return renderMailPage({ ...view, visibleItems: visibleMail(view, T0) });
}
const ids = (view) => visibleMail(view, T0).map(({ id }) => id);

test('highlights use attributed message text, with recent replies and urgent subjects from any sender', () => {
  const view = state([
    letter('routine', { publishedAt: T0 - 1 }),
    letter('urgent', { title: 'Action required by Friday', author: 'New sender <new@example.test>' }),
    letter('bulk', { title: 'Urgent sale' }, { isAutomatedOrBulk: true }),
    letter('old', { publishedAt: T0 - 8 * 24 * HOUR }, { isReply: true }),
    letter('answered', {}, { isReply: true, isAnswered: true }),
    letter('latest', { publishedAt: T0 - 2 * HOUR }, { isReply: true, conversation: 'thread', summary: { text: 'Generated claim' } }),
    letter('earlier', { publishedAt: T0 - 3 * HOUR }, { isReply: true, conversation: 'thread' }),
    letter('private', { title: 'Urgent private message' }, { account: office.source, conversation: 'thread' }),
  ]);
  assert.deepEqual(ids(view), ['urgent', 'latest']);
  const markup = render(view);
  assert.match(markup, /New sender[\s\S]*Sam &amp; Lee · Home/);
  assert.match(markup, /<time datetime=[\s\S]*Please bring the &lt;blue&gt; copy\./);
  assert.match(markup, /Open original[\s\S]*data-action="mail-highlight-reply"/);
  assert.doesNotMatch(markup, /Generated claim|Older words|Urgent private message|data-action="(?:draft-send|mail-archive-all)"/);
  assert.doesNotMatch(render({ ...view, isReadOnly: true }), /data-action="mail-highlight-reply"/);

  view.mail.inboxLook = 'newest';
  assert.deepEqual(ids(view), ['routine', 'urgent', 'bulk', 'answered', 'latest', 'old']);
  view.mail.account = office.source;
  assert.deepEqual(ids(view), ['private']);
});

test('search and folder scopes bypass the selected Inbox presentation', () => {
  const view = state([letter('routine')]);
  view.query = 'routine';
  assert.deepEqual(ids(view), ['routine']);
  assert.doesNotMatch(render(view), /aria-label="Inbox view"/);
  view.query = '';
  view.statusFilter = 'folder';
  view.mail.folder = { account: office.source, path: 'Receipts', name: 'Receipts' };
  view.mail.lists[listQuery(view)] = { items: [letter('folder-message', {}, { account: office.source, box: 'folder' })] };
  assert.deepEqual(ids(view), ['folder-message']);
  assert.doesNotMatch(render(view), /aria-label="Inbox view"/);
});

test('quiet arrivals leave the open reply and draft in place even when admitted', () => {
  const view = state([letter('first', {}, { isReply: true, conversation: 'thread' })]);
  assert.deepEqual(ids(view), ['first']);
  view.openedId = view.selectedId = 'first';
  const draft = { text: 'Draft in progress' };
  view.mail.drafts = { draft };
  view.mail.details.first = { answer: 'draft' };
  view.items.push(letter('new-reply', { publishedAt: T0 - 2 }, { isReply: true, conversation: 'thread' }),
    letter('urgent', { title: 'Urgent deadline', publishedAt: T0 - 1 }));
  assert.deepEqual(ids(view), ['first']);
  assert.match(render(view), /data-action="mail-inbox-arrivals">Show 2 new/);
  view.mail.inboxReview.reveal = 'all';
  assert.deepEqual(ids(view), ['urgent', 'first']);
  view.mail.inboxLook = 'newest';
  assert.deepEqual(ids(view), ['urgent', 'first']);
  assert.equal(view.openedId, 'first');
  assert.equal(view.selectedId, 'first');
  assert.equal(view.mail.drafts.draft, draft);
});

test('the direct Reply control reuses the draft for an open original', async () => {
  const view = state([letter('first', {}, { isReply: true })]);
  view.openedId = view.selectedId = 'first';
  view.visibleItems = visibleMail(view, T0);
  view.mobileDetailOpen = true;
  view.mail.details.first = { answer: 'draft' };
  view.mail.drafts = { draft: { draft: { isFresh: false, text: 'Draft in progress' } } };
  let focused = false;
  let revealed = null;
  let shortCall = null;
  const store = {
    getState: () => view,
    revealDraft: (id) => { revealed = id; },
    shortReply: (id, value) => { shortCall = [id, value]; },
    answerMail: () => assert.fail('Existing reply should be reused'),
  };
  const field = { value: 'Draft in progress', closest: () => null, scrollIntoView() {}, focus() { focused = true; } };
  mailActions['mail-highlight-reply']({ store, root: { querySelector: () => field }, id: 'first' });
  await Promise.resolve();
  assert.equal(revealed, 'draft');
  assert.deepEqual(shortCall, ['draft', false]);
  assert.equal(focused, true);
});

test('a passive highlight and a reply preview do not mark the message read', async (t) => {
  const selectedItem = letter('urgent', { title: 'Urgent notice' });
  const view = state([selectedItem]);
  view.selectedItem = selectedItem;
  view.server.mail.settings = { marksRead: true };
  view.mail.stamp = 0;
  view.mail.unfolded = [];
  view.mail.details = {};
  const marks = [];
  let update;
  const store = {
    getState: () => view,
    subscribe(listener) { update = listener; return () => {}; },
    loadMailFollowUps() {},
    setMailFolders() {},
    setMailDetail(id, detail) { view.mail.details[id] = detail; },
    markMail(id) { marks.push(id); },
  };
  const follow = followMail({ store, call: async () => ({ accounts: [] }), isCover: () => false, stayMs: 0 });
  t.after(() => follow.stop());
  update(view);
  await until(() => view.mail.details.urgent?.isLoaded, 'passive message preview');
  assert.deepEqual(marks, []);

  view.openedId = view.mail.replyPreviewId = selectedItem.id;
  view.mail.stamp++;
  view.mail.details = {};
  update(view);
  await until(() => view.mail.details.urgent?.isLoaded, 'reply preview');
  assert.deepEqual(marks, []);

  view.mail.replyPreviewId = null;
  update(view);
  await until(() => marks.length, 'explicit original opens');
  assert.deepEqual(marks, ['urgent']);
});

test('the real mail store projects reply and bulk signals from synthetic message headers', async (t) => {
  const body = 'Please bring the blue copy.';
  const synthetic = (uid, title, headers = {}) => ({
    uid, at: imapTime(T0 - uid * HOUR),
    raw: message({ From: 'Sam <sam@example.test>', Subject: title, 'Message-ID': `<${uid}@example.test>`, ...headers }, body),
  });
  const box = await startImap(t, { messages: [
    synthetic(1, 'Re: Copy', { 'In-Reply-To': '<root@example.test>' }),
    synthetic(2, 'Urgent digest', { 'List-Id': '<digest.example.test>' }),
    synthetic(3, 'Automatic reply', { 'Auto-Submitted': 'auto-replied' }),
  ] });
  const app = await startModule(t, { dataDir: await tempDir(t) });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label: 'Home' });
  await until(() => app.items().length === 3, 'synthetic inbox');
  const byTitle = Object.fromEntries(app.items().map((item) => [item.title, item.mail]));
  assert.equal(byTitle['Re: Copy'].isReply, true);
  assert.equal(byTitle['Urgent digest'].isAutomatedOrBulk, true);
  assert.equal(byTitle['Automatic reply'].isAutomatedOrBulk, true);
  assert.equal(byTitle['Re: Copy'].isAutomatedOrBulk, undefined);
});

test('stored individual and bulk requests show exact dated passages from the latest scoped mail', async (t) => {
  const request = 'Please confirm Year 1 collection arrangements by Tuesday 22 December.';
  const change = 'Year 1 finishes 12.30 pm Thursday 24 December.';
  const newsletter = `Welcome to our weekly newsletter. ${'Here is another update from our classrooms. '.repeat(55)}${request} ${change}`;
  const synthetic = (uid, title, body, headers = {}) => ({
    uid, at: imapTime(T0 - (20 - uid) * HOUR),
    raw: message({ From: 'School Office <school@example.test>', Subject: title, 'Message-ID': `<school-${uid}@example.test>`, ...headers }, body),
  });
  const box = await startImap(t, { messages: [
    synthetic(1, 'Friday news', newsletter, { 'List-Id': '<school.example.test>' }),
    synthetic(2, 'Friday news from class', newsletter, { From: 'New Teacher <teacher@example.test>' }),
    synthetic(3, 'December offer', 'Please confirm your discount by Friday. Last chance to save 25% off.'),
    synthetic(4, 'Special bulletin', 'Please confirm your discount by Friday.'),
    synthetic(5, 'Collection plan', 'Please confirm collection by Monday.'),
    synthetic(6, 'Re: Collection plan', 'The earlier request was withdrawn.\r\n\r\nOn Monday,\r\nSchool Office wrote:\r\nPlease confirm collection by Monday.',
      { 'In-Reply-To': '<school-5@example.test>', 'List-Id': '<school.example.test>' }),
    synthetic(7, 'Collection time', 'Please confirm collection by Monday.'),
    synthetic(8, 'Re: Collection time', 'Please confirm collection by Thursday. Year 1 finishes at noon Thursday.',
      { 'In-Reply-To': '<school-7@example.test>' }),
  ] });
  const app = await startModule(t, { dataDir: await tempDir(t), fetchFn: () => assert.fail('External fetch') });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label: 'Home' });
  await until(() => app.items().length === 8, 'stored synthetic mail');
  const stored = app.items();
  const source = stored[0].mail.account;
  const privateItem = letter('Other account', { body: 'Please reply by Friday.' }, { account: office.source });
  const view = state([...stored, privateItem]);
  view.server.mail.list = [{ ...home, source }, { ...office, ai: 'agent' }];
  view.mail.account = source;
  const draft = { text: 'Draft in progress' };
  view.mail.drafts = { draft };
  const snapshot = structuredClone(view.items);
  const markup = render(view);
  assert.deepEqual(visibleMail(view, T0).map(({ title }) => title), ['Re: Collection time', 'Friday news from class', 'Friday news']);
  assert.ok(markup.includes(`<blockquote>${request} ${change}</blockquote>`));
  assert.equal(markup.split(request).length - 1, 2);
  assert.match(markup, /New Teacher · Home[\s\S]*School Office · Home/);
  assert.match(markup, /Please confirm collection by Thursday\. Year 1 finishes at noon Thursday\./);
  assert.doesNotMatch(markup, /classrooms|by Monday|discount|Other account/);
  assert.deepEqual(view.items, snapshot);
  assert.equal(view.mail.drafts.draft, draft);
  assert.deepEqual(app.items(), stored);
  assert.doesNotMatch(box.commands.join('\n'), /\b(?:STORE|MOVE|COPY|APPEND|EXPUNGE)\b/);
  const other = state(view.items);
  other.server.mail.list = view.server.mail.list;
  other.mail.account = office.source;
  assert.deepEqual(ids(other), [privateItem.id]);
  assert.doesNotMatch(render(other), /School Office|Year 1/);
});

test('Newest first pages beyond recent items within the selected account', () => {
  const view = state([letter('recent')], 'newest');
  view.mail.account = home.source;
  const key = listQuery(view);
  assert.equal(key, 'box=inbox&account=home');
  view.mail.lists[key] = { items: [letter('recent'), letter('historical', { publishedAt: T0 - 400 * 24 * HOUR }), letter('private', {}, { account: office.source })], hasMore: true };
  assert.deepEqual(ids(view), ['recent', 'historical']);
  assert.match(render(view), /Show older mail/);
  view.mail.inboxLook = 'inbox';
  assert.equal(listQuery(view), null);
  assert.deepEqual(ids(view), ['recent']);
});
