/** The page of first use: what it says in every state, and the whole way to the first Brief in a real browser. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { recommendedSorter } from '../src/shared/modelChoices.js';
import { iconSvg } from '../src/shared/icons.js';
import { renderFirstBrief, renderStart } from '../src/places/start/views.js';
import { renderFirstBriefBar } from '../src/frame/banners.js';
import { firstTitles, progressOf, sourcesOf, stepsOf, suggestionsOf } from '../src/places/start/model.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { FOUND, openNew } from './start-helpers.mjs';

const options = { skip: NO_BROWSER };
// GLiNER on the computer running the tests must not change what is recommended.
process.env.COUNTERPHASE_GLINER_PYTHON = '/nowhere/python';
const CODEX = { type: 'cli', cli: 'codex', model: 'default' };
const ALL = { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: true };
const start = (more = {}) => ({
  isOpen: true, isReady: true, isBusy: false, isLookingUp: false, problem: '', lookupIn: 'source', lookupProblem: '', hasNewer: false, showsAll: false, isAgain: false, hasBegun: false, way: 'one', step: 'welcome', use: ALL, followed: [],
  topics: [{ label: 'Gardens', feeds: [{ url: 'https://garden.example/feed', title: 'Garden Post', module: 'feeds' }] }], chosen: [], named: [], added: [], off: [], newest: {}, missed: [], asks: [], openedBy: null,
  ai: { options: [{ label: 'Codex', choice: CODEX }], chosen: CODEX }, ...more,
});
const GARDEN = { url: 'https://garden.example/feed', title: 'Garden Post', module: 'feeds' };
const html = (more, server = {}) => renderStart({ start: start(more), server, items: [] });
const step = (name, more, server) => html({ way: 'steps', step: name, ...more }, server);
const OLLAMA_CHOICE = { type: 'local', server: 'ollama', model: 'small' };
const FROM_CLAUDE = { openedBy: { id: 'a0', name: 'Claude Code' } };

test('source rows distinguish feeds, podcasts, video and social while retaining selection', () => {
  for (const [module, icon] of Object.entries({ feeds: 'feed', podcasts: 'podcast', youtube: 'video', social: 'social' })) {
    const row = step('sources', { subpage: 'list', added: [{ ...GARDEN, module }] }).match(/<button [^>]*class="start-source"[^]*?<\/button>/)[0];
    assert.ok(row.includes(iconSvg(icon, 17)));
    assert.match(row, /aria-pressed="true"/);
    assert.match(row, /Garden Post/);
  }
});

test('a sorter recommendation stays with the preferred provider even without a lightweight model', () => {
  const connected = { choice: CODEX, models: ['gpt-6.2-sol'] };
  const paid = { choice: { type: 'api', provider: 'anthropic', model: 'default' }, models: ['claude-haiku-5-5'] };
  assert.deepEqual(recommendedSorter([connected, paid], connected), CODEX);
  assert.deepEqual(recommendedSorter([connected, paid]), { ...paid.choice, model: 'claude-haiku-5-5' });
});

test('setup introduces the person’s own content and what their agent prepares', () => {
  assert.equal(renderStart({ start: { isOpen: false } }), '');
  assert.match(html({ isReady: false }), /One moment/);
  assert.match(html({ isReady: false, problem: 'The connection was lost.' }), /connection was lost/);
  assert.deepEqual(stepsOf(), ['welcome', 'sources']);
  const first = step('welcome');
  assert.match(first, /Step 1 of 2, Welcome[^]*Your personal hub for mail, news and media[^]*personal Brief three times a day[^]*Your agent: Codex[^]*Continue with Codex[^]*A Brief · example/);
  assert.doesNotMatch(first, /start-back|Tasks and projects|Journal/);
  const second = step('sources');
  assert.match(second, /Step 2 of 2, Connect what matters to you[^]*Connect what matters to you[^]*One is enough to start\. You can add the rest later\.[^]*Your mail, calendar and reminders[^]*>Google<[^]*data-id="mail-google"[^]*>iCloud<[^]*data-id="mail-icloud"[^]*>Another mail account<[^]*data-id="mail-other"[^]*>Outlook<\/b><span[^>]*>Not available yet<\/span>[^]*No mail is sent without you\. No mail is deleted for good\. You choose what your agent reads\.[^]*What do you follow\?[^]*Import from a reader[^]*Arriving now[^]*What would you like to see more or less of\?[^]*data-action="start-open-feed"[^>]*disabled/);
  assert.match(step('sources', { added: [GARDEN] }), /Arriving now · 1 source[^]*Garden Post[^]*Open my Feed/);
  assert.doesNotMatch(step('sources', { added: [GARDEN] }), /data-action="start-open-feed"[^>]*disabled/);
  assert.doesNotMatch(second, /<details|Account options|start-topics/, 'no topic chips or account disclosure on Screen 2');
  assert.match(step('sources', { subpage: 'mail-icloud' }), /data-page="mail-icloud"[^]*iCloud[^]*What would you like to connect\?[^]*data-id="mail" aria-pressed="true"[^]*data-id="calendar" aria-pressed="true"[^]*Apple app-specific password[^]*data-action="connect-account"/);
  assert.match(step('sources', { subpage: 'mail-google', use: { ...ALL, mail: false, calendar: false } }), /data-action="connect-account"[^>]*disabled/, 'nothing to connect, nothing to sign in to');
  assert.doesNotMatch(second, /data-id="mail-outlook"|Connect Outlook|app password/, 'Outlook offers nothing to open, and no app password');
  assert.doesNotMatch(step('sources', { subpage: 'mail-outlook' }), /data-page="mail-outlook"|Signing in with Microsoft/, 'and has no page of its own');
  assert.match(step('sources', { subpage: 'mail-icloud' }), /iCloud Mail and calendars|Mail and calendars, from one Apple account\./);
  assert.match(step('sources', { subpage: 'mail-other' }), /Use an app password\. You create one on your mail service’s website\./);
  assert.match(step('sources', { subpage: 'mail-google' }), /You paste it when you connect\. Events can’t be added from Counterphase to a calendar connected this way\./, 'a secret iCal address can only be read');
  const accounts = { mail: { accounts: 1, needAttention: 0, list: [{ type: 'mail', source: 'mail:home', label: 'Home', ai: 'agent', aiAnswered: true, state: 'ok' }] } };
  assert.match(step('sources', accounts), /Your accounts \(1\)[^]*Home · Mail/);
  assert.doesNotMatch(step('sources', accounts), /data-action="start-open-feed"[^>]*disabled/);
  assert.match(step('sources', { ...accounts, subpage: 'mail-accounts' }), /aria-label="Connected accounts"[^]*<label for="start-privacy-mail:home">Home<\/label>[^]*Connected[^]*value="agent" selected[^]*Used in your Brief: your agent sorts it/);
  const signedIn = { mail: { accounts: 1, needAttention: 0, list: [{ source: 'm1', label: 'Garden mail', state: 'ok' }] } };
  assert.match(step('sources', signedIn), /Your accounts \(1\)[^]*Garden mail · Mail/);
  assert.match(step('sources', { ...signedIn, subpage: 'mail-accounts' }), /Private: Counterphase won’t ask your agent to read it\./);
  assert.match(step('sources', { ...signedIn, subpage: 'mail-accounts' }), /value="none" selected>Private</, 'an account that was never answered, from before, stays private');
  assert.doesNotMatch(step('sources', { ...signedIn, subpage: 'mail-accounts' }), /value="agent" selected/);
  assert.match(step('welcome', { isAgain: true }), /start-close/);
  assert.match(step('sources', { subpage: 'list', followed: ['https://garden.example/feed'], chosen: ['Gardens'] }), /Your sources[^]*You follow 1 source already\. They stay/);
  assert.doesNotMatch(step('welcome', { subpage: 'mail-google' }), /data-page/, 'a page of another step is not shown');
  assert.match(step('welcome', { hasNewer: true }), /Your agent has a suggestion\.[^]*Show it/);
  assert.match(html({ chosen: ['Gardens'] }), /Choose your AI models[^]*start-roles[^]*connect-account[^]*Go step by step/);
  assert.match(step('sources', { added: [GARDEN], newest: { 'https://garden.example/feed': null } }), /Does not answer at the moment/);
});

test('setup reports missing providers and requires separate consent for a plugin', () => {
  const none = step('welcome', { subpage: 'setup', ai: { options: [], unusable: ['Antigravity'], chosen: null } });
  assert.match(none, /Choose your agent[^]*No models found\.[^]*Look again[^]*data-action="start-use-setup" disabled[^]*Continue without AI[^]*Without a model, nothing is sorted/);
  assert.match(step('welcome', { subpage: 'setup', hasLookedForAi: false, ai: null }), /Looking for models on this computer…/);
  assert.match(step('welcome', { subpage: 'setup', hasLookedForAi: true, ai: null }), /No models found\.[^]*Look again/);
  const linux = { options: [], programProblem: 'Install “bubblewrap”.', chosen: null, keys: { available: false, reason: 'No <keyring>.' } };
  assert.match(step('welcome', { subpage: 'setup', ai: linux }), /Install “bubblewrap”\./);
  const other = step('welcome', { subpage: 'main', ai: linux });
  assert.match(other, /On this computer[^]*Look again[^]*With an API key[^]*Keys can’t be stored safely here\. Use a model without a key\./);
  assert.doesNotMatch(other, /start-ai-settings|keyring/, 'the server’s own reason is for Settings');
  assert.match(step('welcome', { subpage: 'main', ai: { options: [], chosen: null, keys: { available: true } } }), /start-ai-settings[^]*Use is charged separately from any subscription\./);
  assert.match(step('sources', FROM_CLAUDE), /id="start-agent-consent"[^>]*>[^]*Allow Claude Code to access shared items/);
  assert.doesNotMatch(step('sources', FROM_CLAUDE), /id="start-agent-consent"[^>]*checked/);
  assert.match(step('sources', { ...FROM_CLAUDE, agentConsent: true }), /id="start-agent-consent"[^>]*checked/);
});

test('subscription setup offers the verified host and keeps Jev optional', () => {
  const claude = { label: 'Claude Code', choice: { type: 'cli', cli: 'claude', model: 'default' },
    isHost: true, signedIn: true, models: ['haiku', 'sonnet', 'opus'] };
  const codex = { label: 'Codex', choice: CODEX, signedIn: true, models: ['gpt-6-luna', 'gpt-6.2-sol'] };
  const render = (host, more = {}, page = { subpage: 'setup' }) => step('welcome', { ...page, ai: { options: [codex, host], keys: { available: true }, ...more } });
  assert.match(render(claude), /Sorting · Claude Haiku[^]*The smallest model in your Claude plan[^]*Sorting uses your Claude plan too\.[^]*Set up a separate sorter[^]*Intelligence · Claude Sonnet[^]*From your Claude plan[^]*Assistant · Claude Sonnet[^]*Use this set-up/, 'the agent that was plugged in writes and answers, its small model sorts');
  assert.match(render({ ...claude, signedIn: false }), /Intelligence · Codex gpt-6.2-sol|Intelligence · Codex · gpt-6.2-sol/, 'an unconfirmed sign-in is not recommended');
  assert.match(render(claude, { jevStored: true }), /Sorting · Claude Haiku/, 'the plan’s cheapest model before Jev');
  const noSmall = { ...claude, models: ['sonnet', 'opus'] };
  const jevOnly = step('welcome', { subpage: 'setup', ai: { options: [noSmall], keys: { available: true }, jevStored: true } });
  assert.match(jevOnly, /Sorting · Jev[^]*Made for ranking, with a small charge per item/, 'Jev when no plan has a small model');
  assert.doesNotMatch(jevOnly, /Sorting uses your Claude plan too/);
  const local = { label: 'small:4b in Ollama', choice: { type: 'local', server: 'ollama', model: 'small:4b' } };
  assert.match(step('welcome', { subpage: 'setup', ai: { options: [noSmall, local], keys: { available: true } } }), /Sorting · small:4b[^]*Runs on this computer in Ollama, with no daily limit\./, 'then a local model');
  assert.match(step('welcome', { subpage: 'setup', ai: { options: [noSmall, local], keys: { available: true }, jevStored: true } }), /Sorting · small:4b/, 'a local model before Jev');
  const jevPage = step('welcome', { subpage: 'sorting', ai: { options: [noSmall], keys: { available: true }, jevStored: true } });
  assert.match(jevPage, /data-id="sorting:jev" aria-pressed="true"/, 'Jev is set up when nothing else sorts');
  assert.doesNotMatch(jevPage, /Recommended/, 'but it is not marked Recommended');
  assert.match(step('welcome', { subpage: 'setup', ai: { options: [noSmall], keys: { available: true } } }), /Sorting · Claude Sonnet[^]*Sorting uses your Claude plan too\.[^]*Set up a separate sorter/, 'and last the same model, said honestly');
  const sorting = render(claude, {}, { subpage: 'sorting' });
  assert.match(sorting, /Signed in on this computer[^]*Claude · Haiku <small>Recommended[^]*Your subscription[^]*Codex · gpt-6-luna[^]*On this computer[^]*GLiNER[^]*Not installed[^]*With an API key[^]*Jev[^]*Needs a TypeSafe key\.[^]*Add key[^]*Get a key[^]*Use Claude Haiku/);
  const withGliner = step('welcome', { subpage: 'sorting', ai: { options: [codex, claude], glinerInstalled: true, keys: { available: true } } });
  assert.match(withGliner, /Claude · Haiku <small>Recommended[^]*<b>GLiNER<\/b><span>Installed on this computer/, 'GLiNER can be chosen but is not recommended');
  assert.doesNotMatch(withGliner, /GLiNER <small>Recommended/);
  assert.match(step('welcome', { subpage: 'setup', ai: { options: [codex, claude], glinerInstalled: true, keys: { available: true } } }), /Sorting · Claude Haiku/);
});

test('setup warns only when a selected role sends to a cloud service', () => {
  const ai = { chosen: OLLAMA_CHOICE, options: [{ label: 'Local', choice: OLLAMA_CHOICE }, {
    label: 'Codex', choice: CODEX, models: ['gpt-6-luna', 'gpt-6.2-sol'], defaultModel: 'gpt-6.2-sol',
  }] };
  const local = step('welcome', { subpage: 'setup', ai });
  assert.doesNotMatch(local, /start-where|cloud-heading|start-subscription-pause|start-automatic-limit|<select/, 'no warning, limits or dropdowns');
  assert.match(local, /Sorting · [^<]*small[^]*Intelligence · [^<]*small[^]*Assistant · [^<]*small/);
  const mixed = step('welcome', { subpage: 'setup', ai: { ...ai, sortingChosen: CODEX } });
  assert.match(mixed, /class="start-where"[^]*Shared items are sent to the cloud\.[^]*<summary>What is sent<\/summary>[^]*Counterphase never sends anything from private accounts\./);
  assert.doesNotMatch(mixed, /start-subscription-pause|start-automatic-limit/);
  assert.equal(mixed.match(/class="start-where"/g).length, 1);
});

test('with nowhere to keep a password, Setup says once what works and offers nothing that would fail', () => {
  const keepProblem = 'No keyring here.';
  const noAi = { options: [], chosen: null, keys: { available: false, reason: keepProblem } };
  const count = (page, text) => page.split(text).length - 1;
  const cannot = 'Mail, calendars and API keys can’t be added on this computer.';

  const welcome = step('welcome', { keepProblem, ai: noAi, hasLookedForAi: true });
  assert.equal(count(welcome, cannot), 1);
  assert.equal(count(welcome, keepProblem), 1);
  assert.match(welcome, /Feeds, podcasts, videos, Bluesky, Mastodon and reading work\. For a Brief, use Claude Code, Codex, Ollama or LM Studio\./);
  assert.doesNotMatch(welcome, /brings together your mail|Add an API key/);

  const sources = step('sources', { keepProblem, ai: noAi }, { x: { enabled: false } });
  assert.equal(count(sources, keepProblem), 1, 'the reason is not repeated on each card');
  assert.match(sources, /Can’t be added here: nowhere safe for a password\.[^]*Can’t be added here: nowhere safe for its key\./);
  assert.doesNotMatch(sources, /data-id="mail-(google|icloud|other)"|data-action="open-x"|No mail is sent|mail account to continue/);
  assert.match(sources, /data-id="bluesky">Connect<[^]*data-id="mastodon">Connect</);
  assert.doesNotMatch(step('sources', { keepProblem, subpage: 'mail' }), /data-id="mail-(google|icloud|other)"/);

  const oneScreen = html({ way: 'one', keepProblem, ai: noAi });
  assert.equal(count(oneScreen, keepProblem), 1);
  assert.match(oneScreen, /data-id="mail" aria-pressed="false" disabled[^]*data-id="calendar" aria-pressed="false" disabled/);
  assert.doesNotMatch(oneScreen, /data-action="connect-(mail|calendar|account)"/);

  const noPrograms = step('welcome', { keepProblem, hasLookedForAi: true, ai: { ...noAi, programProblem: 'Install “bubblewrap”.' } });
  assert.match(noPrograms, /No models found\. Open Ollama or LM Studio, then look again\.[^]*/);
  assert.doesNotMatch(noPrograms, /Sign in to Claude Code|use Claude Code/);
  assert.doesNotMatch(step('welcome', {}), /can’t be added on this computer/);
});

