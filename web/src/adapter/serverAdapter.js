import { cloneData, SERVER_KINDS, VALID_STATUSES } from './contract.js';

export const SERVER_SNAPSHOT_FORMAT = 'counterphase-server-snapshot-1';
export const SERVER_PROTOCOL_VERSION = 2;
export const SERVER_API = Object.freeze({
  session: '/api/session',
  items: '/api/items',
  itemBody: '/api/item/body',
  bodyMatches: '/api/items/body-matches',
  state: '/api/items/state',
  refresh: '/api/refresh',
  launchHeader: 'X-Counterphase-Launch',
  tokenHeader: 'X-Counterphase-Token',
  revisionHeader: 'X-Counterphase-Revision',
  bodiesHeader: 'X-Counterphase-Item-Bodies',
  protocolHeader: 'X-Counterphase-Protocol',
});
const TOKEN_STORAGE_KEY = 'counterphase.web.server.token.v1';
const STATE_FIELDS = ['status', 'saved', 'pinned', 'briefDay', 'read', 'savedBucket', 'userNote', 'sectionChoice'];
const stateValue = (item, field) => field === 'briefDay' || field === 'sectionChoice' || field === 'savedBucket' ? item[field] ?? '' : item[field];
/** What saving compares: the fields that are sent, and for a note its words. Not a copy of the whole item. */
function keptOf(item) {
  const kept = { kind: item.kind };
  if (item.kind === 'note') Object.assign(kept, { title: item.title, body: item.body });
  for (const field of STATE_FIELDS) if (Object.hasOwn(item, field)) kept[field] = item[field];
  return kept;
}
const MAX_CHANGES_PER_REQUEST = 500;
/** Changes from which the server learns, so that the order of the lists can be another one. Opening an item is none. */
const TEACHES = ['status', 'saved', 'pinned', 'briefDay', 'userNote'];
// Browsers limit the body of a request that may outlive the page.
const KEEPALIVE_LIMIT = 60_000;

export class ServerAdapterError extends Error {
  /**
   * @param {string} message
   * @param {'access_denied' | 'unreachable' | 'rejected' | 'invalid_snapshot' | 'forward_attachments'} code
   */
  constructor(message, code) {
    super(message);
    this.name = 'ServerAdapterError';
    this.code = code;
  }
}

/**
 * Exchange the one-time launch code for this run's token. The token stays in this tab's
 * sessionStorage, so a reload works and other tabs and sites cannot read it.
 *
 * @param {{ launchCode: string | null, storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null, fetchFn?: typeof fetch,
 *   resume?: () => Promise<string | null>, onAccessLost?: (message: string) => void }} options   `resume` lets a remembered browser in without a link
 * @returns {Promise<string | null>}
 */
export async function openServerSession({ launchCode, storage = null, resume = async () => null, fetchFn = (...args) => globalThis.fetch(...args) }) {
  const keep = (token) => {
    try {
      if (token) storage?.setItem(TOKEN_STORAGE_KEY, token);
    } catch {
      // The session still works until this tab is reloaded.
    }
    return token;
  };
  if (launchCode) {
    try {
      const response = await fetchFn(SERVER_API.session, request('POST', { [SERVER_API.launchHeader]: launchCode }));
      const body = response.ok ? await response.json() : null;
      if (typeof body?.token === 'string') return keep(body.token);
    } catch {
      // A used link can still belong to a tab that already has access.
    }
  }
  try {
    const token = storage?.getItem(TOKEN_STORAGE_KEY);
    if (token) return token;
  } catch {
    // Continue without it.
  }
  return keep(await resume());
}

function request(method, headers, body) {
  return {
    method,
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    headers: { Accept: 'application/json', ...headers },
    ...(body === undefined ? {} : { body, keepalive: body.length < KEEPALIVE_LIMIT }),
  };
}

/**
 * Writable DataAdapter for `counterphase serve`.
 *
 * Only changed fields are sent, so two open tabs do not overwrite each other. Unsent changes are
 * kept and retried with the next save or refresh.
 *
 * @param {{ token: string | null, fetchFn?: typeof fetch, resume?: () => Promise<string | null>, onAccessLost?: (message: string) => void, onTaught?: () => void }} options
 *   `resume` gets a new token for a remembered browser, after the server was restarted
 * @returns {import('./contract.js').DataAdapter & { sync: Function, requestRefresh: Function, hasUnsavedChanges: () => boolean }}
 */
