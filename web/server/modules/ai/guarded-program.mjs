/**
 * Runs the person's own AI program for one question, behind a wall of the operating system: wall-mac.mjs or wall-linux.mjs.
 * Without a wall nothing is started, and there is no switch for that.
 *
 * The program can't start other programs, read personal files, also on other disks, write anything there but its own sign-in, or connect to anything but
 * its provider. Everything it writes is read line by line. A line that shows more than an answer ends it at once, with all that it started.
 * It also ends when the server does, however that happens.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AiError } from './errors.mjs';
import { openGateway } from './gateway.mjs';
import { buildLinuxWall, findBwrap, NO_BWRAP, NO_WALL, WAYS } from './wall-linux.mjs';
import { buildMacWall } from './wall-mac.mjs';

const MAX_OUTPUT_CHARS = 4_000_000;
const MAX_TOLD_CHARS = 20_000_000;
const KILL_GRACE_MS = 2000;
/** After the program itself has ended, nothing else of it can hold up the answer, or keep its doors open. */
const LAST_WORDS_MS = 1000;
/** What a crash left behind. No question takes this long. */
const OLD_TEMP_MS = 3_600_000;

/**
 * @typedef {{ cli: { file: string, runtime: string | null }, args: string[], work: string, temp: string, home: string, settings: string, hidden: string[], writes: string[], signIn: string | null, kept: string[],
 *   isWithoutKeychain: boolean, ports: number[], env: NodeJS.ProcessEnv }} Place   What the wall goes around, see `prepare`. `ports` are all that the program may reach
 * @typedef {{ command: string[], cwd: string, env: NodeJS.ProcessEnv, changed?: AbortSignal, explain?: (complaint: string) => AiError | null, close?: () => void }} Wall
 *   `command` is for `/bin/sh`. `changed` says that the wall no longer holds. `explain` knows the words of the wall itself when it could not be built
 */

/** How the wall of this Linux can be built, once it worked. */
let linuxWay = null;
let looking = null;

/**
 * Why Claude Code and Codex can't be used on this computer, in one sentence for the person. Null when they can.
 * On Linux the wall is really built once, around a program that does nothing. What did not work is tried again each time, because the person may have changed it.
 * @param {NodeJS.Platform} [platform] @returns {Promise<string | null>}
 */
export async function wallProblem(platform = process.platform) {
  if (platform === 'darwin') return null;
  if (platform !== 'linux') return 'Counterphase can use Claude Code and Codex only on a Mac or on Linux so far. Choose a model on this computer.';
  looking ||= tryLinux().finally(() => { looking = null; });
  return linuxWay ? null : looking;
}

async function tryLinux() {
  const bwrap = await findBwrap();
  if (!bwrap) return NO_BWRAP;
  for (const more of WAYS) {
    if (!(await holds({ bwrap, more }))) continue;
    linuxWay = { bwrap, more };
    return null;
  }
  return NO_WALL;
}

