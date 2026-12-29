/**
 * Codex stdin `hooks.json` shim (never `notify`, which leaks assistant/user text in argv).
 *
 * Generates, merges and removes Counterphase's stdin lifecycle hooks (`SessionStart`, `Stop`,
 * `PermissionRequest`) inside a target Codex home (`$CODEX_HOME/hooks.json` or `<home>/.codex/hooks.json`).
 * The `counterphase codex-hooks on|off` command is the explicit opt-in (and withdrawal) caller.
 *
 * Safety invariants:
 * - Stdin only: never writes `config.toml` (approval and consent settings stay untouched) or `notify`.
 * - Owns exactly the commands it generated: the Counterphase launcher, its exact flags and the exact
 *   `2>/dev/null || true` tail. Lookalike commands from other tools are never removed.
 * - Refuses symlinks on the target directory or file; writes atomically via temp + rename.
 * - Refuses malformed JSON or structures before any write, naming the file and how to recover.
 * - Preserves unrelated top-level fields and user hooks; idempotent on re-install and cleanly reversible.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CounterphaseError } from '../errors.mjs';

export const CODEX_HOOK_EVENTS = Object.freeze([
  ['SessionStart', 'session_start'],
  ['Stop', 'stop'],
  ['PermissionRequest', 'permission_request'],
]);

/** The exact tail every Counterphase hook carries, so a hook can never block or fail a session. */
const SILENT_TAIL = '2>/dev/null || true';

/**
 * Counterphase's own launcher forms from the shipped Codex templates. Recognizing them lets a
 * hand-copied template be withdrawn too, while lookalikes from other tools are still left alone.
 */
const TEMPLATE_LAUNCHERS = Object.freeze([
  'node "${PLUGIN_ROOT}/counterphase.mjs"',
  'sh "${PLUGIN_ROOT}/counterphase.sh"',
]);

/**
 * A launcher command is accepted only when it is already safely quoted: `"<path>"`, `node "<path>"`
 * or `sh "<path>"`, where the quoted path cannot break out of the quotes. Anything else is refused
 * instead of being re-quoted.
 */
// eslint-disable-next-line no-control-regex
const LAUNCHER_RE = /^(?:(?:node|sh)\s+)?"([^"$`%\x00-\x1f]*[^"$`%\x00-\x1f\\])"$/;

/** @param {string} command */
function validLauncher(command) {
  if (typeof command !== 'string' || !command.trim()) {
    throw new CounterphaseError("A single-line launcher command is needed to name Counterphase's hooks exactly.", 'usage');
  }
  if (/[\r\n]/.test(command)) {
    throw new CounterphaseError('The launcher command must be a single line.', 'usage');
  }
  const trimmed = command.trim();
  if (!LAUNCHER_RE.test(trimmed)) {
    throw new CounterphaseError(
      'Counterphase could not quote the launcher command safely, so no hook was written. The launcher must be a quoted path, optionally after node or sh.',
      'usage',
    );
  }
  return trimmed;
}

/**
 * Every command Counterphase itself could have written for a launcher: exact launcher, exact flags
 * and exact tail. Includes the earlier session-start form (without `--agent codex`) so hooks from a
 * previous Counterphase version withdraw cleanly.
 * @param {{ command: string }} options
 */
export function counterphaseCommandForms({ command }) {
  const launchers = [validLauncher(command), ...TEMPLATE_LAUNCHERS];
  const forms = new Set();
  for (const launcher of launchers) {
    forms.add(`${launcher} session-start ${SILENT_TAIL}`);
    forms.add(`${launcher} session-start --agent codex ${SILENT_TAIL}`);
    for (const [, eventName] of CODEX_HOOK_EVENTS) {
      forms.add(`${launcher} agent-event --source codex --event ${eventName} ${SILENT_TAIL}`);
    }
  }
  return forms;
}

/**
 * Resolves the `hooks.json` path for a Codex home without touching the real home when
 * `codexHome` or `home` is provided.
 * @param {{ codexHome?: string, home?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function codexHooksPath({ codexHome = '', home = '', env = process.env } = {}) {
  if (codexHome) return path.join(path.resolve(codexHome), 'hooks.json');
  const fromEnv = env?.CODEX_HOME;
  if (typeof fromEnv === 'string' && path.isAbsolute(fromEnv)) {
    return path.join(path.resolve(fromEnv), 'hooks.json');
  }
  const baseHome = home || os.homedir();
  return path.join(path.resolve(baseHome), '.codex', 'hooks.json');
}

/**
 * Builds Counterphase's stdin-only Codex `hooks.json` object for the given Counterphase launcher command.
 * @param {{ command: string, timeout?: number }} options
 */
