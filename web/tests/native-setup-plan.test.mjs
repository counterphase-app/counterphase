import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const plugin = new URL('../../packaging/plugin/', import.meta.url);
const archive = 'fixture zip';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'counterphase-native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const app = path.join(home, 'Applications', 'Counterphase.app');
  const container = path.join(home, 'Library', 'Containers', 'dev.mpuricelli.counterphase');
  const log = path.join(root, 'calls');
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(log, '');
  for (const file of ['counterphase.sh', 'release.conf']) {
    writeFileSync(path.join(root, file), readFileSync(new URL(file, plugin)));
  }
  const skillCommand = path.join(root, 'skills', 'counterphase', 'counterphase.sh');
  mkdirSync(path.dirname(skillCommand), { recursive: true });
  writeFileSync(skillCommand, readFileSync(new URL('skills/counterphase/counterphase.sh', plugin)));
  // Only the copied script can see synthetic Apple tools and paths.
  const native = readFileSync(new URL('native-mac.sh', plugin), 'utf8')
    .replace('export PATH=', 'export PATH="$FIXTURE_BIN":')
    .replace('rename_bundle() {', 'rename_bundle() {\n    [[ $1 != */unpacked/* || $FAULT != replacement ]] || return 1')
    .replace('system_app=/Applications/Counterphase.app', 'system_app="$HOME/system/Counterphase.app"');
  writeFileSync(path.join(root, 'native-mac.sh'), native);

  const commands = {
    uname: 'printf "%s\n" "$TEST_PLATFORM"',
    id: 'echo 501',
    stat: 'if [ "$3" = /dev/console ]; then echo 501; else wc -c < "$3" | tr -d " "; fi',
    ps: 'printf "%s" "${LEGACY_PROCESS-}"',
    plutil: 'cat "${4%/Contents/Info.plist}/build"',
    codesign: `[ "$#" = 6 ] &&
      [ "$1" = --verify ] && [ "$2" = --deep ] && [ "$3" = --strict ] && [ "$4" = -R ] &&
      [ "$5" = '=anchor apple generic and identifier "dev.mpuricelli.counterphase" and certificate leaf[subject.OU] = "J5JYPLBT6Z" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' ] &&
      [ -d "$6" ] && [ ! -e "$6/unverified" ] &&
      { [ "\${LAST#*unpacked/}" = "$LAST" ] || [ "$FAULT" != signature ]; }`,
    syspolicy_check: '[ "$FAULT" != gatekeeper ]',
    open: 'if [ "$FAULT" = kill-installed ]; then kill -KILL "$PPID"; fi; [ "$FAULT" != launch ]',
    curl: `for arg; do
      if [ "\${previous-}" = --output ]; then printf '%s' '${archive}' > "$arg"; fi
      previous=$arg
    done
    if [ "$FAULT" = kill-download ]; then
      kill -KILL "$PPID"
      touch "$HOME/ready"
      while [ ! -f "$HOME/release" ]; do sleep .05; done
    fi
    [ "$FAULT" != offline ]`,
    ditto: 'mkdir -p "$4/Counterphase.app"; printf "%s\n" "$BUILD" > "$4/Counterphase.app/build"',
    mv: '/bin/mv "$@" || exit; if [ "$FAULT" = kill-previous ]; then kill -KILL "$PPID"; fi',
  };
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(path.join(bin, name),
      `#!/bin/sh\necho '${name}' >> "$LOG"\nfor LAST; do :; done\n${body}\n`, { mode: 0o700 });
  }

  const options = (more) => ({
    env: { PATH: '/usr/bin:/bin', HOME: home, FIXTURE_BIN: bin, LOG: log,
      TEST_PLATFORM: 'Darwin', BUILD: '1', FAULT: '', ...more },
    encoding: 'utf8',
  });
  return {
    root, home, app, container,
    lock: path.join(path.dirname(app), '.counterphase-lifecycle'),
    start(args, more) {
      const child = spawn('/bin/sh', [skillCommand, ...args], options(more));
      return once(child, 'close');
    },
    calls: () => readFileSync(log, 'utf8').trim().split('\n'),
    pin(build = 1, checksum = createHash('sha256').update(archive).digest('hex')) {
      writeFileSync(path.join(root, 'release.conf'),
        `NATIVE_MAC_URL=https://example.invalid/test.zip\nNATIVE_MAC_SHA256=${checksum}\nNATIVE_MAC_BYTES=${archive.length}\nNATIVE_MAC_BUILD=${build}\n`);
    },
    events(args, more = {}) {
      return execFileSync('/bin/sh', [skillCommand, ...args], options(more)).trim().split('\n').map((line) => JSON.parse(line));
    },
    run(args, more) {
      return this.events(args, more).at(-1);
    },
  };
}

