/**
 * One question to the person's own, unmodified Claude Code, with everything except answering switched off.
 *
 * The article text goes in on stdin and never into an argument. Claude Code reports its tools before it
 * contacts a model. If it ever reports one, or tries to use one, the call is ended and the AI is switched
 * off until the person looks at it. The system adds its own wall: see guarded-program.mjs.
 */
import os from 'node:os';
import path from 'node:path';

import { findTrustedCli } from '../../ai-detect.mjs';
import { AiError } from './errors.mjs';
import { prepare, runGuarded, unsafe, wallProblem } from './guarded-program.mjs';
import { normalizeUsage, withUsage } from './usage-normalize.mjs';

const NAME = 'Claude Code';
/** "default" in setup. Sorting does not need a larger model. */
export const DEFAULT_CLAUDE_MODEL = 'haiku';

/** Every way to act, and every source of outside instructions, is off. Checked with Claude Code 2.1.346. */
export function claudeArguments({ model, systemPrompt }) {
  return [
    '--print', '--output-format', 'stream-json', '--verbose',
    '--model', model === 'default' ? DEFAULT_CLAUDE_MODEL : model,
    '--effort', 'low',
    '--tools', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--setting-sources', '',
    '--safe-mode', '--restricted', '--disable-slash-commands', '--no-chrome',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--no-session-persistence',
    '--system-prompt', systemPrompt,
  ];
}

/** The file with the sign-in on Linux, and the beginnings of what it makes beside it for a moment, to renew the sign-in. On macOS that is in the keychain. */
const SIGN_IN = '.credentials.json';
const WRITES = [SIGN_IN, '.oauth_refresh.lock', '.storage-write.lock'];
/** The model, and renewing the sign-in. */
const HOSTS = ['api.anthropic.com', 'platform.claude.com'];

/** The plain command of the program for what is left. It asks no model and costs nothing. */
const USAGE_ARGUMENTS = [
  '--print', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  '--setting-sources', '', '--no-chrome', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--no-session-persistence', '/usage',
];

/**
 * Makes the program ready, behind the wall of guarded-program.mjs.
 * @param {string[] | ((file: (name: string) => string) => string[])} args
 * @param {{ folder: string, env?: NodeJS.ProcessEnv, extraEnv?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string, files?: Record<string, string>, hidden?: string[], isWithoutKeychain?: boolean, localPorts?: number[] }} place   `extraEnv` and `isWithoutKeychain` are for tests
 */
export async function startClaude(args, { folder, env = process.env, extraEnv = {}, platform = process.platform, home = os.homedir(), files, hidden, isWithoutKeychain, localPorts }) {
  const problem = await wallProblem(platform);
  if (problem) throw new AiError('attention', problem);
  const cli = await findTrustedCli('claude', { env, home });
  if (!cli) throw new AiError('attention', 'Claude Code was not found on this computer. Install it or choose another AI in Settings.');
  const settings = env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude');
  // Nothing from the session that started Counterphase is passed on, and no API key that would be billed.
  return prepare({
    cli, args, files, folder, home, settings, hidden, writes: WRITES, signIn: SIGN_IN, isWithoutKeychain, localPorts, hosts: HOSTS,
    env: {
      ...(env.USER ? { USER: env.USER, LOGNAME: env.USER } : {}),
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ...(env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: settings } : {}),
      ...extraEnv,
    },
  });
}

/**
 * @param {{
 *   model: string, systemPrompt: string, prompt: string, folder: string, signal: AbortSignal,
 *   timeoutMs?: number, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string, now?: () => number,
 * }} options  `folder` is Counterphase's own place for this program
 * @returns {Promise<{ text: string, windows?: import('./meter.mjs').Window[], tokens?: [number, number], model?: string, usage: ReturnType<typeof normalizeUsage> }>}
 */
export async function askClaudeCode({ model, systemPrompt, prompt, signal, timeoutMs = 120_000, now = Date.now, ...place }) {
  const { cleanUp, ...ready } = await startClaude(claudeArguments({ model, systemPrompt }), place);
  let started = false;
  let result = null;
  let windows;
  let limitedUntil;
  let limited = false;
  let assistantModel;

  function onEvent(event) {
    if (event?.type === 'system' && event.subtype === 'init') {
      const isEmpty = (list) => Array.isArray(list) && list.length === 0;
      if (!isEmpty(event.tools) || !isEmpty(event.mcp_servers)) throw unsafe(NAME);
      started = true;
    } else if (event?.type === 'assistant') {
      const content = event.message?.content;
      if (!started || !Array.isArray(content) || content.some((block) => !['text', 'thinking', 'redacted_thinking'].includes(block?.type))) throw unsafe(NAME);
      if (!assistantModel && typeof event.message?.model === 'string' && event.message.model !== '<synthetic>') assistantModel = event.message.model;
    } else if (event?.type === 'rate_limit_event') {
      const info = event.rate_limit_info || {};
      windows = readWindows(info.unifiedWindows) || windows;
      if (info.status === 'rejected') {
        limited = true;
        if (Number.isFinite(info.resetsAt)) limitedUntil = info.resetsAt * 1000;
      }
    } else if (event?.type === 'result') {
      result = event;
    }
  }

  try {
    await runGuarded({ name: NAME, ...ready, input: prompt, signal, timeoutMs, onEvent }).done;
  } finally {
    await cleanUp();
  }
  const text = typeof result?.result === 'string' ? result.result : '';
  if (result && !result.is_error && started && text) {
    const usage = normalizeUsage('claude', result);
    if (!usage.model && assistantModel) usage.model = assistantModel;
    return withUsage({
      text,
      ...(windows ? { windows } : {}),
      ...(usage.tokens ? { tokens: usage.tokens } : {}),
      ...(usage.model ? { model: usage.model } : {}),
    }, usage);
  }
  throw claudeFailure({ result, started, limited, limitedUntil, windows });
}

