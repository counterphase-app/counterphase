import assert from 'node:assert/strict';
import test from 'node:test';
import { createStoryEvidence, storyBodyRevision } from '../server/story-evidence.mjs';
import { groupStories, selectStoryExcerpts } from '../src/places/feed/stories.js';
import { renderStories } from '../src/places/feed/story-view.js';
import { bindActions } from '../src/frame/actions.js';

const prepare = createStoryEvidence();
const body = 'The Northbank flood barrier trial began on Tuesday with three gates closed.';
const make = (id, changes = {}, text = body, supplied = true) => {
  const item = { id, title: 'Local update', author: 'Alex Day', sourceLabel: id, sourceUrl: `https://example.test/${id}`,
    kind: 'reading', status: 'active', publishedAt: Date.UTC(2026, 11, 18), ...changes };
  const raw = { feedUrl: `https://example.test/${id}/feed`, body: text, storyBody: supplied };
  return { ...item, storyEvidence: prepare(item, raw) };
};

test('body evidence groups coverage across sources and drops exact copies', () => {
  const a = make('a');
  const b = make('b', { title: 'A different headline' }, 'The Northbank flood barrier trial began a day early, according to the contractor.');
  const wrong = make('c', {}, 'The cycling club published its annual calendar and announced a new treasurer.');
  const noBody = make('d', {}, body, false);
  const copy = make('e');
  const privateItem = make('f', { private: { by: 'item' } });
  const local = make('g', { localLabel: { localOnly: true } });
  assert.equal(privateItem.storyEvidence, undefined);
  assert.equal(local.storyEvidence, undefined);
  assert.equal(noBody.storyEvidence, undefined);
  assert.deepEqual(groupStories([wrong, copy, noBody, b, a, privateItem, local]).map((group) => group.map(({ id }) => id)), [['a', 'b'], ['c'], ['d']]);
  const view = renderStories({ flow: { desktopLook: 'stories' }, visibleItems: [noBody, b, a] });
  assert.match(view, /Alex Day · a/);
  assert.match(view, /Related perspectives/);
  assert.doesNotMatch(view, /<details|No source excerpt available/);
  assert.ok(view.includes(body));
});

test('launch references require named context, nearby dates and agreement with checked judgments', () => {
  const day = Date.UTC(2026, 11, 18);
  const report = make('report', { publishedAt: day },
    'Kestrel Transit unveiled the Swift at Bell Quay, where its accessible ramp worked on the first attempt.');
  const witness = make('witness', { publishedAt: day - 3600_000, kind: 'social' },
    'At Bell Quay I could board without help when Kestrel Transit launched the Swift.');
  const separate = make('separate', { publishedAt: day - 3600_000 },
    'Kestrel Transit launched the Tern at Bell Quay and offered passengers a short ride.');
  const later = make('later', { publishedAt: day + 2 * 86400_000 },
    'Bell Quay hosted a separate demonstration of the Swift after Kestrel Transit replaced the ramp.');
  const items = [report, witness, separate, later];
  const local = prepare.localEvents(items);
  assert.deepEqual(local.get(report.id), [witness.id]);
  assert.equal(local.get(later.id), undefined);
  assert.equal(local.get(separate.id), undefined);
  const views = items.map((item) => ({ ...item, storyEvents: { local: local.get(item.id) } }));
  assert.deepEqual(groupStories(views).map((group) => group.map(({ id }) => id)),
    [['later'], ['report', 'witness'], ['separate']]);
  views[0].storyEvents.different = [witness.id];
  assert.ok(groupStories(views).every((group) => group.length === 1));
});

