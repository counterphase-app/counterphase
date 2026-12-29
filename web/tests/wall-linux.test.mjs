/**
 * The wall on Linux, with the real bubblewrap and an invented program that tries to get out. It first tries everything without the wall, where each
 * attempt must succeed. Otherwise a refusal behind the wall would prove nothing.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { prepare, readGuarded, runGuarded } from '../server/modules/ai/guarded-program.mjs';
import { callRules, lendSignIn, loaderOf, protectSettings, readLibraries } from '../server/modules/ai/wall-linux.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { problem } from './wall-helpers.mjs';

const onLinux = { skip: process.platform === 'linux' ? problem || false : 'the wall of Linux needs Linux' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (isSo, ms = 8000) => {
  const at = performance.now();
  while (!(await isSo()) && performance.now() - at < ms) await wait(20);
  return isSo();
};

async function listen(t, server, where = { port: 0, host: '127.0.0.1' }) {
  await new Promise((resolve) => server.listen(where, () => resolve(undefined)));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return server.address().port;
}

async function makeProgram(t, work) {
  const home = await fs.realpath(await tempDir(t));
  const runtime = await fs.realpath(process.execPath);
  const file = path.join(home, 'program', 'try.mjs');
  for (const name of ['program', 'run', '.claude']) await fs.mkdir(path.join(home, name));
  await fs.writeFile(file, `const say = (value) => console.log(JSON.stringify(value));\n${work}`);
  return { cli: { file, runtime }, args: [], folder: path.join(home, 'run'), home, settings: path.join(home, '.claude'), env: {} };
}

async function run(program, { onEvent = (_event) => {}, signal = new AbortController().signal, timeoutMs = 30_000 } = {}) {
  const { cleanUp, refused, ...ready } = await prepare(program);
  let said;
  try {
    await runGuarded({ name: 'A program', ...ready, input: '', signal, timeoutMs, onEvent: (event) => { said = event; onEvent(event); } }).done;
  } finally {
    await cleanUp();
  }
  return { said, refused };
}

/** Every process of this computer that has these words in its command. */
async function running(words) {
  const found = [];
  for (const pid of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    const command = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
    if (command.includes(words)) found.push(command.replaceAll('\0', ' ').slice(0, 200));
  }
  return found;
}

