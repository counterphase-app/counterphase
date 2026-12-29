#!/usr/bin/env node
/**
 * Isolated child process that boots the real Counterphase server on a scratch dataDir
 * for clean startup-time and RSS/heap memory measurement (unpolluted by generator memory).
 * Communicates via newline-delimited JSON on stdout/stdin.
 */
import { performance } from 'node:perf_hooks';

import { createAiModule } from '../../server/modules/ai/index.mjs';
import { createMailModule } from '../../server/modules/mail/index.mjs';
import { DRAFT_MODULES } from '../../server/modules/index.mjs';
import { startServer } from '../../server/run-server.mjs';
import { fakeCredentials } from '../server-mail-helpers.mjs';

const dataDir = process.argv[2];
if (!dataDir) {
  console.error('Usage: measure-server-child.mjs <dataDir>');
  process.exit(2);
}

const t0 = performance.now();
const credentials = fakeCredentials();
const noopFetch = async () => ({ status: 204, url: 'http://127.0.0.1/', headers: {}, body: Buffer.alloc(0) });

// Keep every shipped DRAFT_MODULES module active, only swapping credentials/AI network stand-ins so
// zero external calls or real OS Keychain accesses ever happen during benchmarks.
const modules = DRAFT_MODULES.map((mod) => {
  if (mod.id === 'mail') {
    return createMailModule({
      credentials,
      tickMs: 600_000,
      imapOptions: { plainLoopback: true },
      sorting: { tickMs: 600_000, settleMs: 600_000 },
    });
  }
  if (mod.id === 'ai') {
    return createAiModule({
      credentials,
      askClaude: async () => ({ tokens: [0, 0], text: '{"items":[]}' }),
      askCodex: async () => ({ tokens: [0, 0], text: '{"items":[]}' }),
      askLocal: async () => ({ tokens: [0, 0], text: '{"items":[]}' }),
      askCloud: async () => ({ tokens: [0, 0], text: '{"items":[]}' }),
      tickMs: 600_000,
      summaryTickMs: 600_000,
      settleMs: 600_000,
    });
  }
  return mod;
});

const server = await startServer({
  dataDir,
  port: 0,
  refreshInBackground: false,
  modules,
  fetchFn: noopFetch,
});
const startMs = Math.round(performance.now() - t0);

const memSnapshot = () => {
  const m = process.memoryUsage();
  return {
    rssBytes: m.rss,
    heapUsedBytes: m.heapUsed,
    heapTotalBytes: m.heapTotal,
    externalBytes: m.external,
  };
};

process.stdout.write(`${JSON.stringify({
  type: 'ready',
  url: server.url,
  port: server.port,
  pid: process.pid,
  startMs,
  memory: memSnapshot(),
})}\n`);

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  buf += chunk;
  const lines = buf.split('\n');
  buf = lines.pop() || '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const cmd = JSON.parse(line);
      if (cmd.type === 'mem') {
        process.stdout.write(`${JSON.stringify({ type: 'mem', label: cmd.label, memory: memSnapshot() })}\n`);
      } else if (cmd.type === 'stop') {
        await server.close();
        process.stdout.write(`${JSON.stringify({ type: 'stopped' })}\n`);
        process.exit(0);
      }
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ type: 'error', message: err.message })}\n`);
    }
  }
});
