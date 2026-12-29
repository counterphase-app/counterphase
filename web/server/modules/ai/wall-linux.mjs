/**
 * The wall around an AI program on Linux, with bubblewrap (`bwrap`). See guarded-program.mjs for what it promises.
 *
 * The program gets an empty system, and only what is named here is put into it: the libraries that it needs one by one, certificates, itself, its
 * settings, the empty work folder and its temp folder. It has its own processes, its own user space and a network without a way out. relay.mjs carries
 * connections to the gateway and to the tools of this question, through sockets in the temp folder.
 *
 * Where it is weaker than the one on macOS: Linux has no simple way to forbid starting a program. So there is none to start: no shell, `git` or `curl`,
 * only the AI program with what is in its own package, and Node, which relay.mjs needs. What the program writes itself it could also start, behind the same wall.
 *
 * What bubblewrap needs, read on 14 December 2026:
 * - its options: https://github.com/containers/bubblewrap/blob/main/bwrap.xml
 * - Debian and Fedora: the package. Ubuntu from 25.04 too. Ubuntu 24.04 also needs the AppArmor profile "bwrap-userns-restrict": https://developers.openai.com/codex/concepts/sandboxing
 * - Codex and Claude Code put their own shell commands behind bubblewrap: https://github.com/openai/codex/tree/main/codex-rs/linux-sandbox and
 *   https://code.claude.com/docs/en/sandbox-troubleshooting. That does not cover the programs themselves, so this wall goes around all of it
 */
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { findExecutable } from '../../ai-detect.mjs';
import { AiError } from './errors.mjs';
import { doorName, join } from './relay.mjs';

export const NO_BWRAP = 'Claude Code and Codex need a program on Linux that keeps them away from your files, and it is missing here: install the package “bubblewrap”, or choose a model on this computer.';
export const NO_WALL = 'This Linux does not let bubblewrap keep Claude Code and Codex away from your files: switch on its AppArmor profile (“bwrap-userns-restrict” on Ubuntu), or choose a model on this computer.';
/** The second way is for versions before 0.8. There the program can make user spaces of its own, which gives it no file or network more. */
export const WAYS = [['--disable-userns'], []];

const RELAY = fileURLToPath(new URL('./relay.mjs', import.meta.url));
const RELAY_INSIDE = '/relay.mjs';

/**
 * Starts the wall, and beside it, outside, a guard that does nothing but wait for the server. Line 3 is open as long as the server lives. When it closes,
 * also after a crash, the guard ends the whole group: politely, then for certain. Bubblewrap itself does not hear the polite way, because the program
 * would end with it at once. It ends with this shell, and everything behind the wall ends with it.
 * The terminal is out of reach: the group is a session of its own without one, and `--dev` has none of the person's.
 */
const WITH_GUARD = `trap '' TERM
(read -r _ <&3; kill -TERM 0; sleep 2; kill -KILL 0) </dev/null >/dev/null 2>&1 &
rules="$1"; shift
"$0" "$@" 3<&- 4<"$rules"
exit $?`;

/** Public, and the same for everyone. Those that are not there are left out. */
const SYSTEM = ['/etc/ld.so.cache', '/etc/ssl/certs', '/etc/ssl/cert.pem', '/etc/pki/tls/certs', '/etc/pki/ca-trust/extracted', '/etc/ca-certificates/extracted', '/usr/share/ca-certificates', '/usr/local/share/ca-certificates', '/usr/share/zoneinfo'];

/** Only one that belongs to the system, never one that the person or a program of theirs put somewhere. */
export async function findBwrap() {
  const file = await findExecutable('bwrap', { env: { PATH: '/usr/bin:/bin:/usr/local/bin:/run/current-system/sw/bin' }, platform: 'linux' });
  return file && (await fs.stat(file)).uid === 0 ? file : null;
}

