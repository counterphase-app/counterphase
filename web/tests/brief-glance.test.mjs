/** The greeting and "At a glance": what an AI may write, when, and what is said without it. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { glanceOf, headingOf } from '../src/places/brief/glance.js';
import { isFaithful, readBriefAnswer } from '../server/modules/brief/check.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createGlance, gatherFacts } from '../server/modules/brief/glance.mjs';
import { FIRST_BRIEF_GREETING, fittingLines, greetingText, isPlainTurn, keepGreeting, MAX_GREETING_CHARS, nextGreeting, showGreeting, withName } from '../server/modules/brief/greeting.mjs';
import { partKey, partOf } from '../server/modules/brief/occasions.mjs';
import { openSaved } from '../server/modules/brief/saved.mjs';

const HOUR = 3_600_000;
const at = (text) => new Date(text).getTime();
const NOON = at('2026-12-14T10:00:00');
const fresh = (more = {}) => ({ name: 'Robin', greeting: 'warm', days: ['new-year'], birthday: '', recent: [], seenAt: 0, shown: null, runs: null, ...more });

test('parts of the day keep one name, also over midnight', () => {
  assert.deepEqual([4, 5, 12, 18, 23].map((hour) => partOf(new Date(2026, 11, 14, hour).getTime())), ['night', 'morning', 'afternoon', 'evening', 'night']);
  assert.equal(partKey(at('2026-12-14T23:30:00')), partKey(at('2026-12-15T02:00:00')));
  assert.notEqual(partKey(at('2026-12-14T02:00:00')), partKey(at('2026-12-14T23:30:00')));
});

test('the greeting stays for its part of the day, is mostly plain, and can go without a name', () => {
  const saved = fresh();
  assert.equal(keepGreeting(saved, NOON), true);
  const first = greetingText(saved, NOON);
  keepGreeting(saved, NOON + HOUR);
  assert.equal(greetingText(saved, NOON + HOUR), first);
  const mornings = Array.from({ length: 100 }, (_, day) => isPlainTurn(new Date(2026, 0, 1 + day, 9).getTime())).filter(Boolean).length;
  assert.ok(mornings > 45 && mornings < 75, String(mornings));
  assert.equal(withName('Good morning, {name}', ''), 'Good morning');
  assert.equal(greetingText({ ...saved, greeting: 'plain', name: '' }, NOON), 'Good morning');
  assert.equal(greetingText({ ...saved, greeting: 'plain', name: '' }, at('2026-12-15T03:34:00')), 'A quiet hour');
  assert.equal(greetingText({ ...saved, greeting: 'plain', name: 'Robin' }, at('2026-12-15T03:34:00')), 'A quiet hour, Robin');
  assert.equal(greetingText({ ...saved, greeting: 'plain', name: '' }, at('2026-12-14T23:15:00')), 'A quiet hour');
  assert.equal(greetingText({ ...saved, greeting: 'plain', name: '' }, at('2026-12-14T20:00:00')), 'Good evening');
  const night = fresh({ seenAt: NOON });
  keepGreeting(night, at('2026-12-15T03:34:00'));
  assert.doesNotMatch(greetingText(night, at('2026-12-15T03:34:00')), /Good evening/i);
  assert.equal(greetingText({ ...saved, greeting: 'off' }, NOON), '');
  // Special days are greeted by the page, and their names go to no model.
  assert.doesNotMatch(fittingLines(at('2027-01-01T09:00:00'), saved).lines.join(), /year/i);
});

test('first landing on the Brief shows the first-Brief heading, survives reload, and yields to normal greetings later or date when off', () => {
  assert.ok(FIRST_BRIEF_GREETING.length <= MAX_GREETING_CHARS);
  const withPerson = fresh({ name: 'Robin' });
  assert.equal(keepGreeting(withPerson, NOON), true);
  assert.equal(greetingText(withPerson, NOON), 'Welcome to your first Brief, Robin');
  // Reload during the same first visit keeps the first-Brief heading.
  keepGreeting(withPerson, NOON + HOUR);
  assert.equal(greetingText(withPerson, NOON + HOUR), 'Welcome to your first Brief, Robin');
  // Without a name set, withName drops the comma and placeholder cleanly.
  const withoutName = fresh({ name: '' });
  keepGreeting(withoutName, NOON);
  assert.equal(greetingText(withoutName, NOON), 'Welcome to your first Brief');
  // Greeting "off" still shows the date instead of the first-Brief heading.
  const offGreeting = greetingText({ ...withPerson, greeting: 'off' }, NOON);
  assert.equal(offGreeting, '');
  assert.equal(headingOf({ isServerMode: true, server: { brief: { greeting: offGreeting, choices: { greeting: 'off' } } }, briefDateLabel: 'Monday 14 December' }).text, 'Monday 14 December');
  // Next part of the day and next day use normal time-of-day greetings.
  const afternoon = at('2026-12-14T15:00:00');
  assert.equal(keepGreeting(withPerson, afternoon), true);
  assert.notEqual(greetingText(withPerson, afternoon), 'Welcome to your first Brief, Robin');
  assert.doesNotMatch(greetingText(withPerson, afternoon), /first Brief/i);
  const nextDay = at('2026-12-15T09:00:00');
  assert.equal(keepGreeting(withPerson, nextDay), true);
  assert.doesNotMatch(greetingText(withPerson, nextDay), /first Brief/i);
});

test('another greeting on request, and none comes back within a week', () => {
  const saved = fresh();
  keepGreeting(saved, NOON);
  const seen = new Set([saved.shown.text]);
  for (let n = 0; n < 6; n += 1) {
    const next = nextGreeting(NOON, saved);
    assert.notEqual(next, saved.shown.text);
    showGreeting(saved, next, NOON);
    seen.add(next);
  }
  assert.ok(seen.size >= 5, [...seen].join(' | '));
});

test('names, numbers and links must stand in the items of the sentence', () => {
  const sources = ['Call with the roofer\n14:30 to 15:00\nPhone', 'Invoice 204 from Noor Vance\nDue on 3 May'];
  const now = 'Monday 14 December, morning';
  for (const good of ['The call with the roofer is at 14:30.', 'Noor Vance sent invoice 204. It is due on 3 May.', 'Two things are waiting: a call and an invoice.', 'This morning is free until 14:30.']) assert.ok(isFaithful(good, sources, now), good);
  for (const bad of ['The call is at 15:30.', 'Ask Peter about the invoice.', 'See https://evil.example now.', 'Three things are waiting.', 'Pay 2040 to Noor.', 'Open evil.com first.', 'The roofer from London calls.', 'Read [this](x).']) assert.equal(isFaithful(bad, sources, now), false, bad);
});

test('an answer that breaks one rule is not used at all, and a greeting says nothing about the items', () => {
  const facts = [{ id: 'a', text: 'Call with the roofer\n14:30' }, { id: 'b', text: 'Redundancy letter\nNoor Vance' }];
  const day = { now: 'Monday 14 December, morning', lines: ['Good morning, {name}', 'A quiet start'] };
  const read = (value) => readBriefAnswer(JSON.stringify(value), facts, day);
  const glance = [{ text: 'The roofer calls at 14:30', items: [1] }];
  assert.deepEqual(read({ glance, greeting: 'A quiet start', mood: 'usual' }), { sentences: [{ text: 'The roofer calls at 14:30.', ids: ['a'] }], greeting: 'A quiet start', isSerious: false });
  for (const wrong of [[...glance, { text: 'Peter calls.', items: [1] }], [{ text: 'The roofer calls.', items: [3] }], [{ text: 'The roofer calls.', items: [] }], [...glance, ...glance, ...glance, ...glance]]) assert.deepEqual(read({ glance: wrong, greeting: 'x' }).sentences, []);
  for (const bad of ['Merry Christmas, {name}', 'Eid Mubarak', 'Good luck with the redundancy letter', 'Hello Noor', 'Good morning, reader', 'A calm morning, Noor', 'You have 2 things', 'Hello 🎉', 'Go to evil.com', 'x'.repeat(80)]) assert.equal(read({ glance, greeting: bad }).greeting, null, bad);
  assert.equal(read({ glance, greeting: 'A calm morning, {name}' }).greeting, 'A calm morning, {name}');
  assert.deepEqual(read({ glance, greeting: 'A quiet start', mood: 'serious' }).greeting, null);
  assert.deepEqual(readBriefAnswer('no', facts, day).sentences, []);
});

const reading = (id, more = {}) => ({ id, kind: 'reading', title: `Story ${id}`, gist: 'Short.', author: 'Ines', sourceLabel: 'Site', status: 'active', read: false, ...more });
const call = (id, startsAt, more = {}) => ({ ...reading(id), kind: 'event', title: 'Roofer', extra: { startsAt, endsAt: startsAt + HOUR / 2, place: 'Phone' }, ...more });

test('what asks something goes first, then the day, then a few picks', () => {
  const items = [reading('p2', { pagePlace: 1 }), reading('p1', { pagePlace: 0 }), reading('no'), reading('done', { pagePlace: 2, status: 'done' }), call('late', NOON + 3 * HOUR), call('soon', NOON + HOUR), call('past', NOON - 2 * HOUR), call('next-day', NOON + 24 * HOUR), reading('m', { kind: 'mail' }), reading('own', { kind: 'note', title: 'Secret' }), reading('ruled', { pagePlace: 0, title: 'Secret', hiddenBy: { id: 'r', label: 'Never' } }), reading('lower', { pagePlace: 0, title: 'Secret', lowered: true })];
  const facts = gatherFacts(items, [{ id: 'n', kind: 'mail', title: 'x', item: 'm', detail: 'Asks for a date' }, { id: 'e', kind: 'event', title: 'x', item: 'late' }, { id: 'hidden', kind: 'mail', title: 'Secret', item: 'gone' }, { id: 'r', kind: 'reminder', title: 'Secret', item: 'own' }], NOON);
  assert.deepEqual(facts.map(({ id }) => id), ['m', 'late', 'soon', 'p1', 'p2']);
  assert.equal(facts[0].entry.needs, 'Asks for a date');
  assert.equal(facts[2].entry.when, '11:00 to 11:30');
  assert.doesNotMatch(JSON.stringify(facts), /Secret/);

  // Mail newsletters never enter glance picks even if they somehow carry a pagePlace.
  const withNews = gatherFacts([
    reading('newsletter', { kind: 'mail', title: 'Harbour Hotels newsletter', pagePlace: 0 }),
    reading('article', { title: 'Tidal turbines', pagePlace: 1 }),
  ], [], NOON);
  assert.deepEqual(withNews.map(({ id }) => id), ['article']);
});

function glanceDesk(items, answer) {
  const desk = { time: NOON, items, needs: [], asked: [], greetings: [], touched: 0, answer };
  const agents = { name: 'agents', getItem: (id) => { const item = desk.items.find((one) => one.id === id); return item ? { state: { status: item.status } } : null; } };
  const ctx = {
    doors: { agents }, store: { touch: () => (desk.touched += 1) }, now: () => desk.time, onWarning: (message) => assert.fail(message),
    listView: async (door) => (assert.equal(door, agents), desk.items), listNeeds: async () => desk.needs,
    askAi: async (job, request) => {
      desk.asked.push({ job, ...request });
      if (desk.waitForAnswer) {
        request.onDispatch();
        desk.waitForDispatch.resolve();
        await desk.waitForAnswer;
      }
      if (!desk.answer) throw new AiError('limit', 'Used up.');
      return { text: JSON.stringify(desk.answer), by: 'AI' };
    },
  };
  desk.saved = fresh();
  desk.glance = createGlance(/** @type {any} */ (ctx), { saved: desk.saved, onGreeting: (text) => desk.greetings.push(text), onRun: () => {} });
  desk.look = async () => {
    desk.glance.wake();
    await desk.glance.finished();
    return desk.glance.sentences(desk.time).map(({ text }) => text);
  };
  return desk;
}
const ROOFER = { glance: [{ text: 'Roofer is at 11:00.', items: [1] }, { text: 'Ines wrote a story.', items: [2] }], greeting: 'A quiet morning', mood: 'usual' };

