/**
 * Model Context Protocol over standard input and output, without an SDK.
 *
 * Implements revision 2026-07-28, where every request carries its own version, and the older
 * revisions that start with `initialize`, because many agents still use those.
 * https://modelcontextprotocol.io/specification/2026-07-28
 */
import { CounterphaseError } from '../errors.mjs';

export const PROTOCOL_VERSION = '2026-07-28';
export const LEGACY_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18']);
const SUPPORTED = [PROTOCOL_VERSION, ...LEGACY_VERSIONS];
const META = 'io.modelcontextprotocol/';
const MAX_LINE_CHARS = 1024 * 1024;
const CACHE = { ttlMs: 3_600_000, cacheScope: 'private' };

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const UNSUPPORTED_VERSION = -32022;

class ProtocolError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/**
 * @typedef {Object} Tool
 * @property {Record<string, unknown> & { name: string, inputSchema: any }} definition   Sent to the agent as it is
 * @property {(args: any, signal: AbortSignal) => Promise<string[]>} run                 Text blocks for the agent
 *
 * Resolves when the agent closes the connection and running requests have finished.
 *
 * @param {{
 *   input: import('node:stream').Readable, output: import('node:stream').Writable,
 *   serverInfo: { name: string, version: string }, instructions: string, tools: Tool[],
 *   onClient?: (name: string) => void,   What the agent's program calls itself
 * }} options
 */
export async function serveStdio({ input, output, serverInfo, instructions, tools, onClient = () => {} }) {
  const toolsByName = new Map(tools.map((tool) => [tool.definition.name, tool]));
  const capabilities = { tools: {} };
  /** @type {Map<string | number, AbortController>} */
  const running = new Map();
  const subscriptions = new Set();
  const pending = new Set();
  let legacy = false;

  const meet = (clientInfo) => typeof clientInfo?.name === 'string' && onClient(clientInfo.name);
  const write = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const fail = (id, code, message, data) => write({ ...(id === undefined ? {} : { id }), error: { code, message, ...(data ? { data } : {}) } });

  // The agent may close its end at any moment.
  output.on('error', () => input.destroy());

  try {
    for await (const line of readLines(input)) {
      if (line === null) fail(undefined, INVALID_REQUEST, 'The message is too large.');
      else if (line.trim()) receive(line);
    }
  } catch (err) {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err;
  }
  await Promise.all(pending);

  function receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return fail(undefined, PARSE_ERROR, 'The message is not valid JSON.');
    }
    const isObject = message && typeof message === 'object' && !Array.isArray(message);
    const id = isObject && (typeof message.id === 'string' || Number.isInteger(message.id)) ? message.id : undefined;
    const { method, params = {} } = isObject ? message : {};
    if (!isObject || message.jsonrpc !== '2.0' || typeof method !== 'string' || ('id' in message && id === undefined)) {
      return fail(id, INVALID_REQUEST, 'The message is not a valid request.');
    }
    if (id === undefined) {
      if (method === 'notifications/cancelled') {
        running.get(params?.requestId)?.abort();
        subscriptions.delete(params?.requestId);
      }
      return undefined;
    }
    if (running.has(id) || subscriptions.has(id)) return fail(id, INVALID_REQUEST, 'That request id is already in use.');
    const controller = new AbortController();
    running.set(id, controller);
    const work = answer(id, method, params, controller.signal)
      .then(
        (result) => result && !controller.signal.aborted && write({ id, result }),
        (err) => {
          if (controller.signal.aborted) return;
          if (err instanceof ProtocolError) fail(id, err.code, err.message, err.data);
          else fail(id, INTERNAL_ERROR, 'Counterphase could not complete that request.');
        },
      )
      .finally(() => {
        running.delete(id);
        pending.delete(work);
      });
    pending.add(work);
    return undefined;
  }

  async function answer(id, method, params, signal) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw new ProtocolError(INVALID_PARAMS, 'The parameters must be an object.');
    if (method === 'initialize') {
      legacy = true;
      meet(params.clientInfo);
      const protocolVersion = LEGACY_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : LEGACY_VERSIONS[0];
      return { protocolVersion, capabilities, serverInfo, instructions };
    }
    const meta = params._meta && typeof params._meta === 'object' ? params._meta : {};
    const version = meta[`${META}protocolVersion`];
    if (version === undefined && (legacy || method === 'ping')) {
      if (method === 'ping') return {};
      if (method === 'tools/list') return listTools();
      if (method === 'tools/call') return callTool(params, signal);
      throw new ProtocolError(METHOD_NOT_FOUND, 'Counterphase does not support that method.');
    }
    if (typeof version !== 'string') {
      throw new ProtocolError(INVALID_PARAMS, `Each request needs _meta["${META}protocolVersion"]. Supported: ${SUPPORTED.join(', ')}.`);
    }
    if (version !== PROTOCOL_VERSION) {
      throw new ProtocolError(UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: SUPPORTED, requested: version });
    }
    const clientCapabilities = meta[`${META}clientCapabilities`];
    if (!clientCapabilities || typeof clientCapabilities !== 'object' || Array.isArray(clientCapabilities)) {
      throw new ProtocolError(INVALID_PARAMS, `Each request needs _meta["${META}clientCapabilities"].`);
    }
    meet(meta[`${META}clientInfo`]);
    const complete = (result) => ({ resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: serverInfo } });
    switch (method) {
      case 'server/discover':
        return complete({ supportedVersions: SUPPORTED, capabilities, instructions, ...CACHE });
      case 'tools/list':
        return complete({ ...listTools(), ...CACHE });
      case 'tools/call':
        return complete(await callTool(params, signal));
      case 'subscriptions/listen':
        // Nothing here changes while it runs, so the stream stays open and silent until it is cancelled.
        subscriptions.add(id);
        write({ method: 'notifications/subscriptions/acknowledged', params: { _meta: { [`${META}subscriptionId`]: id }, notifications: {} } });
        return null;
      default:
        throw new ProtocolError(METHOD_NOT_FOUND, 'Counterphase does not support that method.');
    }
  }

  function listTools() {
    return { tools: tools.map(({ definition }) => definition) };
  }

  async function callTool({ name, arguments: args = {} }, signal) {
    const tool = toolsByName.get(name);
    if (!tool) throw new ProtocolError(INVALID_PARAMS, 'Counterphase has no tool with that name.');
    try {
      checkArguments(args, tool.definition.inputSchema);
      const blocks = await tool.run(args, signal);
      return { content: blocks.map((text) => ({ type: 'text', text })), isError: false };
    } catch (err) {
      if (!(err instanceof CounterphaseError)) throw err;
      // An error the agent can read and correct.
      return { content: [{ type: 'text', text: err.message }], isError: true };
    }
  }
}

