import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { renderAiSettings } from '../src/places/settings/aiSettings.js';
import { createXModule } from '../server/modules/x/index.mjs';
import {
  addPeopleToList,
  addTopicToList,
  MAX_PEOPLE,
  MAX_TOPICS,
  missingToEnable,
  renderXSettings,
  saveXChanges,
} from '../src/places/settings/xSettings.js';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

const skip = NO_BROWSER;
const SHOTS = process.env.X_SHOTS;

const baseStatus = {
  enabled: false,
  hasKey: false,
  hasConsent: false,
  consentStatement: 'Your favourite X accounts, topics and a date range are sent to xAI (api.x.ai), which searches X and bills your xAI API key.',
  people: ['ada', 'bo'],
  topics: [{ id: 'g1', query: 'UK heat pumps', label: 'Heat pumps', enabled: true }],
  budget: { month: '2026-12', limitUsd: 15, spentUsd: 0, remainingUsd: 15, share: 0, isWarning: false, isStopped: false, runs: 0 },
  estimate: { batches: 1, topics: 1, runsPerDay: 4, perCycleUsd: 0.35, perDayUsd: 0.7, perMonthUsd: 21 },
  lastError: null,
};

test('renderXSettings renders off, stored-key, keyProblem, warning, stop states and escapes hostile strings', () => {
  const offHtml = renderXSettings(baseStatus);
  assert.ok(offHtml.includes('<h2 id="x-dialog-title">X</h2>'));
  assert.ok(offHtml.includes('Load exact posts from X'));
  assert.ok(!offHtml.includes('Posts appear in Grok’s wording.'));
  assert.ok(offHtml.includes('placeholder="@name"'));
  assert.ok(offHtml.includes('aria-label="Remove @ada"'));
  assert.ok(offHtml.includes('aria-label="Remove UK heat pumps"'));
  assert.ok(offHtml.includes('Your accounts and topics would cost about $21.00 a month ($0.70 a day) at two look-ups a day'));
  assert.ok(offHtml.includes('Your limit is $15 a month.'));
  assert.ok(offHtml.includes('Spent so far this month: $0.00 · $15.00 left of your $15 limit.'));
  assert.ok(offHtml.includes('id="x-consent"'));
  assert.doesNotMatch(offHtml, /id="x-consent"[^>]*checked/, 'consent box is never ticked by the page');
  assert.ok(offHtml.includes('id="x-save" disabled>Switch on</button>'));
  assert.ok(offHtml.includes('id="x-cancel">Cancel</button>'));
  assert.ok(!offHtml.includes('id="x-close"'), 'no Close button');
  assert.ok(!offHtml.includes('id="x-refresh"'), 'no running controls while off');
  assert.ok(!offHtml.includes('id="x-disable"'));
  assert.ok(!offHtml.includes('id="x-remove-all"'));
  assert.ok(!offHtml.includes('id="x-spent"'));

  const pausedWithConsent = renderXSettings({ ...baseStatus, enabled: false, hasKey: true, hasConsent: true });
  assert.ok(pausedWithConsent.includes('Saved in the password store of this computer.'));
  assert.ok(pausedWithConsent.includes('id="x-replace-key">Replace</button>'));
  assert.doesNotMatch(pausedWithConsent, /id="x-key-input"/);
  assert.match(pausedWithConsent, /No lookups recorded this month/);
  assert.doesNotMatch(pausedWithConsent, /id="x-consent"[^>]*checked/, 'consent box stays unticked even when previously accepted');

  const noStore = renderXSettings({ ...baseStatus, keyProblem: 'No <keyring>.' });
  assert.match(noStore, /No &lt;keyring&gt;\. So no key can be added/);
  assert.doesNotMatch(noStore, /x-key-input/);

  const warnHtml = renderXSettings({
    ...baseStatus,
    enabled: true,
    hasKey: true,
    hasConsent: true,
    budget: { ...baseStatus.budget, spentUsd: 12, share: 0.8, isWarning: true, runs: 1 },
  });
  assert.ok(warnHtml.includes('80% of your monthly X limit'));
  assert.ok(warnHtml.includes('No xAI cost recorded for 1 lookup'));
  assert.ok(warnHtml.includes('id="x-save">Save</button>'));
  assert.ok(warnHtml.includes('id="x-refresh">Check now</button>'));
  assert.ok(warnHtml.includes('id="x-disable">Pause</button>'));
  assert.ok(warnHtml.includes('id="x-remove-all">Remove X</button>'));

  const stopHtml = renderXSettings({
    ...baseStatus,
    enabled: true,
    hasKey: true,
    hasConsent: true,
    people: ['ada'],
    topics: [{ id: 'g1', query: '<img src=x onerror=1>', label: '', enabled: true }],
    budget: { ...baseStatus.budget, spentUsd: 15, share: 1, isStopped: true, runs: 5 },
    lastError: '<script>alert(1)</script>',
  });
  assert.ok(stopHtml.includes('Your monthly X limit has been reached'));
  assert.ok(!stopHtml.includes('<script>'), 'Hostile error text is HTML-escaped');
  assert.ok(!stopHtml.includes('<img '), 'Hostile topic text is HTML-escaped');
});