test('group excerpts keep source cues and leave duplicate-only sources accessible', () => {
  const lead = make('a');
  const episode = make('b', { kind: 'podcast', title: 'Northbank flood barrier', media: { url: 'https://example.test/audio' } });
  const observation = 'Surveyors saw no change in the water level by the reed beds.';
  episode.storyEvidence = prepare(episode, { feedUrl: 'https://example.test/podcast' }, {
    type: 'transcript', text: [body, observation].join(' '), cues: [
      { text: body, speaker: 'Sam Lee', timeSec: 42 },
      { text: observation, speaker: 'Pat Quinn', timeSec: 60 },
    ],
  });
  const report = make('c', { title: 'Northbank flood barrier' });
  const raw = { feedUrl: 'https://example.test/report', body: body + ' A second trial is scheduled for early spring.', storyBody: true };
  report.storyEvidence = prepare(report, raw, null, { revision: storyBodyRevision(raw), quotes: [body] });
  assert.equal(report.storyEvidence.alternatives, undefined);
  const visibleItems = [lead, episode, report];
  const [group] = groupStories(visibleItems);
  const [first, second, third] = selectStoryExcerpts(group);
  assert.equal(first.storyEvidence.quote, body);
  assert.deepEqual(second.storyEvidence.passages, [{ quote: observation, speaker: 'Pat Quinn', timeSec: 60 }]);
  assert.equal(third.storyEvidence, undefined);
  assert.equal(episode.storyEvidence.quote, body);
  const html = renderStories({ visibleItems, flow: { desktopLook: 'stories' }, isServerMode: true });
  assert.match(html, /Pat Quinn · Transcript excerpt · <button[^>]+data-sec="60"/);
  assert.match(html, /href="https:\/\/example.test\/c"/);
  assert.equal(html.split(body).length, 2);
});

test('lead fallback keeps shared context and adds only a source-specific passage', () => {
  const title = 'Flood barrier holds during first trial';
  const finding = 'The town reopened the footpath by the river in the afternoon.';
  const repeated = 'Maintenance crews will check the southern embankment next week.';
  const lead = make('lead', { title }, [body, finding, repeated].join(' '));
  const related = make('related', { title }, [body, repeated].join(' '));
  const quotes = (item) => item.storyEvidence.passages.map(({ quote }) => quote);
  const [first, second] = selectStoryExcerpts([lead, related]);
  assert.deepEqual(quotes(first), [body, finding]);
  assert.deepEqual(quotes(second), [repeated]);
  assert.deepEqual(quotes(lead), [body]);

  const raw = { feedUrl: 'https://example.test/lead/feed', body: [body, finding, repeated].join(' '), storyBody: true };
  const chosen = { ...lead, storyEvidence: prepare(lead, raw, null,
    { revision: storyBodyRevision(raw), quotes: [body] }) };
  assert.deepEqual(quotes(selectStoryExcerpts([chosen, related])[0]), [body]);
});

test('unchanged content reuses evidence and changes invalidate it', () => {
  const first = make('cache');
  assert.equal(make('cache').storyEvidence, first.storyEvidence);
  assert.notEqual(make('cache', {}, `${body} The next test is in January.`).storyEvidence, first.storyEvidence);
  prepare.forget({ ids: ['cache'] });
  assert.notEqual(make('cache').storyEvidence, first.storyEvidence);
});

test('a publisher transcript preserves the speaker and starting time', () => {
  const item = make('pod', { kind: 'podcast' }, '', false);
  const evidence = prepare(item, { feedUrl: 'https://example.test/podcast' },
    { type: 'transcript', text: body, cues: [{ text: body, speaker: 'Sam Lee', timeSec: 42 }] });
  assert.deepEqual([evidence.quote, evidence.speaker, evidence.timeSec], [body, 'Sam Lee', 42]);
});

test('an unnumbered list keeps substantive points and skips promotion and framing', () => {
  const title = 'Three things that changed how I work on my Mac';
  const points = [
    'I use Raycast shortcuts to move windows between displays.',
    'Hazel automatically files invoices by supplier and date.',
    'Whisper transcribes interviews locally while I make coffee.',
  ];
  const pitch = 'Use my discount code for 20% off your first purchase.';
  const intro = 'Today I am going to share a few ideas after a very busy week.';
  const outro = 'The weather was glorious in the garden all afternoon.';
  for (const lines of [[...points, pitch], [intro, ...points, pitch, outro], [outro, pitch, ...points, intro]]) {
    const { storyEvidence } = make('mac', { title }, lines.join(' '));
    assert.deepEqual(storyEvidence.passages.map(({ quote }) => quote), points);
  }
});

