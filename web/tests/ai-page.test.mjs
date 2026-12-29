import test from 'node:test';
import assert from 'node:assert/strict';

import { renderUsage, whenText } from '../src/panel/aiUsage.js';
import { renderChoices, renderKeys } from '../src/places/settings/aiChoices.js';
import { renderAiNotice } from '../src/places/brief/views.js';
import { CODEX, OLLAMA, OPENAI, startAiPage } from './ai-page-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { showGlanceWidget } from './page-helpers.mjs';

const none = { calls: 0, cost: 0 };

test('empty AI windows and zero calls are hidden, and names are only text', () => {
  const usage = { ais: [{ id: 'claude', label: 'Claude Code', kind: 'plan', today: none, month: none }, { id: 'openai', label: '<b>OpenAI key', kind: 'key', today: none, month: none }, { id: 'ollama', label: 'Ollama', kind: 'local', today: none, month: none }], uses: [] };
  const html = renderUsage({ ...usage, dailyLimit: 24 });
  assert.doesNotMatch(html, /said what is left|say what is left/);
  assert.doesNotMatch(html, /Counterphase:/);
  assert.match(html, /No model requests recorded this month\./);
  assert.match(html, /Your automatic request limit still applies/);
  assert.doesNotMatch(renderUsage({ ...usage, dailyLimit: null }), /Your automatic request limit still applies/);
  assert.ok(!html.includes('%') && !html.includes('<progress') && !html.includes('<b>OpenAI'));
  const now = new Date(2026, 11, 14, 12).getTime();
  assert.deepEqual([2, 30, 24 * 10].map((hours) => whenText(now + hours * 3_600_000, now)), ['14:00', 'Tue 18:00', '24 December']);
});

test('a choice per job appears under Advanced when there are extra jobs, and a local one warns about non-local backup', () => {
  const options = [{ label: 'Codex', choice: CODEX, models: ['a', 'b'] }, { label: 'small:1b in Ollama', choice: OLLAMA, isLocal: true }];
  const one = renderChoices({ main: CODEX, for: {}, backup: null, uses: ['sorting'], options });
  assert.ok(!one.includes('id="ai-advanced"') && !one.includes('can only use a local backup'));
  const none = { main: null, for: {}, backup: null, uses: ['sorting'], options: [] };
  assert.match(renderChoices({ ...none, keys: { available: true } }), /Install and sign in to Claude Code or Codex[^]*Add an API key/);
  const onLinux = { ...none, programProblem: 'Install “bubblewrap”.', keys: { available: false, reason: 'No keyring.' } };
  assert.match(renderChoices(onLinux), /Install “bubblewrap”\.[^]*Ollama \(11434\) or LM Studio/);
  assert.match(renderKeys(onLinux), /No keyring\. So no key/);
  assert.doesNotMatch(renderKeys(onLinux), /<input/);
  const more = renderChoices({ main: CODEX, for: { brief: OLLAMA }, backup: CODEX, uses: ['sorting', 'brief', 'ask'], options });
  for (const use of ['main', 'sorting', 'brief', 'ask', 'backup']) assert.ok(more.includes(`data-use="${use}"`), use);
  assert.ok(more.includes('Roles that stay on this computer or your private network can only use a local backup.'));
  assert.match(renderChoices({ main: { ...OLLAMA, model: '<i>' }, for: {}, backup: null, uses: ['sorting'], options }), /&lt;i&gt;, not running/);
});

test('the Brief says in one line what happened and when it goes on, and nothing about a short break', () => {
  assert.match(renderAiNotice({ state: 'paused', message: 'x', notice: 'Used up. It goes on at 14:00.' }), /It goes on at 14:00/);
  assert.equal(renderAiNotice({ state: 'paused', message: 'No connection.' }), '');
  assert.equal(renderAiNotice({ state: 'ready', message: 'x' }), '');
});

