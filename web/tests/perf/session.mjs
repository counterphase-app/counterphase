/** Starts the measured server in its own process, and talks with it. */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** @param {string} folder @param {{ port?: number, env?: object }} [options] */
export async function startProfile(folder, { port = 0, execArgv = ['--expose-gc'] } = {}) {
  const child = fork(fileURLToPath(new URL('profile-server.mjs', import.meta.url)), [folder, String(port)], { execArgv, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const waiting = new Map();
  let seq = 0;
  const ready = Promise.withResolvers();
  child.on('message', ({ ready: about, id, value, error }) => {
    if (about) return ready.resolve(about);
    const one = waiting.get(id);
    waiting.delete(id);
    return error ? one.reject(new Error(error)) : one.resolve(value);
  });
  child.on('exit', (code) => ready.reject(new Error(`The server ended with ${code}`)));
  const about = await ready.promise;
  const ask = (name, value) => new Promise((resolve, reject) => {
    seq += 1;
    waiting.set(seq, { resolve, reject });
    child.send({ id: seq, name, value });
  });
  const call = async (path, body, headers = {}) => {
    const at = performance.now();
    const answer = await fetch(`${about.origin}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: about.origin, 'X-Counterphase-Token': about.token, 'X-Counterphase-Item-Bodies': 'omitted', 'X-Counterphase-Protocol': '2', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await answer.text();
    return { status: answer.status, ms: Math.round(performance.now() - at), bytes: text.length, body: text.startsWith('{') ? JSON.parse(text) : text };
  };
  return { ...about, ask, call, stop: () => new Promise((resolve) => { child.once('exit', resolve); child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 20_000).unref(); }) };
}
export const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
