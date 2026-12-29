/** Pictures of an article: where a page hides their address, why one does not come, and what the person sees then. Invented pages only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import layoutModule from '../server/modules/layout/index.mjs';
import { createDestinations } from '../server/modules/reading/destinations.mjs';
import { readArticle } from '../server/modules/reading/article.mjs';
import { renderBlocks } from '../src/reader/article.js';
import { renderMissing } from '../src/reader/missingPictures.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { AVIF, png as header, SITE, startPictureSite } from './mail-picture-fixtures.mjs';
import { FEED, openPaper, paper, png } from './server-reading-helpers.mjs';

const ADDRESS = 'https://blog.example/2026/clock/';
const LINE = 'The clockmaker walked along the quay in the rain and wrote down what the old brass hands had said about the tide that morning. ';
const page = (body) => `<!doctype html><title>The clock</title><article><p>${LINE}</p>${body}<p>${LINE}</p><p>${LINE}</p></article>`;
const picturesIn = (body) => readArticle(page(body), ADDRESS).pictures;
const UP = 'https://blog.example/up/';
const DATA = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

test('the real address is found in every shape of markup', () => {
  const shapes = {
    'data-src behind a data: stand-in': [`<img src="${DATA}" data-src="/up/a.jpg">`, 'a.jpg'],
    'data-lazy-src behind a stand-in file': ['<figure><img src="/theme/placeholder.gif" data-lazy-src="/up/a.jpg"></figure>', 'a.jpg'],
    'data-srcset, with a blurred srcset': [`<img src="/up/a-20x10.jpg" srcset="/up/a-20x10.jpg 20w" data-srcset="/up/a-800.jpg 800w, /up/a-1536.jpg 1536w, /up/a-4000.jpg 4000w">`, 'a-1536.jpg'],
    'data-src beside a blurred srcset': ['<img srcset="/up/a-20.jpg 20w" data-src="/up/a.jpg">', 'a.jpg'],
    'srcset only, widest up to 1600': ['<img srcset="/up/a.jpg 4000w, /up/a.jpg?resize=150,100 150w, /up/a.jpg?resize=1200,800 1200w, /up/a.jpg?resize=2048,1365 2048w">', 'a.jpg?resize=1200,800'],
    'srcset with only small copies': ['<img src="/up/a.jpg" srcset="/up/a-150.jpg 150w, /up/a-300.jpg 300w">', 'a.jpg'],
    'srcset by density': ['<img src="/up/a.jpg" srcset="/up/a.jpg 1x, /up/a@2.jpg 2x, /up/a@3.jpg 3x">', 'a@2.jpg'],
    'noscript after a stand-in': [`<figure><img class="lazy" src="${DATA}"><noscript><img src="/up/a.jpg" width="900" height="600"/></noscript></figure>`, 'a.jpg'],
    'noscript before an empty picture': ['<p><noscript><img src="/up/a.jpg"></noscript><img class="lazy" alt=""></p>', 'a.jpg'],
    'noscript of a small blurred copy': ['<img src="/up/a.jpg?w=20"><noscript><img src="/up/a.jpg?w=1200"></noscript>', 'a.jpg?w=1200'],
    'noscript alone': ['<div><noscript><img src="/up/a.jpg"></noscript></div>', 'a.jpg'],
    'picture with AVIF and WebP, no usable img': [`<picture><source type="image/avif" srcset="/up/a-800.avif 800w, /up/a-1600.avif 1600w"><source type="image/webp" srcset="/up/a.webp"><img src="${DATA}"></picture>`, 'a-1600.avif'],
    'picture without img, phone crop first': ['<figure><picture><source media="(max-width: 600px)" srcset="/up/crop.webp"><source srcset="/up/a.webp"></picture></figure>', 'a.webp'],
    'picture with a usable img': ['<picture><source type="image/avif" srcset="/up/a.avif"><img src="/up/a.jpg"></picture>', 'a.jpg'],
    'relative address': ['<img src="../../up/a.jpg">', 'a.jpg'],
    'protocol-relative address': ['<img src="//blog.example/up/a.jpg">', 'a.jpg'],
  };
  for (const [name, [html, file]] of Object.entries(shapes)) assert.deepEqual(picturesIn(html), [UP + file], name);
});

test('a copy in a noscript is no second picture, and a pixel there is none', () => {
  assert.deepEqual(picturesIn('<img src="/up/a.jpg" data-src="/up/a-1200x800.jpg"><noscript><img src="/up/a.jpg"></noscript>'), [`${UP}a-1200x800.jpg`]);
  assert.deepEqual(picturesIn('<img src="/up/a.jpg"><noscript><img src="https://count.example/hit?id=4"></noscript>'), [`${UP}a.jpg`]);
  assert.deepEqual(picturesIn('<noscript><img src="https://count.example/pixel" width="1" height="1"><img src="https://count.example/x" style="display:none"></noscript>'), []);
  assert.deepEqual(picturesIn('<img src="/theme/blank.gif">'), []);
});

test('the place of a picture has the proportions the page gives, and very many pictures stay quick', () => {
  const article = readArticle(page('<img src="/up/a.jpg" width="1024" height="683"><img src="/up/b.jpg">'), ADDRESS);
  assert.deepEqual(article.blocks.filter(({ type }) => type === 'picture').map(({ ratio }) => ratio), [1.499, undefined]);
  assert.match(renderBlocks(article, { id: 'x' }), /style="--picture-ratio: 1\.499"/);
  const started = Date.now();
  picturesIn('<img><noscript><img src="data:,"></noscript>'.repeat(15_000));
  picturesIn(`<picture>${'<img><source>'.repeat(25_000)}</picture>`);
  assert.ok(Date.now() - started < 4000, `${Date.now() - started} ms`);
});

test('an opened link says why each picture did not come, with the reasons of a mail', async (t) => {
  const { fetchFn, answers } = await startPictureSite(t);
  answers['/tide.avif'] = { body: Buffer.concat([AVIF.subarray(0, 28), Buffer.from('\0\0\0\x14ispe\0\0\0\0\0\0\x03\x20\0\0\x02\x58', 'latin1'), Buffer.alloc(40)]) };
  answers['/vast.png'] = { body: header(9000, 9000) };
  const names = Object.keys(answers);
  const article = { blocks: [{ type: 'picture', n: 0, alt: '' }], pictures: names.map((name) => SITE + name) };
  const links = createDestinations(/** @type {any} */ ({ fetchFn, now: Date.now }), async () => ({ state: 'ready', final: ADDRESS, article }));
  const { id } = await links.get(ADDRESS);
  const seen = {};
  for (const [part, name] of names.entries()) {
    const { picture, reason } = await links.picture({ id, part });
    seen[name] = picture ? picture.slice(0, picture.indexOf(';')) : reason;
  }
  assert.deepEqual(seen, {
    '/boat.png': 'data:image/png', '/pier.png': 'data:image/png', '/moved.png': 'data:image/png', '/tide.avif': 'data:image/avif',
    '/dot.gif': undefined, '/short.gif': undefined, '/logo.svg': undefined, '/gone.png': 'gone', '/kept-back.png': 'refused', '/broken.png': 'unreachable',
    '/huge.png': 'large', '/vast.png': 'large', '/inward.png': 'unsafe', '/page.png': 'format', '/slow.png': 'slow',
  });
  assert.deepEqual(await links.picture({ id: 'old', part: 0 }), { picture: null, reason: 'unreachable' });
});

