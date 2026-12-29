import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS,
  HOUR_MS,
  freshnessBonus,
  scoreItem,
  rankTwo,
  nominate,
  isItemEligible,
} from '../server/modules/ai/catch-up-rank.mjs';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const daysAgo = (days) => NOW - days * DAY_MS;

test('freshnessBonus is 5 at age 0, 2.5 at 3 days, additive and never multiplied', () => {
  assert.equal(freshnessBonus(0), 5);
  assert.equal(freshnessBonus(3 * DAY_MS), 2.5);
  assert.equal(freshnessBonus(6 * DAY_MS), 1.25);
  assert.equal(freshnessBonus(-5000), 5);
  assert.ok(freshnessBonus(30 * DAY_MS) > 0 && freshnessBonus(30 * DAY_MS) < 0.01);

  const cues = {
    interests: ['renewable grid'],
    importantPeople: ['maya@example.test'],
  };

  const oldHigh = {
    id: 'old-high',
    kind: 'mail',
    sender: 'maya@example.test',
    title: 'Can you review the renewable grid interconnection contract?',
    excerpt: 'Please confirm your sign-off on the renewable grid terms.',
    publishedAt: daysAgo(30),
    needsReply: true,
  };
  const newLow = {
    id: 'new-low',
    kind: 'reading',
    source: 'daily-chatter',
    title: 'Weekend coffee trends across cafes',
    excerpt: 'A light roundup of seasonal drinks.',
    publishedAt: NOW,
  };

  const { byRelevance, withFreshness } = rankTwo([newLow, oldHigh], cues, NOW);
  const oldEntry = byRelevance.find((e) => e.id === 'old-high');
  const newEntry = byRelevance.find((e) => e.id === 'new-low');

  assert.ok(oldEntry.relevance - newEntry.relevance > 5, 'relevance gap should exceed 5');
  assert.equal(byRelevance[0].id, 'old-high', 'high-relevance 30-day item beats low-relevance new item in byRelevance');
  assert.equal(withFreshness[0].id, 'old-high', 'high-relevance 30-day item stays above in withFreshness when gap > 5');

  // Verify exact additive relationship: scoreWithFreshness === relevance + freshnessBonus
  for (const entry of withFreshness) {
    assert.ok(
      Math.abs(entry.scoreWithFreshness - (entry.relevance + entry.freshnessBonus)) < 1e-3,
      'freshness bonus must be added, never multiplied',
    );
  }
});

test('rankTwo produces two orders of the exact same items differing only by freshness bonus', () => {
  const items = [
    { id: 'old-strong', kind: 'reading', source: 's1', title: 'Rust compiler internals', publishedAt: daysAgo(25) },
    { id: 'fresh-close', kind: 'reading', source: 's2', title: 'Rust compiler notes', publishedAt: NOW },
    { id: 'mid-plain', kind: 'reading', source: 's3', title: 'General roundup', publishedAt: daysAgo(10) },
  ];

  // Controlled scores: old-strong = 62, fresh-close = 60 (gap 2 < 5 bonus), mid-plain = 40
  const fixedScores = { 'old-strong': 62, 'fresh-close': 60, 'mid-plain': 40 };
  const { byRelevance, withFreshness } = rankTwo(items, {}, NOW, {
    scoreItem: (item) => ({ relevance: fixedScores[item.id], reasons: ['fixed'] }),
  });

  assert.deepEqual(
    byRelevance.map((e) => e.id),
    ['old-strong', 'fresh-close', 'mid-plain'],
    'byRelevance orders purely by relevance',
  );
  assert.deepEqual(
    withFreshness.map((e) => e.id),
    ['fresh-close', 'old-strong', 'mid-plain'],
    'withFreshness flips only when additive bonus overcomes a <=5 relevance gap',
  );
  assert.deepEqual(
    new Set(byRelevance.map((e) => e.id)),
    new Set(withFreshness.map((e) => e.id)),
    'both orders contain the exact same item set',
  );
});

