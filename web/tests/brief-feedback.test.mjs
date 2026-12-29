/** Finding 70: everything the Brief shows can be answered with more or less, through the learning that was there. Invented data only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { countFeedSignals } from '../server/modules/ai/learning-stage.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import { PRESS } from '../src/agent/table.js';
import { BOARD, renderBriefRow, renderMediaTile, renderOpenedRow } from '../src/places/brief/board.js';
import { renderEditionThumbs, subjectOfTopic } from '../src/places/brief/feedback.js';
import { renderSocialPost } from '../src/places/brief/social.js';
import { renderTrendingTopic } from '../src/places/brief/trendingPart.js';
import { SHORTCUT_BY_ID } from '../src/shared/shortcuts.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { openRules } from './server-rules-helpers.mjs';

const ACTIONS = ['brief-more', 'brief-less', 'brief-topic-more', 'brief-topic-less', 'brief-edition-useful', 'brief-edition-not-useful'];
const one = (id, kind, more = {}) => ({ id, kind, status: 'active', title: `Title ${id}`, sourceLabel: 'Quay Courier', author: 'Rosa Bell', publishedAt: Date.now() - 3_600_000, extra: {}, ...more });
const items = [
  one('mail', 'mail', { author: 'Ines Marlow <ines@marlow.example>', sender: 'ines@marlow.example', mail: { box: 'inbox' } }), one('read', 'reading', { subjects: ['Harbour clock'] }),
  one('read2', 'reading', { subjects: ['Harbour clock'] }), one('pod', 'podcast'), one('film', 'video'), one('post', 'social', { extra: { network: 'Mastodon', postText: 'Words' } }), one('event', 'event'),
];
const byId = Object.fromEntries(items.map((item) => [item.id, item]));
const state = { items, felt: { read: 'less' }, isServerMode: true, isReadOnly: false, server: {}, mail: { details: {}, drafts: {} }, podcast: { queue: [] }, feed: {}, shortcuts: {} };
const pressed = (html, action) => new RegExp(`data-action="${action}"[^>]*aria-pressed="(true|false)"`).exec(html)?.[1];

test('each kind of row has the pair and the menu, and only the person may press them', () => {
  const shown = {
    mail: renderBriefRow(state, byId.mail, { waiting: true }), article: renderBriefRow(state, byId.read), openMail: renderOpenedRow(state, byId.mail), openArticle: renderOpenedRow(state, byId.read),
    podcast: renderMediaTile(state, byId.pod, 0), video: renderMediaTile(state, byId.film, 1), post: renderSocialPost(state, byId.post, 1),
  };
  for (const [name, html] of Object.entries(shown)) {
    for (const action of ['brief-more', 'brief-less']) assert.ok(pressed(html, action), `${name}: ${action}`);
    assert.match(html, /data-menu="item"/, `${name}: the menu`);
  }
  assert.deepEqual([pressed(shown.article, 'brief-less'), pressed(shown.article, 'brief-more')], ['true', 'false'], 'the pressed one is filled');
  assert.doesNotMatch(renderBriefRow({ ...state, isReadOnly: true }, byId.read), /brief-less/);

  const topic = { key: 't', label: 'A headline of the AI', why: '', ids: ['read', 'read2'], sources: [byId.read], at: 1 };
  assert.deepEqual(subjectOfTopic(state, topic), { id: 'read', reason: 'subject' });
  assert.equal(pressed(renderTrendingTopic(state, topic, 0), 'brief-topic-less'), 'true');
  const edition = renderEditionThumbs(state, '1:news', [{ ids: ['read', 'event'] }], new Map(items.map((item) => [item.id, item])));
  assert.equal(pressed(edition, 'brief-edition-useful'), 'false');
  assert.match(edition, /&quot;ids&quot;:\[&quot;read&quot;\]/, 'an event has nothing to have less of');
  for (const action of ACTIONS) assert.equal(PRESS[action], 'person', action);
  assert.deepEqual([SHORTCUT_BY_ID.more.defaultKey, SHORTCUT_BY_ID.less.defaultKey], ['+', '-']);
});

test('the learning row counts a thumb as the Feed’s, and never a glance', () => {
  assert.equal(countFeedSignals({ a: { sourceKey: 'x', did: 'glanced', feedback: { wish: 'less', at: 1 } }, b: { sourceKey: 'x', did: 'glanced' } }), 1);
});

test('what is said about the writing is a count, taken back by Undo, and nothing else is kept', async (t) => {
  const app = await openRules(t, { extra: [createBriefModule()] });
  const say = (body) => app.person('/api/brief/edition/feedback', body);
  assert.equal((await say({ add: 'wrong' })).status, 200);
  assert.equal((await say({ add: 'tooLong', remove: 'wrong' })).status, 200);
  for (const bad of [{}, { add: 'constructor' }, { add: 'The words of a paragraph' }]) assert.equal((await say(bad)).status, 400);
  const kept = JSON.parse(await fs.readFile(path.join(app.dataDir, 'modules', 'brief.json'), 'utf8'));
  assert.deepEqual(kept.editionFeedback, { useful: 0, tooLong: 1, wrong: 0 });
});

const token = (value) => `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(value)});`;

async function openWorld(t) {
  const world = spawn(process.execPath, [fileURLToPath(new URL('../../tools/design-world.mjs', import.meta.url)), '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { if (world.exitCode === null) world.kill('SIGTERM'); });
  let text = '';
  const [origin, key] = await new Promise((resolve, reject) => {
    world.once('exit', (code) => reject(new Error(`design world stopped (${code})`)));
    world.stdout.setEncoding('utf8').on('data', (chunk) => {
      text += chunk;
      const found = /^(https?:\S+)[\s\S]*^token (\S+)/m.exec(text);
      if (found) resolve([new URL(found[1]).origin, found[2]]);
    });
  });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, { width: 1440, height: 1000, isDark: true, before: token(key) });
  await page.until(() => document.querySelector('.bd .bl-text .cite') && document.querySelector('[aria-labelledby="part-picks"] .br') && document.querySelector('.bd .mt2'));
  const rules = async () => {
    const answer = await fetch(`${origin}/api/items`, { headers: { Origin: origin, 'X-Counterphase-Token': key } });
    return (await answer.json()).modules.rules;
  };
  return { page, rules };
}

test('a thumb on the page: seen on hover, no row moves, the same choice as in the Feed, and Undo', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { page, rules } = await openWorld(t);
  const row = '[aria-labelledby="part-picks"] .br:not(.is-unsent)';
  const id = await page.run((css) => [...document.querySelectorAll(css)].find((li) => li.getClientRects().length).dataset.id, row);
  const css = `.bd .br[data-id="${id}"]`;
  const look = () => page.run((css) => {
    const li = document.querySelector(css);
    const box = (el) => { const { left, top, width, height } = el.getBoundingClientRect(); return [left, top, width, height].map(Math.round); };
    const thumbs = li.querySelector('.bfb').getBoundingClientRect();
    return { height: li.getBoundingClientRect().height, title: box(li.querySelector('.bl2')), line: box(li.querySelector('.bl3')), opacity: getComputedStyle(li.querySelector('.bfb')).opacity,
      underLine1: thumbs.top >= li.querySelector('.bl1').getBoundingClientRect().bottom, inRow: thumbs.bottom <= li.getBoundingClientRect().bottom };
  }, css);
  const rest = await look();
  assert.deepEqual([rest.height, rest.opacity, rest.underLine1, rest.inRow], [BOARD.row, '0', true, true]);
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rest.title[0] + 20, y: rest.title[1] + 8 });
  await page.until((css) => getComputedStyle(document.querySelector(`${css} .bfb`)).opacity === '1', css);
  assert.deepEqual(await look(), { ...rest, opacity: '1' }, 'nothing but the thumbs changed');
  if (process.env.BRIEF_FEEDBACK_PICTURE) await page.picture(process.env.BRIEF_FEEDBACK_PICTURE);

  // The same call as the Feed's thumbs, so the same rule; the row stays, filled, with one line and Undo.
  await page.click(`${css} [data-action="brief-less"]`);
  await page.until((css) => document.querySelector(`${css} [data-action="brief-less"]`)?.getAttribute('aria-pressed') === 'true', css);
  await page.until(() => /^Noted: less like this/.test(document.querySelector('.toast')?.innerText || ''));
  assert.equal((await rules()).felt[id], 'less');
  assert.equal((await rules()).list.length, 1);
  await page.click('.toast-undo');
  await page.until((css) => document.querySelector(`${css} [data-action="brief-less"]`)?.getAttribute('aria-pressed') === 'false', css);
  assert.deepEqual([(await rules()).felt, (await rules()).list], [{}, []]);

  // The written edition: Not useful, Less about this, on the items that paragraph cites. It is not rewritten or taken away.
  const thumb = '.bd .bl [data-action="brief-edition-not-useful"]';
  const before = await page.run(() => document.querySelector('.bd .bl-text').textContent);
  const cited = await page.run((css) => JSON.parse(document.querySelector(css).dataset.cites)[0].ids, thumb);
  assert.ok(cited.length);
  await page.run((css) => document.querySelector(css).click(), thumb);
  await page.until(() => document.querySelector('.pop [role="menuitem"]'));
  assert.deepEqual((await page.run(() => [...document.querySelectorAll('.pop [role="menuitem"]')].map((el) => el.textContent.trim()))).slice(-2), ['Too long', 'Wrong']);
  await page.run(() => document.querySelector('.pop [role="menuitem"]').click());
  await page.until(() => /^Noted: less about this/.test(document.querySelector('.toast')?.innerText || ''));
  const { felt } = await rules();
  assert.deepEqual(Object.keys(felt).sort(), [...cited].sort());
  assert.ok(Object.values(felt).every((wish) => wish === 'less'));
  assert.equal(await page.run(() => document.querySelector('.bd .bl-text').textContent), before);
  await page.click('.toast-undo');
  await page.until(() => /^Undid/.test(document.querySelector('.toast')?.innerText || ''));
  assert.deepEqual((await rules()).felt, {});
  assert.deepEqual(page.problems, []);
});

test('less on a mail teaches Mail about its sender and leaves the mailbox as it is', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const app = await startMailPage();
  t.after(() => app.close());
  const { accounts } = await app.call('mail/accounts');
  for (const account of accounts) await app.call('choices/account', { account: account.id, ai: 'agent' });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, { width: 1440, height: 900, before: token(app.token) });
  const row = '[aria-labelledby="part-needs"] .br[data-kind="mail"]';
  await page.until((css) => document.querySelector(css), row);
  const id = await page.run((css) => document.querySelector(css).dataset.id, row);
  const mail = async () => { const { status, read, mail: { box } } = (await app.call('items')).items.find((item) => item.id === id); return { status, read, box }; };
  const learnt = async () => JSON.parse(await fs.readFile(path.join(app.dataDir, 'modules', 'mail-learning.json'), 'utf8').catch(() => '{}')).senderFeedback || {};
  const before = await mail();
  for (const wish of ['less', 'more']) {
    await page.run((css) => document.querySelector(css).click(), `.bd .br[data-id="${id}"] [data-action="brief-${wish}"]`);
    await page.until((wish) => (document.querySelector('.toast')?.innerText || '').startsWith(`Noted: ${wish} like this`), wish);
    for (let n = 0; n < 40 && (await learnt())[id]?.wish !== wish; n += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await learnt())[id]?.wish, wish);
    assert.deepEqual(await mail(), before, 'the mailbox is as it was');
    await page.click('.toast-undo');
    for (let n = 0; n < 40 && (await learnt())[id]; n += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await learnt())[id], undefined, 'Undo removes the signal');
  }
  assert.deepEqual(page.problems, []);
});
