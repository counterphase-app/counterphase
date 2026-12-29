/**
 * Find AI tools on this computer.
 *
 * A CLI is detected by its executable on PATH. A trusted CLI can report its own sign-in
 * status without a model request. Only the status is kept.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { cleanLine } from './text.mjs';
import { looksLikeSecret } from './secrets-guard.mjs';

const HOST_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,99}$/;

export const CLIS = Object.freeze({
  claude: { label: 'Claude Code', command: 'claude', hostEnv: 'CLAUDECODE', modelEnvs: ['CLAUDE_MODEL', 'ANTHROPIC_MODEL'] },
  codex: { label: 'Codex', command: 'codex', hostEnv: 'CODEX_THREAD_ID', modelEnvs: ['CODEX_MODEL'] },
  agy: { label: 'Antigravity', command: 'agy', hostEnv: 'ANTIGRAVITY_CONVERSATION_ID', modelEnvs: [] },
});

function readHostModel(cli, env) {
  if (!env?.[cli.hostEnv]) return undefined;
  for (const name of cli.modelEnvs || []) {
    const raw = typeof env[name] === 'string' ? env[name].trim() : '';
    if (raw && HOST_MODEL_RE.test(raw) && !looksLikeSecret(raw)) return raw;
  }
  return undefined;
}
// Ollama lists its cloud models beside the local ones. A local choice must stay local.
const isOnThisComputer = (model) => !model?.remote_host && !model?.remote_model && !/[:-]cloud$/i.test(model?.name || '');
export const LOCAL_SERVERS = Object.freeze({
  ollama: { label: 'Ollama', port: 11434, path: '/api/tags', names: (doc) => doc?.models?.filter(isOnThisComputer).map((model) => model?.name) },
  // Port 8080 is common. Ignore unrelated OpenAI-compatible servers.
  llamacpp: { label: 'llama.cpp', port: 8080, path: '/v1/models', names: (doc) => doc?.data?.filter((model) => model?.owned_by === 'llamacpp').map((model) => model.id) },
  lmstudio: { label: 'LM Studio', port: 1234, path: '/v1/models', names: (doc) => doc?.data?.map((model) => model?.id) },
});

export async function findExecutable(command, { env = process.env, platform = process.platform } = {}) {
  const isWindows = platform === 'win32';
  const dirs = String(env.PATH ?? env.Path ?? '').split(isWindows ? ';' : ':');
  const names = isWindows ? ['.exe', '.cmd', '.bat'].map((extension) => command + extension) : [command];
  for (const dir of dirs) {
    // A relative PATH entry could run a file planted in the current folder.
    if (!path.isAbsolute(dir)) continue;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        await fs.access(file, fs.constants.X_OK);
        if ((await fs.stat(file)).isFile()) return file;
      } catch {
        // Keep looking.
      }
    }
  }
  return null;
}

/**
 * The real program behind a command, for running it in the background. A background service often has a
 * shorter PATH than a terminal, so the usual install folders are searched too.
 *
 * @returns {Promise<{ file: string, runtime: string | null } | null>} `runtime` is the Node that a script needs.
 *   Null when nothing was found or when another user could have replaced the program
 */
export async function findTrustedCli(command, { env = process.env, home = os.homedir() } = {}) {
  const dirs = [env.PATH, path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':');
  const found = await findExecutable(command, { env: { PATH: dirs }, platform: 'linux' });
  const file = found && (await trustedFile(found));
  if (!file) return null;
  const handle = await fs.open(file);
  let start;
  try {
    start = (await handle.read(Buffer.alloc(100), 0, 100, 0)).buffer.toString('latin1').split('\n')[0];
  } finally {
    await handle.close();
  }
  if (!start.startsWith('#!')) return { file, runtime: null };
  // Installed with npm. Only Node scripts are expected.
  if (!/^#!\s*\/usr\/bin\/env node\s*$/.test(start)) return null;
  const node = await findExecutable('node', { env: { PATH: [path.dirname(found), dirs].join(':') }, platform: 'linux' });
  const runtime = node && (await trustedFile(node));
  return runtime ? { file, runtime } : null;
}

async function trustedFile(found) {
  const file = await fs.realpath(found);
  const owners = [0, process.getuid?.()];
  for (const target of [file, path.dirname(file)]) {
    const { uid, mode } = await fs.stat(target);
    if (!owners.includes(uid) || mode & 0o002) return null;
  }
  return file;
}

export function readVersion(file, { timeoutMs = 5000, env = process.env } = {}) {
  // Windows .cmd and .bat wrappers would need a shell. The version is not worth that.
  if (/\.(cmd|bat)$/i.test(file)) return Promise.resolve(null);
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(file, ['--version'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: { ...env, DISABLE_AUTOUPDATER: '1' },
    });
    child.stdout.on('data', (chunk) => {
      if (output.length < 500) output += chunk;
    });
    child.on('error', () => resolve(null));
    child.on('close', () => resolve(/\d+\.\d+(\.\d+)?/.exec(output)?.[0] || null));
  });
}

