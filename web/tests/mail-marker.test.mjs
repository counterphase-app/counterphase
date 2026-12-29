import test from 'node:test';
import assert from 'node:assert/strict';
import { importantMail } from '../src/places/mail/list.js';
import { followMailMarker } from '../src/places/mail/tabMarker.js';
import { renderMailSorting } from '../src/places/mail/page.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage, HOME, aiStandIn } from './mail-page-helpers.mjs';

const state = { visibleSectionIds: ['mail'], mail: {}, server: { mail: { settings: { tabMarker: true }, list: [{ source: 'a', ai: 'agent' }] } }, items: [] };
test('the tab dot follows only important unread conversation heads', () => {
  const original = 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E';
  let href = original;
  const icon = { getAttribute: () => original, setAttribute: (_, next) => { href = next; } };
  let refresh;
  followMailMarker({ subscribe: fn => { refresh = fn; return () => {}; }, getState: () => state }, { querySelector: () => icon });
  const item = {
    id: 'one', kind: 'mail', status: 'active', read: false, publishedAt: Date.now(),
    mail: { account: 'a', box: 'inbox', conversation: 'c', lane: 'matters', group: 'reply', canFeatureReply: true, sourceQuestion: 'Could you confirm?' },
  };
  const update = (...items) => {
    const unreadImportantMailCount = importantMail({ ...state, items }).filter(mail => !mail.read && !mail.private).length;
    refresh({ ...state, unreadImportantMailCount });
  };
  for (const patch of [{ read: true }, { private: {} }, { lowered: true }, { hiddenBy: 'rule' }, { status: 'done' }, ...[{ isAnswered: true }, { account: 'other' }, { lane: 'held', group: 'rest', canFeatureReply: false }, { lane: undefined, group: undefined, canFeatureReply: false }].map(fields => ({ mail: { ...item.mail, ...fields } }))]) {
    update(item);
    assert.match(href, /circle/);
    update({ ...item, ...patch });
    assert.equal(href, original);
  }
  update(item, { ...item, id: 'two', read: true, publishedAt: item.publishedAt + 1 });
  assert.equal(href, original);
  update({ ...item, mail: { account: 'a', box: 'inbox', group: 'reply', canFeatureReply: true, sourceQuestion: 'Could you confirm?' } });
  assert.match(href, /circle/);
  refresh({ ...state, unreadImportantMailCount: 1, visibleSectionIds: [] });
  assert.equal(href, original);
});

test('only a dispatched batch is described as sorting', () => {
  const render = sorting => renderMailSorting({ ...state, server: { ai: { mailSortingLabel: 'Codex' }, mail: { ...state.server.mail, sorting } } });
  assert.doesNotMatch(render({ usagePause: true, waiting: 18 }), /is sorting|queued|Claude/);
  assert.match(render({ waiting: 18 }), /18 messages queued for Codex/);
  assert.match(render({ activeBatch: { by: 'Codex', count: 6 } }), /Codex is sorting 6 messages/);
  assert.equal(render({ lastBatch: { by: 'Codex', count: 3, at: Date.now() } }), '');
  assert.doesNotMatch(render({ problem: 'Paused', waiting: 8 }), /is sorting|queued/);
});

test('real mail changes the tab icon and switching the setting off restores it', { skip: NO_BROWSER }, async t => {
  const app = await startMailPage({ withOffice: false, home: [HOME[0]] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(app.origin + '/mail', { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  await page.until(() => document.querySelector('link[rel=icon]').href.includes('circle'));
  await app.until(async () => (await app.call('items')).modules.mail.sorting?.lastBatch?.by === 'Claude Code');
  await app.call('mail/settings', { tabMarker: false });
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() => !document.querySelector('link[rel=icon]').href.includes('circle'));
  assert.deepEqual(page.problems, []);
});

test('switching during a Claude request discards its late pause and shows the actual Codex batch', { skip: NO_BROWSER }, async t => {
  const { AiError } = await import('../server/modules/ai/errors.mjs');
  const old = Promise.withResolvers();
  const next = Promise.withResolvers();
  const ai = aiStandIn(async ({ prompt }) => {
    if (!JSON.parse(prompt).mails) return { text: '{"items":[]}' };
    await old.promise;
    throw new AiError('limit', 'Claude is paused.', { until: Date.now() + 3600000 });
  }, {
    readClaude: async () => [], readCodex: async () => [],
    askCodex: async ({ prompt }) => {
      const { mails } = JSON.parse(prompt);
      if (!mails) return { text: '{"items":[]}' };
      await next.promise;
      return { text: JSON.stringify({ items: mails.map(({ n }) => ({ n, group: 'reply', ask: 'Reply', line: 'Reply to the invitation.' })) }) };
    },
  });
  const app = await startMailPage({ modules: [ai], withOffice: false, home: [HOME[0]] });
  t.after(() => { old.resolve(); next.resolve(); return app.close(); });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(app.origin + '/mail', { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  await app.until(async () => (await app.call('items')).modules.mail.sorting?.activeBatch?.by === 'Claude Code');
  await page.until(() => document.querySelector('[data-sorting-line="mail"]')?.textContent.includes('Sorting your inbox'));
  await app.call('ai/choices', { use: 'main', choice: { type: 'cli', cli: 'codex', model: 'default' } });
  old.resolve();
  await app.until(async () => {
    const sorting = (await app.call('items')).modules.mail.sorting;
    return sorting?.activeBatch?.by === 'Codex' && !sorting.problem;
  }, 6000);
  next.resolve();
  await app.until(async () => {
    const sorting = (await app.call('items')).modules.mail.sorting;
    return sorting?.lastBatch?.by === 'Codex' && sorting?.lastBatch?.count === 1;
  }, 6000);
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() => document.querySelector('[data-sorting-line="mail"]')?.textContent.includes('All 1 sorted'));
  assert.deepEqual(page.problems, []);
});
