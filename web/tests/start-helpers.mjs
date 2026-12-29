/** A Counterphase that nobody has started yet, with invented sites and stand-ins for every AI. */
import { createAiModule } from '../server/modules/ai/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { createStartModule } from '../server/modules/start/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import { answerAgent } from '../server/commands/suggest.mjs';
import { createSetupEngine } from '../server/setup-engine.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { rss } from './server-sources-helpers.mjs';

const item = (name, n) => `<guid>${name}${n}</guid><title>${name} number ${n}</title><link>https://site.example/${name}/${n}</link><description>About ${name} ${n}</description><pubDate>${new Date(Date.now() - n * 3_600_000).toUTCString()}</pubDate>`;
const feed = (title) => rss(title, item(title, 1), item(title, 2), item(title, 3));

export const CATALOGUE = {
  format: 'counterphase-feed-catalogue-1', starter: ['gardens'],
  topics: [
    { id: 'gardens', label: 'Gardens', aliases: ['plants'], feeds: [{ title: 'Garden Post', url: 'https://garden.example/feed' }, { title: 'The Hedge', url: 'https://hedge.example/feed' }] },
    { id: 'trains', label: 'Slow travel', aliases: ['trains'], feeds: [{ title: 'The Long Platform', url: 'https://platform.example/feed' }] },
    ...['Baking', 'Books', 'Night sky', 'Old machines', 'Repairs', 'Sound', 'The sea', 'Towns', 'Maps', 'Letters'].map((label) => ({ id: label.toLowerCase().replace(/ /g, '-'), label, aliases: [], feeds: [{ title: `${label} Weekly`, url: `https://${label.toLowerCase().replace(/ /g, '')}.example/feed` }] })),
  ],
};
export const PAGES = {
  'https://garden.example/feed': feed('Garden Post'),
  'https://platform.example/feed': feed('The Long Platform'),
  'https://bridges.example/feed': feed('Bridge Notes'),
  'https://bridges.example/': feed('Bridge Notes'),
};
export const FOUND = { clis: [{ id: 'claude', label: 'Claude Code', version: '2.0.0', isHost: false }, { id: 'codex', label: 'Codex', version: '1.0.0', isHost: false }], local: [{ id: 'ollama', label: 'Ollama', models: ['small:4b'] }] };

export async function openNew(t, { found = FOUND, pages = PAGES, reply = undefined, also = [], tickMs = 20, webOnly = false, ...more } = {}) {
  const asked = [];
  const what = { found };
  const answer = async (request) => {
    asked.push(request);
    return reply ? reply(request) : { text: JSON.stringify({ items: JSON.parse(request.prompt).items.map(({ n }) => ({ n, importance: 60, summary: 'A summary in one line.' })) }) };
  };
  const ai = createAiModule({ askClaude: answer, askCodex: answer, askLocal: answer, credentials: fakeCredentials(), platform: 'darwin', detect: async () => what.found, tickMs, quietMs: 0, minBatch: 1, settleMs: 0, readClaude: async () => [], readCodex: async () => [] });
  const setup = { loadCatalogueFn: async () => CATALOGUE, detect: async () => what.found, platform: /** @type {const} */ ('darwin') };
  const readers = await openReaders(t, { isNew: true, accounts: [], pages, modules: [sources, ai, layout, brief, ...also, createStartModule(setup, { webOnly })], ...more });
  const engine = createSetupEngine({ dataDir: readers.dataDir, ...setup, findFeedFn: async (address) => ({ url: 'https://bridges.example/feed', title: address.includes('long') ? 'A very long name for a small paper about bridges, ferries, tunnels and everything in between '.repeat(2) : 'Bridge Notes' }) });
  return { ...readers, asked, what, /** As the agent's command does it. */ suggest: (request) => answerAgent(engine, request ? JSON.stringify(request) : '') };
}
