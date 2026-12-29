/**
 * Local secret token for POST /api/agent-events.
 *
 * Stored in `modules/agent-events.key` (mode 0600), like `phone.key` and `agent-*.key`:
 * never copied into backups, never exported, deleted on "delete everything", and never logged or put in errors.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const AGENT_EVENTS_KEY_FILE = path.join('modules', 'agent-events.key');
export const AGENT_EVENTS_TOKEN_HEADER = 'X-Counterphase-Events-Token';
const FORMAT = 'counterphase-agent-events-key-1';
export const TOKEN_RE = /^[\w-]{43}$/;

async function readFileToken(file) {
  const value = JSON.parse(await fs.readFile(file, 'utf8'));
  if (value?.format !== FORMAT || typeof value.token !== 'string' || !TOKEN_RE.test(value.token)) {
    throw new SyntaxError('Invalid token file');
  }
  if (process.platform !== 'win32' && ((await fs.stat(file)).mode & 0o077)) {
    await fs.chmod(file, 0o600);
  }
  return value.token;
}

/** Atomic creation: of two processes starting at once, the first wins. */
async function createTokenFile(file) {
  const part = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    const token = crypto.randomBytes(32).toString('base64url');
    await fs.writeFile(part, `${JSON.stringify({ format: FORMAT, token })}\n`, { flag: 'wx', mode: 0o600 });
    await fs.link(part, file);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  } finally {
    await fs.rm(part, { force: true }).catch(() => {});
  }
}

/**
 * Reads the existing local agent-events token, or creates one with mode 0600 if missing or unreadable.
 * @param {string} dataDir
 * @returns {Promise<string>}
 */
export async function ensureAgentEventsToken(dataDir) {
  const file = path.join(dataDir, AGENT_EVENTS_KEY_FILE);
  try {
    return await readFileToken(file);
  } catch (err) {
    if (err instanceof SyntaxError) await fs.rm(file, { force: true }).catch(() => {});
    else if (err.code !== 'ENOENT') throw err;
  }
  await createTokenFile(file);
  return readFileToken(file);
}

/**
 * Reads the local agent-events token without creating one. Returns null when absent or invalid.
 * @param {string} dataDir
 * @returns {Promise<string | null>}
 */
export async function readAgentEventsToken(dataDir) {
  try {
    return await readFileToken(path.join(dataDir, AGENT_EVENTS_KEY_FILE));
  } catch {
    return null;
  }
}

/** Constant-time token comparison. Never throws or echoes either value. */
export function matchesAgentEventsToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Extracts the local token from request headers (`X-Counterphase-Events-Token` or `Authorization: Bearer <token>`).
 * @param {Record<string, unknown>} headers
 * @returns {string | null}
 */
export function extractAgentEventsToken(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const direct = headers[AGENT_EVENTS_TOKEN_HEADER.toLowerCase()];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const auth = headers.authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (match) return match[1];
  }
  return null;
}
