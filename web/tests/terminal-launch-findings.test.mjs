import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const PORT = '4980';

async function home(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-launch-'));
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, COUNTERPHASE_DATA_DIR: path.join(dir, 'data'), COUNTERPHASE_PORT: PORT, COUNTERPHASE_NO_OPEN: '1' };
  const run = (...args) => execFileSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    try { run('stop'); } catch {}
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, env, run };
}

test('stop: says how to stop after open, stops only this data folder, and says when nothing runs', async (t) => {
  const { run } = await home(t);
  assert.equal(run('stop'), 'Counterphase is not running.\n');
  const opened = run('open');
  assert.match(opened, /Counterphase is running at http:\/\/127\.0\.0\.1:\d+\/\. To stop it:\n  COUNTERPHASE_DATA_DIR=".*" node ".*counterphase\.mjs" stop\n/);
  assert.equal(run('stop'), 'Counterphase has stopped.\n');
  assert.equal(run('stop'), 'Counterphase is not running.\n');
});

test('first run: step 2 can be skipped, and the empty Feed says how to add sources', async () => {
  const { renderStories } = await import('../src/places/feed/story-view.js');
  const server = (checks) => ({ isServerMode: true, section: 'feed', query: '', server: { checks }, visibleItems: [], items: [], feed: {}, view: {} });
  assert.match(renderStories(server([])), /No sources yet[^]*Add a source here, or later in Settings, under Sources\./);
  assert.match(renderStories(server([{ type: 'feed', title: 'Garden Post', state: 'failed', succeededAt: null }])), /Nothing yet\. Garden Post does not answer at the moment\./);
  assert.match(renderStories(server([{ type: 'feed', title: 'Garden Post', state: 'ok', succeededAt: 1 }])), /No items to show/);
});

