/** What Ask gets of a mail: its cleaned text when an agent may see it, also behind hundreds of newer items, and nothing of any other. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAgentMail } from '../server/modules/mail/agent-mail.mjs';
import { TRANSCRIPT_CONSENT } from '../src/player/transcript-request.js';
import { refOf, startAsk } from './ask-helpers.mjs';

const NEWSLETTER = {
  from: 'The Tide Table <post@tidetable.example>', subject: 'What the harbour taught us', ago: 30, headers: { 'List-Id': '<tide.example>' },
  html: '<h1>What the harbour taught us</h1><p>The dredger <b>Marigold</b> cleared the north channel in nine days.</p><p>Eel counts rose &amp; the lamp keeper retired.</p><p><a href="https://tracker.example/x?id=9">Read on</a></p><blockquote><p>An earlier letter about gravel.</p></blockquote><p>The closing fact is a brass bell from 1911.</p>',
};
const LONG = { from: 'Long Letter <post@longletter.example>', subject: 'A very long letter', ago: 31, html: `<p>Opening pebble.</p>${'<p>Some more words about the coast and its weather.</p>'.repeat(400)}<p>Final driftwood.</p>` };
const HUGE = { from: 'Endless Letter <post@endless.example>', subject: 'An endless letter', ago: 35, html: `<p>First shingle.</p>${'<p>Some more words about the coast and its weather.</p>'.repeat(2400)}<p>Last shingle.</p>` };
const CLOSED = { from: 'Nadia Corwell <nadia@corwell.example>', subject: 'A family matter', ago: 32, text: 'The quillwort is only for us.' };
const CODE = { from: 'Harbour Bank <no-reply@bank.example>', subject: 'Your verification code', ago: 33, text: 'Your verification code is 739201. Ferndown is the name of your branch.' };
const ANSWER = { from: 'Tomas Wrenfield <tomas@wrenfield.example>', subject: 'Re: Oars', ago: 34, text: 'The oars are ready.\n\nOn Monday Ada wrote:\n> Could you varnish the bramblewick?' };
const LETTERS = [NEWSLETTER, LONG, CLOSED, CODE, ANSWER, HUGE];
/** More than the agents' list has room for, and all of them newer than the newsletter. */
const NEWER = Array.from({ length: 310 }, (_, n) => ({ from: 'Town News <news@town.example>', subject: `Short news ${n + 1}`, ago: 1 + n / 100, text: `Something small happened in town ${n + 1}.` }));
const ONE_ARTICLE = [{ title: 'One article', link: 'https://museums.example/1', guid: 'a1', text: 'Words.', more: '' }];

async function start(t, options = {}) {
  const read = [];
  const app = await startAsk(t, {
    letters: LETTERS, articles: ONE_ARTICLE, withOffice: false, ...options,
    async script({ text, prompt, use }) {
      if (text === 'List') return void read.push(await use('list_items', { kind: 'mail', from: 'tidetable.example' }));
      const title = /“(.+)”/.exec(text)[1];
      const from = /^Find/.test(text) ? await use('search_items', { words: title }) : prompt;
      const ref = refOf(from, title);
      read.push(ref ? await use('read_item', { id: ref }) : '');
      return 'Done.';
    },
  });
  const about = async (title, { isOpen = true, words = 'Summarise', id } = {}) => {
    await app.ask(`${words} “${title}”`, { screen: { place: 'Mail', ...(isOpen ? { open: id || await app.idOf(title) } : {}) } });
    return read.at(-1);
  };
  return { ...app, read, about, told: () => app.seen.join('\n') };
}

