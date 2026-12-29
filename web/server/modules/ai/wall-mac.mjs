/**
 * The wall around an AI program on macOS: the sandbox of the system, with the profile below. See guarded-program.mjs for what it promises.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const SANDBOX = '/usr/bin/sandbox-exec';

/**
 * Starts the program, and beside it, outside the wall, a guard that does nothing but wait for the server. Line 3 is open as long as the server
 * lives. When it closes, also after a crash or a forced end, the guard ends the whole group: politely, then for certain.
 */
const WITH_GUARD = `(trap '' TERM; read -r _ <&3; kill -TERM 0; sleep 2; kill -KILL 0) </dev/null >/dev/null 2>&1 &
exec 3<&-
exec "$0" "$@"`;

/** The last rule that fits decides, so what a program may not read of its own settings comes at the end. */
const PROFILE = `(version 1)
(allow default)
(deny process-exec*)
(allow process-exec* (literal (param "PROGRAM")) (literal (param "RUNTIME")) (literal "/usr/bin/env") (literal "/usr/bin/security"))
(deny file-read-data (subpath (param "HOME")) (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))
(allow file-read-data
  (literal (param "PROGRAM"))
  (subpath (param "PACKAGE"))
  (literal (param "RUNTIME"))
  (subpath (param "WORK"))
  (subpath (param "TEMP"))
  (subpath (param "SETTINGS"))
  (subpath (param "SETTINGS_REAL"))
  (prefix (string-append (param "SETTINGS") ".json"))
  (subpath (string-append (param "HOME") "/Library/Keychains"))
  (subpath (string-append (param "HOME") "/Library/Preferences")))
(deny file-write*)
(allow file-write*
  (subpath "/dev")
  (subpath (param "TEMP"))
  (subpath (string-append (param "HOME") "/Library/Keychains")))
(deny user-preference-write)
(deny signal)
(allow signal (target same-sandbox))
(deny network*)
(deny lsopen)
(deny appleevent-send)
(deny mach-lookup (global-name-prefix "com.apple.nsurlsessiond"))`;

/** For a test with an invented sign-in: the program can't ask for the keychain, so the system never shows a window for it. */
const NO_KEYCHAIN = `
(deny process-exec* (literal "/usr/bin/security"))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.security.agent") (global-name "com.apple.security.authtrampoline"))
(deny file-read-data file-write* (subpath (string-append (param "HOME") "/Library/Keychains")))`;

/** Only these ports of this computer: not Counterphase itself, and no other program. There is no way to ask for a name either. */
const openPorts = (ports) => ports.map((port) => `\n(allow network-outbound (remote tcp "localhost:${Number(port)}"))`).join('');

/** Only its sign-in. The rest of its settings is for the person's own use, without this wall: hooks, servers, skills, scripts. A list of those would never be complete. */
const open = (names) => names.map((_, index) => `\n(allow file-write* (prefix (param "WRITES${index}")))`).join('');

const deny = (paths) => paths.map((_, index) => `\n(deny file-read-data (subpath (param "HIDDEN${index}")))`).join('');

/** @param {import('./guarded-program.mjs').Place} place @returns {Promise<import('./guarded-program.mjs').Wall>} */
export async function buildMacWall({ cli, args, work, temp, home, settings, hidden, writes, isWithoutKeychain, ports, env }) {
  const real = async (file) => fs.realpath(file).catch(() => file);
  const parameters = {
    HOME: await real(home),
    PROGRAM: cli.file,
    PACKAGE: cli.runtime ? path.dirname(cli.file) : cli.file,
    RUNTIME: cli.runtime || cli.file,
    WORK: await real(work),
    TEMP: temp,
    SETTINGS: path.join(await real(path.dirname(settings)), path.basename(settings)),
    SETTINGS_REAL: await real(settings),
    ...Object.fromEntries(await Promise.all(hidden.map(async (name, index) => [`HIDDEN${index}`, path.join(await real(settings), name)]))),
    ...Object.fromEntries(await Promise.all(writes.map(async (name, index) => [`WRITES${index}`, path.join(await real(settings), name)]))),
  };
  const profile = PROFILE + openPorts(ports) + open(writes) + deny(hidden) + (isWithoutKeychain ? NO_KEYCHAIN : '');
  return {
    command: ['-c', WITH_GUARD, SANDBOX, ...Object.entries(parameters).flatMap(([name, value]) => ['-D', `${name}=${value}`]), '-p', profile, cli.file, ...args],
    cwd: parameters.WORK, env,
  };
}
