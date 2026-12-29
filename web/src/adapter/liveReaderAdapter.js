import { cloneData } from './contract.js';
import { MAX_SNAPSHOT_BYTES, parseCounterphaseSnapshot } from './snapshotImport.js';

export const LIVE_CAPABILITY_HEADER = 'X-Counterphase-Reader-Cap';
export const LIVE_SNAPSHOT_PATH = '/api/live/snapshot';
export const LIVE_DISCONNECT_PATH = '/api/live/disconnect';
export const LIVE_REFRESH_INTERVAL_MS = 60_000;

const CAPABILITY_RE = /^[A-Za-z0-9_-]{16,128}$/;

export class LiveReaderDisconnectError extends Error {
  /**
   * @param {{ code: string, title: string, userMessage: string, status?: number }} details
   */
  constructor({ code, title, userMessage, status = 0 }) {
    super(userMessage);
    this.name = 'LiveReaderDisconnectError';
    this.code = code;
    this.title = title;
    this.userMessage = userMessage;
    this.status = status;
  }
}

/**
 * Map a live reader failure code to safe, clear user-facing disconnect copy.
 * Never echoes tokens or raw snapshot bodies.
 *
 * @param {string} code
 * @param {string} [overrideMessage]
 * @param {number} [status]
 */
export function makeLiveDisconnectError(code, overrideMessage = '', status = 0) {
  const safeOverride =
    typeof overrideMessage === 'string' && overrideMessage.trim().length > 0
      ? overrideMessage.trim().slice(0, 240)
      : '';

  switch (code) {
    case 'missing_capability':
      return new LiveReaderDisconnectError({
        code: 'missing_capability',
        title: 'Live reader session requires a fresh launch',
        userMessage:
          'For privacy, the tab capability is cleared from the URL on load and never stored in browser storage. Start a new live reader session from Counterphase on your Mac.',
        status,
      });
    case 'access_lost':
    case 'invalid_capability':
      return new LiveReaderDisconnectError({
        code: 'access_lost',
        title: 'Live reader access ended',
        userMessage:
          'Access expired or was revoked in Counterphase on your Mac. All reader data has been cleared from browser memory.',
        status,
      });
    case 'user_disconnected':
      return new LiveReaderDisconnectError({
        code: 'user_disconnected',
        title: 'Disconnected from Counterphase',
        userMessage:
          'Live reader data has been cleared from browser memory and the local session was stopped.',
        status,
      });
    case 'upstream_stopped':
    case 'bridge_stopped':
      return new LiveReaderDisconnectError({
        code: 'stopped',
        title: 'Local reader stopped',
        userMessage:
          'Counterphase on this Mac or the local live reader bridge stopped responding. All reader data has been cleared from browser memory.',
        status,
      });
    case 'upstream_timeout':
      return new LiveReaderDisconnectError({
        code: 'upstream_timeout',
        title: 'Local reader timed out',
        userMessage:
          'Counterphase on this Mac took too long to respond. All reader data has been cleared from browser memory.',
        status,
      });
    case 'snapshot_too_large':
      return new LiveReaderDisconnectError({
        code: 'snapshot_too_large',
        title: 'Live snapshot exceeded size limit',
        userMessage:
          safeOverride ||
          'The snapshot exceeded the 5.0 MB safety limit. All reader data has been cleared from browser memory.',
        status,
      });
    case 'upstream_redirect':
      return new LiveReaderDisconnectError({
        code: 'upstream_redirect',
        title: 'Live reader refused redirect',
        userMessage:
          'Refused an unexpected redirect from the local reader. All reader data has been cleared from browser memory.',
        status,
      });
    case 'invalid_snapshot':
      return new LiveReaderDisconnectError({
        code: 'invalid_snapshot',
        title: 'Live snapshot could not be validated',
        userMessage:
          safeOverride ||
          'The local snapshot failed safety validation. All reader data has been cleared from browser memory.',
        status,
      });
    default:
      return new LiveReaderDisconnectError({
        code: code || 'upstream_error',
        title: 'Live reader disconnected',
        userMessage:
          safeOverride ||
          'Could not read a valid snapshot from Counterphase on this Mac. All reader data has been cleared from browser memory.',
        status,
      });
  }
}

/**
 * Extract the random tab capability from the URL fragment (`#cap=...`) and
 * immediately strip the fragment from the address bar and history entry.
 *
 * @param {{ hash?: string, pathname?: string, search?: string } | null | undefined} loc
 * @param {{ replaceState?: (data: any, unused: string, url?: string | URL | null) => void } | null | undefined} hist
 * @returns {string | null}
 */
export function consumeTabCapability(loc, hist) {
  const rawHash = typeof loc?.hash === 'string' ? loc.hash : '';
  let capability = null;

  if (rawHash.startsWith('#') && rawHash.length > 1) {
    const params = new URLSearchParams(rawHash.slice(1));
    const candidate = params.get('cap');
    if (typeof candidate === 'string' && CAPABILITY_RE.test(candidate)) {
      capability = candidate;
    }
  }

  if (rawHash && hist && typeof hist.replaceState === 'function') {
    const cleanUrl = `${loc?.pathname || '/'}${loc?.search || ''}`;
    try {
      hist.replaceState(null, '', cleanUrl);
    } catch {
      // Ignore restricted history environments.
    }
  }

  return capability;
}

