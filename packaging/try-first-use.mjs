#!/usr/bin/env node
/**
 * What a new person needs to try the first use with a real agent program, apart from their own profile:
 *   node packaging/try-first-use.mjs prepare <folder> [--allow-changes]
 *   node packaging/try-first-use.mjs serve <folder>
 *   node packaging/try-first-use.mjs home <folder> <name>
 *   node packaging/try-first-use.mjs trial <new folder>
 * Three things differ from a real first use: the plugin downloads a test release from this computer, a small program notes
 * the link instead of opening the browser, and nothing in the home can reach the keychain. Without that last one macOS
 * asks the owner of this computer for a new keychain. It also means that only a local model works there as the AI of
 * Counterphase, because Claude Code and Codex run behind a wall of their own, and macOS allows one at a time.
 *
 * `trial` is for the owner's own computer and profile: one folder that holds the plugin and the release itself, so nothing
 * is downloaded except perhaps Node, and nothing has to be running. It needs Node on that computer.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { buildRelease, officialRuntime } from './build-release.mjs';
import { currentPlatform, readReleaseConf } from './plugin/lib/release.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSIONS = ['9.0.0', '9.1.0'];
const PORT = 4510;
const TRIAL_PORT = 4287;
const conf = await readReleaseConf();
const platform = currentPlatform();

/** The plugin as it is, with the address of the test release behind the commands that download. */
const ENTRY = `#!/bin/sh
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
case \${1-} in
  plan|install|update) exec sh "$here/counterphase-real.sh" "$@" --test-source http://127.0.0.1:${PORT}/ --test-key "$here/test.pub" ;;
esac
exec sh "$here/counterphase-real.sh" "$@"
`;

function assertCommitted(allowChanges) {
  const changes = execFileSync('git', ['-C', HERE, 'status', '--porcelain', '--', '../web', '.'], { encoding: 'utf8' }).trim();
  if (changes && !allowChanges) throw new Error('Commit your changes first, or use --allow-changes.');
}