test('X and Your AI show the same UTC app usage and disclose partial cost coverage', () => {
  const x = {
    ...baseStatus,
    budget: { ...baseStatus.budget, spentUsd: 0.20, reportedUsd: 0.0000123456, reportedRuns: 1, runs: 2 },
  };
  const aiHtml = renderAiSettings({ status: { state: 'none' }, learnt: [], failed: 0, x });
  assert.match(aiHtml, /id="ai-part-usage"/);
  for (const html of [renderXSettings(x), aiHtml]) {
    assert.match(html, /Counterphase’s X lookups · 2026-12 \(UTC\)/);
    assert.match(html, /USD 0\.0000123456<\/strong> reported by xAI · 1 of 2 lookups with a recorded cost/);
    assert.match(html, /For your account balance, see .*xAI Console/);
    assert.doesNotMatch(html, /USD 0\.20/);
  }
});

test('people and topics lists handle pasting, duplicates, case, invalid names and limits', () => {
  const first = addPeopleToList([], '@Ada, bo https://x.com/claire/status/9 @ADA');
  assert.deepEqual(first.people, ['Ada', 'bo', 'claire']);
  assert.equal(first.added, 3);
  assert.equal(first.remaining, '');
  assert.equal(first.error, '');

  const badSingle = addPeopleToList(first.people, 'bad!handle');
  assert.deepEqual(badSingle.people, ['Ada', 'bo', 'claire']);
  assert.equal(badSingle.remaining, 'bad!handle');
  assert.match(badSingle.error, /letters, numbers and _/);

  const mixed = addPeopleToList(first.people, '@dan, https://example.com/nope, @BO');
  assert.deepEqual(mixed.people, ['Ada', 'bo', 'claire', 'dan']);
  assert.equal(mixed.remaining, 'https://example.com/nope');
  assert.match(mixed.error, /not an X link/);

  const fullPeople = Array.from({ length: MAX_PEOPLE }, (_, i) => `user${i}`);
  const overPeople = addPeopleToList(fullPeople, '@extra');
  assert.equal(overPeople.people.length, MAX_PEOPLE);
  assert.equal(overPeople.remaining, '@extra');
  assert.equal(overPeople.error, 'None added, as the limit is 100 people.');

  const t1 = addTopicToList([], '  UK   heat pumps  ');
  assert.deepEqual(t1.topics, ['UK heat pumps']);
  assert.equal(t1.remaining, '');
  const tDup = addTopicToList(t1.topics, 'uk heat pumps');
  assert.deepEqual(tDup.topics, ['UK heat pumps']);
  assert.equal(tDup.added, 0);
  assert.equal(tDup.remaining, '');

  const fullTopics = Array.from({ length: MAX_TOPICS }, (_, i) => `Topic ${i}`);
  const overTopics = addTopicToList(fullTopics, 'One too many');
  assert.equal(overTopics.topics.length, MAX_TOPICS);
  assert.equal(overTopics.remaining, 'One too many');
  assert.match(overTopics.error, /at most 12 topics/);
});

