/** The two tools as an agent meets them, in MCP and as `counterphase tool`, and the card that the person sees. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { INSTRUCTIONS } from '../server/mcp/tools.mjs';
import { algorithmActions } from '../src/places/algorithm/actions.js';
import { isPrivacyOrSafetyChange, privacyOrSafetyLabel, renderSuggestions } from '../src/places/algorithm/suggestions.js';
import { openSettings } from './agent-settings-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const SCRIPT = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
/** @returns {Promise<{ code: number, text: string }>} */
const tool = (dataDir, name, input = '', agent = 'Codex') => new Promise((resolve) => {
  const child = spawn(process.execPath, [SCRIPT, 'tool', name, '--agent', agent], { env: { PATH: process.env.PATH, COUNTERPHASE_DATA_DIR: dataDir } });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
  child.on('close', (code) => resolve({ code, text }));
  child.stdin.end(input);
});
async function approve({ page }, name) {
  await page.store.syncServer();
  await page.ask('/api/agents/approve', { id: page.state().server.agents.list.find((one) => one.name === name).id });
}

test('an agent looks, changes and suggests in MCP, and hears what the person still has to do', async (t) => {
  const app = await openSettings(t);
  const agent = connect(t, app.dataDir, { clientName: 'codex-mcp-client', isApproved: false });
  const first = await agent.call('list_settings');
  assert.deepEqual([first.isError, first.text], [true, NOT_APPROVED]);
  await approve(app, 'Codex');
  const { data, outside } = await agent.call('list_settings');
  const [now, ask, never] = Object.values(data);
  assert.match(outside, /Use the first word of a line as “setting”/);
  assert.ok(now.some((line) => /^appearance \(Light or dark\)\. .*Now: computer\. Values: computer, light, dark$/.test(line)), now[0]);
  assert.ok(ask.some((line) => /^keepItems \(Keep items for\).*Now: 7\. Values: 2, 3, 5, 7, 14, 30$/.test(line)));
  assert.ok(never.includes('whatAgentsRead (What your agent or AI may read, such as mail): Settings, Privacy, “What your agent may read”.'));
  assert.ok(JSON.stringify(data).length < 14_000, 'short enough for a small model');

  const answer = await agent.call('change_settings', { changes: [{ setting: 'appearance', value: 'Dark' }, { setting: 'Text size', value: 'large' }, { setting: 'keepItems', value: '14' }] });
  assert.equal(answer.isError, false, answer.text);
  assert.match(answer.outside, /Changed: appearance, textSize\. The person sees this in Counterphase and can undo it there\. Suggested, not changed: keepItems\. The person must accept it/);
  assert.deepEqual(answer.data.now, { appearance: 'dark', textSize: 'large' });
  const state = await app.sync();
  assert.deepEqual([state.readerScale, state.server.layout.suggestions[0].agent], ['large', 'Codex']);
  assert.deepEqual((await agent.call('page_settings')).data.waitingSuggestions, ['Change the setting keepItems']);

  const refused = await agent.call('change_settings', { changes: [{ setting: 'whatAgentsRead', value: 'everything' }] });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /Only the person can change this.*Nothing was changed\.$/);
  for (const changes of ['dark', [], [{ setting: 'appearance' }], [{ setting: 'appearance', value: true }], [{ setting: 'appearance', value: 'dark', by: 'person' }]]) assert.equal((await agent.call('change_settings', { changes })).isError, true);
});

test('`counterphase tool` does the same with one setting on each line', async (t) => {
  const app = await openSettings(t);
  const before = await tool(app.dataDir, 'list_settings');
  assert.notEqual(before.code, 0);
  assert.ok(before.text.includes(NOT_APPROVED), before.text);
  await approve(app, 'Codex');
  const answer = await tool(app.dataDir, 'change_settings', 'appearance: dark\nclocks: London, Tokyo\nweekStart: monday\n');
  assert.equal(answer.code, 0, answer.text);
  assert.match(answer.text, /Changed: appearance, clocks\..*Suggested, not changed: weekStart/);
  const state = await app.sync();
  assert.deepEqual(state.server.brief.choices.clocks.map(({ zone }) => zone), ['Europe/London', 'Asia/Tokyo']);
  const wrong = await tool(app.dataDir, 'change_settings', 'appearance: pink');
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.text, /appearance: Use one of: computer, light, dark/);
  assert.notEqual((await tool(app.dataDir, 'change_settings', 'make it dark')).code, 0);
});

test('the instructions name both tools and the three groups', () => {
  assert.match(INSTRUCTIONS, /use change_settings, and list_settings to see them all\. It changes in place: never open Settings on the page for it\. How it looks changes at once and can be undone; what it does or fetches is only suggested/);
  assert.match(INSTRUCTIONS, /are for the person alone/);
});