test('preflight fails closed and leaves the home directory alone', (t) => {
  const f = fixture(t);
  for (const env of [{ TEST_PLATFORM: 'Linux' }, { SSH_CONNECTION: 'fixture' }, { CODEX_CLOUD_TASK_ID: 'fixture' }]) {
    assert.equal(f.run(['native-status'], env).state, 'local_mac_required');
  }
  assert.equal(f.run(['native-status']).state, 'native_release_unavailable');
  assert.equal(f.run(['native-install', '--yes']).state, 'native_release_unavailable');
  assert.deepEqual(readdirSync(f.home), []);
});

test('install, detect, update, and remove with explicit data choices', (t) => {
  const f = fixture(t);
  f.pin();
  const plan = f.run(['native-status']);
  assert.equal(plan.download_bytes, archive.length);
  assert.equal(plan.signing_team, 'J5JYPLBT6Z');
  assert.equal(f.run(['native-install']).state, 'confirmation_required');
  assert.equal(f.run(['native-install', '--yes']).state, 'launch_requested');
  assert.equal(f.run(['native-install', '--yes']).state, 'app_present');
  assert.equal(f.run(['native-status']).installed_build, 1);
  f.pin(2);
  assert.equal(f.run(['native-status']).state, 'native_update_available');
  assert.equal(f.run(['native-update', '--yes'], { BUILD: '2', FAULT: 'replacement' }).state, 'replacement_failed');
  assert.equal(f.run(['native-status']).installed_build, 1);
  assert.equal(f.run(['native-update', '--yes'], { BUILD: '2' }).state, 'launch_requested');
  assert.equal(f.run(['native-status']).installed_build, 2);
  mkdirSync(f.container, { recursive: true });
  assert.equal(f.run(['native-remove']).state, 'confirmation_required');
  assert.equal(f.run(['native-remove', '--yes']).state, 'invalid_arguments');
  assert.equal(f.run(['native-remove', '--yes', '--keep-data']).container_data, 'retained');
  assert.equal(existsSync(f.app), false);
  assert.equal(existsSync(f.container), true);
  assert.equal(f.run(['native-remove', '--yes', '--delete-data']).container_data, 'deleted');
  assert.equal(existsSync(f.container), false);
});

for (const [fault, state] of [
  ['offline', 'download_failed'], ['checksum', 'checksum_mismatch'],
  ['signature', 'signature_mismatch'], ['gatekeeper', 'gatekeeper_rejected'],
]) {
  test(`failed ${fault} leaves no app, staging directory or launch request`, (t) => {
    const f = fixture(t);
    f.pin(1, fault === 'checksum' ? '0'.repeat(64) : undefined);
    assert.equal(f.run(['native-install', '--yes'], { FAULT: fault }).state, state);
    assert.deepEqual(readdirSync(path.dirname(f.app)), []);
    assert.equal(f.calls().includes('open'), false);
    if (fault === 'offline' || fault === 'checksum') assert.equal(f.calls().includes('ditto'), false);
  });
}

test('an accepted install whose launch fails can be opened on retry', (t) => {
  const f = fixture(t);
  f.pin();
  assert.equal(f.run(['native-install', '--yes'], { FAULT: 'launch' }).state, 'installed_launch_failed');
  assert.equal(f.run(['native-status']).installed, true);
  assert.equal(f.run(['native-open']).state, 'launch_requested');
  assert.equal(f.calls().filter((command) => command === 'curl').length, 1);
});

