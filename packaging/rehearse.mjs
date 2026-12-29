#!/usr/bin/env node
/**
 * Full rehearsal on this computer with the real Node runtime, throwaway keys and temporary folders:
 *   node packaging/rehearse.mjs [--service]
 * `--service` also registers a background server under a one-time test label and removes it again.
 * Needs nodejs.org the first time. Installs nothing lasting.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildRelease, officialRuntime } from './build-release.mjs';
import { currentPlatform, readReleaseConf } from './plugin/lib/release.mjs';

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plugin');
const platform = currentPlatform();
const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-rehearsal-')));
const conf = await readReleaseConf();
const runtimeName = `node-v${conf.NODE_VERSION}-${platform}.tar.gz`;
const keys = crypto.generateKeyPairSync('ed25519');
const label = `app.counterphase.test.${crypto.randomUUID()}`;
// No Node on this search path, as on a computer that never had it.
const env = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: path.join(temp, 'home'), TMPDIR: temp,
  COUNTERPHASE_INSTALL_DIR: path.join(temp, 'program files'), COUNTERPHASE_DATA_DIR: path.join(temp, 'data'), COUNTERPHASE_SERVICE_LABEL: label,
};
const launcher = path.join(env.COUNTERPHASE_INSTALL_DIR, 'bin', 'counterphase');
let version = '9.0.0';

const run = (file, ...args) => new Promise((resolve) => {
  const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk));
  child.on('close', (code) => resolve({ code, text }));
});
const step = async (name, expectedCode, file, ...args) => {
  const started = Date.now();
  const { code, text } = await run(file, ...args);
  console.log(`\n== ${name} (${((Date.now() - started) / 1000).toFixed(1)} s, exit ${code})\n${text.trimEnd()}`);
  assert.equal(code, expectedCode, name);
  return text;
};

const site = http.createServer(async (req, res) => {
  const name = path.basename(req.url);
  const cache = path.join(process.env.COUNTERPHASE_BUILD_CACHE || path.join(os.homedir(), '.cache', 'counterphase-build'), `node-v${conf.NODE_VERSION}`);
  const bytes = await fs.readFile(name === runtimeName ? path.join(cache, name) : path.join(temp, version, name)).catch(() => null);
  return bytes ? res.end(bytes) : res.writeHead(404).end();
});

try {
  await fs.mkdir(env.HOME);
  await fs.writeFile(path.join(temp, 'test.pub'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  await officialRuntime(platform, conf);
  for (const name of ['9.0.0', '9.1.0']) await buildRelease({ outDir: path.join(temp, name), privateKey: keys.privateKey, version: name, platforms: [platform] });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const source = ['--test-source', `http://127.0.0.1:${site.address().port}/`, '--test-key', path.join(temp, 'test.pub')];
  const script = path.join(PLUGIN, 'counterphase.sh');

  await step('No official address', 1, 'sh', script, 'install', '--yes');
  await step('Ask first', 3, 'sh', script, 'install', ...source);
  await step('Install without Node on this computer', 0, 'sh', script, 'install', '--yes', ...source);
  await step('Status through the plugin script', 0, 'sh', script, 'status');
  await step('Suggestion', 0, launcher, 'suggest');
  if (process.argv.includes('--service')) {
    await step('Start at login', 0, launcher, 'service', 'install');
    assert.match(await step('Service status', 0, launcher, 'service', 'status'), /starts when you log in[^]*running now/);
    // launchd waits up to 30 seconds before it starts a crashed server again.
    const readPid = () => fs.readFile(path.join(env.COUNTERPHASE_DATA_DIR, 'running.json'), 'utf8').then((text) => JSON.parse(text).pid, () => null);
    const crashed = await readPid();
    process.kill(crashed, 'SIGKILL');
    for (let i = 0; i < 90 && [crashed, null].includes(await readPid()); i += 1) await new Promise((resolve) => setTimeout(resolve, 500));
    assert.notEqual(await readPid(), crashed, 'restarted after a crash');
    console.log('\n== Restarted after a crash');
  }
  version = '9.1.0';
  await step('Update', 0, launcher, 'update', '--yes', ...source);
  if (process.argv.includes('--service')) assert.match(await step('Service after update', 0, launcher, 'service', 'status'), /running now/);
  await step('Roll back', 0, launcher, 'rollback', '--yes');
  if (process.argv.includes('--service')) {
    await step('Stop starting at login', 0, launcher, 'service', 'uninstall');
    assert.match(await step('Service status', 0, launcher, 'service', 'status'), /does not start[^]*not running/);
  }
  await step('Uninstall', 0, launcher, 'uninstall', '--yes');
  assert.deepEqual((await fs.readdir(temp)).sort(), ['9.0.0', '9.1.0', 'data', 'home', 'test.pub']);
  console.log('\nRehearsal passed. Nothing is left on this computer.');
} finally {
  if (process.platform === 'darwin') {
    try {
      execFileSync('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'ignore' });
      console.error('The test service was still registered and has been removed.');
    } catch {
      // Not registered, as expected.
    }
  }
  site.closeAllConnections();
  site.close();
  await fs.rm(temp, { recursive: true, force: true });
}
