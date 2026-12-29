// Run with node --test web/tests/production-parity.mjs under a loopback-only sandbox.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { CHROME, openBrowser } from './browser.mjs';
import { clickMediaTarget } from './media-click.mjs';
import { MAILS, STORIES, startParityWorld } from './production-parity-fixture.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const output = fileURLToPath(new URL('../../../parity-production/', import.meta.url));
const sizes = [[2508, 1300], [1440, 900], [1280, 800], [390, 844]];
const palettes = [
  ['paper', 'light', 'rgb(255, 255, 255)', 'rgb(13, 13, 13)'],
  ['ink', 'black', 'rgb(15, 15, 15)', 'rgb(243, 243, 243)'],
];

async function waitFor(page, selector, text, click = false) {
  const deadline = Date.now() + 6500;
  do {
    const found = await page.run((css, expected, activate) => {
      const node = [...document.querySelectorAll(css)].find(element =>
        element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
        && (!expected || (element.innerText ?? element.textContent).includes(expected)));
      if (!node) return false;
      if (activate) node.click();
      return true;
    }, selector, text, click);
    if (found) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  } while (Date.now() < deadline);
  assert.fail(`Missing visible ${selector}${text ? ` containing "${text}"` : ''}`);
}

const click = (selector, text) => page => waitFor(page, selector, text, true);
const story = type => [
  type, 'feed', `.detail-col .rd.k-${type} .detail-title`, STORIES.find(item => item.itemType === type).title,
  click(`.lp [data-feed-type="${type}"] .open`),
];
const mail = title => async (page, server) => {
  const item = (await server.call('items')).items.find(item => item.title === title);
  assert.ok(item, `Synthetic mail missing: ${title}`);
  await page.run(() => document.querySelectorAll('.feed-col details, .lp details').forEach(node => { node.open = true; }));
  await waitFor(page, `.feed-col [data-action="select-item"][data-id="${item.id}"]`, null, true);
};
const reply = async (page, server) => {
  await mail(MAILS[0].subject)(page, server);
  const suggestion = '.mail-write [data-action="mail-quick-reply"]';
  await waitFor(page, suggestion, 'Thanks for asking.');
  await clickMediaTarget(page, suggestion);
};
const glance = async (page, server, width) => {
  if (width < 760) {
    await click('.route-design-tabs [data-action="toggle-panel"]')(page);
    await click('[role="menuitem"]', 'Glance')(page);
  } else {
    await click('.panel-rail [data-tab="glance"], .route-design-rail [data-tab="glance"]')(page);
  }
};

const groups = [
  [{}, [
    ['brief-edition', 'brief', '.memo .bl .bl-text'],
    ['feed', 'feed', '.lp [data-feed-type="article"]'],
    ...['podcast', 'video', 'article', 'newsletter'].map(story),
    ['mail-message', 'mail', '.detail-col .detail-title', MAILS[0].subject, mail(MAILS[0].subject)],
    ['mail-parcel', 'mail', '.detail-col .fcs', '12 Mill Lane', mail('Your parcel is ready to collect')],
    ['mail-reply', 'mail', '.route-reply #draft-text[contenteditable="true"]', 'Thanks for asking.', reply],
    ['agenda', 'calendar', '.cal-agenda .cal-row', 'Birthday of Ines'],
    ['menu', 'feed', '.route-design-profile .menu', 'Ink', click('.hd [data-menu="phone-places"]')],
    ['glance', 'brief', '.route-design-glance [data-widget="month"] .mc', null, glance],
    ['activity', 'brief', '.route-design-activity .acp', 'Mail sorting', click('.hd [data-menu="design-activity"]')],
  ]],
  [{ writer: 'fail' }, [['brief-failed', 'brief', '.memo .st4', 'Couldn’t update your Brief']]],
  [{ mails: [], events: false }, [['mail-quiet', 'mail', '.mail-status h2', 'Nothing waiting']]],
];