/**
 * Strictly in-memory, read-only DataAdapter for the local Counterphase live reader bridge.
 *
 * Guarantees:
 *   - NEVER reads or writes `localStorage`, `sessionStorage`, `IndexedDB`, or cookies.
 *   - NEVER logs tokens, capabilities, or snapshot content.
 *   - Sends ONLY same-origin requests with an explicit tab capability header, `credentials: 'omit'`,
 *     `cache: 'no-store'`, and `redirect: 'error'`.
 *   - Validates every snapshot through the exact same `parseCounterphaseSnapshot` validator.
 *
 * @param {{
 *   initialCapability: string | null,
 *   snapshotPath?: string,
 *   disconnectPath?: string,
 *   capabilityHeader?: string,
 *   fetchFn?: typeof fetch,
 * }} options
 */
export function createLiveReaderAdapter(options) {
  let capability =
    typeof options?.initialCapability === 'string' && CAPABILITY_RE.test(options.initialCapability)
      ? options.initialCapability
      : null;

  const snapshotPath = validateSameOriginPath(options?.snapshotPath, LIVE_SNAPSHOT_PATH);
  const disconnectPath = validateSameOriginPath(options?.disconnectPath, LIVE_DISCONNECT_PATH);
  const capabilityHeader =
    typeof options?.capabilityHeader === 'string' && /^[A-Za-z0-9-]+$/.test(options.capabilityHeader)
      ? options.capabilityHeader
      : LIVE_CAPABILITY_HEADER;
  const fetchFn =
    typeof options?.fetchFn === 'function'
      ? options.fetchFn
      : (...args) => globalThis.fetch(...args);

  let currentInfo = Object.freeze({
    id: 'local-live-reader',
    mode: /** @type {'live'} */ ('live'),
    isLive: true,
    readOnly: true,
    label: 'Live from Mac · read-only',
    detail:
      'Read-only live snapshot from Counterphase on this Mac. Kept strictly in browser memory — never saved to browser storage or sent to external services.',
    formatLabel: 'Counterphase live snapshot',
    truncated: false,
  });

  async function loadLiveSnapshot() {
    if (!capability) {
      throw makeLiveDisconnectError('missing_capability');
    }

    let response;
    try {
      response = await fetchFn(snapshotPath, {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          [capabilityHeader]: capability,
          Accept: 'application/json',
        },
      });
    } catch {
      capability = null;
      throw makeLiveDisconnectError('bridge_stopped');
    }

    if (!response.ok) {
      const errPayload = await readSafeErrorJson(response);
      const mappedCode = mapHttpErrorToCode(response.status, errPayload?.code);
      capability = null;
      throw makeLiveDisconnectError(mappedCode, errPayload?.message || '', response.status);
    }

    let rawText;
    try {
      rawText = await response.text();
    } catch {
      capability = null;
      throw makeLiveDisconnectError('bridge_stopped');
    }

    const byteLength = new TextEncoder().encode(rawText).byteLength;
    if (byteLength > MAX_SNAPSHOT_BYTES) {
      capability = null;
      throw makeLiveDisconnectError('snapshot_too_large');
    }

    let parsed;
    try {
      parsed = parseCounterphaseSnapshot(rawText, {
        fileName: 'Counterphase Mac',
        byteLength,
        isLive: true,
      });
    } catch (err) {
      capability = null;
      const msg = err && typeof err.message === 'string' ? err.message : '';
      throw makeLiveDisconnectError('invalid_snapshot', msg);
    }

    currentInfo = Object.freeze({
      id: `local-live-reader:${parsed.format}`,
      mode: /** @type {'live'} */ ('live'),
      isLive: true,
      readOnly: true,
      label: 'Live from Mac · read-only',
      detail: `Live read-only snapshot (${parsed.formatLabel}) from Counterphase on this Mac. Kept strictly in memory — never saved to browser storage or sent to external services.`,
      formatLabel: parsed.formatLabel,
      importedAtLabel: parsed.briefDateLabel,
      truncated: Boolean(parsed.truncated),
    });

    return {
      info: currentInfo,
      greeting: parsed.greeting,
      briefDateLabel: parsed.briefDateLabel,
      atAGlance: parsed.atAGlance,
      items: cloneData(parsed.items),
    };
  }

  return {
    getInfo() {
      return currentInfo;
    },

    hasCapability() {
      return capability !== null;
    },

    clearCapability() {
      capability = null;
    },

    async load() {
      return loadLiveSnapshot();
    },

    async saveItems() {
      // Intentional no-op: live reader snapshots are strictly read-only in memory.
    },

    async reset() {
      return loadLiveSnapshot();
    },

    async disconnect() {
      const cap = capability;
      capability = null;
      if (!cap) return false;
      try {
        await fetchFn(disconnectPath, {
          keepalive: true,
          method: 'POST',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          headers: {
            [capabilityHeader]: cap,
            Accept: 'application/json',
          },
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Visibility-aware 60-second refresh controller for the live reader.
 * Refreshes every `intervalMs` ONLY while the document is visible, avoids overlapping
 * requests, and catches up cleanly when returning to a tab after >= `intervalMs`.
 *
 * @param {{
 *   intervalMs?: number,
 *   onRefresh: () => Promise<boolean>,
 *   isVisible?: () => boolean,
 *   now?: () => number,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 *   addVisibilityListener?: (fn: () => void) => void,
 *   removeVisibilityListener?: (fn: () => void) => void,
 * }} options
 */
export function createLiveRefreshController(options) {
  const intervalMs =
    typeof options.intervalMs === 'number' && options.intervalMs > 0
      ? options.intervalMs
      : LIVE_REFRESH_INTERVAL_MS;
  const onRefresh = options.onRefresh;
  const isVisible =
    options.isVisible ||
    (() => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'));
  const now = options.now || (() => Date.now());
  const setTimer = options.setTimer || ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = options.clearTimer || ((handle) => globalThis.clearTimeout(handle));
  const addVisibilityListener =
    options.addVisibilityListener ||
    ((fn) => {
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', fn);
      }
    });
  const removeVisibilityListener =
    options.removeVisibilityListener ||
    ((fn) => {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', fn);
      }
    });

  let running = false;
  let inFlight = false;
  let deferredWhileHidden = false;
  let timerHandle = null;
  let lastRefreshAt = 0;

  function cancelTimer() {
    if (timerHandle !== null) {
      clearTimer(timerHandle);
      timerHandle = null;
    }
  }

  function scheduleNext(delayMs = intervalMs) {
    cancelTimer();
    if (!running) return;
    timerHandle = setTimer(() => {
      timerHandle = null;
      if (!running) return;
      if (!isVisible()) {
        deferredWhileHidden = true;
        return;
      }
      void runRefresh();
    }, Math.max(1, delayMs));
  }

  async function runRefresh() {
    if (!running || inFlight) return false;
    inFlight = true;
    deferredWhileHidden = false;
    cancelTimer();

    let shouldContinue = false;
    try {
      shouldContinue = Boolean(await onRefresh());
    } catch {
      shouldContinue = false;
    } finally {
      inFlight = false;
    }

    if (!running) return false;
    if (!shouldContinue) {
      stop();
      return false;
    }

    lastRefreshAt = now();
    if (isVisible()) {
      scheduleNext(intervalMs);
    } else {
      deferredWhileHidden = false;
      scheduleNext(intervalMs);
    }
    return true;
  }

  function handleVisibilityChange() {
    if (!running || !isVisible()) return;
    const elapsed = now() - lastRefreshAt;
    if (deferredWhileHidden || elapsed >= intervalMs) {
      deferredWhileHidden = false;
      void runRefresh();
      return;
    }
    if (timerHandle === null && !inFlight) {
      scheduleNext(Math.max(1, intervalMs - elapsed));
    }
  }

  function start() {
    if (running) return;
    running = true;
    deferredWhileHidden = false;
    lastRefreshAt = now();
    addVisibilityListener(handleVisibilityChange);
    scheduleNext(intervalMs);
  }

  function stop() {
    if (!running && timerHandle === null) return;
    running = false;
    deferredWhileHidden = false;
    cancelTimer();
    removeVisibilityListener(handleVisibilityChange);
  }

  return {
    start,
    stop,
    isRunning() {
      return running;
    },
    triggerNow() {
      if (!running) return Promise.resolve(false);
      return runRefresh();
    },
  };
}

function validateSameOriginPath(candidate, fallback) {
  if (typeof candidate !== 'string') return fallback;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('://')) {
    return fallback;
  }
  return trimmed;
}

async function readSafeErrorJson(response) {
  try {
    const text = await response.text();
    if (!text || text.length > 4096) return null;
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return {
      code: typeof parsed.code === 'string' ? parsed.code.slice(0, 64) : '',
      message: typeof parsed.message === 'string' ? parsed.message.slice(0, 240) : '',
    };
  } catch {
    return null;
  }
}

function mapHttpErrorToCode(status, rawCode) {
  if (rawCode === 'access_lost' || rawCode === 'invalid_capability') return 'access_lost';
  if (rawCode === 'user_disconnected') return 'user_disconnected';
  if (rawCode === 'upstream_stopped') return 'upstream_stopped';
  if (rawCode === 'upstream_timeout') return 'upstream_timeout';
  if (rawCode === 'snapshot_too_large') return 'snapshot_too_large';
  if (rawCode === 'upstream_redirect') return 'upstream_redirect';
  if (rawCode === 'invalid_snapshot') return 'invalid_snapshot';
  if (status === 401 || status === 403) return 'access_lost';
  if (status === 410) return 'user_disconnected';
  if (status === 503) return 'upstream_stopped';
  if (status === 504) return 'upstream_timeout';
  return 'upstream_error';
}
