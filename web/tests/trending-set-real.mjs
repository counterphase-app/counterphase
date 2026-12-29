/**
 * The groups of trending-set.mjs with a real model, by hand only: `node tests/trending-set-real.mjs claude claude-haiku-5-5 12 out.json`
 * or `node tests/trending-set-real.mjs ollama qwen3.5:4b 4`. The number is how many groups go in one request, and the server
 * sends at most 12. It only sends invented headlines. Claude Code uses the allowance of whoever runs it.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { LOCAL_SERVERS } from '../server/ai-detect.mjs';
import { askClaudeCode } from '../server/modules/ai/claude-code.mjs';
import { askLocalModel } from '../server/modules/ai/local-model.mjs';
import { buildTrendingPrompt, readVerdicts, TRENDING_PROMPT, TRENDING_SCHEMA } from '../server/modules/trending/verdicts.mjs';
import { asGroups, GROUPS, judge } from './trending-set.mjs';

const [, , server, model, size = '12', out] = process.argv;
if (!['claude', 'ollama'].includes(server) || !model) throw new Error('Name claude or ollama, and a model.');
const servers = /** @type {any} */ (Object.fromEntries(Object.entries(LOCAL_SERVERS).map(([name, one]) => [name, { ...one, port: Number(process.env.MODEL_PORT) || one.port }])));
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-trending-set-'));
// Good and bad ones mixed, as counting finds them.
const mixed = [...GROUPS].sort((a, b) => ((a.n * 7) % 25) - ((b.n * 7) % 25));
const answers = [];
const rows = [];
try {
  for (let from = 0; from < mixed.length; from += Number(size)) {
    const part = mixed.slice(from, from + Number(size));
    const groups = asGroups(part);
    const request = { model, systemPrompt: TRENDING_PROMPT, prompt: buildTrendingPrompt(groups), schema: TRENDING_SCHEMA, signal: new AbortController().signal };
    const before = performance.now();
    const { text } = await (server === 'claude' ? askClaudeCode({ ...request, folder: path.join(folder, 'run'), now: Date.now }) : askLocalModel({ ...request, server, servers }));
    console.log(`${part.length} groups, ${TRENDING_PROMPT.length + request.prompt.length} characters, ${Math.round(performance.now() - before)} ms`);
    answers.push({ groups: part.map(({ n }) => n), text });
    rows.push(...judge(part, readVerdicts(text, groups)));
  }
  if (out) await fs.writeFile(out, `${JSON.stringify({ model, answers }, null, 1)}\n`);
  const of = (isGood) => rows.filter((row) => row.isGood === isGood);
  console.log(`${model}: ${of(true).filter(({ isRight }) => isRight).length} of ${of(true).length} subjects right, nothing shown for ${of(false).filter(({ isRight }) => isRight).length} of ${of(false).length} others.`);
  for (const { word, isRight, name, numbers } of rows.sort((a, b) => a.n - b.n)) console.log(`${isRight ? '  ' : '! '}${word}: ${name || 'nothing'} ${numbers.join(' ')}`);
  for (const { text } of answers) if (rows.some(({ isRight }) => !isRight)) console.log(text);
} finally {
  await fs.rm(folder, { recursive: true, force: true });
}
