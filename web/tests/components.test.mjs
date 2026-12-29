import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseCustomizationConfig, DEFAULT_SECTION_IDS, LIVE_DEFAULT_SECTION_IDS, SERVER_DEFAULT_SECTION_IDS } from '../src/state/customization.js';

const cli = fileURLToPath(new URL('../components.mjs', import.meta.url));
function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('component discovery distinguishes both web modes and the pairing-only phone', () => {
  const { targets } = JSON.parse(run().stdout);
  assert.deepEqual(targets.demo.sections, DEFAULT_SECTION_IDS);
  assert.deepEqual(targets.live.sections, LIVE_DEFAULT_SECTION_IDS);
  assert.equal(targets.iphone.sections, null);
  assert.match(targets.iphone.pairing, /iPhone & Devices/);
});

test('discovery and help separate the available demo from the unreleased live reader and iPhone pairing', () => {
  const { targets } = JSON.parse(run().stdout);
  assert.deepEqual(Object.fromEntries(Object.entries(targets).map(([id, t]) => [id, t.availability])),
    { server: 'available', demo: 'available', live: 'unreleased', iphone: 'unreleased' });
  assert.match(targets.server.summary, /Real public feeds.*No Mac app needed\. Tested on macOS only/);
  assert.deepEqual(targets.server.sections, SERVER_DEFAULT_SECTION_IDS);
  assert.match(targets.demo.summary, /sample content.*No Mac app needed/);
  assert.match(targets.live.summary, /Not in a released Mac app yet/);
  assert.match(targets.iphone.summary, /Not released yet/);
  assert.ok(!targets.demo.requires.some((item) => /Mac|iPhone/.test(item)));
  for (const id of ['live', 'iphone']) assert.ok(targets[id].requires.some((item) => /development build/.test(item)), id);
  assert.ok(!targets.iphone.requires.some((item) => /reader/i.test(item)));
  const help = run('--help').stdout;
  for (const target of Object.values(targets)) assert.ok(help.includes(target.summary));
});

test('manifests, skill, README and live reader help never present unreleased features as available', async () => {
  const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
  const codex = JSON.parse(await read('.codex-plugin/plugin.json'));
  const agy = JSON.parse(await read('.antigravity-plugin/plugin.json'));
  const claude = JSON.parse(await read('.claude-plugin/plugin.json'));
  for (const { description } of [codex, agy, claude]) {
    assert.match(description, /^Read your feeds, mail and calendar .* or try a demo with sample content\. No Mac app needed\./);
    assert.match(description, /Mac live reader and iPhone pairing are separate and not yet released/);
  }
  assert.match(codex.interface.shortDescription, /feeds, mail and calendar/);
  // A prompt that asks for mail can only be a demo.
  for (const prompt of codex.interface.defaultPrompt) if (/mail/i.test(prompt)) assert.match(prompt, /demo/);

  const skill = await read('skills/counterphase-web/SKILL.md');
  assert.match(skill, /^description: .*local Counterphase browser demo.*separate, unreleased Mac live reader and iPhone pairing/m);
  assert.match(skill, /^- For iPhone setup, say that pairing is not released yet and is separate/m);
  assert.match(skill, /^- For the Mac live reader, say that it is not in a released Mac app yet/m);

  assert.match(skill, /Never ask for, accept or repeat an API key, password or token in the chat/);
  assert.match(skill, /sign in to mail and calendars on the page\. Never ask for a password, and decide nothing about accounts or privacy/);

  const readme = await read('README.md');
  assert.match(readme, /^\| \*\*Real feeds\*\* .*\| Available.*tested on macOS only/m);
  // Provider terms: never advertise use of someone's AI subscription.
  for (const file of ['README.md', 'server/setup-engine.mjs', 'server/setup-terminal.mjs', '.claude-plugin/plugin.json']) {
    assert.doesNotMatch(await read(file), /(uses?|using|with) (your|their) (claude|codex|chatgpt|google|ai)?\s*subscription/i, file);
  }
  assert.match(readme, /^\| \*\*Local demo\*\* \| Sample items only \| Available/m);
  assert.match(readme, /^\| \*\*Mac live reader\*\* .*\| Not in a released Mac app yet \|/m);
  assert.match(readme, /^\| \*\*iPhone pairing\*\* .*\| Not released yet \|/m);
  assert.match(readme, /^## Local live reader.*\n\n\*\*Not in a released Mac app yet\.\*\*/m);

  const help = spawnSync(process.execPath, [fileURLToPath(new URL('../live-reader.mjs', import.meta.url)), '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /No released Mac app includes/);
});

test('ordered layouts round-trip through the browser validator without filling unspecified preferences', () => {
  const demo = run('demo', 'note', 'today', '--interest', 'quiet software', '--theme', 'mocha');
  const config = parseCustomizationConfig(demo.stdout);
  assert.deepEqual(config.sections, ['note', 'today']);
  assert.deepEqual(config.interests, ['quiet software']);
  assert.equal(config.theme, 'mocha');
  const live = run('live', 'mail', 'reading');
  assert.equal(Object.hasOwn(JSON.parse(live.stdout), 'theme'), false);
  assert.deepEqual(parseCustomizationConfig(live.stdout, { allowedSectionIds: LIVE_DEFAULT_SECTION_IDS }).sections, ['mail', 'reading']);
});

test('reject unsupported compositions without output or echoing inputs', () => {
  for (const args of [['live','note'], ['demo','mail','mail'], ['iphone','mail'], ['demo','reading','--theme','invalid'], ['__proto__','mail']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.ok(!result.stderr.includes(args.at(-1)));
  }
});
