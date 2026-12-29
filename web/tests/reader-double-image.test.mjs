import assert from 'node:assert/strict';
import test from 'node:test';

import { dedupeArticlePictures } from '../server/modules/reading/articles.mjs';
import { sameImageUrl } from '../src/shared/imageIdentity.js';
import { renderBlocks } from '../src/reader/article.js';
import { renderReaderPicture } from '../src/reader/pictures.js';
import { renderServerMail } from '../src/places/mail/message.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper, png } from './server-reading-helpers.mjs';
import { aiStandIn } from './mail-page-helpers.mjs';
import ask from '../server/modules/ask/index.mjs';
import layoutModule from '../server/modules/layout/index.mjs';
const SAMPLE_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNkYPj/n4GBgYGJAQoAHgQCAWg1y+sAAAAASUVORK5CYII=';

const p = (text) => ({ type: 'p', runs: [{ text }] });
const h2 = (text) => ({ type: 'h2', runs: [{ text }] });
const pic = (n, caption = '') => ({ type: 'picture', n, alt: 'Photo', ...(caption ? { caption } : {}) });

const countRenderedImages = (item, article) => {
  const lead = renderReaderPicture(item, article, { designed: true });
  const body = renderBlocks(article, item);
  return {
    lead: (lead.match(/data-picture=/g) || []).length,
    body: (body.match(/data-picture=/g) || []).length,
    html: lead + body,
  };
};

test('sameImageUrl matches size suffixes, crop/CDN paths, query variants and rejects distinct images', () => {
  assert.equal(
    sameImageUrl('https://cdn.example/2026/harbour-bridge-1200x675.jpg', 'https://cdn.example/2026/harbour-bridge-800x450.jpg'),
    true,
    '(a) same image at two -WxH sizes',
  );
  assert.equal(
    sameImageUrl('https://cdn.example/2026/harbour-bridge_w1200.webp', 'https://cdn.example/2026/harbour-bridge_w800.jpg'),
    true,
    '(a) same image at two _wN sizes and formats',
  );
  assert.equal(
    sameImageUrl('https://cdn.example/crop/1200x630/photos/harbour-bridge.jpg', 'https://cdn.example/resize/800x1000/photos/harbour-bridge.jpg'),
    true,
    '(b) crop vs resize path',
  );
  assert.equal(
    sameImageUrl('https://site.example/cdn-cgi/image/width=1200,fit=cover/uploads/harbour-bridge.jpg', 'https://site.example/uploads/harbour-bridge.jpg'),
    true,
    '(b) Cloudflare cdn-cgi image crop vs original',
  );
  assert.equal(
    sameImageUrl('https://res.cloudinary.example/demo/image/upload/c_fill,w_1200,h_630/v1700000001/harbour-bridge.jpg', 'https://res.cloudinary.example/demo/image/upload/w_800/v1700000001/harbour-bridge.jpg'),
    true,
    '(b) Cloudinary crop transform paths',
  );
  assert.equal(
    sameImageUrl('https://img.example/photos/harbour-bridge.jpg?w=1200&h=630&fit=crop', 'https://img.example/photos/harbour-bridge.jpg?w=800&q=85'),
    true,
    '(c) query-string variants',
  );
  assert.equal(
    sameImageUrl('https://img.example/photos/harbour-aerial.jpg?w=1200', 'https://img.example/photos/tide-chart.png?w=800'),
    false,
    '(d) genuinely different images',
  );
  assert.equal(
    sameImageUrl('https://img.example/product.jpg?id=one&w=800', 'https://img.example/product.jpg?id=two&w=800'),
    false,
    'distinct identity query parameter stays distinct',
  );
});

