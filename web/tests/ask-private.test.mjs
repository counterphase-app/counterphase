/** What Ask can reach through other features: the calendar, reminders, highlights and Find keep their own copies of things. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { readRunningServer } from '../server/commands/running-server.mjs';
import { AGENT_HEADER } from '../server/live-server.mjs';
import { approveAgent } from './approved-agent.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { refOf, startAsk } from './ask-helpers.mjs';
import { DAV_PASSWORD, DAV_USER, startCalendarServer, vcalendar, vevent } from './server-calendar-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

const MARKED = /quillwort/i;
const CLOSED = /ferndown/i;

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
const event = (uid, n, title, ...more) => vcalendar(vevent(`UID:${uid}`, `DTSTART:${day(n)}T090000Z`, `DTEND:${day(n)}T100000Z`, `SUMMARY:${title}`, ...more));

/** Two calendar accounts, the real calendar module, and an agent that tries every tool that reads. */
async function startWithCalendars(t) {
  const open = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home', events: {
    a: event('a', 2, 'Quillwort consultation', 'DESCRIPTION:Results of the quillwort test', 'LOCATION:Quillwort House'), b: event('b', 1, 'Choir rehearsal'), c: event('c', 1, 'Lantern walk', 'RRULE:FREQ=DAILY;COUNT=5'),
  } }] });
  const closed = await startCalendarServer(t, { calendars: [{ path: 'work', name: 'Work', events: { d: event('d', 2, 'Ferndown board meeting', 'DESCRIPTION:Ferndown figures') } }] });
  const transport = (url, request) => (url.hostname === 'closed.example.org' ? closed.transport(new URL(url.href.replace('closed.example.org', 'caldav.example.org')), request) : open.transport(url, request));
  const app = await startAsk(t, {
    modules: [createCalendarModule({ credentials: fakeCredentials(), tickMs: 200, transport })],
    async script({ text, prompt, use }) {
      if (text.startsWith('Read')) return use('read_item', { id: refOf(prompt, 'Choir') });
      const refs = new Set(prompt.match(/\bi\d+\b/g));
      for (const words of ['quillwort', 'ferndown', 'consultation', 'board meeting', 'results of the test', 'figures']) await use('search_items', { words });
      for (const kind of ['event', 'mail', 'reading', 'note', undefined]) for (const match of (await use('list_items', { status: 'any', ...(kind ? { kind } : {}) })).match(/\bi\d+\b/g) || []) refs.add(match);
      for (const id of refs) await use('read_item', { id });
      return 'Done.';
    },
  });
  for (const [host, label, ai] of [['caldav', 'Ada', 'agent'], ['closed', 'Work', 'none']]) await app.call('calendar/accounts', { kind: 'dav', url: `${host}.example.org`, user: DAV_USER, password: DAV_PASSWORD, label, ai });
  const { accounts } = await app.call('calendar/accounts');
  const accountOf = (label) => accounts.find((one) => one.label === label).id;
  const setAi = (label, ai) => app.call('choices/account', { account: accountOf(label), ai });
  await setAi('Ada', 'agent');
  await setAi('Work', 'none');
  await app.until(async () => (await app.idOf('Choir')) && (await app.idOf('Ferndown')));
  return { ...app, setAi, told: () => app.seen.join('\n') };
}
const all = (app) => app.items().then((items) => ({ place: 'Calendar', list: { label: 'Calendar', ids: items.map(({ id }) => id) } }));

