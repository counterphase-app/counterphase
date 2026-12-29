/** Local checkout only. Run with node web/tests/dev-trial.mjs --open. */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import reading from '../server/modules/reading/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { CONTROL_HEADER, CONTROL_LAUNCH_PATH } from '../server/live-server.mjs';
import { CHROME } from './browser.mjs';
import { duoSources, paraphrasedDuo, prepareDuo } from './duo-fixture.mjs';
import { aiStandIn, highlightHome, startMailPage } from './mail-page-helpers.mjs';
import { fakeCredentials, until } from './server-mail-helpers.mjs';
import { pretendInternet, rss } from './server-sources-helpers.mjs';

const topic = 'Juniper Duo';
const xPost = 'https://x.com/duo_fixture/status/701';
const blueskyApi = 'https://public.api.bsky.app/xrpc';
const favouritePost = 'https://x.com/nia_field/status/702';
const youtube = `https://www.youtube.com/feeds/videos.xml?channel_id=UC${'a'.repeat(22)}`;
const crossPost = 'The North Loop seed swap has moved indoors. Bring labelled envelopes to the library meeting room between ten and noon.';
const ada = { did: 'did:plc:trialada', handle: 'ada.field.example', displayName: 'Ada Vale' };

function overviewSources(pages) {
  const stamp = (hours) => new Date(Date.now() - hours * 3600_000);
  const entry = (title, url, body, hours, fields = '') => `<guid>${url}</guid><link>${url}</link><title>${title}</title>
    <pubDate>${stamp(hours).toUTCString()}</pubDate><description>${body}</description><content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[<p>${body}</p>]]></content:encoded>${fields}`;
  const addFeed = (host, title, ...entries) => {
    const url = `https://${host}.example/feed`;
    pages[url] = rss(title, ...entries);
    return { url, title };
  };
  const transit = 'The Night Ferry winter timetable starts on Monday at Wharf Nine.';
  const gardens = 'The Cedar Court rain garden opens on Saturday after a year of volunteer planting.';
  const feeds = [
    addFeed('wharf', 'Wharf Gazette', entry('Night Ferry adds a later winter crossing', 'https://wharf.example/night',
      `${transit} The last eastbound boat will leave 40 minutes later.`, 1.5)),
    addFeed('quayside', 'Quayside Journal', entry('What the winter ferry timetable means for cyclists', 'https://quayside.example/night',
      `${transit} The operator will keep six cycle spaces unreserved on the final boat.`, 2)),
    addFeed('garden', 'Plot Notes', entry('Cedar Court opens its rain garden', 'https://garden.example/cedar',
      `${gardens} A shallow basin catches water from the community hall roof.`, 2.5)),
    addFeed('ward', 'The Ward Record', entry('Volunteers prepare for the Cedar Court opening', 'https://ward.example/cedar',
      `${gardens} Walking tours start at eleven and leave from the east gate.`, 3)),
    addFeed('footpath', 'Footpath Radio', entry('A winter walk along the old canal', 'https://footpath.example/canal',
      'The host walks the towpath with a local historian and stops at two surviving lock cottages.', 4,
      '<enclosure url="https://footpath.example/canal.mp3" type="audio/mpeg"/><itunes:duration>420</itunes:duration>')),
  ];
  const mastodon = 'https://field.example/api/v1/accounts/7/statuses';
  pages[mastodon].push(...[crossPost, 'The Sunday repair café has a spare sewing machine for drop-in repairs.'].map((body, index) => ({
    ...pages[mastodon][0], id: String(index + 2), url: `https://field.example/@ada/${index + 2}`,
    content: `<p>${body}</p>`, created_at: stamp(index + .5).toISOString(),
  })));
  pages[`${blueskyApi}/app.bsky.actor.getProfile`] = ada;
  pages[`${blueskyApi}/app.bsky.feed.getAuthorFeed`] = { feed: [crossPost, 'The library has put the winter bird survey forms by the entrance.'].map((text, index) => ({
    post: { author: ada, uri: `at://${ada.did}/app.bsky.feed.post/${index}`, record: { text, createdAt: stamp(index + .75).toISOString() } },
  })) };
  pages[youtube] = `<feed xmlns:yt="y" xmlns:media="m" xmlns="http://www.w3.org/2005/Atom"><title>Small Workshop</title>
    <entry><id>yt:video:seedtrays01</id><yt:videoId>seedtrays01</yt:videoId><title>Making seed trays from offcuts</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=seedtrays01"/><published>${stamp(3).toISOString()}</published>
    <media:group><media:description>A short demonstration of cutting slots and assembling a tray without glue.</media:description></media:group></entry></feed>`;
  return feeds;
}

