import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createServerClient } from '../server/mcp/client.mjs';
import { createTools } from '../server/mcp/tools.mjs';

import layout from '../server/modules/layout/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import { approveAgent, testAgent } from './approved-agent.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { audio, buyingGuide, captions, decoys, duo, duoFixture, guideUrl, paraphrasedDuo, privateUrl } from './duo-fixture.mjs';
import { HOME, aiStandIn, highlightHome, letter, startMailPage } from './mail-page-helpers.mjs';
import { startAsk } from './ask-helpers.mjs';
import { openPaper, PICTURE, png } from './server-reading-helpers.mjs';
import { showGlanceWidget, openPanelTab, sortFeed, sortMail, mailInCards } from './page-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const records = [
  ['Northbank Gazette', 'Leah Reed', 'Flood barrier holds during first trial',
    'The Northbank flood barrier trial began on Tuesday with three gates closed. Water stayed below the marked line throughout the morning.'],
  ['Estuary Dispatch', 'Amir Vale', 'Crews report on the Northbank gates',
    'The Northbank flood barrier trial began on Tuesday with three gates closed. The harbour crew reopened one gate after the tide turned.'],
  ['Marsh Observer', 'Jo Chen', 'What the trial meant for the wetlands',
    'The Northbank flood barrier trial began on Tuesday with three gates closed. Surveyors saw no change in the water level by the reed beds.'],
  ['Harbour Bulletin', 'Nina Moss', 'River traffic resumes after gate checks',
    'The Northbank flood barrier trial began on Tuesday with three gates closed. Ferries resumed after a second inspection in the afternoon.'],
];
const context = records[0][3].split('. ')[0] + '.';
const expectedPassages = records.map((record, index) => [
  ...(index === 0 ? [context] : []),
  record[3].slice(context.length + 1),
]);
const briefs = [
  'Library opens its map archive', 'Night bus adds a market stop', 'Museum lends its clock collection',
  'Potters return to the old kiln', 'Orchard volunteers plant pear trees', 'Choir moves rehearsals to the hall',
  'Bridge lamps get new shades', 'Market extends its Saturday hours', 'Swimming club restores its trophies',
  'Botanical garden opens the glasshouse', 'Bakery brings back rye loaves', 'Bookshop moves into the old bank',
];

async function feedFixture(t) {
  const feeds = [];
  const pages = {};
  const date = (hours) => new Date(Date.now() - hours * 3600_000).toUTCString();
  for (const [index, [source, author, title, body]] of records.entries()) {
    const origin = `https://reports-${index}.example`;
    const url = origin + '/rss';
    feeds.push({ url, title: source });
    const item = (id, headline, text, hours) => `<item><guid>${id}</guid><title>${headline}</title>
      <link>${origin}/${id}</link><pubDate>${date(hours)}</pubDate><dc:creator>${author}</dc:creator>
      <content:encoded><![CDATA[<p>${text}</p>]]></content:encoded></item>`;
    pages[url] = `<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
      <channel><title>${source}</title><link>${origin}</link>
      ${item('barrier', title, body, index + 1)}
      ${index === 0 ? briefs.map((headline, n) => item(`brief-${n}`, headline, `${headline}. The announcement was made at the monthly meeting.`, n + 8)).join('') : ''}
      </channel></rss>`;
  }
  const feed = await openReaders(t, { accounts: [], feeds, pages, modules: [aiStandIn(), reading] });
  await feed.refresh();
  return feed;
}

const sizes = [
  { name: 'wide-dark', width: 1600, height: 900, isDark: true },
  { name: 'narrow-light', width: 320, height: 844, isDark: false },
];
let reviewDir;
const browserTest = { skip: NO_BROWSER, timeout: 110_000 };
const scroll = (page, position) => page.run((top) => {
  const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
  if (top !== null) list.scrollTop = top;
  return list.scrollTop;
}, position ?? null);

