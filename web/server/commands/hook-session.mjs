/**
 * Shared helpers for Counterphase plugin hooks (`session-start` and `session-stop`).
 * Keeps all temporary session markers inside Counterphase's own `dataDir/hook-sessions`
 * so hooks never write into the user's project folder or ~/.claude / ~/.codex.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_STDIN_BYTES = 64 * 1024;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSION_FILES = 200;
export const STOP_PROPOSED_WINDOW_MS = 2 * 60 * 1000;

const stopWindowFile = (dataDir, program) => path.join(sessionsDir(dataDir), `stop-proposed-${String(program || '').toLowerCase().replace(/[^a-z0-9_-]/g, '-')}.json`);

/** Marks that a Stop hook just prompted `program` for missed agreements, so new `update_work` entries arrive as `proposed`. */
export async function writeStopProposedWindow(dataDir, { program, sessionId = '', at = Date.now() }) {
  if (!dataDir || !program) return;
  const dir = sessionsDir(dataDir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(stopWindowFile(dataDir, program), JSON.stringify({ askedAt: at, sessionId }));
}

/** Clears any previous Stop-hook proposed-only window when a new session starts. */
export async function clearStopProposedWindow(dataDir, program) {
  if (!dataDir || !program) return;
  await fs.unlink(stopWindowFile(dataDir, program)).catch(() => {});
}

/** True while `program` is within the short post-Stop window where newly sent work entries must be `proposed`. */
export async function isStopProposedWindowActive(dataDir, program, at = Date.now()) {
  if (!dataDir || !program) return false;
  try {
    const parsed = JSON.parse(await fs.readFile(stopWindowFile(dataDir, program), 'utf8'));
    const askedAt = Number(parsed?.askedAt);
    return Number.isFinite(askedAt) && at >= askedAt && at - askedAt <= STOP_PROPOSED_WINDOW_MS;
  } catch {
    return false;
  }
}

/**
 * Reads optional JSON from `stream` (defaults to `process.stdin`) without hanging.
 * Returns `{}` on TTY, timeout, empty input, or invalid JSON.
 * @param {{ stream?: NodeJS.ReadableStream, timeoutMs?: number }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function readHookInput({ stream = process.stdin, timeoutMs = 40 } = {}) {
  if (!stream || /** @type {any} */ (stream).isTTY || stream.readableEnded) return {};
  return new Promise((resolve) => {
    let raw = '';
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
      const trimmed = raw.trim();
      if (!trimmed) return finish({});
      try {
        const parsed = JSON.parse(trimmed);
        finish(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        finish({});
      }
    };
    const onData = (chunk) => {
      raw += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (Buffer.byteLength(raw, 'utf8') > MAX_STDIN_BYTES) finish({});
    };
    const onEnd = () => parse();
    const onError = () => finish({});
    const timer = setTimeout(() => parse(), Math.max(10, timeoutMs));
    timer.unref?.();
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    try { stream.resume?.(); } catch {}
  });
}

function sessionKey(sessionId, projectFolder) {
  const raw = sessionId ? `sid:${sessionId}:${projectFolder}` : `dir:${projectFolder}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

const sessionsDir = (dataDir) => path.join(dataDir, 'hook-sessions');

/**
 * Reads a saved hook session state, checking `sessionId` first and falling back to folder-scoped state.
 * @param {string} dataDir
 * @param {{ sessionId?: string, projectFolder: string }} target
 */
export async function readHookSession(dataDir, { sessionId = '', projectFolder }) {
  const dir = sessionsDir(dataDir);
  const candidates = sessionId
    ? [sessionKey(sessionId, projectFolder), sessionKey('', projectFolder)]
    : [sessionKey('', projectFolder)];
  for (const key of candidates) {
    try {
      const data = JSON.parse(await fs.readFile(path.join(dir, `${key}.json`), 'utf8'));
      if (data && typeof data === 'object' && data.folder === projectFolder) {
        return { key, data };
      }
    } catch {
      // Missing or invalid file; try next candidate.
    }
  }
  return { key: sessionKey(sessionId, projectFolder), data: null };
}

/**
 * Writes a hook session state atomically inside `dataDir/hook-sessions`.
 * @param {string} dataDir
 * @param {{ sessionId?: string, projectFolder: string, data: Record<string, any> }} input
 */
export async function writeHookSession(dataDir, { sessionId = '', projectFolder, data }) {
  const dir = sessionsDir(dataDir);
  await fs.mkdir(dir, { recursive: true });
  const key = sessionKey(sessionId, projectFolder);
  const target = path.join(dir, `${key}.json`);
  await fs.writeFile(target, JSON.stringify(data));
  // Best-effort prune of old session files without delaying the hook.
  void pruneOldSessions(dir).catch(() => {});
}

async function pruneOldSessions(dir) {
  const files = await fs.readdir(dir);
  if (files.length <= 20) return;
  const cutoff = Date.now() - SESSION_TTL_MS;
  let removed = 0;
  for (const name of files) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(dir, name);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat || stat.mtimeMs < cutoff || files.length - removed > MAX_SESSION_FILES) {
      await fs.unlink(full).catch(() => {});
      removed += 1;
    }
  }
}
