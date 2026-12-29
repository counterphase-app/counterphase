import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { createAskModule } from '../server/modules/ask/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { clickMediaTarget } from './media-click.mjs';
import { FEED, openPaper, PICTURE, png } from './server-reading-helpers.mjs';

test('the Feed route opens design rows and readers at desktop and phone widths', { skip: NO_BROWSER }, async t => {
  const videoAvatar = 'https://pics.example/channel.png';
  const items = [
    { kind: 'reading', itemType: 'article', title: 'The new harbour clock' },
    { kind: 'reading', itemType: 'newsletter', title: 'Dispatch from the quay', extra: { edition: 'Edition 12' } },
    { kind: 'video', itemType: 'video', title: 'A walk along the harbour', extra: { avatar: videoAvatar }, body: 'A walk along the harbour\n\nThe keeper checks the clock each morning.', media: { url: 'https://paper.example/walk.mp4', mimeType: 'video/mp4', durationSec: 240, width: 360, height: 640 } },
    { kind: 'podcast', itemType: 'podcast', title: 'Listening to the tide', body: '0:00 At the clock\n2:10 By the water\n4:20 At the quay\n\nThe keeper checks the clock each morning.\n\nSponsors: Use code HARBOUR.\n\nUseful links:\n- Visitor guide: https://paper.example/visit', media: { url: 'https://paper.example/tide.mp3', mimeType: 'audio/mpeg', durationSec: 960 } },
  ];
  const post = {
    kind: 'social', itemType: 'post', title: 'A note from the quay', body: 'The harbour clock runs three minutes fast.',
    extra: { handle: '@rosa', link: { title: 'Clock records', url: 'https://paper.example/records' } },
  };
  const articleUrl = 'https://paper.example/article';
  const fullText = 'Each clock face is checked against the harbour master’s log. The workshop keeps a record of every repair. '.repeat(12);
  const grounded = 'The keeper checks the clock each morning.';
  const app = await openPaper(t, {
    entries: [], modules: [layout, createAskModule(), {
      id: 'synthetic-summaries',
      async start() {
        return { decorate: items => items.map(item => ({
          ...item, summaryBy: 'Fixture', gist: item.kind === 'video' ? 'Congress overrode a veto.' : grounded,
        })) };
      },
    }],
    pages: {
      [videoAvatar]: { status: 200, headers: { 'content-type': 'image/png' }, body: png(88, 88) },
      [PICTURE]: { status: 200, headers: { 'content-type': 'image/png' }, body: png(900, 900, [900, 900], [[38, 30, 95], [112, 84, 159], [62, 116, 144]]) },
      [articleUrl]: { status: 200, headers: { 'content-type': 'text/html' }, body: `<html><body><article><h1>The new harbour clock</h1><p>${fullText}</p></article></body></html>` },
    },
    seed: store => store.upsertItems('saved:design-test', [...items, post].map((item, index) => ({
      externalId: item.itemType, url: `https://paper.example/${item.itemType}`,
      author: 'Rosa Bell', sourceLabel: 'Harbour Journal', picture: item.itemType === 'newsletter' ? undefined : PICTURE,
      body: 'The keeper checks the clock each morning.',
      publishedAt: Date.now() - index * 3600000, ...item,
    }))),
  });
  assert.equal((await app.person('/api/layout/change', { summaryOpen: true, askBarOpen: true })).status, 200);
  const podcastId = await app.idOf(items.at(-1).title);
  assert.equal((await app.person('/api/items/state', { changes: [{ id: podcastId, pinned: true }] })).status, 200);
  const postId = await app.idOf(post.title);
  assert.equal((await app.person('/api/items/state', { changes: [{ id: postId, pinned: true }] })).status, 200);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const proof = process.env.COUNTERPHASE_ROUTE_PROOF;
  const capture = (page, name) => proof ? page.picture(path.join(proof, `${name}.png`)) : undefined;
  for (const [width, height, theme] of [[1440, 900, 'paper'], [390, 844, 'paper'], [1440, 900, 'ink'], [390, 844, 'ink']]) {
    const excerptOnly = width === 390 && theme === 'ink';
    if (excerptOnly) assert.equal((await app.person('/api/layout/change', { wholeArticles: false })).status, 200);
    const page = await browser.page(`${app.origin}/feed`, {
      width, height,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
        Object.defineProperties(HTMLMediaElement.prototype, {
          src: { set() {}, get() { return ''; } },
          play: { value() { this.dispatchEvent(new Event('playing')); return Promise.resolve(); } },
          pause: { value() { this.dispatchEvent(new Event('pause')); } }, load: { value() {} },
        });
        window.testMediaActions = new Map();
        navigator.mediaSession.setActionHandler = (name, handler) => window.testMediaActions.set(name, handler);`,
    });
    if (theme === 'ink') {
      await page.click('.hd [data-menu="phone-places"]');
      await page.click('.route-design-profile [data-index="5"]');
      await page.until(() => document.querySelector('.route-design-header.dark'));
    }
    await page.until(() => document.querySelector('.route-design .lp'));
    // Priority and Newest are a sort menu in the Feed header now, and All opens in Cards (design of 21 December).
    const sortBy = async (name) => {
      if (await page.run(wanted => document.querySelector('.feed-head .feed-sort')?.textContent.includes(wanted), name)) return;
      await page.click('.feed-head .feed-sort');
      await page.until(wanted => [...document.querySelectorAll('[role^="menuitem"]')].find(one => one.textContent.trim().startsWith(wanted)), name);
      await page.run(wanted => [...document.querySelectorAll('[role^="menuitem"]')].find(one => one.textContent.trim().startsWith(wanted)).click(), name);
      await page.until(wanted => document.querySelector('.feed-head .feed-sort')?.textContent.includes(wanted), name);
    };
    await sortBy('Priority');
    // The List choice below is remembered, so each pass starts from Cards again.
    if (await page.run(() => document.querySelector('[data-action=feed-presentation][data-view=cards]')?.getAttribute('aria-pressed') !== 'true')) {
      await page.click('[data-action=feed-presentation][data-view=cards]');
    }
    await page.until(() => document.querySelector('.route-design .pcs .pc.k-podcast'));
    await page.until(() => document.querySelector('.lp .pcs .pc.k-post .open')?.textContent.includes('The harbour clock'));
    assert.equal(await page.run(() => document.querySelector('.lp .g1')?.textContent), 'Don’t miss');
    // The rows below the lead, as rows: List.
    await page.click('[data-action=feed-presentation][data-view=list]');
    await page.until(() => document.querySelector('.route-design .g2 + .it'));
    // In List every kind is the same row (design of 21 December): the video says so in its kind tag and length,
    // with no thumbnail of its own; the thumbnails are in Cards and in Listen & watch.
    const videoRow = await page.run(() => {
      const row = document.querySelector('.lp .it.k-video');
      return {
        uniform: row.classList.contains('urow') && !row.querySelector('.thv'),
        kind: row.querySelector('.ty1.c-video')?.textContent.trim(),
        duration: [...row.querySelectorAll('.src1 > span')].some(one => one.textContent.trim() === '4 min'),
      };
    });
    assert.deepEqual(videoRow, { uniform: true, kind: 'Video', duration: true });
    await capture(page, `priority-${width}-${theme}`);
    await sortBy('Newest');
    // The post is the same row as every kind in List (design of 21 December): its words as the title, its link
    // below, and Save on the row.
    await page.until(() => document.querySelector('.lp .k-post .u2')?.textContent.startsWith('The harbour clock runs three minutes fast.'));
    assert.equal(await page.run(() => document.querySelector('.lp .k-post .lkc')?.href), post.extra.link.url);
    await page.until(() => document.querySelector('.lp .k-post [data-action="save"]')?.getAttribute('aria-pressed') === 'false');
    if (proof) {
      await page.run(() => document.querySelector('.lp .k-post').scrollIntoView({ block: 'center' }));
      await capture(page, `post-row-${width}-${theme}`);
    }
    await capture(page, `newest-${width}-${theme}`);
    for (const { itemType: type, title } of items) {
      const row = `.lp [data-feed-type="${type}"]`;
      await clickMediaTarget(page, `${row} .open`);
      await page.until(([type, title]) => document.querySelector(`.route-feed-reader .rd.k-${type} .detail-title`)?.textContent === title, [type, title]);
      // A new item starts at its top in the next frame, before it is painted (afterLayout in frame/app.js).
      await page.until(() => document.querySelector('.detail-col').scrollTop === 0);
      const geometry = await page.run(type => {
        const reader = document.querySelector(`.route-feed-reader .rd.k-${type}`);
        const title = reader.querySelector('.detail-title').getBoundingClientRect();
        const toolbar = reader.querySelector('.tbr').getBoundingClientRect();
        const paper = reader.querySelector('.ppr');
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          obsolete: Boolean(reader.querySelector('.next-card') || document.querySelector('.publisher-reader')),
          original: reader.querySelector('.source-link-pill')?.getAttribute('rel'),
          paper: paper && {
            inset: title.left - paper.getBoundingClientRect().left,
            edition: paper.querySelector('.mln span')?.textContent,
            date: paper.querySelector('.mln span:nth-child(2)')?.textContent,
            distinct: getComputedStyle(paper).backgroundColor !== getComputedStyle(reader).backgroundColor,
          },
          video: type === 'video' && {
            typeLine: reader.querySelector('.vbx > .src1 .ty1')?.textContent,
            // The actions sit at the top like every other reader's, above the video, not in the channel row (Test 7).
            channel: Boolean(reader.querySelector('.vch > .tbr')),
            toolbarAboveVideo: reader.querySelector('.tbr').getBoundingClientRect().bottom <= reader.querySelector('.stg').getBoundingClientRect().top,
            above: reader.querySelector('.stg').getBoundingClientRect().bottom <= title.top,
            titleVisible: title.bottom <= innerHeight,
          },
          toolbarAbove: toolbar.bottom <= title.top,
        };
      }, type);
      assert.equal(geometry.overflow, false);
      assert.equal(geometry.obsolete, false);
      assert.equal(geometry.original, 'noopener noreferrer');
      assert.equal(geometry.toolbarAbove, true);
      if (type === 'newsletter') {
        assert.equal(Math.round(geometry.paper.inset), width === 390 ? 20 : 44);
        assert.equal(geometry.paper.edition, 'Edition 12');
        assert.match(geometry.paper.date, /^\p{L}+ \d{1,2} \p{L}+( \d{4})?, \d\d:\d\d$/u, 'the shared wording of a full time (shared/itemTime.js)');
        assert.equal(geometry.paper.distinct, true);
      }
      if (type === 'video') assert.deepEqual(geometry.video, { typeLine: 'Video', channel: false, toolbarAboveVideo: true, above: true, titleVisible: true });
      if (type === 'article' || type === 'podcast') {
        await page.until(type => document.querySelector(type === 'article' ? '.reader-picture img' : '.deck .dcv img')?.naturalWidth > 0, type);
      }
      if (type === 'article' && width === 1440 && theme === 'paper') {
        await page.until(() => document.querySelector('.article-text.is-whole')?.textContent.includes('the harbour master'));
        assert.ok(app.asked(articleUrl) > 0);
      }
      if (type === 'article') {
        const bodyWidth = await page.run(() => document.querySelector('.k-article .detail-title').getBoundingClientRect().width);
        assert.equal(Math.round(bodyWidth), width === 390 ? 350 : 576);
        const summary = '.detail-col [data-action="summarise-item"]';
        if (await page.run(css => document.querySelector(css)?.hasAttribute('data-overflowed'), summary)) {
          await clickMediaTarget(page, '.detail-col [data-reader-toolbar] [data-menu="item"]');
          await page.run(() => [...document.querySelectorAll('.pop button')].find(button => button.textContent.trim() === 'Summarise').click());
        } else await clickMediaTarget(page, summary);
        // Summarise opens Context; Context says the summary once, so when the reader already shows it under the title
        // Context does not repeat it (design of 21 December).
        await page.until(() => document.querySelector('.cx'));
        await page.until(words => [document.querySelector('.cx .sum'), document.querySelector('.detail-col .ai-sum .ai-sum-text')]
          .some(node => node?.textContent === words), grounded);
        assert.equal(await page.run(() => document.querySelector('.article-summary')), null);
        await capture(page, `article-summary-${width}-${theme}`);
        await clickMediaTarget(page, '.panel [data-action="toggle-panel"]');
        await page.until(() => !document.querySelector('.cx'));
      }
      await capture(page, `${type}-${width}-${theme}`);
      if (type === 'video') {
        assert.equal(await page.run(() => Boolean(document.querySelector('.k-video .shr'))), false);
        assert.ok(await page.run(() => document.querySelector('.route-feed-reader .reader-person-mark')?.getClientRects().length));
        // Fetched by this server on a cold cache since 7fe26869, once, and never by the page itself.
        assert.ok(app.asked(videoAvatar) <= 1, 'video artwork is fetched once, by the server');
        assert.equal(await page.run(() => document.querySelector('.k-video .detail-body').textContent.includes('A walk along the harbour')), false);
        assert.equal(await page.run(() => document.querySelectorAll('.k-video .tbr .source-link-pill').length), 1);
        await clickMediaTarget(page, '.stg .bigp');
        await page.until(() => document.querySelector('.video-stage[data-orientation="portrait"] video'));
        assert.equal(await page.run(() => getComputedStyle(document.querySelector('.video-stage video')).objectFit), 'contain');
        assert.equal(await page.run(() => getComputedStyle(document.querySelector('.stg')).aspectRatio), '9 / 16');
        await capture(page, `video-playing-${width}-${theme}`);
        await clickMediaTarget(page, '.video-reader-tools [data-video-control="close"]');
        await page.until(() => document.querySelector('.stg .video-start')?.checkVisibility() && !document.querySelector('.video-reader-tools'));
      }
      if (type === 'podcast') {
        const player = await page.run(() => {
          const deck = document.querySelector('.deck');
          const channels = getComputedStyle(deck).backgroundColor.match(/\d+/g).map(Number);
          const linear = channels.map(channel => channel / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
          const luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
          const text = [...deck.querySelectorAll('.src1, .dkw, .dkn')].map(node => getComputedStyle(node));
          const queue = document.querySelector('.qr .qrow [data-action="queue-add"]');
          const dock = queue.closest('.qr');
          const ask = dock.querySelector('#reader-ask-form');
          const body = deck.closest('.bx');
          const rect = node => node.getBoundingClientRect();
          const edge = (node, side) => rect(node)[side] + (side === 'left' ? 1 : -1) * parseFloat(getComputedStyle(node)[side === 'left' ? 'paddingLeft' : 'paddingRight']);
          return {
            contrast: 1.05 / (luminance + 0.05),
            opaqueWhite: text.every(style => style.opacity === '1' && style.color === 'rgb(255, 255, 255)'),
            cover: rect(deck.querySelector('.dcv')).width,
            readerWidth: deck.closest('.route-feed-reader').clientWidth,
            left: rect(ask).left - edge(body, 'left'),
            right: rect(ask).right - edge(body, 'right'),
          };
        });
        t.diagnostic([theme, width, JSON.stringify(player)].join(' '));
        assert.ok(player.contrast >= 4.5, JSON.stringify(player));
        assert.equal(player.opaqueWhite, true);
        assert.equal(player.cover, player.readerWidth <= 420 ? 96 : player.readerWidth <= 620 ? 230 : 176);
        assert.ok(Math.abs(player.left) < 1 && Math.abs(player.right) < 1, JSON.stringify(player));
        assert.equal(await page.run(() => document.querySelectorAll('.chs .chp1[data-action="pod-seek"]').length), 3);
        assert.equal(await page.run(() => document.querySelector('[aria-label="Show notes"]').textContent.match(/At the clock|Sponsors:|paper\.example\/visit/)), null);
        if (width === 1440) {
          await page.click('.panel-rail [data-tab="summary"], .panel [data-tab="summary"]');
          await page.until(() => document.querySelector('[aria-label="Episode links"] a')?.href === 'https://paper.example/visit');
          await capture(page, 'podcast-context-1440');
          await page.click('[data-action="toggle-panel"][aria-label="Close the side panel"]');
        }
        await clickMediaTarget(page, '.qr [data-action="queue-add"]');
        await clickMediaTarget(page, '.qr [data-action="queue-remove"]');
        await clickMediaTarget(page, '.deck .dkp');
        await page.until(() => document.querySelector('.deck .dkp')?.getAttribute('aria-label') === 'Pause');
        await capture(page, `podcast-playing-${width}-${theme}`);
        await page.run(() => window.testMediaActions.get('pause')());
        await page.until(() => document.querySelector('.deck .dkp')?.getAttribute('aria-label') !== 'Pause');
        await page.run(() => window.testMediaActions.get('play')());
        await page.until(() => document.querySelector('.deck .dkp')?.getAttribute('aria-label') === 'Pause');
        await clickMediaTarget(page, '.deck .dkp');
      }
      if (width === 390) {
        await page.click('.route-feed-reader .back');
        await page.until(() => document.querySelector('.app-root').dataset.mobileDetail !== 'open');
      } else await page.press('Escape');
    }
    await clickMediaTarget(page, '.lp [data-feed-type="newsletter"] .open');
    await page.until(() => document.querySelector('.route-feed-reader .rd.k-newsletter'));
    await clickMediaTarget(page, '.route-feed-reader [data-action="save"]');
    // Since the Library (ae3bd44e) a saved item stays where it is, with its bookmark filled.
    await page.until(() => document.querySelector('.route-feed-reader [data-action="save"]')?.getAttribute('aria-pressed') === 'true');
    assert.ok(await page.run(() => document.querySelector('.lp [data-feed-type="newsletter"]')));
    if (width === 390 && await page.run(() => document.querySelector('.app-root').dataset.mobileDetail === 'open')) {
      await page.press('Escape');
    }
    if (excerptOnly) assert.equal(await page.run(() => performance.getEntriesByType('resource')
      .some(({ name }) => new URL(name).pathname === '/api/reading/article')), false);
    const newsletter = await app.idOf(items[1].title);
    assert.equal((await app.person('/api/items/state', { changes: [{ id: newsletter, saved: false }] })).status, 200);
    await clickMediaTarget(page, '.lp [data-feed-type="post"] .open');
    await page.until(() => document.querySelector('.type-post .post-link'));
    assert.equal(await page.run(() => document.querySelector('.type-post .post-link').href), post.extra.link.url);
    await capture(page, `post-open-${width}-${theme}`);
    if (excerptOnly) {
      await page.goTo(`${app.origin}/settings#feed`);
      const note = await page.until(() => document.getElementById('setting-feed.articles')?.querySelector('.setting-note')?.textContent);
      assert.match(note, /Gets the whole article from the publisher.*higher-priority Feed items.*the feed’s excerpt/);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  }
});

test('Stories uses design rows for stored Feed items in Paper and Ink', { skip: NO_BROWSER }, async t => {
  const gazette = { url: 'https://gazette.example/feed', title: 'Quay Gazette' };
  const shared = 'Inspectors checked the harbour clock mechanisms and tested the emergency backup battery.';
  const app = await openPaper(t, {
    entries: [], modules: [layout], feeds: [FEED, gazette],
    pages: { [gazette.url]: '<rss version="2.0"><channel><title>Quay Gazette</title></channel></rss>' },
    seed: async store => {
      const publishedAt = Date.now();
      const article = { kind: 'reading', storyBody: true, publishedAt };
      await store.recordFetch(FEED.url, [{
        ...article, guid: 'journal-records', url: 'https://paper.example/records',
        title: 'The harbour records', author: 'Rosa Bell',
        body: shared + ' The log lists three visits.',
      }], { status: 200 });
      await store.recordFetch(gazette.url, [{
        ...article, guid: 'gazette-report', url: 'https://gazette.example/inspection',
        title: 'Clock inspection report', author: 'Elena Moss',
        body: shared + ' The inspector signed off on Monday.',
      }], { status: 200 });
    },
  });
  assert.equal((await app.person('/api/layout/change', { feedLook: 'stories', feedLookDesktop: 'stories' })).status, 200);
  const { body: { items } } = await app.person('/api/items');
  assert.equal(items.filter(item => item.storyEvidence?.phrases?.length).length, 2);
  const browser = await openBrowser();
  t.after(() => browser.close());
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(`${app.origin}/feed`, {
      width, height,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
    });
    if (width === 390) {
      await page.click('.hd [data-menu="phone-places"]');
      await page.click('.route-design-profile [data-index="5"]');
      await page.until(() => document.querySelector('.route-design-header.dark'));
    }
    await page.until(() => document.querySelector('.story-overview .story-entry .story-related .it.k-article h3'));
    const titles = await page.run(() => [...document.querySelectorAll('.story-overview .story-entry .it.k-article h3')].map(row => row.textContent));
    assert.deepEqual(titles.sort(), ['Clock inspection report', 'The harbour records']);
    assert.equal(await page.run(() => document.documentElement.scrollWidth > innerWidth), false);
    const proof = process.env.COUNTERPHASE_ROUTE_PROOF;
    if (proof) await page.picture(path.join(proof, `stories-${width}.png`));
  }
});

test('Feed with nothing at the top explains the lower list, which stays closed until the person opens it', { skip: NO_BROWSER }, async t => {
  const app = await openPaper(t, {
    entries: [], modules: [layout, {
      id: 'synthetic-placement',
      async start() {
        // Sorted and rated below the Lower priority line: nothing to top up with.
        return { decorate: items => items.map(item => ({ ...item, sortState: 'model', lowPriority: true })) };
      },
    }],
    seed: store => store.upsertItems('saved:quiet-feed', [{
      externalId: 'harbour', kind: 'reading', title: 'The harbour in winter',
      body: 'The harbour remains open throughout winter.', publishedAt: Date.now() - 60 * 1000,
    }]),
  });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(app.origin + '/feed', {
    width: 390, height: 844,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  await page.until(() => document.querySelector('.priority-lower'));
  assert.equal(await page.run(() => document.querySelector('.priority-lower').open), false);
  assert.equal(await page.run(() => document.querySelector('.priority-empty-top').textContent), 'Nothing stands out right now. 1 item below.');
  const proof = process.env.COUNTERPHASE_ROUTE_PROOF;
  if (proof) await page.picture(path.join(proof, 'empty-priority-390.png'));
  await page.click('.priority-lower summary');
  await page.until(() => document.querySelector('.priority-lower')?.open);
  await page.click('.priority-lower summary');
  await page.until(() => !document.querySelector('.priority-lower')?.open);
  await page.click('[data-action=feed-presentation][data-view=cards]');
  assert.equal(await page.run(() => document.querySelector('.priority-lower')?.open), false);
});