/** @param {import('./guarded-program.mjs').Place} place @param {{ bwrap: string, more: string[] }} way @returns {Promise<import('./guarded-program.mjs').Wall>} */
export async function buildLinuxWall({ cli, args, work, temp, home, settings, hidden, writes, signIn, kept, ports, env }, { bwrap, more }) {
  const real = async (file) => fs.realpath(file).catch(() => file);
  const node = await fs.realpath(process.execPath);
  const place = path.join(await real(path.dirname(settings)), path.basename(settings));
  const own = { named: place, real: await real(settings) };
  const programs = [...new Set([node, ...(cli.runtime ? [cli.runtime] : []), cli.file])];
  const [libraries, parts, system, about] = await Promise.all([
    Promise.all(programs.map(librariesOf)).then((lists) => [...new Set(lists.flat())]), packageOf(cli), thatExist(SYSTEM), describeSystem(temp, await real(home)),
  ]);
  const rules = path.join(temp, 'calls');
  await fs.writeFile(rules, callRules(process.arch), { mode: 0o600 });
  const { mounts, close: stopWatching, changed } = await (signIn ? lendSignIn({ own, signIn }) : protectSettings({ own, hidden, writes, kept, program: cli.file, temp }));
  let closeDoors = () => {};
  try {
    closeDoors = await openDoors(temp, ports);
  } catch (err) {
    stopWatching();
    throw err;
  }
  const readOnly = (file, at = file) => ['--ro-bind', file, at];
  const inside = [
    '--unshare-user', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', ...more, '--die-with-parent', '--hostname', 'counterphase', '--seccomp', '4',
    '--proc', '/proc', '--dev', '/dev',
    ...(await Promise.all(libraries.map(async (file) => readOnly(await fs.realpath(file), file)))).flat(),
    ...system.flatMap((file) => readOnly(file)), ...about,
    ...mounts,
    // After the settings: a program that lives in there must not change itself.
    ...programs.flatMap((file) => readOnly(file)), ...parts, ...readOnly(RELAY, RELAY_INSIDE),
    ...readOnly(await real(work)), '--bind', temp, temp,
    '--remount-ro', '/', '--chdir', temp,
    '--', node, RELAY_INSIDE, ports.join(','), await real(work), ...(cli.runtime ? [cli.runtime] : []), cli.file, ...args,
  ];
  return {
    command: ['-c', WITH_GUARD, bwrap, rules, ...inside],
    cwd: '/',
    // Links are gone behind the wall, so it gets the real places. The time zone is only known by the name of a link.
    env: { ...Object.fromEntries(Object.entries(env).map(([name, value]) => [name, value === settings ? own.named : value])), HOME: await real(home), TZ: Intl.DateTimeFormat().resolvedOptions().timeZone },
    changed,
    explain: (complaint) => (/^bwrap: /m.test(complaint) ? new AiError('attention', NO_WALL) : null),
    close() {
      stopWatching();
      closeDoors();
    },
  };
}

const thatExist = async (files) => (await Promise.all(files.map((file) => fs.access(file).then(() => [file], () => [])))).flat();

/** The few things about the system that programs ask for, without the names of other people on it or of the computer. They go away with the temp folder. */
async function describeSystem(temp, home) {
  const [uid, gid] = [process.getuid(), process.getgid()];
  const files = {
    passwd: `person:x:${uid}:${gid}::${home}:/nonexistent\n`, group: `person:x:${gid}:\n`,
    hosts: '127.0.0.1 localhost\n', 'nsswitch.conf': 'passwd: files\ngroup: files\nhosts: files\n',
  };
  const folder = path.join(temp, 'etc');
  await fs.mkdir(folder, { mode: 0o700 });
  await Promise.all(Object.entries(files).map(([name, text]) => fs.writeFile(path.join(folder, name), text)));
  return Object.keys(files).flatMap((name) => ['--ro-bind', path.join(folder, name), `/etc/${name}`]);
}

/**
 * The libraries of a program, as the loader of the system finds them. One that needs none has no loader. Nothing of the program itself runs.
 * @param {string} file @returns {Promise<string[]>}
 */
async function librariesOf(file) {
  const loader = await loaderOf(file);
  if (!loader) return [];
  const { stdout } = await promisify(execFile)(loader, ['--list', file], { env: {}, timeout: 10_000 });
  return [...new Set([loader, ...readLibraries(stdout)])];
}

export const readLibraries = (text) => [...text.matchAll(/^\s*(?:\S+ => )?(\/.+) \(0x[0-9a-f]+\)$/gm)].map(([, file]) => file);

const PROGRAM_HEADER = 3;

/** The name of the loader stands in the program. Every processor that Counterphase knows on Linux writes it in this way. @returns {Promise<string | null>} */
export async function loaderOf(file) {
  const handle = await fs.open(file);
  try {
    const read = async (length, at) => (await handle.read(Buffer.alloc(length), 0, length, at)).buffer;
    const head = await read(64, 0);
    if (head.toString('latin1', 0, 6) !== '\x7fELF\x02\x01') return null;
    const [start, size, count] = [Number(head.readBigUInt64LE(32)), head.readUInt16LE(54), head.readUInt16LE(56)];
    const table = await read(size * count, start);
    for (let at = 0; at < table.length; at += size) {
      if (table.readUInt32LE(at) !== PROGRAM_HEADER) continue;
      const name = await read(Number(table.readBigUInt64LE(at + 32)), Number(table.readBigUInt64LE(at + 8)));
      return name.toString('utf8').replace(/\0.*$/s, '');
    }
    return null;
  } finally {
    await handle.close();
  }
}

