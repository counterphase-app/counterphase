/**
 * The iPhone app, paired with this server. Off until the person turns it on in the browser or the terminal.
 * The phone connects to one private address of this computer and gets a copy of the lists. Its choices go through the
 * same store actions as the browser's.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { exportKeyring, generateKeyring, importKeyring } from '../../phone/keyring.mjs';
import { encodePairingLink } from '../../phone/pairing.mjs';
import { createPhoneServer } from '../../phone/phone-server.mjs';
import { qrCode } from '../../phone/qr-code.mjs';
import { SCHEMA } from '../../phone/sealing.mjs';
import { JsonFile } from '../../storage.mjs';
import { LOOPBACK, privateAddresses } from './addresses.mjs';
import { createPhoneActions } from './actions.mjs';
import { ACTION_HANDLERS, createDomainRpcs, createSyncCollectors, SERVER_ABILITIES } from './domains.mjs';
import { emptyPhoneState, PhoneRecords } from './records.mjs';
import { composeLists } from './snapshot.mjs';
import { createPhoneSync } from './sync.mjs';

const FORMAT = 'counterphase-phone-1';
/** The Mac app's own phone link uses 47310. */
const DEFAULT_PORT = 47311;
/** How long the page shows the pairing code. */
export const CODE_MS = 2 * 60_000;
const TICK_MS = 1000;
/** Changes close together become one small signal to phones with extended abilities. */
const NOTIFY_MS = 150;
const RETRY_LISTEN_MS = 10_000;
/** The app shows how old its lists are, so an unchanged list is confirmed now and then. */
const CONFIRM_MS = 30 * 60_000;
const WAIT_MS = 25_000;
const MAX_WAITERS = 32;
const LISTS = ['reading', 'brief', 'text', 'device'];

const PROBLEMS = {
  address_missing: 'This computer no longer has the address your iPhone uses. Connect to that network again, or choose another address.',
  port_busy: 'Another program uses the port your iPhone expects. Close it, or unpair and pair again.',
  listen_failed: 'Counterphase could not open the connection for your iPhone.',
};