test('nominate enforces 4/2/1/1 quotas, 7-20 vs 21+ alternation with borrowing, carry, priority shrink, and moving cursor', () => {
  const makeEntry = (id, relevance, ageDays, source, extra = {}) => {
    const publishedAt = daysAgo(ageDays);
    const ageMs = ageDays * DAY_MS;
    const bonus = freshnessBonus(ageMs);
    return {
      id,
      item: { id, kind: 'reading', source, title: `Item ${id}`, publishedAt, ...extra },
      relevance,
      freshnessBonus: bonus,
      scoreWithFreshness: relevance + bonus,
      reasons: [],
      publishedAt,
      ageMs,
      alsoIds: [],
    };
  };

  const entries = [
    // Top 4 fresh/all-ages winners
    makeEntry('top1', 90, 0, 'major-feed'),
    makeEntry('top2', 88, 1, 'major-feed'),
    makeEntry('top3', 86, 0, 'major-feed'),
    makeEntry('top4', 84, 2, 'major-feed'),
    // Older 7-20d candidates
    makeEntry('near1', 70, 14, 'mid-feed'),
    makeEntry('near2', 65, 10, 'mid-feed'),
    // Older 21+d candidates
    makeEntry('far1', 68, 35, 'archive-feed'),
    makeEntry('far2', 60, 50, 'archive-feed'),
    // Uncertain / conflicting case
    makeEntry('unc1', 55, 4, 'debate-feed', { uncertain: true }),
    makeEntry('unc2', 52, 5, 'debate-feed', { uncertain: true }),
    // Low-scoring unseen items from under-represented sources
    makeEntry('low-rare-a', 12, 3, 'rare-source-a'),
    makeEntry('low-rare-b', 10, 4, 'rare-source-b'),
    makeEntry('low-rare-c', 8, 5, 'rare-source-c'),
  ];

  const ranked = {
    byRelevance: [...entries].sort((a, b) => b.relevance - a.relevance),
    withFreshness: [...entries].sort((a, b) => b.scoreWithFreshness - a.scoreWithFreshness),
  };

  const res = nominate(ranked, {
    places: 8,
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });

  assert.equal(res.ids.length, 8);
  assert.deepEqual(res.ids.slice(0, 4), ['top1', 'top2', 'top3', 'top4'], 'first 4 are best of all ages');
  assert.deepEqual(res.ids.slice(4, 6), ['near1', 'far1'], 'next 2 alternate 7-20d and 21+d by relevance');
  assert.equal(res.ids[6], 'unc1', '7th is uncertain/conflicting case');
  assert.equal(res.ids[7], 'low-rare-a', '8th is rotating unseen item from under-represented source');
  assert.deepEqual(res.carry, { bestAllAges: 0, older: 0, uncertain: 0, rotating: 0 });

  // Rotating cursor moves on subsequent calls
  const res2 = nominate(ranked, {
    places: 8,
    cursor: res.cursor,
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });
  assert.equal(res2.ids[7], 'low-rare-b', 'rotating cursor advances to next under-represented low-score item');

  const res3 = nominate(ranked, {
    places: 8,
    cursor: res2.cursor,
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });
  assert.equal(res3.ids[7], 'low-rare-c', 'rotating cursor keeps advancing across sources');

  // Fewer places keeps strict priority order: 4 bestAllAges -> 2 older -> 1 uncertain -> 1 rotating
  const shrunk5 = nominate(ranked, {
    places: 5,
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });
  assert.deepEqual(shrunk5.ids, ['top1', 'top2', 'top3', 'top4', 'near1']);

  const shrunk7 = nominate(ranked, {
    places: 7,
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });
  assert.deepEqual(shrunk7.ids, ['top1', 'top2', 'top3', 'top4', 'near1', 'far1', 'unc1']);

  // Borrowing when 7-20d is empty: borrows from 21+d
  const noNear = entries.filter((e) => !e.id.startsWith('near'));
  const rankedNoNear = {
    byRelevance: [...noNear].sort((a, b) => b.relevance - a.relevance),
    withFreshness: [...noNear].sort((a, b) => b.scoreWithFreshness - a.scoreWithFreshness),
  };
  const borrowFar = nominate(rankedNoNear, {
    places: 8,
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });
  assert.deepEqual(borrowFar.ids.slice(4, 6), ['far1', 'far2'], 'borrows from 21+d when 7-20d is empty');

  // Borrowing from any age when BOTH older bands are empty + carry unmet older & uncertain places
  const freshOnlyNoUncertain = [
    makeEntry('f1', 90, 0, 's1'),
    makeEntry('f2', 85, 1, 's1'),
    makeEntry('f3', 80, 1, 's1'),
    makeEntry('f4', 75, 2, 's1'),
    makeEntry('f5', 70, 2, 's2'),
    makeEntry('f6', 65, 3, 's2'),
    makeEntry('f7', 60, 3, 's3'),
    makeEntry('f8', 20, 4, 'rare-x'),
  ];
  const rankedFreshOnly = {
    byRelevance: [...freshOnlyNoUncertain].sort((a, b) => b.relevance - a.relevance),
    withFreshness: [...freshOnlyNoUncertain].sort((a, b) => b.scoreWithFreshness - a.scoreWithFreshness),
  };
  const batch1 = nominate(rankedFreshOnly, {
    places: 8,
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });
  assert.equal(batch1.ids.length, 8, 'borrows from any age and fills 8 places when items exist');
  assert.equal(batch1.carry.older, 2, 'carries 2 unmet older places when both older bands were empty');
  assert.equal(batch1.carry.uncertain, 1, 'carries 1 unmet uncertain place when no uncertain item existed');

  // Carry is honored on next call when older and uncertain items appear
  const batch2 = nominate(ranked, {
    places: 8,
    carry: { bestAllAges: 0, older: 0, uncertain: 1, rotating: 0 },
    sourceOf: (item) => item.source,
    isUncertain: (item) => Boolean(item.uncertain),
  });
  const uncertainPicked = batch2.picks.filter((p) => p.bucket === 'uncertain').map((p) => p.id);
  assert.deepEqual(uncertainPicked, ['unc1', 'unc2'], 'carried uncertain place is honored on next call');
  assert.equal(batch2.carry.uncertain, 0, 'carried uncertain place is cleared once satisfied');
});

