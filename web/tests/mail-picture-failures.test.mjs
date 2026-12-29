/** Pictures of a mail that do not come: why, what the person is told, and what trying again asks for. Invented mail only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { prepareMailHtml, visiblePicturesOf } from '../server/modules/mail/html-document.mjs';
import { fetchPictures, pictureKind } from '../server/modules/mail/pictures.mjs';
import { followMail } from '../src/places/mail/follow.js';
import { picturesNotice, renderMailForFocus, renderServerMail } from '../src/places/mail/message.js';
import { meaningfulAlt } from '../src/shared/pictureAlt.js';
import { AVIF, png, SITE, startPictureSite } from './mail-picture-fixtures.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const img = (name, more = 'width="600" height="300"') => `<img src="${SITE}/${name}" ${more}>`;

async function mailWith(t, html) {
  const site = await startPictureSite(t);
  const imap = await startImap(t, { messages: [{ uid: 1, at: imapTime(T0 - 60_000), raw: message({ From: 'x@example.org', Subject: 'Harbour news', 'Content-Type': 'text/html' }, html) }] });
  const app = await startModule(t, { dataDir: await tempDir(t), fetchFn: site.fetchFn });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  await until(() => app.items().length, 'the mail');
  const [{ id }] = app.items();
  return { ...site, id, load: (more = {}) => app.call('pictures', { id, ...more }) };
}

test('each picture that does not come has a reason, through the real address checks', async (t) => {
  const { fetchFn, answers, asked } = await startPictureSite(t);
  const { found, failed } = await fetchPictures(Object.keys(answers).map((one) => SITE + one), fetchFn);
  assert.deepEqual(Object.keys(found).map((one) => one.slice(SITE.length)).sort(), ['/boat.png', '/dot.gif', '/moved.png', '/pier.png', '/tide.avif']);
  assert.deepEqual(Object.fromEntries(Object.entries(failed).map(([one, why]) => [one.slice(SITE.length), why])), {
    '/short.gif': 'dot', '/logo.svg': 'program', '/gone.png': 'gone', '/kept-back.png': 'refused', '/broken.png': 'unreachable',
    '/huge.png': 'large', '/inward.png': 'unsafe', '/page.png': 'format', '/slow.png': 'slow',
  });
  assert.equal(asked.filter((one) => one === '/boat.png').length, 2, 'the redirect inward was never followed');
});

test('the limits stay, and what is over them is left out for that reason', async () => {
  const urls = Array.from({ length: 43 }, (_, n) => `${SITE}/${n}.png`);
  const small = await fetchPictures(urls, /** @type {any} */ (async () => ({ status: 200, body: png(9, 9) })));
  assert.deepEqual([Object.keys(small.found).length, small.failed], [40, Object.fromEntries(urls.slice(40).map((one) => [one, 'many']))]);
  const big = Buffer.concat([png(9, 9), Buffer.alloc(2.9 * 1024 * 1024)]);
  const large = await fetchPictures(urls.slice(0, 6), /** @type {any} */ (async () => ({ status: 200, body: big })));
  assert.deepEqual([Object.keys(large.found).length, Object.values(large.failed)], [4, ['many', 'many']]);
});

test('AVIF is known by its first bytes only', () => {
  assert.equal(pictureKind(AVIF), 'image/avif');
  const other = Buffer.from(AVIF);
  other.write('mp42', 8, 'latin1');
  assert.equal(pictureKind(other), undefined, 'a film in the same kind of box');
});