/** @param {{ addresses?: typeof privateAddresses }} [options] */
export const createPhoneModule = ({ addresses = privateAddresses, firstPort = DEFAULT_PORT } = {}) => ({
  id: 'phone',

  /** @param {import('../../contract.mjs').ModuleContext} ctx */
  async start(ctx) {
    const { store, now } = ctx;
    const stored = await ctx.settings.read();
    const state = {
      format: FORMAT, enabled: false, address: '', port: 0, macID: crypto.randomUUID().toUpperCase(), ...emptyPhoneState(),
      ...(stored?.format === FORMAT ? stored : {}),
    };
    const save = () => ctx.settings.write(state);

    const keyFile = new JsonFile(path.join(ctx.dataDir, 'modules', 'phone.key'), { now });
    let ring = state.enabled ? await readKeyring(keyFile) : null;
    if (state.enabled && !ring) {
      // Without the old key no phone can connect, so say so instead of waiting for one.
      Object.assign(state, { enabled: false, devices: {}, intents: {}, acks: {} });
      await save();
      ctx.onWarning('The key for your iPhone is missing or unreadable. Pair your iPhone again.');
    }

    /** One list goes to every phone, so all of them have to know the mark of a private item. */
    const everyPhoneKnowsMark = () => {
      const devices = Object.values(state.devices);
      return devices.length > 0 && devices.every(({ abilities = [] }) => abilities.includes('private'));
    };
    // What the phone asks for is the person's own choice, and no content goes back with the answer.
    const records = new PhoneRecords({ state, save, door: ctx.doors.person, hasItem: store.hasItem, ring: () => ring, macID: state.macID, now });
    const phoneSync = createPhoneSync({ ctx, state, domains: createSyncCollectors({ state, save }) });
    const phoneActions = createPhoneActions({
      ctx, state, save, requireAbility: phoneSync.requireAbility, handlers: ACTION_HANDLERS,
      onMutated: () => {
        announce();
        scheduleNotify();
      },
    });
    const domainRpcs = createDomainRpcs({ ctx, requireAbility: phoneSync.requireAbility });
    const macName = os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '').slice(0, 60) || 'Your computer';

    let server = null;
    let problem = '';
    let nextListenAt = 0;
    let stopped = false;
    /** @type {Map<string, number>} connections by device */
    const connected = new Map();

    // ---- Tell an open browser page about changes ----

    let version = 1;
    const waiters = new Set();
    let notifyTimer = null;
    const hasExtendedConnected = () => [...connected.keys()].some((id) => (state.devices[id]?.abilities || []).some((a) => a !== 'undo'));
    const clearNotify = () => {
      if (!notifyTimer) return;
      clearTimeout(notifyTimer);
      notifyTimer = null;
    };
    const scheduleNotify = () => {
      if (!state.enabled || stopped || notifyTimer || !hasExtendedConnected()) return;
      notifyTimer = setTimeout(() => {
        notifyTimer = null;
        if (!state.enabled || stopped || !hasExtendedConnected()) return;
        records.emit('changed', ['device']);
      }, NOTIFY_MS);
      notifyTimer.unref();
    };
    const announce = () => {
      version += 1;
      // The page shows the state of the connection, so it must not be told that nothing changed.
      const wasSeen = store.getRevision() === seenRevision;
      store.touch();
      if (wasSeen) seenRevision = store.getRevision();
      for (const wake of waiters) wake();
    };
    const waitForNews = (seen) => new Promise((resolve) => {
      if (seen !== version || stopped || waiters.size >= MAX_WAITERS) { resolve({ version }); return; }
      const wake = () => {
        clearTimeout(timer);
        waiters.delete(wake);
        resolve({ version });
      };
      const timer = setTimeout(wake, WAIT_MS);
      waiters.add(wake);
    });

    // ---- Lists for the phone ----

    let publishing = null;
    let wanted = false;
    let forced = false;
    let lastContent = '';
    let lastTexts = '';
    let seenRevision = '';
    let hasWarned = false;
    /** Whether the lists that are out now were made for phones that know the mark. */
    let isForMark = false;

    /** A phone that does not know the mark has come. It gets nothing until there are lists for it. */
    const takeBackPrivate = () => {
      if (!isForMark || everyPhoneKnowsMark()) return;
      isForMark = false;
      for (const kind of ['reading', 'text', 'brief']) records.publish(kind, new Map());
      [lastContent, lastTexts] = ['', ''];
      void publish({ force: true });
    };

    /** Resolves when a list that includes everything up to now is ready for the phone. */
    const publish = async ({ force = false } = {}) => {
      if (!state.enabled || stopped) return;
      wanted = true;
      forced ||= force;
      publishing ??= (async () => {
        try {
          while (wanted && state.enabled && !stopped) {
            const mustSend = forced;
            [wanted, forced] = [false, false];
            await compose(mustSend);
            hasWarned = false;
          }
        } catch {
          if (!hasWarned) ctx.onWarning('The lists for your iPhone could not be updated. Counterphase will try again.');
          hasWarned = true;
          seenRevision = '';
        } finally {
          publishing = null;
        }
      })();
      await publishing;
    };

    async function compose(mustSend) {
      const rev = store.getRevision();
      const revChanged = seenRevision !== '' && rev !== seenRevision;
      seenRevision = rev;
      const knowsMark = everyPhoneKnowsMark();
      const door = ctx.doors.phone(knowsMark);
      const { items, picks, texts } = composeLists(await ctx.listView(door), {
        phoneID: records.phoneID, bodyOf: (id) => door.getItem(id)?.body,
      });
      const content = JSON.stringify([items, picks]);
      const textContent = JSON.stringify([...texts]);
      if (!mustSend && content === lastContent && textContent === lastTexts) {
        if (revChanged) scheduleNotify();
        return;
      }
      if (!state.enabled || stopped) return;
      const composed = records.nextComposed();
      // On disk first. After a restart the phone would ignore a list that looks older.
      await save();
      if (!state.enabled || stopped) return;
      if (knowsMark && !everyPhoneKnowsMark()) {
        wanted = true;
        return;
      }
      isForMark = knowsMark;
      const kinds = ['device', 'reading', 'brief'];
      if (textContent !== lastTexts) {
        records.publish('text', new Map([...texts].map(([id, text]) => [id, { id, ...text }])));
        kinds.unshift('text');
      }
      records.publish('device', new Map([[state.macID, {
        id: state.macID, name: macName, platform: 'mac', appVersion: 'server', schema: SCHEMA, lastSeen: composed, publishes: true, abilities: ['undo'],
      }]]));
      records.publish('reading', new Map([['current', { composed, device: state.macID, items }]]));
      records.publish('brief', new Map([['current', {
        composed, device: state.macID, greeting: '', mail: [], mailMore: 0, events: [], reminders: [], questions: [],
        held: 0, worthReading: 0, triage: [], name: '', outThere: picks,
      }]]));
      [lastContent, lastTexts] = [content, textContent];
      clearNotify();
      records.emit('changed', kinds);
    }

    const onStateChanged = ({ changes }) => {
      if (records.noticeChanges(changes)) announce();
      else void publish();
    };
    const onItemsAdded = () => void publish();
    store.events.on(EVENTS.stateChanged, onStateChanged);
    store.events.on(EVENTS.itemsAdded, onItemsAdded);
    // After an answer the phone waits for a newer list, also when nothing changed.
    records.on('answered', () => void publish({ force: true }));
    records.on('device', () => {
      takeBackPrivate();
      announce();
    });

    // ---- The connection ----

    const onEvent = ({ type, deviceID }) => {
      if (type !== 'connected' && type !== 'disconnected') return;
      const count = (connected.get(deviceID) || 0) + (type === 'connected' ? 1 : -1);
      if (count > 0) connected.set(deviceID, count);
      else connected.delete(deviceID);
      if (!state.enabled || stopped) return;
      records.seen(deviceID);
      takeBackPrivate();
      save().catch(() => {});
      announce();
    };

    async function closeServer() {
      const closing = server;
      server = null;
      await closing?.close();
      connected.clear();
    }

    async function openServer() {
      nextListenAt = now() + RETRY_LISTEN_MS;
      const host = state.address;
      const fail = (reason) => {
        if (problem !== reason) { problem = reason; announce(); }
      };
      if (host !== LOOPBACK && !addresses().some((address) => address.host === host)) return fail('address_missing');
      const isPaired = Object.keys(state.devices).length > 0;
      for (const port of [state.port || firstPort, ...(isPaired ? [] : [0])]) {
        const next = createPhoneServer({
          store: records, ring, macID: state.macID, macName, now, onEvent,
          rpc: {
            'sync.refresh': async () => { await publish({ force: true }); return {}; },
            'sync.abilities': () => ({ ok: true, abilities: [...SERVER_ABILITIES] }),
            'sync.changes': phoneSync.syncChanges,
            'phone.act': phoneActions.act,
            ...domainRpcs,
          },
        });
        try {
          const bound = await next.listen({ host, port });
          server = next;
          problem = '';
          if (state.port !== bound) { state.port = bound; await save(); }
          announce();
          return undefined;
        } catch (err) {
          if (server === next) throw err;
          if (err.code !== 'EADDRINUSE') return fail('listen_failed');
        }
      }
      return fail('port_busy');
    }

    /** One change of the connection at a time. */
    let turn = Promise.resolve();
    const inTurn = (work) => {
      const run = turn.then(work);
      turn = run.catch(() => {});
      return run;
    };

    const tick = setInterval(() => {
      if (!state.enabled || stopped) return;
      // Also when the phones that are here now need other lists than the ones that are out.
      if (store.getRevision() !== seenRevision || !lastContent || everyPhoneKnowsMark() !== isForMark) void publish();
      else if (connected.size && now() - state.composed > CONFIRM_MS) void publish({ force: true });
      const isGone = server && state.address !== LOOPBACK && !addresses().some(({ host }) => host === state.address);
      if (isGone) void inTurn(async () => { await closeServer(); await openServer(); }).catch(() => {});
      else if (!server && now() >= nextListenAt) void inTurn(() => (server || !state.enabled ? undefined : openServer())).catch(() => {});
    }, TICK_MS);
    tick.unref();

    // ---- What the person can do ----

    const turnOn = (address) => inTurn(async () => {
      if (address !== LOOPBACK && !addresses().some(({ host }) => host === address)) {
        throw new CounterphaseError('Choose one of the private addresses of this computer.', 'invalid_request');
      }
      if (!ring) {
        ring = await readKeyring(keyFile) ?? generateKeyring();
        await keyFile.write(JSON.parse(exportKeyring(ring).toString()));
      }
      if (server && state.address === address) return;
      await closeServer();
      Object.assign(state, { enabled: true, address });
      await save();
      await openServer();
      void records.drain();
      await publish({ force: true });
    });

    const turnOff = () => inTurn(async () => {
      state.enabled = false;
      problem = '';
      await save();
      await closeServer();
      announce();
    });

    /** A new key first. From then on no link, code or phone from before can connect. */
    const unpair = () => inTurn(async () => {
      const next = generateKeyring();
      await keyFile.write(JSON.parse(exportKeyring(next).toString()));
      state.enabled = false;
      await closeServer();
      await records.stop();
      ring = next;
      Object.assign(state, { devices: {}, intents: {}, acks: {}, journal: {}, actJournal: {}, marks: {}, generations: {} });
      phoneSync.clearAll();
      problem = '';
      [lastContent, lastTexts] = ['', ''];
      for (const kind of LISTS) records.publish(kind, new Map());
      await save();
      announce();
    });

    function pairingCode() {
      if (!server) throw new CounterphaseError(PROBLEMS[problem] || 'Turn on the iPhone connection first.', 'unavailable');
      const link = encodePairingLink({ host: state.address, port: state.port, macID: state.macID, macName, ring });
      return { rows: qrCode(link).map((row) => row.map(Number).join('')), hideAfterMs: CODE_MS };
    }

    function summary() {
      if (!state.enabled) return { state: 'off', message: 'Off' };
      if (problem) return { state: 'problem', message: PROBLEMS[problem] };
      const devices = Object.keys(state.devices);
      if (connected.size) return { state: 'connected', message: 'Connected' };
      if (devices.length) return { state: 'away', message: 'Paired, not connected now' };
      return { state: 'waiting', message: 'Not paired yet' };
    }

    const status = () => ({
      ...summary(),
      version,
      address: state.enabled ? state.address : '',
      addresses: addresses(),
      devices: Object.entries(state.devices)
        .map(([id, { name, platform, lastSeen }]) => ({ name: name || 'iPhone', platform: platform || '', lastSeen, connected: connected.has(id) }))
        .sort((a, b) => Number(b.connected) - Number(a.connected) || b.lastSeen - a.lastSeen),
    });

    const answer = (body) => ({ body: { ok: true, ...body } });
    // The code holds the key. Only the page and the person's own terminal get here, see CONTROL_PHONE_PATH in live-server.mjs.
    const post = (route, work) => ({ method: 'POST', path: `/api/phone/${route}`, door: 'person', handle: async ({ body }) => answer(await work(body ?? {}) ?? status()) });

    if (state.enabled) {
      // Finish what a restart cut off before a phone can ask for it.
      await records.drain();
      await inTurn(openServer);
      void publish({ force: true });
    }

    return {
      routes: [
        { method: 'GET', path: '/api/phone/status', door: 'none', handle: async () => answer(status()) },
        { method: 'GET', path: '/api/phone/wait', door: 'none', handle: async ({ query }) => answer(await waitForNews(Number(query.get('seen')))) },
        post('start', async ({ address }) => { await turnOn(address); }),
        post('stop', async () => { await turnOff(); }),
        post('unpair', async () => { await unpair(); }),
        post('code', async () => pairingCode()),
      ],
      status: summary,
      async stop() {
        stopped = true;
        clearInterval(tick);
        clearNotify();
        announce();
        store.events.off(EVENTS.stateChanged, onStateChanged);
        store.events.off(EVENTS.itemsAdded, onItemsAdded);
        const present = [...connected.keys()];
        await inTurn(closeServer);
        await records.stop();
        await publishing;
        if (!present.length) return;
        for (const deviceID of present) records.seen(deviceID);
        await save();
      },
    };
  },
});

export default createPhoneModule();

/**
 * The key is in its own file, readable by this user only, and never in the settings or an answer to the browser.
 * The system's key store is no use here: the server starts without anyone there to unlock it.
 */
async function readKeyring(file) {
  const stored = await file.read();
  if (!stored) return null;
  await fs.chmod(file.filePath, 0o600);
  try {
    return importKeyring(Buffer.from(JSON.stringify(stored)));
  } catch {
    return null;
  }
}