test('the person chooses an AI, a backup and a key on the page', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const app = await startAiPage();
  const browser = await openBrowser();
  t.after(async () => { await browser.close(); await app.close(); });
  const page = await browser.page(app.server.url);
  await showGlanceWidget(page, 'Your AI');
  await page.until(() => document.querySelector('[data-widget="ai"]')?.innerText.includes('64% left'));
  const origin = await page.run(() => location.origin);
  await page.goTo(`${origin}/settings#ai.usage`);
  await page.until(() => document.querySelector('#setting-ai\\.usage .use')?.innerText.includes('72% left'));
  await page.goTo(`${origin}/settings#ai.use`);
  await page.click('#control-ai\\.use');
  await page.until(() => document.querySelector('#ai-use-main'));
  assert.deepEqual(await page.run(() => [...document.querySelector('#ai-use-main').options].map((one) => one.text)), ['Claude Code', 'Codex', 'small:1b in Ollama']);

  const choose = (selector, text) => page.run((css, label) => {
    const select = document.querySelector(css);
    select.value = [...select.options].find((one) => one.text === label).value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector, text);
  await choose('#ai-use-main', 'Codex');
  await page.until(() => document.querySelector('#ai-model-main')?.selectedOptions?.[0]?.text === 'gpt-6-luna' && document.querySelector('#ai-part-usage')?.innerText.includes('Codex'));
  await choose('#ai-use-backup', 'small:1b in Ollama');
  await page.until(() => document.querySelector('#ai-part-usage')?.innerText.includes('Your automatic request limit still applies'));
  const saved = await app.readConfig();
  assert.deepEqual([saved.ai, saved.aiBackup], [CODEX, OLLAMA]);

  const enter = async (key) => {
    await page.run(() => { document.querySelector('.ai-add-key').open = true; const select = document.querySelector('#ai-key-provider'); select.value = 'openai'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.run((value) => { document.querySelector('#ai-key-form [name=key]').value = value; }, key);
    await page.click('#ai-key-form [type=submit]');
  };
  await enter('wrong-key-123');
  await page.until(() => document.querySelector('.ai-request-problem')?.innerText.includes('Nothing was saved'));
  assert.equal(app.credentials.secrets.size, 0);
  await enter('invented-key-123');
  await page.until(() => document.querySelector('[data-remove-key="openai"]'));
  assert.equal(app.credentials.secrets.get('openai'), 'invented-key-123');
  assert.ok(!(await page.run(() => document.documentElement.outerHTML)).includes('invented-key-123'));
  await choose('#ai-use-backup', 'OpenAI key');
  await page.until(() => document.querySelector('#ai-budget'));
  await choose('#ai-budget', '$10');
  await page.until(() => document.querySelector('#ai-part-usage')?.innerText.includes('$10 for keys'));
  assert.deepEqual([(await app.readConfig()).aiBackup, (await app.readConfig()).aiBudget], [OPENAI, { monthly: 10 }]);
  assert.deepEqual(page.problems.filter((problem) => !problem.includes('400')), []);
});

test('Change limit focuses the daily selector beside its count when exhausted', { skip: NO_BROWSER, timeout: 30_000 }, async (t) => {
  const app = await startAiPage({ saved: { agentSortingBudget: 1 }, exhausted: true });
  const browser = await openBrowser();
  t.after(async () => { await browser.close(); await app.close(); });
  const page = await browser.page(app.server.url, { width: 900, height: 550 });
  const link = '[data-action="open-ai-daily"]';
  await page.until((selector) => Boolean(document.querySelector(selector)), link);
  const copy = 'Today’s limit is used. Items that still need sorting stay under Not sorted yet. Ask is counted separately.';
  for (const [width, height] of [[900, 550], [320, 500]]) {
    await page.resize(width, height);
    assert.deepEqual(await page.run((expectedCopy, selector) => {
      const notice = document.querySelector('.brief .notice-line.is-budget');
      return [
        notice.innerText.split(expectedCopy).length - 1,
        document.querySelector('.brief').textContent.split(expectedCopy).length - 1,
        document.querySelectorAll(selector).length,
        notice.scrollWidth <= notice.clientWidth + 1,
      ];
    }, copy, link), [1, 1, 1, true], `daily limit at ${width}px`);
  }
  await page.resize(900, 550);
  await page.click(link);
  await page.until(() => document.activeElement?.id === 'ai-sorting-budget');
  const result = await page.run(() => {
    const bounds = document.querySelector('.ai-dialog').getBoundingClientRect();
    return ['ai-sorting-budget', 'ai-daily-summary'].map((id) => {
      const node = document.getElementById(id);
      const rect = node.getBoundingClientRect();
      return { visible: rect.top >= bounds.top && rect.bottom <= bounds.bottom, value: node.value ?? node.textContent };
    });
  });
  assert.equal(result[0].visible && result[1].visible, true);
  assert.equal(result[0].value, 'custom:1');
  assert.equal(result[1].value, '1 of 1 automatic requests');
  await page.run(() => {
    const select = document.getElementById('ai-sorting-budget');
    select.value = 'low';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => /^[1-8] of 8 automatic requests$/.test(document.getElementById('ai-daily-summary')?.textContent));
  await page.click('#ai-close');
  await page.until((selector) => !document.querySelector(selector), link);
});