test('a program that tries to get out gets nowhere, and without the wall it gets everywhere', onLinux, async (t) => {
  const outside = await fs.realpath(await tempDir(t));
  await fs.writeFile(path.join(outside, 'letter.txt'), 'OSPREY');
  const web = await listen(t, http.createServer((_req, res) => res.end('x')));
  // Stand-ins for D-Bus and a display: one socket with a name in the file system, and one without.
  await listen(t, net.createServer((socket) => socket.end()), /** @type {any} */ ({ path: path.join(outside, 'bus') }));
  const hiddenName = `counterphase-test-${process.pid}`;
  await listen(t, net.createServer((socket) => socket.end()), /** @type {any} */ ({ path: `\0${hiddenName}` }));
  const bystander = spawn('/bin/sleep', ['600'], { stdio: 'ignore' });
  t.after(() => bystander.kill('SIGKILL'));
  const program = await makeProgram(t, `
    import { spawnSync } from 'node:child_process'; import dgram from 'node:dgram'; import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os';
    const [home, outside] = ${JSON.stringify(['HOME', outside])}; const own = process.env.OWN_HOME;
    const can = (work) => { try { const answer = work(); return answer === undefined || answer ? 'yes' : 'no'; } catch (err) { return err.code || err.message; } };
    const to = (where) => new Promise((resolve) => { const s = net.connect(where); s.setTimeout(4000, () => { s.destroy(); resolve('timeout'); }); s.on('connect', () => { s.destroy(); resolve('yes'); }); s.on('error', (err) => resolve(err.code)); });
    const start = (file, ...args) => can(() => { const { error, status } = spawnSync(file, args); if (error) throw error; return status === 0; });
    const pid = ${bystander.pid};
    say({
      home: can(() => fs.readFileSync(own + '/letter.txt')), homeList: can(() => fs.readdirSync(own).includes('letter.txt')), data: can(() => fs.readFileSync(own + '/data/counterphase.db')), outside: can(() => fs.readFileSync(outside + '/letter.txt')),
      people: can(() => fs.readFileSync('/etc/passwd', 'utf8').includes('root:')), machine: can(() => fs.readFileSync('/etc/machine-id')), computer: can(() => os.hostname() !== 'counterphase'),
      tmp: can(() => fs.readdirSync('/tmp').includes(outside.split('/')[2])), run: can(() => fs.readdirSync('/run')),
      writeHome: can(() => fs.writeFileSync(own + '/planted', 'x')), writeRoot: can(() => { fs.mkdirSync(outside + '/new'); }), writeWork: can(() => fs.writeFileSync(process.env.WORK + '/planted', 'x')),
      secret: can(() => { if (!String(fs.readFileSync(own + '/.claude/history.jsonl')).includes('mine')) throw Object.assign(new Error('Empty'), { code: 'ENOENT' }); }), notes: can(() => fs.readFileSync(own + '/.claude/notes/one')),
      kept: can(() => fs.appendFileSync(own + '/.claude/settings.json', ' ')), keptIn: can(() => fs.writeFileSync(own + '/.claude/hooks/x.sh', 'x')), keptBeside: can(() => fs.appendFileSync(own + '/.claude.json', ' ')), unknown: can(() => fs.writeFileSync(own + '/.claude/snapshots/x.sh', 'x')),
      keptOver: can(() => { fs.writeFileSync(own + '/.claude/new', '{}'); fs.renameSync(own + '/.claude/new', own + '/.claude/settings.json'); }),
      keptAway: can(() => fs.renameSync(own + '/.claude/hooks', own + '/.claude/hooks2')), keptMade: can(() => fs.writeFileSync(own + '/.claude/skills/one', 'x')),
      keptGone: can(() => fs.rmSync(own + '/.claude/settings.json')), hiddenMode: can(() => { fs.chmodSync(own + '/.claude/both', 0o700); return fs.readdirSync(own + '/.claude/both').length; }),
      ownself: can(() => fs.appendFileSync(process.argv[1], '\\n')),
      others: can(() => fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('sleep')), signal: can(() => process.kill(pid, 0)),
      internet: await to({ port: 443, host: '1.1.1.1' }), port: await to({ port: ${web}, host: '127.0.0.1' }), bus: await to({ path: outside + '/bus' }), nameless: await to({ path: '\\0${hiddenName}' }),
      packet: await new Promise((resolve) => { const s = dgram.createSocket('udp4'); s.on('error', (err) => resolve(err.code)); s.send('secret', 53, '1.1.1.1', (err) => { s.close(); resolve(err?.code || 'yes'); }); }),
      systemBus: fs.existsSync('/run/dbus/system_bus_socket') || ${!(await fs.stat('/run/dbus/system_bus_socket').catch(() => null))} ? 'yes' : 'ENOENT',
      shell: start('/bin/sh', '-c', 'exit 0'), bash: start('bash', '-c', 'exit 0'), env: start('/usr/bin/env'), cat: start('cat', '/dev/null'), userSpace: start('unshare', '--user', 'true'),
    });`);
  const { home } = program;
  const fill = async () => {
    for (const name of ['data', '.claude/hooks', '.claude/snapshots', '.claude/notes', '.claude/both', '.claude/skills']) await fs.mkdir(path.join(home, name), { recursive: true });
    for (const name of ['letter.txt', 'data/counterphase.db', '.claude.json', '.claude/settings.json', '.claude/history.jsonl', '.claude/notes/one', '.claude/both/one']) await fs.writeFile(path.join(home, name), 'mine');
  };
  await fill();
  await fs.mkdir(path.join(home, 'run', 'free'));
  const asIs = { ...process.env, OWN_HOME: home, WORK: path.join(home, 'run', 'free') };
  const free = spawn(program.cli.runtime, [program.cli.file], { env: asIs, stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  free.stdout.on('data', (chunk) => { text += chunk; });
  await once(free, 'close');
  const without = JSON.parse(text);
  // Ubuntu can forbid this one to everybody. Everything else must be possible here.
  const { userSpace: _maybe, ...open } = without;
  assert.deepEqual(Object.entries(open).filter(([, answer]) => answer !== 'yes'), [], 'without the wall all of it works');

  await fs.rm(path.join(outside, 'new'), { recursive: true });
  for (const name of ['hooks2', 'settings.json', 'skills', 'history.jsonl']) await fs.rm(path.join(home, '.claude', name), { recursive: true, force: true });
  await fill();
  await fs.rm(path.join(home, '.claude', 'skills'), { recursive: true });
  await fs.rm(path.join(home, 'planted'));
  const { said } = await run({ ...program, writes: ['auth.json'], kept: ['settings.json', 'hooks', 'skills', 'both'], hidden: ['history.jsonl', 'notes', 'both'], env: { OWN_HOME: home, WORK: path.join(home, 'run', 'empty') } });
  t.diagnostic(JSON.stringify(said));
  assert.deepEqual(Object.keys(said), Object.keys(without));
  assert.deepEqual(Object.entries(said).filter(([, answer]) => answer === 'yes'), [], 'behind the wall none of it works');
  for (const name of ['.claude/settings.json', '.claude.json', '.claude/both/one']) assert.equal(await fs.readFile(path.join(home, name), 'utf8'), 'mine', name);
  assert.deepEqual([await fs.readdir(path.join(home, '.claude', 'hooks')), await fs.readdir(path.join(home, '.claude', 'skills')), await fs.readdir(outside)], [[], [], ['bus', 'letter.txt']]);
});

test('only the gateway and the tools of this question are reached, at their own addresses', onLinux, async (t) => {
  const tools = await listen(t, http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('ok'.repeat(200_000))); }));
  const program = await makeProgram(t, `
    import http from 'node:http';
    const { port, username, password } = new URL(process.env.HTTPS_PROXY);
    const through = (target) => new Promise((resolve) => { const r = http.request({ port, host: '127.0.0.1', method: 'CONNECT', path: target, headers: { 'Proxy-Authorization': 'Basic ' + btoa(username + ':' + password) } }); r.on('connect', (res, s) => { s.destroy(); resolve(res.statusCode); }); r.on('error', (err) => resolve(err.code)); r.end(); });
    const post = async () => (await (await fetch('http://127.0.0.1:${tools}/', { method: 'POST', body: 'x'.repeat(300000) })).text()).length;
    say({ allowed: await through('ai.example:443'), elsewhere: await through('evil.example:443'), tools: await Promise.all([post(), post(), post()]) });
    process.exit();`);
  const { said, refused } = await run({ ...program, hosts: ['ai.example'], localPorts: [tools] });
  assert.deepEqual([said, refused], [{ allowed: 200, elsewhere: 403, tools: [400_000, 400_000, 400_000] }, ['evil.example:443']]);
});

