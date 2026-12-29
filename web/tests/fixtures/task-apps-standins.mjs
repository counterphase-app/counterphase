/** Stand-ins for the shipped-server Task Apps browser test (loopback Todoist + synthetic feed + fake local model). */
import { registerHooks } from 'node:module';

export const FEED_URL = 'https://paper.example/harbour.xml';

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

async function fixtureFetch(input, options = {}) {
  const urlStr = String(input);
  if (urlStr === FEED_URL) {
    const pub = new Date().toUTCString();
    const body = Buffer.from(`<?xml version="1.0"?><rss version="2.0"><channel><title>Harbour Gazette</title><link>https://paper.example/</link><description>Harbour news</description><item><guid>art-1</guid><title>Harbour ferry summer timetable</title><link>https://paper.example/ferry-timetable</link><pubDate>${pub}</pubDate><description>The summer ferry timetable starts on Monday with an extra evening boat.</description></item></channel></rss>`);
    return { status: 200, url: urlStr, headers: { 'content-type': 'application/rss+xml' }, body };
  }
  const todoistPort = Number(process.env.COUNTERPHASE_TODOIST_PORT || 0);
  if (todoistPort && urlStr.startsWith('https://api.todoist.com/')) {
    const { safeFetch, requestOnce } = await import('../../server/safe-fetch.mjs?task-apps-original');
    const parsed = new URL(urlStr);
    const rewritten = `http://api.todoist.example:${todoistPort}${parsed.pathname}${parsed.search}`;
    return safeFetch(rewritten, {
      ...options,
      httpsOnly: false,
      transport: (target, transportOpts) => requestOnce(target, {
        ...transportOpts,
        lookup: (_host, opts, cb) => {
          if (opts?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
          else cb(null, '127.0.0.1', 4);
        },
        isAllowedAddress: () => true,
      }),
    });
  }
  return { status: 404, url: urlStr, headers: {}, body: Buffer.alloc(0) };
}

const fixtureModels = async ({ label }) => (label === 'Ollama' ? ['fixture-model'] : null);
const fixtureDetect = async () => ({ clis: [], local: [{ id: 'ollama', label: 'Ollama', models: ['fixture-model'] }] });
const answer = (value) => ({ text: JSON.stringify(value), tokens: [10, 10], model: 'fixture-model' });
async function fixtureAsk({ prompt, schema, systemPrompt }) {
  let input;
  try { input = JSON.parse(prompt); } catch { return answer({}); }
  if (input.mails) {
    return answer({ items: input.mails.map(({ n }) => ({ n, group: 'reply', lane: 'matters', rank: 90, ask: 'Reply today', line: 'Confirm slipway slot.', kind: 'none' })) });
  }
  if (schema?.properties?.sections) return answer({ sections: [] });
  if (schema?.properties?.top) {
    const items = input.items || [];
    return answer({ top: items.slice(0, 3).map(({ n }) => n), more: items.slice(3, 6).map(({ n }) => n) });
  }
  if (Array.isArray(input.items) && systemPrompt?.startsWith('Write summaries for the reader')) {
    return answer({ items: input.items.map(({ n }) => ({ n, overview: 'Summer timetable summary.' })) });
  }
  if (Array.isArray(input.items)) {
    return answer({ items: input.items.map(({ n }) => ({ n, importance: 85, why: 'Harbour update.' })) });
  }
  return answer({});
}

export { fixtureCredentials, fixtureFetch, fixtureAsk, fixtureModels, fixtureDetect };

if (process.env.COUNTERPHASE_TASK_APPS_STANDINS === '1') {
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
      const source = `export * from ${JSON.stringify(`${url}?task-apps-original`)}; export { ${substitutes.get(url)} } from ${JSON.stringify(import.meta.url)};`;
      return { format: 'module', shortCircuit: true, source };
    },
  });
}
