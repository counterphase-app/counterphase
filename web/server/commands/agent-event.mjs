/**
 * `counterphase agent-event`: tiny local hook adapter for Claude Code and Codex.
 *
 * Reads hook JSON from stdin (never argv), keeps ONLY the allow-listed metadata fields
 * (`source`, `sessionId`, `turnId`, `event`, `cwd`, `branch`, `at`, `notificationType`),
 * and posts them with the local token (`modules/agent-events.key`) to `POST /api/agent-events`.
 *
 * Privacy & latency invariants:
 * - Never reads, copies, logs or persists `last_assistant_message`, `transcript_path`,
 *   prompts, tool inputs/outputs, diffs or any non-allow-listed field.
 * - Hard wall-clock budget strictly under 200 ms from process start.
 * - Completely silent (no stdout, no stderr) and always exits 0, including when
 *   Counterphase is down, not installed, hanging or missing its local token.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import {
  ALLOWED_FIELDS,
  EVENT_SOURCES,
  EVENT_TYPES,
  MAX,
  NOTIFICATION_TYPES,
} from '../modules/agent-events/read.mjs';
import {
  AGENT_EVENTS_TOKEN_HEADER,
  readAgentEventsToken,
} from '../modules/agent-events/token.mjs';

export const AGENT_EVENTS_PATH = '/api/agent-events';
/** Hard wall-clock cap from process start, keeping total hook execution strictly under 200 ms. */
export const BUDGET_MS = 180;
const STDIN_TIMEOUT_MS = 30;
const MAX_STDIN_BYTES = 2 * 1024 * 1024;

export const usage = 'counterphase agent-event          For agent hooks: send minimal lifecycle metadata to Counterphase';

const SOURCE_SET = new Set(EVENT_SOURCES);
const EVENT_SET = new Set(EVENT_TYPES);
const NOTIFICATION_SET = new Set(NOTIFICATION_TYPES);
const ALLOWED_SET = new Set(ALLOWED_FIELDS);

const ID_RE = /^[A-Za-z0-9._:@-]+$/;
// eslint-disable-next-line no-control-regex
const UNSAFE_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;
const BRANCH_RE = /^[^\s]+$/;

const EVENT_MAP = new Map([
  ['sessionstart', 'session_start'],
  ['session_start', 'session_start'],
  ['session-start', 'session_start'],
  ['turnstart', 'turn_start'],
  ['turn_start', 'turn_start'],
  ['turn-start', 'turn_start'],
  ['notification', 'notification'],
  ['permissionrequest', 'permission_request'],
  ['permission_request', 'permission_request'],
  ['permission-request', 'permission_request'],
  ['subagentstop', 'subagent_stop'],
  ['subagent_stop', 'subagent_stop'],
  ['subagent-stop', 'subagent_stop'],
  ['turnend', 'turn_end'],
  ['turn_end', 'turn_end'],
  ['turn-end', 'turn_end'],
  ['stop', 'stop'],
  ['sessionend', 'session_end'],
  ['session_end', 'session_end'],
  ['session-end', 'session_end'],
]);

/**
 * Parses only fixed CLI flags (`--source`, `--event`).
 * Deliberately ignores any positional arguments so hook payloads are never accepted via argv.
 * @param {string[]} argv
 */
export function parseAdapterFlags(argv = []) {
  let source = '';
  let event = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source' && i + 1 < argv.length) {
      source = String(argv[i + 1] || '').trim().toLowerCase();
      i += 1;
    } else if (arg === '--event' && i + 1 < argv.length) {
      event = String(argv[i + 1] || '').trim();
      i += 1;
    }
  }
  return { source, event };
}

/** @param {unknown} raw @returns {string} */
export function normalizeEventName(raw) {
  if (typeof raw !== 'string') return '';
  const mapped = EVENT_MAP.get(raw.trim().toLowerCase()) || '';
  return EVENT_SET.has(mapped) ? mapped : '';
}

/**
 * Determines the agent source (`claude` | `codex` | `t3`) from CLI flag or environment.
 * Note: Claude Code's SessionStart stdin payload uses `source: "startup"|"resume"|"clear"|"compact"`,
 * which is NOT an agent tool name and is intentionally ignored here.
 */
