/** The text of an article is taken out of the page of the site as data, and only for the person. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { ARTICLES_DIR } from '../server/modules/reading/articles.mjs';
import { readArticle } from '../server/modules/reading/article.mjs';
import { forgetMarks } from '../server/modules/reading/marks.mjs';
import { renderBlocks } from '../src/reader/article.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper, PICTURE, png } from './server-reading-helpers.mjs';

const ADDRESS = 'https://paper.example/boat';
const LINE = 'The ferry leaves at seven and nobody on the quay is in a hurry to be anywhere else at all. ';
const PAGE = `<!doctype html><html><head><title>x</title></head><body>
  <nav><a href="/">Home</a><a href="/a">All about us and everybody who works here</a></nav>
  <article><p>12 May</p><h1>About boat</h1><p>${LINE.repeat(2)} See <a href="/older?x=1#part">what came <b>before</b></a>.</p>
    <h2>The second ferry</h2><p>${LINE.repeat(2)}</p>
    <figure><img src="data:image/gif;base64,AA" data-src="${PICTURE}" width="800" alt="A boat"><figcaption>At the quay</figcaption></figure>
    <ul><li>Bread<li><em>Butter</em></ul><blockquote><p>${LINE}</p></blockquote><pre>one
  two</pre><div class="newsletter-signup">Subscribe to our newsletter today</div><p>${LINE}</p>${LINE}</article>
  <aside>Ten other things to read</aside><footer>Cookies and the law</footer></body></html>`;
const html = (body, more = {}) => ({ headers: { 'content-type': 'text/html; charset=utf-8' }, body, ...more });

const textOf = ({ blocks }) => JSON.stringify(blocks);
const settle = async (check) => {
  for (let i = 0; i < 200 && !(await check()); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

test('headings, links, lists, quotes, code and pictures come out, and the rest of the page does not', () => {
  const article = readArticle(PAGE, ADDRESS, { title: 'About boat' });
  assert.deepEqual(article.blocks.map(({ type }) => type), ['p', 'h2', 'p', 'picture', 'list', 'quote', 'code', 'p', 'p']);
  assert.deepEqual(article.blocks[0].runs.slice(1), [{ text: 'what came ', link: 'https://paper.example/older?x=1#part' }, { text: 'before', link: 'https://paper.example/older?x=1#part', b: true }, { text: '.' }]);
  assert.deepEqual(article.blocks[3], { type: 'picture', n: 0, alt: 'A boat', caption: 'At the quay' });
  assert.deepEqual(article.pictures, [PICTURE]);
  assert.deepEqual(article.blocks[4], { type: 'list', items: [[{ text: 'Bread' }], [{ text: 'Butter', i: true }]] });
  assert.equal(article.blocks[6].text, 'one\n  two');
  for (const word of ['Home', 'newsletter', 'Ten other', 'Cookies', '12 May', 'About boat']) assert.ok(!textOf(article).includes(word), word);
});

test('a title repeated at the top is left out, also when the feed adds the site name', () => {
  const body = `<p>${LINE}</p><p>${LINE}</p>`;
  for (const [page, title] of [
    [`<article><h1>Harbour clock keeps time</h1>${body}</article>`, 'Harbour clock keeps time - Harbour Journal'],
    [`<article><p>Harbour clock keeps time | Harbour Journal</p>${body}</article>`, 'Harbour clock keeps time'],
  ]) {
    const article = readArticle(page, ADDRESS, { title });
    assert.ok(!textOf(article).includes('Harbour clock keeps time'), title);
    assert.equal(article.blocks.length, 2, title);
  }
  const kept = readArticle(`<article><p>Harbour clock keeps time</p>${body}<p>Harbour clock keeps time</p></article>`, ADDRESS, { title: 'Other title' });
  assert.equal(kept.blocks.length, 4, 'a different title keeps every paragraph');
});

test('a hostile page gives only text', () => {
  const evil = `<article><p>${LINE}<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">one</a> <a href="https://user:pw@evil.example/">two</a>
    <iframe src="https://evil.example"></iframe><svg onload=alert(1)><text>s</text></svg></p><p>&lt;img src=x onerror=alert(2)&gt; ${LINE}</p><p>${LINE}<style>p{}</style></p><noscript>${LINE}</noscript></article>`;
  const article = readArticle(evil, ADDRESS);
  const made = renderBlocks(article, { id: 'feed-1' }, false);
  assert.doesNotMatch(made, /<(?:script|img|iframe|svg|style|a)\b/);
  assert.match(made, /&lt;img src=x onerror=alert\(2\)&gt;/);
  assert.doesNotMatch(textOf(article), /javascript:|user:pw|alert\(1\)/);
});

test('a page that is broken or built to be slow ends quickly', () => {
  const started = Date.now();
  for (const page of ['<div>'.repeat(200_000), '<'.repeat(300_000), '<p class="'.repeat(60_000), `<article>${'<div class="a"><a href="/x">y</a>'.repeat(20_000)}`, '<!--'.repeat(50_000), '</p>'.repeat(100_000), `<p>${'<b>'.repeat(100_000)}x`]) readArticle(page, ADDRESS);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});

test('the whole article comes once, with its pictures and its length, and only for the person', async (t) => {
  const { person, agent, idOf, asked } = await openPaper(t, { pages: { [ADDRESS]: html(PAGE) } });
  const id = await idOf('About boat');
  const answers = await Promise.all([1, 2].map(() => person(`/api/reading/article?id=${id}`)));
  assert.deepEqual([answers[0].body.state, answers[1].body.state, answers[0].body.minutes], ['ready', 'ready', 1]);
  assert.ok(!answers[0].text.includes('pics.example'), 'the addresses of pictures stay here');
  await person(`/api/reading/article?id=${id}`);
  assert.equal(asked(ADDRESS), 1);
  assert.match((await person(`/api/reading/picture?id=${id}&size=large&part=0`)).body.picture, /^data:image\//);
  for (const part of ['1', '-1', 'x', '__proto__']) assert.equal((await person(`/api/reading/picture?id=${id}&size=large&part=${part}`)).body.picture, null);
  assert.equal((await person('/api/items')).body.items.find((item) => item.id === id).readMinutes, 1);
  assert.equal((await agent(`/api/reading/article?id=${id}`)).status, 403);
});

test('a site that refuses, asks for money or has nothing is left alone, and the page learns which it is', async (t) => {
  const paid = PAGE.replace('<article>', '<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree": "False"}</script><article>');
  const answers = {
    paid: html(paid), subscription: { status: 402, headers: {}, body: '' }, refused: { status: 403, headers: {}, body: PAGE }, gone: { status: 404, headers: {}, body: '' },
    short: html('<article><p>Please switch on JavaScript to see this page at all.</p></article>'), file: { headers: { 'content-type': 'application/pdf' }, body: '%PDF' },
  };
  const names = Object.keys(answers);
  const { person, idOf, asked } = await openPaper(t, { entries: names.map((id) => ({ id })), pages: Object.fromEntries(names.map((id) => [`https://paper.example/${id}`, answers[id]])) });
  const found = {};
  for (const name of names) {
    const id = await idOf(`About ${name}`);
    for (let i = 0; i < 2; i += 1) found[name] = (await person(`/api/reading/article?id=${id}`)).body;
    assert.equal(asked(`https://paper.example/${name}`), 1, 'it is not asked again at once');
  }
  assert.deepEqual(found, { paid: { state: 'paid' }, subscription: { state: 'paid' }, refused: { state: 'refused' }, gone: { state: 'gone' }, short: { state: 'short' }, file: { state: 'short' } });
});

test('nothing is fetched for a private item, and what was there goes', async (t) => {
  const { person, idOf, asked, dataDir } = await openPaper(t, { pages: { [ADDRESS]: html(PAGE) } });
  const id = await idOf('About boat');
  await person(`/api/reading/article?id=${id}`);
  const files = () => fs.readdir(path.join(dataDir, ARTICLES_DIR));
  assert.deepEqual(await files(), [`${id}.json`]);
  await person('/api/choices/private', { id, private: true });
  await settle(async () => !(await files()).length);
  assert.deepEqual(await files(), []);
  assert.equal((await person(`/api/reading/article?id=${id}`)).body.blocks, undefined);
  assert.equal(asked(ADDRESS), 1);
});

test('the place in a text is kept, and goes with the item, also from a copy', async (t) => {
  const { person, agent, idOf, dataDir } = await openPaper(t, { pages: { [ADDRESS]: html(PAGE) } });
  const id = await idOf('About boat');
  assert.equal((await person('/api/reading/place', { id, block: 3, progress: 0.41234 })).status, 200);
  for (const wrong of [{ block: -1, progress: 0 }, { block: 1, progress: 2 }, { block: 'x', progress: 0 }, { block: 1 }]) assert.equal((await person('/api/reading/place', { id, ...wrong })).status, 400);
  assert.equal((await agent('/api/reading/place', { id, block: 1, progress: 0 })).status, 403);
  assert.deepEqual((await person('/api/items')).body.items.find((item) => item.id === id).readPlace, { block: 3, progress: 0.412 });
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'reading.json'), 'utf8'));
  assert.deepEqual(forgetMarks(saved, new Set([id])).places, {});
});

test('an article shows in place, remembers where the person stopped, and looks as they like', { skip: NO_BROWSER }, async (t) => {
  const long = PAGE.replace('</article>', `${`<p>${LINE.repeat(4)}</p>`.repeat(30)}</article>`);
  const { origin, token, idOf, person } = await openPaper(t, { pages: { [ADDRESS]: html(long), [PICTURE]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png() }) }, entries: [{ id: 'boat' }, { id: 'other', hoursAgo: 2 }] });
  const id = await idOf('About boat');
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/feed/read`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${token}')` });
  const openItem = async (itemId) => {
    const selector = `.feed-col [data-action="select-item"][data-id="${itemId}"]`;
    await page.until((selector) => document.querySelector(selector), selector);
    await page.click(selector);
    await page.until(() => document.querySelector('.detail-col .article-text'));
    assert.equal(await page.run(() => Boolean(document.querySelector('.publisher-reader iframe'))), false);
  };
  await openItem(id);
  await page.until(() => document.querySelector('.prose.is-whole h2'));
  assert.match(await page.run(() => document.querySelector('.article-line').innerText), /min · from paper\.example/);
  await page.run(() => document.querySelector('.detail-col').scrollTo(0, 1500));
  await page.until(() => Number(document.querySelector('.detail-col').style.getPropertyValue('--read')) > 0.2);
  // Going somewhere else saves the place at once.
  await openItem(await idOf('About other'));
  await page.until(() => document.querySelector('.detail-title').textContent === 'About other');
  for (let i = 0; i < 1000 && !(await person('/api/items')).body.items.find((item) => item.id === id).readPlace; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  await page.reload();
  assert.ok((await person('/api/items')).body.items.find((item) => item.id === id).readPlace?.progress > 0.2);
  await openItem(id);
  await page.until(() => document.querySelector('.detail-col').scrollTop > 900);
  assert.match(await page.run(() => document.querySelector('.article-line').innerText), /min left/);

  await page.run(() => document.querySelector('.detail-col').scrollTo(0, 0));
  await page.click('.text-look');
  const size = () => parseFloat(getComputedStyle(document.querySelector('.prose p')).fontSize);
  const before = await page.run(size);
  await page.click('.look-pop [data-step="1"]');
  await page.click('.look-pop [data-value="serif"]');
  await page.click('.look-pop [data-value="narrow"]');
  assert.ok((await page.run(size)) > before);
  assert.match(await page.run(() => getComputedStyle(document.querySelector('.prose')).fontFamily), /New York/);
  await page.press('Escape');
  assert.equal(await page.run(() => document.querySelector('.look-pop')), null);
  assert.deepEqual(page.problems.filter((problem) => !problem.includes('/api/ai/')), []);
});

test('responsive crops collapse on first read and from cache without moving later blocks', async t => {
  const images = ['w=800&crop=1', 'crop=2&w=400', 'id=another&w=800'].map(q =>
    `<figure><img src="https://pics.example/product.jpg?${q}" width="800"></figure>`).join('');
  const { person, idOf } = await openPaper(t, { entries: [{ id: 'boat' }],
    pages: { [ADDRESS]: html(PAGE.replace('</figure>', '</figure>' + images)) } });
  const id = await idOf('About boat');
  for (let read = 0; read < 2; read++) {
    const { body } = await person('/api/reading/article?id=' + id);
    const rendered = renderBlocks(body, { id });
    assert.equal(rendered.match(/<figure /g).length, 3);
    assert.match(rendered, /data-part="3"/);
    assert.doesNotMatch(rendered, /data-part="2"/);
    assert.match(rendered, /data-block="7"/);
  }
});

test('publisher framing restrictions survive the Reader cache', async t => {
  for (const headers of [{ 'x-frame-options': 'SAMEORIGIN' }, { 'content-security-policy': "default-src https:; frame-ancestors 'none'" }]) {
    const { person, idOf } = await openPaper(t, { pages: { [ADDRESS]: html(PAGE, { headers }) } });
    const id = await idOf('About boat');
    for (let n = 0; n < 2; n++) {
      const { body } = await person(`/api/reading/article?id=${id}`);
      assert.equal(body.state, 'ready');
      assert.equal(body.frameBlocked, true);
    }
  }
});
