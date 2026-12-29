/**
 * The sets with a real model, by hand only: `node tests/rules-set-real.mjs claude claude-haiku-5-5 set` or
 * `node tests/rules-set-real.mjs ollama qwen3.5:4b new`. `new` has the items that no prompt was tuned on. It asks as the
 * server does, and only about invented text. Claude Code uses the allowance of whoever runs it. A last word tries only the rules with it.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { LOCAL_SERVERS } from '../server/ai-detect.mjs';
import { askClaudeCode } from '../server/modules/ai/claude-code.mjs';
import { askLocalModel } from '../server/modules/ai/local-model.mjs';
import { createAsking } from '../server/modules/rules/asking.mjs';
import { NEW_SET } from './rules-set-new.mjs';
import { SET, trySet } from './rules-set.mjs';

const [, , server, model, which, only = ''] = process.argv;
const SETS = { set: SET, new: NEW_SET };
if (!['claude', 'ollama', 'lmstudio'].includes(server) || !model || !Object.hasOwn(SETS, which)) throw new Error('Name claude, ollama or lmstudio, a model, and set or new.');
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-rules-set-'));
const signal = new AbortController().signal;
const staysLocal = server !== 'claude';
/** Another port than usual, so that a test can have its own server. */
const servers = /** @type {any} */ (Object.fromEntries(Object.entries(LOCAL_SERVERS).map(([name, one]) => [name, { ...one, port: Number(process.env.MODEL_PORT) || one.port }])));
let calls = 0;
async function askAi(_job, prepare) {
  calls += 1;
  const request = { ...prepare({ staysLocal }), model, signal };
  const { text } = await (staysLocal ? askLocalModel({ ...request, server, servers }) : askClaudeCode({ ...request, folder: path.join(folder, 'run'), now: Date.now }));
  return { text, by: model };
}

const before = performance.now();
const found = await trySet(SETS[which].filter(({ rule }) => rule.includes(only)), createAsking(askAi)).finally(() => fs.rm(folder, { recursive: true, force: true }));
const wrong = found.filter(({ right, is }) => right !== is);
const count = (is) => wrong.filter((one) => one.is === is).length;
console.log(`${model}, ${which}: ${found.length - wrong.length} of ${found.length} items end up where they should, with ${calls} calls in ${Math.round((performance.now() - before) / 1000)} s.`);
console.log(`Moved by mistake: ${count('moved')}. Shown by mistake: ${count('shown')} of ${found.filter(({ right }) => right === 'moved').length} that should move.`);
for (const { rule, title, is, fits, first, why } of wrong) console.log(`- “${title}” (${rule}): ${fits} is right, the first answer was ${first}, and it is ${is}. ${why || ''}`);
