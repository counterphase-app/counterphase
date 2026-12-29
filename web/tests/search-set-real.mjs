/**
 * The questions of search-set.mjs with a real model, by hand only: `node tests/search-set-real.mjs claude claude-haiku-5-5 batch out.json`
 * or `node tests/search-set-real.mjs ollama qwen3.5:4b each out.json`. `each` asks as the server does, one question at a
 * time. `batch` asks many at once with the same prompts, which takes few calls but says nothing about the time. The answers
 * are written to the file, for search-answers.json. It only sends invented text. Claude Code uses the allowance of whoever runs it.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { askClaudeCode } from '../server/modules/ai/claude-code.mjs';
import { LOCAL_SERVERS } from '../server/ai-detect.mjs';
import { askLocalModel } from '../server/modules/ai/local-model.mjs';
import { buildRankPrompt, buildWidenPrompt, RANK_PROMPT, RANK_SCHEMA, readPicks, readWidened, WIDEN_PROMPT, WIDEN_SCHEMA } from '../server/modules/search/prompts.mjs';
import { byTitle, replay, trySearch } from './search-try.mjs';
import { openWorld, T0 } from './server-search-helpers.mjs';

/** `SET=fresh` takes search-set-fresh.mjs instead. */
const { QUESTIONS, THINGS } = await import(process.env.SET === 'fresh' ? './search-set-fresh.mjs' : './search-set.mjs');
const [, , server, model, how, out, first = '0', last = String(QUESTIONS.length), was] = process.argv;
if (!['claude', 'ollama'].includes(server) || !model || !['each', 'batch'].includes(how)) throw new Error('Name claude or ollama, a model, and each or batch.');
const WIDEN_AT_ONCE = 22;
const RANK_AT_ONCE = 12;
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-search-set-'));
const signal = new AbortController().signal;
/** Another port than usual, so that a test can have its own server. */
const servers = /** @type {any} */ (Object.fromEntries(Object.entries(LOCAL_SERVERS).map(([name, one]) => [name, { ...one, port: Number(process.env.MODEL_PORT) || one.port }])));
const times = [];
async function ask({ systemPrompt, prompt, schema }) {
  const before = performance.now();
  const request = { model, systemPrompt, prompt, schema, signal };
  const { text } = await (server === 'claude' ? askClaudeCode({ ...request, folder: path.join(folder, 'run'), now: Date.now }) : askLocalModel({ ...request, server, servers }));
  times.push(performance.now() - before);
  return { text };
}
const cleanUps = [];
const questions = QUESTIONS.slice(Number(first), Number(last));
/** What the AI said, by question. */
const said = was ? JSON.parse(await fs.readFile(was, 'utf8')) : { model, words: {}, picks: {} };
const inParts = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, n) => list.slice(n * size, (n + 1) * size));

try {
  if (how === 'batch') {
    for (const part of inParts(questions, WIDEN_AT_ONCE)) {
      const { text } = await ask({ systemPrompt: WIDEN_PROMPT, schema: WIDEN_SCHEMA, prompt: buildWidenPrompt(part.map(({ question }) => question), T0) });
      readWidened(text, part.length).forEach((one, n) => (said.words[part[n].question] = one));
    }
  }
  /** A first run collects the matches that the second question is about, and the answers then go through the server itself. */
  const waiting = new Map();
  const sent = new Map();
  const askAi = async (request) => {
    const asked = JSON.parse(request.prompt).questions[0];
    const isWiden = request.systemPrompt === WIDEN_PROMPT;
    const question = isWiden ? asked.text : asked.question;
    if (!isWiden) sent.set(question, asked.matches.map(({ title }) => title));
    const known = isWiden ? said.words[question] : said.picks[question];
    if (known) return replay(said)(request);
    if (how === 'batch') {
      waiting.set(question, asked);
      return { text: '{"items":[]}' };
    }
    const { text } = await ask(request);
    if (isWiden) [said.words[question]] = readWidened(text);
    else said.picks[question] = byTitle(JSON.parse(/\{[\s\S]*\}/.exec(text)[0]).items?.[0]?.picks || [], asked.matches);
    return { text };
  };
  const world = await openWorld({ after: (work) => cleanUps.push(work) }, { things: THINGS, askAi });
  if (how === 'batch') {
    for (const { question } of questions) await world.help(question);
    for (const part of inParts([...waiting], RANK_AT_ONCE)) {
      const { text } = await ask({ systemPrompt: RANK_PROMPT, schema: RANK_SCHEMA, prompt: JSON.stringify({ today: JSON.parse(buildRankPrompt([], T0)).today, questions: part.map(([, one], n) => ({ ...one, n: n + 1 })) }) });
      const { items = [] } = JSON.parse(/\{[\s\S]*\}/.exec(text)[0]);
      part.forEach(([question, { matches }], n) => (said.picks[question] = byTitle(items.find((one) => one.n === n + 1)?.picks || [], matches)));
    }
  }
  const fresh = how === 'batch' ? await openWorld({ after: (work) => cleanUps.push(work) }, { things: THINGS, askAi }) : world;
  const result = await trySearch(questions, async (question) => {
    const { state, message, results } = await fresh.help(question);
    if (state !== 'done') console.log(`${question}: ${state} ${message || ''}`);
    return results;
  });
  if (out) await fs.writeFile(out, `${JSON.stringify(said, null, 1)}\n`);
  times.sort((a, b) => a - b);
  console.log(`${model}, ${how}: first ${result.first}, in the first three ${result.three}, anywhere ${result.ten} of ${questions.length}. ${times.length} calls, typical ${Math.round(times[Math.floor(times.length / 2)])} ms, slowest ${Math.round(times.at(-1))} ms. A whole answer: typical ${Math.round(result.typical)} ms, slowest ${Math.round(result.slowest)} ms.`);
  for (const { question, title, place, kind } of result.rows) if (place !== 1) console.log(`- ${place || 'not found'}: “${question}” is “${title}” (${kind}), ${sent.get(question)?.includes(title) ? 'sent' : 'not sent'}. ${said.words[question].words.join(' ')}`);
} finally {
  for (const work of cleanUps.reverse()) await work();
  await fs.rm(folder, { recursive: true, force: true });
}