export function buildCodexHooks({ command, timeout = 5 }) {
  const base = validLauncher(command);
  const agentEvent = (eventName) => ({
    type: 'command',
    command: `${base} agent-event --source codex --event ${eventName} ${SILENT_TAIL}`,
    timeout,
  });
  /** @type {Record<string, Array<{ hooks: Array<{ type: 'command', command: string, timeout: number }> }>>} */
  const hooks = {};
  for (const [hookName, eventName] of CODEX_HOOK_EVENTS) {
    hooks[hookName] = [{ hooks: [agentEvent(eventName)] }];
  }
  // SessionStart also runs `session-start` first, so the person's tasks and projects (the waiting
  // answers) reach the agent, matching the Claude Code SessionStart hook. `--agent codex` names the
  // agent explicitly, so the hook never depends on ambient client environment.
  hooks.SessionStart = [{
    hooks: [
      { type: 'command', command: `${base} session-start --agent codex ${SILENT_TAIL}`, timeout },
      agentEvent('session_start'),
    ],
  }];
  return { hooks };
}

function isCounterphaseCommand(command, forms) {
  return typeof command === 'string' && forms.has(command.trim());
}

function isCounterphaseHookEntry(entry, forms) {
  if (!entry || typeof entry !== 'object') return false;
  if (isCounterphaseCommand(entry.command, forms)) return true;
  if (Array.isArray(entry.hooks)) {
    return entry.hooks.some((h) => h && typeof h === 'object' && isCounterphaseCommand(h.command, forms));
  }
  return false;
}

function stripCounterphaseFromEventList(list, forms) {
  if (!Array.isArray(list)) return [];
  const kept = [];
  for (const matcherGroup of list) {
    if (!matcherGroup || typeof matcherGroup !== 'object') {
      kept.push(matcherGroup);
      continue;
    }
    if (!Array.isArray(matcherGroup.hooks)) {
      if (!isCounterphaseHookEntry(matcherGroup, forms)) kept.push(matcherGroup);
      continue;
    }
    const remainingHooks = matcherGroup.hooks.filter((h) => !isCounterphaseHookEntry(h, forms));
    if (remainingHooks.length > 0 || matcherGroup.hooks.length === 0) {
      kept.push({ ...matcherGroup, hooks: remainingHooks });
    }
  }
  return kept;
}

async function assertNotSymlink(targetPath) {
  try {
    const stat = await fs.lstat(targetPath);
    if (stat.isSymbolicLink()) {
      throw new CounterphaseError(`Refusing to modify symlink: ${targetPath}`, 'invalid_input');
    }
    return stat;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

async function atomicWriteJson(filePath, value) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, filePath);
}

/** How to recover from a hooks.json that Counterphase refuses to touch. */
function recovery(filePath) {
  return `Move or rename ${filePath} aside, then run "counterphase codex-hooks on" again to start from a clean file. Nothing was written.`;
}

/**
 * Reads `<filePath>` and refuses malformed JSON or malformed top-level structures with the file path
 * and a recovery hint, before any write can happen.
 * @param {string} filePath
 * @returns {Promise<Record<string, any>>}
 */
async function readHooksJson(filePath) {
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (err) {
    throw new CounterphaseError(
      `Cannot change Codex hooks: ${filePath} is not valid JSON (${String(err?.message || err)}). ${recovery(filePath)}`,
      'invalid_input',
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? 'an array' : `a ${typeof parsed}`;
    throw new CounterphaseError(
      `Cannot change Codex hooks: ${filePath} must hold a JSON object, not ${kind}. ${recovery(filePath)}`,
      'invalid_input',
    );
  }
  if (parsed.hooks !== undefined && (parsed.hooks === null || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks))) {
    throw new CounterphaseError(
      `Cannot change Codex hooks: the "hooks" field in ${filePath} must be a JSON object. ${recovery(filePath)}`,
      'invalid_input',
    );
  }
  return parsed;
}

/** Refuses the three managed event lists being anything but JSON arrays, so no structure is overwritten. */
function assertManagedEventsValid(existingHooks, filePath) {
  for (const [hookName] of CODEX_HOOK_EVENTS) {
    const list = existingHooks[hookName];
    if (list !== undefined && !Array.isArray(list)) {
      throw new CounterphaseError(
        `Cannot change Codex hooks: "${hookName}" in ${filePath} must be a JSON array of hooks. ${recovery(filePath)}`,
        'invalid_input',
      );
    }
  }
}

/**
 * Merges Counterphase's stdin hooks into `<codexHome>/hooks.json` without overwriting user hooks
 * or touching `config.toml` / `notify`.
 * @param {{ command: string, codexHome?: string, home?: string, env?: NodeJS.ProcessEnv, timeout?: number }} options
 */
