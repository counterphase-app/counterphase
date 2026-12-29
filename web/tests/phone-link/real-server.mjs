/**
 * TEST ONLY. The real Counterphase server on 127.0.0.1 with a data folder of its own and invented items, for the Node
 * tests, the Swift client test and the iPhone Simulator. Nothing here speaks the phone protocol.
 *
 *   node web/tests/phone-link/real-server.mjs --data <new folder> [--port 0] [--items 12] [--commands <file>]
 *
 * As a program it prints one JSON event per line, with the pairing link of this invented server in the first.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { readRunningServer } from '../../server/commands/running-server.mjs';
import { createPhoneModule } from '../../server/modules/phone/index.mjs';
import ai from '../../server/modules/ai/index.mjs';
import { importKeyring } from '../../server/phone/keyring.mjs';
import { encodePairingLink } from '../../server/phone/pairing.mjs';
import { startServer } from '../../server/run-server.mjs';
import { AGENT_HEADER } from '../../server/live-server.mjs';
import { SERVER_API } from '../../src/adapter/serverAdapter.js';
import { approveAgent, registerKeeper } from '../approved-agent.mjs';

export const LOOPBACK = '127.0.0.1';
const MINUTE = 60_000;
/** The same dates after a restart, and never old enough to leave the lists. */
const DAY = 86_400_000;

const KINDS = [
  { kind: 'reading', sourceLabel: 'Example Review' },
  { kind: 'podcast', sourceLabel: 'Example Show', media: { mimeType: 'audio/mpeg', durationSec: 1500 } },
  { kind: 'video', sourceLabel: 'Example Channel', media: { mimeType: 'video/mp4', durationSec: 600 } },
  { kind: 'social', sourceLabel: 'Example Network', extra: { handle: '@example', network: 'mastodon' } },
];

/** Invented entries, newest first, in turn an article, a podcast, a video and a post. */
export const inventedEntries = (count, at = Date.now()) => Array.from({ length: count }, (_, index) => {
  const n = index + 1;
  const { media, ...rest } = KINDS[index % KINDS.length];
  return {
    externalId: `entry-${n}`, title: `Invented ${rest.kind} ${n}`, author: `Writer ${n}`, excerpt: `Short text of entry ${n}.`,
    body: `Invented text of entry ${n}. `.repeat(rest.kind === 'reading' ? 80 : 4),
    url: `https://example.invalid/${rest.kind}/${n}`, publishedAt: at - n * MINUTE,
    ...(media ? { media: { ...media, url: `https://media.example.invalid/${n}` } } : {}), ...rest,
  };
});

/** Stands in for the source modules, which need the network. */
export const inventedSource = (entries) => ({
  id: 'invented',
  async start({ store }) {
    for (const { kind } of KINDS) {
      const own = entries.filter((entry) => entry.kind === kind);
      if (own.length) await store.upsertItems(`social:invented:${kind}`, own);
    }
    return {};
  },
});

/**
 * @param {{ dataDir: string, entries?: any[], port?: number, modules?: any[], addresses?: () => any[] }} options
 */
export async function openRealServer({ dataDir, entries = [], port = 0, modules = [], addresses = () => [] }) {
  const warnings = [];
  const running = await startServer({
    dataDir, port, refreshInBackground: false, fetchFn: async () => { throw new Error('no network in tests'); },
    // Any free port. Two test runs on one computer would otherwise find each other's server.
    modules: [inventedSource(entries), registerKeeper, createPhoneModule({ addresses, firstPort: 0 }), ...modules], onWarning: (message) => warnings.push(message),
  });
  const { token, phoneToken } = await readRunningServer(dataDir);
  const phone = await phoneToken();
  const origin = `http://${LOOPBACK}:${running.port}`;

  const key = await approveAgent(dataDir);
  /** As an agent that the person approved, and for the phone as the person in a terminal. */
  async function api(route, body, headers = {}) {
    const response = await fetch(origin + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { [SERVER_API.tokenHeader]: route.startsWith('/api/phone/') && !route.includes('/wait') ? phone : token, [AGENT_HEADER]: key, ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, ...(await response.json()) };
  }
  const items = async () => (await api(SERVER_API.items)).items;

  return {
    warnings,
    url: running.url,
    api,
    items,
    item: async (id) => (await items()).find((item) => item.id === id),
    change: (id, change) => api(SERVER_API.state, { changes: [{ id, ...change }] }),
    /** What the code on the page holds. Only this invented server's key is ever read here. */
    async link() {
      const modulesDir = path.join(dataDir, 'modules');
      const state = JSON.parse(await fs.readFile(path.join(modulesDir, 'phone.json'), 'utf8'));
      const ring = importKeyring(await fs.readFile(path.join(modulesDir, 'phone.key')));
      return encodePairingLink({ host: state.address, port: state.port, macID: state.macID, macName: 'Test computer', ring });
    },
    close: running.close,
  };
}

/** Follows the server the way the page does, and reports each change it sees. */
async function watchAsBrowser(server, say) {
  const known = new Map();
  for (let seen = 0; ;) {
    for (const { id, title, saved, read, status } of await server.items()) {
      const now = JSON.stringify({ saved, read, status });
      if (known.has(id) && known.get(id) !== now) say({ type: 'browser-sees', title, saved, read, status, at: Date.now() });
      known.set(id, now);
    }
    ({ version: seen } = await server.api(`/api/phone/wait?seen=${seen}`));
  }
}

/** Each line added to the file is something a person does in the browser. */
async function obeyFile(server, file, say) {
  for (let done = 0; ; await new Promise((resolve) => { setTimeout(resolve, 10); })) {
    const lines = (await fs.readFile(file, 'utf8').catch(() => '')).split('\n').slice(0, -1);
    for (const line of lines.slice(done)) {
      const { title, change, post } = JSON.parse(line);
      if (post) await server.api(post, { address: LOOPBACK });
      else await server.change((await server.items()).find((item) => item.title === title).id, change);
      say({ type: 'browser-did', title, change, post, at: Date.now() });
    }
    done = lines.length;
  }
}

if (process.argv[1] && import.meta.filename === await fs.realpath(process.argv[1])) {
  const { values } = parseArgs({ options: { data: { type: 'string' }, port: { type: 'string', default: '0' }, items: { type: 'string', default: '12' }, commands: { type: 'string' } } });
  if (!values.data) throw new Error('Give a new folder with --data.');
  const server = await openRealServer({
    dataDir: path.resolve(values.data), port: Number(values.port), entries: inventedEntries(Number(values.items), Math.floor(Date.now() / DAY) * DAY), modules: [ai],
  });
  await server.api('/api/phone/start', { address: LOOPBACK });
  const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  say({ type: 'ready', link: await server.link(), url: server.url });
  if (values.commands) {
    await fs.writeFile(values.commands, '');
    void obeyFile(server, values.commands, say);
    watchAsBrowser(server, say).catch(() => {});       // ends with the server
  }
  const stop = () => server.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