test('the line counts the pictures, keeps the reasons behind it and has the way to the browser', () => {
  const html = renderMissing(['gone', 'large', 'gone'], ADDRESS);
  assert.match(html, /<summary>3 pictures could not be shown\.<\/summary><ul><li>2 pictures are no longer on the site\.<\/li><li>One picture is too large to show here\.<\/li><\/ul>/);
  assert.match(html, /data-open-browser href="https:\/\/blog\.example\/2026\/clock\/"[^>]*>Open in browser</);
});

test('Chrome leaves no empty box, in an opened link and in the reader of the Feed', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const pic = (name) => `<figure><img src="${DATA}" data-src="https://pics.example/${name}" width="1024" height="683"></figure><p>${LINE}</p>`;
  const image = { body: png(), headers: { 'content-type': 'image/png' } };
  const html = (body) => ({ body: page(body), headers: { 'content-type': 'text/html' } });
  const entries = [{ id: 'clock', title: 'Clock room', text: 'A short account.' }];
  const app = await openPaper(t, { entries, modules: [layoutModule], pages: {
    [FEED.url]: paper(entries),
    'https://paper.example/clock': html(`${pic('gone.png')}${pic('boat.png')}<p><a href="${ADDRESS}">Read the notebook</a></p>`),
    [ADDRESS]: html(`${pic('lead.png')}${pic('boat.png')}${pic('text.png')}`),
    'https://pics.example/boat.png': image,
    'https://pics.example/gone.png': { status: 404, body: '' }, 'https://pics.example/lead.png': { status: 403, body: '' },
    'https://pics.example/text.png': { body: '<!doctype html><title>Sign in to see this picture of ours</title>' },
  } });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const tab = await browser.page(`${app.origin}/feed`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`, width: 1440, height: 900 });
  const look = (root) => tab.run((css) => {
    const pane = document.querySelector(css);
    return {
      boxes: [...pane.querySelectorAll('.article-picture:not(.is-shown)')].filter((one) => one.getClientRects().length).length,
      images: [...pane.querySelectorAll('figure img')].filter((one) => one.getClientRects().length && one.naturalWidth).length,
      lines: [...pane.querySelectorAll('.missing-pictures')].filter((one) => one.getClientRects().length).map((one) => [one.querySelector('summary').textContent, one.querySelectorAll('li').length, one.querySelector('a').getAttribute('href')]),
    };
  }, root);
  const feed = '.detail-col:not(.link-pane)';
  await tab.until((css) => document.querySelector(`${css} .missing-pictures:not([hidden])`) && document.querySelector(`${css} figure img`), feed);
  assert.deepEqual(await look(feed), { boxes: 0, images: 1, lines: [['One picture could not be shown.', 1, 'https://paper.example/clock']] });

  await tab.run((css) => document.querySelector(`${css} a[href*="blog.example"]`).click(), feed);
  const pane = '.link-pane';
  await tab.until((css) => document.querySelector(`${css} .missing-pictures:not([hidden]) li + li`) && document.querySelector(`${css} figure img`), pane);
  assert.deepEqual(await look(pane), { boxes: 0, images: 1, lines: [['2 pictures could not be shown.', 2, ADDRESS]] });

  // A picture that never answers: a calm place first, then the line, and the picture when it comes after all.
  const slow = await tab.run(async () => {
    const { loadPictures } = await import('/src/reader/pictures.js');
    const { renderBlocks } = await import('/src/reader/article.js');
    const root = document.createElement('div');
    root.className = 'detail-col';
    root.style.cssText = 'position:fixed;inset:0;width:600px;z-index:9';
    root.innerHTML = `<div class="article-text">${renderBlocks({ blocks: [{ type: 'picture', n: 0, alt: '', ratio: 2 }] }, { id: 'slow', sourceUrl: 'https://blog.example/' })}</div>`;
    document.body.append(root);
    let answer;
    const stop = loadPictures(root, () => new Promise((resolve) => { answer = resolve; }), { limitMs: 400 });
    const place = root.querySelector('.article-picture');
    const line = root.querySelector('.missing-pictures');
    const until = async (check) => { for (let i = 0; i < 100 && !check(); i += 1) await new Promise((resolve) => { setTimeout(resolve, 30); }); return Boolean(check()); };
    const box = place.getBoundingClientRect();
    const seen = [Math.round((box.width / box.height) * 10) / 10, line.hidden];
    seen.push(await until(() => !line.hidden), place.getClientRects().length, line.querySelector('li')?.textContent);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 200;
    answer({ picture: canvas.toDataURL('image/png') });
    seen.push(await until(() => place.querySelector('img')), line.hidden, place.getClientRects().length);
    stop();
    root.remove();
    return seen;
  });
  assert.deepEqual(slow, [2, true, true, 0, 'One picture took too long to load.', true, true, 1]);
});