export async function installCodexHooks({ command, codexHome = '', home = '', env = process.env, timeout = 5 }) {
  const filePath = codexHooksPath({ codexHome, home, env });
  const dir = path.dirname(filePath);

  const dirStat = await assertNotSymlink(dir);
  if (!dirStat) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    // Re-check after creating: nothing may have swapped a symlink in while we waited.
    const created = await assertNotSymlink(dir);
    if (!created || !created.isDirectory()) {
      throw new CounterphaseError(`Expected directory at ${dir}. Nothing was written.`, 'invalid_input');
    }
  } else if (!dirStat.isDirectory()) {
    throw new CounterphaseError(`Expected directory at ${dir}. Nothing was written.`, 'invalid_input');
  }

  const fileStat = await assertNotSymlink(filePath);
  /** @type {Record<string, any>} */
  let existing = {};
  if (fileStat) {
    if (!fileStat.isFile()) {
      throw new CounterphaseError(`Expected regular file at ${filePath}. Nothing was written.`, 'invalid_input');
    }
    existing = await readHooksJson(filePath);
  }

  const existingHooks = existing.hooks ? { ...existing.hooks } : {};
  assertManagedEventsValid(existingHooks, filePath);
  const generated = buildCodexHooks({ command, timeout }).hooks;

  for (const [hookName] of CODEX_HOOK_EVENTS) {
    const preserved = stripCounterphaseFromEventList(existingHooks[hookName], counterphaseCommandForms({ command }));
    existingHooks[hookName] = [...preserved, ...generated[hookName]];
  }

  const next = { ...existing, hooks: existingHooks };
  await atomicWriteJson(filePath, next);
  return { path: filePath, events: CODEX_HOOK_EVENTS.map(([name]) => name) };
}

/**
 * Removes only Counterphase's stdin hooks from `<codexHome>/hooks.json`, preserving all user hooks.
 * Only commands that carry Counterphase's exact launcher, flags and tail are removed.
 * @param {{ command: string, codexHome?: string, home?: string, env?: NodeJS.ProcessEnv }} options
 */
export async function removeCodexHooks({ command, codexHome = '', home = '', env = process.env } = {}) {
  const forms = counterphaseCommandForms({ command });
  const filePath = codexHooksPath({ codexHome, home, env });
  const dir = path.dirname(filePath);

  await assertNotSymlink(dir);
  const fileStat = await assertNotSymlink(filePath);
  if (!fileStat) return { path: filePath, changed: false };
  if (!fileStat.isFile()) {
    throw new CounterphaseError(`Expected regular file at ${filePath}. Nothing was written.`, 'invalid_input');
  }

  const parsed = await readHooksJson(filePath);
  const existingHooks = parsed.hooks !== undefined ? { ...parsed.hooks } : {};
  assertManagedEventsValid(existingHooks, filePath);

  let changed = false;
  for (const [hookName] of CODEX_HOOK_EVENTS) {
    if (!Array.isArray(existingHooks[hookName])) continue;
    const before = JSON.stringify(existingHooks[hookName]);
    const stripped = stripCounterphaseFromEventList(existingHooks[hookName], forms);
    if (JSON.stringify(stripped) !== before) {
      changed = true;
      if (stripped.length > 0) existingHooks[hookName] = stripped;
      else delete existingHooks[hookName];
    }
  }

  if (!changed) return { path: filePath, changed: false };

  const rest = { ...parsed };
  if (Object.keys(existingHooks).length > 0) {
    rest.hooks = existingHooks;
  } else {
    // Nothing left of the hooks: never write an empty hooks object back.
    delete rest.hooks;
  }

  const remainingTopKeys = Object.keys(rest).filter((k) => k !== 'hooks');
  if (!Object.hasOwn(rest, 'hooks') && remainingTopKeys.length === 0) {
    await fs.unlink(filePath);
  } else {
    await atomicWriteJson(filePath, rest);
  }
  return { path: filePath, changed: true };
}

export const usage = 'counterphase codex-hooks on|off  Turn the Codex session hooks on or off in the Codex home folder';

/**
 * `counterphase codex-hooks on|off`: the explicit opt-in (and withdrawal) for Codex's stdin lifecycle hooks.
 * Writes and removes only Counterphase's hooks inside the Codex home, preserving any other hooks and fields.
 * @param {{ argv: string[], command: string, env?: NodeJS.ProcessEnv }} options
 */
export async function run({ argv, command, env = process.env }) {
  const [action] = argv;
  if (argv.length !== 1 || !['on', 'off'].includes(action)) {
    throw new CounterphaseError('Use one of: counterphase codex-hooks on or off.', 'usage');
  }
  if (action === 'on') {
    const { path: target } = await installCodexHooks({ command, env });
    console.log(`Counterphase Codex hooks are on in ${target}.`);
    return;
  }
  const { path: target, changed } = await removeCodexHooks({ command, env });
  console.log(changed
    ? `Counterphase Codex hooks are off in ${target}.`
    : `Counterphase Codex hooks were not on in ${target}.`);
}
