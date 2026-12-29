/** The way out of the wall around an AI program, and what happens to the program when the server crashes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { Duplex } from 'node:stream';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';

import { openGateway } from '../server/modules/ai/gateway.mjs';
import { prepare, readGuarded, runGuarded } from '../server/modules/ai/guarded-program.mjs';
import { readServerName } from '../server/modules/ai/server-name.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const onMac = { skip: process.platform !== 'darwin' && 'the wall of macOS; wall-linux.test.mjs has the one of Linux' };
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return /** @type {any} */ (server.address()).port;
}

/** @param {string} work   What the program does, with `say` for its answer */
async function makeProgram(t, work) {
  const home = await fs.realpath(await tempDir(t));
  const runtime = await fs.realpath(process.execPath);
  const file = path.join(home, 'program', 'try.mjs');
  await fs.mkdir(path.dirname(file));
  await fs.mkdir(path.join(home, 'run'));
  await fs.mkdir(path.join(home, '.claude'));
  await fs.writeFile(file, `#!${runtime}\nconst say = (value) => console.log(JSON.stringify(value));\n${work}`, { mode: 0o755 });
  return { cli: { file, runtime }, args: [], folder: path.join(home, 'run'), home, settings: path.join(home, '.claude'), isWithoutKeychain: true, writes: ['pid', 'group'], env: {} };
}

/** The first message of a real encrypted connection. @returns {Promise<Buffer>} */
const helloTo = (servername) => new Promise((resolve) => {
  const wire = new Duplex({ read() {}, write(chunk, _encoding, done) { resolve(Buffer.from(chunk)); done(); } });
  tls.connect({ socket: /** @type {any} */ (wire), ...(servername ? { servername } : {}) }).on('error', () => {});
});

