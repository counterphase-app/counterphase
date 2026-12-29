/** P3 A: Read, Watch, Listen in the Brief, with pictures/icons, duration minutes, row playback and grouping choice. */
import assert from 'node:assert/strict';
import test from 'node:test';

import brief from '../server/modules/brief/index.mjs';
import { renderFeedPicks } from '../src/places/brief/views.js';
import { SETTINGS } from '../src/places/settings/table.js';
import { openReaders } from './server-readers-helpers.mjs';

const makeItem = (id, kind, more = {}) => ({
  id, kind, status: 'active', title: `Title ${id}`, sourceLabel: `Source ${id}`, author: `Author ${id}`,
  timestampLabel: '2h', avatarTone: 'world', sortOrder: 1, ...more,
});

const baseState = (feedGrouping = 'groups') => ({
  isServerMode: true, isReadOnly: false, section: 'today', place: { id: 'brief' },
  query: '', statusFilter: 'active', items: [], places: [{ id: 'feed', label: 'Feed', sections: ['feed'] }],
  view: { density: {}, folded: [], whole: [] }, felt: {}, podcast: { playingId: null },
  server: { brief: { choices: { feedGrouping } } },
});

test('server brief choices default feedGrouping to groups and validate list/groups', async (t) => {
  const app = await openReaders(t, { accounts: [], modules: [brief] });
  const initial = await app.person('/api/brief/choices');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.choices.feedGrouping, 'groups');

  assert.equal((await app.person('/api/brief/choices', { feedGrouping: 'list' })).status, 200);
  assert.equal((await app.person('/api/brief/choices')).body.choices.feedGrouping, 'list');

  assert.equal((await app.person('/api/brief/choices', { feedGrouping: 'groups' })).status, 200);
  assert.equal((await app.person('/api/brief/choices', { feedGrouping: 'invalid' })).status, 400);
});

test('Read, Watch, Listen splits feed picks, omits empty groups, keeps best-first order, shows pictures, minutes and play buttons', () => {
  const items = [
    makeItem('a1', 'reading', { isRss: true, hasPicture: true, body: 'word '.repeat(1200) }),
    makeItem('p1', 'social', { title: 'Short post' }),
    makeItem('v1', 'video', { durationSec: 720, media: { url: 'https://video.example/1.mp4', mimeType: 'video/mp4' } }),
    makeItem('e1', 'podcast', { durationSec: 2400, hasPicture: true, media: { url: 'https://pod.example/1.mp3', mimeType: 'audio/mpeg' } }),
  ];
  const html = renderFeedPicks(baseState('groups'), items);
  assert.match(html, /data-group="read"[\s\S]*>Read<[\s\S]*Title a1[\s\S]*Short post/);
  assert.match(html, /data-group="watch"[\s\S]*>Watch<[\s\S]*Title v1/);
  assert.match(html, /data-group="listen"[\s\S]*>Listen<[\s\S]*Title e1/);
  assert.match(html, /aria-label="RSS"[^>]*>[\s\S]*Author a1/);
  assert.match(html, /aria-label="Podcast"[^>]*>[\s\S]*Source e1/);
  // Picture thumbnail for items with picture, avatar fallback otherwise
  assert.match(html, /data-picture="a1"/);
  assert.match(html, /data-picture="e1"/);
  assert.doesNotMatch(html, /data-picture="p1"/);
  // Minutes shown when known
  assert.match(html, /12 min/);
  assert.match(html, /40 min/);
  // Play buttons on video and podcast, not on article or post
  assert.match(html, /data-action="pod-play" data-id="v1"/);
  assert.match(html, /data-action="pod-play" data-id="e1"/);
  assert.doesNotMatch(html, /data-action="pod-play" data-id="a1"/);
  assert.doesNotMatch(html, /data-action="pod-play" data-id="p1"/);

  // Empty groups are omitted
  const readOnly = renderFeedPicks(baseState('groups'), [items[0]]);
  assert.match(readOnly, /data-group="read"/);
  assert.doesNotMatch(readOnly, /data-group="watch"/);
  assert.doesNotMatch(readOnly, /data-group="listen"/);

  // One list mode renders without group subheadings
  const oneList = renderFeedPicks(baseState('list'), items);
  assert.doesNotMatch(oneList, /data-group="/);
  assert.match(oneList, /Title a1[\s\S]*Title v1[\s\S]*Title e1/);
});

test('Settings includes Read, Watch, Listen vs One list choice', () => {
  const row = SETTINGS.find((one) => one.id === 'brief.feedGrouping');
  assert.ok(row, 'brief.feedGrouping exists in SETTINGS');
  assert.deepEqual(row.control.options.map((o) => o.label), ['Read, Watch, Listen', 'One list']);
});

test('Brief feed picks retain each social author beside the platform logo', () => {
  for (const [network, label] of [['x', 'X'], ['mastodon', 'Mastodon'], ['bluesky', 'Bluesky']]) {
    const item = makeItem(network, 'social', { extra: { network } });
    for (const grouping of ['groups', 'list']) {
      const html = renderFeedPicks(baseState(grouping), [item]);
      assert.ok(html.includes(`class="origin-mark is-${network}" role="img" aria-label="${label}"`));
      assert.ok(html.includes(`class="item-author">${item.author}</span>`));
    }
  }
});
