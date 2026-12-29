/** Starts the recogniser when someone speaks, gives it one piece of sound at a time, and ends it when nobody does. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { CounterphaseError } from '../../errors.mjs';

const PROGRAM = fileURLToPath(new URL('engine-process.mjs', import.meta.url));
const REST_AFTER_MS = 3 * 60_000;
const START_MS = 60_000;
const ANSWER_MS = 60_000;
/** For work that nobody waits for, such as transcribing an episode. */
const LOW_PRIORITY = os.constants.priority.PRIORITY_LOW;
const SANDBOX = '/usr/bin/sandbox-exec';
/** On a Mac the system itself makes sure that this process reaches no network and writes no file. */
const PROFILE = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))';

const failed = () => new CounterphaseError('Your words could not be recognised. Try again.', 'unavailable');

function startProcess(dir) {
  const command = [process.execPath, PROGRAM, dir];
  if (process.platform === 'darwin' && existsSync(SANDBOX)) command.unshift(SANDBOX, '-p', PROFILE);
  return spawn(command[0], command.slice(1), { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', windowsHide: true, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
}

const lowerPriority = (child) => os.setPriority(child.pid, LOW_PRIORITY);

/** @param {{ dir: string, restAfterMs?: number, start?: (dir: string) => import('node:child_process').ChildProcess, lower?: (child: import('node:child_process').ChildProcess) => void }} options   The last three are for tests */
export function createEngine({ dir, restAfterMs = REST_AFTER_MS, start = startProcess, lower = lowerPriority }) {
  /** @type {{ child: import('node:child_process').ChildProcess, ready: Promise<void>, waiting: Map<number, { resolve: (text: string) => void, reject: (err: Error) => void }>, isLow?: boolean } | null} */
  let running = null;
  let seq = 0;
  let queue = Promise.resolve();
  /** Calls that a person waits for, and calls that nobody waits for. */
  let busy = 0;
  let background = 0;
  let rest;

  function wake() {
    clearTimeout(rest);
    if (running) return running;
    const child = start(dir);
    const waiting = new Map();
    const ready = Promise.withResolvers();
    ready.promise.catch(() => {});
    const own = { child, waiting, ready: ready.promise };
    const end = () => {
      clearTimeout(timer);
      if (running === own) running = null;
      ready.reject(failed());
      for (const { reject } of waiting.values()) reject(failed());
      waiting.clear();
    };
    const timer = setTimeout(() => child.kill('SIGKILL'), START_MS);
    child.on('message', (/** @type {any} */ message) => {
      if (message.ready) {
        clearTimeout(timer);
        ready.resolve();
      } else {
        waiting.get(message.id)?.resolve(message.text);
        waiting.delete(message.id);
      }
    });
    child.on('error', end);
    child.on('exit', end);
    running = own;
    return own;
  }

  function restLater() {
    clearTimeout(rest);
    if (busy || background) return;
    rest = setTimeout(() => running?.child.kill(), restAfterMs);
    rest.unref();
  }

  /** Dictation gets a process that was never lowered: a process cannot get its priority back. */
  function stepUp() {
    if (!running?.isLow) return;
    const { child } = running;
    running = null;
    child.kill();
  }

  async function listen(sound, isBackground) {
    const own = wake();
    const { child, ready, waiting } = own;
    if (isBackground && !own.isLow) {
      own.isLow = true;
      try {
        lower(child);
      } catch {
        // It then runs like anything else.
      }
    }
    await ready;
    seq += 1;
    const answer = Promise.withResolvers();
    waiting.set(seq, answer);
    const timer = setTimeout(() => child.kill('SIGKILL'), ANSWER_MS);
    child.send({ id: seq, sound }, (err) => err && answer.reject(failed()));
    try {
      return await answer.promise;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    /** Loads the model while the person starts to speak. */
    warm() {
      stepUp();
      void wake().ready.catch(() => {});
      restLater();
    },
    /** Work in the background does not count: the person never waits behind it for longer than one part. */
    isBusy: () => busy > 0,
    /**
     * @param {Int16Array} sound   16 kHz, one channel
     * @param {{ isBackground?: boolean }} [options]   At low priority. Speaking ends it, so the caller tries again
     * @returns {Promise<string>}
     */
    words(sound, { isBackground = false } = {}) {
      if (isBackground) background += 1;
      else {
        stepUp();
        busy += 1;
      }
      const turn = queue.then(() => listen(sound, isBackground)).finally(() => {
        if (isBackground) background -= 1;
        else busy -= 1;
        restLater();
      });
      queue = turn.then(() => {}, () => {});
      return turn;
    },
    /** Gives the memory back now, when nobody is using it. */
    async release() {
      if (!busy && !background) await this.stop();
    },
    async stop() {
      clearTimeout(rest);
      if (!running) return;
      const { child } = running;
      const ended = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await ended;
    },
  };
}
