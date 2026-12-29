// SECURITY REVIEW REQUIRED
/**
 * JSON-RPC 2.0 over the loopback-only, agent-authenticated HTTP route for the Claude and ChatGPT apps.
 *
 * Mirrors `serveStdio` (`web/server/mcp/protocol.mjs`) where it matters: the same server info, the same
 * `INSTRUCTIONS`, the same tool definitions from `createTools`, and the same text-block result shape for
 * `tools/call`. One request per POST; there are no subscriptions or streaming.
 */
import { CounterphaseError } from '../errors.mjs';
import { checkArguments, LEGACY_VERSIONS, PROTOCOL_VERSION } from './protocol.mjs';
import { createTools, INSTRUCTIONS } from './tools.mjs';
import { createLocalClient } from './local-client.mjs';

const SERVER_INFO = Object.freeze({ name: 'counterphase', title: 'Counterphase', version: '1.2.0' });
const SUPPORTED_VERSIONS = [PROTOCOL_VERSION, ...LEGACY_VERSIONS];
const CAPABILITIES = Object.freeze({ tools: {} });
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const errorOf = (id, code, message) => ({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message } });

/**
 * @param {import('../contract.mjs').ModuleContext} ctx
 * @returns {(about: { body: string | null }) => Promise<{ status: number, body: unknown }>}
 */
export function createRemoteHandler(ctx) {
  const tools = createTools({ client: createLocalClient(ctx) });
  const toolsByName = new Map(tools.map((tool) => [tool.definition.name, tool]));

  /** @returns {Promise<{ result?: unknown, error?: { code: number, message: string } }>} */
  async function answer({ method, params = {} }) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return { error: { code: INVALID_PARAMS, message: 'The parameters must be an object.' } };
    }
    if (method === 'initialize') {
      return {
        result: {
          protocolVersion: SUPPORTED_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSION,
          capabilities: CAPABILITIES,
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      };
    }
    if (method === 'ping') return { result: {} };
    if (method === 'tools/list') return { result: { tools: tools.map(({ definition }) => definition) } };
    if (method === 'tools/call') return callTool(params);
    return { error: { code: METHOD_NOT_FOUND, message: 'Counterphase does not support that method.' } };
  }

  async function callTool({ name, arguments: args = {} }) {
    const tool = toolsByName.get(name);
    if (!tool) return { error: { code: INVALID_PARAMS, message: 'Counterphase has no tool with that name.' } };
    try {
      checkArguments(args, tool.definition.inputSchema);
      const blocks = await tool.run(args, new AbortController().signal);
      return { result: { content: blocks.map((text) => ({ type: 'text', text })), isError: false } };
    } catch (err) {
      if (!(err instanceof CounterphaseError)) throw err;
      // An error the agent can read and correct, exactly as with the local MCP.
      return { result: { content: [{ type: 'text', text: err.message }], isError: true } };
    }
  }

  return async function handleRemote({ body }) {
    if (body === null) {
      return { status: 200, body: errorOf(undefined, INVALID_REQUEST, 'The message is too large.') };
    }
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return { status: 200, body: errorOf(undefined, PARSE_ERROR, 'The message is not valid JSON.') };
    }
    const isObject = message && typeof message === 'object' && !Array.isArray(message);
    const id = isObject && (typeof message.id === 'string' || Number.isInteger(message.id)) ? message.id : undefined;
    const { method, params = {} } = isObject ? message : {};
    if (!isObject || message.jsonrpc !== '2.0' || typeof method !== 'string' || ('id' in message && id === undefined)) {
      return { status: 200, body: errorOf(id, INVALID_REQUEST, 'The message is not a valid request.') };
    }
    if (id === undefined) return { status: 202, body: { ok: true } }; // A notification: nothing to answer.
    try {
      const { result, error } = await answer({ method, params });
      return { status: 200, body: { jsonrpc: '2.0', id, ...(error ? { error } : { result }) } };
    } catch {
      return { status: 200, body: errorOf(id, INTERNAL_ERROR, 'Counterphase could not complete that request.') };
    }
  };
}