test('the card says what, from which value to which, and by whom, as plain text', () => {
  const html = renderSuggestions({ suggestions: [{ id: 4, setting: 'keepItems', title: 'Keep items for', note: 'Note.', value: 14, from: '7 days', to: '<b>14 days</b>', agent: '<i>Codex</i>' }] }, null);
  assert.match(html, /Suggested changes <span class="suggestions-sep" aria-hidden="true">·<\/span> <span class="suggestions-count">1<\/span>/);
  assert.match(html, /<strong>Keep items for<\/strong> <span class="suggestion-by">&lt;i&gt;Codex&lt;\/i&gt;<\/span>/);
  assert.match(html, /<span class="sr-only">Change Keep items for from 7 days to &lt;b&gt;14 days&lt;\/b&gt;<\/span>/);
  assert.match(html, /<span class="suggestion-from" aria-hidden="true">7 days<\/span> <span class="suggestion-arrow" aria-hidden="true">→<\/span> <span class="suggestion-val" aria-hidden="true">&lt;b&gt;14 days&lt;\/b&gt;<\/span>/);
  assert.doesNotMatch(html, />\s*(Now|Then)\s*</);
  assert.match(html, /class="suggestion-lock".*Less safe.*Note\./s);
  assert.match(html, /data-action="dismiss-suggestion" data-id="4".*Not now/);
  assert.match(html, /data-action="add-suggestion" data-id="4".*Change it/);
  assert.match(renderSuggestions({ suggestions: [{ id: 5, setting: 'notifications', title: 'Notifications', value: true, from: '', to: 'On' }] }, null), /<strong>Notifications<\/strong> <span class="suggestion-by">Your agent · in this browser<\/span>.*Change it/s);
});

test('Brief suggestions group into one section showing 2 then "N more", and privacy/safety-lowering changes always carry a lock line', () => {
  const list = [
    { id: 1, setting: 'mailPictures', title: 'Pictures in mail', value: 'load', from: 'Ask each time', to: 'Always show', note: 'Pictures load by themselves, which can tell senders you’ve read their mail.', agent: 'Codex' },
    { id: 2, setting: 'backups', title: 'Daily backup', value: false, from: 'On', to: 'Off', note: 'Counterphase will stop making a daily backup on this computer.', agent: 'Codex' },
    { id: 3, setting: 'updateCheck', title: 'Check for updates', value: false, from: 'On', to: 'Off', note: 'Counterphase will stop checking for new versions.', agent: 'Codex' },
  ];

  // Collapsed: one section, header "Suggested changes · 3", 2 rows shown, "1 more" button.
  const collapsed = renderSuggestions({ suggestions: list }, null, null, { view: { whole: [] } });
  assert.match(collapsed, /<h2 id="suggestions-title">Suggested changes <span class="suggestions-sep" aria-hidden="true">·<\/span> <span class="suggestions-count">3<\/span><\/h2>/);
  assert.equal((collapsed.match(/class="suggestion"/g) || []).length, 2, 'shows 2 rows before expanding');
  assert.match(collapsed, /<button type="button" class="more" data-action="show-whole" data-id="brief:suggestions">1 more<\/button>/);

  // Expanded: all 3 rows shown, no "more" button.
  const expanded = renderSuggestions({ suggestions: list }, null, null, { view: { whole: ['brief:suggestions'] } });
  assert.equal((expanded.match(/class="suggestion"/g) || []).length, 3, 'shows all 3 rows when expanded');
  assert.doesNotMatch(expanded, /data-action="show-whole"/);

  // Privacy/safety-lowering changes always render a lock line with Comms' verbatim label, even without a note.
  for (const [setting, value, title, expectedLabel] of [
    ['mailPictures', 'load', 'Pictures in mail', 'Less private'],
    ['backups', false, 'Daily backup', 'Less safe'],
    ['updateCheck', false, 'Check for updates', 'Less safe'],
    ['dictation', true, 'Dictation', 'Less private'],
    ['archiveButton', 'bin', 'Archive button and E', 'Less safe'],
    ['asksBeforeArchiving', false, 'Ask before archiving “Needs a reply”', 'Less safe'],
  ]) {
    assert.equal(isPrivacyOrSafetyChange(setting, value), true, `${setting}=${value}`);
    assert.equal(privacyOrSafetyLabel(setting, value), expectedLabel, `${setting}=${value} label`);
    const rowHtml = renderSuggestions({ suggestions: [{ id: 9, setting, title, value, from: 'Before', to: 'After', agent: 'Codex' }] }, null);
    assert.match(rowHtml, new RegExp(`<p class="suggestion-lock"><svg[^>]*>.*</svg><span><b class="suggestion-lock-tag">${expectedLabel}</b>`), `${setting}=${value} renders lock icon + ${expectedLabel}`);
  }

  // Non-lowering changes do not render a lock line.
  for (const [setting, value, title] of [
    ['mailPictures', 'ask', 'Pictures in mail'],
    ['backups', true, 'Daily backup'],
    ['updateCheck', true, 'Check for updates'],
    ['mailSignAs', 'Marc', 'Sign mail as'],
  ]) {
    assert.equal(isPrivacyOrSafetyChange(setting, value), false, `${setting}=${value}`);
    const rowHtml = renderSuggestions({ suggestions: [{ id: 10, setting, title, value, from: 'Before', to: 'After', note: 'Plain note.', agent: 'Codex' }] }, null);
    assert.doesNotMatch(rowHtml, /class="suggestion-lock"/, `${setting}=${value} has no lock line`);
  }
});

test('what each browser keeps is changed by the page itself, and a no of the browser leaves the card there', async (t) => {
  const app = await openSettings(t);
  const agent = await app.addAgent();
  await agent.set({ aiHelpsFind: 'off', notifications: 'on' });
  const { suggestions } = (await app.sync()).server.layout;
  assert.equal(app.page.state().find.startsItself, true);
  for (const { id } of suggestions) algorithmActions['add-suggestion']({ store: app.page.store, id });
  for (let n = 0; n < 100 && app.page.state().server.layout.suggestions.length > 1; n += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const state = await app.sync();
  assert.equal(state.find.startsItself, false);
  assert.deepEqual(state.server.layout.suggestions.map(({ setting }) => setting), ['notifications'], 'there are no notifications here');
});
