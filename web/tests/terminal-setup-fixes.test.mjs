/** Regression tests for terminal setup faults 1 through 9 (synthetic keys and 127.0.0.1 only). */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { INSTALLER_WORDS } from '../../packaging/plugin/installer.mjs';
import { belowFloorMessage, readReleaseConf, ReleaseError } from '../../packaging/plugin/lib/release.mjs';
import { orchestrate } from '../server/commands/agent-setup.mjs';
import { OPEN_WORDS, run as runOpen } from '../server/commands/open.mjs';
import { readRunningServer, stopRunningServer } from '../server/commands/running-server.mjs';
import { renderServerProblem } from '../src/frame/banners.js';
import { reopenInstruction } from '../src/shared/reopen.js';
import { REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';
import { openNew } from './start-helpers.mjs';

const skip = REPO_ONLY_SKIP || (process.platform === 'win32' ? 'macOS and Linux only' : false);
const options = { skip };
const PACKAGING = path.join(REPO_ROOT, 'packaging');
const PLUGIN = path.join(PACKAGING, 'plugin');
const WRAPPER = path.join(PLUGIN, 'counterphase.sh');
const INSTALL_SH = path.join(PLUGIN, 'install.sh');
const HOST_PLATFORM = `${process.platform}-${process.arch}`;

const exists = (file) => fs.access(file).then(() => true, () => false);

function isLiteralLine(line) {
  return /^\s*(?:\/|[A-Za-z]:\\|"|https?:\/\/|node |COUNTERPHASE_DATA_DIR=|sh |ssh |powershell )/.test(line);
}

function assertFits72(text, label) {
  for (const line of String(text).split('\n')) {
    if (isLiteralLine(line)) continue;
    assert.ok(line.length <= 72, `${label}: line exceeds 72 chars (${line.length}): ${JSON.stringify(line)}`);
  }
}

async function getClosedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function makeMinimalBin(dir, extraTools = []) {
  await fs.mkdir(dir, { recursive: true });
  const tools = ['awk', 'sed', 'uname', 'dirname', 'mktemp', 'curl', 'cat', 'rm', 'tar', 'gzip', 'shasum', 'sha256sum', ...extraTools];
  for (const name of tools) {
    for (const folder of ['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin']) {
      if (await exists(path.join(folder, name))) {
        await fs.symlink(path.join(folder, name), path.join(dir, name)).catch(() => {});
        break;
      }
    }
  }
}

function findEd25519Openssl() {
  for (const candidate of ['/opt/homebrew/bin/openssl', '/usr/local/bin/openssl', '/usr/bin/openssl']) {
    const res = spawnSync(candidate, ['version'], { encoding: 'utf8' });
    if (res.status === 0 && /^OpenSSL [34]\./.test(res.stdout)) return candidate;
  }
  return null;
}

function runSh(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('close', (code) => resolve({ code, stdout, stderr, text: stdout + stderr }));
  });
}