test('social has three equal cards on Screen 2: open networks and X with its cost first', () => {
  const rowan = { url: 'social:bluesky:did:plc:a', title: 'Rowan', module: 'social', isPerson: true };
  const social = (more, server) => step('sources', more, server);
  const page = social({}, { x: { enabled: false } });
  assert.match(page, /your xAI key; you see the cost first[^]*data-action="open-x">Connect<[^]*data-id="bluesky">Connect<[^]*data-id="mastodon">Connect</);
  assert.doesNotMatch(page, /@name/, 'nobody has to be followed by name here');
  assert.match(social({}, { x: { enabled: true, people: ['ada_harbour'] } }), /@ada_harbour[^]*>Connected</);
  assert.doesNotMatch(social({ keepProblem: 'No.' }, { x: { enabled: false } }), /open-x/, 'its key could not be kept');
  assert.match(social({ added: [rowan] }), /1 account chosen[^]*data-id="bluesky">Connected<[^]*data-id="mastodon">Connect</);
  assert.match(social({ added: [rowan] }), /Arriving now · 1 source[^]*Bluesky[^]*1 account ready to follow/);
});

test('how far the first Brief is comes from the server alone', () => {
  const of = (server, more = {}) => progressOf({ start: start({ mail: null, calendar: null, ...more }), server, items: [{ kind: 'mail' }], frontPage: null });
  const feeds = (...states) => states.map((state, at) => ({ id: `${at}`, title: `Paper ${at}`, type: 'feed', state }));
  const ai = { state: 'ready', label: 'Codex', mode: 'background', waiting: 0 };
  assert.deepEqual([of({ checks: feeds('ok', 'waiting'), ai }).isBusy, of({ checks: feeds('ok', 'waiting'), ai }).lines[0].text], [true, '1 of 2 read']);
  assert.match(of({ checks: feeds('ok', 'failed'), ai }).lines[0].text, /1 of 2 read\. Paper 1 does not answer now/);
  assert.equal(of({ checks: feeds('ok'), ai }).isBusy, false);
  assert.match(of({ checks: feeds('ok'), ai: { ...ai, waiting: 3 } }).lines[1].text, /3 items to go/);
  assert.match(of({ checks: feeds('ok'), ai: { ...ai, state: 'attention', message: 'Sign in again.' } }).lines[1].text, /Sign in again/);
  assert.match(of({ checks: [], ai }, { mail: { accounts: 1, needAttention: 0 } }).lines[0].text, /Connected, with 1 message/);
});

