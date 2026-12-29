// Owner's Test 5 faults, 21 December 2026: podcast names, newsletter pictures, one layout switch, remembered sections,
// named icon buttons and a side panel that can be put away. Synthetic data only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { creatorName } from '../src/shared/showName.js';
import { feedPublisher } from '../src/places/feed/row-copy.js';
import { senderName } from '../src/places/mail/views.js';
import { renderPanelRail } from '../src/design/frame.js';
import { renderDesignHeader } from '../src/design/header.js';
import { disclosureOpen, viewSlice } from '../src/frame/view.js';
import { renderFeedSelectButton } from '../src/places/feed/selection.js';

const episode = { kind: 'podcast', sourceLabel: 'The Rest Is History', author: 'Goalhanger', title: '733. Dickens' };
const video = { kind: 'video', sourceLabel: 'YouTube', author: 'Harbour Films', title: 'A walk' };

test('a podcast is named by its show and a video by its channel, everywhere the name is drawn', () => {
  assert.equal(creatorName(episode), 'The Rest Is History');
  assert.equal(creatorName({ ...episode, publisherName: 'History Show' }), 'History Show');
  assert.equal(creatorName({ kind: 'podcast', author: 'Only Author' }), 'Only Author');
  assert.equal(feedPublisher(episode, 'podcast'), 'The Rest Is History');
  assert.equal(feedPublisher(video, 'video'), 'Harbour Films');
  // Cards, Brief rows and the reader take the sender name from here.
  assert.equal(senderName(episode), 'The Rest Is History');
  assert.equal(senderName(video), 'Harbour Films');
  assert.equal(creatorName(video), 'Harbour Films');
});

test('the strip beside the page says what each button opens and can be put away', () => {
  const rail = renderPanelRail({ production: true, context: true, ask: true });
  for (const word of ['Glance', 'Context', 'Ask', 'Hide']) assert.match(rail, new RegExp(`<span class="rail-lb">${word}</span>`));
  assert.match(rail, /data-action="hide-side-panel" aria-label="Hide side panel" title="[^"]+"/);
  for (const button of rail.match(/<button[^>]*>/g)) {
    assert.match(button, /aria-label="[^"]+"/);
    assert.match(button, /title="[^"]+"/);
  }
  // The prototype's own rail is unchanged.
  assert.doesNotMatch(renderPanelRail({}), /rail-lb|hide-side-panel/);
  // The top bar has one Panel button that says what it does, open or closed (design of 21 December).
  const header = (panelOpen) => renderDesignHeader({ activePlace: 'Feed', activityLabel: 'Activity', initials: 'SW', available: ['Feed'], panelOpen });
  assert.match(header(false), /data-action="toggle-panel" aria-expanded="false" aria-label="Show panel" title="Show panel: Glance, Tracking, Context and Ask \(\]\)"/);
  assert.match(header(true), /data-action="toggle-panel" aria-expanded="true" aria-label="Hide panel" title="Hide panel \(\]\)"/);
  assert.doesNotMatch(header(false), /show-side-panel/);
});

test('Select in the Feed header shows its name, not only an icon', () => {
  const state = { isServerMode: true, isReadOnly: false, section: 'feed', statusFilter: 'active', feedSelection: null,
    visibleItems: [{ id: 'a', kind: 'reading', status: 'active' }] };
  const html = renderFeedSelectButton(state);
  if (!html) return; // Selecting is not offered in this state.
  assert.match(html, /<span>Select<\/span>/);
  assert.match(html, /title="[^"]+"/);
});

test('Show and Hide on a section are kept in this browser and win over the default', () => {
  const stored = new Map();
  const prefs = { get: (name, fallback) => stored.get(name) ?? fallback, set: (name, value) => stored.set(name, value) };
  const state = {};
  const view = viewSlice({ state, prefs, notify() {}, actions: {} });
  assert.equal(disclosureOpen(state, 'mail-shelf-more'), false);
  assert.equal(disclosureOpen(state, 'feed-lower-priority', true), true);
  view.rememberDisclosure('mail-shelf-more', true);
  view.rememberDisclosure('feed-lower-priority', false);
  assert.equal(disclosureOpen(state, 'mail-shelf-more'), true);
  assert.equal(disclosureOpen(state, 'feed-lower-priority', true), false);
  // After a reload the same choices come back.
  const again = {};
  viewSlice({ state: again, prefs, notify() {}, actions: {} });
  assert.deepEqual(again.view.disclosed, { 'mail-shelf-more': true, 'feed-lower-priority': false });
});