test('an event that is private, or of a calendar without AI, is not there for the agent in any way', async (t) => {
  const app = await startWithCalendars(t);
  const [marked, closed] = [await app.idOf('Quillwort'), await app.idOf('Ferndown')];
  await app.call('choices/private', { id: marked, private: true });
  // What other features keep of them.
  await app.call('reminders/add', { title: 'Bring the quillwort letter', items: [marked] });
  await app.call('reminders/add', { title: 'Print the ferndown slides', items: [closed] });

  const screen = await all(app);
  for (const id of [marked, closed]) await assert.rejects(app.call('ask/question', { text: 'What is this?', screen: { ...screen, open: id } }), /won’t ask your agent to read it/, 'its card is open');
  const { turn } = await app.ask('What is in my calendar?', { screen: { ...screen, added: [marked, closed], selection: { item: marked, text: 'Results of the quillwort test' } } });
  assert.equal(turn.state, 'done');
  const own = /for “[^”]*”|"words":"[^"]*"/g;
  assert.match(app.told(), /Choir rehearsal/, 'the rest is there');
  assert.doesNotMatch(app.told().replace(own, ''), MARKED);
  assert.doesNotMatch(app.told().replace(own, ''), CLOSED);
  assert.ok(!turn.sources.some(({ id }) => [marked, closed].includes(id)));
});

test('what Find gives the person, with private matches, is less for Ask', async (t) => {
  const app = await startWithCalendars(t);
  const marked = await app.idOf('Quillwort');
  await app.call('choices/private', { id: marked, private: true });
  const { results } = await app.call('search/find', { query: 'quillwort consultation' });
  assert.ok(results.some(({ title, isPrivate }) => MARKED.test(title) && isPrivate), 'the person finds it');
  const { turn } = await app.ask('What do these have in common?', { screen: { place: 'Find', list: { label: 'Find', ids: [marked, ...(await app.items()).slice(0, 3).map(({ id }) => id)] } } });
  assert.equal(turn.state, 'done');
  assert.doesNotMatch(app.told(), /Quillwort (?:consultation|House)/);
});

test('closing a calendar for AI, or marking an event, also deletes the conversations with it', async (t) => {
  const app = await startWithCalendars(t);
  const read = async () => (await app.ask('Read it', { screen: { place: 'Calendar', open: await app.idOf('Choir') } })).conversation;
  const first = await read();
  assert.equal((await app.view(first)).turns.length, 1);
  await app.call('choices/private', { id: await app.idOf('Choir'), private: true });
  assert.equal((await app.view(first)).isGone, true);
  await app.call('choices/private', { id: await app.idOf('Choir'), private: false });
  const second = await read();
  await app.setAi('Ada', 'none');
  await app.until(async () => (await app.view(second)).isGone);
});

test('what Ask wrote closes with everything that its agent was told of, also in a list', async (t) => {
  const app = await startAsk(t, { async script({ text, use }) {
    const told = await use('list_items', { status: 'any' });
    if (text === 'Look') return 'Done.';
    const museums = refOf(told, 'Why small');
    await use('add_note', { title: 'Digest', text: 'A letter from the clinic came.' });
    await use('add_note', { id: museums, text: 'The clinic wrote too.' });
    await use('add_reminder', { title: 'Call the clinic', day: '2030-01-02' });
    return 'Done.';
  } });
  const { turn, conversation } = await app.ask('Write it down');
  const [card] = turn.cards;
  await app.call('ask/card', { conversation, card: card.id, accept: true, fields: card.plan });
  const [confirmed] = (await app.view(conversation)).turns;
  assert.deepEqual(confirmed.receipts.map(({ label }) => label), ['Wrote a note', 'Added to your note', 'Added a reminder']);
  const reminders = async () => {
    const { token } = await readRunningServer(app.dataDir);
    const answer = await fetch(`${app.origin}/api/reminders/list`, { headers: { 'X-Counterphase-Token': token, [AGENT_HEADER]: await approveAgent(app.dataDir) } });
    assert.equal(answer.status, 200);
    return (await answer.json()).reminders.map(({ title }) => title);
  };
  assert.deepEqual(await reminders(), ['Call the clinic']);
  await app.call('choices/private', { id: await app.idOf('Letter from the clinic'), private: true });
  const before = app.seen.length;
  await app.ask('Look');
  const told = app.seen.slice(before).join('\n');
  assert.match(told, /A quieter kind of train/);
  assert.doesNotMatch(told, /Digest|clinic/i);
  assert.deepEqual(await reminders(), []);
  // The person still has all of it.
  assert.ok(await app.idOf('Digest'));
  assert.equal((await app.call('items')).modules.reminders.open.length, 1);
});