test('an open newsletter behind hundreds of newer items is read in full, and so is one that is searched for', async (t) => {
  const app = await start(t, { letters: [...NEWER, NEWSLETTER] });
  await app.ask('List');
  assert.doesNotMatch(app.read.at(-1), /harbour taught us/, 'it is not in the list of the agents');
  for (const text of [await app.about(NEWSLETTER.subject), await app.about(NEWSLETTER.subject, { isOpen: false, words: 'Find' })]) {
    assert.match(text, /Marigold cleared the north channel in nine days/);
    assert.match(text, /Eel counts rose & the lamp keeper retired/);
    assert.match(text, /brass bell from 1911/, 'to its end');
    assert.match(text, /earlier letter about gravel/, 'what an issue quotes is part of it');
    assert.doesNotMatch(text, /tracker\.example|<p>|<b>/, 'no addresses or markup');
  }
});

test('a long mail comes in parts, all of it, and only one longer than 100,000 characters stops early', async (t) => {
  const app = await start(t);
  const text = await app.about(LONG.subject);
  assert.match(text, /Opening pebble/);
  assert.match(text, /Call read_item with from 16000 for the next part/);
  assert.doesNotMatch(text, /only the start of a longer mail/);
  assert.ok(Number(/ of (\d+)\./.exec(text)[1]) > 19_000);
  const huge = await app.about(HUGE.subject);
  assert.match(huge, /First shingle/);
  assert.match(huge, /only the start of a longer mail/);
  const size = Number(/ of (\d+)\./.exec(huge)[1]);
  assert.ok(size > 99_000 && size <= 100_000, `${size}`);
});

test('quoted text of an answer stays out', async (t) => {
  const app = await start(t);
  assert.match(await app.about(ANSWER.subject), /The oars are ready/);
  assert.doesNotMatch(app.told(), /bramblewick/);
});

test('a sign-in code mail gives no text, and the reason', async (t) => {
  const app = await start(t);
  assert.match(await app.about(CODE.subject), /has a sign-in code, so its text is withheld/);
  assert.doesNotMatch(app.told(), /739201|Ferndown/);
});

test('a mail marked “No AI” gives nothing', async (t) => {
  const app = await start(t);
  const id = await app.idOf(CLOSED.subject);
  await app.call('choices/private', { id, private: true });
  await assert.rejects(app.about(CLOSED.subject), /won’t ask your agent to read it/);
  await app.about(CLOSED.subject, { isOpen: false, words: 'Find' });
  await app.ask(`Read “${CLOSED.subject}”`, { screen: { place: 'Mail', added: [id], selection: { item: id, text: 'quillwort' } } });
  assert.doesNotMatch(app.told(), /quillwort|only for us/);
});

test('a mail of a private account gives nothing', async (t) => {
  const app = await start(t);
  const { accounts: [account] } = await app.call('mail/accounts');
  await app.call('choices/account', { account: account.id, ai: 'none' });
  await assert.rejects(app.about(NEWSLETTER.subject), /won’t ask your agent to read it/);
  await app.about(NEWSLETTER.subject, { isOpen: false, words: 'Find' });
  assert.doesNotMatch(app.told(), /Marigold|brass bell/);
});

const ARCHIVED = 'Keys of the boat shed';
const archivedId = (app) => app.until(async () => (await app.call('mail/list?box=archive')).items.find(({ title }) => title === ARCHIVED)?.id);

test('an archived mail is read in full when it is open and when it is searched for, and not when it is private', async (t) => {
  const app = await start(t);
  const id = await archivedId(app);
  assert.equal(await app.idOf(ARCHIVED), undefined, 'it is no item');
  for (const text of [await app.about(ARCHIVED, { id }), await app.about(ARCHIVED, { isOpen: false, words: 'Find' })]) {
    assert.match(text, /The keys hang behind the door/);
    assert.ok(Number(/ of (\d+)\./.exec(text)[1]) > 700, 'more than the first lines that are kept here');
  }
  const { conversation } = await app.ask(`Summarise “${ARCHIVED}”`, { screen: { place: 'Mail', open: id } });
  await app.call('mail/private', { id, private: true });
  assert.equal((await app.view(conversation)).isGone, true, 'its conversation goes too');
  const before = app.seen.length;
  await assert.rejects(app.about(ARCHIVED, { id }), /won’t ask your agent to read it/);
  assert.equal(await app.about(ARCHIVED, { isOpen: false, words: 'Find' }), '');
  assert.doesNotMatch(app.seen.slice(before).join('\n').replace(/“[^”]*”/g, ''), /keys hang|\] "Keys of the boat shed/);
});

