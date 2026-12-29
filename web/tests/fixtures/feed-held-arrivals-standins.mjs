/** Stand-in feeds and fake model for the shipped-server held-arrivals browser test. */
import fs from 'node:fs';
import { registerHooks } from 'node:module';

export const FEED_URLS = [
  'https://paper.example/read-a.xml',
  'https://paper.example/read-b.xml',
  'https://paper.example/read-c.xml',
  'https://paper.example/read-late.xml',
  'https://paper.example/listen.xml',
  'https://mastodon.example/@harbour.rss',
];

function readWave() {
  const file = process.env.COUNTERPHASE_WAVE_FILE;
  if (!file) return 2;
  try { return Number(fs.readFileSync(file, 'utf8').trim()) || 1; } catch { return 1; }
}

async function waitForWave2() {
  const deadline = Date.now() + 20_000;
  while (readWave() < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

function makeRss(title, items, generator = '', channelLink = 'https://paper.example/') {
  const rows = items.map(({ id, title: itemTitle, desc, audio, author, link, minutesAgo }) => {
    const pub = new Date(Date.now() - minutesAgo * 60_000).toUTCString();
    return `<item><guid>${id}</guid>${itemTitle ? `<title>${itemTitle}</title>` : ''}<link>${link || `https://paper.example/${id}`}</link><pubDate>${pub}</pubDate>${author ? `<author>${author}</author>` : ''}<description>${desc}</description>${audio ? `<enclosure url="https://paper.example/${id}.mp3" length="1234" type="audio/mpeg"/>` : ''}</item>`;
  }).join('');
  return Buffer.from(`<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>${channelLink}</link><description>${title}</description>${generator ? `<generator>${generator}</generator>` : ''}${rows}</channel></rss>`);
}

function fixtureCredentials() {
  const entries = new Map();
  return {
    availability: async () => ({ available: true, where: 'test store' }),
    has: async (name) => entries.has(name),
    get: async (name) => entries.get(name) ?? null,
    set: async (name, value) => void entries.set(name, value),
    remove: async (name) => void entries.delete(name),
  };
}

async function fixtureFetch(input) {
  const url = String(input);
  const readIdx = [FEED_URLS[0], FEED_URLS[1], FEED_URLS[2]].indexOf(url);
  if (readIdx >= 0) {
    const names = ['Harbour Gazette', 'Coastal Times', 'Quay Journal'];
    const base = Array.from({ length: 3 }, (_, i) => ({
      id: `read-${readIdx}-w1-${i}`,
      title: `${names[readIdx]} report ${i + 1}`,
      desc: `Wave one article ${i + 1} from ${names[readIdx]} with enough text to summarise.`,
      minutesAgo: 60 + readIdx * 10 + i * 5,
    }));
    return { status: 200, url, headers: { 'content-type': 'application/rss+xml' }, body: makeRss(names[readIdx], base) };
  }
  if (url === FEED_URLS[3]) {
    await waitForWave2();
    const extra = Array.from({ length: 4 }, (_, i) => ({
      id: `read-late-${i}`,
      title: `Late harbour report ${i + 1}`,
      desc: `Wave two article ${i + 1} that finished fetching while reading Feed.`,
      minutesAgo: 5 + i,
    }));
    return { status: 200, url, headers: { 'content-type': 'application/rss+xml' }, body: makeRss('Beacon Dispatch', extra) };
  }
  if (url === FEED_URLS[4]) {
    await waitForWave2();
    const episodes = Array.from({ length: 6 }, (_, i) => ({
      id: `pod-w2-${i}`,
      title: `Dockyard audio episode ${i + 1}`,
      desc: `Recorded conversation ${i + 1} about coastal boats and timber repairs.`,
      audio: true,
      minutesAgo: 4 + i,
    }));
    return { status: 200, url, headers: { 'content-type': 'application/rss+xml' }, body: makeRss('Dockyard Radio', episodes) };
  }
  if (url === FEED_URLS[5]) {
    await waitForWave2();
    const posts = Array.from({ length: 5 }, (_, i) => ({
      id: `soc-w2-${i}`,
      title: '',
      link: `https://mastodon.example/@harbour/${1000 + i}`,
      desc: `Mastodon note ${i + 1}: short public update from the harbour watch.`,
      author: '@harbour@mastodon.example',
      minutesAgo: 3 + i,
    }));
    return { status: 200, url, headers: { 'content-type': 'application/rss+xml' }, body: makeRss('Harbour Watch', posts, 'Mastodon v4.2.0', 'https://mastodon.example/@harbour') };
  }
  return { status: 404, url, headers: {}, body: Buffer.alloc(0) };
}

const fixtureModels = async ({ label }) => (label === 'Ollama' ? ['fixture-model'] : null);
const fixtureDetect = async () => ({ clis: [], local: [{ id: 'ollama', label: 'Ollama', models: ['fixture-model'] }] });
const answer = (value) => ({ text: JSON.stringify(value), tokens: [10, 10], model: 'fixture-model' });
async function fixtureAsk({ prompt, schema, systemPrompt }) {
  let input;
  try { input = JSON.parse(prompt); } catch { return answer({}); }
  if (schema?.properties?.sections) return answer({ sections: [] });
  if (schema?.properties?.top) {
    const items = input.items || [];
    return answer({ top: items.slice(0, 3).map(({ n }) => n), more: items.slice(3, 8).map(({ n }) => n) });
  }
  if (Array.isArray(input.items) && systemPrompt?.startsWith('Write summaries for the reader')) {
    return answer({ items: input.items.map(({ n }) => ({ n, overview: 'Synthetic summary for the held-arrivals check.' })) });
  }
  if (Array.isArray(input.items)) {
    return answer({ items: input.items.map(({ n }) => ({ n, importance: 82, why: 'Matches your harbour topics.' })) });
  }
  return answer({});
}

export { fixtureCredentials, fixtureFetch, fixtureAsk, fixtureModels, fixtureDetect };

if (process.env.COUNTERPHASE_HELD_ARRIVALS_STANDINS === '1') {
  const server = new URL('../../server/', import.meta.url);
  const substitutes = new Map([
    ['credentials.mjs', 'fixtureCredentials as createCredentialStore'],
    ['safe-fetch.mjs', 'fixtureFetch as safeFetch'],
    ['ai-detect.mjs', 'fixtureModels as listLocalModels, fixtureDetect as detectAi'],
    ['modules/ai/local-model.mjs', 'fixtureAsk as askLocalModel'],
  ].map(([file, names]) => [new URL(file, server).href, names]));
  registerHooks({
    load(url, context, nextLoad) {
      if (!substitutes.has(url)) return nextLoad(url, context);
      const source = `export * from ${JSON.stringify(`${url}?held-arrivals-original`)}; export { ${substitutes.get(url)} } from ${JSON.stringify(import.meta.url)};`;
      return { format: 'module', shortCircuit: true, source };
    },
  });
}
