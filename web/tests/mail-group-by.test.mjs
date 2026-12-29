/** Group by in Mail: type, topic and sender, from rules and what is already known. Invented mail only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AGENT_MAIL_FIELDS } from '../server/contract.mjs';
import { senderTypeOf, typeFacts } from '../server/modules/mail/sender-type.mjs';
import { groupedMail, mailTypeOf, withoutSignInWords } from '../src/places/mail/groupBy.js';
import { shownInboxRows } from '../src/places/mail/grouping.js';
import { keepGroups } from '../src/places/mail/inboxReview.js';
import { renderMailCompact } from '../src/places/mail/rows.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { readSorting, LEAN_SORT_PROMPT, LEAN_SORT_SCHEMA, SORT_PROMPT, SORT_SCHEMA } from '../server/modules/mail/sort-prompt.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 12);
const CODE = '640219';
const row = (id, author, title, mail = {}, { ago = 1, ...more } = {}) => ({ id, kind: 'mail', status: 'active', author, title, body: '', gist: '', publishedAt: NOW - ago * HOUR, mail: { box: 'inbox', account: 'home', ...mail }, ...more });
const robot = { senderType: 'robot', isAutomatedOrBulk: true };
const rows = [
  row('friend', 'Odile Farrow <odile@farrow.example>', 'Invoice for the weekly dinner', { senderType: 'person', youWrote: true, category: 'receipt' }, { ago: 9 }),
  row('stranger', 'Bex Alder <bex@alder.example>', 'My weekly letter', { senderType: 'person', displayCategory: 'newsletter' }, { ago: 8 }),
  row('club', 'Harbour Rowing Club <info@harbourrowing.example>', 'Training on Saturday', { senderType: 'desk' }, { ago: 7 }),
  row('order', 'Paper Tide <orders@papertide.example>', 'Order confirmed: two notebooks', { senderType: 'desk', category: 'receipt' }, { ago: 6 }),
  row('parcel', 'Paper Tide <dispatch@papertide.example>', 'On its way', { ...robot, category: 'delivery' }, { ago: 5 }),
  row('receipt', 'Tea House <billing@teahouse.example>', 'Your receipt', { ...robot, category: 'receipt' }, { ago: 4 }),
  row('statement', 'Mill Bank <no-reply@millbank.example>', 'Your monthly statement', robot, { ago: 3 }),
  row('code', 'Harbour <no-reply@harbour.example>', `${CODE} is your Harbour code`, { ...robot, signInCode: CODE, displayCategory: 'notification' }, { gist: `Use ${CODE} to sign in`, overview: `The code is ${CODE}` }),
  row('link', 'Lantern <no-reply@lantern.example>', 'Your magic link', robot, { ago: 2 }),
  row('old', 'Harbour <no-reply@harbour.example>', 'Your verification code is 118822', { ...robot, isSignIn: true }, { ago: 24 }),
  row('news', 'The Slow Letter <post@slowletter.example>', 'On mending things', { ...robot, category: 'newsletter' }),
  row('notice', 'Boards <notifications@boards.example>', 'Mina commented on your card', { ...robot, category: 'notification' }),
  row('promo', 'Tea House <offers@teahouse.example>', '20% off all tins', { ...robot, category: 'promotion' }),
];
const shape = (groups) => groups.map(({ title, items }) => [title, items.map(({ id }) => id)]);

test('each type has its group, in the agreed order, and dead codes are apart and folded', () => {
  const groups = groupedMail(rows, 'type', NOW);
  assert.deepEqual(shape(groups), [
    ['People', ['stranger', 'friend']], ['Organisations', ['club']], ['Deliveries and orders', ['parcel', 'order']],
    ['Receipts and money', ['statement', 'receipt']], ['Sign-in codes and links', ['code', 'link']], ['Older codes', ['old']],
    ['Newsletters', ['news']], ['Notifications', ['notice']], ['Other', ['promo']],
  ]);
  assert.equal(groups.find(({ title }) => title === 'Older codes').isQuiet, true);
  assert.deepEqual(shape(groupedMail(rows.slice(2, 3), 'type', NOW)), [['Organisations', ['club']]], 'empty groups are left out');
});

test('a sign-in row has none of the mail’s words, in any attribute', () => {
  const state = { isServerMode: true, section: 'mail', statusFilter: 'active', query: '', items: rows, felt: {}, shortcuts: {}, mail: { isOn: true, details: {} }, server: { mail: { list: [] } } };
  for (const id of ['code', 'old']) {
    const html = renderMailCompact(state, withoutSignInWords(rows.find((item) => item.id === id)), { hasTracking: true });
    assert.match(html, /Harbour/);
    assert.match(html, /Sign-in code/);
    assert.doesNotMatch(html, /640219|118822/);
  }
});

test('topic uses the labels there are; sender joins an organisation and folds single mails', () => {
  const labelled = [{ ...rows[0], localLabel: { label: 'money' } }, { ...rows[1], localLabel: { label: 'work' } }, rows[2]];
  assert.deepEqual(shape(groupedMail(labelled, 'topic', NOW)), [['Work', ['stranger']], ['Money', ['friend']], ['No topic', ['club']]]);
  const senders = groupedMail(rows, 'sender', NOW);
  assert.deepEqual(shape(senders).slice(0, 3), [['Harbour', ['code', 'old']], ['Tea House', ['promo', 'receipt']], ['Paper Tide', ['parcel', 'order']]]);
  assert.equal(senders.at(-1).title, 'One-off senders');
  const hostile = ['a', 'b'].map((id) => row(id, 'X <"onclick=x"@bad.example>', id, { senderType: 'person' }));
  assert.doesNotMatch(groupedMail(hostile, 'sender', NOW)[0].id, /"/);
});

test('the sender’s type and private mail come from rules, and never cross the agents’ door', () => {
  const type = (name, address) => senderTypeOf({ name, address });
  assert.deepEqual([type('Odile Farrow', 'odile@farrow.example'), type('East Pool', 'lessons@eastpool.example'), type('Riverside Chess Club', 'riverside@gmail.com'), type('Boards', 'no-reply@boards.example')], ['person', 'desk', 'desk', 'robot']);
  const facts = typeFacts({ author: 'Riverside Chess Club <play@riverside.example>' }, { isSignIn: false, conversation: [], correspondents: new Set(['play@riverside.example']) });
  assert.deepEqual(facts, { senderType: 'desk', youWrote: true });
  for (const field of ['senderType', 'youWrote', 'isSignIn', 'signInCode', 'sortedType', 'sortedTopic']) assert.equal(AGENT_MAIL_FIELDS.includes(field), false, field);
  const mine = (title, mail) => mailTypeOf(row('p', 'Vera Solberg <vera@office.example>', title, { group: 'good', sortState: 'private', ...mail }, { private: { by: 'account' } }));
  assert.equal(mine('Agenda', { senderType: 'person' }), 'people');
  assert.equal(mine('Your parcel', { ...robot, displayCategory: 'delivery' }), 'deliveries');
  assert.equal(mine('Your code', { ...robot, isSignIn: true }), 'signin');
  assert.equal(mine('Something', { senderType: 'desk', isAutomatedOrBulk: true }), 'other');
});

test('the sorter’s type and topic change no lane, and an unknown one is dropped alone', () => {
  for (const prompt of [SORT_PROMPT, LEAN_SORT_PROMPT]) assert.match(prompt, /- type: for every mail[^\n]*"booking" \(travel, tickets[^\n]*\n- topic: only when/);
  for (const schema of [SORT_SCHEMA, LEAN_SORT_SCHEMA]) {
    const { properties, required } = schema.properties.items.items;
    assert.equal(properties.type.enum.length, 10);
    assert.ok(!required.includes('type') && !required.includes('topic'));
  }
  const plain = [
    { lane: 'matters', group: 'reply', rank: 80, ask: 'Answer by noon' }, { lane: 'recent', rank: 40 }, { lane: 'earlier', category: 'receipt', kind: 'receipt' },
    { lane: 'reading', category: 'promotion' }, { lane: 'reading' }, { lane: 'held', category: 'notification' },
  ].map((entry, index) => ({ n: index + 1, line: 'An ordinary mail.', ...entry }));
  const mails = plain.map(() => ({ from: 'Odile <odile@farrow.example>', title: 'Boxes', at: NOW, text: 'The boxes are packed.' }));
  const extras = [{ type: 'person', topic: 'home' }, { type: 'booking', topic: 'none' }, { type: 'spaceship' }, { type: null, topic: 7 }, { type: 'newsletter' }, {}];
  for (const lean of [false, true]) {
    const read = (items) => readSorting(JSON.stringify({ items }), mails, false, { lean });
    const without = read(plain);
    const withFields = read(plain.map((entry, index) => ({ ...entry, ...extras[index] })));
    assert.ok(without.every(Boolean));
    assert.deepEqual(withFields.map(({ type: _type, topic: _topic, ...rest }) => rest), without);
    assert.deepEqual(withFields.map(({ type, topic }) => [type, topic]), [['person', 'home'], ['booking', undefined], [undefined, undefined], [undefined, undefined], ['newsletter', undefined], [undefined, undefined]]);
  }
});

test('the sorter’s type comes before rules, except where a code would show', () => {
  const typeOf = (id, mail) => { const item = rows.find((one) => one.id === id); return mailTypeOf({ ...item, mail: { ...item.mail, ...mail } }); };
  assert.equal(typeOf('stranger', { sortedType: 'organisation' }), 'organisations');
  assert.equal(typeOf('notice', { sortedType: 'booking' }), 'bookings');
  assert.equal(typeOf('notice', { kind: 'booking' }), 'bookings');
  assert.equal(typeOf('notice', { sortedType: 'constructor' }), 'notifications');
  for (const id of ['code', 'old']) assert.equal(typeOf(id, { sortedType: 'notification' }), 'signin');
  const booked = { ...rows[5], id: 'booked', mail: { ...rows[5].mail, sortedType: 'booking' } };
  assert.deepEqual(groupedMail([...rows, booked], 'type', NOW).map(({ title }) => title).slice(3, 6), ['Receipts and money', 'Bookings', 'Sign-in codes and links']);
  const topics = ['home', 'school', 'travel', 'clubs'].map((sortedTopic) => ({ ...rows[0], id: sortedTopic, mail: { ...rows[0].mail, sortedTopic } }));
  const ruled = { ...topics[0], id: 'ruled', localLabel: { label: 'work', action: 'person-rule' } };
  const guessed = { ...topics[0], id: 'guessed', localLabel: { label: 'work', action: 'rule' } };
  assert.deepEqual(shape(groupedMail([...topics, ruled, guessed], 'topic', NOW)), [['Work', ['ruled']], ['Home', ['home', 'guessed']], ['School', ['school']], ['Travel', ['travel']], ['Clubs', ['clubs']]]);
});

test('the keyboard order goes from group to group and stops at a folded one', () => {
  const groups = groupedMail(rows, 'type', NOW);
  const items = keepGroups(groups.flatMap((group) => group.items), groups);
  const state = { section: 'mail', statusFilter: 'active', query: '', place: { id: 'mail' }, view: { folded: [], density: {}, whole: [], batches: {} }, mail: { inboxGrouping: 'type' } };
  const ids = shownInboxRows(state, items, { folds: true }).map((item) => (item.isFold ? 'fold' : item.id));
  assert.deepEqual(ids, ['stranger', 'friend', 'club', 'parcel', 'order', 'statement', 'receipt', 'code', 'link', 'fold', 'news', 'notice', 'promo']);
});

const HOME = [
  { from: 'Odile Farrow <odile@farrow.example>', subject: 'Book stall', ago: 1, text: 'The boxes are packed.' },
  { from: 'East Pool <lessons@eastpool.example>', subject: 'Lesson in lane 4', ago: 2, text: 'The time stays the same.' },
  { from: 'East Pool <lessons@eastpool.example>', subject: 'Pool closed on Friday', ago: 3, text: 'We are closed for a day.' },
  { from: 'Harbour <no-reply@harbour.example>', subject: `${CODE} is your verification code`, ago: 0.1, text: `Your verification code is ${CODE}.` },
  { from: 'Lantern <no-reply@lantern.example>', subject: '771203 is your verification code', ago: 30, text: 'Your verification code is 771203.' },
];

test('Group by is chosen in the head, kept after a reload, and works for private mail without a model', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const prompts = [];
  const app = await startMailPage({ home: HOME, modules: [aiStandIn(({ prompt }) => {
    prompts.push(prompt);
    const { mails = [] } = JSON.parse(prompt);
    return { tokens: [10, 10], text: JSON.stringify({ items: mails.map(({ n }) => ({ n, lane: 'recent', group: 'good', line: 'An ordinary mail.' })) }) };
  })] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { width: 360, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  const choose = async (menu, label) => {
    await page.until((name) => document.querySelector(`[data-menu="${name}"]`), menu);
    await page.click(`[data-menu="${menu}"]`);
    await page.until((name) => [...document.querySelectorAll('.pop button')].some((b) => b.textContent.includes(name)), label);
    await page.run((name) => [...document.querySelectorAll('.pop button')].find((b) => b.textContent.includes(name)).click(), label);
  };
  const groups = () => page.run(() => [...document.querySelectorAll('.item-group')].map((group) => [group.dataset.group, group.querySelector('.group-count').textContent, group.querySelectorAll('.item-card').length]));
  const expected = [['type-people', '1', 1], ['type-organisations', '2', 2], ['type-signin', '1', 1], ['type-signin-old', '1', 0]];

  await choose('mailGroup', 'Type');
  await page.until(() => document.querySelectorAll('[data-group^="type-"]').length === 4);
  assert.deepEqual(await groups(), expected);
  // The mail's own words never carry the code into a row. The chip of a code that still works shows it, to copy.
  assert.doesNotMatch(await page.run(() => {
    const list = document.querySelector('[data-part="list"]').cloneNode(true);
    list.querySelectorAll('.mail-instant, .mail-codes').forEach((one) => one.remove());
    return list.innerHTML;
  }), /640219|771203/);
  assert.equal(await page.run(() => document.documentElement.scrollWidth), 360);
  await app.until(async () => (await app.call('layout/state')).layout.mailGrouping === 'type');
  await page.run(() => location.reload());
  await page.until(() => document.querySelectorAll('[data-group^="type-"]').length === 4);
  assert.equal(await page.run(() => document.querySelector('[data-menu="mailGroup"]').ariaLabel), 'Group by: Type');

  const current = () => page.run(() => document.querySelector('.item-card [aria-current="true"]')?.closest('.item-group')?.dataset.group);
  await page.run(() => document.querySelector('[data-group="type-people"] [data-action="select-item"]').focus());
  await page.press('ArrowDown');
  assert.equal(await current(), 'type-organisations');

  await page.run(() => document.querySelector('[data-action="mail-archive-all"][data-id="type-organisations"]').click());
  await page.until(() => document.querySelector('.pop')?.textContent.includes('Archive 2 conversations'));
  await page.press('Enter');
  await app.until(() => app.home.where('Pool closed on Friday').join() === 'Archive');
  await page.press('z');
  await app.until(() => app.home.where('Pool closed on Friday').join() === 'INBOX');

  const before = prompts.length;
  await choose('mailAccounts', 'Office');
  await page.until(() => document.querySelector('[data-group="type-people"]')?.textContent.includes('Vera Solberg'));
  assert.ok((await groups()).some(([id]) => id === 'type-money'), 'a payslip needs no model');
  assert.ok(prompts.slice(0, before + 5).every((prompt) => !/Vera Solberg|payslip/.test(prompt)));
});

test('what the sorter says is kept, reaches the page only, and never covers private mail', async (t) => {
  const prompts = [];
  const app = await startMailPage({ home: HOME, modules: [aiStandIn(({ prompt }) => {
    prompts.push(prompt);
    const { mails = [] } = JSON.parse(prompt);
    return { tokens: [10, 10], text: JSON.stringify({ items: mails.map(({ n, subject }) => ({
      n, lane: 'recent', group: 'good', line: 'An ordinary mail.', ...(subject === 'Book stall' ? { type: 'organisation', topic: 'clubs' } : subject === 'Lesson in lane 4' ? { type: 'spaceship' } : {}),
    })) }) };
  })] });
  t.after(() => app.close());
  const items = async () => (await app.call('items')).items.filter(({ kind }) => kind === 'mail');
  const find = async (title) => (await items()).find((item) => item.title === title)?.mail;
  await app.until(async () => (await find('Book stall'))?.sortedType && (await find('Lesson in lane 4'))?.sortState === 'model');
  const stall = await find('Book stall');
  assert.deepEqual([stall.sortedType, stall.sortedTopic, stall.lane], ['organisation', 'clubs', 'recent']);
  const lesson = await find('Lesson in lane 4');
  assert.deepEqual([lesson.sortedType, lesson.lane], [undefined, 'recent']);
  const closed = (await items()).filter((item) => item.private || item.mail.sortState === 'private');
  assert.ok(closed.length && closed.every((item) => item.mail.sortedType === undefined));
  assert.ok(prompts.every((prompt) => !/Vera Solberg|sortedType/.test(prompt)));
});
