/**
 * Runs 1–3 (people-centred learning): derive and record `read-post` and `follow` from the
 * two genuine feed/social people producers — the person's own visits (Focus reading and
 * listening/watching ratios) and account-follow actions (Mastodon/Bluesky accounts, X handles).
 *
 * Pure, local and fail-closed: no cloud call, no invented reply/repost/like evidence, and no
 * automatic Undo. `replied-post` stays unwired (Counterphase never posts on social networks).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { extractItemAuthorIdentity } from '../server/modules/people/feed-lift.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { followIdentity, visitSignal } from '../server/modules/people/signals.mjs';
import { createPeopleStore } from '../server/modules/people/store.mjs';
import { DAY_MS } from '../server/modules/people/evidence.mjs';
import { HOME, ok } from './server-choices-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const FEED = { url: 'https://paper.example/feed', title: 'Harbour Paper' };
const T0 = Date.now() - 60_000;
const words = (n) => 'word '.repeat(n);

const mastodonAccount = { id: 'social:mastodon:example.social:ada', type: 'mastodon', host: 'example.social', accountId: '7', handle: '@ada@example.social', title: 'Ada' };
const blueskyAccount = { id: 'social:bluesky:did:plc:ada', type: 'bluesky', host: 'public.api.bsky.app', accountId: 'did:plc:ada', handle: '@ada.bsky.social', title: 'Ada' };
const focusVisit = { focus: true, readRatio: 0.5, seenRatio: 0.6 };
const readingItem = (more = {}) => ({ id: 'r1', kind: 'reading', feedUrl: FEED.url, sourceLabel: FEED.title, author: 'Nora Vale', body: words(40), ...more });

// ---- Run 1 · Derive read-post and follow identities from the real producers (pure) ----------------

test('social authors resolve from the real item shapes: Mastodon/Bluesky network+handle, X xHandle, reading byline', () => {
  const m = extractItemAuthorIdentity({
    id: 'm1', kind: 'social', sourceId: 'social:mastodon:example.social:ada', sourceLabel: '@ada@example.social', author: 'Ada',
    extra: { network: 'Mastodon', handle: '@ada@example.social' },
  });
  assert.equal(m.kind, 'social');
  assert.equal(m.service, 'mastodon');
  assert.equal(m.server, 'example.social');
  assert.equal(m.handle, 'ada');

  const b = extractItemAuthorIdentity({
    id: 'b1', kind: 'social', sourceId: 'social:bluesky:did:plc:ada', sourceLabel: '@ada.bsky.social', author: 'Ada',
    extra: { network: 'Bluesky', handle: '@ada.bsky.social' },
  });
  assert.equal(b.kind, 'social');
  assert.equal(b.service, 'bluesky');
  assert.equal(b.handle, 'ada.bsky.social');

  const x = extractItemAuthorIdentity({
    id: 'x1', kind: 'social', sourceId: 'social:x:favourites', sourceLabel: 'X via Grok', author: 'Sam (@sam)',
    extra: { network: 'X', xHandle: 'sam' },
  });
  assert.equal(x.kind, 'social');
  assert.equal(x.service, 'x');
  assert.equal(x.handle, 'sam');

  const r = extractItemAuthorIdentity(readingItem());
  assert.equal(r.kind, 'byline');
  assert.equal(r.name, 'Nora Vale');
});

test('visitSignal returns read-post at readShare/finishedShare and null for left/glanced/autoplay', () => {
  const read = visitSignal(readingItem(), focusVisit);
  assert.equal(read.kind, 'read-post');
  assert.equal(read.opts.place, 'feed');
  assert.equal(read.opts.refId, 'r1');
  assert.equal(read.opts.sourceId, FEED.url);

  const finished = visitSignal(readingItem(), { focus: true, fullText: true, readRatio: 0.9, seenRatio: 0.9, endReached: true });
  assert.equal(finished.kind, 'read-post');

  // Below readShare (0.3), left and glanced earn zero.
  assert.equal(visitSignal(readingItem(), { focus: true, readRatio: 0.2, seenRatio: 0.2 }), null);
  assert.equal(visitSignal(readingItem(), { focus: false, left: true }), null);
  assert.equal(visitSignal(readingItem(), { focus: false, expanded: true }), null);

  // Media: playedRatio >= 0.8 (finished) or >= 0.3 (read) earns read-post; autoplay leaves playedRatio 0.
  const media = { id: 'p1', kind: 'podcast', feedUrl: FEED.url, sourceLabel: FEED.title, author: 'Nora Vale' };
  assert.equal(visitSignal(media, { userInitiated: true, durationKnown: true, playedRatio: 0.85 }).kind, 'read-post');
  assert.equal(visitSignal(media, { userInitiated: true, durationKnown: true, playedRatio: 0.5 }).kind, 'read-post');
  assert.equal(visitSignal(media, { playedRatio: 0 }), null);
});

test('followIdentity maps Mastodon/Bluesky accounts and X handles, and rejects sources/missing handles', () => {
  const m = followIdentity(mastodonAccount, { via: 'mastodon' });
  assert.equal(m.identity.kind, 'social');
  assert.equal(m.identity.service, 'mastodon');
  assert.equal(m.identity.handle, 'ada');
  assert.equal(m.opts.place, 'feed');
  assert.equal(m.opts.sourceId, 'social:mastodon:example.social:ada');

  const b = followIdentity(blueskyAccount, { via: 'bluesky' });
  assert.equal(b.identity.service, 'bluesky');
  assert.equal(b.identity.handle, 'ada.bsky.social');
  assert.equal(b.opts.sourceId, 'social:bluesky:did:plc:ada');

  const x = followIdentity('sam', { via: 'x' });
  assert.equal(x.identity.service, 'x');
  assert.equal(x.identity.handle, 'sam');
  assert.equal(x.opts.sourceId, 'social:x:favourites');

  // Missing handle and automated/source accounts are refused.
  assert.equal(followIdentity({ type: 'mastodon', host: 'example.social', accountId: '7', title: 'No handle' }, { via: 'mastodon' }), null);
  assert.equal(followIdentity('weather_bot', { via: 'x' }), null);
  assert.equal(followIdentity({ type: 'mastodon', host: 'example.social', accountId: '9', handle: '@news_bot@example.social', title: 'News Bot' }, { via: 'mastodon' }), null);
});

test('visitSignal returns null for private, No AI, mail/event/note and missing-author inputs', () => {
  assert.equal(visitSignal(readingItem({ private: true }), focusVisit), null);
  assert.equal(visitSignal(readingItem({ noAi: true }), focusVisit), null);
  assert.equal(visitSignal(readingItem(), focusVisit, { isPrivate: true }), null);
  assert.equal(visitSignal(readingItem(), focusVisit, { accountAi: 'none' }), null);
  assert.equal(visitSignal(readingItem({ kind: 'mail' }), focusVisit), null);
  assert.equal(visitSignal(readingItem({ kind: 'event' }), focusVisit), null);
  assert.equal(visitSignal(readingItem({ kind: 'note' }), focusVisit), null);
  assert.equal(visitSignal(readingItem({ author: '' }), focusVisit), null);
});

test('the read-post/follow recording path is pure and never calls fetch', (t) => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = (...args) => { calls.push(args); throw new Error('no fetch'); };
  t.after(() => { globalThis.fetch = realFetch; });

  const store = createPeopleStore({ now: () => T0 });
  const signal = visitSignal(readingItem(), focusVisit);
  assert.ok(signal);
  store.recordEvidence(signal.identity, signal.kind, T0, signal.opts);

  const follow = followIdentity(mastodonAccount, { via: 'mastodon' });
  assert.ok(follow);
  store.recordEvidence(follow.identity, 'follow', T0, follow.opts);

  assert.equal(calls.length, 0, 'no fetch anywhere in the read-post/follow path');
});

// ---- Run 2 · Record focus-reading and listening/watching signals from visits -----------------------

test('recordVisitSignal records read-post for focus reading and media, and skips glanced/left', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  assert.equal(api.recordVisitSignal(readingItem(), focusVisit, T0).recorded, true);
  const media = { id: 'p1', kind: 'video', feedUrl: FEED.url, sourceLabel: FEED.title, author: 'Nora Vale' };
  assert.equal(api.recordVisitSignal(media, { userInitiated: true, durationKnown: true, playedRatio: 0.85 }, T0).recorded, true);
  await api.flush();

  const data = api.store.getData();
  const identity = Object.values(data.identities).find((ident) => ident.kind === 'byline' && ident.name === 'Nora Vale');
  assert.ok(identity, 'creator identity recorded');
  assert.equal(identity.evidence.length, 2);
  assert.ok(identity.evidence.every((entry) => entry.kind === 'read-post' && entry.place === 'feed' && entry.refId));

  // Glanced / left records nothing new.
  const before = api.store.personOverview(T0).people.length;
  api.recordVisitSignal({ id: 'r2', kind: 'reading', feedUrl: FEED.url, sourceLabel: FEED.title, author: 'Other Writer', body: words(40) }, { focus: false, left: true }, T0);
  assert.equal(api.store.personOverview(T0).people.length, before);
});

test('recordVisitSignal honours Pause and Off', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  api.store.setMode('paused');
  assert.equal(api.recordVisitSignal(readingItem(), focusVisit, T0).recorded, false);
  api.store.setMode('off');
  assert.equal(api.recordVisitSignal(readingItem(), focusVisit, T0).recorded, false);
  api.store.setMode('on');
  assert.equal(api.recordVisitSignal(readingItem(), focusVisit, T0).recorded, true);
});

test('private item records nothing and revoking privacy purges the recorded entry', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  await app.store.recordFetch(FEED.url, [
    { guid: 'p1', url: 'https://paper.example/p1', title: 'Private piece', author: 'Nora Vale', excerpt: 'x', body: words(40), publishedAt: T0 },
  ], ok);
  const item = app.doors.person.listItems([FEED]).find((entry) => entry.title === 'Private piece');
  assert.ok(item);

  const raw = { id: item.id, kind: 'reading', sourceId: FEED.url, sourceLabel: FEED.title, author: 'Nora Vale', body: words(40) };
  assert.equal(api.recordVisitSignal(raw, focusVisit, T0).recorded, true);
  await api.flush();
  assert.equal(api.store.personOverview(T0).people.length, 1);

  // Revoke to private: the read-post entry is purged from memory (and, via flush, disk).
  assert.equal((await app.person('/api/choices/private', { id: item.id, private: true })).status, 200);
  await api.flush();
  assert.equal(api.store.personOverview(T0).people.length, 0);

  // A private item no longer records anything.
  assert.equal(api.recordVisitSignal({ ...raw, private: true }, focusVisit, T0).recorded, false);
});

// ---- Run 3 · Record follow starting signals from the real account-follow actions (person-only) ----

test('person follow on a Mastodon/Bluesky account records a follow starting signal and lifts its posts', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  const res = api.recordSocialAction(mastodonAccount, 'follow', { by: 'person', via: 'mastodon' });
  assert.equal(res.recorded, true);
  await api.flush();

  const overview = api.store.personOverview(T0);
  const person = overview.people.find((entry) => entry.name === 'Ada');
  assert.ok(person, 'followed account appears as a person');
  assert.ok(person.scores.feed.starting >= 1, 'follow contributes a feed starting signal');

  const item = { id: 'm1', kind: 'social', sourceId: mastodonAccount.id, sourceLabel: '@ada@example.social', author: 'Ada', extra: { network: 'Mastodon', handle: '@ada@example.social' } };
  const lift = api.feedAuthorLift({ item, sourceKey: item.sourceId, sourceAverageScore: 0, isSingleAuthorFeed: false, otherPoints: 0, now: T0 });
  assert.ok(lift.authorLift > 0, 'the followed account posts earn feed author lift');
  assert.equal(lift.why, 'You follow Ada.');
});

test('person follow on an X handle records an X follow starting signal', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  const res = api.recordSocialAction('sam', 'follow', { by: 'person', via: 'x' });
  assert.equal(res.recorded, true);
  await api.flush();

  const person = api.store.personOverview(T0).people.find((entry) => entry.name === '@sam');
  assert.ok(person, 'X handle appears as a person');
  assert.ok(person.scores.feed.starting >= 1);
});

test('recordSocialAction refuses agents/Ask and unsupported actions, and honours Pause/Off + automated accounts', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  assert.equal(api.recordSocialAction(mastodonAccount, 'follow', { by: 'agent', via: 'mastodon' }).recorded, false);
  assert.equal(api.recordSocialAction(mastodonAccount, 'follow', { by: 'ask', via: 'mastodon' }).recorded, false);
  assert.equal(api.recordSocialAction(mastodonAccount, 'reply', { by: 'person', via: 'mastodon' }).recorded, false);

  api.store.setMode('paused');
  assert.equal(api.recordSocialAction(mastodonAccount, 'follow', { by: 'person', via: 'mastodon' }).recorded, false);
  api.store.setMode('off');
  assert.equal(api.recordSocialAction(mastodonAccount, 'follow', { by: 'person', via: 'mastodon' }).recorded, false);
  api.store.setMode('on');

  assert.equal(api.recordSocialAction('weather_bot', 'follow', { by: 'person', via: 'x' }).recorded, false);
  assert.equal(api.store.personOverview(T0).people.length, 0, 'nothing recorded for refused actions');
});

test('removing the source purges the follow signal; resetLearning clears it while keeping explicit choices', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  // Mastodon follow, then source removal (the onSourceRemoved purge path).
  api.recordSocialAction(mastodonAccount, 'follow', { by: 'person', via: 'mastodon' });
  await api.flush();
  let data = api.store.getData();
  assert.ok(Object.values(data.identities).some((ident) => ident.starting?.follow));
  api.purgePrivate({ sourceIds: [mastodonAccount.id] });
  await api.flush();
  assert.equal(api.store.personOverview(T0).people.length, 0, 'source removal purges the follow signal');

  // X follow, then X remove (source 'social:x:favourites') purges; resetLearning keeps explicit choices.
  const xRes = api.recordSocialAction('sam', 'follow', { by: 'person', via: 'x' });
  api.store.setPersonChoice(xRes.personId, { important: true });
  await api.flush();
  assert.equal(api.store.personOverview(T0).people.length, 1);
  api.purgePrivate({ sourceIds: ['social:x:favourites'] });
  await api.flush();
  const afterXRemove = api.store.personOverview(T0).people.find((entry) => entry.id === xRes.personId);
  assert.ok(afterXRemove, 'explicit choice keeps the person after X removal');
  data = api.store.getData();
  assert.ok(!Object.values(data.identities).some((ident) => ident.starting?.follow), 'X remove purged the follow signal');

  api.store.resetLearning();
  await api.flush();
  const afterReset = api.store.personOverview(T0).people.find((entry) => entry.id === xRes.personId);
  assert.ok(afterReset);
  assert.equal(afterReset.choices.important, true, 'resetLearning keeps explicit choices');
  assert.equal(afterReset.scores.feed.items, 0, 'resetLearning clears behavioural evidence');
});