test('fixtures (a)–(f): lead and body image deduplication keeps caption or lead cleanly without losing distinct figures', () => {
  const item = { id: 'art-1', kind: 'reading', hasPicture: true };

  // (a) Same image at two sizes, body figure after headings WITH caption -> keep body figure + caption, drop lead
  {
    const leadUrl = 'https://news.example/img/boat-yard-1200x675.jpg';
    const blocks = [h2('Harbour refit'), h2('By Ada Stone'), pic(0, 'The timber slipway at dawn.'), p('Work began early.')];
    const res = dedupeArticlePictures({ blocks, pictures: ['https://news.example/img/boat-yard_w800.jpg'], leadUrl });
    const counts = countRenderedImages(item, { state: 'ready', ...res });
    assert.deepEqual([counts.lead, counts.body], [0, 1], '(a) shows one image (captioned body figure)');
    assert.match(counts.html, /The timber slipway at dawn\./);
  }

  // (b) Crop paths, body figure WITH caption -> keep body figure + caption, drop lead
  {
    const leadUrl = 'https://cdn.example/crop/1200x630/stories/sea-wall.jpg';
    const blocks = [pic(0, 'Repairs along the eastern wall.'), p('Engineers inspected the stonework.')];
    const res = dedupeArticlePictures({ blocks, pictures: ['https://cdn.example/resize/800x1000/stories/sea-wall.jpg'], leadUrl });
    const counts = countRenderedImages(item, { state: 'ready', ...res });
    assert.deepEqual([counts.lead, counts.body], [0, 1], '(b) crop paths show once');
    assert.match(counts.html, /Repairs along the eastern wall\./);
  }

  // (c) Query-string variants, body figure WITH caption -> keep body figure + caption, drop lead
  {
    const leadUrl = 'https://media.example/assets/ferry-dock.jpg?w=1200&h=630&fit=crop&q=80';
    const blocks = [p('The morning crossing left on time.'), pic(0, 'Boarding at Pier 2.')];
    const res = dedupeArticlePictures({ blocks, pictures: ['https://media.example/assets/ferry-dock.jpg?w=800&auto=format'], leadUrl });
    const counts = countRenderedImages(item, { state: 'ready', ...res });
    assert.deepEqual([counts.lead, counts.body], [0, 1], '(c) query variants show once');
    assert.match(counts.html, /Boarding at Pier 2\./);
  }

  // (d) Genuinely different lead and first body image -> BOTH stay
  {
    const leadUrl = 'https://media.example/assets/harbour-aerial.jpg?w=1200';
    const blocks = [p('Water levels changed over the winter.'), pic(0, 'Monthly rainfall chart.')];
    const res = dedupeArticlePictures({ blocks, pictures: ['https://media.example/assets/rainfall-chart.png?w=800'], leadUrl });
    const counts = countRenderedImages(item, { state: 'ready', ...res });
    assert.deepEqual([counts.lead, counts.body], [1, 1], '(d) genuinely different lead and body images both stay');
  }

  // (e) Body with no image -> lead stays
  {
    const leadUrl = 'https://media.example/assets/lighthouse.jpg?w=1200';
    const blocks = [p('A short report with text only.'), p('No photographs were included in the body.')];
    const res = dedupeArticlePictures({ blocks, pictures: [], leadUrl });
    const counts = countRenderedImages(item, { state: 'ready', ...res });
    assert.deepEqual([counts.lead, counts.body], [1, 0], '(e) body without image keeps lead');
  }

  // (f) Same image, lead cropped wide, body copy right after paragraph 1 with NO caption -> keep lead at top, drop body copy
  {
    const leadUrl = 'https://media.example/crop/1200x630/stories/market-square.jpg';
    const blocks = [p('The weekly market reopened on Saturday after roof repairs.'), pic(0), p('Stalls filled both sides of the square.')];
    const res = dedupeArticlePictures({ blocks, pictures: ['https://media.example/stories/market-square-800x1000.jpg'], leadUrl });
    const counts = countRenderedImages(item, { state: 'ready', ...res });
    assert.deepEqual([counts.lead, counts.body], [1, 0], '(f) uncaptioned duplicate after paragraph 1 keeps lead and drops body copy');
    assert.equal(res.blocks[1].duplicate, true, '(f) preserves block index via duplicate flag');
  }
});

