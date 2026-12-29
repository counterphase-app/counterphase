/**
 * Run 3 · Catch-up Brief view rendering and final acceptance integration.
 *
 * Synthetic data only (invented names, example.com). No network, no model
 * calls, no browser. Uses the production server selection/attachment path and
 * the production view helper, then asserts the rendered HTML.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { attachCatchUpGroup } from '../server/modules/brief/catch-up.mjs';
import { catchUpActionLabel, renderCatchUpGroup } from '../src/places/brief/views.js';

const nomination = (id, overrides = {}) => ({
  id,
  kind: 'mail',
  externalId: `ext-${id}`,
  originalDate: '2026-12-10T09:00:00Z',
  reason: 'Worth another look',
  action: 'open',
  title: `Synthetic message ${id}`,
  href: `https://example.com/${id}`,
  flags: { private: false, noAI: false },
  ...overrides,
});

const attach = (input = {}) => attachCatchUpGroup({ groups: [] }, {
  nominations: [],
  briefItems: [],
  dismissedItemIds: new Set(),
  handledItemIds: new Set(),
  ...input,
});

const catchUpGroupOf = (brief) => brief.groups.find((group) => group.id === 'catch-up');
const countOf = (html, needle) => html.split(needle).length - 1;

/** The production view helper uses the context's own action path when present. */
const syntheticCtx = () => ({
  briefItemActionPath: (itemId, action) => `/brief/actions/${itemId}/${action}`,
});

test('catchUpActionLabel maps the three approved actions and passes unknowns through', () => {
  assert.equal(catchUpActionLabel('open'), 'Open');
  assert.equal(catchUpActionLabel('reply'), 'Reply');
  assert.equal(catchUpActionLabel('ask'), 'Ask agent');
  assert.equal(catchUpActionLabel('archive'), 'archive');
  assert.equal(catchUpActionLabel(undefined), '');
});

test('payload and rendered HTML keep exactly the three valid picks', () => {
  const brief = attach({
    nominations: [
      nomination('private-1', { flags: { private: true, noAI: false } }),
      nomination('noai-1', { flags: { private: false, noAI: true } }),
      nomination('dup-1', { externalId: 'shared-ext' }),
      nomination('dismissed-1'),
      nomination('handled-1'),
      nomination('open-1', { action: 'open', href: 'https://example.com/open-1' }),
      nomination('reply-1', { action: 'reply', href: 'https://example.com/reply-1' }),
      nomination('ask-1', { action: 'ask', href: 'https://example.com/ask-1' }),
    ],
    briefItems: [{ id: 'ref-dup', kind: 'mail', externalId: 'shared-ext' }],
    dismissedItemIds: new Set(['dismissed-1']),
    handledItemIds: new Set(['handled-1']),
  });

  const group = catchUpGroupOf(brief);
  assert.ok(group, 'a catch-up group is attached');
  assert.equal(group.title, 'Worth catching up');
  assert.deepEqual(group.items.map((item) => item.id), ['open-1', 'reply-1', 'ask-1']);

  const html = renderCatchUpGroup(group, syntheticCtx());

  assert.match(html, /Worth catching up/);
  assert.equal(countOf(html, 'data-catch-up-item'), 3, 'exactly three catch-up rows render');
  assert.equal(countOf(html, 'datetime="2026-12-10T09:00:00.000Z"'), 3, 'each row shows its original date');
  assert.equal(countOf(html, 'Worth another look'), 3, 'each row shows its reason');

  assert.match(html, /<a class="btn missed-primary" href="https:\/\/example\.com\/open-1" data-catch-up-action="open">Open<\/a>/);
  assert.match(html, /<form method="post" action="\/brief\/actions\/reply-1\/reply"><button type="submit" class="btn missed-primary" data-catch-up-action="reply">Reply<\/button><\/form>/);
  assert.match(html, /<form method="post" action="\/brief\/actions\/ask-1\/ask"><button type="submit" class="btn missed-primary" data-catch-up-action="ask">Ask agent<\/button><\/form>/);

  for (const absent of ['private-1', 'noai-1', 'dup-1', 'dismissed-1', 'handled-1']) {
    assert.equal(html.includes(absent), false, `${absent} must not appear in rendered HTML`);
  }
});

test('six valid nominations select exactly three and render at most three rows', () => {
  const six = Array.from({ length: 6 }, (_, i) => nomination(`n${i + 1}`));
  const group = catchUpGroupOf(attach({ nominations: six }));

  assert.equal(group.items.length, 3);
  assert.deepEqual(group.items.map((item) => item.id), ['n1', 'n2', 'n3']);

  const html = renderCatchUpGroup(group, syntheticCtx());
  assert.equal(countOf(html, 'data-catch-up-item'), 3);
  assert.equal(countOf(html, 'data-catch-up-action="open"'), 3);
});

test('empty input renders no heading, no wrapper, and no empty box', () => {
  const ctx = syntheticCtx();
  assert.equal(renderCatchUpGroup(null, ctx), '');
  assert.equal(renderCatchUpGroup({ id: 'catch-up', title: 'Worth catching up', items: [] }, ctx), '');
  assert.equal(renderCatchUpGroup({ id: 'catch-up', title: 'Worth catching up' }, ctx), '');
  assert.equal(renderCatchUpGroup({ id: 'picks', title: 'From your feed', items: [{ id: 'a' }] }, ctx), '');
  assert.equal(catchUpGroupOf(attach({ nominations: [] })), undefined);
});
