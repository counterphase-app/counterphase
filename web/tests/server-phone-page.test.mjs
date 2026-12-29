/** The iPhone page and command: what they say, and that the pairing code reaches only a person. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { privateAddresses } from '../server/modules/phone/addresses.mjs';
import { renderCode, renderPhoneSettings } from '../src/ui/phoneSettings.js';
import { NOT_APPROVED } from '../server/agents/current.mjs';
import { approveAgent } from './approved-agent.mjs';
import { LOOPBACK, openRealServer } from './phone-link/real-server.mjs';

const SCRIPT = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const NOW = Date.UTC(2026, 11, 13, 12);
const addresses = [{ host: '100.100.1.2', kind: 'tailscale', label: 'Tailscale' }, { host: '192.168.1.5', kind: 'local', label: 'This network only' }];
const status = (extra) => ({ state: 'off', message: 'Off', address: '', addresses, devices: [], version: 1, ...extra });

test('only private addresses of real networks are offered, Tailscale first', () => {
  const v4 = (address, internal = false) => ({ address, family: 'IPv4', internal });
  assert.deepEqual(privateAddresses({
    lo0: [v4('127.0.0.1', true)], en0: [v4('192.168.1.5'), { address: 'fe80::1', family: 'IPv6', internal: false }], en5: [v4('203.0.113.9')],
    utun4: [v4('100.100.1.2')], utun5: [v4('10.8.0.2')], bridge100: [v4('192.168.64.1')], docker0: [v4('172.17.0.1')], en9: [v4('100.64.0.7'), v4('169.254.1.1'), v4('172.32.0.1')],
  }).map(({ host }) => host), ['100.100.1.2', '192.168.1.5']);
});

test('the page says what is so, and treats a phone’s name as text', () => {
  const offered = (value, options) => renderPhoneSettings(value, { offersPairing: true, ...options });
  const hidden = renderPhoneSettings(status({ state: 'waiting', message: 'Not paired yet' }));
  assert.ok(hidden.includes('id="phone-off"') && !hidden.includes('id="phone-code"'));
  assert.ok(!renderPhoneSettings(status()).includes('id="phone-on"'));
  const off = offered(status());
  assert.match(off, /id="phone-on"/);
  assert.ok(!off.includes('phone-code') && !off.includes('phone-unpair'));
  assert.match(off, /100\.100\.1\.2[\s\S]*192\.168\.1\.5/);
  assert.match(offered(status({ addresses: [] })), /no private network connection/);

  const device = { name: '<img src=x>', platform: 'iPhone', connected: false, lastSeen: NOW - 3 * 3_600_000 };
  const away = renderPhoneSettings(status({ state: 'away', message: 'Paired, not connected now', address: addresses[0].host, devices: [device] }), { now: NOW });
  assert.match(away, /&lt;img src=x&gt;<\/strong>Last connected 3 h ago/);
  assert.match(away, /only while this computer is awake/);
  assert.match(away, /Unpair all iPhones/);
  assert.match(renderPhoneSettings(status({ state: 'connected', message: 'Connected', devices: [{ ...device, connected: true }] })), /Connected now/);
  const problem = offered(status({ state: 'problem', message: 'No address' }));
  assert.ok(problem.includes('No address') && !problem.includes('id="phone-code"'));
  assert.match(offered(status({ state: 'waiting', message: 'Not paired yet' })), /replaces that pairing/);
});

test('the drawn code has every dark square and the empty border', () => {
  const svg = renderCode(['101', '011', '000']);
  assert.match(svg, /viewBox="0 0 11 11"/);
  assert.ok(svg.includes('d="M4 4h1v1h-1zM6 4h1v1h-1zM5 5h2v1h-2z"'));
});

test('without a real terminal the command shows the state and never a code', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-phone-'));
  const server = await openRealServer({ dataDir });
  t.after(async () => { await server.close(); await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  await server.api('/api/phone/start', { address: LOOPBACK });
  const run = (...args) => promisify(execFile)(process.execPath, [SCRIPT, 'phone', ...args], { env: { PATH: process.env.PATH, HOME: dataDir, CLAUDECODE: '1', COUNTERPHASE_DATA_DIR: dataDir } })
    .catch((err) => err);
  assert.ok((await run()).stderr.includes(NOT_APPROVED), 'an agent hears nothing before the person approves it');
  await approveAgent(dataDir, { named: 'claude', home: dataDir });
  assert.match((await run()).stdout, /^iPhone: Not paired yet\n/);
  for (const action of ['code', 'on', 'unpair', 'off']) {
    const { code, stdout, stderr } = await run(action);
    assert.equal(code, 1);
    assert.match(stderr, /real terminal/);
    assert.ok(!/counterphase-pair|[█▀▄]/.test(stdout + stderr));
  }
  assert.equal((await run('nonsense')).code, 2);
  assert.equal((await server.api('/api/phone/status')).state, 'waiting');
});
