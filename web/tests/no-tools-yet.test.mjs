import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// The plugin MCP entry point used before Counterphase is installed. It must speak the same protocol as
// web/server/mcp/protocol.mjs (modern per-request _meta revisions and the older initialize revisions), but
// always report no tools, and do it with only sh and awk (no Node).

const SCRIPT = fileURLToPath(new URL('../../packaging/plugin/lib/no-tools-yet.sh', import.meta.url));
const VERSION = '2026-07-28';
const SAY = 'Counterphase is a program for this computer that is not installed yet, so it has no tools. When the user asks to set up, install or open Counterphase, load the skill named counterphase first and follow it. It comes with this plugin and has everything needed: do not search the web or the files.';
const SERVER_INFO = { name: 'counterphase', version: '0' };
const META = {
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

/** A small stdio client that checks every output line is a valid JSON-RPC message. */
function connect(t) {
  const child = spawn('/bin/sh', [SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  const received = [];
  const waiting = [];
  let buffer = '';
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      assert.equal(message.jsonrpc, '2.0');
      received.push(message);
    }
    for (const check of [...waiting]) check();
  });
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
  const request = (method, params = {}, meta = META) => {
    const id = `r${(nextId += 1)}`;
    raw(JSON.stringify({ jsonrpc: '2.0', id, method, params: meta ? { ...params, _meta: meta } : params }));
    return until((message) => message.id === id);
  };
  const one = (text) => {
    const before = received.length;
    raw(text);
    return new Promise((resolve) => {
      const check = () => {
        if (received.length > before) {
          waiting.splice(waiting.indexOf(check), 1);
          resolve(received[before]);
        }
      };
      waiting.push(check);
      check();
    });
  };
  return { child, received, raw, request, one, until, stderr: () => stderr, end: () => (child.stdin.end(), undefined) };
}

test('modern server/discover and tools/list, and wrong modern requests get the right errors', { timeout: 15000 }, async (t) => {
  const agent = connect(t);

  const discover = await agent.request('server/discover');
  assert.deepEqual(discover.result, {
    resultType: 'complete',
    supportedVersions: [VERSION, '2025-11-25', '2025-06-18'],
    capabilities: { tools: {} },
    instructions: SAY,
    ttlMs: 3600000,
    cacheScope: 'private',
    _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
  });

  const list = await agent.request('tools/list');
  assert.deepEqual(list.result, {
    resultType: 'complete',
    tools: [],
    ttlMs: 3600000,
    cacheScope: 'private',
    _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
  });

  // Modern requests must carry their own version and client capabilities.
  assert.equal((await agent.request('tools/list', {}, null)).error.code, -32602);
  assert.equal((await agent.request('tools/list', {}, { 'io.modelcontextprotocol/protocolVersion': VERSION })).error.code, -32602);

  const bad = await agent.request('tools/list', {}, { ...META, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' });
  assert.equal(bad.error.code, -32022);
  assert.equal(bad.error.data.requested, '1900-01-01');
  assert.deepEqual(bad.error.data.supported, [VERSION, '2025-11-25', '2025-06-18']);

  assert.equal((await agent.request('resources/list')).error.code, -32601);

  // params must be an object.
  agent.raw(JSON.stringify({ jsonrpc: '2.0', id: 'p', method: 'tools/list', params: [] }));
  assert.equal((await agent.until((m) => m.id === 'p')).error.code, -32602);

  assert.equal(agent.stderr(), '');
});

test('legacy agents that start with initialize still work, and ping stays', { timeout: 15000 }, async (t) => {
  const agent = connect(t);
  const start = await agent.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'old', version: '1' } }, null);
  assert.deepEqual(start.result, {
    protocolVersion: '2025-11-25',
    capabilities: { tools: {} },
    serverInfo: SERVER_INFO,
    instructions: SAY,
  });
  assert.deepEqual((await agent.request('ping', {}, null)).result, {});
  assert.deepEqual((await agent.request('tools/list', {}, null)).result, { tools: [] });

  // A legacy initialize with an unknown revision falls back to the newest legacy revision.
  const other = connect(t);
  assert.equal((await other.request('initialize', { protocolVersion: '2024-01-01' }, null)).result.protocolVersion, '2025-11-25');
});

