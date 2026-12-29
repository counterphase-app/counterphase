import assert from 'node:assert/strict';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { createLearning } from '../server/modules/ai/signals.mjs';
import { readArticle } from '../server/modules/reading/article.mjs';
import { createStoryCopies, preferStory, storyLinks, storyUrl } from '../server/modules/stories/copies.mjs';
import { setUp, CLAUDE, until } from './server-ai-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, USER } from './server-mail-helpers.mjs';
import { articleUrl, examples, feed, fullText, seedStories, social, source, story, syndicate } from './story-copies-fixture.mjs';

test('story URLs retain identity and ignore common tracking', () => {
  assert.equal(storyUrl('http://WWW.Gazette.example/local/riverside-path/?utm_content=rss&gclid=1&edition=2#notes'),
    'gazette.example/local/riverside-path?edition=2');
  assert.equal(storyUrl('https://gazette.example/local/riverside-path?z=2&a=1'), 'gazette.example/local/riverside-path?a=1&z=2');
  assert.notEqual(storyUrl(articleUrl), storyUrl(articleUrl + '?edition=2'));
  for (const url of ['https://gazette.example/', 'https://t.co/example', 'https://news.example/redirect?id=3', 'https://user@gazette.example/a', 'ftp://test.example/a']) {
    assert.equal(storyUrl(url), '');
  }
  assert.deepEqual(storyLinks(null, null), []);
  assert.deepEqual(storyLinks('', `<a href="${articleUrl}">Read the report</a><a href="https://letter.example/prefs">Manage preferences</a>`), [articleUrl]);
});

test('cached canonical and redirect destinations are sufficient without fetching', () => {
  const copies = createStoryCopies();
  const { rss, copy } = examples();
  const canonical = readArticle('<html><head><link rel="alternate canonical" href="/local/riverside-path"></head><body></body></html>', articleUrl).canonical;
  copies.add({ ...rss, id: 'a', feedUrl: feed.url }, undefined, () => true);
  copies.add({ ...copy, title: 'The estuary has reopened the landing', url: 'https://t.co/local', id: 'b', feedUrl: syndicate.url },
    { canonical, finalUrl: 'https://reprints.example/2026/ladder', text: fullText }, () => true);
  assert.deepEqual(copies.groupFor('a').members.map(({ id }) => id), ['a', 'b']);
});

test('groups an article, syndication, newsletter and post while preserving near misses', async (t) => {
  const store = await openFeedStore({ dataDir: await tempDir(t) });
  t.after(() => store.close());
  const ids = await seedStories(store);
  assert.equal(store.storyMembers(ids.lead).length, 4);
  assert.equal(store.storyLead(ids.post), ids.lead);
  for (const id of [ids.digest, ids.personal, ...store.listAll(() => 'feeds').filter(({ title }) => title.startsWith('Correction') || title.startsWith('Council votes')).map(({ id }) => id)]) {
    assert.deepEqual(store.storyMembers(id), [id]);
  }
  const list = store.storyCopies(store.listItems([feed, syndicate]));
  assert.equal(list.find(({ id }) => id === ids.lead).storyCopies.length, 4);
  assert.equal(list.find(({ id }) => id === ids.digest).storyLead, undefined);
  await store.choose([['mark', ids.newsletter, true]]);
  assert.equal(store.storyMembers(ids.lead).includes(ids.newsletter), false);
  assert.deepEqual(store.storyMembers(ids.newsletter), [ids.newsletter]);
  await store.choose([['mark', ids.newsletter, null]]);
  const at = Date.now();
  store.mail.outgoing.add({ id: 'sent-fixture', source, at, data: { to: 'newsletter@letter.example' } });
  store.mail.outgoing.step('sent-fixture', { from: ['draft'] }, { state: 'sent', data: { recipients: ['newsletter@letter.example'] } }, at);
  assert.deepEqual(store.storyMembers(ids.newsletter), [ids.newsletter]);
  await store.choose([['account', source, { ai: 'none' }]]);
  assert.equal(store.storyCopies(store.listItems([feed, syndicate])).find(({ id }) => id === ids.lead).storyCopies.length, 2);
});