test('newsletter in Mail deduplicates duplicate lead/body crop variants where the text is drawn', () => {
  const dataUri = `data:image/png;base64,${SAMPLE_PNG_B64}`;
  const item = { id: 'nl-1', kind: 'mail', title: 'Harbour Dispatch', mail: { category: 'newsletter', box: 'inbox', account: 'home' } };
  const state = {
    isReadOnly: false,
    mail: {
      details: {
        'nl-1': {
          isLoaded: true,
          rich: [
            { t: 'p', c: [{ t: 'img', src: 'https://cdn.example/crop/1200x630/issue-hero.jpg', alt: 'Hero', width: 1200 }] },
            { t: 'p', c: ['Opening paragraph of the newsletter.'] },
            { t: 'p', c: [{ t: 'img', src: 'https://cdn.example/resize/800x1000/issue-hero.jpg?q=85', alt: 'Hero', width: 800 }] },
          ],
        },
      },
      pictures: {
        'nl-1': {
          found: {
            'https://cdn.example/crop/1200x630/issue-hero.jpg': dataUri,
            'https://cdn.example/resize/800x1000/issue-hero.jpg?q=85': dataUri,
          },
        },
      },
    },
  };
  const html = renderServerMail(state, item, true);
  assert.equal((html.match(/class="mail-picture/g) || []).length, 1, 'Mail newsletter shows the hero photo once');
});

test('short article with lead + body copy after paragraph 1 shows one image and suggested-question chips never overlap article content', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const articleUrl = 'https://paper.example/short-piece';
  const leadUrl = 'https://pics.example/crop/1200x630/harbour-dawn.jpg';
  const bodyUrl = 'https://pics.example/resize/800x1000/harbour-dawn.jpg';
  const pageHtml = `<!doctype html><html><head>
    <meta property="og:image" content="${leadUrl}">
    <title>Harbour dawn reopening</title>
  </head><body><article>
    <h1>Harbour dawn reopening</h1>
    <h2>By Ada Stone</h2>
    <h3>22 December 2026</h3>
    <p>The municipal ferry slipway reopened on Tuesday morning after six weeks of timber work and tide-gate inspection along the north pier, restoring the direct twenty-minute crossing for early commuters and market deliveries across the estuary. Engineers replaced worn brackets and checked every gangway hinge before sunrise.</p>
    <figure><img src="${bodyUrl}" width="800" height="1000" alt="North pier at dawn"></figure>
    <p>Crews said the new oak pilings should last thirty years without further closure, and winter timetables now run every half hour until late evening with extra sailings on Saturdays. Passengers praised the smoother boarding ramp and sheltered waiting bench beside the ticket kiosk.</p>
  </article></body></html>`;

  const { origin, token, idOf, person } = await openPaper(t, {
    entries: [{ id: 'short-piece', title: 'Harbour dawn reopening', more: `<media:content medium="image" url="${leadUrl}"/>` }],
    modules: [ask, layoutModule, aiStandIn(({ prompt }) => {
      const { items = [] } = JSON.parse(prompt);
      return {
        tokens: [50, 40],
        text: JSON.stringify({
          items: items.map(({ n }) => ({ n, importance: 75, why: 'Local ferry update', asks: ['What changed on the timetable?', 'How long will the oak pilings last?'] })),
          events: [],
        }),
      };
    })],
    pages: {
      [articleUrl]: pageHtml,
      [leadUrl]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png(800, 420) }),
      [bodyUrl]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png(800, 1000) }),
    },
  });
  assert.equal((await person('/api/layout/change', { askBarOpen: true })).status, 200);
  const id = await idOf('Harbour dawn reopening');
  const { body: art } = await person(`/api/reading/article?id=${id}`);
  assert.equal(art.hideLeadPicture, false, 'uncaptioned body copy keeps lead picture');
  assert.equal(art.blocks.filter((b) => b.type === 'picture' && !b.duplicate).length, 0, 'body duplicate is marked duplicate');

  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/feed`, {
    width: 1280,
    height: 760,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${token}');`,
  });
  try {
    const sel = `.feed-col [data-action="select-item"][data-id="${id}"]`;
    await page.until((s) => document.querySelector(s), sel);
    await page.click(sel);
    await page.until(() => document.querySelector('.detail-col .article-text.is-whole') && document.querySelector('.detail-col .qr'));
    const metrics = await page.run(() => {
      // The Ask dock stays in view at the foot of the pane, so the end of the text is where it has to make room.
      const pane = document.querySelector('.detail-col');
      pane.scrollTop = pane.scrollHeight;
      const imgs = [...document.querySelectorAll('.detail-col .reader-picture, .detail-col .article-picture')]
        .filter((el) => !el.classList.contains('has-none') && el.getClientRects().length);
      const qr = document.querySelector('.detail-col .qr');
      const chips = document.querySelector('.detail-col .ask-ideas');
      const bx = document.querySelector('.detail-col .bx');
      const lastContent = [...document.querySelectorAll('.detail-col .article-text > *')]
        .filter((el) => el.getClientRects().length).at(-1);
      const h2 = document.querySelector('.detail-col .article-text h2');
      const h3 = document.querySelector('.detail-col .article-text h3');
      return {
        visiblePictures: imgs.length,
        qrGround: qr ? getComputedStyle(qr).backgroundColor : null,
        qrTop: qr ? Math.round(qr.getBoundingClientRect().top) : null,
        chipsTop: chips ? Math.round(chips.getBoundingClientRect().top) : null,
        lastBottom: lastContent ? Math.round(lastContent.getBoundingClientRect().bottom) : null,
        bxBottom: bx ? Math.round(bx.getBoundingClientRect().bottom) : null,
        h3MarginTop: h3 ? parseFloat(getComputedStyle(h3).marginTop) : null,
        h2Exists: Boolean(h2),
      };
    });
    assert.equal(metrics.visiblePictures, 1, 'exactly one visible picture in the reader');
    assert.match(metrics.qrGround, /^rgb\(/, 'no text shows through the Ask dock while it stands over the article');
    assert.ok(metrics.qrTop >= metrics.lastBottom, `Ask dock (${metrics.qrTop}) must not overlap article content (${metrics.lastBottom})`);
    if (metrics.chipsTop !== null) {
      assert.ok(metrics.chipsTop >= metrics.lastBottom, `Suggested-question chips (${metrics.chipsTop}) must not overlap article content (${metrics.lastBottom})`);
    }
    if (metrics.h2Exists && metrics.h3MarginTop !== null) {
      assert.ok(metrics.h3MarginTop <= 14, `consecutive byline/date heading spacing tightened (${metrics.h3MarginTop}px)`);
    }
  } finally {
    await page.close();
  }
});
