/** Stand-ins for the outside world, loaded only in the CLI process of the first-use test. */
import { registerHooks } from 'node:module';

export const ARTICLE = 'Island ferry timetable changes';
export const EPISODE = 'How the harbour was built';
export const MAIL = 'Can you confirm the hall booking?';
export const REPLY = 'Friday hall booking moved to 4 pm';
export const PARCEL = 'Your parcel is ready to collect';
export const FEEDS = ['https://paper.example/reading.xml', 'https://paper.example/listening.xml', 'https://paper.example/quiet.xml'];

function fixtureCredentials() {
  const entries = new Map();
  return {
    availability: async () => ({ available: true, where: 'test store' }),
    has: async name => entries.has(name),
    get: async name => entries.get(name) ?? null,
    set: async (name, value) => void entries.set(name, value),
    remove: async name => void entries.delete(name),
  };
}

async function fixtureFetch(input) {
  const url = String(input);
  if (!FEEDS.includes(url)) return { status: 404, url, headers: {}, body: Buffer.alloc(0) };
  const isPodcast = url === FEEDS[1];
  const isQuiet = url === FEEDS[2];
  const titles = isQuiet ? [] : isPodcast ? [EPISODE, 'A night with the ferry crew', 'Restoring the old lifeboat', 'Planning the coastal walks'] : [ARTICLE, 'The coastal boardwalk reopens', 'A new community boat', 'Volunteers mend the sea wall'];
  const reports = [
    'Starting Friday, the last crossing will leave at nine. The early crossing will stop at Little Quay.',
    'Volunteers replaced the handrails and repaired the deck. The coastal path now reopens on Thursday.',
    'The rowing club raised fifteen thousand pounds. The new boat will be launched on Saturday.',
    'Work on the wall will start on Monday. It will protect twenty houses below the hill.',
  ];
  const episodes = [
    'The harbour engineer describes where the first breakwater was built and how the stone arrived by rail.',
    'The ferry crew explain the evening route, where they change shifts and what happens in thick fog.',
    'Volunteers repair the wooden boat in their workshop. A local museum will display it next autumn.',
    'A guide maps the shoreline paths and discusses which stretches are open during the spring nesting season.',
  ];
  const published = Date.now();
  const rows = titles.map((title, i) => `<item><title>${title}</title><link>https://paper.example/${isPodcast ? 'episode' : 'article'}/${i}</link><pubDate>${new Date(published - i * 60_000).toUTCString()}</pubDate>
<description>${title}. ${(isPodcast ? episodes : reports)[i]}</description>
${isPodcast ? `<enclosure url="https://paper.example/episode-${i}.mp3" length="1234" type="audio/mpeg"/>` : ''}</item>`);
  const body = Buffer.from(`<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture ${isQuiet ? 'quiet' : isPodcast ? 'podcast' : 'news'}</title><link>https://paper.example/</link><description>New reports from the harbour.</description>${rows.join('')}</channel></rss>`);
  return { status: 200, url, headers: { 'content-type': 'application/rss+xml' }, body };
}

const fixtureModels = async ({ label }) => label === 'Ollama' ? ['fixture-model'] : null;
const fixtureDetect = async () => ({ clis: [], local: [{ id: 'ollama', label: 'Ollama', models: ['fixture-model'] }] });
const answer = value => ({ text: JSON.stringify(value), tokens: [10, 10], model: 'fixture-model' });
async function fixtureAsk({ prompt, schema, systemPrompt }) {
  let input;
  try { input = JSON.parse(prompt); } catch { return answer({}); }
  if (input.mails) return answer({ items: input.mails.map(({ n, subject }) => subject.includes('hall booking')
    ? { n, group: 'reply', lane: 'matters', rank: 92, ask: 'Confirm today', line: 'Please confirm the hall booking before Friday.' }
    : { n, group: 'rest', lane: 'rest', rank: 12, line: 'The parcel is ready to collect.' }) });
  if (schema?.properties?.sections) {
    const sections = new Map();
    for (const { n, section, text } of input.items || []) {
      if (sections.has(section)) continue;
      const action = ({ mail: 'reply', news: 'explain', media: 'later' })[section] || 'none';
      const line = String(text || '').split(/(?<=[.!?])\s/)[0].slice(0, 350);
      sections.set(section, { section, text: line, items: [n], action, target: action === 'none' ? 0 : n });
    }
    return answer({ sections: [...sections.values()] });
  }
  if (schema?.properties?.top) {
    const items = input.items || [];
    return answer({ top: items.filter(({ title }) => [ARTICLE, EPISODE, MAIL].includes(title)).map(({ n }) => n),
      more: items.filter(({ title }) => ![ARTICLE, EPISODE, MAIL].includes(title)).slice(0, 5).map(({ n }) => n) });
  }
  if (Array.isArray(input.items) && systemPrompt.startsWith('Write summaries for the reader')) {
    return answer({ items: input.items.map(({ n }) => ({ n, overview: 'The island harbour team published the revised plan on Monday.' })) });
  }
  if (Array.isArray(input.items)) return answer({ items: input.items.map(({ n }) => ({ n, importance: 86, why: 'The revised harbour plan takes effect on Friday.' })) });
  return answer({});
}

export { fixtureCredentials, fixtureFetch, fixtureAsk, fixtureModels, fixtureDetect };

if (process.env.COUNTERPHASE_FIRST_USE_STANDINS === '1') {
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
      const source = `export * from ${JSON.stringify(url + '?first-use-original')}; export { ${substitutes.get(url)} } from ${JSON.stringify(import.meta.url)};`;
      return { format: 'module', shortCircuit: true, source };
    },
  });
}