test('two newsletters never fold together and a correspondent stays separate', () => {
  const { rss, newsletter } = examples();
  const copies = createStoryCopies();
  copies.add({ ...rss, id: 'article', feedUrl: feed.url }, undefined, () => true);
  copies.add({ ...newsletter, id: 'letter' }, undefined, () => true);
  copies.add({ ...newsletter, id: 'correspondent' }, undefined, () => false);
  assert.deepEqual(copies.groupFor('article').members.map(({ id }) => id), ['article', 'letter']);
  copies.add({ ...newsletter, id: 'edition' }, undefined, () => true);
  assert.deepEqual(copies.groupFor('article').members.map(({ id }) => id), ['article']);
  assert.deepEqual(copies.groupFor('article').mentions.map(({ id }) => id), ['letter', 'edition']);
});

test('a cautious shingle match accepts a reprint with a different title', () => {
  const copies = createStoryCopies();
  const { rss, copy } = examples();
  copies.add({ ...rss, id: 'article', feedUrl: feed.url }, undefined, () => true);
  copies.add({ ...copy, id: 'reprint', feedUrl: syndicate.url, storyBody: true,
    title: 'Walkers return to the former landing', body: fullText + ' The first tour starts at nine.' }, undefined, () => true);
  assert.deepEqual(copies.groupFor('article').members.map(({ id }) => id), ['article', 'reprint']);
  const favourite = ({ author }) => author === copy.author;
  const members = copies.groupFor('article').members;
  assert.equal(members.slice().sort((a, b) => preferStory(a, b, favourite))[0].id, 'reprint');
  assert.equal(preferStory(members[0], { ...members[1], full: false }, favourite) < 0, true);
});

test('Done, restore and read carry across copies and a late reprint stays Done across restart', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir });
  const ids = await seedStories(store);
  const { copy } = examples();
  const late = itemIdOf('saved:late.example', 'late');
  try {
    await store.applyChanges({ changes: [{ id: ids.post, read: true }] });
    assert.ok(store.storyMembers(ids.lead).every((id) => store.getItem(id).state.read));
    await store.applyChanges({ changes: [{ id: ids.lead, status: 'done' }] });
    await store.upsertItems('saved:late.example', [{ ...copy, externalId: 'late', kind: 'reading' }]);
    assert.equal(store.getItem(late).state.status, 'done');
    assert.equal(store.getItem(ids.digest).state.status, 'active');
  } finally {
    await store.close();
  }
  const reopened = await openFeedStore({ dataDir });
  t.after(() => reopened.close());
  assert.ok(reopened.storyMembers(late).includes(ids.lead));
  assert.equal(reopened.getItem(late).state.status, 'done');
  await reopened.applyChanges({ changes: [{ id: ids.lead, status: 'active', read: false }] });
  assert.ok(reopened.storyMembers(late).every((id) => reopened.getItem(id).state.status === 'active' && !reopened.getItem(id).state.read));
});

test('learning combines evidence from two copies into one story', () => {
  const at = Date.now();
  const data = { signals: {
    rss: { sourceKey: feed.url, source: feed.title, topic: 'Local history', at, did: 'mattered' },
    social: { sourceKey: social, source: 'Ferry Watch', topic: 'Local history', at: at - 1000, did: 'finished' },
  } };
  const desk = { now: () => at, data, items: { seesSource: () => true, storyLead: () => 'rss' },
    taste: { count() {}, wrong: () => new Set(), sameAs: (key) => key, nameOf: (key) => key } };
  createLearning(desk).relearn();
  assert.equal(desk.lessons.all().find(({ type }) => type === 'topic')?.total, 1);
});