test('native setup progress follows verification and can retry a failed download', (t) => {
  const f = fixture(t);
  f.pin();
  const args = ['native-install', '--yes', '--events'];
  assert.deepEqual(f.events(args, { FAULT: 'offline' }), [
    { ok: false, state: 'download_failed' },
  ]);
  f.pin(1, '0'.repeat(64));
  assert.deepEqual(f.events(args), [
    { event: 'downloaded' },
    { ok: false, state: 'checksum_mismatch' },
  ]);
  assert.equal(f.calls().includes('open'), false);
  f.pin();
  assert.deepEqual(f.events(args, { CODEX_THREAD_ID: 'fixture' }), [
    { event: 'downloaded' },
    { event: 'verified' },
    { event: 'installed' },
    { ok: true, state: 'launch_requested', installed: true, verified: true },
  ]);
  assert.deepEqual(f.events(args, { CLAUDECODE: '1' }), [
    { ok: true, state: 'app_present' },
  ]);
  assert.equal(f.calls().filter((name) => name === 'open').length, 1);
});

test('unexpected setup inputs are rejected without echoing or persisting them', (t) => {
  const f = fixture(t);
  f.pin();
  const password = 'fixture-only-password-72971';
  assert.deepEqual(f.events(['native-install', '--yes', password]), [
    { ok: false, state: 'invalid_arguments' },
  ]);
  for (const entry of readdirSync(f.root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      assert.equal(readFileSync(path.join(entry.parentPath, entry.name), 'utf8').includes(password), false);
    }
  }
  assert.deepEqual(readdirSync(f.home), []);
});

test('native status returns only an allowlisted app setup receipt', (t) => {
  const f = fixture(t);
  f.pin();
  assert.equal(f.run(['native-install', '--yes']).state, 'launch_requested');
  const folder = path.join(f.container, 'Data', 'Library', 'Application Support', 'Counterphase', 'TerminalSetup');
  mkdirSync(folder, { recursive: true });
  const receipt = path.join(folder, 'status-v1');
  writeFileSync(receipt, 'signing_in 0 0 0\n');
  assert.equal(f.run(['native-status']).setup_phase, 'signing_in');
  writeFileSync(receipt, 'first_brief 2 3 4\n');
  assert.deepEqual(f.run(['native-status']).first_brief, { needs_you: 2, worth_reading: 3, held: 4 });
  writeFileSync(receipt, 'first_brief 2 3 synthetic-password\n');
  const status = f.run(['native-status']);
  assert.equal(status.setup_phase, undefined);
  assert.doesNotMatch(JSON.stringify(status), /synthetic-password/);
});

test('a killed installer holds the lifecycle only while its download child is active', async (t) => {
  const f = fixture(t);
  f.pin();
  const done = f.start(['native-install', '--yes'], { FAULT: 'kill-download' });
  const ready = path.join(f.home, 'ready');
  try {
    for (let attempt = 0; !existsSync(ready) && attempt < 100; attempt++) await delay(30);
    assert.ok(existsSync(ready));
    assert.equal(f.run(['native-status']).installed, false);
    assert.equal(f.run(['native-install', '--yes']).state, 'lifecycle_busy');
    assert.equal(f.calls().filter((name) => name === 'curl').length, 1);
  } finally {
    writeFileSync(path.join(f.home, 'release'), '');
    assert.deepEqual(await done, [null, 'SIGKILL']);
  }
  assert.equal(f.run(['native-install', '--yes']).state, 'launch_requested');
  assert.equal(existsSync(f.lock), false);
});

