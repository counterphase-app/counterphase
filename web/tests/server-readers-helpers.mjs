/** One running server, read as the person, as an agent and as Ask. Synthetic data only. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { readRunningServer } from '../server/commands/running-server.mjs';
import { AGENT_HEADER } from '../server/live-server.mjs';
import choices from '../server/modules/choices/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { approveAgent, registerKeeper } from './approved-agent.mjs';
import { HOME, WORK } from './server-choices-helpers.mjs';
import { pretendInternet, tempDir } from './server-sources-helpers.mjs';

/**
 * @param {any} t   `isNew` leaves out the choices of first use
 * @param {{ dataDir?: string, port?: number, modules?: any[], feeds?: any[], pages?: any, accounts?: any[], ai?: any, isNew?: boolean, seed?: (store: any, doors: import('../server/door.mjs').Doors) => Promise<void> }} [options]
 */
export async function openReaders(t, { dataDir, port = 0, modules = [], feeds = [], pages = {}, accounts = [HOME, WORK], ai = { type: 'none' }, isNew = false, seed = async () => {}, signIns } = {}) {
  dataDir ||= await tempDir(t);
  if (!isNew) await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds });
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modules', 'mail.json'), JSON.stringify({ format: 'counterphase-mail-1', accounts }), { flag: 'wx' }).catch(() => {});
  const internet = pretendInternet(pages);
  const warnings = [];
  let inside;
  const seeder = { id: 'seed', start: async (ctx) => {
    inside = ctx;
    await seed(ctx.store, ctx.doors);
    return {};
  } };
  const running = await startServer({ dataDir, port, fetchFn: internet.fetchFn, modules: [seeder, registerKeeper, choices, ...modules], refreshInBackground: false, onWarning: (message) => warnings.push(message), signIns });
  let isClosed = false;
  const close = async () => {
    if (!isClosed) await running.close();
    isClosed = true;
  };
  t.after(close);
  const { origin, hash } = new URL(running.url);
  const send = (pathname, options = {}) => fetch(`${origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) } });
  const asker = (token) => async (pathname, body, headers = {}) => {
    const response = await send(pathname, {
      method: body === undefined ? 'GET' : 'POST', headers: { [SERVER_API.tokenHeader]: token, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, text, body: text.startsWith('{') ? JSON.parse(text) : null };
  };
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: send });
  const person = asker(token);
  /** A program that holds the local key and does not say who it is, so nobody can approve it. */
  const nameless = asker((await readRunningServer(dataDir)).token);
  let key;
  /** An agent that the person approved. */
  const agent = async (pathname, body, headers = {}) => {
    key ||= approveAgent(dataDir);
    return nameless(pathname, body, { [AGENT_HEADER]: await key, ...headers });
  };
  const titles = async (ask) => (await ask(SERVER_API.items)).body.items.map(({ title }) => title).sort();
  const idOf = async (title) => (await person(SERVER_API.items)).body.items.find((item) => item.title === title)?.id;
  /** Switches these off and everything else on. */
  const switchOff = async (...ids) => {
    const { body: { modules: list } } = await person('/api/choices/modules');
    const next = list.map((one) => ({ ...one, on: one.id === 'progress' ? one.on : !ids.includes(one.id) && one.ready !== false }));
    return person('/api/choices/modules', { modules: next.map(({ ready, ...one }) => one) });
  };
  async function refresh() {
    await person(SERVER_API.refresh, {});
    for (let i = 0; i < 400 && (await person(SERVER_API.items)).body.refreshing; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { dataDir, origin, token, port: running.port, internet, warnings, inside, store: inside.store, doors: inside.doors, person, agent, nameless, titles, idOf, switchOff, refresh, close };
}