export function createServerAdapter({
  token: firstToken,
  resume = async () => null,
  fetchFn = (...args) => globalThis.fetch(...args),
  omitBodies = true,
  protocolVersion = SERVER_PROTOCOL_VERSION,
  onBuildId = null,
  onAccessLost = null,
  /** The server has a change that it learns from. */
  onTaught = null,
}) {
  let token = firstToken;
  let revision = '';
  let itemsRevision = '';
  let modulesRevision = '';
  /** @type {Record<string, any>} */
  let baseModules = {};
  /** @type {any[]} */
  let baseNeeds = [];
  let syncRequest = 0;
  let latestSync = 0;
  /** What the server is known to have, or has been sent. */
  let base = new Map();
  let pendingChanges = new Map();
  let pendingNotes = new Map();
  let pendingDeletes = new Set();
  let saveSeq = 0;
  let sending = null;

  const info = Object.freeze({
    id: 'counterphase-server',
    mode: /** @type {'server'} */ ('server'),
    isLive: true,
    label: 'On this computer',
    detail: 'Public feeds fetched by Counterphase on this computer. What you save, finish and write stays here.',
  });

  async function call(path, options, isRepeated = false) {
    if (!token) {
      const message = 'This page needs a new link to show your feeds.';
      onAccessLost?.(message);
      throw new ServerAdapterError(message, 'access_denied');
    }
    let response;
    try {
      response = await fetchFn(path, { ...options, headers: { ...options.headers, [SERVER_API.tokenHeader]: token } });
    } catch {
      if (options?.signal?.aborted) throw new ServerAdapterError('Request cancelled.', 'aborted');
      throw new ServerAdapterError('Counterphase is not running on this computer.', 'unreachable');
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      // Handled below.
    }
    if (response.ok && body) return body;
    if (response.status === 403 && !isRepeated) {
      const next = await resume();
      if (next) {
        token = next;
        return call(path, options, true);
      }
    }
    if (response.status === 403) {
      const message = 'This page no longer has access and needs a new link.';
      if (body?.code === 'access_denied') onAccessLost?.(message);
      throw new ServerAdapterError(message, 'access_denied');
    }
    if (response.status === 422 && body?.code === 'forward_attachments') {
      throw new ServerAdapterError(String(body.message || 'Couldn’t add the original attachments.').slice(0, 200), 'forward_attachments');
    }
    if ([400, 409, 413].includes(response.status)) {
      throw new ServerAdapterError(String(body?.message || 'The change was refused.').slice(0, 200), 'rejected');
    }
    throw new ServerAdapterError(String(body?.message || 'The server had a problem.').slice(0, 200), 'unreachable');
  }

  const post = (path, payload) => call(path, request('POST', { 'Content-Type': 'application/json' }, JSON.stringify(payload)));

  function hasUnsavedChanges() {
    return pendingChanges.size + pendingNotes.size + pendingDeletes.size > 0;
  }

  function flush() {
    sending ||= sendPending().finally(() => {
      sending = null;
    });
    return sending;
  }

  async function sendPending() {
    while (hasUnsavedChanges()) {
      const notes = [...pendingNotes.values()].slice(0, 1);
      const deletes = [...pendingDeletes].slice(0, MAX_CHANGES_PER_REQUEST);
      // A note goes alone, so a refused one cannot hold back the rest.
      const changes = notes.length || deletes.length ? [] : [...pendingChanges.values()].slice(0, MAX_CHANGES_PER_REQUEST);
      const drop = () => {
        for (const note of notes) if (pendingNotes.get(note.id) === note) pendingNotes.delete(note.id);
        for (const id of deletes) pendingDeletes.delete(id);
        for (const change of changes) {
          const latest = pendingChanges.get(change.id);
          if (latest === change) pendingChanges.delete(change.id);
        }
      };
      try {
        await post(SERVER_API.state, { changes, notes, deletedNotes: deletes });
        drop();
        if (changes.some((change) => TEACHES.some((field) => Object.hasOwn(change, field)))) onTaught?.();
      } catch (err) {
        // Sending refused data again cannot succeed.
        if (err.code === 'rejected') {
          drop();
          revision = '';
          itemsRevision = '';
          modulesRevision = '';
          baseModules = {};
          baseNeeds = [];
        }
        throw err;
      }
    }
  }

  async function fetchSnapshot(knownRevision, knownItems = itemsRevision, knownModules = modulesRevision) {
    const path = knownItems
      ? `${SERVER_API.items}?itemsRevision=${encodeURIComponent(knownItems)}&delta=1${knownModules ? `&modulesRevision=${encodeURIComponent(knownModules)}` : ''}`
      : SERVER_API.items;
    const headers = {
      ...(knownRevision ? { [SERVER_API.revisionHeader]: knownRevision } : {}),
      ...(omitBodies ? { [SERVER_API.bodiesHeader]: 'omitted' } : {}),
      ...(protocolVersion ? { [SERVER_API.protocolHeader]: String(protocolVersion) } : {}),
    };
    const body = await call(path, request('GET', headers));
    if (body.format !== SERVER_SNAPSHOT_FORMAT || typeof body.revision !== 'string') throw invalidSnapshot();
    if (typeof body.buildId === 'string' && body.buildId) onBuildId?.(body.buildId);
    if (body.unchanged === true) return null;
    if (body.modulesDelta !== undefined) {
      const md = body.modulesDelta;
      if (!knownModules || !md || typeof md !== 'object' || !md.changed || typeof md.changed !== 'object' || !Array.isArray(md.removed)) {
        throw invalidSnapshot();
      }
    }
    if (body.items !== undefined) {
      if (!Array.isArray(body.items) || !body.items.every(isClientItem)) throw invalidSnapshot();
    } else if (body.itemsDelta !== undefined) {
      if (!knownItems || !isItemsDelta(body.itemsDelta)) throw invalidSnapshot();
    } else if (!knownItems || body.itemsRevision !== knownItems) {
      throw invalidSnapshot();
    }
    return body;
  }

  function accept(body) {
    revision = body.revision;
    itemsRevision = typeof body.itemsRevision === 'string' ? body.itemsRevision : '';
    modulesRevision = typeof body.modulesRevision === 'string' ? body.modulesRevision : '';
    if (body.modules !== undefined) {
      baseModules = body.modules && typeof body.modules === 'object' ? { ...body.modules } : {};
    } else if (body.modulesDelta !== undefined) {
      const merged = { ...baseModules };
      for (const key of body.modulesDelta.removed) delete merged[key];
      Object.assign(merged, body.modulesDelta.changed);
      baseModules = merged;
      body = { ...body, modules: merged };
    }
    if (Array.isArray(body.needs)) {
      baseNeeds = body.needs;
    } else if (body.modules !== undefined && body.modulesDelta === undefined) {
      baseNeeds = [];
    }
    if (body.items) {
      base = new Map(body.items.map((item) => [item.id, keptOf(item)]));
    } else if (body.itemsDelta) {
      for (const id of body.itemsDelta.removed) base.delete(id);
      for (const item of body.itemsDelta.upserted) base.set(item.id, keptOf(item));
    }
    return {
      info,
      version: typeof body.version === 'string' ? body.version : null,
      buildId: typeof body.buildId === 'string' ? body.buildId : null,
      openCommand: typeof body.openCommand === 'string' ? body.openCommand : null,
      greeting: String(body.greeting || ''),
      briefDateLabel: String(body.briefDateLabel || ''),
      atAGlance: String(body.atAGlance || ''),
      refreshing: Boolean(body.refreshing),
      ai: body.modules?.ai || null,
      people: body.modules?.people || null,
      // The notice on the page is about both.
      mail: withList(addUp(body.modules?.mail, body.modules?.calendar), body.modules?.mail),
      layout: body.modules?.layout || null,
      phone: body.modules?.phone || null,
      speech: body.modules?.speech || null,
      calendar: body.modules?.calendar || null,
      reminders: body.modules?.reminders || null,
      taskApps: body.modules?.['task-apps'] || null,
      tracking: body.modules?.tracking || null,
      reading: body.modules?.reading || null,
      keep: body.modules?.keep || null,
      rules: body.modules?.rules || null,
      chosen: body.chosen ? cloneData(body.chosen) : null,
      checks: Array.isArray(body.checks) ? cloneData(body.checks) : [],
      health: body.health ? cloneData(body.health) : null,
      needs: cloneData(baseNeeds),
      brief: body.modules?.brief || null,
      journal: body.modules?.journal || null,
      knowledge: body.modules?.knowledge || null,
      // `mail` above counts both together.
      start: body.modules?.start ? { ...body.modules.start, mail: body.modules.mail || null, calendar: body.modules.calendar || null, signIn: body.modules['sign-in']?.available || null } : null,
      // Which of Google and Microsoft can be signed in with here. Nothing about the registrations themselves.
      signIn: body.modules?.['sign-in']?.available || null,
      trending: body.modules?.trending || null,
      updates: body.modules?.updates || null,
      sources: body.modules?.sources || null,
      socialActions: body.modules?.['social-actions'] || null,
      ask: body.modules?.ask || null,
      page: body.modules?.page || null,
      progress: body.modules?.progress || null,
      work: body.modules?.work?.tasks ? body.modules.work : null,
      messages: body.modules?.messages?.list ? body.modules.messages : null,
      sessions: body.modules?.sessions?.sources ? body.modules.sessions : null,
      x: body.modules?.x || null,
      agents: body.modules?.agents?.list ? body.modules.agents : null,
      // Read from the answer just now, and kept nowhere else here, so it needs no copy.
      items: body.items,
      ...(body.itemsDelta ? { itemsDelta: body.itemsDelta } : {}),
    };
  }

  /**
   * Fetch newer items. Returns null when nothing changed.
   * A change made during the download wins, and the download is repeated.
   */
  async function sync({ force = false } = {}) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await flush();
      const seq = saveSeq;
      const baseItemsRev = itemsRevision;
      const baseModulesRev = modulesRevision;
      const requestId = ++syncRequest;
      const body = await fetchSnapshot(force || attempt > 0 ? '' : revision, baseItemsRev, baseModulesRev);
      // A delayed poll cannot replace newer state or an acknowledged archive.
      if (requestId < latestSync) return null;
      if (seq !== saveSeq) continue;
      // A delta was computed relative to the base revisions captured when the request was sent.
      // If another response advanced local state in the meantime, discard and retry from the current base.
      const hasItemDelta = Boolean(body && body.items === undefined && (body.itemsDelta !== undefined || body.itemsRevision !== undefined));
      const hasModulesDelta = Boolean(body && body.modules === undefined && body.modulesDelta !== undefined);
      if ((hasItemDelta && itemsRevision !== baseItemsRev) || (hasModulesDelta && modulesRevision !== baseModulesRev)) {
        continue;
      }
      latestSync = requestId;
      return body && accept(body);
    }
    return null;
  }

  async function load() {
    revision = '';
    itemsRevision = '';
    modulesRevision = '';
    baseModules = {};
    baseNeeds = [];
    return (await sync({ force: true })) || accept(await fetchSnapshot('', '', ''));
  }

  return {
    getInfo: () => info,
    load,
    sync,
    flush,
    hasUnsavedChanges,
    discardPendingSnapshots() {
      latestSync = syncRequest + 1;
    },
    /** How many polls have been asked until now, for `discardSnapshotsUpTo`. */
    snapshotMark: () => syncRequest,
    /** The polls asked up to `mark` are older than a change the server has answered since, and are not used when they come. */
    discardSnapshotsUpTo(mark) {
      latestSync = Math.max(latestSync, mark + 1);
    },
    async requestRefresh() {
      await call(SERVER_API.refresh, request('POST', {}));
    },
    fetchItemBody(id, options) {
      return call(`${SERVER_API.itemBody}?id=${encodeURIComponent(id)}`, { ...request('GET', {}), ...options });
    },
    findBodyMatches(query, options) {
      return call(`${SERVER_API.bodyMatches}?q=${encodeURIComponent(query)}`, { ...request('GET', {}), ...options });
    },
    /** Ask one server feature. Without `payload` this only reads. */
    callFeature: (path, payload, options) => (
      payload === undefined
        ? call(path, { ...request('GET', {}), ...options })
        : call(path, { ...request('POST', { 'Content-Type': 'application/json' }, JSON.stringify(payload)), ...options })
    ),
    /** Like callFeature, with the cookie of a remembered browser. */
    callSession: (path, payload) => call(path, { ...(payload === undefined ? request('GET', {}) : request('POST', { 'Content-Type': 'application/json' }, JSON.stringify(payload))), credentials: 'same-origin' }),
    async saveItems(items) {
      saveSeq += 1;
      const nextBase = new Map();
      for (const item of items) {
        const known = base.get(item.id);
        nextBase.set(item.id, keptOf(item));
        if (item.kind === 'note') {
          if (known && sameFields(known, item, ['title', 'body', ...STATE_FIELDS])) continue;
          pendingDeletes.delete(item.id);
          pendingNotes.set(item.id, { id: item.id, title: item.title, body: item.body, ...(item.basedOn ? { basedOn: item.basedOn } : {}), ...pickState(item) });
        } else if (known) {
          const changed = STATE_FIELDS.filter((field) => stateValue(item, field) !== undefined && stateValue(item, field) !== stateValue(known, field));
          if (!changed.length) continue;
          pendingChanges.set(item.id, {
            ...pendingChanges.get(item.id),
            id: item.id,
            ...Object.fromEntries(changed.map((field) => [field, stateValue(item, field)])),
          });
        }
      }
      for (const [id, known] of base) {
        if (known.kind === 'note' && !nextBase.has(id)) {
          pendingNotes.delete(id);
          pendingDeletes.add(id);
        }
      }
      base = nextBase;
      await flush();
    },
    // There is nothing to reset. Reload what the server has.
    reset: load,
  };
}