async function run(signal, headless) {
  if (!CHROME) throw new Error('Set CHROME_PATH to an existing Chrome or Chromium executable.');
  await using cleanup = new AsyncDisposableStack();
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-trial-chrome-'));
  cleanup.defer(() => fs.rm(profile, { recursive: true, force: true, maxRetries: 5 }));

  const { feeds, pages, post } = duoSources(paraphrasedDuo);
  feeds.push(...overviewSources(pages));
  const internet = pretendInternet({
    ...pages,
    [`${blueskyApi}/app.bsky.feed.searchPosts`]: { posts: [{
      uri: 'at://did:plc:trial/app.bsky.feed.post/duo',
      author: { did: 'did:plc:trial', handle: 'kit.workshop.example', displayName: 'Kit Rowan' },
      record: {
        text: 'Opening the review unit one-handed took three attempts. It was easier with the hinge facing away from me.',
        createdAt: new Date().toISOString(),
      },
    }] },
  });
  const x = createXModule({
    credentials: fakeCredentials(),
    sendRequest: async ({ kind }) => JSON.stringify({
      id: 'trial-duo', status: 'completed', model: 'grok-4.3',
      output: [{ type: 'message', content: [{
        type: 'output_text',
        text: JSON.stringify(kind === 'people' ? { people: [{
          handle: 'nia_field', display_name: 'Nia Field', headline: 'Repair café',
          posts: [{ url: favouritePost, handle: 'nia_field', kind: 'post',
            time: new Date().toISOString(), text: 'The repair café will have an extra volunteer for bicycle checks on Sunday.' }],
        }] } : {
          headline: 'Juniper Duo launch discussion',
          summary: 'Early reactions focused on the hinge and the outer screen.',
          notable_posts: [{
            url: xPost, author_handle: 'duo_fixture',
            gist: 'A visitor found the outer screen easier to use while standing.',
            time: new Date().toISOString(),
          }],
        }),
        annotations: [{ type: 'url_citation', url: kind === 'people' ? favouritePost : xPost }],
      }] }],
      usage: { input_tokens: 0, output_tokens: 0, cost_in_usd_ticks: 0 },
    }),
  });
  const fixture = await startMailPage({
    home: highlightHome, withOffice: false, hasAgent: false, draftsOnly: true,
    config: { ai: { type: 'none' }, interests: { status: 'chosen', topics: ['Juniper Duo', 'Night Ferry', 'Cedar Court'] }, feeds },
    modules: [sources, reading, aiStandIn(), x],
    baseModules: ['choices'], fetchFn: internet.fetchFn,
  });
  cleanup.defer(fixture.close);
  if (signal.aborted) return;
  const person = async (route, body) => ({
    body: await fixture.call(route.slice('/api/'.length), body), status: 200,
  });
  const refresh = async () => {
    await fixture.call('refresh', {});
    await until(async () => !(await fixture.call('items')).refreshing, 'Feed refresh');
  };
  await prepareDuo({ person, internet, refresh }, paraphrasedDuo, post);
  if (signal.aborted) return;
  await fixture.call('sources/add', { address: 'https://bsky.app/profile/ada.field.example' });
  await fixture.call('sources/add', { address: youtube });
  await fixture.call('x/people', { handles: ['nia_field'] });
  await fixture.call('sources/discovery', { action: 'add', provider: 'bluesky', publicTopic: true, query: topic });
  await fixture.call('sources/refresh', {});
  await fixture.call('x/topic-add', { query: topic });
  await fixture.call('x/enable', {
    key: 'xai-fictional-trial', agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 5,
  });
  await fixture.call('x/refresh', { force: true });
  await refresh();
  await until(async () => {
    const { items } = await fixture.call('items');
    return [xPost, favouritePost, 'https://bsky.app/profile/did:plc:trialada/post/0', 'https://www.youtube.com/watch?v=seedtrays01']
      .every((url) => items.some(({ sourceUrl }) => sourceUrl === url))
      && items.some(({ extra }) => extra?.discoveryProvider === 'bluesky');
  }, 'fictional X and Bluesky results');
  await until(async () => (await fixture.call('items')).items.some(({ title }) =>
    title === highlightHome[0].subject), 'fictional Inbox');
  if (signal.aborted) return;

  // The seeder redeemed the first capability. Ask the worker for a fresh one for the browser.
  const { controlToken } = JSON.parse(await fs.readFile(path.join(fixture.dataDir, 'running.json'), 'utf8'));
  const response = await fetch(fixture.origin + CONTROL_LAUNCH_PATH, {
    method: 'POST', headers: { [CONTROL_HEADER]: controlToken }, redirect: 'error',
  });
  if (!response.ok) throw new Error('Could not prepare the local browser session.');
  const launch = new URL((await response.json()).url);
  launch.pathname = '/feed';
  if (signal.aborted) return;
  console.log('Opening Counterphase Trial with fictional Feed and Mail.');
  await openTrialBrowser({ launch, profile, signal, headless });
}

