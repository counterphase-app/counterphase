/** The two-screen setup in a real browser: keyboard navigation, reload, two tabs, going back, social/mail sign-in, one-screen agent proposal, and Settings reopen. */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER, CONTROL_LAUNCH_PATH } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import work from '../server/modules/work/index.mjs';
import { createXModule } from '../server/modules/x/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { fakeCredentials, message, PASSWORD, startImap, USER } from './server-mail-helpers.mjs';
import { openNew, PAGES } from './start-helpers.mjs';

const options = { skip: NO_BROWSER };
// GLiNER on the computer running the tests must not change what is recommended.
process.env.COUNTERPHASE_GLINER_PYTHON = '/nowhere/python';
const SHOTS = process.env.COUNTERPHASE_SHOTS;
const SIZES = [['laptop', 1440, 900, false], ['laptop', 1440, 900, true], ['phone', 390, 844, false], ['phone', 390, 844, true]];
const everything = () => [createMailModule({ credentials: fakeCredentials(), tickMs: 50, imapOptions: { plainLoopback: true } }), createCalendarModule({ credentials: fakeCredentials(), tickMs: 200 }), agents, work];

/** @param {any} t @param {any} [more] */
async function open(t, more) {
  const app = await openNew(t, { also: everything(), ...more });
  // Nothing outside this computer can be reached from the page.
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const openPage = async (size = {}) => {
    const page = await browser.page(`${app.origin}/`, { ...size, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
    await page.until(() => document.querySelector('[data-key=go]:not(:disabled), [data-key=skip]:not(:disabled)'));
    return page;
  };
  return {
    ...app, openPage, state: async () => (await app.person('/api/start/state')).body, modules: async () => (await app.person(SERVER_API.items)).body.modules,
    async meet(program = 'Claude Code') {
      const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
      const headers = { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: crypto.randomBytes(32).toString('base64url'), 'Content-Type': 'application/json' };
      await fetch(app.origin + CONTROL_AGENT_PATH, { method: 'POST', headers, body: JSON.stringify({ program, place: '~/.claude' }) });
      const { url } = await (await fetch(app.origin + CONTROL_LAUNCH_PATH, { method: 'POST', headers })).json();
      await fetch(app.origin + SERVER_API.session, { method: 'POST', headers: { Origin: app.origin, [SERVER_API.launchHeader]: new URL(url).hash.slice('#cap='.length) } });
    },
  };
}
const WELCOME = 'Your personal hub for mail, news and media';
const SETUP = 'Choose your agent';
const SOURCES = 'Connect what matters to you';

const onStep = (page, title) => page.until((wanted) => document.querySelector('#start-title')?.textContent.startsWith(wanted) && document.activeElement.id === 'start-title', title);

async function reload(page) {
  await page.run(() => { window.isOld = true; });
  await page.call('Page.reload');
  await page.until(() => !window.isOld && document.readyState === 'complete');
}

/** After Setup finishes into the real Feed. */
const onFeed = (page) => page.until(() => !document.querySelector('.start') && !document.querySelector('.opening') && document.querySelector('[data-section="feed"][aria-current="page"]'));

/** Nothing is cut off at any size, and the picture is there for who wants to look. */
async function look(page, name) {
  for (const [size, width, height, isDark] of SIZES) {
    await page.resize(width, height);
    await page.media({ 'prefers-color-scheme': isDark ? 'dark' : 'light', 'prefers-reduced-motion': 'reduce' });
    const wide = await page.run(() => [document.querySelector('.start'), ...document.querySelectorAll('.start *')].filter((one) => one.getClientRects().length && one.getBoundingClientRect().right > innerWidth + 1).map((one) => one.className));
    assert.deepEqual(wide, [], `${name} on ${width}`);
    // And with text twice as large.
    await page.run(() => { document.documentElement.style.fontSize = '200%'; });
    assert.equal(await page.run(() => document.querySelector('.start').scrollWidth > innerWidth), false, `${name} on ${width} with large text`);
    if (SHOTS && size === 'phone' && !isDark) await page.picture(path.join(SHOTS, `${name}-phone-large-text.png`));
    await page.run(() => { document.documentElement.style.fontSize = ''; });
    if (!SHOTS) continue;
    await new Promise((resolve) => setTimeout(resolve, 350));
    await page.picture(path.join(SHOTS, `${name}-${size}-${isDark ? 'dark' : 'light'}.png`));
  }
  await page.resize(1440, 900);
}

/** Keep a scrolled control clear of the sticky bottom footer. */
async function clickInSetup(page, selector) {
  await page.until((css) => {
    const control = document.querySelector(css);
    if (!control?.getClientRects().length) return false;
    control.scrollIntoView({ block: 'center' });
    return true;
  }, selector);
  await page.click(selector);
}

/** With the keyboard alone, as someone without a mouse does it. */
async function press(page, selector) {
  for (let i = 0; i < 60; i += 1) {
    await page.press('Tab');
    if (await page.run((css) => document.activeElement.matches(css), selector)) return page.press('Enter');
  }
  throw new Error(`The keyboard does not reach ${selector}`);
}

test('every step, with mail signed in and OPML imported on the way, until the Feed', options, async (t) => {
  const imap = await startImap(t, { messages: [1, 2].map((n) => ({ uid: n, raw: message({ From: 'Rowan <rowan@boats.example>', To: USER, Subject: `The boat trip ${n}`, Date: new Date(Date.now() - n * 3_600_000).toUTCString(), 'Message-ID': `<boat${n}@boats.example>` }) })) });
  const app = await open(t);
  await app.meet();
  const page = await app.openPage();

  // Screen 1: Welcome + recommended agent, with keyboard reach into Change -> Choose your agent -> Intelligence and back.
  await onStep(page, WELCOME);
  assert.equal(await page.run(() => document.querySelector('#start-place').textContent), 'Step 1 of 2, Welcome');
  await look(page, '1-welcome');
  await press(page, '[data-action=start-page][data-id=setup]');
  await onStep(page, SETUP);
  await page.until(() => document.querySelectorAll('.start-role-row .start-change').length === 3);
  await look(page, '1-models');
  await press(page, '[data-action=start-page][data-id=main].start-change');
  await onStep(page, 'Intelligence');
  await press(page, '[data-key=go]');
  await onStep(page, SETUP);
  await press(page, '[data-key=go]');
  await onStep(page, WELCOME);
  await press(page, '[data-key=go]');

  // Screen 2: Connect what matters to you (Mail + What do you follow?).
  await onStep(page, SOURCES);
  assert.equal(await page.run(() => document.querySelector('[data-action=start-open-feed]').disabled), true, 'Open my Feed disabled until one source is connected');
  await look(page, '2-sources');
  await clickInSetup(page, '#start-agent-consent');
  await connectAccount();

  // Import an OPML file on Screen 2 -> real title appears in Arriving now with zero model calls.
  await page.call('Page.setInterceptFileChooserDialog', { enabled: true });
  await clickInSetup(page, '[data-action=start-import]');
  await page.run(() => {
    const input = document.querySelector('input[type=file][accept^=".opml"]');
    const file = new File(['<opml version="2.0"><body><outline text="Bridge Notes" xmlUrl="https://bridges.example/feed"/></body></opml>'], 'sources.opml');
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  });
  await page.until(() => document.querySelector('.start-arriving')?.textContent.includes('Bridge Notes'));
  assert.equal(app.asked.length, 0, 'no AI before leaving Setup');

  await page.click('[data-action=start-open-feed]');
  await onFeed(page);
  const { agents: { list }, work: { isOn } } = await app.modules();
  assert.deepEqual([list[0].state, isOn], ['approved', false]);
  assert.deepEqual(page.problems.filter((problem) => !/status of 40[04]/.test(problem)), []);

  async function connectAccount() {
    await clickInSetup(page, '[data-action=start-page][data-id=mail-other]');
    await onStep(page, 'Another mail account');
    assert.equal(await page.run(() => document.querySelector('[data-action=start-part][data-id=calendar]').getAttribute('aria-pressed')), 'false');
    await page.click('[data-action=connect-account]');
    await page.until(() => document.querySelector('dialog[open] [name=address]'));
    await page.run(({ address, password, port }) => {
      const form = document.querySelector('dialog[open] #mail-add form') || document.querySelector('dialog[open] [name=address]').form;
      Object.assign(form.elements.address, { value: address });
      Object.assign(form.elements.password, { value: password });
      Object.assign(form.elements.host, { value: '127.0.0.1' });
      Object.assign(form.elements.port, { value: String(port) });
      form.requestSubmit();
    }, { address: USER, password: PASSWORD, port: imap.port });
    await page.until(() => document.querySelector('[data-step=choose]'));
    await look(page, '2-choose');
    await page.run(() => {
      const form = document.querySelector('[data-step=choose]');
      form.querySelector('[name=ai][value=none]').checked = true;
      form.requestSubmit();
    });
    await page.until(() => document.querySelector('[data-step=connected]'));
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('dialog[open] button')].filter((one) => one.checkVisibility()).map(({ textContent }) => textContent)), ['Continue', 'Add another account']);
    await look(page, '2-added');
    await page.click('dialog[open] [data-mail=add]');
    await page.until(() => document.querySelector('dialog[open] [name=address]'));
    await page.click('dialog[open] [data-mail=cancel]');
    await page.until(() => !document.querySelector('dialog[open] [name=address]'));
    assert.deepEqual([(await app.state()).needed, (await app.state()).step], [true, 'sources'], 'an account does not end the setup');
    await page.click('dialog[open] [data-mail=continue]');
    await onStep(page, SOURCES);
    await page.until(() => /Your accounts \(1\)/.test(document.querySelector('.start-sec')?.textContent || ''));
    await clickInSetup(page, '[data-action=start-page][data-id=mail-accounts]');
    await onStep(page, 'Your accounts');
    await page.until(() => /Connected[^]*Private: Counterphase won’t ask your agent to read it\./.test(document.querySelector('.start-stage').textContent));
    await page.click('[data-key=go]');
    await onStep(page, SOURCES);
    assert.equal(await page.run(() => document.querySelector('dialog[open]')), null);
    assert.equal(await page.run(() => document.querySelector('[data-action=start-open-feed]').disabled), false, 'connected account enables Open my Feed');
  }
});

