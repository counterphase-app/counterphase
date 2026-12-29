// Side-by-side pictures of the design prototype (left) and the production app (right), state by state.
// Run: COUNTERPHASE_DESIGN_DIR=<folder with prototype.html> node web/tests/design-pairs.mjs [--only=brief,feed] [--sizes=1440x900,390x844] [--themes=Mist,Paper]
// Pictures go to COUNTERPHASE_PAIRS_DIR (default: a "design-pairs" folder beside the checkout). Invented data only; the browser
// may reach only this computer, so the prototype's web font is replaced by the app's own copy of Geist.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHROME, openBrowser } from './browser.mjs';
import { MAILS, STORIES, startParityWorld } from './production-parity-fixture.mjs';
import { hasOpenssl, startAudioHost, withAudio } from './audio-host.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const designDir = process.env.COUNTERPHASE_DESIGN_DIR || path.join(repo, 'design/counterphase-design');
const output = process.env.COUNTERPHASE_PAIRS_DIR || path.resolve(repo, '..', 'design-pairs');
// The later PROMPT-4 bundle has pictures of more states (readers, Activity, Newsletter in Mail). Its prototype and
// reader reference files are damaged, so "shot:NAME" uses its screens/<width>-NAME[-theme].png picture instead.
const docsDir = process.env.COUNTERPHASE_DESIGN_DOCS_DIR || path.join(repo, 'docs/counterphase-design');
const prototype = path.join(designDir, 'prototype.html');
function screenOf(name, width, theme) {
  const files = [`${width}-${name}-${theme.toLowerCase()}.png`, `${width}-${name}.png`].map(file => path.join(docsDir, 'screens', file));
  return files.find(existsSync);
}
const font = pathToFileURL(path.join(repo, 'web/assets/Geist-Variable.woff2')).href;
const THEME_IDS = { Paper: 'light', Mist: 'paper', Ink: 'black', Harbour: 'graphite' };
const DEFAULT_RUNS = [
  ...[[1440, 900], [1280, 800], [390, 844]].map(size => [size, 'Mist']),
  ...['Paper', 'Ink', 'Harbour'].map(theme => [[1440, 900], theme]),
];

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(page, selector, text, activate = false, timeout = 6500) {
  const deadline = Date.now() + timeout;
  do {
    const found = await page.run((css, expected, click) => {
      const node = [...document.querySelectorAll(css)].find(element => element.getClientRects().length
        && getComputedStyle(element).visibility === 'visible'
        && (!expected || (element.innerText ?? element.textContent).includes(expected)));
      if (!node) return false;
      if (click) node.click();
      return true;
    }, selector, text, activate).catch(() => false);
    if (found) return true;
    await pause(80);
  } while (Date.now() < deadline);
  throw new Error(`Missing visible ${selector}${text ? ` containing "${text}"` : ''}`);
}
const click = (selector, text) => page => waitFor(page, selector, text, true);
const openAll = page => page.run(() => document.querySelectorAll('.feed-col details, .lp details').forEach(node => { node.open = true; }));
const story = type => async page => {
  await waitFor(page, `.lp [data-feed-type="${type}"] .open`, null, true);
  await waitFor(page, `.detail-col .rd.k-${type} .detail-title`, STORIES.find(item => item.itemType === type).title);
};
const mail = title => async (page, server) => {
  const item = (await server.call('items')).items.find(entry => entry.title === title);
  if (!item) throw new Error(`Synthetic mail missing: ${title}`);
  await openAll(page);
  await waitFor(page, `.feed-col [data-action="select-item"][data-id="${item.id}"]`, null, true);
  await waitFor(page, '.detail-col .detail-title', title);
};
/** Opens the podcast in Feed and starts it; the synthetic file plays when the audio host is running. */
const playEpisode = async page => {
  await story('podcast')(page);
  await click('.detail-col [data-action="pod-play"]')(page);
  await pause(1200);
};
const go = section => async page => {
  // On a phone the open item covers the tabs; step back to the list first.
  await page.run(() => [...document.querySelectorAll('[data-action="close-detail"], [data-action="back-to-brief"]')].find(node => node.getClientRects().length)?.click());
  await pause(400);
  await waitFor(page, `[data-action="nav"][data-section="${section}"]`, null, true);
  await pause(600);
};
const panel = tab => async (page, server, width) => {
  if (width < 760) {
    await click('.route-design-tabs [data-action="toggle-panel"]')(page);
    await click('[role="menuitem"]', { glance: 'Glance', summary: 'Context', ask: 'Ask' }[tab])(page);
  } else {
    // Closed, the panel leaves no rail (design of 21 December): the top-bar Panel button opens it, then the tab.
    if (!await page.run(() => document.querySelector('.ask .ah'))) await click('.hd .panel-toggle')(page);
    await click(`.ask .ah [data-tab="${tab}"], .panel [data-tab="${tab}"], [role="tab"][data-tab="${tab}"]`)(page);
  }
  await pause(400);
};
const settings = (label) => async page => {
  await click('.hd [data-menu="phone-places"]')(page);
  await click('.route-design-profile [role="menuitem"]', 'Settings')(page);
  await pause(500);
  if (label) await click('.settings-nav button, nav button, [role="tab"], a', label)(page);
  await pause(500);
};

