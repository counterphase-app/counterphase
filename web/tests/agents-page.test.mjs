/** The page: one line in the Brief for a new agent, and approving, renaming, muting and removing one in Settings. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import { renderAgents, renderNewAgents } from '../src/places/agents/views.js';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';

const AT = Date.UTC(2026, 11, 13, 12);
const agent = (more = {}) => ({ id: 'a1', name: 'Codex', program: 'Codex', place: '~/.codex', state: 'approved', isMuted: false, since: AT, approvedAt: AT, lastUsedAt: AT, ...more });
const stateWith = (list, work = {}) => ({ server: { agents: list && { list } }, agentWork: { busyId: '', renamingId: '', error: '', ...work } });
const SHOTS = process.env.COUNTERPHASE_SHOTS;

async function introduce({ dataDir, origin }, program, place) {
  const { controlToken } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  const key = crypto.randomBytes(32).toString('base64url');
  const response = await fetch(origin + CONTROL_AGENT_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ program, place }) });
  assert.equal(response.status, 200);
}

test('names and folders are only ever text', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const list = [agent({ name: evil, program: evil, place: evil }), agent({ id: 'a2', state: 'waiting', name: evil, place: evil }), agent({ id: 'a3', state: 'removed', name: evil, removedAt: AT })];
  for (const html of [renderNewAgents(stateWith(list)), renderAgents(stateWith(list, { renamingId: 'a1', error: evil }))]) {
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img/);
  }
});

test('the Brief has one line for new agents, and an older server shows nothing', () => {
  assert.equal(renderNewAgents(stateWith(null)), '');
  assert.equal(renderNewAgents(stateWith([agent(), agent({ state: 'removed', removedAt: AT })])), '');
  assert.match(renderNewAgents(stateWith([agent({ state: 'waiting' })])), /Codex waits for your approval\. Until then it can read and change nothing\./);
  assert.match(renderNewAgents(stateWith([agent({ state: 'waiting' }), agent({ id: 'a2', state: 'waiting' })])), /2 agents wait for your approval/);
  assert.match(renderAgents(stateWith([agent({ state: 'waiting' })])), /Not approved yet, so it can read and change nothing\. First asked [\s\S]*Remove<[\s\S]*Approve</);
  const lost = stateWith([agent({ state: 'waiting' })]);
  lost.server.agents.lostAt = AT;
  assert.match(renderAgents(lost), /list of agents was damaged/);
  assert.match(renderAgents(stateWith([])), /None yet/);
});

test('the line in the Brief leads to Settings, and Approve there lets the agent in', { skip: NO_BROWSER }, async (t) => {
  const app = await openNewServer(t);
  await introduce(app, 'Claude Code', '~/.claude');
  await introduce(app, 'Codex', '~/.codex');
  const page = await openNewPage(t, app);
  await page.until(() => document.body.innerText.includes('2 agents wait for your approval.'));
  await page.click('[data-action="open-setting"][data-id="privacy.connected"]');
  await page.until(() => document.querySelectorAll('.agent-list [data-action="approve-agent"]').length === 2);
  await page.click('.agent-list [data-action="approve-agent"][aria-label$="Claude Code"]');
  await page.until(() => document.querySelectorAll('.agent-list [data-action="approve-agent"]').length === 1 && /Approved /.test(document.querySelector('.agent-list').innerText));
  assert.deepEqual(page.problems, []);
});

test('approve, rename, mute, remove and let back in, with the keyboard, on a phone and with large text', { skip: NO_BROWSER }, async (t) => {
  const app = await openNewServer(t);
  await introduce(app, 'Claude Code', '~/.claude');
  await introduce(app, 'Codex', '~/a-folder-with-a-very-long-name/that-goes-on-and-on-without-a-single-space/codex');
  const page = await openNewPage(t, app);
  const shot = async (name) => SHOTS && page.picture(path.join(SHOTS, `${name}.png`));
  await page.goTo(`${app.origin}/settings#privacy.connected`);
  await page.until(() => document.querySelector('.agent-list'));
  await shot('settings-1440');
  await page.click('.agent-list [data-action="approve-agent"][aria-label$="Claude Code"]');
  await page.until(() => document.querySelectorAll('.agent-list [data-action="approve-agent"]').length === 1);
  await page.run(() => document.querySelector('[data-action="name-agent"][aria-label$="Claude Code"]').focus());
  await page.press('Enter');
  await page.until(() => document.activeElement?.id === 'agent-name');
  await page.run(() => { document.getElementById('agent-name').value = 'codex'; });
  await page.press('Enter');
  await page.until(() => /already has that name/.test(document.querySelector('#agent-name-error')?.textContent));
  await shot('settings-rename');
  await page.run(() => { document.getElementById('agent-name').value = '<b>Work</b>'; });
  await page.press('Enter');
  await page.until(() => [...document.querySelectorAll('.agent-about b')].some((one) => one.textContent === '<b>Work</b>'));
  await page.until(() => document.activeElement?.id.startsWith('agent-rename-'));

  await page.click('[id^="agent-mute-"]');
  await page.until(() => document.querySelector('[id^="agent-mute-"]')?.getAttribute('aria-checked') === 'true');
  await page.click('[data-action="remove-agent"]');
  await page.until(() => document.querySelector('.agent-list .is-off'));
  for (const [width, height, isDark] of [[390, 844, false], [390, 844, true], [1440, 900, true]]) {
    await page.resize(width, height);
    await page.media({ 'prefers-color-scheme': isDark ? 'dark' : 'light' });
    assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth), `${width} is too wide`);
    await shot(`settings-${width}-${isDark ? 'dark' : 'light'}`);
  }
  await page.resize(390, 844);
  await page.run(() => { document.documentElement.style.fontSize = '200%'; });
  assert.ok(await page.run(() => [...document.querySelectorAll('.agent-list *')].every((one) => one.getBoundingClientRect().right <= window.innerWidth + 1)), 'Large text does not fit');
  await page.run(() => document.querySelector('.agent-list').scrollIntoView({ block: 'start' }));
  await shot('settings-390-large');
  // The message at the bottom can be in front of it.
  await page.run(() => document.querySelector('.is-off [data-action="approve-agent"]').scrollIntoView({ block: 'center' }));
  await page.click('.is-off [data-action="approve-agent"]');
  await page.until(() => !document.querySelector('.agent-list .is-off'));
  assert.deepEqual(page.problems.filter((text) => !/409 .*\/api\/agents\/rename/.test(text)), []);
});