test('the automatic sorter sends one version and skips a late copy', async (t) => {
  const prompts = [];
  const { store, start, asked, clock } = await setUp(t, { config: { ai: CLAUDE, feeds: [feed, syndicate] }, replies: {
    claude(request) {
      const { items } = JSON.parse(request.prompt);
      if (!items) return;
      prompts.push(request.systemPrompt.slice(0, 65));
      return { text: JSON.stringify({ items: items.map(({ n, text }) => ({ n, importance: 50, why: 'Local news.', summary: text.slice(0, 140) })) }) };
    },
  } });
  const { rss, copy, post } = examples(clock.at);
  await store.recordFetch(feed.url, [rss], { lastSuccessAt: clock.at });
  await store.recordFetch(syndicate.url, [copy], { lastSuccessAt: clock.at });
  await store.upsertItems(social, [post]);
  const running = await start();
  await running.call('POST /api/ai/settings', { mode: 'background' });
  const job = () => running.status(running.doors.person).sortingJobs.feed;
  await until(() => asked.some(({ titles }) => titles?.includes(story)), 'one sorting request').catch((err) => {
    t.diagnostic(JSON.stringify({ job: job(), asked }));
    throw err;
  });
  const sorted = () => asked.filter(({ isLabels }) => !isLabels).flatMap(({ titles }) => titles || []);
  assert.deepEqual(sorted(), [story]);

  const late = { ...post, externalId: 'late', title: 'Late copy from the ferry' };
  const unrelated = { ...rss, guid: 'unrelated', url: 'https://gazette.example/maps', title: 'Library adds map cabinet', body: 'A new cabinet opens on Thursday.', storyBody: false };
  await store.upsertItems(social, [late]);
  await store.recordFetch(feed.url, [rss, unrelated], { lastSuccessAt: clock.at });
  clock.at += 60_000;
  await until(() => sorted().includes(unrelated.title), 'sorter processed the next batch').catch((err) => {
    t.diagnostic(JSON.stringify({ job: job(), asked }));
    throw err;
  });
  assert.deepEqual(sorted(), [story, unrelated.title], JSON.stringify({ job: job(), prompts }));
  t.diagnostic('Three Feed versions became one sorting input. The next batch omitted the late copy.');
});

test('Mail ingestion folds a single newsletter and keeps a digest and a personal reply in the sorting queue', async (t) => {
  const now = Date.now();
  const { rss, related } = examples(now);
  const letter = (uid, subject, body, headers = {}) => ({
    uid, at: imapTime(now - uid * 1000),
    raw: message({ From: uid === 3 ? 'Taylor <person@example.test>' : 'River Letter <newsletter@letter.example>',
      To: USER, Subject: subject, 'Message-ID': `<letter-${uid}@letter.example>`, ...headers }, body),
  });
  const list = { 'List-Unsubscribe': '<https://letter.example/unsubscribe>' };
  const imap = await startImap(t, { messages: [
    letter(2, 'River Letter weekly digest', articleUrl + '\r\n' + related.url, list),
    letter(3, 'Can we walk here on Sunday?', 'Could we meet here?\r\n' + articleUrl),
  ] });
  const sent = [];
  let mailRequests = 0;
  const ai = { id: 'ai', start: async () => ({
    askAs: async (job, request) => {
      const { mails } = JSON.parse(request.prompt);
      if (job === 'mail') {
        mailRequests += 1;
        sent.push(...mails.map(({ subject }) => subject));
      }
      return { by: 'Stand-in', text: JSON.stringify({ items: mails.map(({ n }) => ({ n, group: 'good', line: 'A new message.' })) }) };
    },
  }) };
  const app = await startModule(t, { dataDir: await tempDir(t), clock: { at: now }, modules: [ai], sorting: { tickMs: 20, settleMs: 5 } });
  await app.store.recordFetch(feed.url, [rss], { lastSuccessAt: now });
  const connected = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Sample' });
  await app.choose('account', { account: connected.accounts[0].id, ai: 'agent' });
  const byTitle = (title) => app.items().find((item) => item.kind === 'mail' && item.title === title);
  await until(() => sent.includes('River Letter weekly digest') && sent.includes('Can we walk here on Sunday?'), 'the two independent Mail sorting inputs');
  const before = mailRequests;
  imap.messages.push(letter(4, story, `<p>The River Letter newsletter</p><a href="${articleUrl}">Read the full story</a>`,
    { ...list, 'Content-Type': 'text/html; charset=utf-8' }));
  await app.call('check', {});
  await until(() => byTitle(story), 'later newsletter ingestion');
  const mail = byTitle(story);
  const article = app.store.findByLink(articleUrl);
  assert.deepEqual(new Set(app.store.storyMembers(article.id)), new Set([article.id, mail.id]));
  assert.equal(mailRequests, before);
  const independent = 'Harbour Letter opens a new archive this week';
  imap.messages.push(letter(5, independent, 'The River Letter newsletter\r\nhttps://letter.example/harbour-archive', list));
  await app.call('check', {});
  await until(() => sent.includes(independent), 'the next independently sorted newsletter');
  assert.equal(mailRequests, before + 1);
  assert.equal(sent.includes(story), false);
  await app.call('act', { ids: [mail.id], to: 'read' });
  assert.equal(app.store.getItem(article.id).state.read, true);
  t.diagnostic('The linked late newsletter used zero extra requests. The independent newsletter used one.');
});