async function openTrialBrowser({ launch, profile, signal, headless }) {
  const chrome = spawn(CHROME, [
    ...trialBrowserFlags(launch.host), `--user-data-dir=${profile}`, '--remote-debugging-pipe',
    ...(headless ? ['--headless=new', '--remote-debugging-port=0', 'about:blank'] : ['--app=about:blank']),
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const command = chrome.stdio[3];
  const events = chrome.stdio[4];
  const ended = new Promise((resolve) => chrome.once('close', resolve));
  let killTimer;
  const stop = () => {
    chrome.kill('SIGTERM');
    killTimer ??= setTimeout(() => chrome.kill('SIGKILL'), 5_000);
  };
  const timer = setTimeout(stop, 20_000);
  let ready = false;
  let closing = false;
  let target;
  let failure;
  const fail = () => {
    failure = new Error('Could not open the isolated Chrome window.');
    stop();
  };
  const send = (id, method, params = {}, sessionId) =>
    command.write(JSON.stringify({ id, method, params, sessionId }) + '\0');

  // Chrome's private debugging pipe uses NUL-delimited messages. It keeps the
  // launch capability out of the command line and lets closing the window stop the worker.
  let pending = '';
  command.on('error', () => { if (!ready && !signal.aborted) fail(); });
  events.on('error', fail);
  chrome.on('error', fail);
  events.setEncoding('utf8').on('data', (chunk) => {
    pending += chunk;
    let split;
    while ((split = pending.indexOf('\0')) >= 0) {
      const message = JSON.parse(pending.slice(0, split));
      pending = pending.slice(split + 1);
      if (message.error || message.result?.errorText) return fail();
      if (message.method === 'Target.targetCreated' && !target && message.params.targetInfo.type === 'page') {
        target = message.params.targetInfo.targetId;
        send(2, 'Target.attachToTarget', { targetId: target, flatten: true });
      } else if (message.id === 2) {
        send(3, 'Page.navigate', { url: launch.href }, message.result.sessionId);
      } else if (message.id === 3) {
        ready = true;
        clearTimeout(timer);
      } else if (message.method === 'Target.targetDestroyed' && message.params.targetId === target) {
        closing = true;
        stop();
      }
    }
  });
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  else send(1, 'Target.setDiscoverTargets', { discover: true });

  const code = await ended;
  clearTimeout(killTimer);
  clearTimeout(timer);
  signal.removeEventListener('abort', stop);
  if (!signal.aborted && !closing && (failure || !ready || code !== 0)) {
    throw failure || new Error('The isolated Chrome window closed unexpectedly.');
  }
}

const trialBrowserFlags = (host) => [
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--use-mock-keychain', '--password-store=basic', '--disable-background-networking',
  '--disable-component-update', '--disable-sync', '--disable-quic', '--disable-background-mode',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
  '--proxy-server=http://trial-proxy.invalid:1', `--proxy-bypass-list=<-loopback>;${host}`,
];

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  try {
    const args = process.argv.slice(2);
    if (args[0] !== '--open' || args.length > 2 || (args.length === 2 && args[1] !== '--headless')) {
      console.log('Run node web/tests/dev-trial.mjs --open to open the trial.');
    } else {
      await run(stop.signal, args[1] === '--headless');
    }
  } catch {
    console.error('Could not run Counterphase Trial. Check that Node and Chrome are available.');
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
  }
}