function measure(selector, expected) {
  const shown = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible';
  const find = css => [...document.querySelectorAll(css)].find(shown);
  const target = [...document.querySelectorAll(selector)].find(element =>
    shown(element) && (!expected || (element.innerText ?? element.textContent).includes(expected)));
  const surface = document.querySelector('.route-design.app');
  const style = getComputedStyle(surface);
  const box = element => {
    const r = element.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom].map(Math.round);
  };
  const clipped = [];
  for (const element of document.querySelectorAll('.route-design h1, .route-design h2, .route-design button')) {
    if (!shown(element)) continue;
    const [left, , right] = box(element);
    if (left >= -1 && right <= innerWidth + 1) continue;
    let scroller = element.parentElement;
    while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement;
    if (!scroller) clipped.push(element.getAttribute('aria-label') || element.textContent.trim().slice(0, 60));
  }
  return {
    route: location.pathname, theme: document.documentElement.dataset.theme,
    dark: surface.classList.contains('dark'), background: style.backgroundColor, color: style.color,
    font: style.fontFamily, viewport: [innerWidth, innerHeight],
    overflow: document.documentElement.scrollWidth - innerWidth, clipped,
    target: target ? box(target) : null, header: find('.route-design-header .hd, .route-design-header .sb') ? true : false,
    pane: find('.detail-col, .lp, .memo, .cal-agenda') ? true : false,
  };
}

test('PROMPT-4 production routes', { timeout: 900_000 }, async t => {
  assert.ok(CHROME, 'Chrome is required');
  await mkdir(output, { recursive: true, mode: 0o700 });
  const external = await realpath(output);
  assert.ok(!external.startsWith(await realpath(repo) + path.sep));
  assert.equal(spawnSync('git', ['-C', external, 'rev-parse', '--is-inside-work-tree']).status, 128);
  const evidence = path.join(external, 'results.jsonl');
  await writeFile(evidence, '', { mode: 0o600 });
  const browser = await openBrowser({ flags: [
    '--disable-background-networking', '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => browser.close());

  for (const [fixture, states] of groups) {
    const server = await startParityWorld(t, fixture);
    for (const [name, route, selector, expected, activate] of states) {
      for (const [width, height] of sizes) for (const [palette, theme, background, color] of palettes) {
        await t.test(`${name} ${width}x${height} ${palette}`, async () => {
          const record = { name, width, height, palette };
          let page;
          try {
            page = await browser.page(null, { width, height, isDark: theme === 'black', before: `
              if (location.origin !== ${JSON.stringify(server.origin)}) throw Error('Unexpected parity origin');
              localStorage.clear();
              sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
            ` });
            await page.goTo(`${server.origin}/${route}`);
            await waitFor(page, '.route-design.app');
            if (await page.run(() => document.documentElement.dataset.theme) !== theme) {
              await click('.hd [data-menu="phone-places"]')(page);
              await click('.route-design-profile [role="menuitemradio"]', palette === 'ink' ? 'Ink' : 'Paper')(page);
            }
            await activate?.(page, server, width);
            await waitFor(page, selector, expected);
            await page.run(() => document.fonts.ready.then(() => true));
            const result = record.render = await page.run(measure, selector, expected);
            if (process.env.COUNTERPHASE_PARITY_SHOTS) await page.picture(path.join(external, `${name}-${width}-${palette}.png`));
            const failures = [
              [result.route === '/' + route, 'production route'],
              [result.theme === theme && result.dark === (theme === 'black'), 'active palette'],
              [result.background === background && result.color === color, 'computed palette colours'],
              [/Geist/i.test(result.font), 'design typography'],
              [result.viewport[0] === width && result.viewport[1] === height, 'viewport'],
              [result.header && result.pane, 'production header and content pane'],
              [result.target && result.target[2] > result.target[0] && result.target[3] > result.target[1]
                && result.target[0] >= -1 && result.target[2] <= width + 1, 'state geometry'],
              [result.overflow <= 1 && !result.clipped.length, 'horizontal overflow'],
            ].filter(([passed]) => !passed).map(([, label]) => label);
            assert.ok(!failures.length, failures.join(', '));
          } catch (error) {
            record.failure = error.message;
            if (page && !record.render) record.observed = await page.run(() => ({
              theme: document.documentElement.dataset.theme,
              headings: [...document.querySelectorAll('.route-design :is(h1,h2), .design-popover h2')]
                .slice(0, 8).map(node => node.textContent.trim()),
              status: document.querySelector('.memo .st4, .mail-status')?.textContent.trim().slice(0, 160),
            })).catch(() => undefined);
            throw error;
          } finally {
            await page?.close();
            await appendFile(evidence, JSON.stringify(record) + '\n');
          }
        });
      }
    }
  }
});
