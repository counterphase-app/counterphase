// Run explicitly, never in CI: node tests/sorting-selectivity-measure.mjs <web dir> <old|new> <feed|mail> <lean|full> <calm|balanced|more> <outfile> <limit, 0 for all> <empty folder for the CLI>
// <web dir> is this folder, or an export of an older commit to compare with. Each run of BATCH items (20 unless the BATCH
// environment variable says otherwise; the app sends 10 Feed items or 6 mails) is one Claude Code request.
// Sends synthetic items only, through the same Claude Code path the app uses, with Haiku.
import fs from 'node:fs';
import { FEED, MAIL, READER } from './sorting-selectivity-data.mjs';

const [root, version, surface, shape, level, outfile, limitArg] = process.argv.slice(2);
const { askClaudeCode } = await import(`${root}/server/modules/ai/claude-code.mjs`);
const prompt = await import(`${root}/server/modules/ai/prompt.mjs`);
const mailPrompt = await import(`${root}/server/modules/mail/sort-prompt.mjs`);
const BATCH = Number(process.env.BATCH) || 20;
const folder = process.argv[9];
if (!folder) throw new Error('Give an empty folder for the CLI as the last argument.');

// One fixed shuffle, the same for every run.
function shuffled(list) {
  const out = list.map((item, index) => ({ ...item, index }));
  let seed = 7;
  for (let i = out.length - 1; i > 0; i -= 1) {
    seed = (seed * 9301 + 49297) % 233280;
    const j = Math.floor((seed / 233280) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const list = shuffled(surface === 'feed' ? FEED : MAIL).slice(0, Number(limitArg) || undefined);
const results = [];
const requests = [];
for (let start = 0; start < list.length; start += BATCH) {
  const batch = list.slice(start, start + BATCH);
  let systemPrompt;
  let wire;
  if (surface === 'feed') {
    const items = batch.map(({ exp, why, index, ...item }) => {
      if (version === 'old' && item.personSignal?.favourite) {
        // The old code never passed starred favourites.
        const { favourite, ...rest } = item.personSignal;
        return Object.keys(rest).length ? { ...item, personSignal: rest } : (({ personSignal, ...plain }) => plain)(item);
      }
      return item;
    });
    systemPrompt = shape === 'lean' ? prompt.LEAN_SYSTEM_PROMPT : prompt.SYSTEM_PROMPT;
    wire = version === 'old' ? prompt.buildPrompt(items, READER) : prompt.buildPrompt(items, { ...READER, selectivity: level });
  } else {
    const mails = batch.map(({ exp, why, index, hoursAgo, ...mail }) => mail);
    systemPrompt = shape === 'lean' ? mailPrompt.LEAN_SORT_PROMPT : mailPrompt.SORT_PROMPT;
    const now = Date.UTC(2026, 11, 19, 11, 0);
    wire = version === 'old' ? mailPrompt.buildMailPrompt(mails, now) : mailPrompt.buildMailPrompt(mails, now, { selectivity: level });
  }
  const started = Date.now();
  const answer = await askClaudeCode({ model: 'haiku', systemPrompt, prompt: wire, folder, signal: AbortSignal.timeout(300_000), timeoutMs: 300_000 });
  let parsed = null;
  try { parsed = JSON.parse(answer.text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/, '$1')); } catch { /* recorded below */ }
  const byN = new Map((parsed?.items || []).map((entry) => [entry.n, entry]));
  batch.forEach((item, at) => results.push({ index: item.index, exp: item.exp, why: item.why, title: item.title, answer: byN.get(at + 1) || null }));
  requests.push({ items: batch.length, answered: byN.size, ms: Date.now() - started, tokens: answer.tokens || null });
  console.error(`${surface} ${version} ${shape} ${level} batch ${start / BATCH + 1}: ${byN.size}/${batch.length} answered, ${Date.now() - started} ms, tokens ${answer.tokens}`);
}
fs.writeFileSync(outfile, JSON.stringify({ version, surface, shape, level, batch: BATCH, requests, results }, null, 1));