test('first-Brief bar shows sorting progress, transitions to ready -> Open, and hides once opened or dismissed', () => {
  const now = 1_700_000_060_000;
  const base = (more = {}) => ({
    isServerMode: true, ready: true, start: { isOpen: false },
    firstBriefPreparation: now - 60_000, firstBriefBarDismissed: false, firstBriefOpened: false,
    firstBriefShortcutsSeen: false, firstBriefBarJustDismissed: false,
    server: {
      ai: { state: 'working', sortingJobs: { feed: { state: 'working', sorted: 31, total: 360 }, mail: { state: 'working', sorted: 2, total: 103 } } },
      brief: { edition: { state: 'waiting' } },
    },
    ...more,
  });
  const preparing = renderFirstBriefBar(base(), now);
  assert.match(preparing, /Preparing your first Brief[^]*sorting 33 of 463 · about \d+ minutes/);
  assert.match(preparing, /Press <kbd>\?<\/kbd> for keyboard shortcuts/);
  const ready = renderFirstBriefBar(base({ server: { ai: { state: 'ready' }, brief: { edition: { state: 'ready', paragraphs: [] } } } }), now);
  assert.match(ready, /Your first Brief is ready[^]*data-action="open-first-brief">Open</);
  assert.match(renderFirstBriefBar(base({ firstBriefBarDismissed: true, firstBriefBarJustDismissed: true }), now), /first-brief-bar is-dismissed/, 'placeholder keeps bar height on dismiss');
  assert.equal(renderFirstBriefBar(base({ firstBriefBarDismissed: true, firstBriefBarJustDismissed: false }), now), '');
  assert.equal(renderFirstBriefBar(base({ firstBriefOpened: true }), now), '', 'never shown again after first Brief opened');
});

