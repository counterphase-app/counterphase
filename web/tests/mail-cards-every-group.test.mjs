/** Test 7, B1: Mail's Cards and List switch changes every group, not only the first one. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { visibleMail } from '../src/places/mail/list.js';
import { renderMailPage } from '../src/places/mail/page.js';

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 15, 12, 0).getTime();
const HOME = { id: 'home', source: 'mail:home', label: 'Home', ai: 'agent', aiAnswered: true, state: 'ok' };

const item = (id, { group, category, worthReading, at = NOW - HOUR, author = 'Ines <ines@marsh.example>' } = {}) => ({
  id, kind: 'mail', title: `Letter ${id}`, author, authorHandle: '', sourceLabel: 'Home', avatarInitials: 'I', avatarTone: 'teal',
  gist: 'First words', body: 'First words', status: 'active', publishedAt: at, chips: [],
  mail: { account: HOME.source, box: 'inbox', conversation: id, count: 1, ...(group && { group }), ...(category && { category }), ...(worthReading !== undefined && { worthReading }) },
});

const ITEMS = [
  item('update', { at: NOW - 2 * HOUR, group: 'good' }),
  item('update-two', { at: NOW - 3 * HOUR, group: 'good' }),
  item('reading', { at: NOW - 2 * HOUR, group: 'news', category: 'newsletter', worthReading: true, author: 'Slow Letter <post@slow.example>' }),
  item('new', { at: NOW - HOUR }),
  item('promo', { at: NOW - 4 * HOUR, group: 'news', category: 'promotion', author: 'Shop <offers@shop.example>' }),
  item('receipt', { at: NOW - 5 * HOUR, group: 'rest', category: 'receipt', author: 'Billing <bill@shop.example>' }),
];

const page = (presentation) => {
  const view = {
    section: 'mail', statusFilter: 'active', query: '', items: ITEMS, place: { id: 'mail' }, isServerMode: true, felt: {},
    view: { density: { mail: 'more' }, folded: ['open:mail:held-promotion', 'open:mail:held-receipt'], whole: [], batches: {}, disclosed: { 'mail-lower-priority': true } },
    server: { mail: { list: [HOME] } },
    mail: { isOn: true, account: '', lists: {}, details: {}, drafts: {}, folder: null, ...(presentation && { presentation }) },
  };
  return renderMailPage({ ...view, visibleItems: visibleMail(view, NOW) });
};
const articleOf = (html, id) => html.match(new RegExp(`<article class="([^"]*)"[^>]*data-id="${id}"`))?.[1] || '';

test('Cards draws every row of every group as a card, and List draws them as rows', (t) => {
  // The page groups by age from today, so today is the day the mail above was written for.
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const cards = page('cards');
  const list = page('list');
  for (const id of ['update', 'update-two', 'reading', 'new', 'promo', 'receipt']) {
    assert.ok(articleOf(list, id), `${id} is in the list`);
    // A newsletter keeps its sheet in Cards, which is its card (design of 21 December).
    assert.match(articleOf(cards, id), /\bis-card\b|\bis-newsletter-sheet\b/, `${id} is a card in Cards`);
    assert.doesNotMatch(articleOf(cards, id), /\bis-compact\b/, `${id} is not a row in Cards`);
    assert.match(articleOf(list, id), /\bis-compact\b/, `${id} is a row in List`);
    assert.doesNotMatch(articleOf(list, id), /\bis-card\b/, `${id} is not a card in List`);
  }
  // A plain card is not lifted and has no quick replies: those stay for the first three mails that need a reply.
  assert.doesNotMatch(cards, /is-lifted|mail-card-replies/);
  // Mail opens in List when nothing was chosen.
  assert.equal(page(''), list);
});