export function detectEventSource({ flagSource = '', defaultSource = '', env = process.env, stdinSource = '' } = {}) {
  for (const candidate of [flagSource, defaultSource]) {
    if (typeof candidate === 'string' && SOURCE_SET.has(candidate.toLowerCase())) {
      return candidate.toLowerCase();
    }
  }
  if (env.PLUGIN_ROOT || env.CODEX_HOME || env.CODEX_CI || env.CODEX_THREAD_ID || env.CODEX_SANDBOX) {
    return 'codex';
  }
  if (env.CLAUDE_PLUGIN_ROOT || env.CLAUDE_CONFIG_DIR || env.CLAUDECODE || env.CLAUDE_CODE) {
    return 'claude';
  }
  if (typeof stdinSource === 'string' && SOURCE_SET.has(stdinSource.toLowerCase())) {
    return stdinSource.toLowerCase();
  }
  return '';
}

function cleanId(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX.id || !ID_RE.test(trimmed)) return '';
  return trimmed;
}

function cleanCwd(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX.cwd || UNSAFE_RE.test(trimmed)) return '';
  if (!path.isAbsolute(trimmed) || /\.jsonl$/i.test(trimmed)) return '';
  return trimmed;
}

function cleanBranch(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX.branch || UNSAFE_RE.test(trimmed) || !BRANCH_RE.test(trimmed)) return '';
  return trimmed;
}

function cleanTimestamp(value, fallbackMs) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value;
  if (typeof value === 'string' && value.length > 0 && value.length <= 40 && !UNSAFE_RE.test(value)) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed);
  }
  return Math.floor(fallbackMs);
}

/**
 * Extracts ONLY allow-listed fields from raw hook stdin JSON.
 * Never reads, copies, iterates or touches forbidden properties such as
 * `last_assistant_message`, `transcript_path`, prompts or tool data.
 *
 * @param {unknown} raw
 * @param {{ source: string, defaultEvent?: string, fallbackCwd?: string, now?: () => number }} options
 * @returns {Record<string, string | number> | null}
 */
export function buildAllowListedEvent(raw, { source, defaultEvent = '', fallbackCwd = '', now = Date.now }) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  if (!SOURCE_SET.has(source)) return null;

  const event = normalizeEventName(input.hook_event_name)
    || normalizeEventName(input.event)
    || normalizeEventName(defaultEvent);
  if (!event) return null;

  const sessionId = cleanId(input.session_id)
    || cleanId(input.sessionId)
    || cleanId(input.thread_id)
    || cleanId(input.threadId)
    || cleanId(input['thread-id']);
  if (!sessionId) return null;

  const cwd = cleanCwd(input.cwd) || cleanCwd(fallbackCwd);
  if (!cwd) return null;

  const turnId = cleanId(input.turn_id) || cleanId(input.turnId) || cleanId(input['turn-id']);
  const branch = cleanBranch(input.branch);
  const at = cleanTimestamp(input.at, now());

  let notificationType = '';
  if (event === 'notification' || event === 'permission_request') {
    const rawType = typeof input.notification_type === 'string'
      ? input.notification_type
      : typeof input.notificationType === 'string'
        ? input.notificationType
        : '';
    if (NOTIFICATION_SET.has(rawType)) notificationType = rawType;
  }

  /** @type {Record<string, string | number>} */
  const out = {
    source,
    sessionId,
    event,
    cwd,
    at,
  };
  if (turnId) out.turnId = turnId;
  if (branch) out.branch = branch;
  if (notificationType) out.notificationType = notificationType;

  // Defense in depth: guarantee no key outside ALLOWED_FIELDS can ever leave the adapter.
  for (const key of Object.keys(out)) {
    if (!ALLOWED_SET.has(key)) delete out[key];
  }
  return out;
}

/**
 * Reads optional JSON from stdin without hanging or exceeding `maxBytes`.
 * @param {{ stream?: NodeJS.ReadableStream, timeoutMs?: number, maxBytes?: number }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
export function readStdinJson({ stream = process.stdin, timeoutMs = STDIN_TIMEOUT_MS, maxBytes = MAX_STDIN_BYTES } = {}) {
  if (!stream || /** @type {any} */ (stream).isTTY || stream.readableEnded) {
    return Promise.resolve({});
  }
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      try { stream.pause?.(); } catch {}
      resolve(value);
    };

    const parse = () => {
      if (!totalBytes) return finish({});
      try {
        const text = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
        if (!text) return finish({});
        const parsed = JSON.parse(text);
        finish(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        finish({});
      }
    };

    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      totalBytes += buf.length;
      if (totalBytes > maxBytes) return finish({});
      chunks.push(buf);
    };
    const onEnd = () => parse();
    const onError = () => finish({});

    const timer = setTimeout(() => parse(), Math.max(5, timeoutMs));
    timer.unref?.();
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    try { stream.resume?.(); } catch {}
  });
}

