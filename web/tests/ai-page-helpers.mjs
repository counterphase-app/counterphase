/** The real server and page with invented articles, and stand-ins for every AI, key store and program. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { dayOf } from '../server/modules/ai/day.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { CLAUDE, CODEX, OLLAMA, OPENAI } from './server-ai-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

const HOUR = 3_600_000;
const TITLES = ['Town opens a new footbridge', 'A quieter way to heat old houses', 'Why the tide tables were wrong', 'Small presses find new readers', 'The orchard that came back'];
const item = (title, index) => `<item><guid>${index}</guid><title>${title}</title><description>${`${title}. People in the town worked on it for a year and say what comes next. `.repeat(8)}</description><pubDate>${new Date(Date.now() - (index + 1) * HOUR).toUTCString()}</pubDate></item>`;

/** @param {{ ai?: object, config?: object, reply?: (name: string, request: any) => any, used?: number, saved?: object, exhausted?: boolean }} [options] */
export async function startAiPage({ config = {}, reply = () => undefined, used = 0.36, port = 0, saved, exhausted = false } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-ai-page-'));
  if (saved) {
    await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'modules', 'ai.json'), JSON.stringify({ format: 'counterphase-ai-1', ...saved }));
  }
  const feed = 'https://harbour.example/feed';
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: CLAUDE, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [{ url: feed, title: 'Harbour News' }], ...config });
  const body = Buffer.from(`<rss version="2.0"><channel><title>Harbour News</title>${TITLES.map(item).join('')}</channel></rss>`);
  const credentials = fakeCredentials();
  const asked = [];
  const ask = (name) => async (request) => {
    asked.push(name);
    const other = await reply(name, request);
    return other || { tokens: [4000, 600], text: JSON.stringify({ items: JSON.parse(request.prompt).items.map(({ n, title }) => ({ n, importance: 60, summary: `In short: ${title.toLowerCase()}.` })) }) };
  };
  const ai = createAiModule({
    askClaude: ask('claude'), askCodex: ask('codex'), askLocal: ask('local'), askCloud: ask('cloud'), credentials, platform: 'darwin', tickMs: 50, quietMs: 0, minBatch: 1, settleMs: 0,
    checkKey: async ({ key }) => { if (key.includes('wrong')) throw Object.assign(new Error('OpenAI did not accept the key. Enter it again in Settings.'), { kind: 'attention' }); },
    readClaude: async () => [{ name: 'session', used, resetsAt: Date.now() + 3 * HOUR }, { name: 'week', used: 0.28, resetsAt: Date.now() + 80 * HOUR }],
    readCodex: async () => [{ name: 'session', used: 0.06, resetsAt: Date.now() + 4 * HOUR }, { name: 'week', used: 0.83, resetsAt: Date.now() + 30 * HOUR }],
    detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'agy', label: 'Antigravity' }], local: [{ id: 'ollama', label: 'Ollama', models: [OLLAMA.model] }] }),
  });
  // Without mail and calendar, so that nothing asks for the real password store.
  const modules = MODULES.filter(({ id }) => !['mail', 'calendar', 'phone'].includes(id)).map((one) => (one.id === 'ai' ? ai : one));
  if (exhausted) modules.unshift({
    id: 'attempt-fixture',
    async start({ store, now }) {
      const at = now();
      store.aiAttempts.reserve({ id: 'attempt-fixture', day: dayOf(at), at, automatic: true, limit: 1 });
      store.aiAttempts.settle('attempt-fixture', { outcome: 'answered' });
      return {};
    },
  });
  const server = await startServer({ dataDir, port, modules, fetchFn: async (url) => ({ status: 200, url: String(url), headers: {}, body }) });
  return {
    server, asked, credentials, dataDir, readConfig: createConfigFile(dataDir).read,
    async close() {
      await server.close();
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
export { CLAUDE, CODEX, OLLAMA, OPENAI };
