// SECURITY REVIEW REQUIRED
/**
 * Loopback web server for the existing client, backed by the feed store.
 *
 * Access: the opened link carries a one-time launch code in its fragment. The page exchanges it for
 * this run's token, which every API request must send in a header. A code seen later in a log, a
 * chat or a process list has already been used or has expired.
 */
import { SHORT_MAIL_CHARS } from './modules/ai/overview.mjs';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import { hasUnsafeRawPath, nearestPlace, resolveAllowedAssetPath } from '../serve.mjs';
import { SERVER_API, SERVER_PROTOCOL_VERSION, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { REMEMBER_API } from '../src/adapter/rememberedBrowser.js';
import { bookingFacts, parcelFacts } from '../src/places/mail/designFacts.js';
import { mailFact, mailKind, newsletterEdition } from '../src/places/mail/kinds.js';
import { minutesOf } from '../src/reader/length.js';
import { relativeSourceDeadline, sourceMailAction, sourceQuestion } from '../src/shared/importance.js';
import { describeChecks } from '../src/state/sourceChecks.js';
import { NOT_APPROVED, runAs } from './agents/current.mjs';
import { agentItem } from './contract.mjs';
import { buildDiagnostics, createErrorLog } from './diagnostics.mjs';
import { guardRoute } from './door.mjs';
import { reopenInstruction, runIt } from '../src/shared/reopen.js';
import { commandFor } from './command-words.mjs';
import { CounterphaseError } from './errors.mjs';
import { extractAgentEventsToken } from './modules/agent-events/token.mjs';
import { moduleOfFeed } from './item-modules.mjs';
import { REFRESH_INTERVAL_MS } from './refresher.mjs';
import { judgeSource, nextCheckAt, summarizeHealth } from './source-checks.mjs';
import { inheritStoryResults } from './story-results.mjs';
import { FRAME_PAGE, FRAME_PATH, frameHeaders } from './youtube-frame.mjs';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const HOST = '127.0.0.1';
export const SERVER_MODE_PATH = '/src/state/serverMode.js';
export const CONTROL_LAUNCH_PATH = '/api/control/launch';
/** Gives another program of the same user, such as the MCP command, this run's API token. */
export const CONTROL_SESSION_PATH = '/api/control/session';
/** Gives `counterphase mail` a token with which the person connects an account, and nothing else. */
export const CONTROL_ACCOUNTS_PATH = '/api/control/accounts';
/** The same for `counterphase phone`, for the connection with the iPhone and nothing else. */
export const CONTROL_PHONE_PATH = '/api/control/phone';
/** An installation of an agent says who it is, with a key of its own in `AGENT_HEADER`. See docs/agent-keys.md. */
export const CONTROL_AGENT_PATH = '/api/control/agent';
export const AGENT_HEADER = 'X-Counterphase-Agent';
const ACCOUNTS_PATH = '/api/mail/accounts';
/** All that the token for the person in a terminal reaches: their accounts, and `counterphase resort`. */
const TERMINAL_PATHS = [ACCOUNTS_PATH, '/api/ai/resort'];
const PHONE_PATHS = ['status', 'start', 'stop', 'unpair', 'code'].map((name) => `/api/phone/${name}`);
/** Stops the server as Ctrl+C does. Windows has no signal for another process that allows a clean stop. */
export const CONTROL_STOP_PATH = '/api/control/stop';
export const CONTROL_HEADER = 'X-Counterphase-Control';
const LAUNCH_TTL_MS = 5 * 60_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MIN_COMPRESS_BYTES = 1024;
const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);
const BROTLI_OPTIONS = Object.freeze({
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
  },
});
const GZIP_OPTIONS = Object.freeze({ level: 6 });
const MAX_DELTA_HISTORY = 64;
const MAX_TRIM_CACHE = 4000;
const SLIM_KINDS = new Set(['mail', 'reading', 'podcast', 'video']);
const MAIL_REF_RE = /^(?:tracking number|tracking id|numéro de suivi|booking reference|reservation number|order number)[ \t]*(?::|\|)/imu;
const MIN_READ_WORDS = 200;

/**
 * Strips bulky bodies from list payloads for mail, articles, podcasts and videos while preserving
 * every row-level fact (reading length, mail importance facts, receipt/booking/parcel metadata).
 */
function createBodyTrimmer() {
  /** @type {Map<string, any>} */
  const cache = new Map();

  function mailRowMeta(item) {
    const body = item.body;
    const key = `m\0${item.id}\0${item.publishedAt || 0}\0${item.title || ''}\0${body.length}\0${item.gist?.length || 0}\0${item.activeParcel?.status || ''}\0${body.slice(0, 64)}\0${body.slice(-64)}`;
    let meta = cache.get(key);
    if (!meta) {
      const sourceAction = sourceMailAction(body);
      const sourceQuestionText = sourceQuestion(body);
      const sourceDeadline = relativeSourceDeadline(body, item.publishedAt);
      const edition = newsletterEdition(item);
      const needsBooking = Boolean(bookingFacts(item));
      const needsReceipt = mailKind(item) === 'receipt'
        && Boolean(mailFact(item, body))
        && mailFact(item, body) !== mailFact(item, item.gist || '');
      const parcelWithBody = parcelFacts(item, body);
      const parcelWithoutBody = parcelFacts(item, '');
      const needsParcel = Boolean(parcelWithBody)
        && JSON.stringify(parcelWithBody) !== JSON.stringify(parcelWithoutBody);
      const needsRef = MAIL_REF_RE.test(body);
      meta = {
        sourceAction,
        sourceQuestion: sourceQuestionText,
        sourceDeadline,
        edition,
        keepBody: needsBooking || needsReceipt || needsParcel || needsRef,
      };
      if (cache.size >= MAX_TRIM_CACHE) cache.delete(cache.keys().next().value);
      cache.set(key, meta);
    }
    return meta;
  }

  function readingMinutesOf(item) {
    if (item.readMinutes) return item.readMinutes;
    const body = item.body;
    const key = `r\0${item.id}\0${body.length}\0${body.slice(0, 32)}`;
    let mins = cache.get(key);
    if (mins === undefined) {
      const words = body.trim().split(/\s+/).length;
      mins = words >= MIN_READ_WORDS ? minutesOf(words) : 0;
      if (cache.size >= MAX_TRIM_CACHE) cache.delete(cache.keys().next().value);
      cache.set(key, mins);
    }
    return mins || undefined;
  }

  return function trimListItem(item) {
    if (!SLIM_KINDS.has(item.kind) || typeof item.body !== 'string' || !item.body) return item;
    if (item.kind === 'mail') {
      const meta = mailRowMeta(item);
      const mail = item.mail
        ? {
            ...item.mail,
            ...(!item.mail.sourceAction && meta.sourceAction ? { sourceAction: meta.sourceAction } : {}),
            ...(!item.mail.sourceQuestion && meta.sourceQuestion ? { sourceQuestion: meta.sourceQuestion } : {}),
            ...(!item.mail.sourceDeadline && meta.sourceDeadline ? { sourceDeadline: meta.sourceDeadline } : {}),
            ...(!item.mail.edition && meta.edition ? { edition: meta.edition } : {}),
          }
        : item.mail;
      if (meta.keepBody) return mail === item.mail ? item : { ...item, mail };
      // The page offers no longer summary of a mail that has next to nothing in it.
      const isShort = item.body.trim().length < SHORT_MAIL_CHARS;
      return { ...item, ...(mail ? { mail } : {}), body: '', bodyOmitted: true, ...(isShort ? { isShortText: true } : {}) };
    }
    if (item.summaryBy && !item.overview) return item;
    const readMinutes = item.kind === 'reading' ? readingMinutesOf(item) : undefined;
    return { ...item, ...(readMinutes ? { readMinutes } : {}), body: '', bodyOmitted: true };
  };
}