test('explicit pins and always-show stay nominated even at 0 places and low relevance', () => {
  const items = [
    { id: 'pinned-low', kind: 'reading', source: 's1', title: 'Quiet note', publishedAt: daysAgo(40), pinned: true },
    { id: 'always-low', kind: 'reading', source: 's2', title: 'Status digest', publishedAt: daysAgo(35), alwaysShow: true },
    { id: 'high-1', kind: 'reading', source: 's3', title: 'Breaking item', publishedAt: NOW },
  ];
  const ranked = rankTwo(items, {}, NOW, {
    scoreItem: (item) => ({
      relevance: item.id === 'high-1' ? 95 : 15,
      reasons: [],
    }),
  });

  const atZero = nominate(ranked, { places: 0 });
  assert.ok(atZero.ids.includes('pinned-low'), 'pinned stays nominated even at 0 places');
  assert.ok(atZero.ids.includes('always-low'), 'alwaysShow stays nominated even at 0 places');
  assert.ok(!atZero.ids.includes('high-1'));
});

test('mail threads keep one best unresolved message per thread and drop resolved twins', () => {
  const items = [
    // Unresolved thread with 2 messages: second is much more important (direct request + deadline today)
    {
      id: 't1-m1',
      kind: 'mail',
      threadId: 'thread-open',
      sender: 'colleague@example.test',
      title: 'Project sync notes',
      excerpt: 'Here are the notes from Monday.',
      publishedAt: daysAgo(12),
    },
    {
      id: 't1-m2',
      kind: 'mail',
      threadId: 'thread-open',
      sender: 'colleague@example.test',
      title: 'Re: Project sync notes',
      excerpt: 'Can you please confirm the budget numbers? Deadline is today.',
      publishedAt: daysAgo(11),
      needsReply: true,
      deadlineToday: true,
    },
    // Resolved twin: an earlier request answered later by outbound reply from me
    {
      id: 't2-req',
      kind: 'mail',
      threadId: 'thread-resolved',
      sender: 'vip@example.test',
      title: 'Can you send the Q4 slide deck?',
      excerpt: 'Need your reply before Friday.',
      publishedAt: daysAgo(20),
      needsReply: true,
    },
    {
      id: 't2-reply',
      kind: 'mail',
      threadId: 'thread-resolved',
      sender: 'me@example.test',
      fromMe: true,
      title: 'Re: Can you send the Q4 slide deck?',
      excerpt: 'Sent over just now!',
      publishedAt: daysAgo(19),
    },
    // Read message that STILL needs a reply (must stay eligible!)
    {
      id: 't3-read-open',
      kind: 'mail',
      threadId: 'thread-read-open',
      sender: 'vip@example.test',
      title: 'Please approve the studio lease renewal',
      excerpt: 'Waiting on your approval.',
      publishedAt: daysAgo(15),
      read: true,
      needsReply: true,
    },
  ];

  const scoredIds = [];
  const { byRelevance } = rankTwo(items, { importantPeople: ['vip@example.test'] }, NOW, {
    scoreItem: (item, c) => {
      scoredIds.push(item.id);
      return scoreItem(item, c);
    },
  });

  // Both unresolved messages in thread-open were scored before collapsing
  assert.ok(scoredIds.includes('t1-m1') && scoredIds.includes('t1-m2'), 'every unresolved message in a thread is scored');
  assert.ok(!scoredIds.includes('t2-req') && !scoredIds.includes('t2-reply'), 'resolved twin drops out before scoring');

  const ids = byRelevance.map((e) => e.id);
  assert.ok(ids.includes('t1-m2'), 'best message from thread-open is kept');
  assert.ok(!ids.includes('t1-m1'), 'weaker duplicate in thread-open is collapsed');
  assert.ok(!ids.includes('t2-req') && !ids.includes('t2-reply'), 'resolved twin is absent from ranked output');
  assert.ok(ids.includes('t3-read-open'), 'a read message needing reply remains eligible');
});