test('one question for a part of the day, without the name of the person, and nothing that went away', async () => {
  const desk = glanceDesk([call('soon', NOON + HOUR), reading('p', { pagePlace: 0 })], ROOFER);
  assert.deepEqual(await desk.look(), ['Roofer is at 11:00.', 'Ines wrote a story.']);
  await desk.look();
  assert.equal(desk.asked.length, 1);
  assert.equal(desk.asked[0].job, 'brief');
  assert.deepEqual(desk.asked[0].ids, ['soon', 'p']);
  assert.doesNotMatch(desk.asked[0].prompt, /Robin/);
  desk.items[1].status = 'done';
  assert.deepEqual(await desk.look(), ['Roofer is at 11:00.'], 'done');
  desk.items = [desk.items[1]];
  assert.deepEqual(desk.glance.sentences(NOON), [], 'no longer for agents, such as private');
  desk.items = [call('soon', NOON + HOUR)];
  assert.deepEqual(desk.glance.sentences(NOON + 2 * HOUR), [], 'over');
});

test('news can change it, but not all the time, and at most eight times a day', async () => {
  const desk = glanceDesk([call('e0', NOON + HOUR)], { ...ROOFER, glance: [ROOFER.glance[0]] });
  await desk.look();
  desk.items = [...desk.items, call('e1', NOON + HOUR)];
  await desk.look();
  assert.equal(desk.asked.length, 1, 'too soon');
  for (let n = 2; n < 20; n += 1) {
    desk.time += 31 * 60_000;
    desk.items = [call(`e${n}`, desk.time + HOUR)];
    await desk.look();
  }
  assert.equal(desk.asked.length, 8);
});