test('Ctrl+C: a prompt says nothing was changed, and setup leaves no server or temporary folder', async (t) => {
  const { SetupInterrupted } = await import('../server/setup-terminal.mjs');
  assert.equal(new SetupInterrupted().name, 'SetupInterrupted');

  const { dir, env, run } = await home(t);
  const child = spawn(process.execPath, [CLI, 'setup'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stderr.on('data', (chunk) => { said += chunk; });
  const ended = new Promise((resolve) => child.once('exit', resolve));
  const isStarting = () => fs.readdir(dir).then((names) => names.some((name) => name.startsWith('counterphase-start-')));
  while (!(await isStarting())) await new Promise((resolve) => setTimeout(resolve, 2));
  child.kill('SIGINT');
  assert.equal(await ended, 130);
  assert.equal(said, '\nStopped. Nothing was changed.\n');
  assert.equal(await isStarting(), false);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(run('stop'), 'Counterphase is not running.\n');
});

test('without an AI, step 2 does not promise a Brief', async () => {
  const { renderStart } = await import('../src/places/start/views.js');
  const start = (more) => ({
    isOpen: true, isReady: true, problem: '', lookupProblem: '', way: 'steps', step: 'sources', use: {}, followed: [], topics: [], chosen: [], named: [], added: [], off: [], newest: {}, asks: [],
    openedBy: null, ai: { options: [], chosen: null }, ...more,
  });
  const page = (more) => renderStart({ start: start(more), server: {}, items: [] });
  assert.match(page({}), /data-action="start-skip-sources">Skip for now</);
  assert.match(page({ withoutAi: true, followed: ['x'] }), /Your Feed is ready\. A Brief needs an AI, which you can add in Settings\./);
});

test('update pop-up: the command wraps inside its box, beside a Copy button', async () => {
  const css = await fs.readFile(new URL('../src/frame/banners.css', import.meta.url), 'utf8');
  assert.match(css, /\.upd-pop-cmd code \{[^}]*white-space: pre-wrap; overflow-wrap: anywhere;/);
  const { renderTopBarUpdateNotice } = await import('../src/frame/banners.js');
  const page = (copied) => renderTopBarUpdateNotice({ server: { updates: { showBanner: true, availableVersion: '9.0.0', command: '"/a long folder/bin/counterphase" update' } }, updates: { showCommand: true, copied } });
  assert.match(page(false), /data-action="update-copy">Copy</);
  assert.match(page(true), /data-action="update-copy">Copied</);
});

test('uninstall: names saved passwords only when there are some, and says how to delete the data later', async (t) => {
  const { INSTALLER_WORDS } = await import('../../packaging/plugin/installer.mjs');
  const { hasSavedSecrets } = await import('../server/commands/delete-data.mjs');
  const none = INSTALLER_WORDS.uninstalledKept('/data', 'darwin', false);
  assert.equal(none, 'Counterphase is removed. Your data is still in:\n  /data\nTo delete it later, remove that folder.');
  assert.match(INSTALLER_WORDS.uninstalledKept('/data', 'darwin', true), /are still in macOS Keychain/);
  assert.equal(INSTALLER_WORDS.howToRemove, 'Nothing was changed. To remove Counterphase, run this again with --yes.');
  const { dir } = await home(t);
  const credentials = { service: 'test', has: async () => false };
  assert.equal(await hasSavedSecrets({ dataDir: dir, credentials }), false);
  assert.equal(await hasSavedSecrets({ dataDir: dir, credentials: { ...credentials, has: async (name) => name === 'openai' } }), true);
});

test('AI step: says where the app and the model run, and does not claim nothing was found when a sign-in is unconfirmed', async () => {
  const { renderStart } = await import('../src/places/start/views.js');
  const claude = { label: 'Claude Code', choice: { type: 'cli', cli: 'claude', model: 'default' }, signedIn: true, models: ['haiku', 'sonnet'] };
  const page = (ai) => renderStart({ start: { isOpen: true, isReady: true, problem: '', way: 'steps', step: 'welcome', use: {}, followed: [], topics: [], chosen: [], named: [], added: [], off: [], newest: {}, asks: [], openedBy: null, hasLookedForAi: true, ai }, server: {}, items: [] });
  assert.match(page({ options: [claude], chosen: claude.choice }), /The app runs on this (Mac|computer)\. Claude runs in the cloud\./);
  assert.match(page({ options: [{ ...claude, signedIn: false }], chosen: null }), /No model is ready yet\.[^]*sign-in could not be confirmed/);
});

test('help, status and version: the person first, within 80 columns, and one short help for mistakes', async (t) => {
  const { run, env } = await home(t);
  const help = run('--help');
  assert.match(help, /counterphase open [^]*counterphase stop [^]*For agents:[^]*counterphase mcp /);
  assert.ok(help.split('\n').filter((line) => !line.startsWith('Run it as:')).every((line) => line.length <= 80), help);
  assert.doesNotMatch(help, /counterphase rollback/);
  assert.match(run('status'), /^Counterphase is not running\.\nVersion: \d+\.\d+\.\d+\nData folder: .*data\n$/);
  assert.equal(run('--version'), run('version'));
  const mistake = (arg) => spawnSync(process.execPath, [CLI, arg], { env, encoding: 'utf8' }).stderr;
  assert.equal(mistake('frobnicate').replace('Unknown command.', ''), mistake('--frobnicate').replace('Unsupported option.', ''));
});

test('old tab and offline notices give the command for the way this copy was started', async () => {
  const { commandFor } = await import('../server/command-words.mjs');
  const { renderBrowserStatus } = await import('../src/places/settings/browserDialog.js');
  assert.equal(commandFor('open', { env: { COUNTERPHASE_LAUNCHER: '/a b/bin/counterphase' } }), '"/a b/bin/counterphase" open');
  assert.match(commandFor('open', { env: {} }), /^node ".*counterphase\.mjs" open$/);
  assert.match(renderBrowserStatus({ count: 0, isRemembered: false, days: 30 }, 'x open'), /ask your agent, or run: x open/);
});