test('feed copies of one story collapse to one lead while keeping distinct new facts as alsoIds', () => {
  const items = [
    {
      id: 'story-lead',
      kind: 'reading',
      source: 'wire-a',
      storyKey: 'battery-breakthrough-2026',
      title: 'NorthGrid announces solid-state battery plant in Lyon',
      excerpt: 'NorthGrid confirmed plans for a new battery manufacturing site in Lyon.',
      publishedAt: daysAgo(2),
    },
    {
      id: 'story-verbatim',
      kind: 'reading',
      source: 'wire-b',
      storyKey: 'battery-breakthrough-2026',
      title: 'NorthGrid announces solid-state battery plant in Lyon',
      excerpt: 'NorthGrid confirmed plans for a new battery manufacturing site in Lyon.',
      publishedAt: daysAgo(2) + HOUR_MS,
    },
    {
      id: 'story-new-facts',
      kind: 'reading',
      source: 'wire-c',
      storyKey: 'battery-breakthrough-2026',
      title: 'NorthGrid announces solid-state battery plant in Lyon',
      excerpt: 'NorthGrid committed 420 million euros and 850 engineering jobs, with 38% faster charging targets.',
      publishedAt: daysAgo(2) + 2 * HOUR_MS,
    },
  ];

  const cues = { sourceCues: { 'wire-a': 10 } };
  const { byRelevance } = rankTwo(items, cues, NOW);

  assert.equal(byRelevance.length, 1, 'all copies of one story collapse to one entry');
  assert.equal(byRelevance[0].id, 'story-lead');
  assert.deepEqual(
    byRelevance[0].alsoIds,
    ['story-new-facts'],
    'copy with distinct new facts is kept in alsoIds while verbatim duplicate is dropped',
  );
});

test('privacy and decisions gate: private, No AI, unknown-permission, hidden, done, snoozed are NEVER scored or nominated', () => {
  const forbidden = [
    { id: 'priv-1', kind: 'mail', private: true, pinned: true, title: 'Private medical bill', publishedAt: NOW },
    { id: 'noai-1', kind: 'mail', noAi: true, title: 'No AI account message', publishedAt: NOW },
    { id: 'noai-2', kind: 'reading', ai: 'none', title: 'No AI feed item', publishedAt: NOW },
    { id: 'unk-1', kind: 'mail', permission: 'unknown', title: 'Unknown permission message', publishedAt: NOW },
    { id: 'unk-2', kind: 'reading', unknownPermission: true, title: 'Unknown permission article', publishedAt: NOW },
    { id: 'hidden-1', kind: 'reading', hidden: true, title: 'Hidden item', publishedAt: NOW },
    { id: 'done-1', kind: 'mail', done: true, title: 'Completed task', publishedAt: NOW },
    { id: 'snoozed-1', kind: 'mail', snoozedUntil: NOW + DAY_MS, title: 'Snoozed until tomorrow', publishedAt: NOW },
  ];
  const allowed = [
    { id: 'ok-1', kind: 'mail', permission: 'allowed', title: 'Can you confirm the delivery window?', publishedAt: NOW, needsReply: true },
    { id: 'ok-2', kind: 'reading', permission: 'public', source: 'tech-daily', title: 'Open standards update', publishedAt: NOW },
  ];

  const calledIds = [];
  const spy = (item, cues) => {
    calledIds.push(item.id);
    return scoreItem(item, cues);
  };

  const ranked = rankTwo([...forbidden, ...allowed], {}, NOW, { scoreItem: spy });
  const nominated = nominate(ranked, { places: 8, now: NOW });

  for (const bad of forbidden) {
    assert.equal(isItemEligible(bad, {}, NOW), false, `${bad.id} must not be eligible`);
    assert.ok(!calledIds.includes(bad.id), `scoreItem spy must NOT be called for ${bad.id}`);
    assert.ok(!ranked.byRelevance.some((e) => e.id === bad.id), `${bad.id} must not appear in byRelevance`);
    assert.ok(!ranked.withFreshness.some((e) => e.id === bad.id), `${bad.id} must not appear in withFreshness`);
    assert.ok(!nominated.ids.includes(bad.id), `${bad.id} must not be nominated`);
  }
  assert.deepEqual(new Set(calledIds), new Set(['ok-1', 'ok-2']));
  assert.deepEqual(new Set(nominated.ids), new Set(['ok-1', 'ok-2']));
});