test('an archived mail of a private account gives nothing', async (t) => {
  const app = await start(t);
  const id = await archivedId(app);
  const { accounts: [account] } = await app.call('mail/accounts');
  await app.call('choices/account', { account: account.id, ai: 'none' });
  await assert.rejects(app.about(ARCHIVED, { id }), /won’t ask your agent to read it/);
  assert.equal(await app.about(ARCHIVED, { isOpen: false, words: 'Find' }), '');
  assert.doesNotMatch(app.told(), /keys hang/);
});

test('without the mailbox it says that the rest is missing, and what became private meanwhile is not given', async () => {
  let isPrivate = false;
  const place = { id: 'src-1', n: 1, source: 'mail:1', folder: 'Archive', shownIn: 'Archive', role: 'archive', data: { title: 'Oars', excerpt: 'The first lines.' } };
  const make = (load) => createAgentMail({
    doors: { person: { getItem: () => null }, agents: { getItem: () => null, seesSource: () => true } }, privacy: {}, load,
    table: { places: () => [place], lightById: () => [place] }, reading: { placeOf: () => place, privateMark: () => (isPrivate ? { private: { by: 'item' } } : {}) },
  });
  assert.deepEqual(await make(async () => { throw new Error('Away.'); }).text('src-1'), { text: 'The first lines.', note: 'The rest of this mail could not be loaded just now, so this is only a part of it.' });
  await assert.rejects(make(async () => {
    isPrivate = true;
    return { text: 'All of it.' };
  }).text('src-1'), /not there for you/);
});

test('a podcast gives its transcript once the player has it, in parts, and nothing is fetched for Ask', async (t) => {
  const captions = 'https://media.example/episode.vtt';
  const parts = [];
  // A second entry of the same feed.
  const episode = `<title>Harbour voices</title><guid>p1</guid><pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate><description>Show notes about pilots.</description><enclosure url="https://media.example/episode.mp3" type="audio/mpeg" /><podcast:transcript xmlns:podcast="https://podcastindex.org/namespace/1.0" url="${captions}" type="text/vtt" />`;
  const app = await startAsk(t, { letters: LETTERS, articles: [{ ...ONE_ARTICLE[0], more: `</item><item>${episode}` }], withOffice: false, async script({ prompt, use }) {
    const id = refOf(prompt, 'Harbour voices');
    parts.push(await use('read_item', { id }), await use('read_item', { id, from: 16_000 }));
    return 'Done.';
  } });
  const cues = Array.from({ length: 700 }, (_, n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000 --> ${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.900\nThe pilot talks about sandbank ${n}.`);
  app.internet.pages[captions] = { status: 200, headers: { 'content-type': 'text/vtt' }, body: `WEBVTT\n\n${cues.join('\n\n')}` };
  const { id, transcriptRevision: revision } = await app.until(async () => (await app.items()).find(({ title }) => title === 'Harbour voices'));
  const fetched = () => app.internet.requests.filter(({ url }) => url === captions).length;
  const read = async () => (await app.ask('Read it', { screen: { place: 'Feed', open: id } }), parts.splice(0));
  assert.doesNotMatch((await read()).join('\n'), /sandbank/);
  assert.equal(fetched(), 0, 'Ask does not download it');
  assert.equal((await app.call('sources/transcript', { id, revision, consent: TRANSCRIPT_CONSENT })).state, 'shown');
  const [first, second] = await read();
  assert.match(first, /Show notes about pilots[^]*sandbank 0\.[^]*/);
  assert.match(first, /Call read_item with from 16000/);
  assert.match(second, /sandbank 699\./);
  assert.equal(fetched(), 1);
});