/** Scrolls the list column so the first visible element containing the text sits near the top (design and app alike). */
const scrollTo = (text, then) => async (page, ...rest) => {
  if (then) await then(page, ...rest);
  await page.run(expected => {
    const node = [...document.querySelectorAll('h2, summary, button.fold, .fold')].find(item => item.getClientRects().length && item.textContent.replace(/\s+/g, ' ').includes(expected));
    if (!node) return false;
    for (let box = node.parentElement; box; box = box.parentElement) {
      if (box.scrollHeight > box.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(box).overflowY)) {
        box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top - 24;
        return true;
      }
    }
    return false;
  }, text);
  await pause(400);
};
const tab = label => async page => {
  // Priority and Newest are a sort menu now, and Saved a button of its own beside the four lists (design of 21 December).
  if (['Priority', 'Newest'].includes(label) && await page.run(() => Boolean(document.querySelector('.feed-col .feed-sort')))) {
    if (!await page.run(wanted => document.querySelector('.feed-col .feed-sort')?.textContent.includes(wanted), label)) {
      await click('.feed-col .feed-sort')(page);
      await click('[role^="menuitem"]', label)(page);
    }
  } else await waitFor(page, '.feed-col .switch-tabs button, .lp .seg button, .feed-col .feed-saved', label, true);
  await pause(600);
};
/** Mail opens in List now; the card measures and pictures choose Cards first. */
const cards = then => async (page, ...rest) => {
  await waitFor(page, '.feed-col .list-view [data-view="cards"]', null, true);
  await pause(500);
  if (then) await then(page, ...rest);
};