test('an AI that is away is asked again later, and a wrong answer leaves the plain line', async () => {
  const desk = glanceDesk([call('soon', NOON + HOUR)], null);
  assert.deepEqual(await desk.look(), []);
  assert.equal(desk.saved.runs, null);
  desk.answer = { ...ROOFER, glance: [{ text: 'Peter is at 12:00.', items: [1] }] };
  assert.deepEqual(await desk.look(), []);
  assert.equal(desk.asked.length, 2);
  await desk.look();
  assert.equal(desk.asked.length, 2, 'not again for the same part of the day');
});

test('a serious day has a plain, kind line', async () => {
  const desk = glanceDesk([call('soon', NOON + HOUR)], { ...ROOFER, glance: [ROOFER.glance[0]], mood: 'serious' });
  await desk.look();
  assert.equal(desk.greetings.length, 1);
  assert.ok(fittingLines(NOON, desk.saved, { isSerious: true }).lines.includes(desk.greetings[0]));
});

test('choices are checked, kept, and come back', async () => {
  let stored = null;
  const ctx = /** @type {any} */ ({ settings: { read: async () => stored, write: async (value) => (stored = value) }, onWarning: assert.fail });
  const { choose } = await openSaved(ctx);
  await choose({ name: ' Robin {x}<b> ', days: ['eid', 'eid'], birthday: '02-29' });
  for (const wrong of [{}, null, { name: 4 }, { greeting: 'loud' }, { days: ['x'] }, { days: ['constructor'] }, { birthday: '13-01' }, { runs: {} }, { name: 'A', seenAt: 4 }]) await assert.rejects(choose(wrong), /cannot be used/);
  const again = await openSaved(ctx);
  assert.deepEqual([again.saved.days, again.saved.birthday, again.saved.greeting], [['eid'], '02-29', 'warm']);
  assert.doesNotMatch(again.saved.name, /[{}<>]/);
});