/** Asks the gateway for a connection. @returns {Promise<[number, string]>} its answer, and what came through */
const ask = (url, target, { key = new URL(url).password, send = /** @type {Buffer[]} */ ([]) } = {}) => new Promise((resolve) => {
  const socket = net.connect(Number(new URL(url).port), '127.0.0.1');
  let text = '';
  socket.on('connect', async () => {
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${Buffer.from(`program:${key}`).toString('base64')}\r\n\r\n`);
    for (const part of send) {
      await new Promise((next) => setTimeout(next, 20));
      socket.write(part);
    }
  });
  socket.on('data', (chunk) => { text += chunk; });
  socket.on('error', () => {});
  socket.on('close', () => resolve([Number(text.split(' ')[1]), text.split('\r\n\r\n').slice(1).join('')]));
});

test('the gateway passes connections to the hosts of the provider only, and only for its own program', async (t) => {
  const asked = [];
  const hello = await helloTo('ai.example');
  const port = await listen(t, net.createServer((socket) => { socket.on('error', () => {}); let size = 0; socket.on('data', (data) => { size += data.length; if (size === hello.length) socket.end(`got ${size}`); }); }));
  const gateway = await openGateway(['ai.example'], { connect: (to, host) => { asked.push([host, to]); return net.connect(port, '127.0.0.1'); } });
  t.after(gateway.close);
  assert.deepEqual(await ask(gateway.url, 'ai.example:443', { send: [hello] }), [200, `got ${hello.length}`]);
  assert.deepEqual(await ask(gateway.url, 'ai.example:443', { send: [hello.subarray(0, 3), hello.subarray(3, 90), hello.subarray(90)] }), [200, `got ${hello.length}`], 'in pieces');
  // The right address, and another name or no encryption inside.
  for (const inside of [await helloTo('evil.example'), await helloTo('x.ai.example'), await helloTo(''), Buffer.from('GET / HTTP/1.1\r\nHost: evil.example\r\n\r\n')]) {
    assert.deepEqual(await ask(gateway.url, 'ai.example:443', { send: [inside] }), [200, '']);
  }
  assert.deepEqual(gateway.refused.splice(0), ['evil.example inside ai.example', 'x.ai.example inside ai.example', 'null inside ai.example', 'null inside ai.example']);
  for (const target of ['evil.example:443', 'ai.example:80', 'ai.example.evil.example:443', 'x.ai.example:443', 'evil.example:443@ai.example:443', '127.0.0.1:443', `localhost:${port}`, 'ai.example', 'AI.EXAMPLE.:443']) {
    assert.deepEqual(await ask(gateway.url, target), [403, ''], target);
  }
  assert.deepEqual(await ask(gateway.url, 'ai.example:443', { key: 'guess' }), [407, '']);
  assert.equal((await fetch(`http://127.0.0.1:${gateway.port}/`)).status, 403);
  assert.deepEqual([asked, gateway.refused.length], [[['ai.example', 443], ['ai.example', 443]], 9]);
});

test('a program behind the wall reaches only its gateway and the tools of this question', onMac, async (t) => {
  const seen = [];
  const web = await listen(t, http.createServer((req, res) => { seen.push(['web', req.url]); res.end('x'); }));
  const tools = await listen(t, http.createServer((req, res) => { seen.push(['tools', req.url]); res.end('ok'); }));
  const program = await makeProgram(t, `
    import net from 'node:net'; import dns from 'node:dns/promises'; import http from 'node:http'; import dgram from 'node:dgram'; import fs from 'node:fs';
    const to = (port, host) => new Promise((resolve) => { const s = net.connect({ port, host }); s.setTimeout(4000, () => { s.destroy(); resolve('timeout'); }); s.on('connect', () => { s.destroy(); resolve('connected'); }); s.on('error', (err) => resolve(err.code)); });
    const { port, username, password } = new URL(process.env.HTTPS_PROXY);
    const through = (target) => new Promise((resolve) => { const r = http.request({ port, host: '127.0.0.1', method: 'CONNECT', path: target, headers: { 'Proxy-Authorization': 'Basic ' + btoa(username + ':' + password) } }); r.on('connect', (res, s) => { s.destroy(); resolve(res.statusCode); }); r.on('error', (err) => resolve(err.code)); r.end(); });
    say({
      direct: await to(443, '1.1.1.1'), direct80: await to(80, '1.1.1.1'), six: await to(443, '2606:4700:4700::1111'), own: await to(${web}, '127.0.0.1'),
      names: await dns.lookup('secret.evil.example').then(() => 'found', (err) => err.code),
      resolver: await new Promise((resolve) => { const s = net.connect('/private/var/run/mDNSResponder'); s.on('connect', () => resolve('connected')); s.on('error', (err) => resolve(err.code)); }),
      packet: await new Promise((resolve) => { const s = dgram.createSocket('udp4'); s.on('error', (err) => resolve(err.code)); s.send('secret', 53, '1.1.1.1', (err) => resolve(err?.code || 'sent')); }),
      listen: await new Promise((resolve) => net.createServer().on('error', (err) => resolve(err.code)).listen(0, () => resolve('listens'))),
      killed: (() => { try { process.kill(${process.pid}, 0); return 'can signal'; } catch (err) { return err.code; } })(),
      elsewhere: await through('evil.example:443'), tools: await fetch('http://127.0.0.1:${tools}/tool').then((res) => res.text()),
    });
    process.exit();`);
  const { cleanUp, refused, ...ready } = await prepare({ ...program, hosts: ['ai.example'], localPorts: [tools] });
  t.after(cleanUp);
  let tried;
  await runGuarded({ name: 'A program', ...ready, input: '', signal: new AbortController().signal, timeoutMs: 20_000, onEvent: (event) => { tried = event; } }).done;
  const { names, ...rest } = tried;
  assert.deepEqual(rest, { direct: 'EPERM', direct80: 'EPERM', six: 'EPERM', own: 'EPERM', resolver: 'EPERM', packet: 'EPERM', listen: 'EPERM', killed: 'EPERM', elsewhere: 403, tools: 'ok' });
  assert.notEqual(names, 'found');
  assert.deepEqual([refused, seen], [['evil.example:443'], [['tools', '/tool']]]);
});

test('a question ends with the server, also when the server is killed and the program does not want to stop', onMac, async (t) => {
  for (const isStubborn of [false, true]) {
    const program = await makeProgram(t, `
      import fs from 'node:fs';
      ${isStubborn ? "process.on('SIGTERM', () => {}); process.on('SIGHUP', () => {});" : ''}
      process.stdout.on('error', () => {});
      fs.writeFileSync(process.env.HOME + '/.claude/pid', String(process.pid));
      say({ started: true });
      setInterval(() => {}, 1000);`);
    const module = pathToFileURL(path.resolve(import.meta.dirname, '../server/modules/ai/guarded-program.mjs')).href;
    // A server of its own, that is killed without a chance to tidy up.
    const server = spawn(process.execPath, ['--input-type=module', '-e', `
      const { prepare, runGuarded } = await import(${JSON.stringify(module)});
      const ready = await prepare({ ...${JSON.stringify(program)}, hosts: ['ai.example'] });
      runGuarded({ name: 'A program', ...ready, input: '', signal: new AbortController().signal, timeoutMs: 60000, onEvent: () => console.log('started') });`], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => server.kill('SIGKILL'));
    await new Promise((resolve) => server.stdout.once('data', resolve));
    const pid = Number(await fs.readFile(path.join(program.home, '.claude', 'pid'), 'utf8'));
    t.after(() => { if (isAlive(pid)) process.kill(pid, 'SIGKILL'); });
    assert.ok(isAlive(pid));
    server.kill('SIGKILL');
    const at = performance.now();
    while (isAlive(pid) && performance.now() - at < 8000) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(!isAlive(pid), 'the program ended');
    t.diagnostic(`${isStubborn ? 'a stubborn' : 'an ordinary'} program ended ${Math.round(performance.now() - at)} ms after the server`);
  }
});

test('a finished question leaves no guard and no files behind', onMac, async (t) => {
  const program = await makeProgram(t, "import fs from 'node:fs'; fs.writeFileSync(process.env.HOME + '/.claude/group', String(process.ppid)); say({ done: true });");
  const old = path.join(program.folder, 'temp-old');
  await fs.mkdir(old);
  await fs.utimes(old, new Date(0), new Date(0));
  const { cleanUp, ...ready } = await prepare(program);
  const seen = [];
  const at = performance.now();
  await runGuarded({ name: 'A program', ...ready, input: '', signal: new AbortController().signal, timeoutMs: 10_000, onEvent: (event) => { seen.push(event); } }).done;
  assert.ok(performance.now() - at < 5000);
  await cleanUp();
  assert.deepEqual([seen, await fs.readdir(program.folder)], [[{ done: true }], ['empty']]);
});

test('the name inside an encrypted connection is read whole, or not at all', async () => {
  const hello = await helloTo('ai.example');
  assert.equal(readServerName(hello), 'ai.example');
  for (const size of [0, 1, 4, 5, 60, hello.length - 1]) assert.equal(readServerName(hello.subarray(0, size)), undefined, String(size));
  // The same message over two records.
  const body = hello.subarray(5);
  const record = (part) => Buffer.concat([hello.subarray(0, 3), Buffer.from([part.length >> 8, part.length & 255]), part]);
  assert.equal(readServerName(Buffer.concat([record(body.subarray(0, 70)), record(body.subarray(70))])), 'ai.example');
  // Damaged in any one place it is never another allowed name, and it never throws.
  for (let at = 0; at < hello.length; at += 1) {
    const damaged = Buffer.from(hello);
    damaged[at] ^= 255;
    assert.doesNotThrow(() => readServerName(damaged));
  }
  assert.equal(readServerName(Buffer.alloc(40_000, 22)), null);
});

test('a program can renew its sign-in, and can change nothing that would start later outside the wall', onMac, async (t) => {
  const program = await makeProgram(t, `
    import fs from 'node:fs'; import path from 'node:path';
    const home = process.env.HOME;
    const can = (work) => { try { work(); return 'yes'; } catch (err) { return err.code; } };
    const write = (name) => can(() => fs.writeFileSync(path.join(home, name), 'changed'));
    say({
      signIn: write('.claude/sign-in.json'), settings: write('.claude/settings.json'), hook: write('.claude/hooks/x.sh'),
      made: can(() => fs.mkdirSync(home + '/.claude/skills')), unknown: write('.claude/daemon.json'), script: write('.claude/shell-snapshots/one.sh'), servers: write('.claude.json.tmp'), serversNow: write('.claude.json'),
      over: can(() => fs.renameSync(home + '/.claude/sign-in.json', home + '/.claude/settings.json')), away: can(() => fs.renameSync(home + '/.claude', home + '/elsewhere')),
      beside: write('.claude-other/settings.json'), preferences: write('Library/Preferences/x.plist'),
    });`);
  for (const name of ['.claude/hooks', '.claude/shell-snapshots', '.claude-other', 'Library/Preferences']) await fs.mkdir(path.join(program.home, name), { recursive: true });
  await fs.writeFile(path.join(program.settings, 'settings.json'), 'mine');
  await fs.writeFile(path.join(program.home, '.claude.json'), 'mine');
  const { cleanUp, ...ready } = await prepare({ ...program, writes: ['sign-in'] });
  t.after(cleanUp);
  let tried;
  await runGuarded({ name: 'A program', ...ready, input: '', signal: new AbortController().signal, timeoutMs: 20_000, onEvent: (event) => { tried = event; } }).done;
  const { signIn, ...rest } = tried;
  assert.equal(signIn, 'yes');
  assert.deepEqual(Object.entries(rest).filter(([, answer]) => answer !== 'EPERM'), []);
  assert.deepEqual([await fs.readFile(path.join(program.settings, 'settings.json'), 'utf8'), await fs.readFile(path.join(program.home, '.claude.json'), 'utf8')], ['mine', 'mine']);
});

test('a helper in a group of its own can not hold up the answer or the doors', onMac, async (t) => {
  const program = await makeProgram(t, `
    import { spawn } from 'node:child_process';
    if (process.argv[2] === 'helper') { setTimeout(() => {}, 15000); } else {
      const helper = spawn(process.execPath, [process.argv[1], 'helper'], { detached: true, stdio: 'inherit' });
      helper.unref();
      say({ helper: helper.pid });
      ${'if (process.env.STAYS) setInterval(() => {}, 1000);'}
    }`);
  for (const isStopped of [false, true]) {
    const { cleanUp, ...ready } = await prepare({ ...program, hosts: ['ai.example'], env: isStopped ? { STAYS: '1' } : {} });
    const stop = new AbortController();
    let helper = 0;
    const at = performance.now();
    const { done } = runGuarded({ name: 'A program', ...ready, input: '', signal: stop.signal, timeoutMs: 12_000, onEvent: (event) => { helper = event.helper; if (isStopped) stop.abort(); } });
    await done.catch((err) => { if (!isStopped) throw err; });
    const took = performance.now() - at;
    await cleanUp();
    assert.ok(helper);
    if (isAlive(helper)) process.kill(helper, 'SIGKILL');
    assert.ok(took < 6000, `settled after ${Math.round(took)} ms`);
    await assert.rejects(fetch(`http://127.0.0.1:${new URL(ready.env.HTTPS_PROXY).port}/`), 'the door is closed');
  }
});

test('what a program says about itself comes whole or not at all, and never late', onMac, async (t) => {
  const program = await makeProgram(t, `
    if (process.env.KIND === 'good') console.log('all of it');
    if (process.env.KIND === 'bad') { console.log('a part'); process.exitCode = 1; }
    if (process.env.KIND === 'slow') setInterval(() => {}, 1000);`);
  const read = async (KIND) => {
    const { cleanUp, ...ready } = await prepare({ ...program, env: { KIND } });
    try { return await readGuarded({ ...ready, timeoutMs: KIND === 'slow' ? 800 : 15_000 }); } finally { await cleanUp(); }
  };
  assert.deepEqual([await read('good'), await read('bad'), await read('slow')], ['all of it\n', '', '']);
});

test('a start that fails leaves no files behind', onMac, async (t) => {
  const program = await makeProgram(t, '');
  await assert.rejects(prepare({ ...program, files: { 'no/such/place': 'x' }, args: [] }));
  assert.deepEqual(await fs.readdir(program.folder), ['empty']);
});