/**
 * Tracks person-door item snapshots so polling clients receive only added, changed or removed items
 * since their last `itemsRevision`, falling back to a full snapshot on restart or history eviction.
 */
const yieldTick = () => new Promise((resolve) => setImmediate(resolve));

function computeOrderMoves(baseOrder, targetOrder) {
  const n = targetOrder.length;
  if (baseOrder.length !== n) return null;
  if (n < 2) return [];
  const targetPos = new Map();
  for (let i = 0; i < n; i += 1) targetPos.set(targetOrder[i], i);

  const tails = [];
  const tailsVal = [];
  const prev = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    const pos = targetPos.get(baseOrder[i]);
    if (pos === undefined) return null;
    let lo = 0;
    let hi = tailsVal.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tailsVal[mid] < pos) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
    tailsVal[lo] = pos;
  }
  const lisLen = tails.length;
  if (lisLen === n) return [];
  if (n < 20 || n - lisLen >= Math.floor(n * 0.25)) return null;

  const inLis = new Uint8Array(n);
  for (let idx = tails[lisLen - 1]; idx !== -1; idx = prev[idx]) inLis[idx] = 1;

  const moved = [];
  for (let i = 0; i < n; i += 1) {
    if (!inLis[i]) moved.push([baseOrder[i], targetPos.get(baseOrder[i])]);
  }
  moved.sort((a, b) => a[1] - b[1]);
  return moved;
}

const DEFAULT_BUILD_FILES = [
  path.join(WEB_ROOT, 'index.html'),
  path.join(WEB_ROOT, 'src', 'main.js'),
  path.join(WEB_ROOT, 'src', 'adapter', 'serverAdapter.js'),
  path.join(WEB_ROOT, 'src', 'frame', 'connection.js'),
  fileURLToPath(import.meta.url),
];

