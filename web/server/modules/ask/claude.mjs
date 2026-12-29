/**
 * A question to the person's own Claude Code, with the tools of Ask and no others: no shell, no files, no web, none of its
 * own connections, settings or sessions. These limits belong to each start, so the server sets them every time, and
 * Counterphase keeps the conversation itself. A program that reports one tool more than it should is stopped at once.
 */
import { claudeFailure, readTokens, readWindows, startClaude } from '../ai/claude-code.mjs';
import { AiError } from '../ai/errors.mjs';
import { runGuarded, unsafe } from '../ai/guarded-program.mjs';
import { openEndpoint, SERVER_NAME } from './endpoint.mjs';

const NAME = 'Claude Code';
const TIMEOUT_MS = 5 * 60_000;
/** The person waits, so a problem is said soon and not after ten tries. */
const FEW_TRIES = { CLAUDE_CODE_MAX_RETRIES: '2' };
/** What the program needs none of: what the person said to it elsewhere, what it remembers, and what they set up in it. */
const HIDDEN = ['CLAUDE.md', 'projects', 'history.jsonl', 'todos', 'file-history', 'shell-snapshots', 'session-env', 'paste-cache', 'plans', 'tasks', 'agents', 'commands', 'skills', 'plugins', 'settings.json', 'settings.local.json'];
const PREFIX = `mcp__${SERVER_NAME}__`;

/** Like `claudeArguments`, without `--safe-mode`: that also switches off the tools given here. Checked with Claude Code 2.1.346. */
export const talkArguments = ({ model, systemPrompt, config }) => [
  '--print', '--input-format', 'text', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--model', model, '--effort', 'low',
  '--tools', '', '--strict-mcp-config', '--mcp-config', config, '--allowedTools', `mcp__${SERVER_NAME}`,
  '--setting-sources', '', '--restricted', '--disable-slash-commands', '--no-chrome',
  '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--no-session-persistence',
  '--system-prompt-snapshot', 'off', '--system-prompt', systemPrompt,
];

/**
 * Extracts a string field from partial JSON as it streams in (e.g. write_mail's "text" argument).
 * Stops before any incomplete trailing escape sequence so the next chunk completes it cleanly.
 */
export function extractJsonStringField(raw, field) {
  const match = new RegExp(`"${field}"\\s*:\\s*"`).exec(raw);
  if (!match) return null;
  let out = '';
  for (let i = match.index + match[0].length; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') return out;
    if (ch === '\\') {
      if (i + 1 >= raw.length) break;
      const next = raw[i + 1];
      if (next === 'n') { out += '\n'; i += 1; }
      else if (next === 'r') { out += '\r'; i += 1; }
      else if (next === 't') { out += '\t'; i += 1; }
      else if (next === 'b') { out += '\b'; i += 1; }
      else if (next === 'f') { out += '\f'; i += 1; }
      else if (next === '"' || next === '\\' || next === '/') { out += next; i += 1; }
      else if (next === 'u') {
        if (i + 5 >= raw.length) break;
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 5; }
        else break;
      } else { out += next; i += 1; }
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * @param {{ model: string, systemPrompt: string, prompt: string, folder: string, signal: AbortSignal, timeoutMs?: number, now?: () => number,
 *   talk: { tools: import('./endpoint.mjs').Tool[], onText: (text: string) => void, onMailText?: (about: { text: string, at?: string, isNew?: boolean }) => void }, env?: NodeJS.ProcessEnv, extraEnv?: NodeJS.ProcessEnv,
 *   platform?: NodeJS.Platform, home?: string, isWithoutKeychain?: boolean, localPorts?: number[] }} options   `onText` gets all of the answer so far
 * @returns {Promise<{ text: string, windows?: import('../ai/meter.mjs').Window[], tokens?: [number, number] }>}
 */
export async function talkToClaude({ model, systemPrompt, prompt, signal, timeoutMs = TIMEOUT_MS, now = Date.now, talk, ...place }) {
  const endpoint = await openEndpoint(talk.tools);
  const allowed = talk.tools.map(({ definition }) => `${PREFIX}${definition.name}`).sort();
  let result = null;
  let windows;
  let limitedUntil = 0;
  let started = false;
  let text = '';
  let mailJson = null;
  let lastMailText = '';

  function onEvent(event) {
    if (event?.type === 'system' && event.subtype === 'init') {
      const tools = Array.isArray(event.tools) ? [...event.tools].sort() : null;
      const servers = Array.isArray(event.mcp_servers) ? event.mcp_servers : [];
      if (JSON.stringify(tools) !== JSON.stringify(allowed) || servers.length !== 1 || servers[0]?.name !== SERVER_NAME) throw unsafe(NAME);
      started = true;
    } else if (event?.type === 'stream_event') {
      const { type, delta, content_block: block } = event.event || {};
      // What it said before it used a tool makes room for the answer.
      if (type === 'message_start') {
        text = '';
        mailJson = null;
        lastMailText = '';
      } else if (type === 'content_block_start' && block?.type === 'tool_use' && block.name === `${PREFIX}write_mail`) {
        mailJson = '';
        lastMailText = '';
      } else if (type === 'content_block_stop') {
        mailJson = null;
      } else if (type === 'content_block_delta' && delta?.type === 'text_delta') {
        text += delta.text;
        talk.onText(text);
      } else if (type === 'content_block_delta' && delta?.type === 'input_json_delta' && mailJson !== null && typeof delta.partial_json === 'string') {
        mailJson += delta.partial_json;
        const partial = extractJsonStringField(mailJson, 'text');
        if (partial && partial !== lastMailText) {
          lastMailText = partial;
          const at = extractJsonStringField(mailJson, 'at') || 'whole';
          const isNew = /"new"\s*:\s*true\b/.test(mailJson);
          talk.onMailText?.({ text: partial, at, isNew });
        }
      }
    } else if (event?.type === 'assistant') {
      const content = event.message?.content;
      const isKnown = (block) => ['text', 'thinking', 'redacted_thinking'].includes(block?.type) || (block?.type === 'tool_use' && allowed.includes(block.name));
      if (!started || !Array.isArray(content)) throw unsafe(NAME);
      // Its tools were checked above, so a name that is not there does nothing. The model made it up, or an item told it to.
      if (!content.every(isKnown)) throw new AiError('unusable', 'Your AI tried something that it has no tool for, so it was stopped. Try again in other words.');
    } else if (event?.type === 'rate_limit_event') {
      const info = event.rate_limit_info || {};
      windows = readWindows(info.unifiedWindows) || windows;
      if (info.status === 'rejected') limitedUntil = info.resetsAt * 1000 || now() + 3_600_000;
    } else if (event?.type === 'result') result = event;
  }

  try {
    const { cleanUp, ...ready } = await startClaude((file) => talkArguments({ model, systemPrompt, config: file('tools.json') }), { ...place, localPorts: [endpoint.port, ...(place.localPorts || [])], extraEnv: { ...FEW_TRIES, ...place.extraEnv }, files: { 'tools.json': endpoint.config }, hidden: HIDDEN });
    try {
      await runGuarded({ name: NAME, ...ready, input: prompt, signal, timeoutMs, onEvent }).done;
    } finally {
      await cleanUp();
    }
  } finally {
    endpoint.close();
  }
  const answer = typeof result?.result === 'string' ? result.result : '';
  if (!result || result.is_error || !started) throw claudeFailure({ result, started, limitedUntil, windows, at: now() });
  const tokens = readTokens(result.usage);
  return { text: answer, ...(windows ? { windows } : {}), ...(tokens ? { tokens } : {}) };
}
