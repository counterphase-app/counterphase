import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const IDLE_AFTER_MS = 30_000;
let last = { at: -Infinity, idle: false };
let checking;
let lastUse = -Infinity;

export function markBrowserActive() {
  lastUse = Date.now();
}

/** Optional work waits for a positive local idle reading. Unavailable readings keep it deferred. */
export function isMachineIdle() {
  if (process.platform !== 'darwin' || Date.now() - lastUse < IDLE_AFTER_MS) return false;
  if (Date.now() - last.at < 3000) return last.idle;
  checking ||= run('/usr/sbin/ioreg', ['-r', '-c', 'IOHIDSystem', '-d', '1'], { timeout: 1000 })
    .then(({ stdout }) => Number(/"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout)?.[1]) / 1e6 >= IDLE_AFTER_MS, () => false)
    .then(idle => {
      last = { at: Date.now(), idle };
      return idle;
    }).finally(() => { checking = null; });
  return checking;
}