async function isolatedBrowser(t) {
  const browser = await openBrowser({ flags: [
    '--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => browser.close());
  return browser;
}

async function connectedPage(browser, fixture, route, size) {
  const page = await browser.page(fixture.origin + route, {
    ...size,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)}); ${size.theme ? `localStorage.setItem('counterphase.web.theme.v1','${size.theme}')` : ''}`,
  });
  await page.until((theme) => document.documentElement.dataset.theme === theme, size.theme || (size.isDark ? 'black' : 'light'));
  return page;
}

async function openFeedOverview(page) {
  await page.run(() => document.querySelector('[data-menu="feedOptions"]').focus({ preventScroll: true }));
  await page.press('Enter');
  const index = await page.until(() => [...document.querySelectorAll('[role^="menuitem"]')]
    .find((button) => button.textContent.trim() === 'Overview')?.dataset.index);
  await page.click(`[role^="menuitem"][data-index="${index}"]`);
}

async function picture(t, page, name) {
  if (!process.env.COUNTERPHASE_BROWSER_SCREENSHOTS) return;
  const dir = await (reviewDir ||= fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-browser-review-')));
  const file = path.join(dir, `${name}.png`);
  await page.picture(file);
  t.diagnostic(file);
}

/** Check the control's entire box against each clipping ancestor and its centre against overlays. */
async function fits(page, selector) {
  assert.deepEqual(await page.run((css) => [...document.querySelectorAll(css)].flatMap((el) => {
    const box = el.getBoundingClientRect();
    let left = 0, right = innerWidth, top = 0, bottom = innerHeight;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const bounds = parent.getBoundingClientRect();
      const style = getComputedStyle(parent);
      if (style.overflowX !== 'visible') {
        left = Math.max(left, bounds.left + parent.clientLeft);
        right = Math.min(right, bounds.left + parent.clientLeft + parent.clientWidth);
      }
      if (style.overflowY !== 'visible') {
        top = Math.max(top, bounds.top + parent.clientTop);
        bottom = Math.min(bottom, bounds.top + parent.clientTop + parent.clientHeight);
      }
    }
    const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return box.width > 0 && box.height > 0 && box.left >= left - 1 && box.right <= right + 1
      && box.top >= top - 1 && box.bottom <= bottom + 1 && el.contains(target)
      ? [] : [{ label: el.textContent.trim(), box: box.toJSON(), clip: { left, right, top, bottom }, overlay: target?.className }];
  }), selector), [], selector);
  assert.ok(await page.run((css) => document.querySelector(css) !== null, selector), selector);
}

for (const [name, coverage] of Object.entries({ 'shared phrase': duo, 'independent accounts': paraphrasedDuo })) {
  test(`MCP groups a Duo review, followed post and publisher transcript with their own evidence (${name})`, async (t) => {
    const fixture = await duoFixture(t, coverage);
    await approveAgent(fixture.dataDir);
    const client = createServerClient({ dataDir: fixture.dataDir, whoIsIt: testAgent });
    const tool = createTools({ client }).find(({ definition }) => definition.name === 'list_feed_stories');
    const [marked] = await tool.run({});
    const { stories } = JSON.parse(marked.split('\n').slice(2, -1).join('\n'));
    const launch = stories.find((group) => group.some(({ url }) => url === coverage.review.url));
    const separate = [buyingGuide, ...(coverage === paraphrasedDuo ? decoys.map(({ title }) => title) : [])];
    assert.deepEqual(stories.filter((group) => group !== launch).map((group) => group.map(({ title }) => title)).sort(),
      separate.map((title) => [title]).sort());
    const expected = Object.values(coverage);
    assert.deepEqual(launch.map(({ url, author, platform }) => [url, author, platform]),
      expected.map(({ url, author, platform }) => [url, author, platform]));
    for (const [index, { quote, speaker, timeSec }] of expected.entries()) {
      assert.ok(launch[index].evidence.passages.some((passage) =>
        passage.quote === quote && passage.timeSec === timeSec && (speaker === undefined || passage.speaker === speaker)),
      JSON.stringify(launch[index].evidence.passages));
    }
    assert.doesNotMatch(marked, /private reminder|Private Duo launch notes/);
    assert.equal(fixture.asked(captions), 1);
    assert.equal(fixture.asked(audio), 0);
  });

  test(`connected Feed Stories shows all three Duo perspectives and keeps Newest first chronological (${name})`, browserTest, async (t) => {
    const fixture = await duoFixture(t, coverage);
    const paraphrased = coverage === paraphrasedDuo;
    const browser = await isolatedBrowser(t);
    for (const size of sizes) await t.test(size.name, async (scenario) => {
      const page = await connectedPage(browser, fixture, '/feed', size);
      try {
        await openFeedOverview(page);
        await page.until(() => document.querySelector('.story-overview'));
        await page.click('.story-entry details[data-key="more-perspectives"]:not([open]) > summary');
        const launch = await page.run((url) => {
          const entry = [...document.querySelectorAll('.story-entry')].find((el) => el.querySelector('.story-original')?.href === url);
          return [...entry.querySelectorAll('[data-key^="perspective-"]')].map((voice) => ({
            url: voice.querySelector('.story-original')?.href,
            byline: voice.querySelector('.src1, .story-byline')?.textContent,
            quotes: [...voice.querySelectorAll('blockquote')].filter((quote) => quote.checkVisibility({ contentVisibilityAuto: true }))
              .map((quote) => quote.textContent),
            cue: voice.querySelector('.story-play-excerpt')?.textContent,
            seconds: voice.querySelector('.story-play-excerpt')?.dataset.sec,
            caption: voice.querySelector('figcaption')?.textContent,
            heading: voice.querySelector('h2, h3, h4, .say')?.textContent,
          }));
        }, coverage.review.url);
        assert.deepEqual(launch.map(({ url }) => url), Object.values(coverage).map(({ url }) => url));
        for (const [index, expected] of Object.values(coverage).entries()) {
          const { byline, quotes, cue, seconds, caption, heading } = launch[index];
          if (expected.platform === 'RSS') {
            assert.ok(byline.includes('The Bench') && byline.includes('Article'), byline);
          } else {
            assert.ok(byline.includes(expected.author) || byline.includes(expected.platform), byline);
          }
          if (expected.platform === 'Mastodon') {
            assert.ok(quotes.includes(fixture.post) || heading.includes(fixture.post), JSON.stringify({ quotes, heading }));
          } else {
            assert.ok(quotes.includes(expected.quote), JSON.stringify(quotes));
          }
          if (expected.timeSec) {
            assert.equal(cue, 'Play from 0:35');
            assert.equal(Number(seconds), expected.timeSec);
            assert.ok(caption.includes(expected.speaker));
          }
        }
        const separate = [buyingGuide, ...(paraphrased ? decoys.map(({ title }) => title) : [])].sort();
        assert.deepEqual(await page.run((url) => [...document.querySelectorAll('.story-entry')]
          .filter((entry) => entry.querySelector('.story-original')?.href !== url)
          .map((entry) => entry.querySelector('h2, h3')?.textContent).sort(), coverage.review.url), separate);
        assert.doesNotMatch(await page.run(() => document.querySelector('.story-feed').textContent), /private reminder|Private Duo launch notes/);
        await picture(scenario, page, `duo-${paraphrased ? 'independent' : 'shared'}-${size.name}`);
        if (size.width <= 860 && process.env.COUNTERPHASE_BROWSER_SCREENSHOTS) {
          await page.run(() => document.querySelector('.story-related').scrollIntoView());
          await picture(scenario, page, `duo-${paraphrased ? 'independent' : 'shared'}-perspectives-narrow-light`);
        }

        await sortFeed(page, 'list');
        await page.until(() => document.querySelector('.priority-list'));
        const items = new Map((await fixture.person('/api/items')).body.items.map(item => [item.id, item.sourceUrl]));
        const order = await page.run(() => [...document.querySelectorAll('.priority-list [data-story-id]')].map(row => row.dataset.storyId));
        assert.deepEqual(order.map(id => items.get(id)),
          paraphrased ? [coverage.review.url, decoys[1].url, guideUrl, coverage.post.url, decoys[0].url, coverage.podcast.url, privateUrl]
            : [coverage.review.url, guideUrl, coverage.post.url, coverage.podcast.url, privateUrl]);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });
    assert.equal(fixture.asked(captions), 1);
    assert.equal(fixture.asked(audio), 0);
  });
}

test('MCP Feed Stories includes a lead finding and three distinct perspectives', async (t) => {
  const fixture = await feedFixture(t);
  await approveAgent(fixture.dataDir);
  const client = createServerClient({ dataDir: fixture.dataDir, whoIsIt: testAgent });
  const tool = createTools({ client }).find(({ definition }) => definition.name === 'list_feed_stories');
  const [marked] = await tool.run({});
  const { stories } = JSON.parse(marked.split('\n').slice(2, -1).join('\n'));
  assert.deepEqual(stories[0].map(({ source, author, evidence }) =>
    [source, author, evidence.passages.map(({ quote }) => quote)]),
  records.map(([source, author], index) => [source, author, expectedPassages[index]]));
});

test('connected Feed Stories keeps evidence, reading position and usable controls', browserTest, async (t) => {
  const fixture = await feedFixture(t);
  const browser = await isolatedBrowser(t);
  for (const size of sizes) await t.test(size.name, async () => {
    const page = await connectedPage(browser, fixture, '/feed', size);
    try {
      await openFeedOverview(page);
      await page.until(() => document.querySelector(".story-overview"));
      await fits(page, '.list-title button, .list-kinds button:not([aria-hidden="true"])');
      const header = await page.run(() => {
        const head = document.querySelector('.list-head');
        const feed = document.querySelector('.feed-col');
        return {
          height: head.offsetHeight,
          contentTop: Math.round(document.querySelector('.story-overview').getBoundingClientRect().top),
          overflow: [document.documentElement, feed, head].map((el) => el.scrollWidth - el.clientWidth),
        };
      });
      assert.ok(header.height <= (size.width <= 860 ? 140 : 120), JSON.stringify(header));
      assert.deepEqual(header.overflow, [0, 0, 0]);
      t.diagnostic(JSON.stringify(header));
      const layout = await page.run(() => {
        const [first, second] = document.querySelectorAll('.story-stack > .story-entry');
        return {
          fullLead: first.offsetWidth === first.parentElement.clientWidth,
          fullWidth: second.offsetWidth === first.offsetWidth,
          stacked: second.getBoundingClientRect().top >= first.getBoundingClientRect().bottom,
        };
      });
      assert.deepEqual(layout, { fullLead: true, fullWidth: true, stacked: true });

      async function checkVoice([source], expected) {
        const voice = await page.run((name) => {
          const item = [...document.querySelectorAll('.story-stack > .story-entry [data-key^="perspective-"]')]
            .find((el) => el.querySelector('.src1, .story-byline')?.textContent.includes(name));
          if (!item) return null;
          const quotes = [...item.querySelectorAll('blockquote')];
          return [item.querySelector('.src1, .story-byline').textContent, quotes.filter((quote) => quote.checkVisibility({ contentVisibilityAuto: true }))
            .map((quote) => quote.textContent)];
        }, source);
        assert.ok(voice, source);
        assert.deepEqual(voice[1], expected);
      }
      for (let index = 0; index < 2; index += 1) {
        await checkVoice(records[index], expectedPassages[index].slice(0, 1));
      }
      assert.match(await page.run(() => document.querySelector('.story-stack').textContent), /Library opens its map archive/);
      await picture(t, page, `feed-${size.name}`);

      const more = '.story-stack > .story-entry details[data-key="more-perspectives"]';
      await page.run((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center' }), `${more} > summary`);
      await page.click(`${more} > summary`);
      await page.until(() => document.querySelector('details[data-key="more-perspectives"]')?.open);
      await checkVoice(records[2], expectedPassages[2]);
      await checkVoice(records[3], expectedPassages[3]);
      const quotes = await page.run(() => [...document.querySelectorAll('.story-stack > .story-entry blockquote')]
        .map((quote) => quote.textContent));
      assert.equal(quotes.filter((quote) => quote.includes(context)).length, 1);
      if (process.env.COUNTERPHASE_BROWSER_SCREENSHOTS) {
        if (size.width <= 860) await page.run(() => document.querySelector('.story-related').scrollIntoView());
        await picture(t, page, `feed-related-${size.name}`);
        if (size.width <= 860) {
          await page.run(() => document.querySelector('.story-related').scrollIntoView({ block: 'end' }));
          await picture(t, page, `feed-more-${size.name}`);
        }
      }
      if (size.width > 860) await scroll(page, 160);
      await page.click(`${more} [data-key^="perspective-"]:last-child [data-action="select-item"]`);
      await page.until(() => document.querySelector('.detail-title')?.textContent.includes('River traffic resumes'));
      // Opening a row brings it into view a frame later. The position to come back to is the one after that.
      const storyTop = await page.until(async () => {
        const top = () => (document.querySelector('.feed-col .lst') || document.querySelector('.feed-col')).scrollTop;
        const before = top();
        await new Promise((resolve) => setTimeout(resolve, 150));
        return top() === before && before;
      });
      if (size.width <= 860) {
        await fits(page, '.detail-col [data-action="close-detail"]');
        await page.click('.detail-col [data-action="close-detail"]');
        await page.until(() => document.querySelector('.app-root')?.dataset.mobileDetail === 'closed');
      }
      assert.ok(storyTop > 0);
      assert.ok(Math.abs(await scroll(page) - storyTop) <= 2);

      // Keyboard activation avoids scrolling either list just to reach its header.
      async function switchTo(look) {
        const hasLook = await page.run((value) => {
          const btn = document.querySelector(`[data-action="feed-look"][data-look="${value}"]`);
          if (!btn || !btn.getClientRects().length) return false;
          btn.focus({ preventScroll: true });
          return true;
        }, look);
        if (hasLook) return page.press('Enter');
        const label = { priority: 'Priority', list: 'Newest' }[look];
        await page.run(() => document.querySelector('.feed-sort').focus({ preventScroll: true }));
        await page.press('Enter');
        const index = await page.until((name) => [...document.querySelectorAll('[role^="menuitem"]')]
          .find((one) => one.textContent.trim().startsWith(name))?.dataset.index, label);
        await page.click(`[role^="menuitem"][data-index="${index}"]`);
      }
      await switchTo('priority');
      await page.until(() => document.querySelector('.priority-list [data-story-id]'));
      const totalItems = (await fixture.person('/api/items')).body.items.length;
      assert.equal(totalItems, records.length + briefs.length);
      await picture(t, page, `priority-${size.name}`);
      await switchTo('list');
      await page.until(() => document.querySelector('.priority-list'));
      assert.deepEqual(await page.run(() => [...document.querySelectorAll('.priority-list .open h3')].slice(0, 4).map((h) => h.textContent)), records.map((record) => record[2]));
      const newestTop = await scroll(page, 420);
      assert.ok(newestTop > 0);
      await openFeedOverview(page);
      await page.until(() => document.querySelector('.story-overview'));
      await page.until((expected) => {
        const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
        return Math.abs((list?.scrollTop || 0) - expected) <= 2;
      }, storyTop);
      await switchTo('list');
      await page.until(() => document.querySelector('.priority-list'));
      await page.until((expected) => {
        const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
        return Math.abs((list?.scrollTop || 0) - expected) <= 2;
      }, newestTop);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});

test('connected Mail Priority keeps the original and saved reply stable during quiet arrival', browserTest, async (t) => {
  const browser = await isolatedBrowser(t);
  for (const size of sizes) await t.test(size.name, async (scenario) => {
    const [original] = highlightHome;
    const fixture = await startMailPage({ home: highlightHome, withOffice: false, config: { ai: { type: 'none' } }, baseModules: ['choices'] });
    scenario.after(() => fixture.close());
    const page = await connectedPage(browser, fixture, '/mail', size);
    try {
      await fits(page, '.mail-design-head button');
      const row = await page.until(() => {
        const el = [...document.querySelectorAll('.feed-col [data-action="select-item"]')].find((one) => one.textContent.includes('book stall'));
        return el && `.feed-col [data-action="select-item"][data-id="${CSS.escape(el.dataset.id)}"]`;
      });
      await picture(t, page, `mail-${size.name}`);
      await sortMail(page, 'newest');
      await page.until(() => document.querySelector('.mail-sort')?.textContent.includes('Newest'));
      await sortMail(page, 'inbox');
      await page.until(() => document.querySelector('.mail-sort')?.textContent.includes('Priority'));
      await page.click(row);
      await page.until(() => document.querySelector('.detail-title')?.textContent.includes('book stall'));
      await page.click('[data-reader-toolbar] [data-action="mail-answer"]');
      await page.until(() => document.activeElement.id === 'draft-text');
      const draft = 'Yes, I can take the afternoon shift. Where should I collect the hall key?';
      await page.type(draft);
      await page.until(() => document.querySelector('.compose-save')?.textContent === 'Saved as a draft');
      await page.run(() => document.querySelector('.compose-foot').scrollIntoView({ block: 'nearest' }));
      await fits(page, '.compose-foot button');
      if (size.width <= 860) await picture(t, page, 'mail-reply-narrow-light');

      const messageId = `<${original.subject.replace(/\W/g, '')}.0@mail.example>`;
      const arrival = { from: 'Odile Farrow <odile@farrow.example>', subject: 'Re: Urgent deadline for Friday’s book stall',
        ago: 0, text: 'Can you confirm by noon today? The hall key will be at reception.',
        headers: { 'In-Reply-To': messageId, References: messageId } };
      fixture.home.messages.push(letter(arrival, HOME.length));
      const { accounts } = await fixture.call('mail/accounts');
      assert.deepEqual(await fixture.call('mail/refresh', { ids: [accounts[0].id] }), { ok: true });
      // Use the connected page's resume poll without waiting for its one-minute interval.
      await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.until(() => document.querySelector('[data-action="mail-inbox-arrivals"], .mail-new-priority')?.textContent.includes('1 new'));
      assert.deepEqual(await page.run(() => ({
        title: document.querySelector('.detail-title')?.textContent,
        text: document.getElementById('draft-text')?.value ?? document.getElementById('draft-text')?.textContent,
        to: document.querySelector('[for="draft-to"] + .compose-recipients .recipient-chip')?.title,
        focus: document.activeElement.id,
      })), { title: HOME[0].subject, text: draft, to: 'Odile Farrow <odile@farrow.example>', focus: 'draft-text' });
      await page.reload();
      await page.until((body) => (document.getElementById('draft-text')?.value ?? document.getElementById('draft-text')?.textContent) === body, draft);
      assert.equal(fixture.smtp.connections, 0);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});

test('Ask reviews a reminder and calendar event in place before writing', browserTest, async t => {
  const { createCalendarModule } = await import('../server/modules/calendar/index.mjs');
  const { startCalendarServer, DAV_USER, DAV_PASSWORD } = await import('./server-calendar-helpers.mjs');
  const { fakeCredentials } = await import('./server-mail-helpers.mjs');
  const browser = await isolatedBrowser(t);
  for (const kind of ['reminder', 'event']) {
    const dav = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home', events: {} }] });
    const calendar = createCalendarModule({ credentials: fakeCredentials(), transport: dav.transport });
    const fixture = await startMailPage({
      modules: [calendar, aiStandIn()], home: highlightHome, withOffice: false,
      baseModules: kind === 'reminder' ? ['choices', 'reminders'] : ['choices'], draftsOnly: true,
    });
    t.after(() => fixture.close());
    await fixture.call('calendar/accounts', { kind: 'dav', ai: 'none', url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada' });
    const page = await connectedPage(browser, fixture, '/mail', { width: 1280, height: 844, theme: 'paper' });
    try {
      const row = await page.until(() => {
        const el = [...document.querySelectorAll('.feed-col [data-action="select-item"]')].find((one) => one.textContent.includes('book stall'));
        return el && `.feed-col [data-action="select-item"][data-id="${CSS.escape(el.dataset.id)}"]`;
      });
      await page.click(row);
      await page.until(() => document.querySelector('.detail-title')?.textContent.includes('book stall'));
      const pathname = await page.run(() => location.pathname);
      await openPanelTab(page, 'summary');
      await page.click(`.context-actions [data-action="context-open"][data-kind="${kind}"]`);
      await page.until(() => document.querySelector('.context-editor form'));
      await page.run(() => {
        const f = document.querySelector('.context-editor form').elements;
        f.namedItem('title').value = 'Book stall shift';
        f.day.value = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
        f.time.value = '13:00';
      });
      assert.equal(dav.texts().length, 0);
      await page.click('.context-editor form button');
      await page.until(() => document.querySelector('.context-editor [role=status]')?.textContent.includes('Added'));
      await page.click('[data-action="context-close"]');
      assert.equal(await page.run(() => location.pathname), pathname);
      if (kind === 'event') assert.match(dav.texts().join(''), /SUMMARY:Book stall shift/);
      assert.deepEqual(page.problems, []);
    } finally { await page.close(); }
  }
});

test('capture synthetic redesign comparisons', { ...browserTest, skip: NO_BROWSER || !process.env.COUNTERPHASE_BROWSER_SCREENSHOTS }, async (t) => {
  const feed = await feedFixture(t);
  const mail = await startMailPage({ home: highlightHome, withOffice: false, config: { ai: { type: 'none' } }, baseModules: ['choices'] });
  t.after(() => mail.close());
  const browser = await isolatedBrowser(t);
  for (const width of [1440, 390]) {
    const size = { width, height: width === 1440 ? 900 : 844, theme: 'light' };
    for (const [place, fixture] of [['feed', feed], ['mail', mail]]) {
      const page = await connectedPage(browser, fixture, '/' + place, size);
      try {
        const row = '.feed-col [data-action="select-item"]';
        await page.until((css) => document.querySelector(css), row);
        const name = `${process.env.COUNTERPHASE_REVIEW_STAGE || 'current'}-${place}-${width}`;
        if (width === 390 && place === 'mail') {
          assert.deepEqual(await page.run(() => [...document.querySelectorAll('.tabs .tab > span:first-of-type')].map((tab) => tab.textContent)), ['Brief', 'Feed', 'Mail', 'Agenda', 'Panel']);
          await page.click('.tabs [data-action="toggle-panel"]');
          await page.until(() => document.querySelector('.panel [role="tablist"]'));
          assert.ok(await page.run(() => Math.abs(document.querySelector('.panel').getBoundingClientRect().height / innerHeight - .93) < .02));
          await picture(t, page, 'phase11-panel-390');
          await page.click('.panel [data-action="toggle-panel"]');
        }
        await picture(t, page, name);
        await page.click(row);
        await page.until(() => document.querySelector('.detail-title, .mail-message'));
        await picture(t, page, name + '-reader');
      } finally {
        await page.close();
      }
    }
  }
  const page = await connectedPage(browser, mail, '/settings/general', { width: 1440, height: 900, theme: 'light' });
  try {
    await page.until(() => document.querySelector('[data-id="general.navigation"]'));
    await page.run(() => {
      const control = document.querySelector('[data-id="general.navigation"]');
      control.value = 'sidebar';
      control.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.until(() => document.querySelector('.app-root[data-navigation="sidebar"]'));
    await page.click('.menu [data-section="mail"]');
    await page.until(() => document.querySelector('.app-root[data-place="mail"]'));
    await page.click('.feed-col [data-action="select-item"]');
    assert.equal(await page.run(() => document.querySelector('.menu').offsetWidth), 228);
    await picture(t, page, 'phase11-sidebar-1440');
    await page.click('.sidebar-toggle');
    assert.equal(await page.run(() => document.querySelector('.menu').offsetWidth), 66);
    await picture(t, page, 'phase11-sidebar-collapsed-1440');
  } finally {
    await page.close();
  }
});

test('a Mail card suggestion opens an editable draft without sending', browserTest, async (t) => {
  const subject = 'Review the drawing';
  const module = aiStandIn(({ prompt }) => {
    const { mails = [] } = JSON.parse(prompt);
    return { text: JSON.stringify({ items: mails.map(({ n }) => ({
      n, group: 'reply', line: 'Sam asks you to review the drawing.', ask: 'Review the drawing', replies: [
        { label: 'I can review', text: 'I can review the drawing.' },
        { label: 'I have to decline', text: 'I have to decline.' },
      ],
    })) }), tokens: [100, 50] };
  });
  const fixture = await startMailPage({
    withOffice: false, baseModules: ['choices'], modules: [module], draftsOnly: true,
    home: [{ from: 'Sam Lane <sam@paper.example>', subject, ago: 1, text: 'Could you review the drawing?' }],
  });
  t.after(() => fixture.close());
  await fixture.until(async () => {
    const snapshot = await fixture.call('items');
    return snapshot.items?.find((item) => item.title === subject)?.mail?.canFeatureReply;
  }, 6000);
  const browser = await isolatedBrowser(t);
  for (const width of [1440, 390]) {
    const page = await connectedPage(browser, fixture, '/mail', { width, height: width === 1440 ? 900 : 844, theme: 'light' });
    try {
      const suggestion = '.mail-card-replies [data-action="mail-quick-reply"]';
      await mailInCards(page);
      await page.until((selector) => document.querySelector(selector), suggestion);
      await picture(t, page, `featured-mail-${width}`);
      if (width === 1440) {
        await page.click('.feed-col [data-action="select-item"]');
        await page.press('1');
      } else {
        await page.click(suggestion);
      }
      await page.until(() => document.querySelector('.reply-dock #draft-text')?.textContent.includes('I can review the drawing.'));
      // A suggestion is written in the short reply, which opens into the full composer (Test 8.1, reply options).
      assert.equal(await page.run(() => Boolean(document.querySelector('.reply-dock .reply-box #draft-text[contenteditable="true"]'))), true);
      assert.equal(await page.run(() => document.querySelectorAll('[data-action="draft-unsend"]').length), 0);
      await picture(t, page, `reply-draft-${width}`);
    } finally {
      await page.close();
    }
  }
});

test('Priority Feed shows an illustrated desktop preview without opening the item', browserTest, async (t) => {
  const feed = await openPaper(t, {
    modules: [layout],
    pages: { [PICTURE]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png(960, 480) }) },
    entries: ['barrier', 'gates', 'crews'].map((id) => ({
      id, title: `Northbank barrier trial · ${id}`, text: 'The Northbank barrier trial began with three gates closed.',
      more: `<media:content medium="image" url="${PICTURE}"/>`,
    })),
  });
  const { body: { items } } = await feed.person('/api/items');
  const interests = await feed.person('/api/layout/change', { interests: ['Northbank barrier'] });
  assert.equal(interests.status, 200);
  await feed.person('/api/items/state', { changes: items.map(({ id }) => ({ id, pinned: true })) });
  const browser = await isolatedBrowser(t);
  for (const width of [1440, 390]) {
    const page = await connectedPage(browser, feed, '/feed', { width, height: 900, theme: 'light' });
    try {
      const preview = '.detail-col .rd';
      await page.until(() => document.querySelector('.priority-list .pcs .pc.hero'));
      assert.equal(await page.run((css) => !!document.querySelector(css)?.checkVisibility(), preview), width === 1440);
      await page.until(() => document.querySelector('.priority-list .pc.hero img')?.naturalWidth >= 800);
      if (width === 1440) await page.until(() => document.querySelector('.detail-col img')?.naturalWidth > 0);
      assert.equal((await feed.person('/api/items')).body.items.some(({ read }) => read), false);
      await picture(t, page, `illustrated-priority-${width}`);
    } finally {
      await page.close();
    }
  }
});

test('Ask shows ambiguous sources and a Friday review, and Context shows local evidence', browserTest, async (t) => {
  const articles = ['report', 'review', 'notes'].map((word) => ({
    title: `Northbank barrier ${word}`, link: `https://museums.example/${word}`, guid: word,
    text: 'Three gates closed during the test.',
  }));
  const fixture = await startAsk(t, { articles, letters: [], withOffice: false });
  await fixture.call('layout/change', { askBarOpen: true });
  const browser = await isolatedBrowser(t);
  for (const width of [1440, 390]) {
    const page = await connectedPage(browser, fixture, '/feed', { width, height: 900, theme: 'light' });
    async function ask(text) {
      await page.click('#ask-input');
      await page.type(text);
      await page.click('#ask-form .ask-send');
    }
    try {
      await page.click('.feed-col [data-action="select-item"]');
      if (width < 860) {
        await page.click('.route-feed-reader [data-action="open-ask"]');
        await page.click('#panel-tab-summary');
      } else await openPanelTab(page, 'summary');
      await page.until(() => document.querySelector('.context-related')?.textContent.includes('Shared title words'));
      await picture(t, page, `context-evidence-${width}`);
      await page.click('#panel-tab-ask');
      if (width < 860) await page.click('[data-action="ask-new"]');
      await ask('Summarise the article about Northbank barrier');
      await page.until(() => document.querySelectorAll('[data-action="ask-choose"]').length === 3);
      await picture(t, page, `ask-disambiguation-${width}`);
      await ask('Remind me to buy eggs next Friday at 09:30');
      await page.until(() => document.querySelector('.ask-review select')?.options.length === 3);
      await picture(t, page, `ask-friday-review-${width}`);
      assert.deepEqual((await fixture.call('reminders/list')).reminders, []);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  }
});