async function cliSignIn(id, command, file, { env, platform, home }) {
  if (platform === 'win32' || !['claude', 'codex'].includes(id)) return undefined;
  const executable = await findTrustedCli(command, { env, home }).catch(() => null);
  if (!executable || executable.file !== await fs.realpath(file).catch(() => null)) return undefined;
  const args = id === 'claude' ? ['auth', 'status', '--json'] : ['login', 'status'];
  return new Promise((resolve) => {
    execFile(executable.runtime || executable.file, executable.runtime ? [executable.file, ...args] : args, {
      // The same variables as the model calls (claude-code.mjs): without USER, Claude Code cannot read a sign-in kept in the macOS Keychain.
      cwd: home, env: { HOME: home, PATH: env.PATH, ...(env.USER ? { USER: env.USER, LOGNAME: env.USER } : {}), LANG: 'en_GB.UTF-8', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...(env.CODEX_HOME ? { CODEX_HOME: env.CODEX_HOME } : {}), ...(env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR } : {}) },
      timeout: 4000, killSignal: 'SIGKILL', maxBuffer: 8192,
    }, (error, stdout, stderr) => {
      if (id === 'codex') return resolve(!error && /^Logged in using ChatGPT\s*$/im.test(`${stdout}\n${stderr}`) ? true : undefined);
      try {
        const status = JSON.parse(stdout);
        resolve(!error && status.loggedIn === true && status.authMethod === 'claude.ai' ? true : undefined);
      } catch {
        resolve(undefined);
      }
    });
  });
}

export function listLocalModels({ port, path: requestPath, names }, { timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: requestPath, agent: false, signal: AbortSignal.timeout(timeoutMs) },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > 1_000_000) req.destroy();
        });
        res.on('error', () => resolve(null));
        res.on('close', () => resolve(null));
        res.on('end', () => {
          try {
            const found = res.statusCode === 200 ? names(JSON.parse(text)) : null;
            resolve(Array.isArray(found) ? found.map((name) => cleanLine(name, 100)).filter(Boolean).slice(0, 100) : null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on('error', () => resolve(null));
  });
}

/**
 * @returns {Promise<{
 *   clis: Array<{ id: string, label: string, version: string | null, isHost: boolean, signedIn?: boolean }>,
 *   local: Array<{ id: string, label: string, models: string[] }>,
 * }>}
 */
export async function detectAi({
  env = process.env,
  platform = process.platform,
  localServers = LOCAL_SERVERS,
  home = os.homedir(),
  extraDirs = env === process.env && platform !== 'win32' ? [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'] : [],
} = {}) {
  const searchEnv = extraDirs.length ? { ...env, PATH: [env.PATH, ...extraDirs].filter(Boolean).join(':') } : env;
  const [clis, local] = await Promise.all([
    Promise.all(
      Object.entries(CLIS).map(async ([id, cli]) => {
        const file = await findExecutable(cli.command, { env: searchEnv, platform });
        const isHost = Boolean(env[cli.hostEnv]);
        const hostModel = isHost ? readHostModel(cli, env) : undefined;
        if (!file) return null;
        const [version, signedIn] = await Promise.all([readVersion(file, { env: searchEnv }), cliSignIn(id, cli.command, file, { env: searchEnv, platform, home })]);
        return { id, label: cli.label, version, isHost, ...(signedIn ? { signedIn } : {}), ...(hostModel ? { hostModel } : {}) };
      }),
    ),
    Promise.all(
      Object.entries(localServers).map(async ([id, server]) => {
        const models = await listLocalModels(server);
        return models && { id, label: server.label, models };
      }),
    ),
  ]);
  return { clis: clis.filter(Boolean), local: local.filter(Boolean) };
}