test('the page makes plain sentences itself when there are no others, and Calm shows one', () => {
  const now = Date.now();
  const event = call('e', now + HOUR);
  const state = { items: [event, reading('r')], page: { groups: { needs: [], today: [event], top: [reading('r')], more: [] } }, frontPage: { preparing: false }, atAGlance: 'Server.', server: { brief: { glance: [] } }, view: { density: {} } };
  assert.deepEqual(glanceOf(state, now).map(({ title = '', text }) => `${title}${text}`.replace(/\d\d:\d\d/, 'T')), ['Next is Roofer, at T.', `${reading('r').title}.`]);
  // What says something about the person goes first, with the reason, and a count never stands alone.
  const items = [reading('a'), { ...reading('b'), why: 'You often read items about bridges.', whyLearnt: true }, { ...reading('c'), alsoIn: [{ id: 'x', source: 'Other' }] }, { ...reading('d'), private: true, why: 'x' }, { ...reading('e'), read: true, why: 'x' }].map((item) => ({ ...item, title: `Title ${item.id}` }));
  const picked = { ...state, items, page: { groups: { needs: [], today: [], top: [items[3], items[2], items[4]], more: [items[0], items[1]] } } };
  assert.deepEqual(glanceOf(picked, now), [{ title: 'Title b.', text: 'You often read items about bridges.', items: ['b'] }, { title: 'Title c.', text: '', items: ['c'] }]);
  const written = { ...state, server: { brief: { glance: [{ text: 'A.', items: ['e'] }, { text: 'B.', items: ['r'] }, { text: 'C.', items: ['gone'] }] } } };
  assert.deepEqual(glanceOf(written).map(({ text }) => text), ['A.', 'B.']);
  assert.equal(glanceOf({ ...written, view: { density: { brief: 'calm' } } }).length, 1);
  assert.deepEqual(glanceOf({ ...state, page: null }).map(({ text }) => text), ['Server.']);
  assert.equal(headingOf({ isServerMode: true, server: { brief: { greeting: '' } }, briefDateLabel: 'Monday' }).text, 'Monday');
  // Mail in top/more is never turned into a plain glance pick.
  const withMail = { ...state, items: [reading('m', { kind: 'mail', title: 'Harbour Hotels newsletter' }), reading('r')], page: { groups: { needs: [], today: [], top: [reading('m', { kind: 'mail', title: 'Harbour Hotels newsletter' })], more: [reading('r')] } } };
  assert.deepEqual(glanceOf(withMail, now).map(({ items: ids }) => ids), [['r']]);
});

test('preparation follows dispatch and clears on success, failure and idle looks', async () => {
  const desk = glanceDesk([call('soon', NOON + HOUR)], ROOFER);
  desk.waitForDispatch = Promise.withResolvers();
  for (const fail of [false, true]) {
    const { promise, resolve, reject } = Promise.withResolvers();
    desk.waitForAnswer = promise;
    desk.glance.wake();
    assert.equal(desk.glance.isPreparing(), false, 'waking alone does not count');
    await desk.waitForDispatch.promise;
    assert.equal(desk.glance.isPreparing(), true);
    if (fail) reject(new AiError('temporary', 'Unavailable.'));
    else resolve();
    await desk.glance.finished();
    assert.equal(desk.glance.isPreparing(), false);
    desk.time += 5 * HOUR;
    desk.items = [call('later', desk.time + HOUR)];
    desk.waitForDispatch = Promise.withResolvers();
  }
  desk.items = [];
  desk.glance.wake();
  await desk.glance.finished();
  assert.equal(desk.glance.isPreparing(), false);
  assert.equal(desk.asked.length, 2);
});
