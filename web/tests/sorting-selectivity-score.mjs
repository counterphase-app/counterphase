// node tests/sorting-selectivity-score.mjs <outfiles of sorting-selectivity-measure.mjs>
// Tiers as on the server: Feed Lower priority and top mark by the choice (old: 25 or less, 70), Mail upper lanes matters, recent, reading.
// A new Feed run is scored twice: as answered, and after the person floor that the server applies (decide.mjs).
import fs from 'node:fs';
import { feedPersonCueOf, withFeedPersonFloor } from '../server/modules/ai/decide.mjs';
import { FEED } from './sorting-selectivity-data.mjs';
const cueOf = new Map(FEED.map((item) => [item.title, feedPersonCueOf(item)]));
const LOW_BELOW = { calm: 50, balanced: 40, more: 30 };
const LIFT = { calm: 80, balanced: 70, more: 60 };
const rows = [];
const speed = [];
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const runs = process.argv.slice(2).flatMap((file) => {
  const run = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (run.version !== 'new' || run.surface !== 'feed') return [run];
  const floored = run.results.map((r) => (r.answer ? { ...r, answer: { ...r.answer, importance: withFeedPersonFloor(r.answer.importance, cueOf.get(r.title)) } } : r));
  return [run, { ...run, shape: `${run.shape} + floor`, results: floored, requests: [] }];
});
for (const { version, surface, shape, level, results, requests = [], batch } of runs) {
  if (requests.length) speed.push({ run: `${surface} ${version} ${shape} ${version === 'old' ? '-' : level}`, batch, n: requests.length, seconds: median(requests.map(({ ms }) => ms / 1000)), output: median(requests.filter(({ tokens }) => tokens).map(({ tokens }) => tokens[1])), input: median(requests.filter(({ tokens }) => tokens).map(({ tokens }) => tokens[0])) });
  const tierOf = ({ answer }) => {
    if (!answer) return 'missing';
    if (surface === 'mail') return answer.lane === 'matters' ? 'top' : ['recent', 'reading'].includes(answer.lane) ? 'mid' : 'low';
    const score = answer.importance;
    if (version === 'old') return score <= 25 ? 'low' : score >= 70 ? 'top' : 'mid';
    return score < LOW_BELOW[level] ? 'low' : score >= LIFT[level] ? 'top' : 'mid';
  };
  const count = { top: 0, mid: 0, low: 0, missing: 0 };
  let lowShown = 0; let earnedLowered = 0; let worst = 0; let borderShown = 0; const lowered = []; const leaked = [];
  for (const r of results) {
    const tier = tierOf(r);
    count[tier] += 1;
    const shown = tier === 'top' || tier === 'mid';
    if (r.exp === 'low' && shown) { lowShown += 1; leaked.push(r.title); }
    if (r.exp === 'earned' && tier === 'low') {
      earnedLowered += 1; lowered.push(`${r.why}: ${r.title}`);
      if (surface === 'mail' ? ['action', 'friend'].includes(r.why) : r.why === 'friend') worst += 1;
    }
    if (r.exp === 'border' && shown) borderShown += 1;
  }
  const n = results.length;
  rows.push({ run: `${surface} ${version} ${shape} ${version === 'old' ? '-' : level}`, n, ...count, lowShown, earnedLowered, worst, borderShown, lowered, leaked });
}
console.log('| Run | Items | Top | Middle | Low | Missing | Expected-low shown | Earned lowered | Of which reply/family | Borderline shown |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.run} | ${r.n} | ${r.top} | ${r.mid} | ${r.low} | ${r.missing} | ${r.lowShown} | ${r.earnedLowered} | ${r.worst} | ${r.borderShown} |`);
if (speed.length) {
  console.log('\n| Run | Items a request | Requests | Median seconds | Median output tokens | Median input tokens |');
  console.log('|---|---|---|---|---|---|');
  for (const r of speed) console.log(`| ${r.run} | ${r.batch} | ${r.n} | ${r.seconds?.toFixed(1)} | ${r.output ?? '-'} | ${r.input ?? '-'} |`);
}
if (process.env.DETAIL) for (const r of rows) console.log(`\n${r.run}\n  lowered: ${r.lowered.join(' | ')}\n  leaked: ${r.leaked.join(' | ')}`);
