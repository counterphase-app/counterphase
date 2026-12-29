// Test 6 walkthrough fault: in the Brief a long cited title stood on a line of its own, with the full stop alone below
// it, because a button cannot wrap inside a sentence. The designed Brief now cites with a link, as the design does;
// the click opens the item and the address is never followed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { citation } from '../src/places/brief/views.js';
import { bindActions } from '../src/frame/actions.js';

const ITEM = { id: 'feed-1', kind: 'reading', title: 'A very long headline that will not fit on the rest of the line', sourceLabel: 'Example news' };

test('a citation in the designed Brief is an inline link that opens the item', () => {
  const html = citation(ITEM, ITEM.title, true);
  assert.match(html, /^<a href="#feed-1" class="cite c-article"[^>]* data-action="select-item" data-id="feed-1"/);
  assert.doesNotMatch(html, /<button/);
  assert.match(citation(ITEM, ITEM.title, false), /^<button type="button" class="brief-citation"/, 'the older Brief keeps its button');
});

test('a click on an in-page link with an action runs the action and does not follow the address', () => {
  let listener;
  const root = { addEventListener: (_type, fn) => { listener = fn; } };
  bindActions(root, {});
  let prevented = false;
  const link = { dataset: { action: 'no-such-action' }, matches: selector => selector === 'a[href^="#"]' };
  listener({ target: { closest: () => link }, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  prevented = false;
  const button = { dataset: { action: 'no-such-action' }, matches: () => false };
  listener({ target: { closest: () => button }, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false, 'buttons are left alone');
});