test('addPeopleToList strips markdown and rich-text noise and handles the 83-item one-line paste', () => {
  const formatted = addPeopleToList(
    [],
    '@alpha\\_, @*BetaName, @**gamma**, @delta*, _epsilon_, @_zeta_, @eta_theta, `@iota`, ~~@kappa~~, <https://x.com/lambda>, "@mu", @nu., @xi;, @omicron), [Pi Person](https://x.com/pi_person)',
  );
  assert.deepEqual(formatted.people, [
    'alpha_', 'BetaName', 'gamma', 'delta', 'epsilon', 'zeta', 'eta_theta',
    'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'omicron', 'pi_person',
  ]);
  assert.equal(formatted.added, 15);
  assert.equal(formatted.remaining, '');
  assert.equal(formatted.error, '');

  // 83 synthetic handles on one comma-separated line, including the four refused patterns.
  const line83 = [
    '@user_a\\_',
    '@*UserB',
    '@**userc**',
    '@userd*',
    ...Array.from({ length: 79 }, (_, i) => `@synth_${i + 1}`),
  ].join(', ');
  const res83 = addPeopleToList([], line83);
  assert.equal(res83.people.length, 83);
  assert.equal(res83.added, 83);
  assert.equal(res83.remaining, '');
  assert.equal(res83.error, '');
  assert.deepEqual(res83.people.slice(0, 4), ['user_a_', 'UserB', 'userc', 'userd']);
});

test('addPeopleToList handles 40 mixed items, duplicates, per-item reasons and overflow counts', () => {
  const mixed40 = [
    ...Array.from({ length: 10 }, (_, i) => `@line_${i + 1}`),
    ...Array.from({ length: 10 }, (_, i) => `• @bullet_${i + 1}`),
    ...Array.from({ length: 10 }, (_, i) => `https://x.com/link_${i + 1};`),
    ...Array.from({ length: 10 }, (_, i) => `[Person ${i + 1}](https://x.com/md_${i + 1})`),
  ].join('\n');
  const res40 = addPeopleToList([], mixed40);
  assert.equal(res40.people.length, 40);
  assert.equal(res40.added, 40);
  assert.equal(res40.remaining, '');
  assert.equal(res40.error, '');

  // Duplicates are skipped silently; only invalid items remain with short reasons.
  const dupAndBad = addPeopleToList(['line_1'], '@LINE_1, @**line_1**, @foo-bar, https://example.com/nope, https://x.com/home, https://x.com/');
  assert.deepEqual(dupAndBad.people, ['line_1']);
  assert.equal(dupAndBad.added, 0);
  assert.equal(dupAndBad.remaining, '@foo-bar, https://example.com/nope, https://x.com/home, https://x.com/');
  assert.equal(
    dupAndBad.error,
    'Not added: @foo-bar (only letters, numbers and _), https://example.com/nope (not an X link), https://x.com/home (not an account page), https://x.com/ (use a link like x.com/name)',
  );

  // Overflow reports how many were added and how many did not fit.
  const almostFull = Array.from({ length: MAX_PEOPLE - 2 }, (_, i) => `member_${i}`);
  const overflow = addPeopleToList(almostFull, '@fit_1, @fit_2, @over_1, @over_2, @over_3');
  assert.equal(overflow.people.length, MAX_PEOPLE);
  assert.equal(overflow.added, 2);
  assert.equal(overflow.remaining, '@over_1, @over_2, @over_3');
  assert.equal(overflow.error, 'Added 2. 3 couldn’t be added. You can follow up to 100 accounts.');

  const overflowOne = addPeopleToList(almostFull, '@fit_1, @fit_2, @over_1');
  assert.equal(overflowOne.added, 2);
  assert.equal(overflowOne.remaining, '@over_1');
  assert.equal(overflowOne.error, 'Added 2. 1 couldn’t be added. You can follow up to 100 accounts.');
});