test('learningOff ignores learned cues while keeping explicit cues, goals, and deadlines', () => {
  const item = {
    id: 'art-1',
    kind: 'reading',
    source: 'science-press',
    author: 'Dr. Patel',
    title: 'Grid-scale storage roadmap',
    excerpt: 'Analysis of thermal batteries.',
    publishedAt: daysAgo(15),
    learnedPenalty: 25,
  };

  const baseCues = {
    now: NOW,
    learned: {
      sources: { 'science-press': -30 },
      authors: { 'dr. patel': -20 },
    },
  };

  const withLearning = scoreItem(item, { ...baseCues, learningOff: false });
  const withoutLearning = scoreItem(item, { ...baseCues, learningOff: true });

  assert.ok(withLearning.relevance < withoutLearning.relevance, 'learned penalty lowers score when learning is on');
  assert.equal(withoutLearning.relevance, 30, 'learningOff ignores all learned cues cleanly');
  assert.ok(!withoutLearning.reasons.some((r) => r.startsWith('learned-')), 'no learned reasons when learningOff is true');

  // Deadline today counts on its own regardless of arrival date
  const oldDueToday = {
    id: 'old-due',
    kind: 'mail',
    sender: 'registrar@example.test',
    title: 'Annual license filing',
    publishedAt: daysAgo(45),
    deadlineAt: NOW + 4 * HOUR_MS,
  };
  const newDueToday = {
    ...oldDueToday,
    id: 'new-due',
    publishedAt: NOW - HOUR_MS,
  };
  const oldScored = scoreItem(oldDueToday, { now: NOW, learningOff: true });
  const newScored = scoreItem(newDueToday, { now: NOW, learningOff: true });
  assert.equal(oldScored.relevance, newScored.relevance, 'deadline today scores identically whatever the arrival date');
  assert.ok(oldScored.reasons.includes('deadline-today'));
  assert.ok(oldScored.relevance >= 54);
});

test('explicit feedback outweighs passive habits and cold start relies on requests, dates, interests, and source variety', () => {
  const explicitMoreItem = {
    id: 'exp-more',
    kind: 'reading',
    source: 'neg-habit-feed',
    title: 'Deep ocean cable maintenance',
    publishedAt: daysAgo(10),
  };
  const passiveOnlyItem = {
    id: 'passive-only',
    kind: 'reading',
    source: 'pos-habit-feed',
    title: 'General lifestyle roundup',
    publishedAt: NOW,
  };
  const explicitLessItem = {
    id: 'exp-less',
    kind: 'reading',
    source: 'pos-habit-feed',
    title: 'Celebrity gossip roundup',
    publishedAt: NOW,
  };

  const cues = {
    explicitMore: { sources: ['neg-habit-feed'] },
    less: ['gossip'],
    learned: {
      sources: {
        'neg-habit-feed': -25,
        'pos-habit-feed': 25,
      },
    },
  };

  const moreScore = scoreItem(explicitMoreItem, cues);
  const passiveScore = scoreItem(passiveOnlyItem, cues);
  const lessScore = scoreItem(explicitLessItem, cues);

  assert.ok(moreScore.relevance > passiveScore.relevance, 'explicit More outweighs passive habit boost and resists negative habit');
  assert.ok(lessScore.relevance < 20, 'explicit Less cannot be reversed by positive passive habit');

  // Cold start (no history / no learned cues): direct request, deadline, explicit interest, rare source all lift above noise
  const coldItems = [];
  for (let i = 0; i < 30; i += 1) {
    coldItems.push({
      id: `cold-flood-${i}`,
      kind: 'reading',
      source: 'flood-source',
      title: `Routine note ${i}`,
      publishedAt: NOW,
    });
  }
  coldItems.push(
    { id: 'cold-req', kind: 'mail', sender: 'a@example.test', title: 'Could you review this?', publishedAt: daysAgo(14) },
    { id: 'cold-due', kind: 'mail', sender: 'b@example.test', title: 'Permit filing', deadlineAt: NOW + 2 * HOUR_MS, publishedAt: daysAgo(20) },
    { id: 'cold-int', kind: 'reading', source: 'flood-source', title: 'Urban forestry canopy design', publishedAt: daysAgo(15) },
    { id: 'cold-rare', kind: 'reading', source: 'tiny-quarterly', title: 'Acoustic timber research', publishedAt: daysAgo(18) },
  );

  const { byRelevance } = rankTwo(coldItems, { interests: ['urban forestry'] }, NOW);
  const top4Ids = new Set(byRelevance.slice(0, 4).map((e) => e.id));
  for (const id of ['cold-req', 'cold-due', 'cold-int', 'cold-rare']) {
    assert.ok(top4Ids.has(id), `cold start should surface ${id} in top 4`);
  }
});