test('the lead shows two voices before disclosure and keeps supporting stories reachable', () => {
  const lead = make('a', { title: 'The <original> headline' });
  const related = ['b', 'c', 'd'].map((id) => make(id, { kind: 'podcast' },
    `The Northbank flood barrier trial began on Tuesday, according to source ${id}.`));
  const supporting = make('e', {}, 'The cycling club announced a new treasurer.');
  const visibleItems = [supporting, ...related, lead];
  const state = { visibleItems, selectedId: 'c', flow: { desktopLook: 'stories' } };
  const markup = renderStories(state);
  const disclosure = markup.indexOf('<details');
  assert.match(markup.slice(0, disclosure), /The &lt;original&gt; headline/);
  assert.match(markup.slice(0, disclosure), /data-id="b" aria-current="false"/);
  assert.match(markup.slice(disclosure), /open>[\s\S]*data-id="c" aria-current="true"/);
  assert.match(markup.slice(disclosure), /Alex Day · c · Podcast/);
  assert.match(markup.slice(disclosure), /More perspectives \(2\)[\s\S]*data-id="d"[\s\S]*<article[\s\S]*data-id="e"/);

  assert.match(markup.slice(markup.indexOf('data-story-id="e"')), /href="https:\/\/example\.test\/e"[^>]*>Open original<\/a>/);

  const chronological = renderStories({ ...state, flow: { desktopLook: 'list' } });
  assert.deepEqual([...chronological.matchAll(/data-story-id="([^"]+)"/g)].map((match) => match[1]), ['a', 'b', 'c', 'd', 'e']);
  assert.match(chronological, /data-id="c" aria-current="true"/);
  assert.doesNotMatch(chronological, /<aside|<details/);
  assert.doesNotMatch(chronological, /Source excerpt/);
});

test('a compact story shows one excerpt and keeps the remaining excerpts and original reachable', () => {
  const points = [
    'The cycling club announced a new treasurer.',
    'Members approved a new route along the canal.',
    'The next meeting takes place at the library.',
  ];
  const article = make('article', { title: 'Three things to know about the cycling club' }, points.join(' '));
  const teaser = make('teaser', { publishedAt: article.publishedAt + 1000 }, body, false);
  const markup = renderStories({ visibleItems: [article, teaser], flow: { desktopLook: 'stories' } });
  const compact = markup.slice(markup.indexOf('data-story-id="article"'));
  const [preview, disclosure] = compact.split('<details data-key="more-excerpts">');
  assert.match(preview, /<blockquote>The cycling club announced a new treasurer\.<\/blockquote>/);
  assert.match(preview, /Alex Day · article/);
  for (const quote of points.slice(1)) {
    assert.ok(!preview.includes(quote));
    assert.ok(disclosure.split('</details>')[0].includes(quote));
  }
  assert.match(preview, /<a class="story-original" href="https:\/\/example\.test\/article"[^>]*>Open original<\/a>/);
});

test('ranking keeps the match window and prefers the original over reposts', () => {
  const recent = make('recent', { sortOrder: 1 }, 'The cycling club elected a new treasurer.');
  const original = make('original', { sortOrder: 5 });
  const copy = make('copy', { sortOrder: 0, sourceUrl: original.sourceUrl, publishedAt: original.publishedAt + 1000,
    kind: 'social', extra: { repostedBy: 'Ari' } });
  const relatedText = 'The Northbank flood barrier trial began on Tuesday with three gates closed. The crew reopened one gate before lunch.';
  const repost = make('repost', { sortOrder: 2, kind: 'social', extra: { xKind: 'repost' } }, relatedText);
  const older = make('older', { sortOrder: 3, publishedAt: original.publishedAt - 8 * 86400_000 }, relatedText.replace('lunch', 'dusk'));
  const related = make('related', { sortOrder: 4 }, relatedText.replace('lunch', 'sunset'));

  assert.deepEqual(groupStories([original, related, recent, repost, copy, older]).map((group) => group.map(({ id }) => id)),
    [['recent'], ['older'], ['related', 'original', 'repost']]);
});

test('timed podcast excerpts keep distinct credits and offer playback only for supported media', () => {
  const item = make('episode', { kind: 'podcast', media: { url: 'https://example.test/audio' } });
  item.storyEvidence = {
    type: 'transcript', quote: body, passages: [
      { quote: body, speaker: 'Sam Lee', timeSec: 42 },
      { quote: 'The next trial begins in March.', speaker: item.author, timeSec: 0 },
    ],
  };
  const state = { visibleItems: [item], flow: { desktopLook: 'stories' }, isServerMode: true };
  const html = renderStories(state);
  assert.equal(html.match(/Alex Day/g).length, 1);
  assert.match(html, /Sam Lee · Transcript excerpt · <button[^>]+data-sec="42"[^>]*>Play from 0:42/);
  assert.match(html, /data-sec="0"[^>]*>Play from 0:00/);
  assert.match(html, /aria-label="Open original: Local update"/);
  for (const fallback of [
    { ...state, isReadOnly: true },
    { ...state, isServerMode: false },
    { ...state, visibleItems: [{ ...item, media: null }] },
    { ...state, visibleItems: [{ ...item, kind: 'video' }] },
  ]) {
    const markup = renderStories(fallback);
    assert.match(markup, /Sam Lee · Transcript excerpt · 0:42/);
    assert.doesNotMatch(markup, /story-play-excerpt|#t=/);
  }
});

test('Feed excerpt clicks route to the player using current permissions and timestamps', () => {
  const item = make('episode', { kind: 'podcast', media: { url: 'https://example.test/audio' } });
  item.storyEvidence = { type: 'transcript', quote: body, timeSec: 42,
    alternatives: [{ quote: 'The next trial begins in March.', timeSec: 60 }] };
  const state = { visibleItems: [item], isServerMode: true, podcast: { playingId: null } };
  const calls = [];
  const store = {
    getState: () => state,
    seekPodcast: (...args) => calls.push(['seek', ...args]),
    togglePodcastPlay: (...args) => calls.push(['play', ...args]),
  };
  let click;
  bindActions({ addEventListener: (name, listener) => { assert.equal(name, 'click'); click = listener; } }, { store });
  const press = (sec, isTrusted = true) => click({
    isTrusted,
    target: { closest: () => ({ dataset: { action: 'story-play-excerpt', id: item.id, sec } }) },
  });
  press('42', false);
  press('43');
  state.isReadOnly = true;
  press('42');
  state.isReadOnly = false;
  item.private = { by: 'item' };
  press('42');
  delete item.private;
  assert.deepEqual(calls, []);
  press('42');
  state.podcast.playingId = item.id;
  press('42');
  press('60');
  assert.deepEqual(calls, [['seek', item.id, 42], ['play', item.id], ['seek', item.id, 42], ['seek', item.id, 60]]);
});

test('priority list keeps every source, cached summary and lower tier available to search', () => {
  const first = make('a', { title: 'Report one', sortState: 'model', priority: 'lifted', summaryBy: 'Fixture', gist: 'Gates held overnight.', body: 'Gates held overnight.', sortOrder: 9 });
  const other = make('b', { title: 'Report two', sortState: 'model', sortOrder: 1 });
  const low = make('c', { title: 'Report three', sortState: 'model', lowered: true, sortOrder: 0 });
  const state = { section: 'feed', isServerMode: true, visibleItems: [low, other, first], flow: { desktopLook: 'priority' } };
  const html = renderStories(state);
  assert.ok(html.indexOf('Report one') < html.indexOf('Report two') && html.indexOf('Report two') < html.indexOf('Report three'));
  assert.match(html, /Gates held overnight\./);
  assert.doesNotMatch(html, /Source excerpt/);
  assert.match(html, /data-key="lower-priority"[^>]*>/);
  assert.doesNotMatch(html, /data-key="lower-priority"[^>]*\bopen\b/);
  assert.match(renderStories({ ...state, query: 'Report' }), /Report three/);
  assert.doesNotMatch(renderStories({ ...state, visibleItems: [{ ...first, private: true }] }), /Gates held overnight/);
});