test('missingToEnable explains what is left in plain words', () => {
  const off = { enabled: false, hasKey: false, keyProblem: '' };
  assert.equal(missingToEnable(off, { people: [], topics: [], key: '', consent: false }), 'Still needed: a person or topic, your xAI key and your agreement.');
  assert.equal(missingToEnable(off, { people: ['ada'], topics: [], key: '', consent: false }), 'Still needed: your xAI key and your agreement.');
  assert.equal(missingToEnable(off, { people: ['ada'], topics: [], key: 'xai-1', consent: false }), 'Tick the agreement box.');
  assert.equal(missingToEnable(off, { people: [], topics: [], key: 'xai-1', consent: true }), 'Add at least one person or topic.');
  assert.equal(missingToEnable(off, { people: ['ada'], topics: [], key: '', consent: true }), 'Enter your xAI key.');
  assert.equal(missingToEnable(off, { people: ['ada'], topics: [], key: 'xai-1', consent: true }), '');
  assert.equal(missingToEnable({ enabled: false, hasKey: true }, { people: [], topics: ['heat'], key: '', consent: true }), '');
  assert.equal(missingToEnable({ enabled: true, hasKey: true }, { people: [], topics: [], key: '', consent: false }), '');
});

test('saveXChanges runs in order and does not repeat finished steps after a failure', async () => {
  const calls = [];
  let failLimitOnce = true;
  let serverState = {
    ...baseStatus,
    people: ['old'],
    topics: [{ id: 'g-old', query: 'Old topic', label: '', enabled: true }],
    hasKey: false,
    enabled: false,
    budget: { ...baseStatus.budget, limitUsd: 15 },
  };
  const call = async (pathname, payload) => {
    calls.push([pathname, payload]);
    if (pathname === '/api/x/people') serverState = { ...serverState, people: [...payload.handles] };
    else if (pathname === '/api/x/topic-remove') serverState = { ...serverState, topics: serverState.topics.filter((t) => t.id !== payload.id) };
    else if (pathname === '/api/x/topic-add') serverState = { ...serverState, topics: [...serverState.topics, { id: `g-${payload.query}`, query: payload.query, label: '', enabled: true }] };
    else if (pathname === '/api/x/key') serverState = { ...serverState, hasKey: true };
    else if (pathname === '/api/x/limit') {
      if (failLimitOnce) {
        failLimitOnce = false;
        throw new Error('Choose a monthly limit between $1 and $500.');
      }
      serverState = { ...serverState, budget: { ...serverState.budget, limitUsd: payload.limitUsd } };
    } else if (pathname === '/api/x/enable') serverState = { ...serverState, enabled: true, hasConsent: true };
    return structuredClone(serverState);
  };

  const draft = {
    people: ['ada', 'bo'],
    topics: ['UK heat pumps'],
    key: 'xai-stand-in-key',
    replacingKey: false,
    limitText: '0',
    consent: true,
  };

  let firstErr;
  try {
    await saveXChanges({ status: structuredClone(serverState), draft, call });
  } catch (err) {
    firstErr = err;
  }
  assert.ok(firstErr);
  assert.equal(firstErr.message, 'Choose a monthly limit between $1 and $500.');
  assert.equal(firstErr.changed, true);
  assert.equal(draft.key, '', 'saved key is cleared so it is not sent twice');
  assert.deepEqual(
    calls.map(([p]) => p),
    ['/api/x/people', '/api/x/topic-remove', '/api/x/topic-add', '/api/x/key', '/api/x/limit'],
  );

  calls.length = 0;
  draft.limitText = '25';
  const retry = await saveXChanges({ status: firstErr.status, draft, call });
  assert.equal(retry.status.enabled, true);
  assert.equal(retry.status.budget.limitUsd, 25);
  assert.deepEqual(calls.map(([p]) => p), ['/api/x/limit', '/api/x/enable'], 'only remaining steps run on second press');
});

function grokEnvelope(kind) {
  const now = new Date().toISOString();
  const text = kind === 'topic'
    ? JSON.stringify({
      headline: 'UK heat pumps',
      summary: 'New installation figures.',
      key_points: ['Steady growth'],
      notable_posts: [{ author_handle: 'energy_uk', url: 'https://x.com/energy_uk/status/202', gist: 'Quarterly numbers released.', time: now }],
    })
    : JSON.stringify({
      people: [{
        handle: 'ada',
        display_name: 'Ada',
        posts: [{ url: 'https://x.com/ada/status/101', handle: 'ada', time: now, kind: 'post', text: 'Stand-in post.' }],
      }],
    });
  const url = kind === 'topic' ? 'https://x.com/energy_uk/status/202' : 'https://x.com/ada/status/101';
  return JSON.stringify({
    id: `resp_${kind}`,
    model: 'grok-4.3',
    status: 'completed',
    output: [{
      type: 'message',
      content: [{
        type: 'output_text',
        text,
        annotations: [{ type: 'url_citation', url }],
      }],
    }],
    usage: { input_tokens: 100, output_tokens: 50, cost_in_usd_ticks: 1_500_000_000 },
  });
}