test('indexes 5,000 items and attaches a new arrival with bounded candidate lookup', (t) => {
  const copies = createStoryCopies();
  const at = Date.now();
  const allowed = () => true;
  const { rss, copy, post, newsletter } = examples(at);
  const groups = 1250;
  const start = performance.now();
  for (let index = 0; index < groups; index += 1) {
    const title = `Northbank path ${index} opens by the former ferry steps`;
    const url = `https://gazette.example/paths/${index}`;
    const body = fullText.replaceAll('path', `path ${index}`);
    copies.add({ ...rss, id: `rss-${index}`, feedUrl: feed.url, url, title, body }, undefined, allowed);
    copies.add({ ...copy, id: `copy-${index}`, feedUrl: syndicate.url, url: `${url}?utm_source=dispatch`, title }, undefined, allowed);
    copies.add({ ...post, id: `post-${index}`, url: `https://social.example/p/${index}`, body: url }, undefined, allowed);
    copies.add({ ...newsletter, id: `letter-${index}`, title, storyMail: { links: [url] } }, undefined, allowed);
  }
  const buildMs = performance.now() - start;
  const read = performance.now();
  for (let index = 0; index < groups; index += 1) assert.equal(copies.groupFor(`post-${index}`).members.length, 4);
  const readMs = performance.now() - read;
  const late = performance.now();
  copies.add({ ...post, id: 'late', url: 'https://social.example/p/late', body: 'https://gazette.example/paths/42' }, undefined, allowed);
  assert.equal(copies.groupFor('post-42').members.length, 5);
  assert.equal(copies.groupFor('late').members.length, 5);
  copies.remove('late');
  assert.equal(copies.groupFor('post-42').members.length, 4);
  t.diagnostic(`Index ${buildMs.toFixed(1)} ms, read ${groups} groups ${readMs.toFixed(1)} ms, add and read late copy ${(performance.now() - late).toFixed(2)} ms`);
});

test('expanded story copies show the shared line and a settled sort without sharing private content', async () => {
  const { inheritStoryResults } = await import('../server/story-results.mjs');
  const lead = { id: 'lead', kind: 'reading', sortState: 'model', overview: 'The route opens on Friday.' };
  const copy = { id: 'copy', kind: 'reading', groupLead: 'lead', sortState: 'provisional', sortNote: 'unsure', body: 'Independent copy.' };
  const mail = { id: 'mail', kind: 'mail', storyLead: 'lead', mail: { sortState: 'pending' } };
  const privateCopy = { ...copy, id: 'private', private: true };
  const result = inheritStoryResults([lead, copy, mail, privateCopy]);
  assert.deepEqual(result[1], { id: 'copy', kind: 'reading', groupLead: 'lead', sortState: 'kept', overview: lead.overview, body: copy.body });
  assert.deepEqual(result[2], { ...mail, overview: lead.overview, mail: { sortState: 'kept' } });
  assert.equal(result[3], privateCopy);
  assert.equal(inheritStoryResults([{ ...lead, private: true }, copy])[1], copy);
});
