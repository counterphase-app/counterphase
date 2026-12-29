/** Unit tests for L2 local people store, evidence API, privacy gate and feed author lift. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { DAY_MS } from '../server/modules/people/evidence.mjs';
import { computeFeedAuthorLift, detectSingleAuthorFeeds } from '../server/modules/people/feed-lift.mjs';
import { isSourceNotPerson, normalizeIdentity } from '../server/modules/people/identities.mjs';
import { createPeopleStore } from '../server/modules/people/store.mjs';

const T0 = Date.UTC(2026, 11, 15, 10, 0, 0);

test('identities stay separate by kind/source and never match by name alone', () => {
  const store = createPeopleStore({ now: () => T0 });

  const email = { kind: 'email', address: 'jo.smith@example.com', label: 'Jo Smith' };
  const social = { kind: 'social', service: 'mastodon', server: 'mastodon.example', stableId: 'acct-42', handle: 'jo', label: 'Jo Smith' };
  const bylineA = { kind: 'byline', source: 'https://paper-a.example/feed', sourceLabel: 'Paper A', name: 'Jo Smith' };
  const bylineB = { kind: 'byline', source: 'https://paper-b.example/feed', sourceLabel: 'Paper B', name: 'Jo Smith' };

  const r1 = store.recordEvidence(email, 'contact', T0);
  const r2 = store.recordEvidence(social, 'follow', T0);
  const r3 = store.recordEvidence(bylineA, 'read-post', T0 - 2 * DAY_MS, { refId: 'p1' });
  const r4 = store.recordEvidence(bylineB, 'read-post', T0 - 2 * DAY_MS, { refId: 'p2' });

  assert.equal(new Set([r1.personId, r2.personId, r3.personId, r4.personId]).size, 4, 'same display name never auto-merges');
  assert.equal(store.personOverview(T0).suggestions.length, 0, 'same name alone never suggests a join');

  // Social identity uses stableId even if handle changes
  const socialRenamed = { kind: 'social', service: 'mastodon', server: 'mastodon.example', stableId: 'acct-42', handle: 'jo_new', label: 'Jo Smith' };
  assert.equal(normalizeIdentity(social).key, normalizeIdentity(socialRenamed).key);
  assert.equal(normalizeIdentity(social).key, 'social:mastodon:mastodon.example:acct-42');
});

test('suggested joins come from structural links (same contact card), join only on yes, and split restores both histories', () => {
  const store = createPeopleStore({ now: () => T0 });

  const joMail = { kind: 'email', address: 'jo@example.com', label: 'Jo' };
  const joSocial = { kind: 'social', service: 'bluesky', server: 'bsky.social', stableId: 'did:plc:jo123', handle: 'jo.bsky.social', label: 'Jo' };

  // Record 4 mail replies across 3 days on joMail, with contactCardId
  const m1 = store.recordEvidence(joMail, 'replied', T0 - 5 * DAY_MS, { refId: 'c1', contactCardId: 'card-jo-1' });
  store.recordEvidence(joMail, 'replied', T0 - 4 * DAY_MS, { refId: 'c2', contactCardId: 'card-jo-1' });
  store.recordEvidence(joMail, 'replied', T0 - 3 * DAY_MS, { refId: 'c3', contactCardId: 'card-jo-1' });
  store.recordEvidence(joMail, 'replied', T0 - 1 * DAY_MS, { refId: 'c4', contactCardId: 'card-jo-1' });

  // Record 3 social replies across 2 days on joSocial, same contactCardId
  const s1 = store.recordEvidence(joSocial, 'replied-post', T0 - 4 * DAY_MS, { refId: 'sp1', contactCardId: 'card-jo-1' });
  store.recordEvidence(joSocial, 'replied-post', T0 - 2 * DAY_MS, { refId: 'sp2', contactCardId: 'card-jo-1' });
  store.recordEvidence(joSocial, 'replied-post', T0 - 1 * DAY_MS, { refId: 'sp3', contactCardId: 'card-jo-1' });

  // Must NOT be joined yet — only suggested!
  assert.notEqual(m1.personId, s1.personId);
  const beforeMail = store.scorePerson(m1.personId, T0);
  const beforeSocial = store.scorePerson(s1.personId, T0);
  assert.ok(beforeMail.mail.score > 10 && beforeMail.feed.score === 0);
  assert.ok(beforeSocial.feed.score > 5 && beforeSocial.mail.score === 0);
  assert.equal(beforeMail.whyMail, 'You replied to Jo in four conversations this month.');

  const viewBefore = store.personOverview(T0);
  assert.equal(viewBefore.suggestions.length, 1);
  assert.equal(viewBefore.suggestions[0].reason, 'Same contact card');

  // Person explicitly clicks Join
  const joinedId = store.acceptSuggestion(viewBefore.suggestions[0].id);
  const joined = store.scorePerson(joinedId, T0);
  assert.equal(store.personOverview(T0).people.length, 1);
  assert.equal(store.personOverview(T0).suggestions.length, 0);
  assert.equal(joined.mail.score, beforeMail.mail.score);
  assert.equal(joined.feed.score, beforeSocial.feed.score);

  // Person splits joSocial back out: BOTH histories are restored identically!
  const { personId, newPersonId } = store.splitIdentity(joinedId, normalizeIdentity(joSocial).key);
  assert.equal(store.personOverview(T0).people.length, 2);
  const restoredMail = store.scorePerson(personId, T0);
  const restoredSocial = store.scorePerson(newPersonId, T0);
  assert.equal(restoredMail.mail.score, beforeMail.mail.score);
  assert.equal(restoredMail.feed.score, 0);
  assert.equal(restoredSocial.feed.score, beforeSocial.feed.score);
  assert.equal(restoredSocial.mail.score, 0);
});

test('lists, shared inboxes, automated senders and agents are sources, not people', () => {
  const store = createPeopleStore({ now: () => T0 });
  const rejected = [
    { id: { kind: 'email', address: 'noreply@shop.example.com' }, opts: {} },
    { id: { kind: 'email', address: 'no-reply@alerts.example.com' }, opts: {} },
    { id: { kind: 'email', address: 'support@vendor.example.com' }, opts: {} },
    { id: { kind: 'email', address: 'newsletter@news.example.com' }, opts: {} },
    { id: { kind: 'email', address: 'team@company.example.com' }, opts: {} },
    { id: { kind: 'email', address: 'info@club.example.com' }, opts: {} },
    { id: { kind: 'email', address: 'dev-list@lists.example.com' }, opts: {} },
    { id: { kind: 'email', address: 'alice@example.com' }, opts: { isList: true } },
    { id: { kind: 'email', address: 'alice@example.com' }, opts: { autoSubmitted: true } },
    { id: { kind: 'email', address: 'alice@example.com' }, opts: { precedence: 'bulk' } },
    { id: { kind: 'email', address: 'alice@example.com' }, opts: { by: 'agent' } },
    { id: { kind: 'email', address: 'alice@example.com' }, opts: { isAgent: true } },
    { id: { kind: 'byline', source: 'https://paper.example/feed', name: 'Editorial Team' }, opts: {} },
    { id: { kind: 'byline', source: 'https://paper.example/feed', name: 'Alice and Bob' }, opts: {} },
    { id: { kind: 'byline', source: 'https://paper.example/feed', sourceLabel: 'Harbour Weekly', name: 'Harbour Weekly' }, opts: {} },
    { id: { kind: 'social', service: 'mastodon', server: 'bots.example', handle: 'weather_bot' }, opts: { isBot: true } },
  ];
  for (const { id, opts } of rejected) {
    const res = store.recordEvidence(id, 'replied', T0, opts);
    assert.equal(res.recorded, false, `expected rejected: ${JSON.stringify(id)} ${JSON.stringify(opts)}`);
  }
  assert.equal(store.personOverview(T0).people.length, 0);
  assert.equal(isSourceNotPerson(normalizeIdentity({ kind: 'email', address: 'jo@example.com' })).isSource, false);
});

test('weights, starting values, highest-starting-value rule, person-confirmed family, cap 20, explicit choices never fade', () => {
  const store = createPeopleStore({ now: () => T0 });
  const sis = { kind: 'email', address: 'maya@example.com', label: 'Maya' };

  // Family without confirmedByPerson is rejected
  const unconfirmed = store.recordEvidence(sis, 'family', T0);
  assert.equal(unconfirmed.recorded, false);
  assert.equal(unconfirmed.reason, 'family_requires_person_confirmation');

  // Contact applies immediately (+2 in Mail, 0 in Feed)
  const rContact = store.recordEvidence(sis, 'contact', T0);
  assert.equal(rContact.recorded, true);
  assert.equal(store.scorePerson(rContact.personId, T0).mail.score, 2);
  assert.equal(store.scorePerson(rContact.personId, T0).feed.score, 0);

  // Person-confirmed family applies immediately (+12 in Mail, taking highest starting value = 12, not 2+12=14)
  const rFam = store.recordEvidence(sis, 'family', T0, { confirmedByPerson: true });
  assert.equal(rFam.recorded, true);
  assert.equal(store.scorePerson(rContact.personId, T0).mail.starting, 12);
  assert.equal(store.scorePerson(rContact.personId, T0).mail.score, 12);

  // VIP/Favourite uses highest starting value = 15 (not 12+15)
  store.recordEvidence(sis, 'vip', T0, { place: 'mail' });
  assert.equal(store.scorePerson(rContact.personId, T0).mail.starting, 15);
  assert.equal(store.scorePerson(rContact.personId, T0).mail.score, 15);

  // Explicit choices / starting values never fade even 365 days later
  const yearLater = T0 + 365 * DAY_MS;
  assert.equal(store.scorePerson(rContact.personId, yearLater).mail.score, 15);

  // Adding heavy replies caps total at 20
  for (let i = 0; i < 6; i += 1) {
    store.recordEvidence(sis, 'replied', T0 - (i % 3) * DAY_MS, { refId: `conv-${i}` });
  }
  assert.equal(store.scorePerson(rContact.personId, T0).mail.score, 20);

  // Marking Not important suppresses score to 0 immediately
  store.setPersonChoice(rContact.personId, { notImportant: true });
  assert.equal(store.scorePerson(rContact.personId, T0).mail.score, 0);

  // Marking Not family removes family status
  store.setPersonChoice(rContact.personId, { notFamily: true, clear: 'notImportant' });
  assert.equal(store.personOverview(T0).people[0].choices.family, false);
  assert.equal(store.personOverview(T0).people[0].choices.notFamily, true);
});

test('strongest action once per conversation/post, recipient credit split, Cc/self/bulk ignored, never stores message text', () => {
  const store = createPeopleStore({ now: () => T0 });
  store.addSelfIdentity({ kind: 'email', address: 'me@example.com' });

  const sam = { kind: 'email', address: 'sam@example.com', label: 'Sam' };
  const secretText = 'CONFIDENTIAL BODY TEXT ABOUT PRIVATE DINNER PLANS';

  // Cc, Bcc, self, bulk all ignored
  assert.equal(store.recordEvidence(sam, 'replied', T0, { role: 'cc', refId: 'x1' }).recorded, false);
  assert.equal(store.recordEvidence(sam, 'replied', T0, { isCc: true, refId: 'x2' }).recorded, false);
  assert.equal(store.recordEvidence(sam, 'replied', T0, { role: 'bcc', refId: 'x3' }).recorded, false);
  assert.equal(store.recordEvidence({ kind: 'email', address: 'me@example.com' }, 'replied', T0, { refId: 'x4' }).recorded, false);
  assert.equal(store.recordEvidence(sam, 'replied', T0, { isSelf: true, refId: 'x5' }).recorded, false);
  assert.equal(store.recordEvidence(sam, 'replied', T0, { isBulk: true, refId: 'x6' }).recorded, false);
  assert.equal(store.personOverview(T0).people.length, 0);

  // Strongest action once per conversation: started-thread (+2) then replied (+3) on same refId -> only +3 counts
  const r1 = store.recordEvidence(sam, 'started-thread', T0 - 2 * DAY_MS, { refId: 'thread-1', subject: secretText, body: secretText });
  store.recordEvidence(sam, 'replied', T0 - 2 * DAY_MS + 1000, { refId: 'thread-1', body: secretText });
  // A later weaker action on the same thread must NOT overwrite the stronger one
  const weaker = store.recordEvidence(sam, 'started-thread', T0 - 2 * DAY_MS + 2000, { refId: 'thread-1' });
  assert.equal(weaker.recorded, false);

  // Credit split among 2 direct recipients: replied (+3 / 2 = 1.5)
  store.recordEvidence(sam, 'replied', T0 - 1 * DAY_MS, { refId: 'thread-2', directRecipients: 2 });
  // Direct reply to 1 recipient (+3)
  store.recordEvidence(sam, 'replied', T0, { refId: 'thread-3', directRecipients: 1 });

  const scored = store.scorePerson(r1.personId, T0);
  assert.equal(scored.mail.itemCount, 3);
  assert.equal(scored.mail.distinctDays, 3);
  // At T0: thread-1 (3 * 0.5^(2/30)) + thread-2 (1.5 * 0.5^(1/30)) + thread-3 (3)
  const expected = Math.round((3 * 0.5 ** (2 / 30) + 1.5 * 0.5 ** (1 / 30) + 3) * 100) / 100;
  assert.equal(scored.mail.score, expected);

  // Never stores message text
  const serialized = JSON.stringify(store.getData());
  assert.ok(!serialized.includes(secretText), 'message text must never be stored');
  assert.ok(!serialized.includes('CONFIDENTIAL'), 'subject/body must never be stored');
});

test('minimum 3 items across 2 days, max 5 per day, 30-day half-life decay, and fast-reply +0.5 bonus after 10 replies', () => {
  const store = createPeopleStore({ now: () => T0 });
  const lee = { kind: 'email', address: 'lee@example.com', label: 'Lee' };

  // 3 items on the SAME day -> does NOT meet 2-day minimum -> score 0
  const r1 = store.recordEvidence(lee, 'replied', T0 - 1000, { refId: 'd1-1' });
  store.recordEvidence(lee, 'replied', T0 - 2000, { refId: 'd1-2' });
  store.recordEvidence(lee, 'replied', T0 - 3000, { refId: 'd1-3' });
  assert.equal(store.scorePerson(r1.personId, T0).mail.meetsMinimum, false);
  assert.equal(store.scorePerson(r1.personId, T0).mail.score, 0);

  // Add 7 more items on Day 1 (total 10 on Day 1 -> capped at 5 for that day!) + 1 item on Day 2
  for (let i = 4; i <= 10; i += 1) {
    store.recordEvidence(lee, 'replied', T0 - i * 1000, { refId: `d1-${i}` });
  }
  const day2 = T0 - DAY_MS;
  store.recordEvidence(lee, 'replied', day2, { refId: 'd2-1' });

  const atNow = store.scorePerson(r1.personId, T0);
  assert.equal(atNow.mail.meetsMinimum, true);
  // Day 1 capped at 5 * 3 = 15, Day 2 has 1 * 3 * 0.5^(1/30) ≈ 2.93 => ~17.93 (NOT 33!)
  assert.ok(atNow.mail.decayed > 17.8 && atNow.mail.decayed < 18.1, `got ${atNow.mail.decayed}`);

  // 30 days later: halved!
  const plus30 = store.scorePerson(r1.personId, T0 + 30 * DAY_MS);
  assert.ok(Math.abs(plus30.mail.decayed - atNow.mail.decayed / 2) < 0.05, `30-day half-life: ${plus30.mail.decayed} vs ${atNow.mail.decayed / 2}`);

  // Fast reply bonus after 10 comparable replies
  const fastStore = createPeopleStore({ now: () => T0 });
  const ana = { kind: 'email', address: 'ana@example.com', label: 'Ana' };
  const bob = { kind: 'email', address: 'bob@example.com', label: 'Bob' };
  // 10 slow replies (60 min) to Bob across 2 days -> median is 60 min
  for (let i = 0; i < 10; i += 1) {
    fastStore.recordEvidence(bob, 'replied', T0 - (i < 5 ? 0 : DAY_MS), { refId: `b-${i}`, replyMs: 60 * 60_000 });
  }
  // 3 fast replies (5 min) to Ana across 2 days -> each beats median -> 3 + 0.5 = 3.5 each
  const rAna = fastStore.recordEvidence(ana, 'replied', T0, { refId: 'a-1', replyMs: 5 * 60_000 });
  fastStore.recordEvidence(ana, 'replied', T0, { refId: 'a-2', replyMs: 5 * 60_000 });
  fastStore.recordEvidence(ana, 'replied', T0 - DAY_MS, { refId: 'a-3', replyMs: 5 * 60_000 });
  const anaScore = fastStore.scorePerson(rAna.personId, T0).mail.score;
  const expectedFast = Math.round((3.5 + 3.5 + 3.5 * 0.5 ** (1 / 30)) * 100) / 100;
  assert.equal(anaScore, expectedFast);
});

test('privacy gate blocks private/No AI/derived items and revocation purges dependent evidence', () => {
  const privateItems = new Set(['item-priv']);
  const openSources = new Set(['mail:open-1', 'https://blog.example/feed']);
  const privacy = {
    isPrivate: (id) => privateItems.has(id),
    isAnyPrivate: (ids) => ids.some((id) => privateItems.has(id)),
    isSourceOpen: (src) => openSources.has(src),
  };

  const store = createPeopleStore({ now: () => T0, privacy });
  const pri = { kind: 'email', address: 'clinic@example.com', label: 'Clinic' };
  const pub = { kind: 'email', address: 'pat@example.com', label: 'Pat' };

  // Private item, No AI mail account, and item derived from private all refused
  assert.equal(store.recordEvidence(pri, 'replied', T0, { sourceId: 'mail:no-ai-1', itemId: 'm1' }).recorded, false);
  assert.equal(store.recordEvidence(pri, 'replied', T0, { sourceId: 'mail:open-1', itemId: 'item-priv' }).recorded, false);
  assert.equal(store.recordEvidence(pri, 'replied', T0, { sourceId: 'mail:open-1', itemId: 'm2', derivedFrom: ['item-priv'] }).recorded, false);
  assert.equal(store.recordEvidence(pri, 'replied', T0, { isPrivate: true }).recorded, false);
  assert.equal(store.recordEvidence(pri, 'replied', T0, { noAi: true }).recorded, false);
  assert.equal(store.personOverview(T0).people.length, 0);

  // Permitted evidence enters
  const ok1 = store.recordEvidence(pub, 'replied', T0 - 2 * DAY_MS, { sourceId: 'mail:open-1', itemId: 'm-ok-1', refId: 't1', threadIds: ['th-secret'] });
  store.recordEvidence(pub, 'replied', T0 - DAY_MS, { sourceId: 'mail:open-1', itemId: 'm-ok-2', refId: 't2', threadIds: ['th-secret'] });
  store.recordEvidence(pub, 'replied', T0, { sourceId: 'mail:open-1', itemId: 'm-ok-3', refId: 't3', threadIds: ['th-secret'] });
  assert.equal(ok1.recorded, true);
  assert.ok(store.scorePerson(ok1.personId, T0).mail.score > 8);

  // Revoking privacy on the account purges everything dependent with zero trace!
  openSources.delete('mail:open-1');
  const purged = store.purgePrivate({ sourceIds: ['mail:open-1'] });
  assert.ok(purged > 0);
  assert.equal(store.personOverview(T0).people.length, 0);
  assert.ok(!JSON.stringify(store.getData()).includes('pat@example.com'));
});

test('Pause, Off and Reset honour rules (Reset keeps explicit wishes)', () => {
  const store = createPeopleStore({ now: () => T0 });
  const kai = { kind: 'email', address: 'kai@example.com', label: 'Kai' };
  const r = store.recordEvidence(kai, 'replied', T0 - 2 * DAY_MS, { refId: 'k1' });
  store.recordEvidence(kai, 'replied', T0 - DAY_MS, { refId: 'k2' });
  store.recordEvidence(kai, 'replied', T0, { refId: 'k3' });
  store.setPersonChoice(r.personId, { family: true });

  // Pause stops new collection while existing score remains
  store.setMode('paused', { until: T0 + 7 * DAY_MS });
  assert.equal(store.recordEvidence(kai, 'replied', T0 + 1000, { refId: 'k4' }).recorded, false);
  assert.ok(store.scorePerson(r.personId, T0 + 1000).mail.score > 12);

  // Off stops collection AND removes learned effects everywhere
  store.setMode('off');
  assert.equal(store.recordEvidence(kai, 'replied', T0 + 2000, { refId: 'k5' }).recorded, false);
  assert.equal(store.scorePerson(r.personId, T0 + 2000).mail.score, 0);

  // Back on + Reset: clears behavioural evidence while keeping explicit Family wish
  store.setMode('on');
  store.resetLearning();
  const afterReset = store.scorePerson(r.personId, T0);
  assert.equal(afterReset.mail.itemCount, 0);
  assert.equal(afterReset.mail.decayed, 0);
  assert.equal(afterReset.choices.family, true);
  assert.equal(afterReset.mail.starting, 12);
  assert.equal(afterReset.mail.score, 12);
});

test('Feed author lift: lift above source average, single-author counted once, ±50 cap, mail correspondence gives zero feed lift', () => {
  const store = createPeopleStore({ now: () => T0 });
  const multiFeed = 'https://journal.example/feed';
  const soloFeed = 'https://solo.example/feed';

  const writer = { kind: 'byline', source: multiFeed, sourceLabel: 'Journal', name: 'Nora Vale' };
  const soloWriter = { kind: 'byline', source: soloFeed, sourceLabel: 'Solo Notes', name: 'Owen Pike' };
  const mailFriend = { kind: 'email', address: 'nora@example.com', label: 'Nora Vale' };

  // Build feed evidence for Nora Vale in multi-author journal: 4 replied-posts (+2 each) across 3 days
  const rW = store.recordEvidence(writer, 'replied-post', T0 - 3 * DAY_MS, { refId: 'fp1' });
  store.recordEvidence(writer, 'replied-post', T0 - 2 * DAY_MS, { refId: 'fp2' });
  store.recordEvidence(writer, 'replied-post', T0 - 1 * DAY_MS, { refId: 'fp3' });
  store.recordEvidence(writer, 'replied-post', T0, { refId: 'fp4' });

  // Build feed evidence for Owen Pike in single-author feed
  store.recordEvidence(soloWriter, 'replied-post', T0 - 3 * DAY_MS, { refId: 'sp1' });
  store.recordEvidence(soloWriter, 'replied-post', T0 - 2 * DAY_MS, { refId: 'sp2' });
  store.recordEvidence(soloWriter, 'replied-post', T0, { refId: 'sp3' });

  const items = [
    { id: 'i1', kind: 'reading', feedUrl: multiFeed, sourceLabel: 'Journal', author: 'Nora Vale' },
    { id: 'i2', kind: 'reading', feedUrl: multiFeed, sourceLabel: 'Journal', author: 'Other Writer' },
    { id: 'i3', kind: 'reading', feedUrl: soloFeed, sourceLabel: 'Solo Notes', author: 'Owen Pike' },
    { id: 'i4', kind: 'reading', feedUrl: soloFeed, sourceLabel: 'Solo Notes', author: 'Owen Pike' },
  ];
  const singleFeeds = detectSingleAuthorFeeds(items);
  assert.equal(singleFeeds.has(multiFeed), false);
  assert.equal(singleFeeds.has(soloFeed), true);

  // Multi-author feed: author lift above source average (e.g. sourceAverage = 3)
  const lift = computeFeedAuthorLift({ peopleStore: store, item: items[0], sourceAverageScore: 3, isSingleAuthorFeed: false, otherPoints: 10, now: T0 });
  const noraFeedScore = store.scorePerson(rW.personId, T0).feed.score;
  assert.equal(lift.authorLift, Math.round((noraFeedScore - 3) * 100) / 100);
  assert.equal(lift.combinedPoints, Math.round((10 + lift.authorLift) * 100) / 100);
  assert.match(lift.why, /You replied to four posts by Nora Vale this month\./);

  // Combined adjustment clamped within ±50
  const clamped = computeFeedAuthorLift({ peopleStore: store, item: items[0], sourceAverageScore: 0, isSingleAuthorFeed: false, otherPoints: 48, now: T0 });
  assert.equal(clamped.combinedPoints, 50);

  // Single-author feed counts once (authorLift = 0)
  const soloLift = computeFeedAuthorLift({ peopleStore: store, item: items[2], sourceAverageScore: 0, isSingleAuthorFeed: true, otherPoints: 12, now: T0 });
  assert.equal(soloLift.authorLift, 0);
  assert.equal(soloLift.combinedPoints, 12);

  // Mail correspondence alone gives posts zero lift even when joined to a byline!
  const rMail = store.recordEvidence(mailFriend, 'replied', T0 - 3 * DAY_MS, { refId: 'mc1' });
  store.recordEvidence(mailFriend, 'replied', T0 - 2 * DAY_MS, { refId: 'mc2' });
  store.recordEvidence(mailFriend, 'replied', T0 - 1 * DAY_MS, { refId: 'mc3' });
  store.recordEvidence(mailFriend, 'replied', T0, { refId: 'mc4' });
  const otherByline = { kind: 'byline', source: multiFeed, sourceLabel: 'Journal', name: 'Other Writer' };
  const rOther = store.recordEvidence(otherByline, 'read-post', T0, { refId: 'one-only' }); // below min
  store.joinPeople(rMail.personId, rOther.personId);
  const mailOnlyLift = computeFeedAuthorLift({ peopleStore: store, item: items[1], sourceAverageScore: 0, isSingleAuthorFeed: false, otherPoints: 5, now: T0 });
  assert.equal(mailOnlyLift.authorLift, 0, 'frequent mail correspondence alone gives posts no lift');
  assert.equal(mailOnlyLift.combinedPoints, 5);
});
