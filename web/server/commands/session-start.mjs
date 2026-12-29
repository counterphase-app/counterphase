/**
 * `counterphase session-start`: for the hook of the plugin, when a conversation of an agent starts, goes on or is made shorter.
 * It prints what the person changed, their tasks for today, their projects, and (when in a followed project folder) one line
 * reminding the agent to update STATUS.md. It says nothing at all, and is done within half a second, when Counterphase does not
 * run, the person did not approve this agent, or this is switched off.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { keyFileOf, readAgentOption, whoIsThis } from '../agents/programs.mjs';
import { createServerClient } from '../mcp/client.mjs';
import { readGitPorcelain } from '../modules/progress/activity.mjs';
import { plainLine } from '../modules/work/markdown-list.mjs';
import { clearStopProposedWindow, readHookInput, writeHookSession } from './hook-session.mjs';

/** From the start of the program. */
const LIMIT_MS = 450;
/** Whatever a server answers. */
const MAX_LINES = 15;
const MAX_LINE = 300;

export const FOLLOWED_STATUS_LINE = "This project's STATUS.md is followed by Counterphase; update it in the same turn as your work.";

/** @param {unknown} answer @returns {string[]} */
export function printable(answer) {
  return (Array.isArray(answer) ? answer.slice(0, MAX_LINES) : []).filter((line) => typeof line === 'string').map((line) => plainLine(line.slice(0, 4 * MAX_LINE), MAX_LINE)).filter(Boolean);
}

export const usage = 'counterphase session-start        For the hook of the plugin: the tasks and projects, when an agent begins';

/** Both programs give the folder of the plugin, and only Codex under this name too. */
const programOf = (env) => (env.PLUGIN_ROOT ? 'codex' : env.CLAUDE_PLUGIN_ROOT ? 'claude' : '');

/** Collect lines from messages, work, updates and followed-project check, returning whatever arrived before `deadlineMs` even if one hangs. */
export async function collectStartLines({ getMessages, getWork, getUpdates, getProjectStatus = () => null, deadlineMs }) {
  let msgLines = [];
  let workLines = [];
  let updateLines = [];
  let projectInfo = null;
  const pMsg = Promise.resolve().then(getMessages).then((res) => {
    if (Array.isArray(res)) msgLines = res;
  }).catch(() => {});
  const pWork = Promise.resolve().then(getWork).then((res) => {
    if (Array.isArray(res)) workLines = res;
  }).catch(() => {});
  const pUpdates = getUpdates
    ? Promise.resolve().then(getUpdates).then((res) => {
        if (Array.isArray(res)) updateLines = res;
      }).catch(() => {})
    : Promise.resolve();
  const pProj = Promise.resolve().then(getProjectStatus).then((res) => {
    if (res && typeof res === 'object' && res.followed === true) projectInfo = res;
  }).catch(() => {});
  let timer;
  await Promise.race([
    Promise.all([pMsg, pWork, pUpdates, pProj]),
    new Promise((resolve) => {
      timer = setTimeout(resolve, Math.max(10, deadlineMs));
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
  const combined = [...msgLines, ...workLines, ...updateLines];
  if (projectInfo) {
    const trimmed = combined.length >= MAX_LINES ? combined.slice(0, MAX_LINES - 1) : combined;
    trimmed.push(FOLLOWED_STATUS_LINE);
    return printable(trimmed);
  }
  return printable(combined);
}

/** @param {{ argv: string[], dataDir: string, env?: NodeJS.ProcessEnv }} options */
export async function run({ argv, dataDir, env = process.env }) {
  const left = Math.round(Math.max(50, LIMIT_MS - process.uptime() * 1000));
  // Whatever still hangs, the conversation of the person goes on.
  setTimeout(() => process.exit(0), left).unref();
  try {
    const who = whoIsThis({ named: readAgentOption(argv).named || programOf(env), env });
    // Without a key this agent never came here. A hook is no reason to ask the person about it.
    if (!who) return;
    await fs.access(path.join(dataDir, 'modules', keyFileOf(who)));
    const input = await readHookInput({ timeoutMs: 25 });
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
    const sessionId = typeof input.session_id === 'string' ? input.session_id : '';

    // Record a lightweight session baseline for Claude Code's Stop hook (missed agreements check).
    const baselinePromise = who.program === 'Claude Code'
      ? (async () => {
        const realCwd = await fs.realpath(cwd).catch(() => cwd);
        await clearStopProposedWindow(dataDir, who.program);
        const git = await readGitPorcelain(realCwd, { timeoutMs: 60 }).catch(() => null);
        await writeHookSession(dataDir, {
          sessionId,
          projectFolder: realCwd,
          data: {
            folder: realCwd,
            sessionId,
            startedAt: Date.now(),
            gitStatus: git?.porcelain ?? null,
            agreementsAsked: false,
          },
        });
      })().catch(() => {})
      : Promise.resolve();

    const client = createServerClient({ dataDir, startCommand: '', whoIsIt: () => who });
    const signal = AbortSignal.timeout(left);
    const [lines] = await Promise.all([
      collectStartLines({
        getMessages: () => client.startOfMessages(signal),
        getWork: () => client.startOfWork(signal),
        getUpdates: () => client.startOfUpdates(signal),
        getProjectStatus: () => client.checkProjectFolder(cwd, signal),
        deadlineMs: Math.max(20, left - 60),
      }),
      baselinePromise,
    ]);
    if (lines.length) console.log(lines.join('\n'));
  } catch {
    // Nothing to say.
  }
}