/** A program from npm needs the rest of its package. The part for this processor is often a package of its own beside it. */
async function packageOf({ file, runtime }) {
  if (!runtime) return [];
  const at = file.lastIndexOf('/node_modules/');
  if (at < 0) return ['--ro-bind', path.dirname(file), path.dirname(file)];
  const modules = file.slice(0, at + '/node_modules/'.length);
  const [first, second] = file.slice(modules.length).split('/');
  const name = first.startsWith('@') ? `${first}/${second}` : first;
  const beside = path.dirname(path.join(modules, name));
  const parts = (await fs.readdir(beside)).filter((one) => one === path.basename(name) || one.startsWith(`${path.basename(name)}-`)).map((one) => path.join(beside, one));
  return (await Promise.all(parts.map(async (one) => ['--ro-bind', await fs.realpath(one), one]))).flat();
}

/**
 * An empty settings folder that goes away, with nothing of the person's in it but the file with the sign-in. The program can't put a new file in the place of that
 * one, so it writes into it. Claude Code does that by itself, seen with 2.1.346. Nothing is made in the real folder, and it does not matter which settings are links.
 */
export async function lendSignIn({ own, signIn }) {
  const file = await fs.realpath(path.join(own.real, signIn)).catch(() => null);
  if (!file) return { mounts: ['--tmpfs', own.named], changed: undefined, close() {} };
  return { mounts: ['--tmpfs', own.named, '--bind', file, path.join(own.named, signIn)], ...watchOver(path.dirname(file), new Set([path.basename(file)])) };
}

/**
 * For a program that renews its sign-in only by putting a new file in the place of the old one, as Codex does. So it has the real folder, and everything in it that is
 * not in `writes` gets a lid of its own. A lid needs something to lie on. So what is missing of `kept` is made first, empty, and stays: taking it away would open the
 * wall of another question that runs at the same time. A lid also goes when the person's own program replaces the file under it. Then `changed` ends the question.
 * What is left open: the program could make something new in the folder under a name that nobody here knows.
 */
export async function protectSettings({ own, hidden, writes, kept, program, temp }) {
  const isLinked = own.named !== own.real;
  // Never used before, so there is no sign-in and nothing to keep.
  if (!(await fs.stat(own.real).catch(() => null))?.isDirectory()) return { mounts: ['--tmpfs', own.named], changed: undefined, close() {} };
  const inside = program.startsWith(`${own.real}/`) ? [path.relative(own.real, program).split('/')[0]] : [];
  const names = [...new Set([...kept, ...inside])];
  for (const name of names) await makeMissing(path.join(own.real, name));
  const entries = new Map((await fs.readdir(own.real, { withFileTypes: true })).map((entry) => [entry.name, entry]));

  const lids = [];
  for (const [name, entry] of entries) {
    const file = path.join(own.real, name);
    const isKept = names.includes(name);
    const isHidden = hidden.includes(name);
    if (!isKept && !isHidden && writes.some((start) => name.startsWith(start))) continue;
    if (entry.isSymbolicLink()) {
      if (isKept) throw new AiError('attention', `“${name}” in ${own.real} is a link to another place, and Counterphase can’t protect that. Put the file itself there, or choose a model on this computer.`);
      // Outside the folder it leads nowhere behind the wall.
      const target = await fs.realpath(file).catch(() => '');
      if (isHidden && target.startsWith(`${own.real}/`)) throw new AiError('attention', `“${name}” in ${own.real} is a link within that folder, and Counterphase can’t hide that. Put the file itself there, or choose a model on this computer.`);
    // The person may be using the program now, and what it makes for a moment can be gone by the time the wall is built.
    } else if (!isHidden) lids.push(isKept ? '--ro-bind' : '--ro-bind-try', file, file);
    // Empty and not refused: Codex does not start when it may not open its own settings.
    else if (!entry.isDirectory()) lids.push('--ro-bind', await emptyFile(temp, name), file);
    else if (isKept) lids.push('--perms', '0000', '--tmpfs', file, '--remount-ro', file);
    // It may put something there, and that goes away.
    else lids.push('--perms', '0700', '--tmpfs', file);
  }
  return {
    mounts: ['--bind', own.real, own.real, ...(isLinked ? ['--symlink', own.real, own.named] : []), ...lids],
    ...watchOver(own.real, new Set([...names, ...hidden.filter((name) => entries.has(name))])),
  };
}