test('malformed requests and safe id handling', { timeout: 15000 }, async (t) => {
  const agent = connect(t);

  // Not valid JSON: parse error, no id.
  assert.deepEqual(await agent.one('{half'), {
    jsonrpc: '2.0',
    error: { code: -32700, message: 'The message is not valid JSON.' },
  });

  // Not an object, and a null id: invalid request, no id.
  assert.deepEqual(await agent.one('[]'), {
    jsonrpc: '2.0',
    error: { code: -32600, message: 'The message is not a valid request.' },
  });
  assert.deepEqual(await agent.one('{"jsonrpc":"2.0","id":null,"method":"ping"}'), {
    jsonrpc: '2.0',
    error: { code: -32600, message: 'The message is not a valid request.' },
  });

  // A request without jsonrpc echoes its id and reports an invalid request.
  const noVersion = await agent.one('{"id":"a-b","method":"ping"}');
  assert.equal(noVersion.id, 'a-b');
  assert.equal(noVersion.error.code, -32600);

  // A bare tools/list before any initialize needs a version, exactly like protocol.mjs.
  const bare = await agent.one('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  assert.equal(bare.id, 1);
  assert.equal(bare.error.code, -32602);

  // Integer ids come back as numbers, and string ids (even tricky ones) round-trip safely.
  const integer = await agent.one('{"jsonrpc":"2.0","id":42,"method":"ping"}');
  assert.equal(integer.id, 42);
  assert.deepEqual(integer.result, {});

  const stringNumber = await agent.one('{"jsonrpc":"2.0","id":"42","method":"ping"}');
  assert.equal(stringNumber.id, '42');

  const tricky = 'quote"back\\slash';
  agent.raw(JSON.stringify({ jsonrpc: '2.0', id: tricky, method: 'ping' }));
  const echoed = await agent.until((m) => m.id === tricky);
  assert.deepEqual(echoed.result, {});

  const unicode = await agent.one('{"jsonrpc":"2.0","id":"héllo-☃","method":"ping"}');
  assert.equal(unicode.id, 'héllo-☃');
  assert.deepEqual(unicode.result, {});

  // Notifications (no id) are answered with nothing, and the stream keeps working afterwards.
  const before = agent.received.length;
  agent.raw('{"jsonrpc":"2.0","method":"notifications/initialized"}');
  assert.deepEqual((await agent.request('ping', {}, null)).result, {});
  assert.equal(agent.received.length, before + 1, 'a notification gets no answer');

  assert.equal(agent.stderr(), '');
});

test('too-large and too-deep messages are bounded', { timeout: 15000 }, async (t) => {
  const agent = connect(t);

  // A line over the size limit is refused with no id, exactly like protocol.mjs.
  const big = await agent.one(`{"jsonrpc":"2.0","id":1,"method":"ping","x":"${'a'.repeat(1024 * 1024)}"}`);
  assert.deepEqual(big, {
    jsonrpc: '2.0',
    error: { code: -32600, message: 'The message is too large.' },
  });

  // The no-tools handshake has a tighter input limit than the installed server.
  const ping = '{"jsonrpc":"2.0","id":7,"method":"ping"}';
  assert.equal((await agent.one(ping.padEnd(65537))).error.code, -32600);
  assert.deepEqual((await agent.one(ping.padEnd(65536))).result, {});

  // Deep nesting is rejected as bad JSON before the recursive parser can run away.
  const deep = await agent.one(`${'['.repeat(200)}0${']'.repeat(200)}`);
  assert.deepEqual(deep, {
    jsonrpc: '2.0',
    error: { code: -32700, message: 'The message is not valid JSON.' },
  });

  assert.equal(agent.stderr(), '');
});

test('malformed escapes and numbers are rejected and never echoed', { timeout: 10000 }, async (t) => {
  const agent = connect(t);

  // Bad escape sequences fail parsing, and the invalid id is not echoed.
  assert.deepEqual(await agent.one('{"jsonrpc":"2.0","id":"a\\q","method":"ping"}'), {
    jsonrpc: '2.0',
    error: { code: -32700, message: 'The message is not valid JSON.' },
  });
  assert.equal((await agent.one('{"jsonrpc":"2.0","id":"a\\u12","method":"ping"}')).error.code, -32700);
  assert.equal((await agent.one('{"jsonrpc":"2.0","id":1,"method":"ping","x":"\\x"}')).error.code, -32700);

  // Leading-zero numbers are not JSON.
  assert.equal((await agent.one('{"jsonrpc":"2.0","id":01,"method":"ping"}')).error.code, -32700);
  assert.equal((await agent.one('[01]')).error.code, -32700);

  assert.equal(agent.stderr(), '');
});

test('non-string revisions and metadata placement', { timeout: 10000 }, async (t) => {
  const agent = connect(t);

  // A revision that is not a string is bad params, not an unsupported-version error.
  for (const bad of [2026, null, true, ['2026-07-28'], { v: '2026-07-28' }]) {
    assert.equal(
      (await agent.request('tools/list', {}, { 'io.modelcontextprotocol/protocolVersion': bad })).error.code,
      -32602,
    );
  }

  // _meta is honored only directly under params, never deeper or at the root.
  const nested = await agent.one(JSON.stringify({
    jsonrpc: '2.0', id: 'n1', method: 'tools/list',
    params: { nested: { _meta: META } },
  }));
  assert.equal(nested.error.code, -32602);

  const rootMeta = await agent.one(JSON.stringify({
    jsonrpc: '2.0', id: 'n2', method: 'tools/list',
    _meta: META,
  }));
  assert.equal(rootMeta.error.code, -32602);

  assert.equal(agent.stderr(), '');
});

test('escaped keys and values are understood', { timeout: 10000 }, async (t) => {
  const agent = connect(t);

  // An escaped method name still resolves to ping.
  assert.deepEqual((await agent.one('{"jsonrpc":"2.0","id":"e1","method":"\\u0070ing"}')).result, {});

  // Escaped key, _meta key, and version characters inside params._meta are all recognized.
  const list = await agent.one(
    '{"jsonrpc":"2.0","id":"e2","method":"tools/list","params":{"_\\u006Deta":{' +
    '"io.modelcontextprotocol\\/protocolVersion":"2026\\u002D07\\u002D28",' +
    '"io.modelcontextprotocol\\/clientCapabilities":{}}}}',
  );
  assert.deepEqual(list.result.tools, []);
  assert.equal(list.result.resultType, 'complete');

  assert.equal(agent.stderr(), '');
});

test('duplicate fields win by last, and tools/call errors in both styles', { timeout: 10000 }, async (t) => {
  const agent = connect(t);

  // The last id wins, and a string id still round-trips.
  const dupId = await agent.one('{"jsonrpc":"2.0","id":1,"id":"dup","method":"ping"}');
  assert.equal(dupId.id, 'dup');
  assert.deepEqual(dupId.result, {});

  // The last _meta wins: a trailing non-object _meta drops the earlier version.
  const dupMeta = await agent.one(
    '{"jsonrpc":"2.0","id":"d1","method":"tools/list","params":{"_meta":' +
    '{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}},' +
    '"_meta":"x"}}',
  );
  assert.equal(dupMeta.error.code, -32602);

  const replaced = await agent.one(
    `{"jsonrpc":"2.0","id":"dp","method":"tools/list","params":{"_meta":${JSON.stringify(META)}},"params":{}}`,
  );
  assert.equal(replaced.error.code, -32602);

  // tools/call always answers "no tool with that name" in both protocol styles.
  const call = await agent.request('tools/call', { name: 'nope', arguments: {} });
  assert.equal(call.error.code, -32602);
  assert.equal(call.error.message, 'Counterphase has no tool with that name.');

  const legacy = connect(t);
  await legacy.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'old', version: '1' } }, null);
  const legacyCall = await legacy.request('tools/call', { name: 'nope', arguments: {} }, null);
  assert.equal(legacyCall.error.code, -32602);
  assert.equal(legacyCall.error.message, 'Counterphase has no tool with that name.');

  assert.equal(agent.stderr(), '');
  assert.equal(legacy.stderr(), '');
});