test('fault 1 & 3: no-Node plan verifies signed manifest when openssl supports Ed25519, falls back honestly without reading manifest on LibreSSL, and hides raw curl on no network', options, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-term-f1-')));
  let site = null;
  t.after(async () => {
    if (site) {
      site.closeAllConnections();
      site.close();
    }
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const { buildRelease } = await import(pathToFileURL(path.join(PACKAGING, 'build-release.mjs')).href);
  const keys = crypto.generateKeyPairSync('ed25519');
  const pubKey = path.join(temp, 'test.pub');
  await fs.writeFile(pubKey, keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const relOk = path.join(temp, 'rel-ok');
  const relOld = path.join(temp, 'rel-old');
  const fakeNode = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  await buildRelease({ outDir: relOk, privateKey: keys.privateKey, version: '1.0.0', platforms: [HOST_PLATFORM], getRuntime: async () => ({ node: fakeNode, license: Buffer.from('test') }) });
  await buildRelease({ outDir: relOld, privateKey: keys.privateKey, version: '0.0.1', platforms: [HOST_PLATFORM], getRuntime: async () => ({ node: fakeNode, license: Buffer.from('test') }) });

  let served = relOk;
  let spoil = null;
  site = http.createServer(async (req, res) => {
    const name = path.basename(req.url);
    const bytes = await fs.readFile(path.join(served, name)).catch(() => null);
    if (!bytes) return res.writeHead(404).end();
    if (spoil?.(name, bytes, res)) return undefined;
    return res.end(bytes);
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const source = ['--test-source', `http://127.0.0.1:${site.address().port}/`, '--test-key', pubKey];

  const home = path.join(temp, 'home');
  await fs.mkdir(home, { recursive: true });
  const baseEnv = {
    HOME: home,
    TMPDIR: temp,
    COUNTERPHASE_INSTALL_DIR: path.join(home, 'Program'),
    COUNTERPHASE_DATA_DIR: path.join(home, 'Data'),
  };

  // A. With an Ed25519-capable openssl (OpenSSL 3+/4+, e.g. Ubuntu 26.04 or Homebrew macOS).
  const edOpenssl = findEd25519Openssl();
  if (edOpenssl) {
    const binSsl = path.join(temp, 'bin-ssl');
    await makeMinimalBin(binSsl);
    await fs.symlink(edOpenssl, path.join(binSsl, 'openssl'));
    const envSsl = { ...baseEnv, PATH: binSsl };

    // Valid signed manifest: prints real Node + Counterphase sizes, no fixed "about 60 MB" / "about 45 MB" / "about 105 MB".
    const plan = await runSh(WRAPPER, ['plan', ...source], envSsl);
    assert.equal(plan.code, 0, plan.text);
    assertFits72(plan.text, 'no-Node plan (OpenSSL)');
    assert.match(plan.text.replace(/\s+/g, ' '), /The download for this (Mac|computer) is \d+ MB \(Node \d+ MB and Counterphase (less than 1 MB|\d+ MB)\)/);
    assert.doesNotMatch(plan.text, /about (45|60|105) MB/);

    const planVerbose = await runSh(WRAPPER, ['plan', '--verbose', ...source], envSsl);
    assert.equal(planVerbose.code, 0, planVerbose.text);
    assertFits72(planVerbose.text, 'no-Node plan --verbose (OpenSSL)');
    assert.doesNotMatch(planVerbose.text, /about (45|60|105) MB/);

    // Bad signature is refused BEFORE reading the manifest.
    spoil = (name, _bytes, res) => name === 'manifest.json.sig' && Boolean(res.end('AAAA'));
    const badSig = await runSh(WRAPPER, ['plan', ...source], envSsl);
    spoil = null;
    assert.equal(badSig.code, 1);
    assert.match(badSig.text, /not signed by Counterphase/);
    assertFits72(badSig.text, 'no-Node plan bad sig');

    // Below MIN_VERSION floor is refused after verifying signature.
    served = relOld;
    const oldVer = await runSh(WRAPPER, ['plan', ...source], envSsl);
    served = relOk;
    assert.equal(oldVer.code, 1);
    assert.match(oldVer.text.replace(/\s+/g, ' '), /only accepts .* or newer/);
    assertFits72(oldVer.text, 'no-Node plan below floor');
  }

  // B. Without Ed25519-capable openssl (stock macOS LibreSSL stub): still checks reachability,
  // never reads manifest, states honestly that exact size is checked after Node is fetched.
  const binNoEd = path.join(temp, 'bin-no-ed');
  await makeMinimalBin(binNoEd);
  await fs.writeFile(path.join(binNoEd, 'openssl'), '#!/bin/sh\necho "unsupported algorithm" >&2\nexit 1\n', { mode: 0o755 });
  const envNoEd = { ...baseEnv, PATH: binNoEd };

  // Even if manifest bytes were unreadable JSON, fallback must NOT parse them before verification.
  spoil = (name, _bytes, res) => name === 'manifest.json' && Boolean(res.end('{not json at all'));
  const honest = await runSh(WRAPPER, ['plan', ...source], envNoEd);
  spoil = null;
  assert.equal(honest.code, 0, honest.text);
  assertFits72(honest.text, 'no-Node plan (LibreSSL fallback)');
  assert.match(honest.text.replace(/\s+/g, ' '), /The exact size is checked after Node is fetched\./);
  assert.doesNotMatch(honest.text, /about (45|60|105) MB/);

  // C. Fault 1 & Fault 3: Unreachable release address stops with plain sentence, NO raw curl, NO sandbox note unless --verbose.
  const closedPort = await getClosedPort();
  const downSource = ['--test-source', `http://127.0.0.1:${closedPort}/`, '--test-key', pubKey];

  const downPlan = await runSh(WRAPPER, ['plan', ...downSource], envNoEd);
  assert.equal(downPlan.code, 1);
  assert.match(downPlan.stderr.replace(/\s+/g, ' '), /Counterphase couldn't reach the download address\. Check your connection and try again\./);
  assert.doesNotMatch(downPlan.text, /curl:/i);
  assert.doesNotMatch(downPlan.text, /closed-off area|sandbox/i);
  assertFits72(downPlan.text, 'no-Node unreachable plan');

  const downInstall = await runSh(WRAPPER, ['install', '--yes', ...downSource], envNoEd);
  assert.equal(downInstall.code, 1);
  assert.match(downInstall.stderr.replace(/\s+/g, ' '), /Node could not be downloaded, so nothing was installed\. Check your connection and try again\./);
  assert.doesNotMatch(downInstall.text, /curl:/i);
  assert.doesNotMatch(downInstall.text, /closed-off area|sandbox/i);
  assertFits72(downInstall.text, 'no-Node unreachable install');

  const downVerbose = await runSh(WRAPPER, ['plan', '--verbose', ...downSource], envNoEd);
  assert.equal(downVerbose.code, 1);
  assert.match(downVerbose.stderr, /closed-off area \(sandbox\)/);
  assertFits72(downVerbose.text, 'no-Node unreachable plan --verbose');
});

test('fault 2: agent-setup prepare/open and open return clear no_browser state with one-time link and ssh -L guidance', async (t) => {
  const app = await openNew(t, { webOnly: true });
  const script = path.join(REPO_ROOT, 'web', 'counterphase.mjs');
  const failBrowser = async () => ({ ok: false });

  const prepared = await orchestrate({
    argv: ['prepare', 'articles', '--confirmed', '--without-host-ai'],
    dataDir: app.dataDir,
    script,
    openFn: failBrowser,
  });
  assert.equal(prepared.state, 'waiting_for_browser');
  assert.equal(prepared.browserOpened, false);
  assert.equal(prepared.browserState, 'no_browser');
  assert.match(prepared.url, /^http:\/\/127\.0\.0\.1:\d+\/#cap=/);
  assert.ok(Number.isInteger(prepared.port) && prepared.port > 0);
  assert.equal(prepared.sshTunnel, `ssh -L ${prepared.port}:127.0.0.1:${prepared.port} <this-computer>`);
  assert.match(prepared.note, /only answers on this computer/i);
  assert.ok(prepared.note.includes(prepared.sshTunnel));

  const reopened = await orchestrate({
    argv: ['open'],
    dataDir: app.dataDir,
    script,
    openFn: failBrowser,
  });
  assert.equal(reopened.browserOpened, false);
  assert.equal(reopened.browserState, 'no_browser');
  assert.match(reopened.url, /^http:\/\/127\.0\.0\.1:\d+\/#cap=/);
  assert.ok(reopened.sshTunnel.includes(`ssh -L ${reopened.port}:127.0.0.1:${reopened.port}`));

  // `open` command without a browser also prints local-only + ssh -L guidance within 72 chars.
  const out = [];
  const err = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => err.push(a.join(' '));
  try {
    await runOpen({ argv: [], dataDir: app.dataDir, script, openFn: failBrowser });
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  const combinedErr = err.join('\n');
  const combinedOut = out.join('\n');
  assert.match(combinedErr, /No browser could be opened on this computer\./);
  assert.match(combinedErr, /This page only answers on this computer\./);
  assert.match(combinedErr, new RegExp(`ssh -L ${reopened.port}:127\\.0\\.0\\.1:${reopened.port}`));
  assert.match(combinedOut, /^Open this link within 5 minutes\. It works once:\nhttp:\/\/127\.0\.0\.1:\d+\/#cap=/);
  assertFits72(combinedErr, 'open no-browser stderr');
  assertFits72(combinedOut, 'open no-browser stdout');
});

test('fault 2, 4 & 5: SKILL.md, plugin README and try-first-use docs match platform, no-browser and Codex rules', { skip: REPO_ONLY_SKIP }, async () => {
  const skill = await fs.readFile(path.join(PLUGIN, 'skills', 'counterphase', 'SKILL.md'), 'utf8');
  const readme = await fs.readFile(path.join(PLUGIN, 'README.md'), 'utf8');
  const trial = await fs.readFile(path.join(PACKAGING, 'try-first-use.mjs'), 'utf8');

  // Fault 2: no retry loop, consistent link guidance.
  assert.match(skill, /no_browser/);
  assert.match(skill, /do\s+not retry `agent-setup open` in a loop/i);
  assert.match(skill, /ssh -L/);
  assert.doesNotMatch(skill, /Keep\s+authentication links/);
  assert.match(skill, /may be\s+shown to the person in the terminal on their own machine/);

  // Fault 4: platform wording and tested-on line matching README.
  assert.match(skill, /✓ Server running on this computer/);
  assert.match(readme, /macOS and Ubuntu 26\.04 \(x64\)/);
  assert.match(skill, /Tested on macOS and Ubuntu 26\.04 \(x64\)/);
  assert.doesNotMatch(skill, /Tested on a Mac with Apple silicon only/);

  // Fault 5: Codex uses install.sh codex (never plugin-add-only path that omits MCP).
  assert.match(readme, /sh packaging\/plugin\/install\.sh codex/);
  assert.doesNotMatch(readme, /^codex plugin add /m);
  assert.match(trial, /sh "\$\{folder\}\/install\.sh" codex/);
  assert.doesNotMatch(trial, /codex plugin marketplace add "\$\{folder\}" && codex plugin add/);
});

test('fault 6: every user-facing message from installer, open, release, words.conf and shell scripts fits in 72 chars without truncating paths', options, async (t) => {
  const longPath = '/Users/someone-with-a-long-username/Library/Application Support/Counterphase Program';
  const longCmd = `sh "${longPath}/counterphase.sh" open`;
  const longUrl = 'http://127.0.0.1:4187/#cap=' + 'a'.repeat(64);

  const installerSamples = [
    INSTALLER_WORDS.usage,
    INSTALLER_WORDS.unsupportedOption(INSTALLER_WORDS.usage),
    INSTALLER_WORDS.sandboxWrite,
    INSTALLER_WORDS.unexpected('ENOENT'),
    INSTALLER_WORDS.forUser('Mac', '95 MB', true),
    INSTALLER_WORDS.forUser('computer', '106 MB', true),
    INSTALLER_WORDS.upToDate('1.2.3'),
    INSTALLER_WORDS.updateReady,
    INSTALLER_WORDS.updateSummary('1.0.0', '1.1.0', '42 MB', true),
    INSTALLER_WORDS.installSummary('1.0.0', '42 MB', true),
    INSTALLER_WORDS.notInstalledPlan,
    INSTALLER_WORDS.onlyForWhoAsks,
    INSTALLER_WORDS.describe({ current: null, version: '1.0.0', isTest: true, size: '42 MB', host: '127.0.0.1:4510', node: '24.24.0', root: longPath, removeCmd: longCmd }),
    INSTALLER_WORDS.describe({ current: '1.0.0', version: '1.1.0', isTest: false, size: '42 MB', host: 'releases.counterphase.example', node: '24.24.0', root: longPath, removeCmd: longCmd }),
    INSTALLER_WORDS.installQuestion,
    INSTALLER_WORDS.installedQuiet('1.0.0', longCmd, true),
    INSTALLER_WORDS.installedQuiet('1.0.0', 'counterphase.sh open', false),
    INSTALLER_WORDS.installedVerbose('1.0.0', longCmd, 'counterphase.sh suggest', false),
    INSTALLER_WORDS.notInstalledYet,
    INSTALLER_WORDS.downgrade('1.0.0', '1.1.0'),
    INSTALLER_WORDS.belowFloor('0.0.1', '0.4.5'),
    INSTALLER_WORDS.damaged,
    INSTALLER_WORDS.alreadyUpToDate('1.0.0'),
    INSTALLER_WORDS.updateQuestion,
    INSTALLER_WORDS.updatedQuiet('1.1.0', longCmd),
    INSTALLER_WORDS.updatedVerbose('1.1.0', '1.0.0', longCmd),
    INSTALLER_WORDS.notInstalled,
    INSTALLER_WORDS.noPrevious,
    INSTALLER_WORDS.rollbackQuestion('1.1.0', '1.0.0', INSTALLER_WORDS.rollbackWithData('1.1.0')),
    INSTALLER_WORDS.rollbackQuestion('1.1.0', '1.0.0', INSTALLER_WORDS.rollbackKeepData),
    INSTALLER_WORDS.rollbackForwardQuestion('1.0.0', '1.1.0', INSTALLER_WORDS.rollbackKeepData),
    INSTALLER_WORDS.rolledBack('1.0.0'),
    INSTALLER_WORDS.rolledBackDataNote,
    INSTALLER_WORDS.inBackgroundAgain,
    INSTALLER_WORDS.runningAgain,
    INSTALLER_WORDS.openAgain(longCmd),
    INSTALLER_WORDS.customDataFolder(longPath),
    INSTALLER_WORDS.alreadyRemovedDeleteQuestion(longPath),
    INSTALLER_WORDS.askUserFirst,
    INSTALLER_WORDS.alreadyRemovedDeleted(longPath),
    INSTALLER_WORDS.uninstallQuestion(longPath, INSTALLER_WORDS.uninstallDeleteData),
    INSTALLER_WORDS.uninstallQuestion(longPath, INSTALLER_WORDS.uninstallKeepData),
    INSTALLER_WORDS.uninstalledDeleted,
    INSTALLER_WORDS.uninstalledKept(longPath),
    INSTALLER_WORDS.statusQuiet('1.0.0'),
    INSTALLER_WORDS.statusVerbose('1.0.0', longPath),
    INSTALLER_WORDS.statusPrevious('1.1.0', true),
    INSTALLER_WORDS.statusPrevious('1.0.0', false),
    INSTALLER_WORDS.statusOpen(longCmd),
    INSTALLER_WORDS.nothingChanged,
  ];
  for (const [index, sample] of installerSamples.entries()) {
    assertFits72(sample, `INSTALLER_WORDS[${index}]`);
  }
  // Verify long paths are NEVER truncated.
  assert.ok(INSTALLER_WORDS.uninstallQuestion(longPath, INSTALLER_WORDS.uninstallDeleteData).includes(longPath));
  assert.ok(INSTALLER_WORDS.uninstalledKept(longPath).includes(longPath));
  assert.ok(INSTALLER_WORDS.describe({ current: null, version: '1.0.0', isTest: false, size: '42 MB', host: 'example.com', node: '24.24.0', root: longPath, removeCmd: longCmd }).includes(longPath));

  // OPEN_WORDS + ReleaseError + belowFloorMessage
  for (const [label, sample] of [
    ['OPEN_WORDS.usageDetail', OPEN_WORDS.usageDetail],
    ['OPEN_WORDS.openedQuiet', OPEN_WORDS.openedQuiet],
    ['OPEN_WORDS.openedVerbose', OPEN_WORDS.openedVerbose],
    ['OPEN_WORDS.browserFailed', OPEN_WORDS.browserFailed],
    ['OPEN_WORDS.localOnlyNote', OPEN_WORDS.localOnlyNote(4187)],
    ['OPEN_WORDS.oneTimeLink', OPEN_WORDS.oneTimeLink(longUrl)],
    ['OPEN_WORDS.notStarted', OPEN_WORDS.notStarted],
    ['OPEN_WORDS.noLink', OPEN_WORDS.noLink],
    ['belowFloorMessage', belowFloorMessage('0.0.1', '0.4.5')],
    ['ReleaseError', new ReleaseError('Counterphase has no official download address yet, so nothing was downloaded or installed.', 'no_official_address').message],
  ]) {
    assertFits72(sample, label);
  }
  assert.ok(OPEN_WORDS.oneTimeLink(longUrl).includes(longUrl), 'oneTimeLink never truncates URL');

  // Every message in words.conf rendered through the shell `say` wrapper fits in 72 chars.
  const wordsConf = await fs.readFile(path.join(PLUGIN, 'words.conf'), 'utf8');
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-term-f6-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const bin = path.join(temp, 'bin');
  await makeMinimalBin(bin);
  const env = { PATH: bin, HOME: temp, TMPDIR: temp, COUNTERPHASE_INSTALL_DIR: path.join(temp, 'Program') };

  for (const line of wordsConf.split('\n')) {
    const match = line.match(/^([A-Za-z0-9_]+)=(.+)$/);
    if (!match) continue;
    const [, key, value] = match;
    if (key === 'Usage') continue; // Tested directly via install.sh --help below.
    const wrapped = execFileSync('/bin/sh', ['-c', `printf '%s\\n' "$1" | awk '{
      if (length($0) <= 72 || $0 ~ /^[ \\t]*(\\/|[A-Za-z]:\\\\|"|https?:\\/\\/|sh |ssh |powershell )/) { print; next }
      ind = match($0, /^ +/) ? substr($0, 1, RLENGTH) : ""
      n = split(substr($0, length(ind) + 1), w, " "); cur = ind
      for (i = 1; i <= n; i++) {
        if (cur == ind) cur = ind w[i]
        else if (length(cur) + 1 + length(w[i]) <= 72) cur = cur " " w[i]
        else { print cur; cur = ind w[i] }
      }
      if (cur != ind || n == 0) print cur
    }'`, '--', value], { encoding: 'utf8' });
    assertFits72(wrapped, `words.conf:${key}`);
  }

  // Real shell outputs: counterphase.sh not-installed message and install.sh --help.
  const notInstalled = await runSh(WRAPPER, ['open'], env);
  assert.equal(notInstalled.code, 1);
  assertFits72(notInstalled.text, 'counterphase.sh open (not installed)');
  assert.ok(notInstalled.text.includes(path.join(PLUGIN, 'counterphase.sh')), 'not-installed path is never truncated');

  const help = await runSh(INSTALL_SH, ['--help'], { PATH: '/usr/bin:/bin', HOME: temp });
  assert.equal(help.code, 0);
  assertFits72(help.text, 'install.sh --help');
});

test('fault 7: headless session-start (claude -p / CI / unattended) never consumes said-hello', options, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-term-f7-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const { hooks } = JSON.parse(await fs.readFile(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
  const hookCmd = hooks.SessionStart[0].hooks[0].command;
  const data = path.join(temp, 'plugin-data');
  const baseEnv = {
    PATH: '/usr/bin:/bin',
    HOME: temp,
    COUNTERPHASE_INSTALL_DIR: path.join(temp, 'Program'),
    CLAUDE_PLUGIN_ROOT: PLUGIN,
    CLAUDE_PLUGIN_DATA: data,
  };
  const runHook = (extra) => spawnSync('/bin/sh', ['-c', hookCmd], {
    env: { ...baseEnv, ...extra },
    encoding: 'utf8',
    input: '{}',
  }).stdout;

  // All headless signals must stay silent AND must not create said-hello.
  assert.equal(runHook({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), '');
  assert.equal(await exists(path.join(data, 'said-hello')), false, 'sdk-cli must not write said-hello');

  assert.equal(runHook({ CLAUDE_CODE_SESSION_ATTENDED: '0' }), '');
  assert.equal(await exists(path.join(data, 'said-hello')), false, 'unattended session must not write said-hello');

  assert.equal(runHook({ CI: 'true' }), '');
  assert.equal(await exists(path.join(data, 'said-hello')), false, 'CI run must not write said-hello');

  // Subsequent interactive Claude Code session still gets the one-time start hint.
  const interactive = runHook({ CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1' });
  assert.deepEqual(JSON.parse(interactive), { systemMessage: 'To get started, type: Set up Counterphase.' });
  assert.equal(await exists(path.join(data, 'said-hello')), true);
  assert.equal(runHook({ CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1' }), '', 'never again after interactive session');
});

test('fault 8: used/expired link banner and server 403 cover the agent and the command for this copy', { skip: REPO_ONLY_SKIP }, async () => {
  const html = renderServerProblem('This page needs a new link to show your feeds.', true, '"/opt/cp/bin/counterphase" open');
  assert.match(html, /Open Counterphase again: say &#39;Open Counterphase&#39; to your agent, or run: &quot;\/opt\/cp\/bin\/counterphase&quot; open/);
  assert.doesNotMatch(html, /launcher/);
  assert.match(reopenInstruction(null), /or run the command you started it with$/);
  assert.doesNotMatch(html, /server-refresh/, 'no Try again button when access is lost');

  const serverSource = await fs.readFile(path.join(REPO_ROOT, 'web', 'server', 'live-server.mjs'), 'utf8');
  assert.ok(serverSource.includes('This page has no access. ${reopenInstruction(null)}'), 'live-server 403 message matches unified reopen sentence');
});

test('fault 9: rollback after rollback asks to switch forward (not back), and update restarts a running server without start-at-login', options, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-term-f9-')));
  let site = null;
  const dataDir = path.join(temp, 'home', 'Data');
  t.after(async () => {
    await stopRunningServer(dataDir, { timeoutMs: 3000 }).catch(() => {});
    if (site) {
      site.closeAllConnections();
      site.close();
    }
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const { buildRelease } = await import(pathToFileURL(path.join(PACKAGING, 'build-release.mjs')).href);
  const keys = crypto.generateKeyPairSync('ed25519');
  const pubKey = path.join(temp, 'test.pub');
  await fs.writeFile(pubKey, keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const fakeNode = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  const rel1 = path.join(temp, 'rel-9.0.0');
  const rel2 = path.join(temp, 'rel-9.1.0');
  await buildRelease({ outDir: rel1, privateKey: keys.privateKey, version: '9.0.0', platforms: [HOST_PLATFORM], getRuntime: async () => ({ node: fakeNode, license: Buffer.from('test') }) });
  await buildRelease({ outDir: rel2, privateKey: keys.privateKey, version: '9.1.0', platforms: [HOST_PLATFORM], getRuntime: async () => ({ node: fakeNode, license: Buffer.from('test') }) });

  let served = rel1;
  site = http.createServer(async (req, res) => {
    const bytes = await fs.readFile(path.join(served, path.basename(req.url))).catch(() => null);
    return bytes ? res.end(bytes) : res.writeHead(404).end();
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));

  const home = path.join(temp, 'home');
  const installDir = path.join(home, 'Program');
  await fs.mkdir(home, { recursive: true });
  const env = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    TMPDIR: temp,
    COUNTERPHASE_INSTALL_DIR: installDir,
    COUNTERPHASE_DATA_DIR: dataDir,
  };
  const source = ['--test-source', `http://127.0.0.1:${site.address().port}/`, '--test-key', pubKey];
  const launcher = path.join(installDir, 'bin', 'counterphase');

  assert.equal((await runSh(WRAPPER, ['install', '--yes', ...source], env)).code, 0);

  // Start the installed 9.0.0 server manually (no login service).
  const oldServer = spawn(launcher, ['serve', '--no-open', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => oldServer.kill('SIGKILL'));
  const oldEnded = new Promise((resolve) => oldServer.once('exit', resolve));
  await new Promise((resolve, reject) => {
    oldServer.stdout.on('data', (chunk) => String(chunk).includes('works once') && resolve());
    oldServer.once('exit', () => reject(new Error('9.0.0 server exited early')));
  });
  const runningBefore = await readRunningServer(dataDir);
  assert.ok(runningBefore?.pid && runningBefore?.port);

  // Update 9.0.0 -> 9.1.0: stops 9.0.0 and automatically restarts 9.1.0 on the same port.
  served = rel2;
  const updated = await runSh(WRAPPER, ['update', '--yes', ...source], env);
  assert.equal(updated.code, 0, updated.text);
  assert.equal(await oldEnded, 0);
  assert.match(updated.text, /Counterphase is running again\./);
  assertFits72(updated.text, 'update --yes');

  const runningAfter = await readRunningServer(dataDir);
  assert.ok(runningAfter?.pid && runningAfter.pid !== runningBefore.pid, 'new 9.1.0 server is running');
  assert.equal(runningAfter.port, runningBefore.port, 'restarted server preserves the active port');
  const page = await fetch(`http://127.0.0.1:${runningAfter.port}/`);
  assert.equal(page.status, 200);

  // Roll back 9.1.0 -> 9.0.0 (downgrade wording).
  const askBack = await runSh(WRAPPER, ['rollback'], env);
  assert.equal(askBack.code, 3);
  assert.match(askBack.text.replace(/\s+/g, ' '), /Go from Counterphase 9\.1\.0 back to 9\.0\.0\?/);
  assertFits72(askBack.text, 'rollback downgrade question');

  const back = await runSh(WRAPPER, ['rollback', '--yes'], env);
  assert.equal(back.code, 0, back.text);
  assert.match(back.text, /Counterphase 9\.0\.0 is in use again\./);
  assert.match(back.text.replace(/\s+/g, ' '), /This version may omit notes and settings saved after the update\./);
  assert.match(back.text, /Counterphase is running again\./);
  assertFits72(back.text, 'rollback --yes downgrade');

  // Rollback again (9.0.0 -> 9.1.0): asks to switch FORWARD again, NOT "back to 9.1.0".
  const askForward = await runSh(WRAPPER, ['rollback'], env);
  assert.equal(askForward.code, 3);
  assert.match(askForward.text.replace(/\s+/g, ' '), /Switch from Counterphase 9\.0\.0 forward to 9\.1\.0 again\?/);
  assert.doesNotMatch(askForward.text, /back to 9\.1\.0/);
  assertFits72(askForward.text, 'rollback forward question');

  const forward = await runSh(WRAPPER, ['rollback', '--yes'], env);
  assert.equal(forward.code, 0, forward.text);
  assert.match(forward.text, /Counterphase 9\.1\.0 is in use again\./);
  assert.doesNotMatch(forward.text, /may omit notes and settings/, 'moving forward omits the older-version downgrade note');
  assert.match(forward.text, /Counterphase is running again\./);
  assertFits72(forward.text, 'rollback --yes forward');

  // Also verify release.conf has exact positive byte sizes where populated.
  const conf = await readReleaseConf();
  assert.match(conf.NODE_SIZE_darwin_arm64, /^[1-9]\d+$/);
  assert.match(conf.NODE_SIZE_linux_x64, /^[1-9]\d+$/);
  assert.match(conf.NODE_SIZE_win32_x64, /^[1-9]\d+$/);
});