test('pixels, hidden pictures and programs are not counted, and declared pixels are never asked for', async (t) => {
  const { load, asked } = await mailWith(t, `<p>Hello</p>${img('boat.png')}${img('tide.avif')}${img('logo.svg')}${img('short.gif', '')}
    ${img('one.png', 'width="1" height="1"')}${img('two.png', 'style="width:2px;height:2px"')}${img('none.png', 'style="display:none"')}
    <div style="display:none"><p>${img('phone.png')}</p></div>`);
  const answer = await load();
  assert.deepEqual([answer.missing, answer.failures, answer.canRetry], [0, {}, false]);
  assert.equal(asked.some((one) => /^\/(?:one|two|none)\./.test(one)), false);
  assert.match(answer.html, /src="data:image\/avif;base64,/);
  assert.equal(renderMissing(answer), '', 'no notice at all');
});

test('a picture in two sizes counts once, by the one in the layout', async (t) => {
  const { load } = await mailWith(t, `<p>Hello</p><img src="${SITE}/gone.png" srcset="${SITE}/boat.png 1200w" width="600" height="300">`);
  assert.equal((await load()).missing, 0);
});

test('trying again asks only for what may come, and keeps the rest', async (t) => {
  const { load, asked, answers } = await mailWith(t, `<p>Hello</p>${img('boat.png')}${img('gone.png')}${img('broken.png')}${img('slow.png')}`);
  const first = await load();
  assert.deepEqual([first.missing, first.failures, first.canRetry], [3, { gone: 1, unreachable: 1, slow: 1 }, true]);
  assert.equal(JSON.stringify(first.failures).includes('example'), false);
  asked.length = 0;
  answers['/broken.png'] = { body: png(200, 100) };
  answers['/slow.png'] = { status: 404 };
  const second = await load({ retry: true });
  assert.deepEqual(asked.sort(), ['/broken.png', '/slow.png']);
  assert.deepEqual([second.missing, second.failures, second.canRetry], [2, { gone: 2 }, false]);
  assert.deepEqual(Object.keys(second.pictures).sort(), [`${SITE}/boat.png`, `${SITE}/broken.png`]);
  assert.equal(second.html.match(/<img /g).length, 2);
});

test('a picture that failed takes no room and leaves only words that say something', async (t) => {
  const { load } = await mailWith(t, `<p>Hello</p>${img('gone.png', 'width="600" height="300" alt="The harbour at dawn"')}${img('huge.png', 'width="600" height="300" alt="IMG_2041.png"')}`);
  const { html } = await load();
  assert.doesNotMatch(html, /<img|class="ap-blocked"|IMG_2041/);
  assert.match(html, /<span class="ap-alt">The harbour at dawn<\/span>/);
  assert.deepEqual(['image', 'Logo', 'photo 3', 'https://a.example/x', '  ', '--'].map(meaningfulAlt), ['', '', '', '', '', '']);
});

test('hidden parts end where they end', () => {
  const visible = (html) => visiblePicturesOf(prepareMailHtml(html)).map((one) => one.slice(SITE.length));
  assert.deepEqual(visible(`<div style="display:none"><p><b>${img('a.png')}</p></div>${img('b.png')}`), ['/b.png']);
  assert.deepEqual(visible(`<div style="display:none">${img('a.png')}</div><div>${img('a.png')}</div>`), ['/a.png'], 'shown in another place');
});

const item = { id: 'm', type: 'mail', title: 'Harbour news', body: '', mail: {} };
function renderMissing(now) {
  const state = { items: [item], mail: { details: { m: { isLoaded: true, text: 'Hello', files: [], pictures: 4 } }, pictures: { m: { found: {}, ...now, html: undefined } } } };
  return /<button[^>]*focus-pictures[\s\S]*?<\/button>|<p class="focus-pictures[\s\S]*?<\/p>/.exec(renderMailForFocus(state, item))?.[0] || '';
}

test('the notice says what happened, and offers to try again only when that can help', () => {
  const say = (failures) => picturesNotice({ failures, missing: Object.values(failures).reduce((sum, n) => sum + n, 0) });
  assert.equal(say({ gone: 2 }), '2 pictures are no longer on the sender’s site.');
  assert.equal(say({ large: 1 }), 'One picture is too large to show here.');
  assert.equal(say({ unreachable: 3 }), '3 pictures could not be reached.');
  assert.equal(say({ gone: 3, slow: 1 }), '4 pictures could not be shown.');
  assert.doesNotMatch(renderMissing({ missing: 1, failures: { gone: 1 }, canRetry: false }), /Try again/);
  assert.match(renderMissing({ missing: 1, failures: { slow: 1 }, canRetry: true }), /One picture took too long to load[\s\S]*Try again/);
  const inReader = (now) => renderServerMail({ items: [item], mail: { details: { m: { isLoaded: true, text: 'Hello', files: [], pictures: 4, conversation: [] } }, pictures: { m: { found: {}, ...now } } } }, item);
  assert.match(inReader({ missing: 2, failures: { gone: 2 }, canRetry: false }), /2 pictures are no longer on the sender’s site\.<\/span><\/p>/);
  assert.match(inReader({ missing: 1, failures: { unreachable: 1 }, canRetry: true }), /One picture could not be reached\.<\/span><button[^>]*mail-pictures/);
});

test('the page keeps its pictures while it tries again, and when that fails', async () => {
  const state = { mail: { pictures: {} } };
  const seen = [];
  const asked = [];
  const store = { getState: () => state, subscribe: () => () => {}, setMailPictures: (id, now) => { seen.push(now); state.mail.pictures = { [id]: now }; } };
  const replies = [{ pictures: { a: 'x' }, missing: 1, failures: { slow: 1 }, canRetry: true, html: '<p>' }, new Error('No connection')];
  const follow = followMail({ store, isCover: () => false, call: async (_, body) => { asked.push(body); const reply = replies.shift(); if (reply instanceof Error) throw reply; return reply; } });
  await follow.pictures('m');
  await follow.pictures('m');
  follow.stop();
  assert.deepEqual(asked, [{ id: 'm' }, { id: 'm', retry: true }]);
  assert.deepEqual([seen[2].isLoading, seen[2].found, seen[2].html], [true, { a: 'x' }, '<p>']);
  assert.deepEqual([seen[3].found, seen[3].message, Boolean(seen[3].isLoading)], [{ a: 'x' }, 'No connection', false]);
});
