/**
 * The tools of one question for the agent's program, as an MCP server on this computer. It lives as long as the question,
 * at a port of its own, and answers only who has the key that this one program got.
 */
import crypto from 'node:crypto';
import http from 'node:http';

import { CounterphaseError } from '../../errors.mjs';
import { checkArguments } from '../../mcp/protocol.mjs';

const MAX_BODY = 512 * 1024;
export const SERVER_NAME = 'counterphase';

/** @typedef {{ definition: { name: string, inputSchema: any }, run: (args: any) => Promise<string> }} Tool */

/** What a tool says, also when it can't. The agent can read that and do better. @param {Tool[]} tools */
export async function callTool(tools, name, args = {}) {
  const tool = tools.find(({ definition }) => definition.name === name);
  if (!tool) return { text: 'There is no tool with that name.', isError: true };
  try {
    checkArguments(args, tool.definition.inputSchema);
    return { text: await tool.run(args), isError: false };
  } catch (err) {
    return { text: err instanceof CounterphaseError ? err.message : 'Counterphase could not do that.', isError: true };
  }
}

/** @param {Tool[]} tools */
export async function openEndpoint(tools) {
  const key = crypto.randomBytes(32).toString('base64url');
  const expected = crypto.createHash('sha256').update(`Bearer ${key}`).digest();
  const isAllowed = (given) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(given || '')).digest(), expected);
  let port = 0;

  async function answer({ method, params = {} }) {
    if (method === 'initialize') return { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: SERVER_NAME, version: '1' } } };
    if (method === 'ping') return { result: {} };
    if (method === 'tools/list') return { result: { tools: tools.map(({ definition }) => definition) } };
    if (method === 'tools/call') {
      const { text, isError } = await callTool(tools, params.name, params.arguments);
      return { result: { content: [{ type: 'text', text }], isError } };
    }
    return { error: { code: -32601, message: 'Counterphase does not support that method.' } };
  }

  const server = http.createServer(async (req, res) => {
    const end = (status, body) => {
      res.writeHead(status, body ? { 'Content-Type': 'application/json' } : {});
      res.end(body && JSON.stringify(body));
    };
    try {
      if (req.headers.host !== `127.0.0.1:${port}` || req.headers.origin !== undefined || !isAllowed(req.headers.authorization)) return end(403);
      if (req.method !== 'POST') return end(405);
      let text = '';
      for await (const chunk of req) {
        text += chunk;
        if (text.length > MAX_BODY) return end(413);
      }
      const message = JSON.parse(text);
      if (message?.id === undefined) return end(202);
      return end(200, { jsonrpc: '2.0', id: message.id, ...(await answer(message)) });
    } catch {
      return res.headersSent ? res.destroy() : end(400);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  ({ port } = /** @type {import('node:net').AddressInfo} */ (server.address()));
  return {
    port,
    config: JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'http', url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${key}` } } } }),
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