test('the browser player reorders queued episodes and plays them to completion', browserTest, async (t) => {
  const feed = 'https://queue.example/feed';
  const titles = ['First episode', 'Second episode', 'Third episode'];
  const episodes = titles.map((title, index) => `<item><guid>${index}</guid><title>${title}</title>
    <link>https://queue.example/${index}</link><pubDate>${new Date(Date.now() - index * 3600000).toUTCString()}</pubDate>
    <enclosure url="https://queue.example/${index}.mp3" type="audio/mpeg"/></item>`);
  const fixture = await openReaders(t, { accounts: [], modules: [reading], feeds: [{ url: feed, title: 'Queue Radio' }],
    pages: { [feed]: `<rss version="2.0"><channel><title>Queue Radio</title>${episodes.join('')}</channel></rss>` } });
  await fixture.refresh();
  const browser = await isolatedBrowser(t);
  const page = await browser.page(fixture.origin + '/feed', { width: 390, height: 844, before: `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.fixtureAudio = this;
      return play.call(this);
    };
  ` });
  const wave = Buffer.alloc(44 + 8000 * 2 * 60);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24);
  wave.writeUInt32LE(16000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  await page.call('Fetch.enable', { patterns: [{ urlPattern: 'https://queue.example/*.mp3' }] });
  page.on('Fetch.requestPaused', ({ requestId }) => {
    void page.call('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'audio/wav' }], body: wave.toString('base64') });
  });
  const items = (await fixture.person('/api/items')).body.items;
  const ids = titles.map(title => items.find(item => item.title === title).id);
  for (const [index, id] of ids.entries()) {
    await page.run((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center' }), `.priority-list .open[data-id="${id}"]`);
    await page.click(`.priority-list .open[data-id="${id}"]`);
    await page.until((title) => document.querySelector('.detail-title')?.textContent === title, titles[index]);
    const action = `.detail-col [data-action="${index ? 'queue-add' : 'pod-play'}"][data-id="${id}"]`;
    await page.until(selector => document.querySelector(selector)?.getClientRects().length, action);
    await page.run((selector) => document.querySelector(selector).scrollIntoView({ block: 'center' }), action);
    await page.click(action);
    if (index) await page.until((id) => document.querySelector(`[data-action="queue-remove"][data-id="${id}"]`), id);
    await page.click('.detail-col [data-action="close-detail"]');
    await page.until(() => document.querySelector('.app-root').dataset.mobileDetail === 'closed');
  }
  await page.click('[data-part="tabs"] [data-section="event"]');
  await page.until(() => window.fixtureAudio && !window.fixtureAudio.paused && window.fixtureAudio.currentTime >= 1);
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.resize(width, height);
    if (width === 1440 && !await page.run(() => document.querySelector('[data-pod-live] [data-timed]')?.getClientRects().length)) {
      await openPanelTab(page, 'glance');
      if (!await page.run(() => document.querySelector('[data-widget="playing"]'))) await showGlanceWidget(page, 'Now playing');
    }
    await page.click('[data-pod-live] [data-timed]');
    await page.call('Input.insertText', { text: 'Check the opening recording.' });
    await picture(t, page, `timed-note-${width}`);
    if (width === 1440) {
      await page.click('.passage-note [data-do="cancel"]');
    } else {
      await page.click('.passage-note [type="submit"]');
      await page.click('.toast [data-action="show-saved-note"]');
      await page.until(() => [...document.querySelectorAll('.passage-words')].some(note =>
        note.textContent.includes('Check the opening recording.') && note.querySelector('[data-action="pod-seek"]')));
      assert.equal(await page.run(() => window.fixtureAudio.paused), false);
    }
    if (!await page.run(() => document.querySelector('[data-widget="playing"]'))) await showGlanceWidget(page, 'Now playing');
    await page.until(() => document.querySelector('[data-widget="playing"] :is(.now-playing, .now-card)'));
    if (width === 1440) {
      assert.equal(await page.run(() => [...document.querySelectorAll('.now-playing, .now-card')].filter((el) => el.checkVisibility()).length), 1);
    } else {
      assert.equal(await page.run(() => document.querySelectorAll('[data-widget="playing"] .now-card').length), 1);
    }
    if (await page.run(() => document.querySelector('[data-action="edit-glance"][aria-pressed="true"]'))) {
      await page.click('[data-action="edit-glance"]');
    }
    await picture(t, page, `glance-playing-${width}`);
    await page.click('.panel [data-action="toggle-panel"]');
  }
  await page.resize(1440, 900);
  await openPanelTab(page, 'glance');
  await page.until(() => document.querySelector('[data-action="open-queue"]')?.textContent.trim() === '2');
  await page.run(() => document.querySelector('[data-action="open-queue"]').focus());
  await page.press('Enter');
  assert.equal(await page.run(() => document.querySelector('.queue-pop')?.querySelectorAll('li').length), 2);
  await page.click(`[data-do="next"][data-id="${ids[2]}"]`);
  await page.until((id) => document.querySelector('.queue-play')?.dataset.id === id, ids[2]);
  await page.press('Escape');
  for (const index of [0, 2, 1]) {
    await page.until((title) => document.querySelector('.now-card .now-title, .now-playing .now-title')?.textContent.includes(title)
      && window.fixtureAudio && !window.fixtureAudio.paused && window.fixtureAudio.currentTime > 0, titles[index]).catch(async (error) => {
      const status = await page.run(() => ({
        controls: document.querySelector('.now-card .now-title, .now-playing .now-title')?.textContent.trim(),
        playing: !window.fixtureAudio?.paused,
        ended: window.fixtureAudio?.ended,
        position: window.fixtureAudio?.currentTime,
      }));
      throw new Error(`Expected ${titles[index]}: ${JSON.stringify(status)}`, { cause: error });
    });
    await page.run(() => {
      const audio = window.fixtureAudio;
      audio.playbackRate = 8;
    });
  }
  await page.until(() => window.fixtureAudio?.ended && !document.querySelector('[data-action="open-queue"]'));
});

test('Glance, Context and Ask share one desktop panel frame', browserTest, async t => {
  const articles = [{ title: 'Northbank report', link: 'https://museums.example/report', guid: 'report', text: 'Three gates closed during the test.' }];
  const fixture = await startAsk(t, { articles, letters: [], withOffice: false });
  const browser = await isolatedBrowser(t);
  const page = await connectedPage(browser, fixture, '/feed', { width: 1440, height: 900, theme: 'light' });
  // The wide Feed previews its first item in the reader, so Context is there for it before anything is opened (Test 6).
  const previewed = await page.run(() => Boolean(document.querySelector('.feed-col .on [data-action="select-item"], .feed-col [aria-current="true"]')));
  await openPanelTab(page, 'glance');
  await page.until(() => document.querySelector('.panel [data-widget="month"]'));
  assert.equal(await page.run(() => document.querySelector('#panel-tab-summary') === null), !previewed);
  await page.click('.panel [data-action="toggle-panel"]');
  await page.click('.feed-col [data-action="select-item"]');
  await openPanelTab(page, 'glance');
  await page.until(() => document.querySelector('.panel'));
  const frame = () => {
    const panel = document.querySelector('.panel');
    const { x, y, width, height } = panel.getBoundingClientRect();
    return [x, y, width, height, getComputedStyle(panel).borderRadius];
  };
  const initial = await page.run(frame);
  for (const tab of ['summary', 'ask', 'glance']) {
    await page.click('#panel-tab-' + tab);
    await page.until(id => document.querySelector('#panel-tab-' + id)?.ariaSelected === 'true', tab);
    assert.deepEqual(await page.run(frame), initial);
  }
});