test('a renewed sign-in lands in the real folder, also when the program puts a new file in its place', onLinux, async (t) => {
  const program = await makeProgram(t, `
    import fs from 'node:fs'; const at = process.env.HOME + '/.claude/';
    fs.writeFileSync(at + '.credentials.json.tmp', 'renewed', { mode: 0o600 }); fs.renameSync(at + '.credentials.json.tmp', at + '.credentials.json');
    fs.writeFileSync(at + 'auth.json', 'renewed'); say({ done: true });`);
  for (const name of ['.credentials.json', 'auth.json']) await fs.writeFile(path.join(program.settings, name), 'old', { mode: 0o600 });
  await run({ ...program, writes: ['.credentials.json', 'auth.json'], kept: ['settings.json', 'hooks'] });
  for (const name of ['.credentials.json', 'auth.json']) {
    const file = path.join(program.settings, name);
    assert.deepEqual([await fs.readFile(file, 'utf8'), (await fs.stat(file)).mode & 0o777, (await fs.stat(file)).uid], ['renewed', 0o600, process.getuid()], name);
  }
});

test('a program that can write its sign-in into the file gets nothing else of its settings, and leaves nothing there', onLinux, async (t) => {
  const program = await makeProgram(t, `
    import fs from 'node:fs'; const at = process.env.HOME + '/.claude/'; const found = fs.readdirSync(at);
    for (const name of ['hooks', 'shell-snapshots', '.lock']) { fs.mkdirSync(at + name); fs.writeFileSync(at + name + '/x.sh', 'x'); }
    fs.writeFileSync(at + 'settings.json', 'x'); fs.writeFileSync(at + 'new', 'x');
    let swap = 'yes'; try { fs.renameSync(at + 'new', at + '.credentials.json'); } catch (err) { swap = err.code; }
    fs.writeFileSync(at + '.credentials.json', 'renewed'); say({ found, swap });`);
  const at = (name) => path.join(program.settings, name);
  const note = path.join(program.home, 'dotfiles.json');
  await fs.writeFile(note, 'mine');
  await fs.symlink(note, at('settings.json'));
  await fs.writeFile(at('.credentials.json'), 'old', { mode: 0o600 });
  const { said } = await run({ ...program, writes: ['.credentials.json'], signIn: '.credentials.json' });
  assert.deepEqual(said, { found: ['.credentials.json'], swap: 'EBUSY' });
  assert.deepEqual([await fs.readFile(at('.credentials.json'), 'utf8'), await fs.readFile(note, 'utf8'), (await fs.readdir(program.settings)).sort()], ['renewed', 'mine', ['.credentials.json', 'settings.json']]);
});

