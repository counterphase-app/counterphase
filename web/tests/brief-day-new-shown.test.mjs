/** Your day fills as sorting finishes. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createServerAdapter, SERVER_API } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';
import { renderBrief } from '../src/places/brief/views.js';

const NOW = Date.now();
const SLOT = new Date(NOW).setHours(new Date(NOW).getHours() < 7 ? -6 : 7, 0, 0, 0);
// Each story has its own source: Worth opening has one row for each.
const item = (id, title, sourceLabel) => ({
  id, kind: 'reading', sourceLabel, author: 'A', avatarInitials: 'HJ', avatarTone: 'teal', title, gist: 'A short text.',
  body: 'A short text.', timestampLabel: 'now', publishedAt: NOW - 3_600_000, priority: 'normal', status: 'active', saved: false, pinned: false,
  read: false, userNote: '', chips: [],
});

test('Your day adds newly lifted stories after the rows already shown', async () => {
  const server = {
    revision: 1,
    items: [item('i0', 'The quay lights are on', 'Harbour Journal'), item('i1', 'Ferry times for winter', 'Ferry Notices')],
    ai: { state: 'ready', mode: 'background', label: 'AI', message: '', frontPage: { id: 'one', preparing: false, top: ['i0', 'i1'], more: [], newCount: 0, hasSorted: false } },
    brief: { edition: { state: 'ready', slot: SLOT, at: NOW - 600_000, slots: [SLOT], paragraphs: [{ section: 'news', ids: ['i0'], text: 'The quay lights are on.' }], history: [] } },
  };
  const requests = [];
  const fetchFn = async (pathname) => {
    requests.push(pathname);
    return new Response(JSON.stringify(pathname === SERVER_API.items
      ? { format: 'counterphase-server-snapshot-1', revision: `r${server.revision}`, atAGlance: '', modules: { ai: server.ai, brief: server.brief }, items: server.items }
      : { ok: true, id: server.ai.frontPage.id }));
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  store.showWrittenEditionSlot?.('day');
  const day = () => renderBrief({ ...store.getState(), writtenEditionSlot: 'day' }, true);

  // Since a19f10c0, Worth opening places stories already cited in the lead (i0) after uncited top stories (i1, i9).
  const shown = html => [...html.matchAll(/data-key="br-(i\d+)"/g)].map(([, id]) => id);
  assert.deepEqual(shown(day()), ['i1', 'i0']);

  server.items.push({ ...item('i9', 'The footbridge reopens on Saturday', 'Town Works'), priority: 'lifted' });
  server.ai = { ...server.ai, frontPage: { ...server.ai.frontPage, newCount: 1 } };
  server.revision += 1;
  await store.syncServer();

  const html = day();
  assert.deepEqual(shown(html), ['i1', 'i9', 'i0']);
  assert.match(html, /The footbridge reopens on Saturday/);
  assert.doesNotMatch(html, /id="(?:next-page|part-fresh)"/);
  assert.equal(requests.includes('/api/ai/front-page'), false);
});
