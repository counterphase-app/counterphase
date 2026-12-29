// A synthetic world for the Feed and Mail lists: no stated interests, many items, some not sorted yet. Invented data only.
import { startMailPage, aiStandIn, HOUR } from './mail-page-helpers.mjs';
import { png } from './server-reading-helpers.mjs';

const long = 'The ferry timetable changes in spring. The harbour office posts the new times each Monday. ';
/** The first is a channel video with a high score, as after first-run setup. Scores above 70 are a high-priority verdict. */
export const STORIES = [
  { kind: 'video', title: 'Rowing the estuary at dawn', h: 1, url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', author: 'Estuary Rowing Club', sourceLabel: 'Estuary Rowing Club', picture: 'https://pics.example/v0.png', body: 'Rowing the estuary at dawn, with the tide.', score: 95, why: 'A new film from a club you follow.' },
  { kind: 'reading', title: 'The quay bridge reopens on Friday', h: 2, picture: 'https://pics.example/a1.png', body: long.repeat(6), score: 90, why: 'The bridge you cross reopens on Friday.' },
  { kind: 'reading', title: 'New moorings for the winter', h: 3, body: long.repeat(4), score: 85, why: 'Winter moorings change at the quay.' },
  { kind: 'reading', title: 'The lighthouse keeper retires', h: 4, body: long.repeat(4), score: 80, why: 'The harbour loses its keeper.' },
  ...Array.from({ length: 24 }, (_, i) => ({ kind: 'reading', title: `Harbour notes number ${i + 1}`, h: 5 + i, body: long.repeat(3), score: 60 - i, why: 'Harbour news.' })),
  ...Array.from({ length: 7 }, (_, i) => ({ kind: 'reading', title: `Not yet read report ${i + 1}`, h: 30 + i, body: long.repeat(3), unsorted: true })),
];

const letter = (from, subject, ago, text) => ({ from, subject, ago, text });
export const MAILS = [
  letter('Odile Farrow <odile@farrow.example>', 'Friday’s book stall', 1, 'Morning!\n\nBram has a cold and can’t do the stall on Friday. Could you take 13:00 to 16:00?\n\nOdile'),
  ...Array.from({ length: 17 }, (_, i) => letter(`Notice ${i + 1} <notice${i + 1}@board.example>`, `Board notice ${i + 1}`, 2 + i, `Notice ${i + 1} for the members.`)),
  // The oldest letters: mail is sorted newest first, so these come last and are never answered.
  ...Array.from({ length: 13 }, (_, i) => letter(`Later sender ${i + 1} <later${i + 1}@wait.example>`, `Waiting letter ${i + 1}`, 30 + i, 'This letter has not been sorted yet.')),
];

function rankMail({ n, subject }) {
  if (subject === 'Harbour newsletter') return { n, lane: 'reading', category: 'newsletter', rank: 60 };
  if (/stall/.test(subject)) return { n, group: 'reply', ask: 'Say if you can', line: 'Friday, 13:00 to 16:00.', replies: [{ label: 'Thanks for asking.', text: 'Thanks for asking.' }] };
  return { n, group: 'good', line: 'An update.', category: 'notification' };
}

const answer = (payload) => ({ tokens: [20, 20], text: JSON.stringify(payload) });

export async function startListWorld(t, { stories = STORIES, mails = MAILS, modules = [] } = {}) {
  /** No answer until the request is given up. An empty answer would pause the model for Mail too, see `pauseAfter` in limits.mjs. */
  const never = (signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
  function ask({ prompt, signal }) {
    let request;
    try { request = JSON.parse(prompt); } catch { return answer({}); }
    // Both lists are sorted newest first, so the waiting letters and the unsorted stories, all the oldest, come last.
    // A batch of only those never gets an answer: they stay pending. In a mixed batch the model leaves them out: provisional.
    // Either way they wait under "Not sorted yet", and the others in their batch are still sorted.
    if (request.mails) {
      const mails = request.mails.filter(({ subject }) => !/Waiting/.test(subject));
      return mails.length ? answer({ items: mails.map(rankMail) }) : never(signal);
    }
    if (request.items) {
      const known = request.items.flatMap(({ n, title }) => {
        const story = stories.find((one) => one.title === title);
        return story ? [{ n, story }] : [];
      });
      const sorted = known.filter(({ story }) => !story.unsorted);
      if (!sorted.length && known.length) return never(signal);
      // A story's `why` is the model's reason: the Feed top needs one the person can read (feed-decision.js `hasReason`).
      return answer({ items: sorted.map(({ n, story }) => ({ n, importance: story.score, ...(story.why ? { why: story.why } : {}), ...story.labels })) });
    }
    return answer({});
  }
  const seeder = {
    id: 'list-seed',
    async start({ store }) {
      await store.upsertItems('saved:list', stories.map(({ h, score, unsorted, url, why, ...story }, index) => ({
        author: 'Rosa Bell', sourceLabel: 'Harbour Journal', ...story, externalId: `list-${index}`,
        url: url || `https://paper.example/list-${index}`, publishedAt: Date.now() - h * HOUR,
      })));
      return {};
    },
  };
  const server = await startMailPage({
    withOffice: false, draftsOnly: true, home: mails, config: { interests: { status: 'skipped', topics: [] } },
    modules: [aiStandIn(ask), seeder, ...modules],
    fetchFn: async (url) => /pics\.example/.test(url)
      ? { status: 200, url: String(url), headers: { 'content-type': 'image/png' }, body: png(900, 600, [900, 600], [[40, 90, 120], [140, 80, 90], [60, 110, 70]]) }
      : { status: 404, url: String(url), headers: {}, body: Buffer.alloc(0) },
  });
  t.after(() => server.close());
  await server.call('brief/choices', { name: 'Sam Wilder' });
  await server.until(async () => (await server.call('items')).items.find((item) => item.title === mails[0].subject)?.mail?.group);
  await server.until(async () => (await server.call('items')).items.some((item) => item.sortedByAgentAt));
  return server;
}