function computeDefaultBuildId(version) {
  const hash = crypto.createHash('sha256');
  hash.update(String(version || 'dev'));
  for (const file of DEFAULT_BUILD_FILES) {
    try {
      const stat = fsSync.statSync(file);
      hash.update(`\u0000${file}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
    } catch {
      // Ignore missing files in custom test roots.
    }
  }
  return hash.digest('hex').slice(0, 16);
}

function createDeltaTracker() {
  const runTag = crypto.randomBytes(6).toString('hex');
  let seq = 0;
  let currentRev = '';
  /** @type {Map<string, { item: any, sig: string }>} */
  let currentById = new Map();
  /** @type {string[]} */
  let currentOrder = [];
  /** @type {Array<{ fromRev: string, toRev: string, fromOrder: string[], upsertedIds: Set<string>, removedIds: Set<string>, orderChanged: boolean }>} */
  const history = [];
  let modulesSeq = 0;
  let currentModulesRev = '';
  /** @type {Map<string, { value: any, sig: string }>} */
  let currentModules = new Map();
  /** @type {{ value: any[], sig: string }} */
  let currentNeeds = { value: [], sig: '[]' };
  /** @type {Array<{ fromRev: string, toRev: string, changedKeys: Set<string>, removedKeys: Set<string>, needsChanged: boolean }>} */
  const modulesHistory = [];

  function recordModules(modules = {}, needs = []) {
    const nextModules = new Map();
    for (const [key, value] of Object.entries(modules || {})) {
      nextModules.set(key, { value, sig: JSON.stringify(value) });
    }
    const nextNeedsValue = Array.isArray(needs) ? needs : [];
    const nextNeedsSig = JSON.stringify(nextNeedsValue);
    if (!currentModulesRev) {
      currentModulesRev = `${runTag}-m${++modulesSeq}`;
      currentModules = nextModules;
      currentNeeds = { value: nextNeedsValue, sig: nextNeedsSig };
      return currentModulesRev;
    }
    const changedKeys = new Set();
    for (const [key, entry] of nextModules) {
      const prev = currentModules.get(key);
      if (!prev || prev.sig !== entry.sig) changedKeys.add(key);
    }
    const removedKeys = new Set();
    for (const key of currentModules.keys()) {
      if (!nextModules.has(key)) removedKeys.add(key);
    }
    const needsChanged = nextNeedsSig !== currentNeeds.sig;
    if (!changedKeys.size && !removedKeys.size && !needsChanged) return currentModulesRev;
    const fromRev = currentModulesRev;
    const toRev = `${runTag}-m${++modulesSeq}`;
    modulesHistory.push({ fromRev, toRev, changedKeys, removedKeys, needsChanged });
    if (modulesHistory.length > MAX_DELTA_HISTORY) modulesHistory.shift();
    currentModulesRev = toRev;
    currentModules = nextModules;
    currentNeeds = { value: nextNeedsValue, sig: nextNeedsSig };
    return currentModulesRev;
  }

  function modulesPayloadFor(knownModulesRevision, wantsDelta, { omitUnchangedNeeds = false } = {}) {
    if (wantsDelta && knownModulesRevision) {
      if (knownModulesRevision === currentModulesRev) {
        return {
          modulesRevision: currentModulesRev,
          modulesDelta: { changed: {}, removed: [] },
          ...(omitUnchangedNeeds ? {} : { needs: currentNeeds.value }),
        };
      }
      const start = modulesHistory.findIndex((step) => step.fromRev === knownModulesRevision);
      if (start !== -1) {
        const touched = new Set();
        let needsChanged = false;
        for (let i = start; i < modulesHistory.length; i += 1) {
          for (const key of modulesHistory[i].changedKeys) touched.add(key);
          for (const key of modulesHistory[i].removedKeys) touched.add(key);
          if (modulesHistory[i].needsChanged) needsChanged = true;
        }
        const changed = {};
        const removed = [];
        for (const key of touched) {
          const entry = currentModules.get(key);
          if (entry) changed[key] = entry.value;
          else removed.push(key);
        }
        return {
          modulesRevision: currentModulesRev,
          modulesDelta: { changed, removed },
          ...(!omitUnchangedNeeds || needsChanged ? { needs: currentNeeds.value } : {}),
        };
      }
    }
    const modules = {};
    for (const [key, entry] of currentModules) modules[key] = entry.value;
    return { modulesRevision: currentModulesRev, modules, needs: currentNeeds.value };
  }

  function commit(nextById, nextOrder) {
    if (!currentRev) {
      currentRev = `${runTag}-${++seq}`;
      currentById = nextById;
      currentOrder = nextOrder;
      return currentRev;
    }
    const upsertedIds = new Set();
    for (const [id, entry] of nextById) {
      const prev = currentById.get(id);
      if (!prev || prev.sig !== entry.sig) upsertedIds.add(id);
    }
    const removedIds = new Set();
    for (const id of currentById.keys()) {
      if (!nextById.has(id)) removedIds.add(id);
    }
    let orderChanged = false;
    let keptIndex = 0;
    for (const id of currentOrder) {
      if (removedIds.has(id)) continue;
      if (nextOrder[keptIndex] !== id) {
        orderChanged = true;
        break;
      }
      keptIndex += 1;
    }
    if (!orderChanged && keptIndex !== nextOrder.length) orderChanged = true;

    if (!upsertedIds.size && !removedIds.size && !orderChanged) {
      return currentRev;
    }
    const fromRev = currentRev;
    const toRev = `${runTag}-${++seq}`;
    history.push({ fromRev, toRev, fromOrder: currentOrder, upsertedIds, removedIds, orderChanged });
    if (history.length > MAX_DELTA_HISTORY) history.shift();
    currentRev = toRev;
    currentById = nextById;
    currentOrder = nextOrder;
    return currentRev;
  }

  async function recordAsync(items) {
    const nextById = new Map();
    const nextOrder = [];
    for (let i = 0; i < items.length; i += 1) {
      if (i > 0 && i % 150 === 0) await yieldTick();
      const item = items[i];
      const { sortOrder: _order, ...rest } = item;
      nextById.set(item.id, { item, sig: JSON.stringify(rest) });
      nextOrder.push(item.id);
    }
    return commit(nextById, nextOrder);
  }

  function payloadFor(knownItemsRevision, wantsDelta, trim = (item) => item, { allowOrderMoves = false } = {}) {
    if (knownItemsRevision && knownItemsRevision === currentRev) {
      return { itemsRevision: currentRev };
    }
    if (wantsDelta && knownItemsRevision) {
      const start = history.findIndex((step) => step.fromRev === knownItemsRevision);
      if (start !== -1) {
        const touched = new Set();
        let orderChanged = false;
        for (let i = start; i < history.length; i += 1) {
          const step = history[i];
          for (const id of step.upsertedIds) touched.add(id);
          for (const id of step.removedIds) touched.add(id);
          if (step.orderChanged) orderChanged = true;
        }
        const upserted = [];
        const removed = [];
        for (const id of touched) {
          const current = currentById.get(id);
          if (current) upserted.push(trim(current.item));
          else removed.push(id);
        }
        if (currentOrder.length < 20 || upserted.length < currentOrder.length * 0.7) {
          const prevOrder = history[start].fromOrder;
          const prevSet = new Set(prevOrder);
          const hasAdded = currentOrder.some((id) => !prevSet.has(id));
          const membershipChanged = removed.length > 0 || hasAdded;
          let orderField = {};
          if (membershipChanged) {
            // Whenever membership changes (any add or remove, including optimistic inserts being
            // acknowledged), send the full canonical order rather than moves.
            orderField = { order: currentOrder };
          } else if (orderChanged) {
            // ID sets are identical: compute minimal moves only for clients declaring protocol >= 2.
            const moves = allowOrderMoves ? computeOrderMoves(prevOrder, currentOrder) : null;
            if (moves === null) orderField = { order: currentOrder };
            else if (moves.length) orderField = { orderMoves: moves };
          }
          return {
            itemsRevision: currentRev,
            itemsDelta: {
              upserted,
              removed,
              ...orderField,
            },
          };
        }
      }
    }
    return { itemsRevision: currentRev, items: currentOrder.map((id) => trim(currentById.get(id).item)) };
  }

  return { recordAsync, payloadFor, recordModules, modulesPayloadFor };
}

/** Enclosures stream from their HTTPS publisher. Blob/data allow voice notes. The publisher article reader also uses HTTPS frames. */
const MEDIA_AND_FRAMES = "media-src 'self' blob: data: https:; frame-src https:";
const CSP_META =
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; ${MEDIA_AND_FRAMES}; font-src 'self'; object-src 'none'; base-uri 'self'`;
const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': `${CSP_META}; frame-ancestors 'none'; form-action 'self'`,
  'Permissions-Policy': 'autoplay=(self "https://www.youtube-nocookie.com")',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
});
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

/** The server's own routes that need access, each with its door, like those of the features. */
export const OWN_ROUTES = Object.freeze([
  { method: 'GET', path: SERVER_API.items, door: 'caller' },
  { method: 'GET', path: SERVER_API.itemBody, door: 'person' },
  { method: 'GET', path: SERVER_API.bodyMatches, door: 'person' },
  { method: 'POST', path: SERVER_API.state, door: 'caller' },
  { method: 'POST', path: SERVER_API.refresh, door: 'none' },
  { method: 'POST', path: '/api/feed/refresh', door: 'person' },
  { method: 'GET', path: '/api/diagnostics', door: 'person' },
]);
const REMEMBER_METHODS = Object.freeze({
  [REMEMBER_API.status]: 'GET', [REMEMBER_API.remember]: 'POST', [REMEMBER_API.forget]: 'POST', [REMEMBER_API.challenge]: 'POST', [REMEMBER_API.resume]: 'POST',
});
/** Both give access that lasts longer than the remembered browser itself. */
const LINK_ONLY_PATHS = [REMEMBER_API.remember, '/api/phone/code'];
const REMOVE_SERVICE_WORKER = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.registration.unregister().then(() => self.clients.matchAll({ type: 'window' })).then((pages) => Promise.all(pages.map((page) => page.navigate(page.url))))));
`;

const newToken = () => crypto.randomBytes(32).toString('base64url');

/** True only for direct loopback socket peers. */
export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function matches(provided, expected) {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * @param {{
 *   store: Awaited<ReturnType<typeof import('./feed-store.mjs').openFeedStore>>,
 *   doors: import('./door.mjs').Doors,
 *   refresher: ReturnType<typeof import('./refresher.mjs').createRefresher>,
 *   getFeeds: () => Promise<import('./config.mjs').FeedConfig[]>,
 *   modules?: Awaited<ReturnType<typeof import('./module-host.mjs').startModules>>,
 *   remembered?: Awaited<ReturnType<typeof import('./remembered-browsers.mjs').openRememberedBrowsers>>,
 *   agents?: Awaited<ReturnType<typeof import('./agents/register.mjs').openAgentRegister>>,
 *   version?: string | null, now?: () => number, pollIntervalMs?: number,
 * }} options   All but the last three can be replaced later, see `resume`
 */
export function createLiveServer({ store, doors, refresher, getFeeds, modules, remembered, agents, backups = null, dataDir = null, logFile = null, version = null, buildId = null, now = Date.now, pollIntervalMs = 60_000 }) {
  const errorLog = createErrorLog(now);
  const serverBuildId = typeof buildId === 'string' && buildId ? buildId : computeDefaultBuildId(version);
  /** While the data is being replaced nothing is answered. */
  let pause = false;
  let working = 0;
  /** Non-long-poll requests currently executing. Parked wait long polls do not block idle WAL checkpoints. */
  let activeWork = 0;
  const isLongPollRequest = (req) => req.method === 'GET' && /^\/api\/[^?]*\/wait(?:\?|$)/.test(String(req.url || ''));
  store?.setIdleCheck?.(() => activeWork === 0);
  /** For a page opened with a one-time link. */
  const token = newToken();
  /** For other programs of the same user, such as the MCP server. They can never remember a browser. With a key of its own, one is an agent with a name. */
  const programToken = newToken();
  /** For Ask inside Counterphase, which does what the person asks there. Only this server's own code may get it. */
  const askToken = newToken();
  /** For a remembered browser. It cannot give access to anything new. */
  const resumedToken = newToken();
  /** For the person in a terminal. An agent has the program's token and cannot connect anything. */
  const terminalToken = newToken();
  const phoneToken = newToken();
  const controlToken = newToken();
  /** @type {Map<string, { expiresAt: number, openedBy: string }>} `openedBy` is the agent that asked for the link, or empty */
  const launchCodes = new Map();
  /** What is being answered for each agent, so that it ends when the person removes that agent. @type {Map<string, Set<http.ServerResponse>>} */
  const answering = new Map();
  const endAnswers = (id) => answering.get(id)?.forEach((res) => res.destroy());
  let unfollow = agents?.whenRemoved(endAnswers);
  let delta = createDeltaTracker();
  let trimListItem = createBodyTrimmer();
  /** @type {{ revision: string, promise: Promise<any> } | null} */
  let pendingPersonBuild = null;
  const modeModule = `export const SERVER_MODE = Object.freeze(${JSON.stringify({ enabled: true, pollIntervalMs })});\n`;

  function createLaunchCode(openedBy) {
    for (const [code, { expiresAt }] of launchCodes) if (expiresAt <= now()) launchCodes.delete(code);
    const code = newToken();
    launchCodes.set(code, { expiresAt: now() + LAUNCH_TTL_MS, openedBy });
    return code;
  }

  /** @returns {{ openedBy: string } | null} */
  function redeemLaunchCode(provided) {
    for (const [code, launch] of launchCodes) {
      if (matches(provided, code)) {
        launchCodes.delete(code);
        return launch.expiresAt > now() ? launch : null;
      }
    }
    return null;
  }

  /** How many sources each module has, so that the page can offer to connect the first one. */
  function countSources(feeds, checks) {
    const count = {};
    const add = (module) => (count[module] = (count[module] || 0) + 1);
    for (const feed of feeds) add(moduleOfFeed(feed, store.getFeedStatus(feed.url)));
    for (const { id, type } of checks) if (type !== 'feed') add(id.split(':')[0]);
    return count;
  }

  /** @param {import('./door.mjs').Door} door */
  async function snapshot(door, knownRevision, knownItemsRevision, wantsDelta = false, omitBodies = false, knownModulesRevision = '', protocolVersion = 1) {
    const isPerson = door === doors.person;
    if (isPerson) store.welcome();
    const feeds = (await getFeeds()).filter(({ url, module }) => door.seesSource(url, module));
    const refreshing = refresher.isRefreshing();
    const at = now();
    const checks = (modules?.checkSources(feeds)
      ?? feeds.map(({ url, title }) => judgeSource({ id: url, title, type: 'feed', everyMs: REFRESH_INTERVAL_MS }, store.getFeedStatus(url), { at, awakeSince: 0 })))
      .filter(({ id, type }) => type === 'feed' || door.seesSource(id));
    const hashOf = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const make = async () => {
      const failing = checks.filter(({ state }) => ['failed', 'outdated'].includes(state));
      const listed = door.listItemsAsync ? await door.listItemsAsync(feeds) : door.listItems(feeds);
      const decorated = modules
        ? (modules.decorateAsync ? await modules.decorateAsync(listed, door) : modules.decorate(listed, door))
        : listed;
      await yieldTick();
      // Only explicitly allow-listed fields in contract.mjs leave through the agents' door.
      const items = isPerson ? store.withSavedTimes(store.withSeries(inheritStoryResults(store.storyCopies(decorated)))) : decorated.map(agentItem);
      const status = modules
        ? (modules.statusAsync ? await modules.statusAsync(door, { items }) : (modules.status(door, { items }) || {}))
        : {};
      await yieldTick();
      const leftAlone = isPerson && store.getLeftAlone();
      const health = isPerson
        ? summarizeHealth({
            checks,
            ai: status.ai,
            accounts: [...(status.mail?.list || []), ...(status.calendar?.list || [])],
          })
        : undefined;
      return {
        format: SERVER_SNAPSHOT_FORMAT,
        // A program checks this, so that it never takes the person's list for its own.
        door: door.name,
        ...(isPerson && version ? { version } : {}),
        // What a page shows when it can no longer reach this server.
        ...(isPerson ? { openCommand: commandFor('open') } : {}),
        greeting: greeting(at),
        briefDateLabel: new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }),
        atAGlance: glance({ items, feeds, failing, refreshing, frontPage: status.ai?.frontPage }),
        refreshing,
        checks,
        // When the next source is due to be checked. Only for the person, see docs/SORTING-STATUS.md.
        ...(isPerson ? { nextCheckAt: nextCheckAt(checks.map(({ id }) => store.getFeedStatus(id)), at) } : {}),
        ...(health ? { health } : {}),
        feeds: { total: feeds.length, list: feeds.map(({ title, topic }) => ({ title, ...(topic ? { topic } : {}) })) },
        chosen: { modules: store.choices.modules(), ...(isPerson ? { sources: countSources(feeds, checks) } : {}), ...(leftAlone ? { leftAlone } : {}) },
        modules: status,
        needs: modules?.needs({ door, items, checks, at }) || [],
        items,
      };
    };
    const unchanged = (revision) => ({ format: SERVER_SNAPSHOT_FORMAT, door: door.name, revision, ...(isPerson ? { buildId: serverBuildId } : {}), unchanged: true });
    if (!isPerson) {
      // Made from the answer itself. A number that also counts other changes would tell that something happened.
      const answer = await make();
      const revision = hashOf(answer);
      return knownRevision === revision ? unchanged(revision) : { ...answer, revision };
    }
    // Includes a ten-minute step, so that "5 min ago" labels do not go stale.
    const revision = [
      store.getRevision(),
      hashOf([feeds, describeChecks(checks, { now: at }), checks.map(({ state, problem }) => [state, problem])]).slice(0, 12),
      refreshing ? 'r' : 'i',
      Math.floor(at / 600_000),
    ].join('-');
    if (knownRevision === revision) return unchanged(revision);
    let build = pendingPersonBuild?.revision === revision ? pendingPersonBuild.promise : null;
    if (!build) {
      build = (async () => {
        const { items, modules: moduleStatus, needs, ...status } = await make();
        await delta.recordAsync(items);
        delta.recordModules(moduleStatus, needs);
        return status;
      })();
      pendingPersonBuild = { revision, promise: build };
      build.finally(() => {
        if (pendingPersonBuild?.promise === build) pendingPersonBuild = null;
      });
    }
    const status = await build;
    const supportsV2 = protocolVersion >= SERVER_PROTOCOL_VERSION;
    return {
      ...status,
      revision,
      buildId: serverBuildId,
      ...delta.modulesPayloadFor(knownModulesRevision, wantsDelta, { omitUnchangedNeeds: supportsV2 }),
      ...delta.payloadFor(knownItemsRevision, wantsDelta, omitBodies ? trimListItem : undefined, { allowOrderMoves: supportsV2 }),
    };
  }

  let feedRefresh = null;
  const ownHandlers = {
    '/api/feed/refresh': async ({ by, door }) => {
      feedRefresh ||= (async () => {
        const sources = modules?.getRoutes('/api/sources/refresh')?.POST;
        const [feeds, social] = await Promise.allSettled([
          (async () => {
            const { errors } = await refresher.refresh({ manual: true });
            // Which sources failed, by the name the person gave them, so the message can say so.
            const names = (await getFeeds()).filter(({ url, module }) => door.seesSource(url, module) && store.getFeedStatus(url)?.error)
              .map(({ title, url }) => title || new URL(url).hostname);
            return { failed: errors > 0 || names.length > 0, names };
          })(),
          sources?.handle({ by, body: { report: true } }),
        ]);
        const socialFailed = social.status === 'rejected' || Boolean(social.value?.body?.failed);
        const failed = feeds.status === 'rejected' || Boolean(feeds.value?.failed) || socialFailed;
        const names = feeds.status === 'fulfilled' ? feeds.value.names.slice(0, 20) : [];
        return { body: { ok: !failed, ...(names.length ? { failedSources: names } : {}), ...(socialFailed ? { socialFailed: true } : {}) } };
      })().finally(() => { feedRefresh = null; });
      return feedRefresh;
    },
    [SERVER_API.items]: async ({ door, revision, query, omitBodies, protocolVersion }) => ({
      body: await snapshot(door, revision, query.get('itemsRevision'), query.get('delta') === '1', omitBodies || query.get('bodies') === '0', query.get('modulesRevision') || '', protocolVersion),
    }),
    [SERVER_API.itemBody]: async ({ door, query }) => {
      const id = query.get('id');
      if (!id) throw new CounterphaseError('Choose an item to read.', 'invalid_request');
      const item = door.getItem(id);
      if (!item) throw new CounterphaseError('That is no longer here.', 'not_found');
      const body = item.body || (item.kind === 'mail' ? item.excerpt || '' : 'This feed only sends the headline. Open the original to read it.');
      return { body: { ok: true, id: item.id, body } };
    },
    [SERVER_API.bodyMatches]: async ({ door, query, signal }) => {
      const q = String(query.get('q') || '').trim().toLowerCase();
      if (q.length > 500) throw new CounterphaseError('That filter is too long.', 'invalid_request');
      if (!q) return { body: { ok: true, q: '', ids: [] } };
      const entries = [...door.listAll().values()];
      const ids = [];
      for (let i = 0; i < entries.length; i += 1) {
        if (i > 0 && i % 200 === 0) {
          if (signal?.aborted) return { body: { ok: true, q, ids: [] } };
          await yieldTick();
        }
        const entry = entries[i];
        if (!entry?.isHere) continue;
        const item = door.getItem(entry.id);
        // Not kept in lower case: that would hold every text twice, and saves two milliseconds.
        if (typeof item?.body === 'string' && item.body.toLowerCase().includes(q)) ids.push(item.id);
      }
      return { body: { ok: true, q, ids } };
    },
    [SERVER_API.state]: async ({ body, by, door }) => ({ body: { ok: true, ...(await door.applyChanges(body, { by })) } }),
    [SERVER_API.refresh]: async () => {
      void refresher.refresh({ manual: true }).catch(() => {});
      return { status: 202, body: { ok: true } };
    },
    '/api/diagnostics': async () => ({
      body: await buildDiagnostics({ version, dataDir, logFile, store, modules, backups, getFeeds, doors, errorLog, now }),
    }),
  };
  const openRoutes = () => Object.fromEntries(OWN_ROUTES.map((route) => [route.path, guardRoute(/** @type {any} */ ({ ...route, handle: ownHandlers[route.path] }), doors)]));
  let ownRoutes = openRoutes();

  const server = http.createServer(async (req, res) => {
    const countsAsWork = !isLongPollRequest(req);
    working += 1;
    if (countsAsWork) activeWork += 1;
    try {
      await handle(req, res);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof CounterphaseError) {
        const status = { invalid_change: 400, invalid_request: 400, forward_attachments: 422, not_allowed: 403, not_found: 404, conflict: 409, agent_unknown: 403, agent_removed: 403, agent_not_approved: 409, agent_other: 409, unavailable: 503, invalid_json: 400, payload_too_large: 413 }[err.code] || 500;
        errorLog.record(err.code, status);
        return sendJson(res, status, { ok: false, code: err.code, message: err.message });
      }
      errorLog.record('unexpected', 500);
      return sendJson(res, 500, { ok: false, code: 'unexpected', message: 'The server could not complete that request.' });
    } finally {
      working -= 1;
      if (countsAsWork) activeWork -= 1;
    }
  });

  async function handle(req, res) {
    const port = server.address()?.port;
    const expectedHost = `${HOST}:${port}`;
    const localhostHost = `localhost:${port}`;
    const expectedOrigin = `http://${expectedHost}`;
    const { origin } = req.headers;
    const fetchSite = String(req.headers['sec-fetch-site'] || '');
    const fetchMode = String(req.headers['sec-fetch-mode'] || '');
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const replyJson = (status, body, headers = {}) => sendJson(res, status, body, headers, acceptEncoding);

    /**
     * A local-token route that authenticates with the agent register instead of a shared token.
     * The flag is read fresh before and after the body, and one live caller resolver runs before and
     * after the body read: the same approved, unmuted, page-allowed identity must hold both times.
     */
    async function handleAgentLocal(req, res, route) {
      const off = async () => (route.guard ? await route.guard() : null);
      const before = await off();
      if (before) return sendJson(res, before.status, before.body);
      const whoCalls = () => {
        const key = extractAgentEventsToken(req.headers);
        if (typeof key !== 'string' || !key) return null;
        return agents ? agents.identify(key) : null;
      };
      const first = whoCalls();
      if (!first) return sendJson(res, 401, { ok: false, code: 'unauthorized', message: 'Authentication required.' });
      const waits = () => sendJson(res, 403, { ok: false, code: 'agent_not_approved', message: NOT_APPROVED });
      if (!first.agent) return waits();
      if (first.agent.isMuted || first.agent.usesPage !== true) {
        return sendJson(res, 403, { ok: false, code: 'access_denied', message: 'Forbidden.' });
      }
      const body = await readRawBody(req, route.maxBodyBytes);
      const after = await off();
      if (after) return sendJson(res, after.status, after.body);
      const second = whoCalls();
      if (second && !second.agent) return waits();
      if (!second || second.id !== first.id || second.agent.isMuted || second.agent.usesPage !== true) {
        return sendJson(res, 403, { ok: false, code: 'access_denied', message: 'Forbidden.' });
      }
      follow(second.id, res);
      const query = new URL(req.url, expectedOrigin).searchParams;
      const answer = await runAs(second.agent, () => route.handle({ body, query, by: 'agent', agent: second.agent }));
      if (answer.after) res.once('close', answer.after);
      return replyJson(answer.status || 200, answer.body);
    }

    // An exact Origin blocks other sites and other local ports.
    if (origin !== undefined && origin !== expectedOrigin) {
      return sendText(res, 403, 'Forbidden');
    }
    // Redirect exact localhost:<same port> GET/HEAD to 127.0.0.1. The one thing served under localhost is the YouTube
    // frame (youtube-frame.mjs), which holds no data.
    if (port != null && req.headers.host === localhostHost) {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || origin !== undefined) {
        return sendText(res, 403, 'Forbidden');
      }
      const rawUrl = String(req.url || '/');
      if (!rawUrl.startsWith('/') || /[\x00-\x1f\x7f]/.test(rawUrl)) {
        return sendText(res, 403, 'Forbidden');
      }
      if (FRAME_PATH.test(rawUrl.split('?')[0])) {
        res.writeHead(200, frameHeaders(port));
        return res.end(req.method === 'HEAD' ? '' : FRAME_PAGE);
      }
      const location = `${expectedOrigin}${rawUrl}`;
      let parsed;
      try {
        parsed = new URL(location);
      } catch {
        return sendText(res, 403, 'Forbidden');
      }
      if (parsed.origin !== expectedOrigin) {
        return sendText(res, 403, 'Forbidden');
      }
      return sendText(res, 307, '', { Location: location });
    }
    // An exact Host blocks DNS rebinding.
    if (req.headers.host !== expectedHost) {
      return sendText(res, 403, 'Forbidden');
    }
    const rawPath = String(req.url).split('?')[0];
    if (hasUnsafeRawPath(rawPath)) return sendText(res, 403, 'Forbidden');
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, expectedOrigin).pathname);
    } catch {
      return sendText(res, 400, 'Bad Request');
    }

    if (pathname.startsWith('/api/')) {
      if (pause) throw new CounterphaseError('Counterphase is putting your data in place. Try again in a moment.', 'unavailable');
      const featureRoutes = modules?.getRoutes(pathname) || (ownRoutes[pathname] && { [ownRoutes[pathname].method]: ownRoutes[pathname] });
      const route = featureRoutes?.[req.method];
      const method = route?.method || (featureRoutes && Object.keys(featureRoutes).join(', ')) || { [SERVER_API.session]: 'POST', [CONTROL_LAUNCH_PATH]: 'POST', [CONTROL_PHONE_PATH]: 'POST', [CONTROL_SESSION_PATH]: 'POST', [CONTROL_ACCOUNTS_PATH]: 'POST', [CONTROL_STOP_PATH]: 'POST', ...(agents ? { [CONTROL_AGENT_PATH]: 'POST' } : {}), ...(remembered ? REMEMBER_METHODS : {}) }[pathname];
      if (!method) return sendText(res, 404, 'Not found');
      if (req.method !== method) return sendText(res, 405, 'Method Not Allowed', { Allow: method });

      if ([CONTROL_LAUNCH_PATH, CONTROL_SESSION_PATH, CONTROL_ACCOUNTS_PATH, CONTROL_PHONE_PATH, CONTROL_AGENT_PATH, CONTROL_STOP_PATH].includes(pathname)) {
        // For another `counterphase serve` by the same user. Browsers always send Origin on POST.
        if (origin !== undefined || fetchSite || !matches(req.headers[CONTROL_HEADER.toLowerCase()], controlToken)) return denied(res);
        if (pathname === CONTROL_STOP_PATH) {
          res.once('finish', () => process.emit('SIGTERM', 'SIGTERM'));
          return sendJson(res, 200, { ok: true });
        }
        if (pathname === CONTROL_AGENT_PATH) {
          const { program, place } = (await readJson(req)) || {};
          return sendJson(res, 200, { ok: true, ...(await agents.introduce({ key: req.headers[AGENT_HEADER.toLowerCase()], program, place })) });
        }
        return sendJson(res, 200, { ok: true, ...(pathname === CONTROL_LAUNCH_PATH ? { url: launchUrl(agents?.openerFor(req.headers[AGENT_HEADER.toLowerCase()])) } : { token: { [CONTROL_ACCOUNTS_PATH]: terminalToken, [CONTROL_PHONE_PATH]: phoneToken }[pathname] || programToken }) });
      }
      if (route?.auth === 'local-token') {
        if (!isLoopbackAddress(req.socket?.remoteAddress)) return sendText(res, 403, 'Forbidden');
        if (
          origin !== undefined
          || fetchSite
          || (route.agentAuth && Object.keys(req.headers).some((name) => name.startsWith('sec-fetch-')))
          || fetchMode === 'navigate'
          || fetchMode === 'no-cors'
          || req.headers['x-forwarded-for'] !== undefined
          || req.headers.forwarded !== undefined
          || req.headers['x-real-ip'] !== undefined
        ) {
          return sendJson(res, 403, { ok: false, code: 'access_denied', message: 'Forbidden.' });
        }
        if (route.agentAuth) return handleAgentLocal(req, res, route);
        const provided = extractAgentEventsToken(req.headers);
        if (!provided || !route.verifyToken?.(provided)) {
          return sendJson(res, 401, { ok: false, code: 'unauthorized', message: 'Authentication required.' });
        }
        const body = await readJson(req, route.maxBodyBytes);
        const query = new URL(req.url, expectedOrigin).searchParams;
        const answer = await route.handle({ body, query, by: 'agent' });
        if (answer.after) res.once('close', answer.after);
        return replyJson(answer.status || 200, answer.body);
      }
      if ((fetchSite && fetchSite !== 'same-origin') || fetchMode === 'navigate' || fetchMode === 'no-cors') return denied(res);
      if (method === 'POST' && origin !== expectedOrigin) return denied(res);
      if (pathname === SERVER_API.session) {
        const launch = redeemLaunchCode(req.headers[SERVER_API.launchHeader.toLowerCase()]);
        if (!launch) return denied(res);
        await agents?.opened(launch.openedBy);
        return sendJson(res, 200, { ok: true, token });
      }
      const browser = { cookie: req.headers.cookie, port: server.address().port };
      if (pathname === REMEMBER_API.challenge) {
        const challenge = remembered.challenge(browser);
        return challenge ? sendJson(res, 200, { ok: true, challenge }) : denied(res);
      }
      if (pathname === REMEMBER_API.resume) {
        const body = await readJson(req);
        const isKnown = remembered.resume({ ...browser, origin: expectedOrigin, challenge: body?.challenge, signature: body?.signature });
        return isKnown ? sendJson(res, 200, { ok: true, token: resumedToken }) : denied(res);
      }
      const provided = req.headers[SERVER_API.tokenHeader.toLowerCase()];
      const isResumed = matches(provided, resumedToken);
      const isAsk = matches(provided, askToken);
      const isProgram = isAsk || matches(provided, programToken);
      const by = isAsk ? 'ask' : isProgram ? 'agent' : 'person';
      const isTerminal = matches(provided, terminalToken);
      const isPhoneCommand = matches(provided, phoneToken);
      if (!isResumed && !isProgram && !isTerminal && !isPhoneCommand && !matches(provided, token)) return denied(res);
      if (isTerminal && !TERMINAL_PATHS.includes(pathname)) return denied(res);
      if (isPhoneCommand && !PHONE_PATHS.includes(pathname)) return denied(res);
      if (isProgram && Object.values(REMEMBER_API).includes(pathname)) return denied(res);
      if (isResumed && LINK_ONLY_PATHS.includes(pathname)) {
        throw new CounterphaseError(`A remembered browser cannot do this. Open Counterphase with a new link, then try again. Ask your agent, or ${runIt(commandFor('open'))}`, 'conflict');
      }

      if (route) {
        const query = new URL(req.url, expectedOrigin).searchParams;
        const revision = req.headers[SERVER_API.revisionHeader.toLowerCase()];
        const omitBodies = req.headers[SERVER_API.bodiesHeader.toLowerCase()] === 'omitted';
        const rawProto = req.headers[SERVER_API.protocolHeader.toLowerCase()] || query.get('v') || '1';
        const protocolVersion = Number.parseInt(String(rawProto), 10) || 1;
        // The gate. Every program outside comes past here, and Ask, AI jobs and the page do not. Without the person's yes it
        // reads and changes nothing, also one without a name. A route that has to work earlier says `beforeApproval` itself.
        const whoCalls = () => {
          if (!isProgram || isAsk) return null;
          const known = agents ? agents.identify(req.headers[AGENT_HEADER.toLowerCase()]) : null;
          if (!known?.agent && !route.beforeApproval) throw new CounterphaseError(NOT_APPROVED, 'agent_not_approved');
          return known;
        };
        // Before anything is read, and once more after it: the person can remove an agent in between.
        whoCalls();
        const body = method === 'POST' && pathname !== SERVER_API.refresh ? await readJson(req, route.maxBodyBytes) : undefined;
        const caller = whoCalls();
        if (caller) follow(caller.id, res);
        const connection = new AbortController();
        if (res.destroyed) connection.abort();
        else res.once('close', () => connection.abort());
        const answer = await runAs(caller?.agent ?? null, () => route.handle({ body, query, by, revision, omitBodies, protocolVersion, signal: connection.signal }));
        if (answer.after) res.once('close', answer.after);
        return replyJson(answer.status || 200, answer.body);
      }
      if (pathname === REMEMBER_API.status) return sendJson(res, 200, { ok: true, ...remembered.status(browser) });
      if (pathname === REMEMBER_API.remember) {
        const cookie = await remembered.remember({ ...browser, publicKey: (await readJson(req))?.publicKey });
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
      }
      if (pathname === REMEMBER_API.forget) return sendJson(res, 200, { ok: true }, { 'Set-Cookie': await remembered.forgetAll(browser.port) });
      return sendText(res, 404, 'Not found');
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    if (fetchSite === 'cross-site' && fetchMode !== 'navigate') return sendText(res, 403, 'Forbidden');
    // Counterphase has no service worker. One that another program left at this address removes itself.
    if (req.headers['service-worker'] === 'script') return send(res, req, MIME['.js'], REMOVE_SERVICE_WORKER);
    if (pathname === SERVER_MODE_PATH) return send(res, req, MIME['.js'], modeModule);
    // The answer holds nothing, and what was in the address does not stay in the history.
    if (req.method === 'GET' && fetchMode === 'navigate' && !pause) {
      const landed = modules?.land(pathname, new URL(req.url, expectedOrigin).searchParams);
      // A tab that a sign-in opened has no access, so it only says what happened, and the page that started it shows the rest.
      if (landed instanceof Promise) return sendText(res, 200, await landed);
      if (landed) return sendText(res, 303, 'Back to Counterphase.', { Location: '/' });
    }
    const asset = resolveAllowedAssetPath(pathname);
    if (asset === 'forbidden') return sendText(res, 403, 'Forbidden');
    const file = asset && (await readAsset(asset));
    const nearest = !file && fetchMode === 'navigate' && nearestPlace(pathname);
    if (nearest) return sendText(res, 302, 'This page is somewhere else.', { Location: nearest });
    if (!file) return sendText(res, 404, 'Not found');
    const { data, cacheable } = file;
    const type = MIME[path.extname(asset)];
    if (cacheable) return sendStaticAsset(res, req, type, data);
    if (asset !== 'index.html') return send(res, req, type, data);
    return send(res, req, type, serverIndexHtml(data.toString('utf8'), port), pageHeaders(port));
  }

  function follow(id, res) {
    const all = answering.get(id) || new Set();
    answering.set(id, all.add(res));
    res.once('close', () => {
      all.delete(res);
      if (!all.size && answering.get(id) === all) answering.delete(id);
    });
  }

  function launchUrl(openedBy = '') {
    return `http://${HOST}:${server.address().port}/#cap=${createLaunchCode(openedBy)}`;
  }

  return {
    server,
    controlToken,
    askToken,
    launchUrl,
    /** @param {number} port */
    listen(port) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, HOST, () => {
          server.off('error', reject);
          resolve(server.address().port);
        });
      });
    },
    /** Nothing new is answered from now on. Waits a moment for what is being answered. */
    async pause() {
      pause = true;
      for (let tries = 0; working > 0 && tries < 60; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    },
    /** The same address and the same access, with other data behind it. @param {Pick<Parameters<typeof createLiveServer>[0], 'store' | 'doors' | 'refresher' | 'getFeeds' | 'modules' | 'remembered' | 'agents'>} next */
    resume(next) {
      ({ store, doors, refresher, getFeeds, modules, remembered, agents } = next);
      store?.setIdleCheck?.(() => activeWork === 0);
      unfollow?.();
      unfollow = agents?.whenRemoved(endAnswers);
      delta = createDeltaTracker();
      trimListItem = createBodyTrimmer();
      pendingPersonBuild = null;
      ownRoutes = openRoutes();
      pause = false;
    },
    close() {
      store?.setIdleCheck?.(() => true);
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

async function readAsset(relativePath) {
  try {
    const root = await fs.realpath(WEB_ROOT);
    const file = await fs.realpath(path.join(root, relativePath));
    if (!file.startsWith(root + path.sep) || !MIME[path.extname(file)]) return null;
    const data = await fs.readFile(file);
    return {
      data: /\.m?js$/.test(relativePath) ? plainScript(data) : data,
      // Cache only scripts and styles in the existing public asset tree, excluding symlink aliases.
      cacheable: file === path.join(root, relativePath) && /\.(?:js|mjs|css)$/.test(relativePath),
    };
  } catch {
    return null;
  }
}

/**
 * One letter outside Latin-1, such as a dash in a comment, makes a browser keep the whole script at two bytes a letter.
 * Written as escapes such letters mean the same, and the page needs about 5 MB less. Not after a backslash and not in raw
 * text, where an escape means something else: then the script stays as it is.
 * @param {Buffer} data
 */
export function plainScript(data) {
  const text = data.toString('utf8');
  if (!/[^\x00-\xff]/.test(text) || /\\[^\x00-\x7f]|String\.raw/.test(text)) return data;
  return Buffer.from(text.replace(/[^\x00-\x7f]/g, (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`));
}

/** The page on disk keeps the demo's offline policy. Only this served copy may call its own server. */
export function serverIndexHtml(html, port) {
  if (!html.includes("connect-src 'none'")) throw new Error('Unexpected index.html');
  return html
    .replace("connect-src 'none'", `connect-src 'self'; ${MEDIA_AND_FRAMES}${port ? ` http://localhost:${port}` : ''}`)
    .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
    .replace('<title>Counterphase — Web Demo Client</title>', '<title>Counterphase</title>')
    .replace('Counterphase Web Demo requires', 'Counterphase requires');
}

function greeting(at) {
  const hour = new Date(at).getHours();
  return hour < 5 || hour >= 23 ? 'A quiet hour' : hour >= 18 ? 'Good evening' : hour < 12 ? 'Good morning' : 'Good afternoon';
}

function glance({ items, feeds, failing, refreshing, frontPage }) {
  const feedItems = items.filter((item) => ['reading', 'podcast', 'video', 'social'].includes(item.kind) && item.status === 'active' && !item.hiddenBy);
  const active = feeds.length ? feedItems : items.filter((item) => ['mail', 'reading', 'podcast', 'video', 'social'].includes(item.kind) && item.status === 'active' && !item.hiddenBy);
  const unread = active.filter((item) => !item.read).length;
  const problem = failing.length
    ? ` ${failing.length === 1 ? `${failing[0].title} could` : `${failing.length} sources could`} not be refreshed.`
    : '';
  if (!feeds.length) {
    return active.length || problem ? `${unread} unread.${problem}` : 'You have no sources yet. Add one under Sources, or ask your agent to set up Counterphase.';
  }
  const feedCount = `${feeds.length} ${feeds.length === 1 ? 'feed' : 'feeds'}`;
  if (!active.length && refreshing) return `Fetching ${feedCount}. New items appear here in a moment.`;
  const isPicked = frontPage && frontPage.top.length + frontPage.more.length < unread;
  return `${isPicked ? `Picked for you from ${unread} unread in ${feedCount}` : `${unread} unread from ${feedCount}`}.${problem}`;
}

function denied(res) {
  return sendJson(res, 403, {
    ok: false,
    code: 'access_denied',
    message: `This page has no access. ${reopenInstruction(null)}`,
  });
}

/** The app's own page may also frame, and let play, the YouTube frame under localhost on this port. */
function pageHeaders(port) {
  const frame = `http://localhost:${port}`;
  return {
    'Content-Security-Policy': SECURITY_HEADERS['Content-Security-Policy'].replace('frame-src https:', `frame-src https: ${frame}`),
    'Permissions-Policy': SECURITY_HEADERS['Permissions-Policy'].replace(/\)$/, ` "${frame}")`),
  };
}

function send(res, req, type, body, headers = {}) {
  res.writeHead(200, { ...SECURITY_HEADERS, ...headers, 'Content-Type': type });
  res.end(req.method === 'HEAD' ? '' : body);
}

function sendStaticAsset(res, req, type, data) {
  const etag = '"' + crypto.createHash('sha256').update(data).digest('hex') + '"';
  const condition = req.headers['if-none-match']?.trim() || '';
  const tags = condition.match(/"[^"]*"/g) || [];
  const unchanged = condition === '*' || tags.includes(etag);
  res.writeHead(unchanged ? 304 : 200, {
    ...SECURITY_HEADERS,
    'Cache-Control': 'private, no-cache',
    'Content-Type': type,
    ETag: etag,
    Vary: 'Origin, Sec-Fetch-Site, Sec-Fetch-Mode, Service-Worker',
  });
  res.end(unchanged || req.method === 'HEAD' ? undefined : data);
}

function sendText(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

/** Negotiates `br` or `gzip` from an `Accept-Encoding` header, honouring quality weights and `q=0` exclusions. */
export function chooseEncoding(acceptEncoding) {
  if (typeof acceptEncoding !== 'string' || !acceptEncoding.trim()) return null;
  const qValues = new Map();
  for (const part of acceptEncoding.split(',')) {
    const pieces = part.split(';').map((piece) => piece.trim()).filter(Boolean);
    if (!pieces.length) continue;
    const rawName = pieces[0].toLowerCase();
    const name = rawName === 'x-gzip' ? 'gzip' : rawName;
    if (name !== 'br' && name !== 'gzip' && name !== '*') continue;
    let q = 1;
    let valid = true;
    for (let i = 1; i < pieces.length; i += 1) {
      const match = /^q\s*=\s*([01](?:\.\d{0,3})?)$/i.exec(pieces[i]);
      if (!match) continue;
      const parsed = Number(match[1]);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        valid = false;
        break;
      }
      q = parsed;
    }
    if (!valid) continue;
    const prev = qValues.get(name);
    if (prev === undefined || q > prev) qValues.set(name, q);
  }
  const wildcard = qValues.has('*') ? qValues.get('*') : 0;
  const brQ = qValues.has('br') ? qValues.get('br') : wildcard;
  const gzipQ = qValues.has('gzip') ? qValues.get('gzip') : wildcard;
  if (brQ <= 0 && gzipQ <= 0) return null;
  return brQ >= gzipQ ? 'br' : 'gzip';
}

function mergeVary(existing, token) {
  if (!existing) return token;
  const values = String(existing).split(',').map((one) => one.trim()).filter(Boolean);
  if (values.some((one) => one.toLowerCase() === token.toLowerCase())) return existing;
  return `${existing}, ${token}`;
}

async function sendJson(res, status, body, headers = {}, acceptEncoding = '') {
  const raw = Buffer.from(JSON.stringify(body), 'utf8');
  const encoding = raw.length >= MIN_COMPRESS_BYTES ? chooseEncoding(acceptEncoding) : null;
  const baseHeaders = {
    ...SECURITY_HEADERS,
    'Content-Type': MIME['.json'],
    ...headers,
    ...(raw.length >= MIN_COMPRESS_BYTES ? { Vary: mergeVary(headers.Vary, 'Accept-Encoding') } : {}),
  };
  if (encoding) {
    const compressed = encoding === 'br'
      ? await brotliCompressAsync(raw, BROTLI_OPTIONS)
      : await gzipAsync(raw, GZIP_OPTIONS);
    if (res.destroyed || res.writableEnded) return;
    if (compressed.length < raw.length) {
      res.writeHead(status, {
        ...baseHeaders,
        'Content-Encoding': encoding,
        'Content-Length': String(compressed.length),
      });
      res.end(compressed);
      return;
    }
  }
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { ...baseHeaders, 'Content-Length': String(raw.length) });
  res.end(raw);
}

/**
 * Reads the whole request body as text, up to `maxBytes`. Returns null when it was larger, so that a
 * JSON-RPC transport can answer with its own error object instead of an HTTP status. Keeps draining.
 */
async function readRawBody(req, maxBytes) {
  return new Promise((resolve) => {
    let chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total <= maxBytes) chunks.push(chunk);
      else {
        chunks = [];
        tooLarge = true;
      }
    });
    req.on('end', () => resolve(tooLarge ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  // A JSON content type cannot be sent cross-site without a preflight, which this server never allows.
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new CounterphaseError('Expected JSON.', 'invalid_json');
  }
  const text = await new Promise((resolve, reject) => {
    let chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total <= maxBytes) chunks.push(chunk);
      else {
        // Keep reading and discarding. Closing the request here can leave the page waiting for the answer.
        chunks = [];
        reject(new CounterphaseError('That change is too large.', 'payload_too_large'));
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new CounterphaseError('Expected JSON.', 'invalid_json');
  }
}