async function writeMarkets(market) {
  const list = (name, value) => fs.mkdir(path.join(market, name), { recursive: true })
    .then(() => fs.writeFile(path.join(market, name, 'marketplace.json'), JSON.stringify(value, null, 2)));
  await list('.claude-plugin', { name: 'counterphase-trial', owner: { name: 'Counterphase' }, plugins: [{ name: 'counterphase', source: './plugin' }] });
  await list('.agents/plugins', { name: 'counterphase-trial', plugins: [{ name: 'counterphase', source: { source: 'local', path: './plugin' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }] });
}

async function prepare(folder, { 'allow-changes': allowChanges }) {
  assertCommitted(allowChanges);
  const keys = crypto.generateKeyPairSync('ed25519');
  for (const version of VERSIONS) await buildRelease({ outDir: path.join(folder, 'releases', version), privateKey: keys.privateKey, version, platforms: [platform] });
  await offer(folder, VERSIONS[0]);

  const plugin = path.join(folder, 'market', 'plugin');
  await fs.rm(path.dirname(plugin), { recursive: true, force: true });
  await fs.cp(path.join(HERE, 'plugin'), plugin, { recursive: true });
  await fs.rename(path.join(plugin, 'counterphase.sh'), path.join(plugin, 'counterphase-real.sh'));
  await fs.writeFile(path.join(plugin, 'counterphase.sh'), ENTRY);
  await fs.writeFile(path.join(plugin, 'test.pub'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  await writeMarkets(path.join(folder, 'market'));

  const bin = path.join(folder, 'bin');
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(path.join(bin, 'open'), '#!/bin/sh\nprintf \'%s %s\\n\' "$(date +%s)" "$1" >> "$HOME/opened-links.txt"\n', { mode: 0o755 });
  console.log(`Ready. Serve it with:\n  node packaging/try-first-use.mjs serve "${folder}"`);
}

/** Serves the release in the plugin for as long as one command takes. */
const TRIAL_ENTRY = `#!/bin/sh
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
# Not the usual port, which can be a connection to Counterphase on another computer.
export COUNTERPHASE_PORT="\${COUNTERPHASE_PORT:-${TRIAL_PORT}}"
case \${1-} in
  plan|install|update) exec node "$here/with-release.mjs" "$@" ;;
esac
exec sh "$here/counterphase-real.sh" "$@"
`;
const WITH_RELEASE = `import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

const here = import.meta.dirname;
const server = http.createServer(async (req, res) => {
  const bytes = await fs.readFile(path.join(here, 'release', path.basename(req.url))).catch(() => null);
  return bytes ? res.end(bytes) : res.writeHead(404).end();
});
server.listen(0, '127.0.0.1', () => {
  const source = \`http://127.0.0.1:\${server.address().port}/\`;
  const child = spawn('/bin/sh', [path.join(here, 'counterphase-real.sh'), ...process.argv.slice(2), '--test-source', source, '--test-key', path.join(here, 'test.pub')], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 1));
});
`;

/** Trial folder README and console summary words kept in one place for Comms. */
const TRIAL_WORDS = Object.freeze({
  readme: (folder) => `# Counterphase trial

Install the Counterphase plugin and start setup in one step.

## Claude Code

\`\`\`sh
claude plugin install counterphase --marketplace "${folder}" && claude "Set up Counterphase"
\`\`\`

Or run the quiet installer script in this folder:

\`\`\`sh
sh "${folder}/install.sh" claude
\`\`\`

## Codex

Run the quiet installer script in this folder (installs the plugin, registers the MCP server, and starts setup):

\`\`\`sh
sh "${folder}/install.sh" codex
\`\`\`

## Windows (PowerShell)

\`\`\`powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "${folder}\\install.ps1"
\`\`\`

The trial starts on port ${TRIAL_PORT}, or picks and saves a free port if ${TRIAL_PORT} is already in use.
`,
  ready: (folder) => `Ready: ${folder}

In a terminal, paste one line:

Claude Code:
  claude plugin install counterphase --marketplace "${folder}" && claude "Set up Counterphase"

Codex:
  sh "${folder}/install.sh" codex

Or let the quiet script pick automatically:
  sh "${folder}/install.sh"`,
});

async function trial(folder, { 'allow-changes': allowChanges }) {
  assertCommitted(allowChanges);
  if ((await fs.readdir(folder)).length) throw new Error('Give a new, empty folder.');
  const keys = crypto.generateKeyPairSync('ed25519');
  const plugin = path.join(folder, 'plugin');
  await fs.cp(path.join(HERE, 'plugin'), plugin, { recursive: true });
  const version = (await fs.readFile(path.join(HERE, 'VERSION'), 'utf8')).trim();
  await buildRelease({ outDir: path.join(plugin, 'release'), privateKey: keys.privateKey, version, platforms: [platform] });
  await fs.rename(path.join(plugin, 'counterphase.sh'), path.join(plugin, 'counterphase-real.sh'));
  await fs.writeFile(path.join(plugin, 'counterphase.sh'), TRIAL_ENTRY, { mode: 0o755 });
  await fs.writeFile(path.join(plugin, 'with-release.mjs'), WITH_RELEASE);
  await fs.writeFile(path.join(plugin, 'test.pub'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  await fs.copyFile(path.join(HERE, 'plugin', 'install.sh'), path.join(folder, 'install.sh'));
  await fs.chmod(path.join(folder, 'install.sh'), 0o755);
  for (const file of ['install.ps1', 'words.conf']) await fs.copyFile(path.join(plugin, file), path.join(folder, file));
  await fs.writeFile(path.join(folder, 'README.md'), TRIAL_WORDS.readme(folder));
  await writeMarkets(folder);
  console.log(TRIAL_WORDS.ready(folder));
}

/** Which version the test address offers. */
const offer = (folder, version) => fs.writeFile(path.join(folder, 'offered'), version);

async function serve(folder) {
  const cache = path.join(process.env.COUNTERPHASE_BUILD_CACHE || path.join(os.homedir(), '.cache', 'counterphase-build'), `node-v${conf.NODE_VERSION}`);
  await officialRuntime(platform, conf);
  const server = http.createServer(async (req, res) => {
    const name = path.basename(req.url);
    const version = (await fs.readFile(path.join(folder, 'offered'), 'utf8')).trim();
    const file = name.startsWith('node-v') ? path.join(cache, name) : path.join(folder, 'releases', version, name);
    const bytes = await fs.readFile(file).catch(() => null);
    console.log(`${new Date().toISOString()} ${name} ${bytes ? bytes.length : 'missing'}`);
    return bytes ? res.end(bytes) : res.writeHead(404).end();
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`Serving on 127.0.0.1:${PORT}, process ${process.pid}. Write 9.1.0 in ${path.join(folder, 'offered')} to offer an update.`));
}

const NO_KEYCHAIN = `(version 1)
(allow default)
(deny process-exec (literal "/usr/bin/security"))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.securityd.general"))
`;

async function home(folder, name) {
  const dir = path.join(folder, 'homes', name);
  await fs.mkdir(path.join(dir, 'work'), { recursive: true });
  const env = {
    HOME: dir, USER: 'trial', SHELL: '/bin/sh', TERM: 'xterm-256color', LANG: 'en_GB.UTF-8', PATH: `${path.join(folder, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
    CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CODEX_HOME: path.join(dir, '.codex'),
    COUNTERPHASE_SERVICE_LABEL: `app.counterphase.trial.${name}`, COUNTERPHASE_PORT: String(PORT + 1),
  };
  await Promise.all(['CLAUDE_CONFIG_DIR', 'CODEX_HOME'].map((key) => fs.mkdir(env[key], { recursive: true })));
  const wall = path.join(dir, 'no-keychain.sb');
  await fs.writeFile(wall, NO_KEYCHAIN);
  await fs.writeFile(path.join(dir, 'in-home.sh'), `#!/bin/sh\n# Runs one command as the new person: in-home.sh <command> [arguments]\ncd "${dir}/work" && exec env -i ${Object.entries(env).map(([key, value]) => `${key}='${value}'`).join(' ')} /usr/bin/sandbox-exec -f '${wall}' "$@"\n`, { mode: 0o755 });
  console.log(path.join(dir, 'in-home.sh'));
}

const { values, positionals: [command, folder, name] } = parseArgs({ allowPositionals: true, options: { 'allow-changes': { type: 'boolean' } } });
const work = { prepare, serve, home, trial }[command];
if (!work || !folder || (command === 'home' && !/^[a-z0-9-]{1,30}$/.test(name || ''))) {
  console.error('Usage: node packaging/try-first-use.mjs prepare|serve|trial <folder>, or home <folder> <name>');
  process.exitCode = 2;
} else {
  await fs.mkdir(folder, { recursive: true });
  await work(await fs.realpath(folder), command === 'home' ? name : values);
}