// [id, prototype state, app fixture, app route, steps, prototype steps]
export const STATES = [
  ['brief', 'Prototype', { writer: 'rich' }, 'brief', page => waitFor(page, '.memo .bl .bl-text')],
  ['brief-with-image', 'Brief with image', { writer: 'rich' }, 'brief', page => waitFor(page, '.memo .bl .bl-text')],
  ['brief-short', 'Short Brief', { writer: 'rich' }, 'brief', click('.memo [role="tab"], .memo button', 'Short read')],
  ['brief-refreshing', 'Refreshing', { writer: 'rich' }, 'brief', page => waitFor(page, '.memo')],
  ['brief-first-preparation', 'First preparation', { mails: [], events: false }, 'brief', page => waitFor(page, '.memo, .route-design.app')],
  ['brief-writer-unavailable', 'Writer unavailable', { writer: 'fail' }, 'brief', page => waitFor(page, '.memo .st4')],
  ['feed', 'Feed by importance', {}, 'feed', page => waitFor(page, '.lp [data-feed-type="article"]')],
  ['feed-lower-open', 'Feed, lower priority open', {}, 'feed', async page => { await openAll(page); await pause(300); }],
  ['feed-knowing', 'Feed by importance', {}, 'feed', scrollTo('Worth knowing', page => waitFor(page, '.lp [data-feed-type="article"]')), scrollTo('Worth knowing')],
  ['feed-lower-bar', 'Feed by importance', {}, 'feed', scrollTo('Lower priority', page => waitFor(page, '.lp [data-feed-type="article"]')), scrollTo('Lower priority')],
  ['feed-lower-rows', 'Feed, lower priority open', {}, 'feed', scrollTo('Lower priority', async page => { await openAll(page); await pause(300); }), scrollTo('Lower priority')],
  ['feed-newest', 'Feed by importance', {}, 'feed', tab('Newest'), tab('Newest')],
  ['feed-saved', 'Feed by importance', {}, 'feed', tab('Saved'), tab('Saved')],
  ['mail-knowing', 'Mail by importance', {}, 'mail', scrollTo('Worth knowing', page => waitFor(page, '.feed-col [data-action="select-item"]')), scrollTo('Worth knowing')],
  ['mail-newest', 'Mail by importance', {}, 'mail', tab('Newest'), tab('Newest')],
  ['story-open', 'shot:article-open', {}, 'feed', story('article')],
  ['episode', 'shot:podcast-open', {}, 'feed', story('podcast')],
  ['episode-playing', 'shot:podcast-playing', {}, 'feed', async page => {
    await story('podcast')(page);
    await page.run(() => document.querySelector('.detail-col [data-action="play-media"], .detail-col [data-action*="play"]')?.click());
    await pause(600);
  }],
  ['episode-with-panel', 'Glance', {}, 'feed', async (page, server, width) => { await story('podcast')(page); await panel('glance')(page, server, width); }],
  ['video', 'shot:video-open', {}, 'feed', story('video')],
  ['newsletter', 'shot:newsletter-open', {}, 'feed', story('newsletter')],
  ['mail', 'Mail by importance', {}, 'mail', page => waitFor(page, '.feed-col [data-action="select-item"]')],
  ['message-open', 'Message open', {}, 'mail', mail(MAILS[0].subject)],
  ['message-open-cards', 'Message open', {}, 'mail', cards(mail(MAILS[0].subject))],
  ['mail-cards', 'Mail by importance', {}, 'mail', cards(page => waitFor(page, '.feed-col [data-action="select-item"]'))],
  ['reply-ready', 'Reply ready', {}, 'mail', async (page, server) => {
    await mail(MAILS[0].subject)(page, server);
    await waitFor(page, '.mail-write [data-action="mail-quick-reply"]', 'Thanks for asking.', true);
    await pause(400);
  }],
  ['reply-writing', 'Reply', {}, 'mail', async (page, server) => {
    await mail(MAILS[0].subject)(page, server);
    await waitFor(page, '.detail-col [data-action="mail-reply"], .detail-col button', 'Reply', true);
    await pause(600);
  }],
  ['newsletter-in-mail', 'shot:newsletter-in-mail', {}, 'mail', mail('On mending things')],
  ['agenda', 'Agenda', {}, 'calendar', page => waitFor(page, '.cal-agenda .cal-row')],
  ['find', 'Find', {}, 'brief', async page => { await click('.hd [data-action="open-find"]')(page); await pause(400); }],
  ['profile-menu', 'Profile menu', {}, 'brief', click('.hd [data-menu="phone-places"]')],
  ['panel-closed', 'Panel closed', {}, 'brief', page => waitFor(page, '.memo')],
  ['glance', 'Glance', {}, 'brief', panel('glance')],
  ['context', 'Context, article', {}, 'feed', async (page, server, width) => { await story('article')(page); await panel('summary')(page, server, width); }],
  ['ask', 'Ask sees what is open', {}, 'feed', async (page, server, width) => { await story('article')(page); await panel('ask')(page, server, width); }],
  ['activity', 'shot:activity-calm', {}, 'brief', click('.hd [data-menu="design-activity"]')],
  ['settings', 'Settings', {}, 'brief', settings()],
  ['settings-intelligence', 'Intelligence', {}, 'brief', settings('Intelligence')],
  ['settings-usage', 'Usage', {}, 'brief', settings('Usage')],
  ['settings-appearance', 'Appearance', {}, 'brief', settings('Appearance')],
  ['settings-sources', 'Sources', {}, 'brief', settings('Sources')],
  ['settings-accounts', 'Accounts', {}, 'brief', settings('Accounts')],
  ['mini-player', 'Glance, playing', {}, 'feed', async (page, server, width) => {
    await playEpisode(page); await go('today')(page); await panel('glance')(page, server, width);
  }],
  ['playing-panel-closed', 'shot:listening-from-the-brief', {}, 'feed', async page => { await playEpisode(page); await go('today')(page); }],
  ['playing-in-mail', 'Panel closed', {}, 'feed', async page => { await playEpisode(page); await go('mail')(page); }],
  ['taking-a-note', 'shot:taking-a-note', {}, 'feed', async page => {
    await playEpisode(page);
    await click('.now-playing [data-action="add-item-note"], .detail-col [data-action="add-item-note"][data-timed]')(page);
    await pause(400);
  }],
];

