/**
 * `counterphase session-stop`: Claude Code Stop hook for missed agreements at session end.
 *
 * After a session with real activity (file or git changes since session start, or recorded session
 * activity), asks the agent ONCE via Claude Code's documented Stop hook contract:
 *   `{"decision":"block","reason":"..."}`
 *
 * Safety invariants:
 * - Never loops: always exits 0 silently when `stop_hook_active === true`.
 * - At most once per session: persists `agreementsAsked: true` in `dataDir/hook-sessions` before asking.
 * - No ask when nothing was done, when Counterphase is down, when the agent is unapproved, or when
 *   work updates are switched off or "Only when I ask".
 * - Claude Code only (Codex Stop hook is kept non-blocking metadata-only via `agent-event`).
 * - Marks a short local `stop-proposed` window so any new task/project sent by the agent in response
 *   arrives as `proposed` (never confirmed), even if the agent omits `state: "proposed"`.
 * - Also forwards allow-listed stop metadata to `POST /api/agent-events` for direct CLI callers.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { keyFileOf, readAgentOption, whoIsThis } from '../agents/programs.mjs';
import { createServerClient } from '../mcp/client.mjs';
import { readAgentEventsToken } from '../modules/agent-events/token.mjs';
import {
  newestMtimeOfPaths,
  readGitPorcelain,
  scanFolderActivity,
} from '../modules/progress/activity.mjs';
import {
  buildAllowListedEvent,
  detectEventSource,
  parseAdapterFlags,
  postAgentEvent,
} from './agent-event.mjs';
import {
  readHookInput,
  readHookSession,
  writeHookSession,
  writeStopProposedWindow,
} from './hook-session.mjs';

/** Hard cap from process start so the hook never delays or fails the session. */
const LIMIT_MS = 450;

/** Placeholder prompt for Comms review (see new-words-local-sort.md). */
export const MISSED_AGREEMENTS_PROMPT = "Did this session agree a task, reminder, date or promise that isn’t in Counterphase yet? If so, send it with update_work as proposed, so the person can confirm it.";

export const usage = 'counterphase session-stop         For the Claude Code Stop hook: ask once about missed agreements after real activity';

const programOf = (env) => (env.PLUGIN_ROOT ? 'codex' : env.CLAUDE_PLUGIN_ROOT ? 'claude' : '');

async function readRunningPort(dataDir) {
  try {
    const details = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
    if (Number.isInteger(details?.port) && details.port >= 1 && details.port <= 65535) return details.port;
  } catch {
    // Server is not running.
  }
  return null;
}

/**
 * Pure evaluation of whether the Stop hook should ask once about missed agreements.
 * Exported for direct unit testing.
 *
 * @param {{
 *   projectFolder: string,
 *   dataDir: string,
 *   sessionId?: string,
 *   stopHookActive?: boolean,
 *   hasActivityEvent?: boolean,
 *   now?: () => number,
 *   budgetMs?: number,
 * }} options
 * @returns {Promise<{ decision: 'block', reason: string } | null>}
 */
export async function evaluateAgreementsStop({
  projectFolder,
  dataDir,
  sessionId = '',
  stopHookActive = false,
  hasActivityEvent = false,
  now = Date.now,
  budgetMs = 180,
}) {
  // 1. Never loop: Claude Code sets stop_hook_active=true after a Stop hook has already triggered once.
  if (stopHookActive) return null;

  const realFolder = await fs.realpath(projectFolder).catch(() => projectFolder);
  const session = await readHookSession(dataDir, { sessionId, projectFolder: realFolder });

  // 2. At most once per session (even if stop_hook_active is omitted or a later turn ends).
  if (session.data?.agreementsAsked === true) return null;

  // 3. Require real session activity; when nothing was done, stay completely silent.
  let hasRealActivity = Boolean(hasActivityEvent);
  if (!hasRealActivity && session.data && Number.isFinite(session.data.startedAt)) {
    const scanBudget = Math.max(30, Math.min(100, budgetMs - 20));
    const gitBudget = Math.max(30, Math.min(100, budgetMs - 15));
    const [scan, git] = await Promise.all([
      scanFolderActivity(realFolder, { deadlineMs: scanBudget }),
      readGitPorcelain(realFolder, { timeoutMs: gitBudget }),
    ]);
    const gitFilesMtime = git?.changedPaths?.length
      ? await newestMtimeOfPaths(realFolder, git.changedPaths)
      : 0;
    const newestActivityMs = Math.max(scan.newestFileMtimeMs, scan.gitActivityMs, gitFilesMtime);
    const mtimeChanged = newestActivityMs > session.data.startedAt;
    const gitChanged = typeof session.data.gitStatus === 'string'
      && git?.porcelain !== undefined
      && git.porcelain !== session.data.gitStatus;
    hasRealActivity = mtimeChanged || gitChanged;
  }

  if (!hasRealActivity) return null;

  const at = now();
  await writeHookSession(dataDir, {
    sessionId,
    projectFolder: realFolder,
    data: {
      ...(session.data || {}),
      folder: realFolder,
      sessionId,
      agreementsAsked: true,
      agreementsAskedAt: at,
    },
  });
  return { decision: 'block', reason: MISSED_AGREEMENTS_PROMPT };
}