test('a reload, a second tab and going back keep the place and the choices', options, async (t) => {
  const app = await open(t);
  const page = await app.openPage();
  await page.click('[data-key=go]');
  await onStep(page, SOURCES);
  await page.run(() => {
    const input = document.querySelector('#start-add-text');
    input.value = 'bridges.example';
    input.form.requestSubmit();
  });
  await page.until(() => document.querySelector('.start-arriving')?.textContent.includes('Bridge Notes'));
  await reload(page);
  await onStep(page, SOURCES);
  const other = await app.openPage({ width: 390, height: 844 });
  await onStep(other, SOURCES);
  await other.click('[data-action=start-back]');
  await onStep(other, WELCOME);
  await onStep(page, WELCOME);
  await other.click('[data-key=go]');
  await onStep(other, SOURCES);
  await page.until(() => document.querySelector('.start')?.dataset.stage === 'sources');
  await other.until(() => document.querySelector('.start-arriving')?.textContent.includes('Bridge Notes'));
  await other.run(() => {
    const input = document.querySelector('#start-priority-text');
    input.value = 'more baking';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => document.querySelector('#start-priority-text')?.value === 'more baking');
  await page.click('[data-action=start-open-feed]');
  await onFeed(page);
  await other.until(() => !document.querySelector('.start'));
  const { feeds } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'config.json'), 'utf8'));
  assert.deepEqual(feeds.map(({ title }) => title), ['Bridge Notes']);
  const goals = (await app.person('/api/ai/goals')).body.goals.goals;
  assert.ok(goals.some((g) => g.topics?.some((topic) => /baking/i.test(topic.name))), 'priorities saved');
});

