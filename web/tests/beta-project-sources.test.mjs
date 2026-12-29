import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyPersonPage } from '../server/modules/projects/runtime.mjs';
import { groupVisibleItems } from '../src/shared/lists.js';
import { renderItemRow } from '../src/shared/row.js';
import { originMark } from '../src/shared/origin.js';
import { isLooks } from '../src/shared/themes.js';

test('Personal reminders and pre-assignment Ask entries stay distinct from delegated tasks', () => {
  const tasks = [{ id: 'a', agent: 'ask', doneLooksLike: 'invented' }, { id: 'b', agent: 'ask', assignee: 'agent' }, { id: 'c', agent: 'other', assignee: 'person' }];
  assert.deepEqual(legacyPersonPage({}, { tasks }).legacy.work.tasks.map(t => t.assignee), ['person', undefined, 'person']);
});

test('Default Feed keeps picks first and orders remaining sources newest first', () => {
  const items = [1, 3, 2].map(n => ({ id: String(n), kind: 'reading', publishedAt: n, sourceLabel: 'Feed', priority: n === 1 ? 'lifted' : 'normal' }));
  const [first, more] = groupVisibleItems('feed', 'active', items);
  assert.deepEqual(first.items.map(i => i.id), ['1']);
  assert.deepEqual(more.items.map(i => i.id), ['3','2']);
  assert.equal(more.isMoreGroups, false);
  assert.equal(groupVisibleItems('feed', 'active', items, null, { moreGrouping: 'source' })[1].isMoreGroups, true);
  assert.ok(isLooks({ light: 'latte', dark: 'macchiato' }));
  for (const name of ['Bluesky', 'Mastodon', 'X']) assert.ok(originMark({}, { kind: 'social', extra: { network: name } }).includes(name));
  for (const label of ['Gmail', 'iCloud', 'Outlook']) {
    const state = { server: { mail: { list: [{ source: 'box', label }] } } };
    assert.ok(originMark(state, { kind: 'mail', mail: { account: 'box' } }).includes(label));
  }
});

test('A recommendation reason does not displace an existing Feed summary', () => {
  const item = { id: 'one', status: 'active', kind: 'reading', title: 'Title', author: 'A', sourceLabel: 'A',
    avatarTone: 'world', avatarInitials: 'A', timestampLabel: '11:30', whyLearnt: true, why: 'You often read items from A.', gist: 'New evidence', summaryBy: 'codex' };
  const state = { section: 'feed', place: { id: 'feed' }, server: {}, feed: {}, podcast: {}, isReadOnly: true };
  const html = renderItemRow(state, item);
  assert.match(html, /You often read items from A\./);
  assert.match(html, /New evidence/);
});