/** Why there is no answer, in words for the person. @returns {AiError} */
export function claudeFailure({ result, started, limited, limitedUntil, windows }) {
  const text = typeof result?.result === 'string' ? result.result : '';
  const status = Number(result?.api_error_status) || 0;
  if (limited || limitedUntil || status === 429 || /\blimit\b/i.test(text)) {
    return new AiError('limit', 'Your Claude allowance is used up for now.', { until: limitedUntil || undefined, windows });
  }
  if (status === 401 || status === 403 || /log ?in\b|authenticat/i.test(text)) {
    return new AiError('attention', 'Claude Code is not signed in. Open Claude Code, sign in, then try again here.');
  }
  if (status === 404 || /\bmodel\b/i.test(text)) {
    return new AiError('attention', 'Claude Code does not offer the chosen model. Choose another one in Settings.');
  }
  if (result?.is_error && !result.total_cost_usd) return new AiError('temporary', 'Claude did not answer. Counterphase tries again later.');
  if (!started) return new AiError('temporary', 'Claude Code stopped before it could answer. Counterphase tries again later.');
  return new AiError('unusable', 'Claude Code stopped before it finished its answer.');
}

const WINDOW_NAMES = { five_hour: 'session', seven_day: 'week' };

export function readWindows(all) {
  const found = Object.entries(WINDOW_NAMES).flatMap(([key, name]) => {
    const { utilization, resetsAt } = all?.[key] || {};
    return Number.isFinite(utilization) ? [{ name, used: utilization, ...(resetsAt > 0 ? { resetsAt: resetsAt * 1000 } : {}) }] : [];
  });
  return found.length ? found : undefined;
}

export function readTokens(usage) {
  return normalizeUsage('claude', { usage }).tokens;
}

/** What is left, as Claude Code itself says it. @returns {Promise<import('./meter.mjs').Window[] | null>} null when it does not say */
export async function readClaudeLimits({ signal, timeoutMs = 20_000, now = Date.now, ...place }) {
  const { cleanUp, ...ready } = await startClaude(USAGE_ARGUMENTS, place);
  let text = '';
  try {
    await runGuarded({
      name: NAME, ...ready, input: '', signal, timeoutMs,
      onEvent(event) {
        // A version that does not know the command would send it to a model.
        if (event?.type === 'assistant' && event.message?.model !== '<synthetic>') throw new AiError('temporary', 'Claude Code does not say what is left.');
        if (event?.type === 'result' && !event.is_error && event.num_turns === 0) text = String(event.result);
      },
    }).done;
  } finally {
    await cleanUp();
  }
  return readUsageText(text, now());
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Written for people, so a line that looks different says nothing. */
export function readUsageText(text, at) {
  const found = [['session', /^Current session: (\d+(?:\.\d+)?)% used(.*)$/m], ['week', /^Current week \(all models\): (\d+(?:\.\d+)?)% used(.*)$/m]].flatMap(([name, line]) => {
    const [, percent, rest] = /** @type {RegExp} */ (line).exec(text) || [];
    if (percent === undefined) return [];
    const resetsAt = readReset(rest, at);
    return [{ name, used: Number(percent) / 100, ...(resetsAt ? { resetsAt } : {}) }];
  });
  return found.length ? found : null;
}

function readReset(text, at) {
  const [, month, day, hour, minute = '0', half, zone] = /resets (?:([A-Z][a-z]{2}) (\d{1,2}) at )?(\d{1,2})(?::(\d{2}))?(am|pm) \(([\w/+-]+)\)/.exec(text) || [];
  // Only the time zone of this computer can be read without guessing.
  if (!hour || zone !== Intl.DateTimeFormat().resolvedOptions().timeZone) return null;
  const time = new Date(at);
  time.setHours((Number(hour) % 12) + (half === 'pm' ? 12 : 0), Number(minute), 0, 0);
  if (month) {
    if (!MONTHS.includes(month)) return null;
    time.setMonth(MONTHS.indexOf(month), Number(day));
    if (time.getTime() < at - 30 * 86_400_000) time.setFullYear(time.getFullYear() + 1);
  } else if (time.getTime() < at) time.setDate(time.getDate() + 1);
  return time.getTime();
}