/** A page of another site that sends the browser back, as a network does after a sign-in. @param {any} t */
async function openNetwork(t) {
  const site = http.createServer((request, response) => {
    const back = new URL(request.url, 'http://localhost').searchParams.get('back') || '';
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<script>location.href = ${JSON.stringify(back)}</script>`);
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => site.close());
  return (back) => `http://localhost:${/** @type {any} */ (site.address()).port}/?${new URLSearchParams({ back })}`;
}

test('when Counterphase stops, the setup says how to start it, keeps the click and goes on by itself when it is back', options, async (t) => {
  const app = await open(t);
  const page = await app.openPage();
  await onStep(page, WELCOME);
  // As when the program was stopped: nothing answers.
  await page.run(() => {
    window.realFetch = window.fetch;
    window.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  });
  await page.click('[data-key=go]');
  await page.until(() => document.querySelector('#start-note.start-problem')?.textContent.includes('is not running on this computer'));
  const said = await page.run(() => document.querySelector('#start-note').textContent);
  assert.match(said, /^Counterphase is not running on this computer\. Ask your agent to open Counterphase again, or run: .*counterphase\S* open\s+Your earlier choices are kept\.$/);
  assert.equal(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.equal((await app.state()).step, 'welcome', 'the server has not heard of the click');
  // It runs again. The page notices by itself, sends the click it kept, and moves on to Screen 2.
  await page.run(() => { window.fetch = window.realFetch; });
  await page.until(() => !document.querySelector('#start-note.start-problem'));
  await onStep(page, SOURCES);
  const { step } = await app.state();
  await reload(page);
  await onStep(page, SOURCES);
  assert.equal((await app.state()).step, step);
});

test('who signs in to Bluesky chooses whom to bring in, and X opens its own window before anything is sent', options, async (t) => {
  const api = 'https://public.api.bsky.app/xrpc';
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const person = (key, displayName) => ({ did: `did:plc:${key}`, handle: `${key}.example`, displayName });
  const [rowan, wren] = [person('rowan', 'Rowan'), person('wren', 'Wren')];
  const sent = [];
  const x = createXModule({ credentials: fakeCredentials(), sendRequest: /** @type {any} */ (async (request) => { sent.push(request); }) });
  const app = await open(t, {
    also: [...everything(), x],
    pages: {
      ...PAGES,
      'https://bsky.social/oauth/par': { status: 201, headers: {}, body: { request_uri: 'urn:one' } }, 'https://bsky.social/oauth/token': { sub: 'did:plc:ada', scope: 'atproto', access_token: 'invented' }, 'https://bsky.social/oauth/revoke': {},
      [`${api}/app.bsky.graph.getFollows`]: { follows: [rowan, wren, { ...person('moss', 'Moss'), labels: [{ val: '!no-unauthenticated', src: 'did:plc:moss' }] }] },
      [`${api}/app.bsky.feed.getAuthorFeed`]: (url) => ({ feed: url.includes('rowan') ? [{ post: { uri: 'at://did:plc:rowan/app.bsky.feed.post/a', author: rowan, record: { text: 'The ferry is back', createdAt: at }, indexedAt: at } }] : [] }),
    },
  });
  const network = await openNetwork(t);
  const page = await app.openPage();
  await page.click('[data-key=go]');
  await onStep(page, SOURCES);
  await clickInSetup(page, '[data-key=people-bluesky]');
  await page.until(() => /can’t post, and never sees your password/.test(document.querySelector('.people-dialog')?.textContent));
  await look(page, '3-social-ask');
  await page.click('.people-dialog [type=submit]');
  await page.until(() => location.hostname !== '127.0.0.1' || location.protocol === 'chrome-error:');
  const state = app.internet.requests.find(({ url }) => url.endsWith('/oauth/par')).options.form.match(/(?:^|&)state=([^&]+)/)[1];
  await page.call('Page.navigate', { url: network(`${app.origin}/signed-in?${new URLSearchParams({ state, code: 'invented', iss: 'https://bsky.social' })}`) });
  await page.until(() => document.querySelectorAll('.people-list li').length === 2);
  assert.deepEqual(await page.run(() => [location.pathname + location.search, document.querySelector('.people-dialog').textContent.includes('One more person only shows')]), ['/brief', true], 'nothing of the sign-in is left in the address');
  await look(page, '3-social-people');
  await page.run(() => document.querySelectorAll('.people-list input')[1].click());
  await page.until(() => document.querySelector('.people-dialog [type=submit]').textContent === 'Bring in 1 person');
  await page.click('.people-dialog [type=submit]');
  await page.until(() => !document.querySelector('.people-dialog'));
  // Back from the network's own page, Screen 2 shows 1 account chosen on the Bluesky card.
  await page.until(() => /1 account chosen/.test(document.querySelector('[data-social="bluesky"]')?.textContent || ''));
  await clickInSetup(page, '[data-key=people-bluesky]');
  await page.until(() => document.querySelectorAll('.people-list li').length === 2);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.people-list input')].map(({ checked }) => checked)), [true, false], 'the list is still there, as it was left');
  await page.click('.people-dialog [data-people=cancel]');
  await page.until(() => !document.querySelector('.people-dialog'));
  await clickInSetup(page, '[data-action=open-x]');
  await page.until(() => /xAI/.test(document.querySelector('dialog[open]')?.textContent));
  await page.run(() => document.querySelector('dialog[open]').close());
  await page.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
  await page.click('[data-action=start-open-feed]');
  await page.until(() => !document.querySelector('.start') && document.querySelector('.feed-col')?.textContent.includes('The ferry is back'));
  assert.deepEqual(sent, []);
});

test('no models found lets the person continue without AI once one source is added', options, async (t) => {
  const app = await open(t, { found: { clis: [], local: [] } });
  const page = await app.openPage({ width: 390, height: 844 });
  await onStep(page, WELCOME);
  await look(page, '2-ai-none');
  await page.click('[data-action=start-skip-ai]');
  await onStep(page, SOURCES);
  assert.equal(await page.run(() => document.querySelector('[data-action=start-open-feed]').disabled), true);
  await page.run(() => {
    const input = document.querySelector('#start-add-text');
    input.value = 'bridges.example';
    input.form.requestSubmit();
  });
  await page.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
  await page.click('[data-action=start-open-feed]');
  await onFeed(page);
  assert.equal(app.asked.length, 0);
});

test('a suggestion fills in one screen at once, and one that comes later waits', options, async (t) => {
  const app = await open(t);
  await app.meet();
  const page = await app.openPage();
  await app.suggest({ use: ['mail', 'feed'], topics: ['gardens'], feeds: ['bridges.example'], ai: 'Codex' });
  const toldAt = Date.now();
  await app.agent('/api/start/suggested', {});
  await onStep(page, 'Choose your AI models');
  assert.ok(Date.now() - toldAt < 2000, `${Date.now() - toldAt} ms`);
  await page.until(() => document.querySelector('.start-source[aria-pressed=true]'));
  await look(page, '7-one-screen');
  assert.deepEqual([(await app.modules()).agents.list[0].state, (await app.modules()).work.isOn], ['waiting', false]);
  await page.click('[data-action=start-steps]');
  await onStep(page, WELCOME);
  await app.suggest({ topics: ['trains'] });
  await page.until(() => document.querySelector('[data-action=start-take]'));
  await page.click('[data-action=start-take]');
  await onStep(page, 'Choose your AI models');
  await page.click('#start-agent-consent');
  await page.click('[data-key=go]');
  await onFeed(page);
  const { agents: { list } } = await app.modules();
  assert.equal(list[0].state, 'approved', 'the one click approved the opener');
  const { feeds } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'config.json'), 'utf8'));
  assert.deepEqual(feeds.map(({ title }) => title).sort(), ['Bridge Notes']);
});

test('from Settings it opens again, and closing it changes nothing', options, async (t) => {
  const app = await open(t);
  await app.person('/api/start/begin', { topics: ['Gardens'], feeds: ['https://garden.example/feed'], ai: null });
  await app.person('/api/start/finish', {});
  const config = () => fs.readFile(path.join(app.dataDir, 'config.json'), 'utf8');
  const before = await config();
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/settings#general.setup`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  await page.until(() => document.querySelector('#setting-general\\.setup button'));
  await page.click('#setting-general\\.setup button');
  await onStep(page, WELCOME);
  await look(page, '8-again');
  await page.click('[data-action=start-close]');
  await page.until(() => !document.querySelector('.start') && document.querySelector('#setting-general\\.setup'));
  assert.equal(await config(), before);
});
