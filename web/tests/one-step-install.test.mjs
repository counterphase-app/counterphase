/** Tests for the one-step plugin install scripts (install.sh / install.ps1) in isolated temporary homes. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';

const skip = REPO_ONLY_SKIP || (process.platform === 'win32' ? 'macOS and Linux only' : false);
const options = { skip };
const PLUGIN_DIR = path.join(REPO_ROOT, 'packaging', 'plugin');
const INSTALL_SH = path.join(PLUGIN_DIR, 'install.sh');
const INSTALL_PS1 = path.join(PLUGIN_DIR, 'install.ps1');

const lineCount = (text) => (text.trim() ? text.trimEnd().split('\n').length : 0);

function hasCommand(name) {
  return spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).status === 0;
}

async function makeTrialMarket(t) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-one-step-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const market = path.join(temp, 'trial');
  const plugin = path.join(market, 'plugin');
  await fs.mkdir(path.join(market, '.claude-plugin'), { recursive: true });
  await fs.mkdir(path.join(market, '.agents', 'plugins'), { recursive: true });
  await fs.cp(PLUGIN_DIR, plugin, { recursive: true });
  await fs.copyFile(INSTALL_SH, path.join(market, 'install.sh'));
  await fs.chmod(path.join(market, 'install.sh'), 0o755);
  await fs.writeFile(
    path.join(market, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({ name: 'counterphase-trial', owner: { name: 'Counterphase' }, plugins: [{ name: 'counterphase', source: './plugin' }] }, null, 2),
  );
  await fs.writeFile(
    path.join(market, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: 'counterphase-trial',
      plugins: [{ name: 'counterphase', source: { source: 'local', path: './plugin' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }],
    }, null, 2),
  );
  const home = path.join(temp, 'home');
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.mkdir(path.join(home, '.codex'), { recursive: true });
  return { temp, market, home };
}

test('one-step install.sh: installs for real Claude Code in a temp HOME in <= 3 lines', { skip: skip || (!hasCommand('claude') && 'claude CLI not installed') }, async (t) => {
  const { market, home } = await makeTrialMarket(t);
  const env = { HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), PATH: process.env.PATH };

  const res = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'claude', '--no-launch'], { env, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.ok(lineCount(res.stdout) <= 3, `expected <= 3 lines, got ${lineCount(res.stdout)}:\n${res.stdout}`);
  assert.match(res.stdout, /Counterphase plugin installed for Claude Code\./);
  assert.match(res.stdout, /Next, run: claude "Set up Counterphase"/);

  const listed = spawnSync('claude', ['plugin', 'list'], { env, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /counterphase@counterphase-trial/);
  assert.match(listed.stdout, /enabled/);
});

test('one-step install.sh: installs for real Codex (plugin + MCP) in a temp HOME in <= 3 lines', { skip: skip || (!hasCommand('codex') && 'codex CLI not installed') }, async (t) => {
  const { market, home } = await makeTrialMarket(t);
  const env = { HOME: home, CODEX_HOME: path.join(home, '.codex'), PATH: process.env.PATH };

  const res = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'], { env, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.ok(lineCount(res.stdout) <= 3, `expected <= 3 lines, got ${lineCount(res.stdout)}:\n${res.stdout}`);
  assert.match(res.stdout, /Counterphase plugin installed for Codex\./);
  assert.match(res.stdout, /Next, run: codex "Set up Counterphase"/);

  const listed = spawnSync('codex', ['plugin', 'list'], { env, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /counterphase@counterphase-trial/);
  assert.match(listed.stdout, /installed, enabled/);

  const configToml = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(configToml, /\[mcp_servers\.counterphase\]/);
});

// what install.sh calls, and mirrors the real `codex mcp get NAME --json`: exit 0 with JSON when
// the name exists, exit 1 with `Error: No MCP server named '...' found.` on stderr when missing.
// `codex mcp list` can return unrelated names that merely contain "counterphase", to prove the
// installer matches the exact name rather than grepping a list.
async function writeCodexStub(bin, state) {
  await fs.mkdir(state, { recursive: true });
  await fs.writeFile(
    path.join(bin, 'codex'),
    `#!/bin/sh
state=\${CP_STUB:?}
log="$state/codex.log"
echo "codex $*" >> "$log"
noise() { echo "codex noisy 1"; echo "codex noisy 2"; }
if [ "$1" = plugin ] && [ "$2" = marketplace ] && [ "$3" = add ]; then noise; exit 0; fi
if [ "$1" = plugin ] && [ "$2" = add ]; then noise; exit 0; fi
if [ "$1" = mcp ] && [ "$2" = get ] && [ "$4" = --json ]; then
  if [ -f "$state/fail-get" ]; then echo "Config unreadable" >&2; exit 1; fi
  if [ -f "$state/register" ]; then cat "$state/register"; exit 0; fi
  echo "Error: No MCP server named '$3' found." >&2
  exit 1
fi
if [ "$1" = mcp ] && [ "$2" = add ]; then
  noise
  if [ -f "$state/fail-add" ]; then exit 1; fi
  cat > "$state/register" <<EOF
{
  "name": "counterphase",
  "enabled": true,
  "disabled_reason": null,
  "transport": {
    "type": "stdio",
    "command": "$5",
    "args": [
      "$6",
      "$7"
    ],
    "env": null,
    "env_vars": [],
    "cwd": null
  },
  "enabled_tools": null,
  "disabled_tools": null,
  "startup_timeout_sec": null,
  "tool_timeout_sec": null
}
EOF
  exit 0
fi
if [ "$1" = mcp ] && [ "$2" = list ]; then
  if [ -f "$state/list-unrelated" ]; then echo "counterphase-metrics: stdio"; echo "other-tool: stdio"; fi
  exit 0
fi
noise
exit 0
`,
    { mode: 0o755 },
  );
}

async function writeClaudeStub(bin, state) {
  await fs.mkdir(state, { recursive: true });
  await fs.writeFile(
    path.join(bin, 'claude'),
    `#!/bin/sh
log="\${CP_STUB:?}/claude.log"
echo "claude $*" >> "$log"
echo "noisy line 1"
echo "noisy line 2"
exit 0
`,
    { mode: 0o755 },
  );
}

async function setupStubs(t) {
  const { temp, market, home } = await makeTrialMarket(t);
  const bin = path.join(temp, 'bin');
  const state = path.join(temp, 'state');
  await fs.mkdir(bin, { recursive: true });
  await writeCodexStub(bin, state);
  await writeClaudeStub(bin, state);
  return { temp, market, home, bin, state };
}

const stubEnv = (home, bin, state) => ({ HOME: home, PATH: `${bin}:/usr/bin:/bin`, CP_STUB: state });

test('one-step install.sh: installs for Claude Code with a stub CLI, hides noise, and reports a missing CLI cleanly', options, async (t) => {
  const { market, home, bin, state } = await setupStubs(t);

  // Quiet auto mode picks claude and suppresses CLI noise.
  const quiet = spawnSync('/bin/sh', [path.join(market, 'install.sh'), '--no-launch'], {
    env: stubEnv(home, bin, state),
    encoding: 'utf8',
  });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(lineCount(quiet.stdout), 2);
  assert.match(quiet.stdout, /Counterphase plugin installed for Claude Code\./);
  assert.match(quiet.stdout, /Next, run: claude "Set up Counterphase"/);
  assert.doesNotMatch(quiet.stdout, /noisy line/);

  // Verbose mode prints CLI output.
  const verbose = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'claude', '--no-launch', '--verbose'], {
    env: stubEnv(home, bin, state),
    encoding: 'utf8',
  });
  assert.equal(verbose.status, 0, verbose.stderr);
  assert.match(verbose.stdout, /noisy line 1/);
  const calls = await fs.readFile(path.join(state, 'claude.log'), 'utf8');
  assert.match(calls, /claude plugin install counterphase --marketplace .* --json/);

  // Missing both CLIs exits 1 with one clear line.
  const missing = spawnSync('/bin/sh', [path.join(market, 'install.sh'), '--no-launch'], {
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });
  assert.equal(missing.status, 1);
  assert.equal(lineCount(missing.stderr), 1);
  assert.match(missing.stderr, /Could not find Claude Code \(claude\) or Codex \(codex\) on PATH\./);
});

test('one-step install.sh: registers the Codex plugin and MCP server once, quietly, with a stub CLI', options, async (t) => {
  const { market, home, bin, state } = await setupStubs(t);
  const res = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'], {
    env: stubEnv(home, bin, state),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(lineCount(res.stdout), 2, res.stdout);
  assert.match(res.stdout, /Counterphase plugin installed for Codex\./);
  assert.match(res.stdout, /Next, run: codex "Set up Counterphase"/);
  assert.doesNotMatch(res.stdout, /codex noisy/);

  const calls = await fs.readFile(path.join(state, 'codex.log'), 'utf8');
  assert.match(calls, /codex plugin marketplace add /);
  assert.match(calls, /codex plugin add counterphase@counterphase-trial/);
  assert.match(calls, /codex mcp add counterphase -- sh .*counterphase\.sh mcp/);
});

test('one-step install.sh: Codex MCP registration is idempotent (exact name, no duplicate, no overwrite)', options, async (t) => {
  const { market, home, bin, state } = await setupStubs(t);
  const env = stubEnv(home, bin, state);

  const first = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'], { env, encoding: 'utf8' });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const second = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'], { env, encoding: 'utf8' });
  assert.equal(second.status, 0, second.stdout + second.stderr);

  const calls = await fs.readFile(path.join(state, 'codex.log'), 'utf8');
  assert.equal((calls.match(/codex mcp add counterphase/g) || []).length, 1, 'exactly one codex mcp add across two runs');
});

test('one-step install.sh: matches the exact MCP name, not unrelated names from a list', options, async (t) => {
  const { market, home, bin, state } = await setupStubs(t);
  // `codex mcp list` would return names that only contain "counterphase", while the exact name
  // `counterphase` is still missing. A grep-based check would falsely skip registration.
  await fs.writeFile(path.join(state, 'list-unrelated'), '');
  const res = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'], {
    env: stubEnv(home, bin, state),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const calls = await fs.readFile(path.join(state, 'codex.log'), 'utf8');
  assert.match(calls, /codex mcp add counterphase -- sh .*counterphase\.sh mcp/);
});

test('one-step install.sh: leaves a disabled same-named MCP server alone and does not claim success', options, async (t) => {
  const { market, home, bin, state } = await setupStubs(t);
  await fs.writeFile(path.join(state, 'register'), '{\n  "name": "counterphase",\n  "enabled": false,\n  "disabled_reason": null\n}\n');
  const res = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'], {
    env: stubEnv(home, bin, state),
    encoding: 'utf8',
  });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /already exists but is disabled/);
  assert.doesNotMatch(res.stdout, /installed for Codex/);
  const calls = await fs.readFile(path.join(state, 'codex.log'), 'utf8');
  assert.doesNotMatch(calls, /codex mcp add counterphase/);
});

test('one-step install.sh: reports failure when MCP registration fails instead of printing success', options, async (t) => {
  const { market, home, bin, state } = await setupStubs(t);
  await fs.writeFile(path.join(state, 'fail-add'), '');
  const res = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'], {
    env: stubEnv(home, bin, state),
    encoding: 'utf8',
  });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /Could not register the Counterphase MCP server for Codex\./);
  assert.doesNotMatch(res.stdout, /installed for Codex/);
  const calls = await fs.readFile(path.join(state, 'codex.log'), 'utf8');
  assert.match(calls, /codex mcp add counterphase/);
});

test('one-step install.ps1 and docs keep words centralised and avoid forbidden wording', { skip: REPO_ONLY_SKIP }, async () => {
  const trial = await fs.readFile(path.join(REPO_ROOT, 'packaging', 'try-first-use.mjs'), 'utf8');
  assert.match(trial, /\['install.ps1', 'words.conf'\]/, 'trial installer needs its message file');
  const files = [
    INSTALL_SH,
    INSTALL_PS1,
    path.join(PLUGIN_DIR, 'words.conf'),
    path.join(PLUGIN_DIR, 'README.md'),
    path.join(REPO_ROOT, 'packaging', 'try-first-use.mjs'),
  ];
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(text, /\bAI agent\b/i, `${file} must not say "AI agent"`);
    assert.doesNotMatch(text, /the company behind your agent/i, `${file} must not say "the company behind your agent"`);
  }
  const ps1 = await fs.readFile(INSTALL_PS1, 'utf8');
  assert.match(ps1, /\$WORDS = @\{/);
  assert.match(ps1, /--marketplace/);
  assert.match(ps1, /plugin',\s*'marketplace',\s*'add/);
  assert.match(ps1, /CodexMcpFail\s*=/);
  assert.match(ps1, /CodexMcpDisabled\s*=/);
  assert.match(ps1, /mcp get counterphase --json/);
  assert.match(ps1, /'mcp',\s*'add',\s*'counterphase',\s*'--'/);

  const sh = await fs.readFile(INSTALL_SH, 'utf8');
  assert.match(sh, /codex mcp get counterphase --json/);
  assert.doesNotMatch(sh, /grep -q counterphase/);
});

test('one-step install.sh: works with stub CLIs, hides noise without --verbose, and reports missing CLIs cleanly', options, async (t) => {
  const { temp, market, home } = await makeTrialMarket(t);
  const bin = path.join(temp, 'bin');
  const log = path.join(temp, 'calls.log');
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(
    path.join(bin, 'claude'),
    `#!/bin/sh\necho "claude $*" >> "${log}"\necho "noisy line 1"\necho "noisy line 2"\n`,
    { mode: 0o755 },
  );
  await fs.writeFile(
    path.join(bin, 'codex'),
    `#!/bin/sh\necho "codex $*" >> "${log}"\nif [ "$1 $2" = "mcp get" ]; then echo "Error: No MCP server named 'counterphase' found." >&2; exit 1; fi\necho "codex noisy 1"\necho "codex noisy 2"\n`,
    { mode: 0o755 },
  );

  // Quiet auto mode picks claude and suppresses CLI noise.
  const quiet = spawnSync('/bin/sh', [path.join(market, 'install.sh'), '--no-launch'], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(lineCount(quiet.stdout), 2);
  assert.doesNotMatch(quiet.stdout, /noisy line/);

  // Verbose mode prints CLI output.
  const verbose = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch', '--verbose'], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
  assert.equal(verbose.status, 0, verbose.stderr);
  assert.match(verbose.stdout, /codex noisy 1/);
  const calls = await fs.readFile(log, 'utf8');
  assert.match(calls, /claude plugin install counterphase --marketplace .* --json/);
  assert.match(calls, /codex plugin marketplace add /);
  assert.match(calls, /codex plugin add counterphase@counterphase-trial/);
  assert.match(calls, /codex mcp add counterphase -- sh .*counterphase\.sh mcp/);

  // Missing both CLIs exits 1 with 1 clear line.
  const missing = spawnSync('/bin/sh', [path.join(market, 'install.sh'), '--no-launch'], {
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });
  assert.equal(missing.status, 1);
  assert.equal(lineCount(missing.stderr), 1);
  assert.match(missing.stderr, /Could not find Claude Code \(claude\) or Codex \(codex\) on PATH\./);
});

for (const scenario of ['lookup error', 'wrong server name', 'missing enabled', 'malformed response', 'wrong launcher', 'extra argument', 'wrong transport', 'space-only path difference']) {
  test('one-step install.sh: refuses ' + scenario + ' without changing MCP', options, async (t) => {
    const { market, home, bin, state } = await setupStubs(t);
    const script = path.join(market, 'plugin', 'counterphase.sh');
    const transport = { type: 'stdio', command: 'sh', args: [script, 'mcp'] };
    if (scenario === 'wrong launcher') transport.args[0] = '/old/plugin/counterphase.sh';
    if (scenario === 'extra argument') transport.args.push('other');
    if (scenario === 'wrong transport') transport.type = 'streamable_http';
    if (scenario === 'space-only path difference') transport.args[0] = script + ' ';
    const contents = scenario === 'malformed response' ? '{' :
      JSON.stringify({ name: scenario === 'wrong server name' ? 'other' : 'counterphase', enabled: scenario === 'missing enabled' ? undefined : true, transport }, null, 2);
    const file = path.join(state, 'register');
    await fs.writeFile(file, contents);
    if (scenario === 'lookup error') await fs.writeFile(path.join(state, 'fail-get'), '');
    const result = spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'codex', '--no-launch'],
      { env: stubEnv(home, bin, state), encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout, /installed for Codex/);
    assert.doesNotMatch(await fs.readFile(path.join(state, 'codex.log'), 'utf8'), /codex mcp add/);
    assert.equal(await fs.readFile(file, 'utf8'), contents);
  });
}

for (const indent of [0, 2]) {
  test('stub marketplace ignores nested names with indent ' + indent, options, async (t) => {
    const { market, home, bin, state } = await setupStubs(t);
    const manifest = { name: 'custom-market', owner: { name: 'Owner' },
      plugins: [{ name: 'actual-plugin', author: { name: 'Author' } }] };
    for (const dir of ['.claude-plugin', '.agents/plugins']) {
      await fs.writeFile(path.join(market, dir, 'marketplace.json'), JSON.stringify(manifest, null, indent));
    }
    for (const target of ['claude', 'codex']) {
      const result = spawnSync('/bin/sh', [path.join(market, 'install.sh'), target, '--no-launch'], {
        cwd: home, env: stubEnv(home, bin, state), encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
    }
    assert.match(await fs.readFile(path.join(state, 'claude.log'), 'utf8'), /plugin install actual-plugin --marketplace/);
    assert.match(await fs.readFile(path.join(state, 'codex.log'), 'utf8'), /plugin add actual-plugin@custom-market\b/);
  });
}

test('Windows PowerShell stub handles a missing server on stderr without ignoring other failures',
  { skip: REPO_ONLY_SKIP || process.platform !== 'win32' }, async (t) => {
    const { temp, market, home } = await makeTrialMarket(t);
    const installer = path.join(market, 'plugin', 'install.ps1');
    const log = path.join(temp, 'commands.log');
    const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    await fs.writeFile(path.join(temp, 'codex.cmd'), [
      '@echo off', 'echo %*>>"%CP_LOG%"',
      'if "%1 %2"=="mcp get" (', '  echo %CP_ERROR% 1>&2', '  exit /b 1', ')',
      'echo harmless warning 1>&2', 'exit /b 0',
    ].join('\r\n'));
    for (const missing of [true, false]) {
      await fs.writeFile(log, '');
      const result = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installer,
        '-Target', 'codex', '-Marketplace', market, '-NoLaunch'], {
        cwd: temp, encoding: 'utf8', timeout: 30000,
        env: { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: temp,
          USERPROFILE: home, TEMP: temp, TMP: temp, PATHEXT: '.CMD;.EXE', CP_LOG: log,
          CP_ERROR: missing ? "Error: No MCP server named 'counterphase' found." : 'Configuration error' },
      });
      assert.equal(result.status, missing ? 0 : 1, result.stdout + result.stderr);
      const calls = await fs.readFile(log, 'utf8');
      assert.match(calls, /mcp get counterphase --json/);
      assert.equal(calls.includes('mcp add counterphase'), missing);
    }
  });

test('stub marketplace never substitutes the second entry for an unnamed first plugin', options, async (t) => {
  const { market, home, bin, state } = await setupStubs(t);
  const manifest = { name: 'custom-market', plugins: [{ author: { name: 'Author' } }, { name: 'other' }] };
  for (const dir of ['.claude-plugin', '.agents/plugins']) {
    await fs.writeFile(path.join(market, dir, 'marketplace.json'), JSON.stringify(manifest));
  }
  const run = (...args) => spawnSync('/bin/sh', [path.join(market, 'install.sh'), 'claude', '--no-launch', ...args],
    { cwd: home, env: stubEnv(home, bin, state), encoding: 'utf8' });
  assert.equal(run().status, 1);
  await assert.rejects(fs.readFile(path.join(state, 'claude.log')), { code: 'ENOENT' });
  assert.equal(run('--plugin', 'chosen').status, 0);
  assert.match(await fs.readFile(path.join(state, 'claude.log'), 'utf8'), /^claude plugin install chosen --marketplace/);
});
