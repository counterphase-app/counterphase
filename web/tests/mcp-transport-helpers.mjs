import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { approveAgent, hasRegister } from './approved-agent.mjs';

const SCRIPT = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
export const VERSION = '2026-07-28';
export const META = {
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

/** A small protocol client that checks every line of output. The person approved it once a server runs, unless `isApproved` is false. */
export function connect(t, dataDir, { isApproved = true } = {}) {
  let clientName = META['io.modelcontextprotocol/clientInfo'].name;
  const child = spawn(process.execPath, [SCRIPT, 'mcp'], { env: { PATH: process.env.PATH, HOME: dataDir, COUNTERPHASE_DATA_DIR: dataDir } });
  t.after(() => child.kill('SIGKILL'));
  const received = [];
  const waiting = [];
  let buffer = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const message = JSON.parse(line);
      assert.equal(message.jsonrpc, '2.0');
      received.push(message);
    }
    for (const check of [...waiting]) check();
  });
  const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  const until = (match) => new Promise((resolve) => {
    const check = () => {
      const found = received.find(match);
      if (!found) return;
      waiting.splice(waiting.indexOf(check), 1);
      resolve(found);
    };
    waiting.push(check);
    check();
  });
  let nextId = 0;
  const raw = (text) => child.stdin.write(`${text}\n`);
  const request = async (method, params = {}, meta = META) => {
    if (params.clientInfo) clientName = params.clientInfo.name;
    if (isApproved && method === 'tools/call' && hasRegister(dataDir)) await approveAgent(dataDir, { clientName, home: dataDir });
    const id = `r${(nextId += 1)}`;
    raw(JSON.stringify({ jsonrpc: '2.0', id, method, params: meta ? { ...params, _meta: meta } : params }));
    return until((message) => message.id === id);
  };
  const call = async (name, args) => {
    const { result, error } = await request('tools/call', { name, ...(args ? { arguments: args } : {}) });
    assert.ok(result, error?.message);
    const text = result.content.map((block) => block.text).join('\n');
    const marked = /<(counterphase-content-[0-9a-f]{16})>\n([\s\S]*)\n<\/\1>/.exec(text);
    return { isError: result.isError, text, data: marked && JSON.parse(marked[2]) };
  };
  return { child, received, raw, request, call, until, exited, stderr: () => stderr, end: () => (child.stdin.end(), exited) };
}
