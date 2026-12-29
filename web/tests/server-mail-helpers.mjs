/** What the mail tests share. The server is in mail-server.mjs. Synthetic data only. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { decodeTransfer, parseParameters, splitHeaders } from '../server/modules/mail/mime.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';

export const T0 = Date.UTC(2026, 11, 13, 12);
export { PASSWORD, startImap, USER } from './mail-server.mjs';

export const message = (headers, body = 'Hello.') => Buffer.from(`${Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n${body}`);

export function fakeCredentials({ available = true } = {}) {
  const secrets = new Map();
  return {
    secrets,
    availability: async () => (available ? { available, where: 'a test store' } : { available, reason: 'none' }),
    has: async (name) => secrets.has(name),
    get: async (name) => secrets.get(name) ?? null,
    set: async (name, value) => void secrets.set(name, value),
    remove: async (name) => void secrets.delete(name),
  };
}

export async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-mail-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/** Start mail and calendar on their own, as the page uses them together. Runs may share a folder, to test a restart. */
export async function startModule(t, { dataDir, credentials = fakeCredentials(), clock = { at: T0 }, fetchFn, modules = [], ...options } = {}) {
  const now = () => clock.at;
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const store = await openFeedStore({ dataDir, now });
  const started = await startModules([
    choices, createMailModule({ credentials, tickMs: 5, imapOptions: { plainLoopback: true }, ...options }), createCalendarModule({ credentials, tickMs: 5 }), ...modules,
  ], { dataDir, store, doors: openDoors(store), now, fetchFn, readConfig: async () => ({}), getFeeds: async () => [], onWarning: (message) => { throw new Error(message); } });
  t.after(() => started.stop());
  return {
    stop: started.stop, store, credentials, clock,
    status: () => started.status(openDoors(store).person).mail,
    sources: () => started.checkSources([]),
    call: (route, body, by = 'person') => {
      const [name, query] = route.split('?');
      return started.getRoutes(`/api/mail/${name}`)[body === undefined ? 'GET' : 'POST'].handle({ body, query: new URLSearchParams(query), by }).then((result) => result.body);
    },
    choose: (name, body) => started.getRoutes(`/api/choices/${name}`).POST.handle({ body, query: new URLSearchParams(), by: 'person' }).then((result) => result.body),
    items: () => started.decorate(store.listItems([])),
    /** What the person's page, or a program, is told. */
    decorateFor: (door) => started.decorate(door.listItems([]), door),
  };
}

export async function until(check, what = 'condition') {
  for (let i = 0; i < 1000; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${what}`);
}

/** Parts as a receiving mail client would decode them, in wire order. */
export function mimeParts(raw) {
  const { headers, body } = splitHeaders(Buffer.from(raw, 'latin1'));
  const { value: type, params } = parseParameters(headers.get('content-type'));
  if (!params.boundary) return [{ type, headers, body: decodeTransfer(body, headers.get('content-transfer-encoding')).toString() }];
  return body.toString('latin1').split(`--${params.boundary}`).slice(1, -1).flatMap((part) => mimeParts(part.replace(/^\r\n/, '')));
}
