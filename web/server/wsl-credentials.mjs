/**
 * Windows Credential Manager, reached from inside WSL through Windows PowerShell, for a WSL system without a keyring.
 *
 * The PowerShell text below is a constant: nothing is ever put into it. What to do, the entry's name and the secret all
 * travel over stdin, and a secret that is read comes back over stdout. PowerShell hands both streams straight to the
 * C# inside the script, so that no PowerShell variable, cmdlet or pipeline ever holds a secret.
 * The text must not use `$input`: PowerShell would then read stdin itself, and the C# would find nothing there.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { CounterphaseError } from './errors.mjs';

export const CREDENTIAL_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Microsoft.PowerShell.Utility\Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class CounterphaseCredentials {
  const uint Generic = 1;
  const uint LocalMachine = 2;
  const int NotFound = 1168;
  const string Prefix = "Counterphase/";

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Credential {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint BlobSize;
    public IntPtr Blob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWrite(ref Credential credential, uint flags);
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr buffer);

  static int Write(string target, string user, string comment, byte[] secret) {
    Credential credential = new Credential();
    credential.Type = Generic;
    credential.TargetName = target;
    credential.UserName = user;
    credential.Comment = comment;
    credential.Persist = LocalMachine;
    credential.BlobSize = (uint)secret.Length;
    credential.Blob = Marshal.AllocHGlobal(secret.Length);
    try {
      Marshal.Copy(secret, 0, credential.Blob, secret.Length);
      return CredWrite(ref credential, 0) ? 0 : Marshal.GetLastWin32Error();
    } finally {
      for (int i = 0; i < secret.Length; i++) Marshal.WriteByte(credential.Blob, i, 0);
      Marshal.FreeHGlobal(credential.Blob);
    }
  }

  static int Read(string target, out byte[] secret) {
    secret = null;
    IntPtr pointer;
    if (!CredRead(target, Generic, 0, out pointer)) return Marshal.GetLastWin32Error();
    try {
      Credential credential = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
      secret = new byte[credential.BlobSize];
      if (secret.Length > 0) Marshal.Copy(credential.Blob, secret, 0, secret.Length);
      return 0;
    } finally {
      CredFree(pointer);
    }
  }

  static int Delete(string target) {
    if (CredDelete(target, Generic, 0)) return 0;
    int code = Marshal.GetLastWin32Error();
    return code == NotFound ? 0 : code;
  }

  static string Text(string line) {
    return Encoding.UTF8.GetString(Convert.FromBase64String(line));
  }

  static string Target(string line) {
    string target = Text(line);
    if (!target.StartsWith(Prefix, StringComparison.Ordinal)) throw new ArgumentException();
    return target;
  }

  static void Say(TextWriter output, string what) {
    output.Write("counterphase:" + what + "\n");
    output.Flush();
  }

  public static void Run(TextReader input, TextWriter output) {
    string[] lines = input.ReadToEnd().Split(new char[] { '\n' }, StringSplitOptions.RemoveEmptyEntries);
    if (lines.Length < 2) { Say(output, "failed NoInput"); return; }
    string what = lines[0].Trim();
    byte[] secret;
    int code;
    if (what == "has") {
      for (int i = 1; i < lines.Length; i++) {
        code = Read(Target(lines[i]), out secret);
        if (code != 0 && code != NotFound) { Say(output, "error " + code); return; }
        Say(output, code == 0 ? "yes" : "no");
      }
      Say(output, "ok");
      return;
    }
    string target = Target(lines[1]);
    if (what == "read") {
      code = Read(target, out secret);
      if (code == NotFound) Say(output, "none");
      else if (code != 0) Say(output, "error " + code);
      else Say(output, "value " + Convert.ToBase64String(secret));
    } else if (what == "delete") {
      code = Delete(target);
      Say(output, code == 0 ? "ok" : "error " + code);
    } else if (what == "write" || what == "test") {
      code = Write(target, Text(lines[2]), Text(lines[3]), Convert.FromBase64String(lines[4].Trim()));
      if (code != 0) { Say(output, "error " + code); return; }
      if (what == "write") { Say(output, "ok"); return; }
      int deleted;
      try {
        code = Read(target, out secret);
      } finally {
        deleted = Delete(target);
      }
      if (code != 0 || deleted != 0) Say(output, "error " + (code != 0 ? code : deleted));
      else Say(output, "value " + Convert.ToBase64String(secret));
    } else {
      Say(output, "failed UnknownRequest");
    }
  }
}
'@
[CounterphaseCredentials]::Run([Console]::In, [Console]::Out)
} catch {
[Console]::Out.WriteLine('counterphase:failed ' + $_.Exception.GetBaseException().GetType().Name)
}
`;

/** `-EncodedCommand` takes the constant as it is, so that no quoting between Linux and Windows can change it. */
export const POWERSHELL_ARGS = Object.freeze(['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(CREDENTIAL_SCRIPT, 'utf16le').toString('base64')]);

const PREFIX = 'Counterphase';
/** Tells the entries of one data folder from another's: every WSL system of one Windows user sees the same Credential Manager. */
const ID_FILE = path.join('modules', 'windows-store.key');
const ID_RE = /^[0-9a-f]{12}$/;
const TIMEOUT_MS = 20_000;
/** Questions about entries that arrive within this time share one PowerShell start. */
const GATHER_MS = 25;
const WORKS_FOR_MS = 10 * 60_000;
const FAILS_FOR_MS = 15_000;
const WINDOWS_FILESYSTEMS = new Set(['drvfs', '9p', 'virtiofs']);

const unescapeMount = (text) => text.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));