test('what an agent or a site wrote is only ever text', () => {
  const bad = '<img src=x onerror=alert(1)>';
  const page = html({ chosen: [bad], named: [bad], added: [{ url: `https://a.example/"${bad}`, title: bad }], newest: { [`https://a.example/"${bad}`]: [{ title: bad, at: 1 }] }, lookupProblem: bad, problem: bad });
  assert.doesNotMatch(page, /<img/);
});

test('choices decide the sources, and the titles take turns', () => {
  const topics = [{ label: 'A', feeds: [{ url: 'a', title: 'A one', module: 'feeds' }, { url: 'b', title: 'Both', module: 'podcasts' }] }, { label: 'B', feeds: [{ url: 'b', title: 'Both', module: 'podcasts' }] }];
  const state = start({ topics, chosen: ['A', 'B'], added: [{ url: 'c', title: 'Mine' }], off: ['a'], newest: { a: [{ title: 'off', at: 9 }], b: [{ title: 'b1', at: 5 }, { title: 'b2', at: 4 }], c: [{ title: 'c1', at: 1 }] } });
  assert.deepEqual(sourcesOf(state).map(({ url, isOn }) => [url, isOn]), [['c', true]]);
  assert.deepEqual(suggestionsOf(state).map(({ url, isOn }) => [url, isOn]), [['a', false], ['b', false]], 'only offered');
  const ticked = { ...state, added: [...state.added, ...topics[0].feeds] };
  assert.deepEqual(sourcesOf(ticked).map(({ url, isOn }) => [url, isOn]), [['c', true], ['a', false], ['b', true]]);
  assert.deepEqual(firstTitles(ticked).map(({ title }) => title), ['b1', 'c1', 'b2']);
  assert.deepEqual(sourcesOf({ ...ticked, use: { ...ALL, podcasts: false }, followed: ['a'] }).map(({ url }) => url), ['c'], 'not what is off, nor what is followed already');
});