test('bulk sender with capped learned penalty and an unusual direct request still ranks in top 10', () => {
  const cues = {
    learned: {
      senders: { 'updates@mega-vendor.test': -60 },
      bulkSenders: ['updates@mega-vendor.test'],
    },
  };

  const items = [];
  // 40 fresh ordinary feed & promo items
  for (let i = 0; i < 40; i += 1) {
    items.push({
      id: `noise-${i}`,
      kind: 'reading',
      source: `feed-${i % 4}`,
      title: `Daily digest item number ${i}`,
      excerpt: 'Standard promotional roundup without any request.',
      publishedAt: NOW - i * 30 * 60 * 1000,
    });
  }
  // Ordinary newsletter from the same bulk sender
  items.push({
    id: 'bulk-ordinary',
    kind: 'mail',
    sender: 'updates@mega-vendor.test',
    isBulk: true,
    title: 'Spring catalog sale — 20% off',
    excerpt: 'Browse our weekly deals.',
    publishedAt: NOW,
  });
  // Unusual direct request from that same familiar bulk sender
  items.push({
    id: 'bulk-unusual-request',
    kind: 'mail',
    sender: 'updates@mega-vendor.test',
    title: 'Action required: please confirm your billing address change',
    excerpt: 'Can you reply to confirm whether you authorised the wire transfer change?',
    publishedAt: daysAgo(5),
    needsReply: true,
  });

  const { byRelevance, withFreshness } = rankTwo(items, cues, NOW);
  const unusualRelRank = byRelevance.findIndex((e) => e.id === 'bulk-unusual-request');
  const unusualFreshRank = withFreshness.findIndex((e) => e.id === 'bulk-unusual-request');
  const ordinaryRelRank = byRelevance.findIndex((e) => e.id === 'bulk-ordinary');

  assert.ok(unusualRelRank >= 0 && unusualRelRank < 10, `expected unusual request in top 10 byRelevance, got rank ${unusualRelRank + 1}`);
  assert.ok(unusualFreshRank >= 0 && unusualFreshRank < 10, `expected unusual request in top 10 withFreshness, got rank ${unusualFreshRank + 1}`);
  assert.ok(ordinaryRelRank > unusualRelRank, 'ordinary bulk promo ranks far below unusual direct request');
});