async function readRunningPort(dataDir) {
  try {
    const details = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
    if (Number.isInteger(details?.port) && details.port >= 1 && details.port <= 65535) {
      return details.port;
    }
  } catch {
    // Server is not running.
  }
  return null;
}

/**
 * Posts one allow-listed event to loopback `POST /api/agent-events` with the local token.
 * Never logs or throws; returns true only on 2xx.
 */
export function postAgentEvent({ port, token, payload, timeoutMs = 120 }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    let req;
    const timer = setTimeout(() => {
      try { req?.destroy(); } catch {}
      done(false);
    }, Math.max(10, timeoutMs));
    timer.unref?.();

    try {
      const body = JSON.stringify(payload);
      req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: AGENT_EVENTS_PATH,
          method: 'POST',
          headers: {
            Host: `127.0.0.1:${port}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            [AGENT_EVENTS_TOKEN_HEADER]: token,
            Connection: 'close',
          },
        },
        (res) => {
          res.resume();
          res.once('end', () => done(Boolean(res.statusCode && res.statusCode >= 200 && res.statusCode < 300)));
          res.once('error', () => done(false));
        },
      );
      req.once('error', () => done(false));
      req.end(body);
    } catch {
      done(false);
    }
  });
}

/**
 * Runs the non-blocking hook adapter command.
 * Always silent, always exits cleanly within the <200 ms budget.
 *
 * @param {{
 *   argv?: string[],
 *   dataDir: string,
 *   env?: NodeJS.ProcessEnv,
 *   stream?: NodeJS.ReadableStream,
 *   cwd?: string,
 *   defaultEvent?: string,
 *   defaultSource?: string,
 *   budgetMs?: number,
 *   now?: () => number,
 *   exitOnTimeout?: boolean,
 * }} options
 */
export async function run({
  argv = [],
  dataDir,
  env = process.env,
  stream = process.stdin,
  cwd = process.cwd(),
  defaultEvent = '',
  defaultSource = '',
  budgetMs = BUDGET_MS,
  now = Date.now,
  exitOnTimeout = true,
}) {
  const startedAt = performance.now();
  // When invoked from CLI, subtract Node startup uptime so total wall time stays < 200 ms.
  const uptimeMs = exitOnTimeout ? process.uptime() * 1000 : 0;
  const totalBudget = Math.max(15, Math.round(budgetMs - uptimeMs));
  const timeLeft = () => Math.max(0, totalBudget - (performance.now() - startedAt));

  const killTimer = exitOnTimeout
    ? setTimeout(() => process.exit(0), totalBudget)
    : null;
  killTimer?.unref?.();

  try {
    // Fast bail before reading stdin if the server is not running or has no local token.
    const [port, token] = await Promise.all([
      readRunningPort(dataDir),
      readAgentEventsToken(dataDir),
    ]);
    if (!port || !token) return;

    const remainingForStdin = Math.min(STDIN_TIMEOUT_MS, Math.max(5, Math.round(timeLeft() - 20)));
    const rawInput = await readStdinJson({ stream, timeoutMs: remainingForStdin });

    const flags = parseAdapterFlags(argv);
    const source = detectEventSource({
      flagSource: flags.source,
      defaultSource,
      env,
      stdinSource: typeof rawInput.source === 'string' ? rawInput.source : '',
    });
    const payload = buildAllowListedEvent(rawInput, {
      source,
      defaultEvent: flags.event || defaultEvent,
      fallbackCwd: cwd,
      now,
    });
    if (!payload) return;

    const remainingForPost = Math.round(timeLeft());
    if (remainingForPost < 10) return;

    await postAgentEvent({ port, token, payload, timeoutMs: remainingForPost });
  } catch {
    // Always silent on every error.
  } finally {
    if (killTimer) clearTimeout(killTimer);
  }
}