/** Says so when one of these files is replaced, because the wall still holds on to the old one. */
function watchOver(folder, names) {
  const controller = new AbortController();
  try {
    const watcher = watch(folder, (kind, name) => { if (kind === 'rename' && names.has(String(name))) controller.abort(); });
    watcher.on('error', () => controller.abort());
    return { changed: controller.signal, close: () => watcher.close() };
  } catch {
    throw new AiError('temporary', 'This computer could not keep an eye on the settings of your AI program, so nothing was started. Counterphase tries again later.');
  }
}

const kindOf = (file) => path.extname(path.basename(file).replace(/^\./, ''));
const nothingIn = (kind) => (kind === '.json' ? '{}\n' : '');

/** What the program sees in the place of something hidden. One for each, so that nothing of one gets into another. */
async function emptyFile(temp, name) {
  const folder = path.join(temp, 'empty');
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, name);
  await fs.writeFile(file, nothingIn(kindOf(name)), { mode: 0o400 });
  return file;
}

/** Harmless for the person's own use: an empty folder, an empty note or settings without anything in them. */
async function makeMissing(file) {
  const kind = kindOf(file);
  const isThere = (err) => { if (err.code !== 'EEXIST') throw err; };
  if (kind) await fs.writeFile(file, nothingIn(kind), { flag: 'wx', mode: 0o600 }).catch(isThere);
  else await fs.mkdir(file, { mode: 0o700 }).catch(isThere);
}

/** A socket in the temp folder for each port. The way over the open folder is short, because the name of a socket may have no more than 107 letters. */
async function openDoors(temp, ports) {
  const folder = await fs.open(temp);
  const open = new Set();
  const servers = ports.map((port) => net.createServer({ allowHalfOpen: true }, (inside) => {
    const outside = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    for (const socket of [inside, outside]) {
      open.add(socket);
      socket.on('close', () => open.delete(socket));
    }
    join(inside, outside);
  }));
  const close = () => {
    servers.forEach((server) => server.close());
    open.forEach((socket) => socket.destroy());
    void folder.close().catch(() => {});
  };
  try {
    await Promise.all(servers.map((server, index) => new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(`/proc/self/fd/${folder.fd}/${doorName(ports[index])}`, () => resolve(undefined));
    })));
  } catch (err) {
    close();
    throw err;
  }
  return close;
}

const PROCESSORS = { x64: { arch: 0xc000003e, socket: 41 }, arm64: { arch: 0xc00000b7, socket: 198 } };
const IO_URING_SETUP = 425;
const AF_VSOCK = 40;

/**
 * Two calls to the system that go past a separate network: sockets to the computer that a virtual machine runs on, and io_uring, which can make those too.
 * Written as the system reads it: https://docs.kernel.org/userspace-api/seccomp_filter.html
 */
export function callRules(processor) {
  const known = PROCESSORS[processor];
  if (!known) throw new AiError('attention', 'Claude Code and Codex can’t be used on this kind of processor yet. Choose a model on this computer.');
  const [LOAD, EQUAL, AT_LEAST, RETURN] = [0x20, 0x15, 0x35, 0x06];
  const [ALLOW, END, NOT_PERMITTED, NOT_THERE] = [0x7fff0000, 0x80000000, 0x00050001, 0x00050026];
  // Each line: what to do, how many lines to skip when it is so and when it is not, and a value.
  const lines = [
    [LOAD, 0, 0, 4], [EQUAL, 0, 8, known.arch],
    [LOAD, 0, 0, 0], [AT_LEAST, 6, 0, 0x40000000], [EQUAL, 6, 0, IO_URING_SETUP], [EQUAL, 0, 3, known.socket],
    [LOAD, 0, 0, 16], [EQUAL, 0, 1, AF_VSOCK],
    [RETURN, 0, 0, NOT_PERMITTED], [RETURN, 0, 0, ALLOW], [RETURN, 0, 0, END], [RETURN, 0, 0, NOT_THERE],
  ];
  return Buffer.concat(lines.map(([code, yes, no, value]) => {
    const line = Buffer.alloc(8);
    line.writeUInt16LE(code, 0);
    line.writeUInt8(yes, 2);
    line.writeUInt8(no, 3);
    line.writeUInt32LE(value, 4);
    return line;
  }));
}