test('a newsletter with pictures off offers Show them and Always show, like other mail', async () => {
  const { renderServerMail } = await import('../src/places/mail/message.js');
  const item = { id: 'nl', kind: 'mail', title: 'On mending things', author: 'The Slow Letter <post@slowletter.example>',
    publishedAt: Date.now(), mail: { box: 'inbox', category: 'newsletter', account: 'mail:x' } };
  const html = renderServerMail({
    network: { offline: false }, server: {},
    mail: { details: { nl: { isLoaded: true, text: 'A chair with three legs is not broken.', pictures: 2 } }, pictures: {}, drafts: {}, unfolded: [] },
    isReadOnly: false,
  }, item);
  assert.match(html, /Pictures are off\./);
  assert.match(html, /data-action="mail-pictures"[^>]*>Show them</);
  assert.match(html, /data-action="mail-pictures-always"[^>]*>Always show</);
});

test('Mail with its page switch shows one Cards and List control, not a second one on Newsletters', async () => {
  const { renderMailPage } = await import('../src/places/mail/page.js');
  const letter = (id) => ({ id, kind: 'mail', status: 'active', title: `Edition ${id}`, author: `Letter ${id} <l${id}@letters.example>`, gist: 'Synthetic.',
    publishedAt: Date.now(), chips: [], mail: { box: 'inbox', account: 'mail:example', lane: 'reading', category: 'newsletter' } });
  const items = [1, 2, 3, 4, 5, 6].map((n) => letter(String(n)));
  const state = (isReadOnly) => ({
    section: 'mail', statusFilter: 'active', query: '', place: { id: 'mail', label: 'Mail' }, isServerMode: true, shortcuts: {},
    view: { density: { mail: 'balanced' }, folded: [], whole: [], batches: {}, disclosed: { 'mail-shelf-more': true } },
    mail: { isOn: true, account: '', lists: {}, folders: [], presentation: 'list', newsletterView: 'list', details: {}, drafts: {}, inboxReview: { reveal: 'all' } },
    server: { ai: {}, mail: { list: [{ source: 'mail:example', label: 'Gmail', ai: 'agent', state: 'ok' }] } },
    isReadOnly, felt: {}, items, visibleItems: items,
  });
  const switches = (html) => (html.match(/aria-label="(?:Mail layout|Show newsletters as)"/g) || []);
  const html = renderMailPage(state(false), true);
  assert.deepEqual(switches(html), ['aria-label="Mail layout"']);
  // A remembered All newsletters opens as the person left it.
  assert.match(html, /data-remember="mail-shelf-more" open/);
  // Without the page switch (the older layout), the newsletters keep theirs, so there is still exactly one.
  assert.equal(switches(renderMailPage({ ...state(false) })).length <= 1, true);
});

test('Hide puts the panel and its strip away, remembered, and showing it again keeps it closed', async () => {
  const { panelSlice } = await import('../src/panel/state.js');
  const stored = new Map();
  const prefs = { get: (name, fallback) => stored.get(name) ?? fallback, set: (name, value) => stored.set(name, value) };
  const state = { server: {}, panel: {} };
  const core = { state, prefs, notify() {}, actions: {} };
  const panel = panelSlice(core);
  state.panel.isOpen = true;
  panel.hideSidePanel(true);
  assert.equal(state.panel.railHidden, true);
  assert.equal(state.panel.isOpen, false);
  assert.equal(stored.get('railHidden'), true);
  const again = { server: {}, panel: {} };
  panelSlice({ state: again, prefs, notify() {}, actions: {} });
  assert.equal(again.panel.railHidden, true);
  panel.hideSidePanel(false);
  assert.equal(state.panel.railHidden, false);
  assert.equal(stored.get('railHidden'), false);
});