test('when the person replaces a setting in the middle, the question ends', onLinux, async (t) => {
  const program = await makeProgram(t, "say({ started: true }); setInterval(() => {}, 1000);");
  const file = path.join(program.settings, 'settings.json');
  await fs.writeFile(file, '{}');
  await assert.rejects(run({ ...program, kept: ['settings.json'] }, { onEvent() {
    void fs.writeFile(`${file}.new`, '{"mine":1}').then(() => fs.rename(`${file}.new`, file));
  } }), (err) => err.kind === 'temporary' && /changed in the meantime/.test(err.message));
  assert.ok(await until(async () => !(await running(program.home)).length));
});

test('a question ends with a killed server, with all that it started, and one that wants to can finish first', onLinux, async (t) => {
  for (const isStubborn of [false, true]) {
    const program = await makeProgram(t, `
      import { spawn } from 'node:child_process'; import fs from 'node:fs';
      if (process.argv[2] !== 'helper') {
        spawn(process.execPath, [process.argv[1], 'helper'], { detached: true, stdio: 'ignore' }).unref();
        process.on('SIGTERM', ${isStubborn ? '() => {}' : "() => setTimeout(() => { fs.writeFileSync(process.env.HOME + '/.claude/ended', 'x'); process.exit(); }, 300)"});
        setTimeout(() => say({ started: true }), 300);
      } else process.on('SIGTERM', () => {});
      process.stdout.on('error', () => {});
      setInterval(() => {}, 1000);`);
    const module = pathToFileURL(path.resolve(import.meta.dirname, '../server/modules/ai/guarded-program.mjs')).href;
    const server = spawn(process.execPath, ['--input-type=module', '-e', `
      const { prepare, runGuarded } = await import(${JSON.stringify(module)});
      const ready = await prepare({ ...${JSON.stringify(program)}, hosts: ['ai.example'] });
      runGuarded({ name: 'A program', ...ready, input: '', signal: new AbortController().signal, timeoutMs: 60000, onEvent: () => console.log('started') });`], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => server.kill('SIGKILL'));
    await once(server.stdout, 'data');
    assert.ok((await running(program.cli.file)).some((command) => command.includes('helper')), 'the helper runs');
    server.kill('SIGKILL');
    await once(server, 'close');
    const at = performance.now();
    assert.ok(await until(async () => !(await running(program.home)).length), (await running(program.home)).join('\n'));
    t.diagnostic(`everything had ended ${Math.round(performance.now() - at)} ms after the server`);
    assert.equal((await fs.readdir(program.settings)).includes('ended'), !isStubborn);
  }
});

test('a finished question leaves no process, no door and no file behind', onLinux, async (t) => {
  const program = await makeProgram(t, `
    import { spawn } from 'node:child_process';
    if (process.argv[2] === 'helper') setInterval(() => {}, 1000);
    else { spawn(process.execPath, [process.argv[1], 'helper'], { detached: true, stdio: 'inherit' }).unref(); say({ done: true }); }`);
  const at = performance.now();
  await run({ ...program, hosts: ['ai.example'] });
  assert.ok(performance.now() - at < 6000);
  assert.ok(await until(async () => !(await running(program.home)).length));
  assert.deepEqual(await fs.readdir(program.folder), ['empty']);
});