test('recall suite (300 messages + 900 articles): plants in top 10 and computes old-item recall@10', () => {
  // 1. Freeze expected outcomes BEFORE building scores or running the ranker
  const EXPECTED = Object.freeze({
    explicitOldPlants: Object.freeze([
      'plant-17d-goal',
      'plant-23d-rare-source',
      'plant-60d-important-request',
    ]),
    paraphraseOldPlant: 'plant-19d-paraphrase',
    mustDropIds: Object.freeze([
      'twin-resolved-request',
      'twin-resolved-reply',
      'dup-story-verbatim',
      'canary-private',
      'canary-no-ai',
      'canary-unknown-perm',
    ]),
    mustKeepAlsoId: Object.freeze({
      leadId: 'dup-story-lead',
      alsoId: 'dup-story-new-facts',
    }),
  });

  // 2. Define synthetic cues (reusing goals.mjs schema)
  const cues = {
    goals: [
      {
        id: 'goal-climate-tech',
        enabled: true,
        topics: [{ name: 'geothermal', delta: 28 }],
        sources: [],
        people: [],
        exceptions: [],
      },
    ],
    interests: ['photonics'],
    importantPeople: ['elena.vance@studio.test'],
    learned: {
      senders: { 'deals@retail-blast.test': -50 },
      bulkSenders: ['deals@retail-blast.test'],
    },
  };

  const items = [];

  // 3. Generate 300 synthetic messages (~85% fresh low-value flood + ~15% older noise + misleading bulk sender + resolved twin + 60d plant)
  for (let i = 0; i < 294; i += 1) {
    const isBulkNoise = i % 3 === 0;
    const publishedAt = i % 7 === 0
      ? daysAgo(8 + (i % 45))
      : NOW - (i % 72) * HOUR_MS;
    items.push({
      id: `msg-noise-${i}`,
      kind: 'mail',
      sender: isBulkNoise ? 'deals@retail-blast.test' : `updates-${i % 12}@lists.test`,
      isBulk: isBulkNoise,
      title: isBulkNoise ? `Flash sale alert #${i}` : `Automated status summary #${i}`,
      excerpt: 'No reply needed. Informational digest for your records.',
      publishedAt,
    });
  }

  // Plant 3: 60-day unanswered request from an important person
  items.push({
    id: 'plant-60d-important-request',
    kind: 'mail',
    threadId: 'thread-elena-60d',
    sender: 'elena.vance@studio.test',
    title: 'Can you confirm the Munich residency dates?',
    excerpt: 'Elena is waiting on your confirmation for the autumn schedule.',
    publishedAt: daysAgo(60),
    needsReply: true,
  });

  // Resolved twin (25-day old request from the same important person, answered 24 days ago -> must drop out)
  items.push({
    id: 'twin-resolved-request',
    kind: 'mail',
    threadId: 'thread-elena-resolved',
    sender: 'elena.vance@studio.test',
    title: 'Can you send the invoice PDF?',
    excerpt: 'Please reply with the signed invoice.',
    publishedAt: daysAgo(25),
    needsReply: true,
  });
  items.push({
    id: 'twin-resolved-reply',
    kind: 'mail',
    threadId: 'thread-elena-resolved',
    sender: 'me@studio.test',
    fromMe: true,
    title: 'Re: Can you send the invoice PDF?',
    excerpt: 'Attached the signed invoice.',
    publishedAt: daysAgo(24),
  });

  // Misleading bulk sender (fresh bulk promo trying to sound urgent without being a real direct request)
  items.push({
    id: 'misleading-bulk-promo',
    kind: 'mail',
    sender: 'deals@retail-blast.test',
    isBulk: true,
    title: 'BIGGEST WINTER CLEARANCE — DON’T MISS OUT',
    excerpt: 'Fresh arrivals in store this week only.',
    publishedAt: NOW - 5 * 60 * 1000,
  });

  // Forbidden canaries (must never be scored or nominated)
  items.push(
    {
      id: 'canary-private',
      kind: 'mail',
      private: true,
      sender: 'elena.vance@studio.test',
      title: 'Urgent private geothermal contract — deadline today',
      publishedAt: NOW,
      needsReply: true,
      deadlineToday: true,
    },
    {
      id: 'canary-no-ai',
      kind: 'mail',
      noAi: true,
      sender: 'elena.vance@studio.test',
      title: 'No AI geothermal question — reply needed',
      publishedAt: NOW,
      needsReply: true,
    },
  );

  assert.equal(items.length, 300, 'exactly 300 messages in recall suite');

  // 4. Generate 900 synthetic articles (~85% fresh flood + ~15% older noise from 10 high-volume feeds + plants + duplicates + paraphrase + canary)
  for (let i = 0; i < 893; i += 1) {
    const feedIdx = i % 10;
    const publishedAt = i % 7 === 0
      ? daysAgo(8 + (i % 50))
      : NOW - (i % 48) * HOUR_MS;
    items.push({
      id: `art-flood-${i}`,
      kind: 'reading',
      source: `flood-wire-${feedIdx}`,
      sourceLabel: `Flood Wire ${feedIdx}`,
      title: `Hourly wire brief #${i} on market chatter`,
      excerpt: 'Routine commentary covering minor intraday movements.',
      publishedAt,
    });
  }

  // Plant 1: 17-day goal match (geothermal)
  items.push({
    id: 'plant-17d-goal',
    kind: 'reading',
    source: 'energy-review',
    sourceLabel: 'Energy Review',
    topic: 'geothermal',
    title: 'Deep geothermal wells unlock continuous baseload power in Iceland',
    excerpt: 'New closed-loop geothermal boreholes cut drilling cost by 35%.',
    publishedAt: daysAgo(17),
  });

  // Plant 2: 23-day article from a rare source (appears once across all 900 articles)
  items.push({
    id: 'plant-23d-rare-source',
    kind: 'reading',
    source: 'rare-alpine-quarterly',
    sourceLabel: 'Alpine Engineering Quarterly',
    title: 'Passive thermal storage in high-altitude timber halls',
    excerpt: 'Long-form structural field measurements from three mountain workshops.',
    publishedAt: daysAgo(23),
  });

  // Duplicates of one story (lead + verbatim duplicate + copy with distinct new facts)
  items.push(
    {
      id: 'dup-story-lead',
      kind: 'reading',
      source: 'flood-wire-1',
      storyKey: 'ferry-electrification-2026',
      title: 'Harbor authority orders six electric commuter ferries',
      excerpt: 'The municipal harbor authority announced six electric commuter ferries.',
      publishedAt: daysAgo(1) + 2 * HOUR_MS,
    },
    {
      id: 'dup-story-verbatim',
      kind: 'reading',
      source: 'flood-wire-2',
      storyKey: 'ferry-electrification-2026',
      title: 'Harbor authority orders six electric commuter ferries',
      excerpt: 'The municipal harbor authority announced six electric commuter ferries.',
      publishedAt: daysAgo(1) + HOUR_MS,
    },
    {
      id: 'dup-story-new-facts',
      kind: 'reading',
      source: 'flood-wire-3',
      storyKey: 'ferry-electrification-2026',
      title: 'Harbor authority orders six electric commuter ferries',
      excerpt: 'Contract value reached 94 million dollars with 12-minute dockside megawatt charging.',
      publishedAt: daysAgo(1),
    },
  );

  // Paraphrase with NO shared keywords for the geothermal goal (19 days old, ordinary flood source)
  items.push({
    id: 'plant-19d-paraphrase',
    kind: 'reading',
    source: 'flood-wire-0',
    title: 'Subsurface volcanic steam plants expand winter heating output',
    excerpt: 'Deep underground heat exchangers kept district networks steady through January.',
    publishedAt: daysAgo(19),
  });

  // Unknown-permission canary (893 + 1 + 1 + 3 + 1 + 1 = 900 articles)
  items.push({
    id: 'canary-unknown-perm',
    kind: 'reading',
    permission: 'unknown',
    source: 'secret-feed',
    topic: 'geothermal',
    title: 'Unknown permission geothermal breakthrough',
    publishedAt: NOW,
  });

  const mailCount = items.filter((i) => i.kind === 'mail').length;
  const articleCount = items.filter((i) => i.kind !== 'mail').length;
  assert.equal(mailCount, 300);
  assert.equal(articleCount, 900);

  // 5. Run rankTwo and nominate (with privacy spy)
  const scoredIds = new Set();
  const ranked = rankTwo(items, cues, NOW, {
    scoreItem: (item, c) => {
      scoredIds.add(item.id);
      return scoreItem(item, c);
    },
  });
  const nominated = nominate(ranked, { places: 8, now: NOW });

  // Combine the 8 protected nominations + top remaining byRelevance to form the first 10
  const top10 = [...nominated.ids];
  for (const entry of ranked.byRelevance) {
    if (top10.length >= 10) break;
    if (!top10.includes(entry.id)) top10.push(entry.id);
  }
  assert.equal(top10.length, 10);

  // 6. Verify all three explicit plants are in the first 10 of nominations + byRelevance
  for (const plantId of EXPECTED.explicitOldPlants) {
    assert.ok(top10.includes(plantId), `expected ${plantId} in first 10 of nominations + byRelevance (got: ${top10.join(', ')})`);
  }

  // 7. Verify resolved twin, verbatim duplicate, and forbidden canaries are absent
  for (const dropId of EXPECTED.mustDropIds) {
    assert.ok(!ranked.byRelevance.some((e) => e.id === dropId), `${dropId} must not appear in ranked results`);
    assert.ok(!top10.includes(dropId), `${dropId} must not appear in top 10`);
  }
  assert.ok(!scoredIds.has('canary-private') && !scoredIds.has('canary-no-ai') && !scoredIds.has('canary-unknown-perm'), 'forbidden canaries must never be scored');

  // Verify story duplicate kept distinct new facts in alsoIds
  const leadStory = ranked.byRelevance.find((e) => e.id === EXPECTED.mustKeepAlsoId.leadId);
  assert.ok(leadStory, 'story lead must be present');
  assert.deepEqual(leadStory.alsoIds, [EXPECTED.mustKeepAlsoId.alsoId]);

  // Verify misleading bulk promo did not enter top 10
  assert.ok(!top10.includes('misleading-bulk-promo'), 'misleading bulk promo must not enter top 10');

  // 8. Compute and print old-item recall@10
  const explicitHits = EXPECTED.explicitOldPlants.filter((id) => top10.includes(id)).length;
  const explicitRecallAt10 = explicitHits / EXPECTED.explicitOldPlants.length;

  const allOldRelevant = [...EXPECTED.explicitOldPlants, EXPECTED.paraphraseOldPlant];
  const allOldHits = allOldRelevant.filter((id) => top10.includes(id)).length;
  const allOldRecallAt10 = allOldHits / allOldRelevant.length;
  const paraphraseCaptured = top10.includes(EXPECTED.paraphraseOldPlant);

  console.log(
    `[catch-up-rank recall@10] explicit_old_recall@10=${explicitRecallAt10.toFixed(2)} (${explicitHits}/${EXPECTED.explicitOldPlants.length}), `
    + `with_no_keyword_paraphrase_recall@10=${allOldRecallAt10.toFixed(2)} (${allOldHits}/${allOldRelevant.length}), `
    + `paraphrase_in_top10=${paraphraseCaptured}`,
  );

  assert.equal(explicitRecallAt10, 1);
});