/**
 * Where drive C: is mounted, going by what the kernel says rather than by PATH or a guess. `/etc/wsl.conf` can move it.
 * @param {string} mounts  the text of /proc/mounts
 */
export function findWindowsDrive(mounts) {
  const windows = String(mounts).split('\n').map((line) => line.split(' ').map(unescapeMount))
    .filter(([, target, type]) => target?.startsWith('/') && WINDOWS_FILESYSTEMS.has(type));
  const byName = windows.find(([source, , , options = '']) => /^C:\\?$/i.test(source) || /(?:^|[;,])path=C:\\?(?:[;,]|$)/i.test(options));
  return (byName || windows.find(([, target]) => target === '/mnt/c'))?.[1] || null;
}

/** Runs one program with `input` on stdin. A program that hangs is killed, and the answer does not wait for it to go. */
export function runPowershell(file, args, input, { env, cwd, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let output = '';
    let timer;
    let child;
    let isDone = false;
    const finish = (result) => {
      if (isDone) return;
      isDone = true;
      clearTimeout(timer);
      child?.stdin.destroy();
      child?.stdout.destroy();
      resolve({ output, ...result });
    };
    try {
      child = spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'], env, cwd, windowsHide: true });
    } catch {
      finish({ code: -1 });
      return;
    }
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      child.unref();
      finish({ code: -1, isLate: true });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { if (output.length < 65_536) output += chunk; });
    child.stdout.on('error', () => {});
    child.on('error', () => finish({ code: -1 }));
    child.on('close', (code) => finish({ code: code ?? -1 }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const isFileThere = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** What the self-test found, kept for a while: every page asks, and PowerShell takes a moment to start. */
const tested = new WeakMap();

/**
 * @param {{ serviceName: string, dataDir: string, env: NodeJS.ProcessEnv, readMounts?: () => string, isFile?: (file: string) => boolean, run?: typeof runPowershell, timeoutMs?: number }} options
 *   Everything after `env` is for tests.
 */
export function createWindowsStore({
  serviceName, dataDir, env, readMounts = () => fs.readFileSync('/proc/mounts', 'utf8'), isFile = isFileThere, run = runPowershell, timeoutMs = TIMEOUT_MS,
}) {
  const idFile = path.join(dataDir, ID_FILE);
  const readId = () => {
    try {
      const id = fs.readFileSync(idFile, 'utf8').trim();
      return ID_RE.test(id) ? id : null;
    } catch {
      return null;
    }
  };
  const makeId = () => {
    try {
      fs.mkdirSync(path.dirname(idFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(idFile, `${crypto.randomBytes(6).toString('hex')}\n`, { flag: 'wx', mode: 0o600 });
    } catch {
      // It is there already, or it cannot be written, which the next line finds out.
    }
    return readId();
  };
  const targetOf = (id, account) => `${PREFIX}/${serviceName}/${id}/${account}`;

  function findPowershell() {
    let drive = null;
    try {
      drive = findWindowsDrive(readMounts());
    } catch {
      drive = null;
    }
    if (!drive) return { why: 'Windows drive C: is not available inside this WSL system.' };
    const system = path.posix.join(drive, 'Windows/System32');
    const file = path.posix.join(system, 'WindowsPowerShell/v1.0/powershell.exe');
    return isFile(file) ? { file, cwd: system } : { why: 'Windows PowerShell was not found on drive C:.' };
  }

  /** One start of PowerShell. Gives what it answered, or why there is no answer. */
  async function ask(operation, fields) {
    const found = findPowershell();
    if (!found.file) return { why: found.why };
    const input = `${[operation, ...fields.map((field) => Buffer.from(field, 'utf8').toString('base64'))].join('\n')}\n`;
    const attempt = async (withEnv) => {
      const result = await run(found.file, POWERSHELL_ARGS, input, { env: withEnv, cwd: found.cwd, timeoutMs });
      const replies = String(result.output).split('\n').filter((line) => line.includes('counterphase:'))
        .map((line) => line.slice(line.indexOf('counterphase:') + 'counterphase:'.length).trim());
      return { ...result, replies };
    };
    let result = await attempt(env);
    // The terminal that started the server can be closed by now. Without this variable WSL looks for another way in.
    if (!result.replies.length && !result.isLate && env.WSL_INTEROP) result = await attempt({ ...env, WSL_INTEROP: undefined });
    const { replies } = result;
    if (result.isLate) return { why: 'Windows PowerShell did not answer in time.' };
    if (!replies.length) return { why: 'Windows PowerShell gave no answer. Check that WSL interop is on, and that no company rule limits PowerShell.' };
    // Only the name of the kind of error comes out of the script, never its message.
    const failed = /^failed ([A-Za-z]{1,60})$/.exec(replies.find((reply) => reply.startsWith('failed ')) || '')?.[1];
    if (failed === 'NoInput') return { why: 'Windows PowerShell did not receive the request.' };
    if (failed) return { why: `Windows PowerShell could not use Credential Manager (${failed}). A company rule may block it.` };
    const refused = /^error (\d+)$/.exec(replies.find((reply) => reply.startsWith('error ')) || '')?.[1];
    if (refused) return { why: `Windows Credential Manager refused the request (Windows error ${refused}).` };
    return { replies };
  }

  async function selfTest() {
    const secret = crypto.randomBytes(16).toString('hex');
    const name = `check-${crypto.randomBytes(6).toString('hex')}`;
    const { replies, why } = await ask('test', [`${PREFIX}/${serviceName}/${name}`, name, 'Counterphase check', secret]);
    if (why) return { ok: false, why };
    return replies[0] === `value ${Buffer.from(secret).toString('base64')}`
      ? { ok: true }
      : { ok: false, why: 'Windows Credential Manager did not give back what was saved in it.' };
  }

  const fail = (message, code, why) => new CounterphaseError(why ? `${message} ${why}` : message, code);
  const unreadable = (why) => fail('Windows Credential Manager could not be read.', 'key_read_failed', why);

  let gathering = null;
  async function answer(batch) {
    const targets = [...batch.keys()];
    const { replies, why } = await ask('has', targets);
    const isWhole = replies?.length === targets.length + 1 && replies.at(-1) === 'ok';
    targets.forEach((target, i) => {
      for (const { resolve, reject } of batch.get(target)) {
        if (isWhole) resolve(replies[i] === 'yes');
        else reject(unreadable(why));
      }
    });
  }

  return {
    /** A real test: write an entry, read it back, delete it. */
    check() {
      if (!tested.has(run)) tested.set(run, new Map());
      const known = tested.get(run);
      const last = known.get(serviceName);
      if (last && Date.now() < last.until) return last.result;
      const entry = { until: Infinity };
      entry.result = selfTest().then((result) => {
        entry.until = Date.now() + (result.ok ? WORKS_FOR_MS : FAILS_FOR_MS);
        return result;
      });
      known.set(serviceName, entry);
      return entry.result;
    },

    /** False without asking Windows when nothing was ever saved there for this data folder. It throws rather than guess. */
    has(account) {
      const id = readId();
      if (!id) return Promise.resolve(false);
      return new Promise((resolve, reject) => {
        if (!gathering) {
          const batch = new Map();
          gathering = batch;
          setTimeout(() => {
            gathering = null;
            answer(batch).catch((err) => { for (const waiting of batch.values()) for (const one of waiting) one.reject(err); });
          }, GATHER_MS);
        }
        const target = targetOf(id, account);
        if (!gathering.has(target)) gathering.set(target, []);
        gathering.get(target).push({ resolve, reject });
      });
    },

    async get(account) {
      const id = readId();
      if (!id) return null;
      const { replies, why } = await ask('read', [targetOf(id, account)]);
      if (replies?.[0] === 'none') return null;
      const value = /^value ([A-Za-z0-9+/]+=*)$/.exec(replies?.[0] || '')?.[1];
      if (!value) throw unreadable(why);
      return Buffer.from(value, 'base64').toString('utf8');
    },

    async set(account, value, label) {
      const id = makeId();
      const { replies, why } = id ? await ask('write', [targetOf(id, account), account, label, value]) : {};
      if (replies?.[0] !== 'ok') throw fail('This could not be saved in Windows Credential Manager. Nothing was written elsewhere.', 'key_store_failed', why);
    },

    async remove(account) {
      const id = readId();
      if (!id) return;
      const { replies, why } = await ask('delete', [targetOf(id, account)]);
      if (replies?.[0] !== 'ok') throw fail('The entry could not be removed from Windows Credential Manager.', 'key_remove_failed', why);
    },
  };
}