test('X dialog in a real browser: keyboard pills, paste, live estimate, partial retry, save, check, pause and escape', { skip }, async (t) => {
  let xaiCalls = 0;
  const xModule = createXModule({
    credentials: fakeCredentials(),
    sendRequest: async ({ kind }) => {
      xaiCalls += 1;
      return grokEnvelope(kind);
    },
    tickMs: 60_000,
  });
  const server = await openNewServer(t, { modules: [xModule] });

  assert.equal((await server.agent('/api/x/estimate?people=1&topics=1')).status, 403, 'estimate route is for the person alone');

  const page = await openNewPage(t, server, '/settings', { flags: [
    '--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  const shoot = async (name, { width, height, theme }) => {
    if (!SHOTS) return;
    await fs.mkdir(SHOTS, { recursive: true });
    await page.resize(width, height);
    await page.media({ 'prefers-color-scheme': theme === 'light' ? 'light' : 'dark', 'prefers-reduced-motion': 'reduce' });
    await page.run((tName) => { document.documentElement.dataset.theme = tName; }, theme);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await page.picture(path.join(SHOTS, `${name}.png`));
  };

  const feedSection = '.settings-nav button[data-action="open-section"][data-id="feed"]';
  const manageX = '.settings-body button[id="control-feed.x"]';
  await page.run(() => document.fonts.ready.then(() => true));
  await page.until((selector) => {
    const button = document.querySelector(selector);
    if (button?.textContent.trim() !== 'Sources & subscriptions') return false;
    button.scrollIntoView({ block: 'nearest' });
    const { left, top, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  }, feedSection);
  await page.click(feedSection);
  await page.until((section, control) => document.querySelector(section)?.getAttribute('aria-current') === 'page'
    && document.querySelector('.settings-body h2')?.textContent === 'Sources & subscriptions'
    && document.querySelector(control), feedSection, manageX);
  await page.click(manageX);
  await page.until(() => document.querySelector('#x-people-input'));

  // Nothing saved before Switch on; consent unticked; Switch on disabled.
  assert.equal(await page.run(() => document.querySelector('#x-dialog-title')?.textContent), 'X');
  assert.equal(await page.run(() => Boolean(document.querySelector('#x-close'))), false);
  assert.equal(await page.run(() => document.querySelector('#x-consent')?.checked), false);
  assert.equal(await page.run(() => document.querySelector('#x-save')?.disabled), true);

  // Add person with Enter: pill appears, field empties and keeps focus.
  await page.type('@ada');
  await page.press('Enter');
  await page.until(() => document.querySelectorAll('#x-people-list .x-pill').length === 1);
  assert.equal(await page.run(() => document.querySelector('#x-people-input').value), '');
  assert.equal(await page.run(() => document.activeElement?.id), 'x-people-input');
  assert.equal(await page.run(() => document.querySelector('#x-people-list .x-pill-remove').getAttribute('aria-label')), 'Remove @ada');

  // Pasting several names adds them all and ignores case-insensitive duplicates.
  await page.run(() => {
    const input = document.querySelector('#x-people-input');
    const dt = new DataTransfer();
    dt.setData('text/plain', '@bo, @ADA @claire');
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.until(() => document.querySelectorAll('#x-people-list .x-pill').length === 3);
  assert.deepEqual(
    await page.run(() => [...document.querySelectorAll('#x-people-list .x-pill > span')].map((el) => el.textContent)),
    ['@ada', '@bo', '@claire'],
  );

  // Invalid handle shows a sentence under the field and stays in the field.
  await page.type('bad!name');
  await page.press('Enter');
  assert.equal(await page.run(() => document.querySelector('#x-people-input').value), 'bad!name');
  assert.match(await page.run(() => document.querySelector('#x-people-error').textContent), /letters, numbers and _/);
  await page.run(() => {
    const input = document.querySelector('#x-people-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // Add topic with Enter: pill appears, field empties and keeps focus; estimate updates from server.
  await page.click('#x-topic-input');
  await page.type('UK heat pumps');
  await page.press('Enter');
  await page.until(() => document.querySelectorAll('#x-topics-list .x-pill').length === 1);
  assert.equal(await page.run(() => document.querySelector('#x-topic-input').value), '');
  assert.equal(await page.run(() => document.activeElement?.id), 'x-topic-input');
  await page.until(() => document.querySelector('#x-estimate')?.textContent.includes('$21.00'));

  await shoot('x-off-laptop-dark', { width: 1440, height: 900, theme: 'black' });
  await shoot('x-off-phone-light', { width: 390, height: 844, theme: 'light' });
  await page.resize(1440, 900);

  // Nothing sent or stored on the server before Switch on.
  const beforeSave = (await server.person('/api/x/status')).body;
  assert.deepEqual([beforeSave.enabled, beforeSave.hasKey, beforeSave.people, beforeSave.topics], [false, false, [], []]);
  assert.equal(xaiCalls, 0);

  // Enter key, bad limit (0) and consent -> Switch on fails at limit, stays open, keeps limit, saves earlier parts once.
  await page.click('#x-key-input');
  await page.type('xai-browser-stand-in');
  await page.run(() => {
    const input = document.querySelector('#x-limit-input');
    input.value = '0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('#x-consent');
  assert.equal(await page.run(() => document.querySelector('#x-save').disabled), false);
  await page.click('#x-save');
  await page.until(() => document.querySelector('#x-problem')?.textContent.includes('between $1 and $500'));
  assert.equal(await page.run(() => Boolean(document.querySelector('.x-dialog'))), true, 'stays open on failure');
  assert.equal(await page.run(() => document.querySelector('#x-limit-input').value), '0', 'keeps typed limit');
  assert.match(await page.run(() => document.querySelector('#x-key-section').textContent), /Saved in the password store of this computer\./);

  // Fix limit and press Switch on again -> succeeds and closes dialog.
  await page.run(() => {
    const input = document.querySelector('#x-limit-input');
    input.value = '20';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('#x-save');
  await page.until(() => !document.querySelector('.x-dialog'));

  const afterSave = (await server.person('/api/x/status')).body;
  assert.equal(afterSave.enabled, true);
  assert.equal(afterSave.hasKey, true);
  assert.deepEqual(afterSave.people, ['ada', 'bo', 'claire']);
  assert.deepEqual(afterSave.topics.map((one) => one.query), ['UK heat pumps']);
  assert.equal(afterSave.budget.limitUsd, 20);
  // First look-up starts immediately on Switch on (1 people batch + 1 topic = 2 calls).
  const firstDeadline = Date.now() + 8000;
  while (Date.now() < firstDeadline) {
    const st = (await server.person('/api/x/status')).body;
    if (xaiCalls === 2 && !st.running) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(xaiCalls, 2, 'enabling with people and topic immediately runs the first look-up once');

  // Reopen when on: Save button, usage readout already shows the automatic first look-up, Check now forces one more round.
  await page.click('#control-feed\\.x');
  await page.until(() => document.querySelector('#x-save')?.textContent === 'Save');
  await page.until(() => document.querySelector('#x-spent')?.textContent.includes('USD 0.30 reported by xAI'));
  await page.click('#x-refresh');
  await page.until(() => document.querySelector('#x-spent')?.textContent.includes('USD 0.60 reported by xAI'));
  assert.equal(xaiCalls, 4);

  await shoot('x-on-laptop-dark', { width: 1440, height: 900, theme: 'black' });
  await shoot('x-on-phone-light', { width: 390, height: 844, theme: 'light' });

  // Verify 390px width and 200% text size: no horizontal overflow and footer stays in view.
  await page.resize(390, 844);
  const fitPhone = await page.run(() => {
    const body = document.querySelector('.x-body');
    const foot = document.querySelector('.x-foot').getBoundingClientRect();
    return { overflow: body.scrollWidth - body.clientWidth, footBottom: foot.bottom, vh: window.innerHeight };
  });
  assert.ok(fitPhone.overflow <= 1, `no horizontal overflow at 390px (${fitPhone.overflow})`);
  assert.ok(fitPhone.footBottom <= fitPhone.vh, 'sticky footer stays visible at 390px');

  await page.run(() => { document.documentElement.style.fontSize = '200%'; });
  await shoot('x-on-phone-light-200', { width: 390, height: 844, theme: 'light' });
  const fitZoom = await page.run(() => {
    const body = document.querySelector('.x-body');
    const foot = document.querySelector('.x-foot').getBoundingClientRect();
    return { overflow: body.scrollWidth - body.clientWidth, footBottom: foot.bottom, vh: window.innerHeight };
  });
  assert.ok(fitZoom.overflow <= 1, `no horizontal overflow at 200% text (${fitZoom.overflow})`);
  assert.ok(fitZoom.footBottom <= fitZoom.vh, 'sticky footer stays visible at 200% text');
  await page.run(() => { document.documentElement.style.fontSize = ''; });
  await page.resize(1440, 900);

  // Removing a pill moves focus to the next pill remove button.
  await page.click('[data-x-remove-person="bo"]');
  assert.equal(await page.run(() => document.activeElement?.getAttribute('aria-label')), 'Remove @claire');

  await page.click('#x-disable');
  await page.until(() => document.querySelector('#x-save')?.textContent === 'Switch on');
  assert.equal(await page.run(() => document.querySelector('#x-consent')?.checked), false);
  assert.equal(await page.run(() => Boolean(document.querySelector('#x-refresh'))), false);
  assert.match(await page.run(() => document.querySelector('#x-spent').textContent), /USD 0\.60 reported by xAI/);

  // Escape acts as Cancel without saving the removed pill.
  await page.press('Escape');
  await page.until(() => !document.querySelector('.x-dialog'));
  assert.deepEqual((await server.person('/api/x/status')).body.people, ['ada', 'bo', 'claire']);

  const topicLinks = '[data-x-topic-links="0"]';
  await page.click(manageX);
  await page.until(() => document.querySelector('[data-x-topic-links="0"]'));
  assert.equal(await page.run((selector) => document.querySelector(selector).checked, topicLinks), false);
  await page.click(topicLinks);
  await page.click('#x-cancel');
  await page.until(() => !document.querySelector('.x-dialog'));
  const paused = (await server.person('/api/x/status')).body;
  assert.equal(paused.topics[0].publicTopic, undefined);

  await page.click(manageX);
  await page.until(() => document.querySelector('[data-x-topic-links="0"]'));
  await page.click(topicLinks);
  await page.click('#x-save-paused');
  await page.until(() => !document.querySelector('.x-dialog'));
  const approved = (await server.person('/api/x/status')).body;
  assert.deepEqual(approved, { ...paused, topics: [{ ...paused.topics[0], publicTopic: true }] });
  assert.equal(xaiCalls, 4);

  // Click outside the dialog also acts as Cancel.
  await page.click('#control-feed\\.x');
  await page.until(() => document.querySelector('.x-dialog'));
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.call('Input.dispatchMouseEvent', { type, x: 10, y: 10, button: 'left', clickCount: 1 });
  }
  await page.until(() => !document.querySelector('.x-dialog'));

  await page.run(() => document.querySelector('.settings-nav [data-action="open-section"][data-id="usage"]')?.scrollIntoView({ block: 'nearest' }));
  await page.click('.settings-nav [data-action="open-section"][data-id="usage"]');
  await page.until(() => document.getElementById('setting-ai.grokUsage')?.textContent.includes('USD 0.60 reported by xAI'));
  assert.equal(xaiCalls, 4, 'viewing usage makes no xAI requests');

  const unexpected = page.problems.filter((msg) => !msg.includes('/api/ai/front-page') && !msg.includes('/api/x/limit'));
  assert.deepEqual(unexpected, [], 'no unexpected browser console or page errors');
});
