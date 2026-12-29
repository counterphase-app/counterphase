/** A server with three weeks of invented reading, so that “Your algorithm” has something to show. */
import { createAiModule } from '../server/modules/ai/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const DAY = 86_400_000;
const NOW = Date.now() - 3_600_000;
const ok = { lastAttemptAt: NOW, lastSuccessAt: NOW, nextAttemptAt: NOW + 1, failures: 0, error: null };
const WORLD = { url: 'https://world.example/feed', title: 'Daily World' };
const WORKSHOP = { url: 'https://workshop.example/feed', title: 'Workshop Weekly' };
const TIMBER = { url: 'https://timber.example/feed', title: 'The Timber Merchants’ and Cabinet Makers’ Quarterly Review of Books' };
export const LONG = 'How a small town by the sea built its own ferry, lost it in a storm, and found it again eleven years later in another harbour';

const SETS = [
  [WORLD, 'Anna Example', 'Science', 'finished', ['harbour'], ['Why the tide tables were wrong', 'The lighthouse that counts birds', LONG, 'A map of every ferry']],
  [WORLD, 'Ben Example', 'Sport', 'dismissed', [], ['Cup final goes to extra time', 'Transfer news of the week', 'A coach explains', 'The long season', 'Two goals in a minute', 'Who plays on Sunday']],
  [WORKSHOP, 'Cleo Example', 'Woodworking', 'finished', ['oak', 'kitchen'], ['An oak worktop in a weekend', 'Oiling oak', 'Drawers that close', 'A kitchen from one tree', 'Scribing to a wall', 'Oak that moves with the weather']],
  [TIMBER, 'Dan Example', 'Woodworking', 'read', ['oak wood', 'sawmill'], ['Oak from the north', 'Inside a small sawmill', 'Drying boards', 'The price of a plank', 'A forest in numbers']],
  [WORKSHOP, 'Eve Example', 'Woodworking', 'passed', ['varnish'], ['Ten varnishes compared', 'Varnish without bubbles', 'Why varnish turns yellow', 'A tin for every wood']],
  [TIMBER, 'Dan Example', 'Woodworking', null, ['oak', 'kitchen'], ['Oak in old kitchens', 'A new saw for oak', 'Choosing a worktop']],
];

/** @param {any} t @param {{ isEmpty?: boolean }} [options] */
export async function openTaste(t, { isEmpty = false } = {}) {
  const all = SETS.flatMap(([feed, author, topic, did, subjects, titles]) => titles.map((title, n) => ({ feed, author, topic, did, subjects, title, n, guid: `${author} ${title}`, at: NOW - (n + 1) * DAY })));
  const ai = createAiModule({ askClaude: async () => { throw Object.assign(new Error('Away'), { kind: 'temporary' }); }, tickMs: 50, settleMs: 0 });
  const app = await openReaders(t, {
    modules: [ai, createLayoutModule(), createRulesModule(), keep], feeds: [WORLD, WORKSHOP, TIMBER], accounts: [],
    async seed(store, doors) {
      for (const feed of [WORLD, WORKSHOP, TIMBER]) {
        // Followed for weeks, not just added: a new source brings in only its last few days.
        store.recordCheck(feed.url, { ...ok, startsAt: 0 });
        await store.recordFetch(feed.url, all.filter((one) => one.feed === feed).map(({ guid, title, author, at }) => ({
          guid, url: `${new URL(feed.url).origin}/${encodeURIComponent(guid)}`, title, author, excerpt: '', body: `${title}. Somebody worked on it for a year and says what comes next. `.repeat(8), publishedAt: at,
        })), ok);
      }
      if (isEmpty) return;
      const items = doors.person.listItems([WORLD, WORKSHOP, TIMBER]);
      const results = {};
      const signals = {};
      const visitFor = (did) => (did === 'finished'
        ? { opened: true, original: false, left: false, focus: true, expanded: true, fullText: true, teaser: false, readRatio: 0.9, seenRatio: 1, endReached: true, playedRatio: 0 }
        : did === 'read'
          ? { opened: true, original: false, left: false, focus: true, expanded: true, fullText: true, teaser: false, readRatio: 0.45, seenRatio: 0.5, endReached: false, playedRatio: 0 }
          : { opened: false, original: false, left: false, focus: false, expanded: false, fullText: false, teaser: false, readRatio: 0, seenRatio: 0, endReached: false, playedRatio: 0 });
      for (const { feed, title, author, topic, did, subjects, at } of all) {
        const { id } = items.find((item) => item.title === title);
        results[id] = { titleHash: 'x', at, state: 'ok', revision: 1, by: 'Claude', score: 55, topic, subjects };
        if (did) signals[id] = { sourceKey: feed.url, source: feed.title, topic, kind: 'reading', creator: author, ...(subjects.length ? { subjects } : {}), did, act: did === 'dismissed' ? 'dismissed' : 'read', value: 1, at: at + 3_600_000, passed: true, visit: visitFor(did) };
      }
      store.saveRecords({ ai_state: { settings: { mode: 'background' }, progress: {} }, ai_results: results, ai_signals: signals });
    },
  });
  const taste = async () => (await app.person('/api/ai/taste')).body.taste;
  return { ...app, taste };
}