// Pictures are only ever written inside the pairs folder, never over the design files.
function safeOutput(file) {
  const target = path.resolve(file);
  if (!target.startsWith(path.resolve(output) + path.sep) || !target.endsWith('.png')) throw new Error(`Refusing to write ${target}`);
  return target;
}

export async function captureReference(browser, state, theme, width, height, file, extra, inspect) {
  if (state.startsWith('shot:')) {
    const picture = screenOf(state.slice(5), width, theme);
    if (!picture) throw new Error(`No ${width} picture of ${state.slice(5)}`);
    if (inspect) return null;
    return writeFile(safeOutput(file), await readFile(picture));
  }
  const page = await browser.page(null, { width, height, before: `document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = "@font-face{font-family:Geist;src:url('${font}') format('woff2');font-weight:100 900}";
    document.head.append(style);
  });` });
  try {
    await page.goTo(`${pathToFileURL(prototype).href}?start=${encodeURIComponent(state)}&palette=${theme}`);
    await page.run(() => document.fonts.ready.then(() => true));
    await pause(700);
    if (extra) { await extra(page); await pause(400); }
    if (inspect) return await page.run(inspect);
    await page.picture(safeOutput(file));
  } finally { await page.close(); }
}

export async function captureApp(browser, server, route, steps, theme, width, height, file, inspect) {
  const page = await browser.page(null, { width, height, isDark: ['Ink', 'Harbour'].includes(theme), before: `
    if (location.origin !== ${JSON.stringify(server.origin)}) throw Error('Unexpected origin');
    localStorage.clear();
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});` });
  try {
    await page.goTo(`${server.origin}/${route}`);
    await waitFor(page, '.route-design.app', null, false, 15000);
    // The first state from the server can arrive after the page is drawn, so choose the theme once it has settled.
    await pause(1200);
    for (let attempt = 0; attempt < 3 && await page.run(() => document.documentElement.dataset.theme) !== THEME_IDS[theme]; attempt += 1) {
      await click('.hd [data-menu="phone-places"]')(page);
      await click('.route-design-profile [role="menuitemradio"]', theme)(page);
      await page.run(() => document.activeElement?.blur());
      await page.press('Escape');
      await pause(500);
    }
    await steps?.(page, server, width);
    await page.run(() => document.fonts.ready.then(() => true));
    const shown = await page.run(() => document.documentElement.dataset.theme);
    if (shown !== THEME_IDS[theme]) throw new Error(`Theme ${shown} instead of ${THEME_IDS[theme]}`);
    await pause(500);
    if (inspect) return await page.run(inspect);
    await page.picture(safeOutput(file));
  } finally { await page.close(); }
}

