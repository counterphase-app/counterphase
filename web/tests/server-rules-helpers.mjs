/** A store with the AI, layout and rules features, mail in two accounts and feeds. Synthetic data only. */
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import search from '../server/modules/search/index.mjs';
import { mail } from './server-choices-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

export const HARBOUR = { url: 'https://harbour.example/feed', title: 'Harbour Lab', module: 'youtube' };
export const PAPER = { url: 'https://paper.example/feed', title: 'The Paper' };
export const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
export const SMALL = { type: 'local', server: 'ollama', model: 'small:4b' };
export const NOW = Date.now() - 3_600_000;
export const ok = { lastAttemptAt: NOW, lastSuccessAt: NOW, nextAttemptAt: NOW + 1, failures: 0, error: null };

export const video = (n, more = {}) => ({ guid: `v${n}`, url: `https://harbour.example/${n}`, title: `Video ${n}`, author: 'Harbour Lab', excerpt: '', body: `A film about boats, number ${n}.`, kind: 'video', publishedAt: NOW - n * 60_000, ...more });
export const article = (n, more = {}) => ({ guid: `a${n}`, url: `https://paper.example/${n}`, title: `Article ${n}`, author: 'Sam Reed', excerpt: 'Short', body: `A text about gardens, number ${n}.`, publishedAt: NOW - n * 60_000, ...more });
export const letter = (id, more = {}) => mail(id, { publishedAt: NOW, ...more });

/** The first question is about items of one description. The second has the description with each item, or one item alone. */
function jobOf(input) {
  if (input.items?.some(({ description }) => description !== undefined)) return 'sure';
  if (input.description !== undefined) return input.items ? 'judge' : 'sure';
  return input.wish ? 'reason' : input.text !== undefined ? 'rule' : 'read';
}

/**
 * An AI that answers what the tests tell it. `answers` by job: a function of the parsed prompt. Without one it is away.
 * Without `sure` it says the same when it is asked a second time.
 * @param {Record<string, (input: any) => any>} answers
 */
export function standIn(answers) {
  const asked = [];
  const ask = async ({ systemPrompt, prompt }) => {
    const input = JSON.parse(prompt);
    const job = jobOf(input);
    asked.push({ job, input, systemPrompt });
    if (job === 'read') return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, importance: 50, summary: 'A summary.' })) }) };
    if (job === 'sure' && !answers.sure) return { text: JSON.stringify(await again(answers.judge, input)) };
    if (!answers[job]) throw Object.assign(new Error('The AI is away.'), { kind: 'temporary' });
    const answer = await answers[job](input);
    return { text: typeof answer === 'string' ? answer : JSON.stringify(answer) };
  };
  return { ask, asked, of: (job) => asked.filter((one) => one.job === job).map(({ input }) => input) };
}
/** The second answer, in the form for several items or for one. */
async function again(judge, input) {
  const say = async ({ description, ...item }) => {
    const { answer } = (await judge({ description, items: [{ ...item, n: 1 }] })).answers[0];
    return { says: 'the same', open: answer === 'unsure', answer };
  };
  return input.items ? { answers: await Promise.all(input.items.map(async (item) => ({ n: item.n, ...(await say(item)) }))) } : say(input);
}
/** Says for each item what `judge` says about it. */
export const judging = (judge) => ({ description, items }) => ({ answers: items.map((item) => ({ n: item.n, answer: judge(item, description), why: 'Because of the text' })) });

/** @param {any} t @param {{ ai?: ReturnType<typeof standIn>, [name: string]: any }} [options] */
export async function openRules(t, { ai, choice = CLAUDE, dataDir, videos = [1, 2, 3].map((n) => video(n)), articles = [1, 2, 3].map((n) => article(n)), mails = [], open = [], extra = [], ...more } = {}) {
  const modules = [
    createAiModule({ askClaude: ai?.ask || (async () => { throw Object.assign(new Error('Away'), { kind: 'temporary' }); }), askLocal: ai?.ask, tickMs: 20, quietMs: 0, minBatch: 1, settleMs: 0 }),
    createLayoutModule(), createRulesModule({ quietMs: 5, retryMs: 50 }), ...extra, search,
  ];
  const app = await openReaders(t, {
    dataDir, modules, feeds: [HARBOUR, PAPER], ai: ai ? choice : { type: 'none' }, ...more,
    seed: async (store) => {
      if (dataDir) return;
      for (const account of open) await store.choose([['account', `mail:${account.id}`, { ai: 'agent' }]]);
      await store.recordFetch(HARBOUR.url, videos, { ...ok, module: 'youtube' });
      await store.recordFetch(PAPER.url, articles, ok);
      for (const [account, list] of mails) await store.upsertItems(`mail:${account.id}`, list, { complete: true });
    },
  });
  const list = async (ask = app.person) => (await ask('/api/items')).body;
  const items = async () => Object.fromEntries((await list()).items.map((item) => [item.title, item]));
  const call = async (name, body) => {
    const answer = await app.person(`/api/rules/${name}`, body);
    return { status: answer.status, ...answer.body };
  };
  return {
    ...app, list, items, call,
    hidden: async () => (await list()).items.filter((item) => item.hiddenBy).map(({ title }) => title).sort(),
    lowered: async () => (await list()).items.filter((item) => item.lowered).map(({ title }) => title).sort(),
    rules: async () => (await list()).modules.rules,
    /** From a sentence to a rule, as the person does it. */
    async write(text, rest = {}) {
      const { draft, message, status } = await call('draft', { text, ...rest });
      if (status !== 200) throw new Error(message);
      const saved = await call('save', { draft: draft.id });
      return { draft, ...saved };
    },
    /** The AI has had time to start, and then nothing waits any more. */
    async settled() {
      await new Promise((resolve) => setTimeout(resolve, 60));
      await until(async () => (await list()).modules.rules.waiting === 0, 'the answers');
    },
  };
}