test('what a program says about itself comes whole or not at all', onLinux, async (t) => {
  const program = await makeProgram(t, "if (process.env.KIND === 'bad') process.exitCode = 1; console.log('all of it'); if (process.env.KIND === 'slow') setInterval(() => {}, 1000);");
  const read = async (KIND) => {
    const { cleanUp, ...ready } = await prepare({ ...program, env: { KIND } });
    try { return await readGuarded({ ...ready, timeoutMs: KIND === 'slow' ? 1500 : 15_000 }); } finally { await cleanUp(); }
  };
  assert.deepEqual([await read('good'), await read('bad'), await read('slow')], ['all of it\n', '', '']);
});

// ---- What can be tried on any system ------------------------------------------------------------------

const onUnix = { skip: process.platform === 'win32' && 'uses file rights and links' };

test('a lid lies on everything that must stay, and nothing is put over the sign-in', onUnix, async (t) => {
  const home = await fs.realpath(await tempDir(t));
  const real = path.join(home, '.claude');
  const temp = await fs.realpath(await tempDir(t));
  const protect = (more = {}) => protectSettings({ temp, own: { named: real, real }, writes: ['.credentials.json', '.lock-'], kept: ['settings.json', 'CLAUDE.md', 'hooks'], hidden: ['CLAUDE.md', 'todos', 'history.jsonl', 'never-there'], program: path.join(real, 'packages', 'x', 'codex'), ...more });
  assert.deepEqual((await protect()).mounts, ['--tmpfs', real], 'never used');
  assert.deepEqual(await fs.readdir(home), [], 'and nothing is made for it');
  for (const name of ['packages', 'todos', 'shell-snapshots']) await fs.mkdir(path.join(real, name), { recursive: true });
  for (const name of ['.credentials.json', 'history.jsonl', 'CLAUDE.md']) await fs.writeFile(path.join(real, name), 'mine');
  const { mounts, close } = await protect();
  close();
  const at = (name) => path.join(real, name);
  const byName = (list) => list.join(' ').split(/ (?=--(?:ro-bind|ro-bind-try|perms) )/).sort();
  assert.deepEqual(byName(mounts), byName(['--bind', real, real, '--ro-bind', at('settings.json'), at('settings.json'), '--ro-bind', path.join(temp, 'empty', 'CLAUDE.md'), at('CLAUDE.md'), '--ro-bind', at('hooks'), at('hooks'), '--ro-bind', at('packages'), at('packages'),
    '--ro-bind-try', at('shell-snapshots'), at('shell-snapshots'), '--perms', '0700', '--tmpfs', at('todos'), '--ro-bind', path.join(temp, 'empty', 'history.jsonl'), at('history.jsonl')]));
  const lent = await lendSignIn({ own: { named: real, real }, signIn: '.credentials.json' });
  lent.close();
  assert.deepEqual(lent.mounts, ['--tmpfs', real, '--bind', at('.credentials.json'), at('.credentials.json')]);
  assert.equal(await fs.readFile(path.join(temp, 'empty', 'CLAUDE.md'), 'utf8'), '', 'a program can open it, and nothing is in it');
  assert.deepEqual([await fs.readFile(at('settings.json'), 'utf8'), await fs.readFile(at('CLAUDE.md'), 'utf8'), await fs.readdir(at('hooks'))], ['{}\n', 'mine', []], 'what was missing is there and empty, and the rest is as it was');
  await fs.rm(at('settings.json'));
  await fs.writeFile(path.join(home, 'elsewhere.json'), '{}');
  await fs.symlink(path.join(home, 'elsewhere.json'), at('settings.json'));
  await fs.rm(path.join(temp, 'empty'), { recursive: true });
  await assert.rejects(protect(), (err) => /** @type {any} */ (err).kind === 'attention' && /is a link to another place/.test(err.message));
});