/**
 * Forward allow-listed stop metadata to `POST /api/agent-events` (best-effort, silent, deduplicated on server).
 */
async function forwardStopEvent({ rawInput, argv, dataDir, env, cwd, timeoutMs, now }) {
  try {
    const [port, token] = await Promise.all([readRunningPort(dataDir), readAgentEventsToken(dataDir)]);
    if (!port || !token) return;
    const flags = parseAdapterFlags(argv);
    const source = detectEventSource({
      flagSource: flags.source,
      env,
      stdinSource: typeof rawInput.source === 'string' ? rawInput.source : '',
    });
    const payload = buildAllowListedEvent(rawInput, {
      source,
      defaultEvent: flags.event || 'stop',
      fallbackCwd: cwd,
      now,
    });
    if (!payload) return;
    await postAgentEvent({ port, token, payload, timeoutMs: Math.max(15, timeoutMs) });
  } catch {
    // Silent on every error.
  }
}

/**
 * @param {{
 *   argv?: string[],
 *   dataDir: string,
 *   env?: NodeJS.ProcessEnv,
 *   stream?: NodeJS.ReadableStream,
 *   cwd?: string,
 *   now?: () => number,
 * }} options
 */
export async function run({
  argv = [],
  dataDir,
  env = process.env,
  stream = process.stdin,
  cwd = process.cwd(),
  now = Date.now,
}) {
  const startedRunAt = performance.now();
  const hardLimit = Math.round(Math.max(260, LIMIT_MS - process.uptime() * 1000));
  const timeLeft = () => Math.max(0, hardLimit - (performance.now() - startedRunAt));
  const killTimer = setTimeout(() => process.exit(0), hardLimit);
  killTimer.unref?.();

  try {
    const input = await readHookInput({ stream, timeoutMs: 25 });
    const sessionCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : cwd;
    const sessionId = typeof input.session_id === 'string' ? input.session_id : '';

    // Always forward allow-listed stop metadata (deduplicated server-side with agent-event).
    const forwardPromise = forwardStopEvent({
      rawInput: input,
      argv,
      dataDir,
      env,
      cwd: sessionCwd,
      timeoutMs: Math.min(120, Math.round(timeLeft() - 20)),
      now,
    });

    // Respect stop_hook_active immediately so the Stop hook never loops.
    if (input.stop_hook_active === true) {
      await forwardPromise;
      return;
    }

    // Claude Code only: Codex Stop hook stays non-blocking metadata-only.
    const who = whoIsThis({ named: readAgentOption(argv).named || programOf(env), env });
    if (!who || who.program !== 'Claude Code') {
      await forwardPromise;
      return;
    }

    // Without an approved agent key or running Counterphase with work updates enabled, stay silent.
    await fs.access(path.join(dataDir, 'modules', keyFileOf(who)));
    const remainingForServer = Math.round(Math.max(80, timeLeft() - 80));
    const client = createServerClient({ dataDir, startCommand: '', whoIsIt: () => who });
    const workState = await client.listWork(0, AbortSignal.timeout(remainingForServer));
    if (!workState || workState.scope !== 'new_chats') {
      await forwardPromise;
      return;
    }

    const remainingForEval = Math.round(Math.max(100, timeLeft() - 20));
    const result = await evaluateAgreementsStop({
      projectFolder: sessionCwd,
      dataDir,
      sessionId,
      stopHookActive: Boolean(input.stop_hook_active),
      now,
      budgetMs: remainingForEval,
    });

    await forwardPromise;

    if (result) {
      await writeStopProposedWindow(dataDir, { program: who.program, sessionId, at: now() });
      console.log(JSON.stringify(result));
    }
  } catch {
    // Silent on every error, including when Counterphase is down or work is switched off.
  } finally {
    clearTimeout(killTimer);
  }
}
