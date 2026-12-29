/**
 * What the server costs on the invented profile: at rest, with a page that polls, and in a day of use.
 *   node web/tests/perf/server-measure.mjs <folder> [seconds for each phase] [file for processor profiles]
 */
import fs from 'node:fs/promises';

import { startProfile, wait } from './session.mjs';

const [folder, seconds = '60', profiles] = process.argv.slice(2);
const server = await startProfile(folder);
const out = { startMs: server.startMs, start: server.start, phases: [], requests: [] };

/** The share of one processor core, and the memory after. */
async function phase(name, during = () => wait(Number(seconds) * 1000)) {
  const before = await server.ask('cpu');
  const at = performance.now();
  if (profiles) await server.ask('prof', true);
  await during();
  const taken = performance.now() - at;
  if (profiles) await fs.writeFile(`${profiles}-${name.replace(/\W+/g, '-')}.cpuprofile`, JSON.stringify(await server.ask('prof', false)));
  const after = await server.ask('cpu');
  const memory = await server.ask('memory');
  const row = { name, core: `${Math.round((after.ms - before.ms) / taken * 1000) / 10}%`, cpuMs: after.ms - before.ms, asked: after.asked - before.asked, ...memory };
  out.phases.push(row);
  console.log(JSON.stringify(row));
}

/** Asks as the page does (main.js `poll`): only what changed, every 2 to 4 seconds while something works. */
function page() {
  const known = { revision: '', items: '', modules: '', answers: 0, unchanged: 0, bytes: 0, ms: [] };
  let on = true;
  const done = (async () => {
    while (on) {
      const path = known.items ? `/api/items?itemsRevision=${known.items}&delta=1&modulesRevision=${known.modules}` : '/api/items';
      const answer = await server.call(path, undefined, known.revision ? { 'X-Counterphase-Revision': known.revision } : {});
      known.answers += 1;
      known.ms.push(answer.ms);
      known.bytes += answer.bytes;
      if (answer.body.unchanged) known.unchanged += 1;
      else Object.assign(known, { revision: answer.body.revision, items: answer.body.itemsRevision, modules: answer.body.modulesRevision });
      const busy = answer.body.refreshing || answer.body.modules?.ai?.working;
      await wait(busy ? 2000 : 4000);
    }
  })();
  return { known, stop: async () => { on = false; await done; const ms = known.ms.sort((a, b) => a - b); return { answers: known.answers, unchanged: known.unchanged, kB: Math.round(known.bytes / 1000), median: ms[ms.length >> 1], worst: ms.at(-1) }; } };
}

await phase('first minute, no page');
await phase('at rest, no page');
const reader = page();
await phase('page open, nothing new');
await server.ask('live', 5000);
await phase('page open, something new every 5 s');
await server.ask('live', 0);
console.log('page', JSON.stringify(await reader.stop()));
await phase('at rest after');
out.afterGc = await server.ask('gc');
console.log('after collection', JSON.stringify(out.afterGc));

const { body: { items } } = await server.call('/api/items');
const mail = items.find(({ kind }) => kind === 'mail').id;
const article = items.find(({ kind, hasPicture }) => kind === 'reading' && hasPicture).id;
for (const path of ['/api/items', `/api/item/body?id=${mail}`, `/api/mail/message?id=${mail}`, `/api/reading/picture?id=${article}&size=small`, `/api/reading/picture?id=${article}&size=large`, `/api/reading/article?id=${article}`, '/api/items/body-matches?q=harbour', '/api/search?q=harbour%20library', '/api/ask', '/api/keep']) {
  const [first, second] = [await server.call(path), await server.call(path)];
  const row = { path: path.replace(/id=[^&]+/, 'id='), status: first.status, first: first.ms, again: second.ms, kB: Math.round(first.bytes / 1000) };
  out.requests.push(row);
  console.log(JSON.stringify(row));
}
await server.stop();