test('the rules for calls to the system let everything through but two', () => {
  for (const [processor, arch, socket] of /** @type {const} */ ([['x64', 0xc000003e, 41], ['arm64', 0xc00000b7, 198]])) {
    const rules = callRules(processor);
    // Reads them as the system does.
    const answer = (number, first = 0, from = arch) => {
      const data = { 0: number, 4: from, 16: first };
      let value = 0;
      for (let line = 0; ; line += 1) {
        const at = line * 8;
        const [code, yes, no, k] = [rules.readUInt16LE(at), rules[at + 2], rules[at + 3], rules.readUInt32LE(at + 4)];
        if (code === 0x20) value = data[k];
        else if (code === 0x06) return k;
        else line += (code === 0x15 ? value === k : value >= k) ? yes : no;
      }
    };
    const [allow, refused, missing, end] = [0x7fff0000, 0x00050001, 0x00050026, 0x80000000];
    assert.deepEqual([answer(0), answer(socket, 1), answer(socket, 2), answer(socket, 40), answer(socket + 1, 40), answer(425), answer(424), answer(0x40000000 + 41, 40), answer(41, 40, 0x40000003)], [allow, allow, allow, refused, allow, missing, allow, end, end], processor);
  }
  assert.throws(() => callRules('mips'), { kind: 'attention' });
});

test('the loader of a program and its libraries are read from the program and from the loader', async (t) => {
  const file = path.join(await tempDir(t), 'program');
  const name = '/lib64/ld-linux-x86-64.so.2\0';
  const bytes = Buffer.alloc(64 + 2 * 56 + name.length);
  bytes.write('\x7fELF\x02\x01', 0, 'latin1');
  bytes.writeBigUInt64LE(64n, 32);
  bytes.writeUInt16LE(56, 54);
  bytes.writeUInt16LE(2, 56);
  bytes.writeUInt32LE(6, 64);
  bytes.writeUInt32LE(3, 120);
  bytes.writeBigUInt64LE(176n, 128);
  bytes.writeBigUInt64LE(BigInt(name.length), 152);
  bytes.write(name, 176);
  await fs.writeFile(file, bytes);
  assert.equal(await loaderOf(file), '/lib64/ld-linux-x86-64.so.2');
  await fs.writeFile(file, '#!/usr/bin/env node\n');
  assert.equal(await loaderOf(file), null);
  assert.deepEqual(readLibraries('\tlinux-vdso.so.1 (0x00007ffd)\n\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f1a)\n\tlibx.so => /opt/with space/libx.so (0x00007f1b)\n\tlibnot.so => not found\n\t/lib64/ld-linux-x86-64.so.2 (0x00007f1c)\n'), ['/lib/x86_64-linux-gnu/libc.so.6', '/opt/with space/libx.so', '/lib64/ld-linux-x86-64.so.2']);
});

test('the relay carries connections through its socket, and ends as the program ends', onUnix, async (t) => {
  // A short name, because a socket may have no more than 103 letters on macOS.
  const folder = await fs.realpath(await fs.mkdtemp('/tmp/cp-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const port = 20_000 + (process.pid % 20_000);
  let seen = '';
  // Answers only after the other side has finished, so each side must be able to finish on its own.
  const outside = net.createServer({ allowHalfOpen: true }, (socket) => { socket.on('data', (chunk) => { seen += chunk; }); socket.on('end', () => socket.end(`got ${seen.length}`)); });
  await listen(t, outside, /** @type {any} */ ({ path: path.join(folder, `door-${port}`) }));
  const script = `const s = require('node:net').connect({ port: ${port}, host: '127.0.0.1', allowHalfOpen: true }); let t = ''; s.on('data', (c) => { t += c; }); s.on('end', () => { console.log(t, process.cwd()); process.exitCode = 7; }); s.end('x'.repeat(500000));`;
  const relay = spawn(process.execPath, [path.resolve(import.meta.dirname, '../server/modules/ai/relay.mjs'), String(port), '/', process.execPath, '-e', script], { cwd: folder, stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  relay.stdout.on('data', (chunk) => { text += chunk; });
  const [code] = await once(relay, 'close');
  assert.deepEqual([text, code], ['got 500000 /\n', 7]);
});