test('reviewing a suggestion fits a phone and a laptop', options, async (t) => {
  const app = await openNew(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/`, { width: 390, height: 844, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  await page.until(() => document.querySelector('[data-action=start-use-setup], [data-action=start-skip-ai]'));
  await page.until(() => document.activeElement.id === 'start-title');
  await page.press('g');
  assert.equal(await page.run(() => Boolean(document.querySelector('#find-input'))), false, 'the keys of the page behind it do nothing');

  // The agent is ready while the page is already open.
  await app.suggest({ topics: ['gardens'], feeds: ['a long one.example'], ai: 'Codex' });
  await page.until(() => document.querySelector('.start-source[aria-pressed=true]'));
  const read = () => page.run(() => ({
    on: [...document.querySelectorAll('.start-body [aria-pressed=true], .start-ai [aria-pressed=true]')].map((one) => (one.querySelector('b, span') || one).textContent.trim().slice(0, 30)),
    isWide: document.querySelector('.start').scrollWidth > innerWidth, note: document.querySelector('#start-note').textContent,
  }));
  assert.deepEqual(await read(), { on: ['A very long name for a small p'], isWide: false, note: '1 source' });

  for (const width of [1440, 390]) {
    await page.resize(width, 844);
    assert.equal((await read()).isWide, false);
  }
  assert.equal(await page.run(() => document.querySelector('#start-subscription-pause')?.value), '75');
  await page.run(() => {
    const select = document.querySelector('#start-subscription-pause');
    select.value = '60';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.run(() => {
    const review = document.querySelector('#start-experience-limit');
    if (review) {
      review.value = '0';
      review.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await page.click('[data-action=start-begin]');
  await page.until(() => !document.querySelector('.start'));
  assert.equal((await app.person('/api/ai/choices')).body.subscriptionPausePercent, 60);
  assert.equal(await page.run(() => document.querySelector('.start')), null);
  for (let i = 0; i < 200 && !app.asked.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(app.asked.length, 'the chosen AI is at work');
  assert.deepEqual(page.problems.filter((problem) => !/status of 40[04]/.test(problem)), []);
});

test('fresh setup recommends three roles, keeps each change through reload, and Settings shows them', options, async (t) => {
  const found = { ...FOUND, clis: FOUND.clis.map((cli) => ({ ...cli, isHost: cli.id === 'codex', signedIn: true, ...(cli.id === 'codex' ? { hostModel: 'gpt-6-luna' } : {}) })) };
  const app = await openNew(t, { found });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const open = (width) => browser.page(`${app.origin}/`, {
    width, height: 844, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const picks = (page) => page.run(() => [...document.querySelectorAll('.start-role-row .start-row-text > b')].map(({ textContent }) => textContent));
  const onPage = (page, title) => page.until((wanted) => document.querySelector('#start-title')?.textContent === wanted && document.activeElement?.id === 'start-title', title);
  const toSetup = async (page) => {
    await page.until(() => document.querySelector('[data-action=start-page][data-id=setup]'));
    await page.click('[data-action=start-page][data-id=setup]');
    await onPage(page, 'Choose your agent');
    await page.until(() => document.querySelectorAll('.start-role-row .start-change').length === 3);
  };
  const change = async (page, role, title, tile) => {
    await page.click(`[data-action=start-page][data-id=${role}].start-change`);
    await onPage(page, title);
    await page.run((name) => [...document.querySelectorAll('.start-pick')].find((one) => one.querySelector('b').firstChild.textContent.trim() === name).click(), tile);
    await page.until((name) => document.querySelector('.start-pick[aria-pressed=true] b')?.firstChild.textContent.trim() === name, tile);
    await page.click('[data-key=go]');
    await onPage(page, 'Choose your agent');
  };
  const phone = await open(390);
  await phone.until(() => document.querySelector('[data-stage=welcome]'));
  await toSetup(phone);
  assert.deepEqual(await picks(phone), ['Sorting · Codex gpt-6-luna', 'Intelligence · Codex gpt-6.2-sol', 'Assistant · Codex gpt-6.2-sol'], 'the plugged-in agent writes and answers, the cheapest model of its plan sorts');
  await phone.click('[data-action=start-page][data-id=main].start-change');
  await onPage(phone, 'Intelligence');
  assert.match(await phone.run(() => document.querySelector('.start-pick[aria-pressed=true]').textContent), /Codex · gpt-6.2-sol[^]*Recommended[^]*Your subscription/);
  await phone.click('[data-action=start-back]');
  await onPage(phone, 'Choose your agent');
  await change(phone, 'main', 'Intelligence', 'Claude · Sonnet');
  await change(phone, 'sorting', 'Sorting', 'Codex · gpt-6-luna');
  await change(phone, 'ask', 'Assistant', 'small:4b');
  const explicit = ['Sorting · Codex gpt-6-luna', 'Intelligence · Claude Sonnet', 'Assistant · small:4b'];
  assert.deepEqual(await picks(phone), explicit);
  // Use this set-up returns to Screen 1 showing the chosen agent.
  await phone.click('[data-action=start-use-setup]');
  await phone.until(() => document.querySelector('.start[data-stage="welcome"]:not([data-page]) .start-agent-card'));
  const laptop = await open(1440);
  await toSetup(laptop);
  await laptop.until((wanted) => JSON.stringify([...document.querySelectorAll('.start-role-row .start-row-text > b')].map(({ textContent }) => textContent)) === wanted, JSON.stringify(explicit));
  for (const page of [phone, laptop]) {
    assert.equal(await page.run(() => document.querySelector('.start').scrollWidth > innerWidth), false);
  }
  await laptop.click('[data-action=start-use-setup]');
  await laptop.until(() => document.querySelector('.start[data-stage="welcome"]:not([data-page]) [data-action=start-use-setup]'));
  await laptop.click('[data-action=start-use-setup]');
  await laptop.until(() => document.querySelector('.start[data-stage="sources"] #start-add-text'));
  await laptop.run(() => {
    const input = document.querySelector('#start-add-text');
    input.value = 'bridges.example';
    input.form.requestSubmit();
  });
  await laptop.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
  await laptop.click('[data-action=start-open-feed]');
  await laptop.until(() => !document.querySelector('.start'));
  const { body } = await app.person('/api/ai/choices');
  assert.equal(body.main.model, 'sonnet');
  assert.equal(body.experienceLimitChosen, false, 'review follows the usage level until there is a choice');
  assert.equal(body.for.sorting.model, 'gpt-6-luna');
  assert.equal(body.for.ask.model, 'small:4b');
  assert.equal(body.usageLevel.preset, 'unlimited', 'the subscription and local model use the Unlimited default');
  assert.equal(body.daily.limit, null);
  function select(page, selector, words) {
    return page.run((id, text) => {
      const el = document.querySelector(id);
      el.value = [...el.options].find((option) => option.textContent.includes(text)).value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, words);
  }
  await laptop.goTo(`${app.origin}/settings#ai.use`);
  await laptop.click('[id="control-ai.use"]');
  await laptop.until(() => document.querySelector('#ai-use-ask'));
  assert.equal(await laptop.run(() => document.querySelector('#ai-experience-limit').value), 'usage');
  await select(laptop, '#ai-experience-limit', 'Off');
  await laptop.until(() => document.querySelector('#ai-experience-limit').value === '0');
  await select(laptop, '#ai-use-ask', 'Claude Code');
  await laptop.until(() => document.querySelector('#ai-model-ask'));
  assert.equal((await app.person('/api/ai/choices')).body.for.ask.cli, 'claude');
  assert.equal((await app.person('/api/ai/choices')).body.main.model, 'sonnet');
  assert.equal((await app.person('/api/ai/choices')).body.experienceLimit, 0);
});

test('the legacy first-Brief account/work prompt is removed (mail lives in Setup, work/weather live in Settings)', () => {
  assert.equal(renderFirstBrief({ start: start({ isOpen: false, asksAccounts: true, asks: ['mail', 'calendar', 'work'] }), items: [] }), '');
});