async function composePair(browser, left, right, width, height, file, title) {
  const page = await browser.page(null, { width: width * 2 + 24, height: height + 28, isPhone: false });
  try {
    const [a, b] = await Promise.all([left, right].map(async name => existsSync(name)
      ? `data:image/png;base64,${(await readFile(name)).toString('base64')}` : ''));
    const html = `<body style="margin:0;background:#777;font:600 13px system-ui;color:#fff">
      <div style="display:flex;gap:24px;height:28px;align-items:center"><span style="width:${width}px;padding-left:6px">Design: ${title}</span><span>App</span></div>
      <div style="display:flex;gap:24px">${[a, b].map(src => src ? `<img src="${src}" width="${width}" height="${height}">` : `<div style="width:${width}px;height:${height}px;background:#300;display:grid;place-items:center">not captured</div>`).join('')}</div></body>`;
    await page.goTo(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
    await page.run(() => Promise.all([...document.images].map(image => image.decode())).then(() => true));
    await page.picture(safeOutput(file));
  } finally { await page.close(); }
}

export const BROWSER_FLAGS = ['--allow-file-access-from-files', '--disable-background-networking',
  '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost'];

async function main() {
  if (!CHROME) throw new Error('Chrome is required');
  if (!existsSync(prototype)) throw new Error(`No prototype at ${prototype}; set COUNTERPHASE_DESIGN_DIR`);
  if (!existsSync(path.join(docsDir, 'screens'))) throw new Error(`No PROMPT-4 screens in ${docsDir}; set COUNTERPHASE_DESIGN_DOCS_DIR`);
  const only = args.only ? new Set(args.only.split(',')) : null;
  const runs = args.sizes || args.themes
    ? (args.sizes || '1440x900').split(',').flatMap(size => (args.themes || 'Mist').split(',').map(theme => [size.split('x').map(Number), theme]))
    : DEFAULT_RUNS;
  for (const folder of [repo, designDir, docsDir]) {
    if ((path.resolve(output) + path.sep).startsWith(path.resolve(folder) + path.sep)) throw new Error(`Choose a pairs folder outside ${folder}`);
  }
  const raw = path.join(output, 'raw');
  await mkdir(raw, { recursive: true });
  const cleanups = [];
  const t = { after: fn => cleanups.push(fn) };
  // The podcast plays for real from a synthetic file, so the playback states show a playing player.
  const audio = hasOpenssl() ? await startAudioHost(t) : null;
  const browser = await openBrowser({ flags: audio ? withAudio(BROWSER_FLAGS, audio) : BROWSER_FLAGS });
  const worlds = new Map();
  const world = async fixture => {
    const key = JSON.stringify(fixture);
    if (!worlds.has(key)) worlds.set(key, await startParityWorld(t, fixture));
    return worlds.get(key);
  };
  const failures = [];
  try {
    for (const [id, reference, fixture, route, steps, referenceSteps] of STATES) {
      if (only && !only.has(id)) continue;
      const server = await world(fixture);
      await server.call('brief/choices', { gettingStartedHidden: true }).catch(() => {});
      for (const [[width, height], theme] of runs) {
        const name = `${id}-${width}-${theme.toLowerCase()}`;
        const left = path.join(raw, `${name}-design.png`), right = path.join(raw, `${name}-app.png`);
        try { await captureReference(browser, reference, theme, width, height, left, referenceSteps); }
        catch (error) { failures.push(`${name} design: ${error.message}`); }
        try { await captureApp(browser, server, route, steps, theme, width, height, right); }
        catch (error) { failures.push(`${name} app: ${error.message}`); }
        await composePair(browser, left, right, width, height, path.join(output, `${name}.png`), reference.startsWith('shot:') ? `PROMPT-4 screen ${path.basename(screenOf(reference.slice(5), width, theme) || reference.slice(5))}` : reference);
        process.stdout.write(`${name}\n`);
      }
    }
  } finally {
    await browser.close();
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
  await writeFile(path.join(output, 'failures.txt'), failures.join('\n') + '\n');
  if (failures.length) console.log(`\n${failures.length} captures failed:\n${failures.join('\n')}`);
  console.log(`Pairs in ${output}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