/** Each mail account by itself, for the list of mail. */
const withList = (mail, own) => (mail && Array.isArray(own?.list) ? { ...mail, list: cloneData(own.list), ...(typeof own.contentRevision === 'string' ? { contentRevision: own.contentRevision } : {}), missingAccounts: own.missingAccounts === true, readLater: cloneData(own.readLater || []), sorting: cloneData(own.sorting || {}), changes: own.changes || {}, writing: cloneData(own.writing || []), settings: own.settings || {} } : mail);

function addUp(...parts) {
  const known = parts.filter(Boolean);
  const sum = (name) => known.reduce((total, part) => total + (part[name] || 0), 0);
  return known.length ? { accounts: sum('accounts'), needAttention: sum('needAttention') } : null;
}

function pickState(item) {
  return Object.fromEntries(STATE_FIELDS.filter((field) => item[field] !== undefined).map((field) => [field, stateValue(item, field)]));
}

function sameFields(a, b, fields) {
  return fields.every((field) => (field === 'briefDay' ? (a[field] ?? '') === (b[field] ?? '') : a[field] === b[field]));
}

function invalidSnapshot() {
  return new ServerAdapterError('The server sent an answer this page cannot read. Reload the page.', 'invalid_snapshot');
}

function isItemsDelta(delta) {
  return (
    delta && typeof delta === 'object' &&
    Array.isArray(delta.upserted) && delta.upserted.every(isClientItem) &&
    Array.isArray(delta.removed) && delta.removed.every((id) => typeof id === 'string') &&
    (delta.order === undefined || (Array.isArray(delta.order) && delta.order.every((id) => typeof id === 'string'))) &&
    (delta.orderMoves === undefined || (Array.isArray(delta.orderMoves) && delta.orderMoves.every((move) => Array.isArray(move) && move.length === 2 && typeof move[0] === 'string' && Number.isInteger(move[1]) && move[1] >= 0)))
  );
}

function isClientItem(item) {
  return (
    item && typeof item === 'object' && SERVER_KINDS.includes(item.kind) && VALID_STATUSES.includes(item.status) &&
    ['id', 'title', 'gist', 'body', 'author', 'sourceLabel', 'avatarInitials', 'avatarTone', 'timestampLabel'].every(
      (field) => typeof item[field] === 'string',
    ) &&
    Array.isArray(item.chips) && item.chips.every((chip) => typeof chip?.label === 'string')
  );
}