for (const phase of ['previous', 'installed']) {
  test(`retry after SIGKILL with the ${phase} app in place`, async (t) => {
    const f = fixture(t);
    f.pin();
    assert.equal(f.run(['native-install', '--yes']).state, 'launch_requested');
    mkdirSync(f.container, { recursive: true });
    const data = path.join(f.container, 'fixture-note');
    writeFileSync(data, 'keep this');
    f.pin(2);
    assert.deepEqual(await f.start(['native-update', '--yes'], {
      BUILD: '2', FAULT: `kill-${phase}`,
    }), [null, 'SIGKILL']);
    const previous = path.join(f.lock, 'previous.app', 'build');
    assert.equal(readFileSync(previous, 'utf8').trim(), '1');
    if (phase === 'previous') {
      assert.equal(f.run(['native-status']).state, 'lifecycle_recovery_pending');
      assert.equal(f.run(['native-install']).state, 'confirmation_required');
      assert.equal(existsSync(f.app), false);
      assert.equal(f.run(['native-install', '--yes']).state, 'app_present');
      assert.equal(f.run(['native-status']).installed_build, 1);
      assert.equal(f.run(['native-update', '--yes'], { BUILD: '2' }).state, 'launch_requested');
    } else {
      assert.equal(f.run(['native-status']).installed_build, 2);
      assert.equal(f.run(['native-update', '--yes'], { BUILD: '2' }).state, 'already_current');
    }
    assert.equal(f.run(['native-status']).installed_build, 2);
    assert.equal(existsSync(f.lock), false);
    assert.equal(readFileSync(data, 'utf8'), 'keep this');
  });
}

test('legacy staging waits for an old installer and recovers a verified backup after it exits', (t) => {
  const f = fixture(t);
  const previous = path.join(f.lock, 'previous.app');
  mkdirSync(previous, { recursive: true });
  writeFileSync(path.join(previous, 'build'), '1');
  assert.equal(f.run(['native-open'], {
    LEGACY_PROCESS: '42 /bin/bash /fixture path/native-mac.sh native-update --yes',
  }).state, 'lifecycle_busy');
  assert.equal(f.run(['native-open'], { FAULT: 'gatekeeper' }).state, 'lifecycle_recovery_failed');
  assert.equal(existsSync(previous), true);
  assert.equal(f.run(['native-open']).state, 'launch_requested');
  assert.equal(f.run(['native-status']).installed_build, 1);
});

test('symlink staging and symlink backups are left in place', (t) => {
  const f = fixture(t);
  mkdirSync(path.dirname(f.lock));
  symlinkSync(f.container, f.lock);
  assert.equal(f.run(['native-status']).state, 'unsafe_install_path');
  assert.equal(f.run(['native-open']).state, 'unsafe_install_path');
  rmSync(f.lock);
  mkdirSync(f.lock);
  symlinkSync(f.container, path.join(f.lock, 'previous.app'));
  assert.equal(f.run(['native-open']).state, 'lifecycle_recovery_failed');
  assert.equal(existsSync(f.lock), true);
  assert.equal(existsSync(f.container), false);
});

test('recovery preserves the backup and an unverified app occupying its destination', (t) => {
  const f = fixture(t);
  const previous = path.join(f.lock, 'previous.app');
  mkdirSync(previous, { recursive: true });
  writeFileSync(path.join(previous, 'build'), '1');
  mkdirSync(f.app);
  writeFileSync(path.join(f.app, 'unverified'), 'leave in place');
  assert.equal(f.run(['native-open']).state, 'lifecycle_recovery_failed');
  assert.equal(readFileSync(path.join(previous, 'build'), 'utf8'), '1');
  assert.equal(readFileSync(path.join(f.app, 'unverified'), 'utf8'), 'leave in place');
  assert.equal(f.calls().includes('open'), false);
});

test('an old empty lock with an unrelated process can be retried', (t) => {
  const f = fixture(t);
  f.pin();
  mkdirSync(f.lock, { recursive: true });
  assert.equal(f.run(['native-install', '--yes'], {
    LEGACY_PROCESS: '42 /bin/bash /fixture path/unrelated.sh native-update --yes',
  }).state, 'launch_requested');
  assert.equal(existsSync(f.lock), false);
});