/** The harmless program says so itself when it sees a file beside its own folders, or a network. */
async function holds(way) {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-wall-')));
  try {
    const outside = path.join(folder, 'outside');
    await fs.writeFile(outside, '');
    const look = `const fs = require('node:fs'); const nets = Object.values(require('node:os').networkInterfaces()).flat();
      if (!fs.existsSync(${JSON.stringify(outside)}) && nets.every(({ internal }) => internal)) console.log('holds');`;
    const { cleanUp, ...ready } = await prepareWith((place) => buildLinuxWall(place, way), { cli: { file: await fs.realpath(process.execPath), runtime: null }, args: ['-e', look], folder, home: folder, settings: path.join(folder, 'settings'), env: {} });
    try {
      return (await readGuarded(ready)) === 'holds\n';
    } finally {
      await cleanUp();
    }
  } catch {
    return false;
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
}

/** The wall of this system, or nothing. */
async function buildWall(place) {
  const problem = await wallProblem();
  if (problem) throw new AiError('attention', problem);
  if (process.platform === 'darwin') return buildMacWall(place);
  const wall = await buildLinuxWall(place, linuxWay);
  return {
    ...wall,
    explain(complaint) {
      const err = wall.explain(complaint);
      // It worked before and not now, so it is tried again before the next question.
      if (err) linuxWay = null;
      return err;
    },
  };
}

/**
 * An own place for the program, and the command that keeps it there.
 * @param {Options} options
 */
export const prepare = (options) => prepareWith(buildWall, options);

/**
 * @typedef {{ cli: { file: string, runtime: string | null }, args: string[] | ((file: (name: string) => string) => string[]), files?: Record<string, string>, folder: string, home: string, settings: string,
 *   hidden?: string[], writes?: string[], signIn?: string, kept?: string[], isWithoutKeychain?: boolean, hosts?: string[], localPorts?: number[], env: NodeJS.ProcessEnv | ((temp: string) => NodeJS.ProcessEnv) }} Options
 *   `settings` is the folder of the program itself. `hidden` are names in it that it may not read. `writes` are how the names begin that it may change there, for renewing a sign-in: everything else stays as it is,
 *   because the person's own use of the program, without this wall, would obey it. `signIn` is the file with the sign-in, when the program can renew it without putting a new file in its place. `kept` are the names that
 *   matter most, for a program that can't, see wall-linux.mjs. `files` are for this question only, and
 *   `args` can ask where they are. `hosts` are the only ones that it can reach, see gateway.mjs, and `localPorts` what it may use on this computer. `env` is added to the few variables that every program gets
 */
/** @param {(place: Place) => Promise<Wall>} build @param {Options} options */
async function prepareWith(build, { cli, args, files = {}, folder, home, settings, hidden = [], writes = [], signIn, kept = [], isWithoutKeychain = false, hosts = [], localPorts = [], env }) {
  // The same folder every time, so that the program does not collect a new project for each call.
  const work = path.join(folder, 'empty');
  await fs.mkdir(work, { recursive: true, mode: 0o700 });
  await removeOldTemp(folder);
  const temp = await fs.realpath(await fs.mkdtemp(path.join(folder, 'temp-')));
  let gateway = null;
  let closeWall;
  const cleanUp = async () => {
    closeWall?.();
    gateway?.close();
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  };
  try {
    return await makeReady();
  } catch (err) {
    await cleanUp();
    throw err;
  }

  async function makeReady() {
    await Promise.all(Object.entries(files).map(([name, text]) => fs.writeFile(path.join(temp, name), text, { mode: 0o600 })));
    if ((await fs.readdir(work)).length) {
      throw new AiError('attention', 'The empty folder that the AI runs in is not empty, so nothing was started.');
    }
    gateway = hosts.length ? await openGateway(hosts) : null;
    const ports = [...(gateway ? [gateway.port] : []), ...localPorts];
    // The same variables on every system. A wall can add to them.
    const wall = await build({
      cli, work, temp, home, settings, hidden, writes, signIn: signIn ?? null, kept, isWithoutKeychain, ports, args: typeof args === 'function' ? args((name) => path.join(temp, name)) : args,
      env: {
        HOME: home,
        PATH: [...(cli.runtime ? [path.dirname(cli.runtime)] : []), '/usr/bin', '/bin'].join(':'),
        TMPDIR: temp,
        // Claude Code has a folder of its own in /tmp, which it would share with everything else that it does for the person.
        CLAUDE_CODE_TMPDIR: temp,
        LANG: 'en_GB.UTF-8',
        ...(gateway ? { HTTPS_PROXY: gateway.url, https_proxy: gateway.url, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' } : {}),
        ...(typeof env === 'function' ? env(temp) : env),
      },
    });
    closeWall = wall.close;
    return {
      command: wall.command, cwd: wall.cwd, env: wall.env, changed: wall.changed, explain: wall.explain,
      refused: gateway?.refused ?? [],
      cleanUp,
    };
  }
}

async function removeOldTemp(folder) {
  for (const name of await fs.readdir(folder)) {
    if (!name.startsWith('temp-')) continue;
    const file = path.join(folder, name);
    const { mtimeMs } = await fs.stat(file).catch(() => ({ mtimeMs: Infinity }));
    if (mtimeMs < Date.now() - OLD_TEMP_MS) await fs.rm(file, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * @param {{ name: string, command: string[], env: NodeJS.ProcessEnv, cwd: string, input?: string, signal: AbortSignal, timeoutMs: number,
 *   changed?: AbortSignal, explain?: Wall['explain'], onEvent: (event: any, end: () => void) => void }} options   `onEvent` gets each line of JSON. What it throws ends the program. With
 *   `end` the answer is complete, and the program is not needed any more. Without `input` its input stays open for `write`
 * @returns {{ done: Promise<void>, write: (text: string) => void }}
 */
export function runGuarded({ name, command, env, cwd, input, signal, timeoutMs, changed, explain, onEvent }) {
  let write = (_text) => {};
  const done = new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new AiError('stopped', 'Counterphase is closing.'));
    // Its own process group, so that anything it started ends with it.
    const child = spawn('/bin/sh', command, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], shell: false });
    let failure = null;
    let isComplete = false;
    let buffer = '';
    let complaint = '';
    let total = 0;
    let killTimer;
    let lastWords;

    const endGroup = (kind) => {
      try {
        process.kill(-child.pid, kind);
      } catch {
        // Already gone.
      }
    };
    const leave = () => {
      if (!child.pid) return;
      // Polite first: the program may be renewing the person's login.
      endGroup('SIGTERM');
      killTimer ||= setTimeout(() => endGroup('SIGKILL'), KILL_GRACE_MS);
    };
    const stop = (err) => {
      if (failure || isComplete) return;
      failure = err;
      leave();
    };
    const end = () => {
      if (failure) return;
      isComplete = true;
      leave();
    };
    const timer = setTimeout(() => stop(new AiError('unusable', `${name} took too long to answer.`)), timeoutMs);
    const onAbort = () => stop(new AiError('stopped', 'Counterphase is closing.'));
    signal.addEventListener('abort', onAbort, { once: true });
    const onChanged = () => {
      stop(new AiError('temporary', `The sign-in or settings of ${name} changed in the meantime, so it was stopped. Try again.`));
      endGroup('SIGKILL');
    };
    if (changed?.aborted) onChanged();
    changed?.addEventListener('abort', onChanged, { once: true });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (failure || isComplete) return;
      total += chunk.length;
      if (total > MAX_OUTPUT_CHARS) return stop(new AiError('unusable', `${name} sent too much text.`));
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim() || failure || isComplete) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          return stop(new AiError('unusable', `${name} answered in a form that Counterphase does not know.`));
        }
        try {
          onEvent(event, end);
        } catch (err) {
          return stop(err instanceof AiError ? err : new AiError('unusable', `${name} answered in a form that Counterphase does not know.`));
        }
      }
    });
    // Only to know whether it is too old. The text itself is never shown or kept.
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { if (complaint.length < 2000) complaint += chunk; });
    child.stdin.on('error', () => {});
    write = (text) => void child.stdin.write(text);
    child.on('error', () => {
      failure ||= new AiError('attention', `${name} could not be started.`);
      finish();
    });
    // Ends the guard, and anything that outlived the program itself. What was written is still read before `close`.
    child.on('exit', () => {
      endGroup('SIGKILL');
      lastWords = setTimeout(() => child.stdio.forEach((stream) => stream?.destroy()), LAST_WORDS_MS);
    });
    child.on('close', finish);
    child.stdio[3].on('error', () => {});
    if (input !== undefined) child.stdin.end(input);

    function finish() {
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(lastWords);
      signal.removeEventListener('abort', onAbort);
      changed?.removeEventListener('abort', onChanged);
      // The program itself never said anything, so these can be the words of the wall.
      if (!isComplete && !total) failure ||= explain?.(complaint) ?? null;
      if (!isComplete && /\b(?:unknown|unexpected|unrecogni[sz]ed) (?:option|argument)/i.test(complaint)) failure ||= new AiError('attention', `This version of ${name} is too old for Counterphase. Update ${name}, then try again here.`);
      if (!isComplete && !total && /\bnot logged in\b/i.test(complaint)) failure ||= new AiError('attention', `${name} is not signed in. Open ${name}, sign in, then try again here.`, { isAccount: true });
      if (failure) reject(failure);
      else resolve(undefined);
    }
  });
  return { done, write };
}

/** What the program says about itself, as text. It gets no question. Empty when it fails. @returns {Promise<string>} */
export function readGuarded({ command, env, cwd, timeoutMs = 15_000 }) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', command, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'ignore', 'pipe'], shell: false });
    let text = '';
    let isWhole = false;
    const endAll = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
      child.stdio.forEach((stream) => stream?.destroy());
    };
    const timer = setTimeout(endAll, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (text.length > MAX_TOLD_CHARS) endAll();
    });
    child.stdio[3].on('error', () => {});
    child.on('error', () => {});
    child.on('exit', (code) => {
      isWhole = code === 0;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(isWhole && text.length <= MAX_TOLD_CHARS ? text : '');
    });
  });
}

/** A tool that should not be there. The AI stays away until the person has looked at it. */
export const unsafe = (name) => new AiError('attention', `${name} started with tools that Counterphase had switched off, so it was stopped. Nothing was done with them.`);
