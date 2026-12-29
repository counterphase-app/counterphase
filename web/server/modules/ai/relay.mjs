/**
 * The first program behind the wall on Linux, see wall-linux.mjs. There is no network there. So it listens on the few ports that the AI program may use and
 * carries each connection through a socket in the temp folder to the server outside. Then it starts the AI program and ends with it.
 *
 * It decides nothing: what may pass is for the server. It holds nothing either that the AI program does not have itself.
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';

/** Two ends of one connection. Each side can finish on its own, as on a direct one. @param {net.Socket} one @param {net.Socket} other */
export function join(one, other) {
  for (const [from, to] of [[one, other], [other, one]]) {
    from.pipe(to);
    from.on('error', () => to.destroy());
    from.on('close', () => { if (!from.readableEnded) to.destroy(); });
  }
}

/** The name of the socket for a port, in the temp folder. */
export const doorName = (port) => `door-${port}`;

if (import.meta.main) {
  const [ports, work, program, ...args] = process.argv.slice(2);
  // The whole group is asked to end. This one waits for the AI program, which may be renewing the sign-in.
  process.on('SIGTERM', () => {});
  await Promise.all(ports.split(',').filter(Boolean).map((port) => new Promise((resolve, reject) => {
    const server = net.createServer({ allowHalfOpen: true }, (inside) => join(inside, net.connect({ path: doorName(port), allowHalfOpen: true })));
    server.on('error', reject);
    server.listen(Number(port), '127.0.0.1', () => resolve(undefined));
  })));
  const child = spawn(program, args, { cwd: work, stdio: 'inherit' });
  child.on('error', () => process.exit(127));
  child.on('exit', (code, signal) => process.exit(code ?? 128 + os.constants.signals[signal]));
}
