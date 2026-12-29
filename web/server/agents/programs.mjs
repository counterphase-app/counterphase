/** Which agent program this is, and which installation of it. It is what the program says itself: no proof of anything. */
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { CLIS } from '../ai-detect.mjs';
import { CounterphaseError } from '../errors.mjs';

/** The folder where a program keeps its settings, so that two installations on one account get two keys. */
const HOMES = new Map([['Claude Code', ['CLAUDE_CONFIG_DIR', '.claude']], ['Codex', ['CODEX_HOME', '.codex']], ['Gemini CLI', ['GEMINI_CLI_HOME', '.gemini']]]);
const ALIASES = new Map([['claude', 'Claude Code'], ['claude code', 'Claude Code'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['antigravity', 'Antigravity'], ['gemini', 'Gemini CLI'], ['gemini cli', 'Gemini CLI']]);
const CLIENTS = [[/^claude-code\b/i, 'Claude Code'], [/^codex\b/i, 'Codex'], [/^agy\b|antigravity/i, 'Antigravity'], [/^gemini-cli\b/i, 'Gemini CLI']];
/** Claude Code comes last: the others are often started from it, and then both marks are there. */
const HOSTS = [CLIS.codex, CLIS.agy, { label: 'Gemini CLI', hostEnv: 'GEMINI_CLI' }, CLIS.claude];
export const MAX_PROGRAM = 40;
export const USAGE = '  --agent <name>   Which agent this is, when Counterphase cannot tell by itself';

const fromClient = (name) => CLIENTS.find(([pattern]) => pattern.test(name))?.[1] || name;

/**
 * @param {{ named?: string, clientName?: string, env?: NodeJS.ProcessEnv, home?: string }} about   `named` is the option `--agent`,
 *   `clientName` what the program calls itself when it connects
 * @returns {{ program: string, place: string } | null} Null when nothing says which agent this is
 */
export function whoIsThis({ named = '', clientName = '', env = process.env, home = os.homedir() }) {
  const program = named ? ALIASES.get(named.toLowerCase().replaceAll('-', ' ')) || named : clientName ? fromClient(clientName) : HOSTS.find(({ hostEnv }) => env[hostEnv])?.label;
  if (!program) return null;
  const [variable, folder] = HOMES.get(program) || ['', ''];
  const own = env[variable];
  const place = own && path.isAbsolute(own) ? path.resolve(own) : path.join(home, folder);
  return { program: program.slice(0, MAX_PROGRAM), place: place.startsWith(home + path.sep) ? `~${place.slice(home.length)}` : place === home ? '~' : place };
}

/** The same for the same installation, every time. */
export function keyFileOf({ program, place }) {
  const slug = program.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'other';
  return `agent-${slug}-${crypto.createHash('sha256').update(`${program}\n${place}`).digest('hex').slice(0, 12)}.key`;
}

/** Takes `--agent <name>` out of the arguments. A name is no secret. @param {string[]} argv */
export function readAgentOption(argv) {
  const at = argv.indexOf('--agent');
  if (at < 0) return { named: '', rest: argv };
  const named = argv[at + 1]?.trim();
  if (!named || named.startsWith('-') || named.length > MAX_PROGRAM) throw new CounterphaseError(`Give the name of the agent after --agent, in at most ${MAX_PROGRAM} characters.`, 'usage');
  return { named, rest: argv.toSpliced(at, 2) };
}
