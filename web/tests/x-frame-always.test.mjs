/** X's own view of a post: one press, or always. Everything is invented, and nothing is loaded from X. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createXModule } from '../server/modules/x/index.mjs';
import { renderXSettings } from '../src/places/settings/xSettings.js';
import { followXFrames, readXFrameMessage, X_FRAME_PROBLEM } from '../src/reader/xFrame.js';
import { renderLinkedXPost, renderXPost } from '../src/reader/xPost.js';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const url = 'https://x.com/mara_quay/status/2000000000000000000';
const item = {
  id: 'p1', kind: 'social', title: 'The gate is open.', body: 'The gate is open.', author: 'Mara Quay (@mara_quay)', sourceUrl: url, avatarTone: 'world', publishedAt: Date.now() - 3_600_000,
  extra: { via: 'grok-x', xHandle: 'mara_quay', xKind: 'reply', xContext: { handle: 'odo_pier', summary: 'Is it open?', isExact: true }, xExact: { lang: 'en' } },
};
const view = (ownView, more) => ({ isServerMode: true, items: [item], server: { x: { ownView } }, theme: 'black', selectedId: 'p1', openedId: 'p1', ...more });
const ORIGIN = 'https://platform.twitter.com';
const resize = (height) => ({ 'twttr.embed': { method: 'twttr.private.resize', params: [{ width: 500, height }] } });

test('switched off, one press shows it, or always', () => {
  const card = renderXPost(view(false), item);
  assert.match(card, /data-action="show-x-frame"[^>]*>Show the post here<[\s\S]*data-action="show-x-always"[^>]* title="X will see each post you open from now on\.[^"]*">Always show</);
  assert.match(card, /Is it open\?[\s\S]*The gate is open\./);
  assert.doesNotMatch(card, /<iframe/);
});

test('switched on, an opened post is framed at once and its words are not there twice', () => {
  const card = renderXPost(view(true), item);
  assert.match(card, /<iframe [^>]*id=2000000000000000000&amp;dnt=true&amp;theme=dark" sandbox="allow-scripts allow-same-origin allow-popups" credentialless referrerpolicy="no-referrer"/);
  assert.doesNotMatch(card, /The gate is open\.|Is it open\?|show-x-/);
  assert.match(card, /@mara_quay[\s\S]*Open on X/);
  assert.match(renderXPost(view(true), { ...item, extra: { ...item.extra, xExact: undefined } }), /<iframe/, 'also with Grok’s wording');
  assert.match(renderLinkedXPost(url, { state: 'shown', post: { text: 'Linked.', author: 'Mara', handle: 'mara_quay' } }, { view: view(true) }), /<iframe/);

  for (const [why, markup] of [
    ['no status link', renderXPost(view(true), { ...item, sourceUrl: 'https://x.com/mara_quay' })],
    ['only shown beside the list', renderXPost(view(true, { openedId: null }), item)],
    ['in the flow list', renderXPost(view(true), item, 'flow')],
    ['private', renderXPost(view(true), { ...item, private: true })],
  ]) assert.doesNotMatch(markup, /<iframe/, why);
  for (const [reason, line] of [['gone', 'This post is no longer on X.'], ['failed', 'X’s own view did not load.']]) {
    const fallback = renderXPost(view(true, { xFrameProblem: { id: 'p1', reason } }), item);
    assert.ok(fallback.includes(`${line} This is Counterphase’s copy.`));
    assert.match(fallback, /The gate is open\./);
    assert.doesNotMatch(fallback, /<iframe/);
  }
});

test('only a numeric height from X’s page in that frame counts', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frame = { contentWindow: {}, style: {}, isConnected: true, dataset: { id: 'p1' }, matches: () => true, closest: () => null };
  const on = {};
  const root = { querySelectorAll: () => [frame], addEventListener: (name, run) => { on[name] = run; } };
  frame.dispatchEvent = ({ detail }) => on[X_FRAME_PROBLEM]({ target: frame, detail });
  const failed = [];
  followXFrames({ failXFrame: (...args) => failed.push(args) }, { root, view: root });
  const say = (data, more) => on.message({ origin: ORIGIN, source: frame.contentWindow, data, ...more });

  say(resize(500), { origin: 'https://platform.twitter.com.evil.example' });
  say(resize(500), { source: {} });
  for (const height of ['500', NaN, Infinity, -5, null, {}]) say(resize(height));
  for (const data of [null, 'text', {}, { 'twttr.embed': { method: 'other', params: [{ height: 500 }] } }]) say(data);
  assert.equal(frame.style.height, undefined);
  on.load({ target: frame });
  t.mock.timers.tick(10_000);
  assert.deepEqual(failed, [['p1', 'failed']], 'a page that says nothing');

  for (const [height, shown] of [[412.3, '413px'], [10, '120px'], [90_000, '1400px']]) {
    say(resize(height));
    assert.equal(frame.style.height, shown);
  }
  on.load({ target: frame });
  t.mock.timers.tick(10_000);
  assert.equal(failed.length, 1);
  assert.deepEqual(readXFrameMessage({ origin: ORIGIN, source: frame.contentWindow, data: { 'twttr.embed': { method: 'twttr.private.no_results' } } }, frame), { problem: 'gone' });
});

test('the switch is off at first, stands in Settings and is kept', async (t) => {
  const start = (dataDir) => openReaders(t, { dataDir, accounts: [], modules: [createXModule({ credentials: fakeCredentials() })] });
  const first = await start();
  const { body: before } = await first.person('/api/x/status');
  assert.equal(before.ownView, false);
  assert.match(renderXSettings(before), /id="x-own-view" aria-describedby="x-own-view-note" \/>\s*<span>Show posts in X’s own view</);
  assert.equal((await first.person('/api/x/own-view', { on: 'yes' })).status, 400);
  assert.equal((await first.person('/api/x/own-view', { on: true })).body.ownView, true);
  await first.close();
  const { body: after } = await (await start(first.dataDir)).person('/api/x/status');
  assert.equal(after.ownView, true);
  assert.match(renderXSettings(after), /id="x-own-view"[^>]* checked/);
});