/** Yields each line, or null once for a line that is too long. */
async function* readLines(input) {
  input.setEncoding('utf8');
  let buffer = '';
  let skipping = false;
  for await (const chunk of input) {
    const parts = chunk.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      if (!skipping) buffer += parts[i];
      if (buffer.length > MAX_LINE_CHARS) {
        buffer = '';
        skipping = true;
        yield null;
      }
      if (i < parts.length - 1) {
        if (!skipping) yield buffer;
        buffer = '';
        skipping = false;
      }
    }
  }
  if (buffer) yield buffer;
}

/** Checks the small part of JSON Schema that the tools use. Messages name the field, never its value. */
export function checkArguments(args, schema) {
  const invalid = (message) => new CounterphaseError(message, 'invalid_request');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid('The arguments must be an object.');
  for (const name of schema.required || []) if (!Object.hasOwn(args, name)) throw invalid(`"${name}" is required.`);
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties || {}, name)) {
      throw invalid(`Unknown argument. Use: ${Object.keys(schema.properties || {}).join(', ') || 'no arguments'}.`);
    }
    const problem = problemWith(value, schema.properties[name]);
    if (problem) throw invalid(`"${name}" ${problem}.`);
  }
}

function problemWith(value, rule) {
  switch (rule.type) {
    case 'boolean':
      return typeof value === 'boolean' ? '' : 'must be true or false';
    case 'integer':
      return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum
        ? ''
        : `must be a whole number from ${rule.minimum} to ${rule.maximum}`;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && value >= rule.minimum && value <= rule.maximum
        ? ''
        : `must be a number from ${rule.minimum} to ${rule.maximum}`;
    case 'array':
      if (!Array.isArray(value) || value.length < rule.minItems || value.length > rule.maxItems) {
        return `must be a list of ${rule.minItems} to ${rule.maxItems} entries`;
      }
      return value.map((entry) => problemWith(entry, rule.items)).find(Boolean) || '';
    case 'object':
      try {
        checkArguments(value, rule);
        return '';
      } catch (err) {
        return `has an entry that is not right: ${err.message.replace(/\.$/, '')}`;
      }
    default:
      if (typeof value !== 'string') return 'must be text';
      if (rule.enum && !rule.enum.includes(value)) return `must be one of: ${rule.enum.join(', ')}`;
      if (value.length < (rule.minLength || 0) || value.length > (rule.maxLength ?? Infinity)) {
        return `must have ${rule.minLength || 0} to ${rule.maxLength} characters`;
      }
      return '';
  }
}
