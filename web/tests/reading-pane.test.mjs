// Links opened in the reading pane, tracker chains, the site's own page in a frame, and newsletters in the sender's
// layout. Node only; reading-pane-browser.test.mjs checks the same in Chrome.
import assert from 'node:assert/strict';
import test from 'node:test';

import { pageRedirect } from '../server/page-redirect.mjs';
import { MAX_OPENED_REDIRECTS, MAX_REDIRECTS, safeFetch } from '../server/safe-fetch.mjs';
import { fetchPage } from '../server/modules/reading/page.mjs';
import { createDestinations } from '../server/modules/reading/destinations.mjs';
import { openPreferences } from '../server/modules/mail/preferences.mjs';
import { prepareMailHtml, renderMailHtmlDocument } from '../server/modules/mail/html-document.mjs';
import { readHtml } from '../server/modules/mail/safe-html.mjs';
import { publisherFrame } from '../src/reader/article.js';
import { isFramable, LINK_WORDS, renderLinkPage, renderLinkPane } from '../src/reader/linkReader.js';
import { renderMailForFocus, renderMessageText, showsSenderHtml } from '../src/places/mail/message.js';
import { isActionRow } from '../src/places/mail/actionRows.js';
import { FINAL, LINKS, NEWSLETTER_MAILS, SUBSTACK_TITLE, fixtureFetch } from './reading-pane-fixture.mjs';

const page = (html) => Buffer.from(html);
const HTML = 'text/html; charset=utf-8';

test('a redirect page is followed only when it is small, quick and sends the reader elsewhere', () => {
  const base = 'https://t.example/r/1';
  assert.equal(pageRedirect(page('<meta http-equiv="refresh" content="0;URL=\'https://paper.example/a?x=1&amp;y=2\'">'), base, HTML), 'https://paper.example/a?x=1&y=2');
  assert.equal(pageRedirect(page('<noscript><meta content="1; url=/story" http-equiv=refresh></noscript>'), base, HTML), 'https://t.example/story');
  // A front page that reloads itself every five minutes, a refresh to itself, and no address at all are not redirects.
  assert.equal(pageRedirect(page('<meta http-equiv="refresh" content="300; url=https://paper.example/">'), base, HTML), '');
  assert.equal(pageRedirect(page('<meta http-equiv="refresh" content="0; url=https://t.example/r/1#top">'), base, HTML), '');
  assert.equal(pageRedirect(page('<meta http-equiv="refresh" content="30">'), base, HTML), '');
  // Only http and https. Script is never read.
  assert.equal(pageRedirect(page('<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'), base, HTML), '');
  assert.equal(pageRedirect(page('<script>location.replace("https://paper.example/b")</script>'), base, HTML), '');
  assert.equal(pageRedirect(page('<meta http-equiv="refresh" content="0;url=data:text/html,hi">'), base, HTML), '');
  // A few words that say they send the reader on, and one place to go.
  assert.equal(pageRedirect(page('<p>Redirecting… <a href="https://paper.example/c">click here</a></p>'), base, HTML), 'https://paper.example/c');
  assert.equal(pageRedirect(page('<p>Redirecting… <a href="https://a.example/">one</a> or <a href="https://b.example/">two</a></p>'), base, HTML), '');
  assert.equal(pageRedirect(page(`<p>Continue reading <a href="https://paper.example/c">here</a>. ${'Many words of an article. '.repeat(20)}</p>`), base, HTML), '');
  assert.equal(pageRedirect(page('<p><a href="https://paper.example/c">The footbridge reopens</a></p>'), base, HTML), '', 'a link alone is not a redirect');
  // Not HTML, or too large to be a redirect page.
  assert.equal(pageRedirect(page('<meta http-equiv="refresh" content="0;url=https://paper.example/">'), base, 'application/json'), '');
  assert.equal(pageRedirect(page(`<meta http-equiv="refresh" content="0;url=https://paper.example/">${' '.repeat(70_000)}`), base, HTML), '');
});

/** A fake internet for `safeFetch`: every hop goes through its real checks. */
function internet(pages, { addresses = {}, delayMs = 0 } = {}) {
  const asked = [];
  // Like the real transport, connect only to the address the guarded lookup allows.
  const transport = async (url, { signal, lookup }) => {
    await new Promise((resolve, reject) => lookup(url.hostname, {}, (err) => (err ? reject(err) : resolve())));
    asked.push(url.href);
    if (delayMs) await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
    });
    const answer = pages[url.href];
    if (!answer) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    return { status: answer.status ?? 200, headers: answer.headers ?? { 'content-type': HTML }, body: Buffer.from(answer.body ?? '') };
  };
  const resolver = (host, options, done) => done(null, [{ address: addresses[host] || '93.184.216.34', family: 4 }]);
  return { asked, fetch: (url, options = {}) => safeFetch(url, { transport, resolver, ...options }) };
}
const hop = (location, status = 302) => ({ status, headers: { location }, body: '' });
const chain = (n) => Object.fromEntries([...Array.from({ length: n }, (_, i) => [`https://h${i}.example/`, hop(`https://h${i + 1}.example/`)]),
  [`https://h${n}.example/`, { body: '<p>Arrived</p>' }]]);

test('a link a person opens may pass twelve redirects; feeds keep five', async () => {
  assert.equal(MAX_REDIRECTS, 5);
  assert.equal(MAX_OPENED_REDIRECTS, 12);
  const eight = internet(chain(8));
  await assert.rejects(eight.fetch('https://h0.example/'), { code: 'redirects' });
  assert.equal((await eight.fetch('https://h0.example/', { maxRedirects: MAX_OPENED_REDIRECTS })).url, 'https://h8.example/');
  const thirteen = internet(chain(13));
  await assert.rejects(thirteen.fetch('https://h0.example/', { maxRedirects: MAX_OPENED_REDIRECTS }), (err) => err.code === 'redirects' && err.details.reached === 'https://h12.example/');
});

test('every hop of a tracker chain is checked, pages included', async () => {
  const pages = {
    'https://click.example/a': hop('https://t.example/b'),
    'https://t.example/b': { body: '<meta http-equiv="refresh" content="0;url=https://intranet.example/c">' },
    'https://t.example/local': { body: '<meta http-equiv="refresh" content="0;url=https://127.0.0.1:4961/api/session">' },
    'https://t.example/down': { body: '<meta http-equiv="refresh" content="0;url=http://paper.example/insecure">' },
    'http://paper.example/insecure': { body: '<p>Insecure</p>' },
    'https://t.example/slow': hop('https://t.example/slow2'),
    'https://t.example/slow2': hop('https://t.example/slow3'),
    'https://t.example/slow3': { body: '<p>Late</p>' },
  };
  const net = internet(pages, { addresses: { 'intranet.example': '10.0.0.5' } });
  const opened = { maxRedirects: MAX_OPENED_REDIRECTS, followPageRedirects: true };
  // A page that refreshes to a host on a private network, or to this computer, is refused like a redirect would be.
  await assert.rejects(net.fetch('https://click.example/a', opened), (err) => err.code === 'private_address' && err.details.reached === 'https://intranet.example/c');
  await assert.rejects(net.fetch('https://t.example/local', opened), { code: 'private_address' });
  assert.equal(net.asked.includes('https://intranet.example/c'), false, 'never connected');
  // A page never leads from https to http: the page itself is the answer.
  assert.equal((await net.fetch('https://t.example/down', opened)).url, 'https://t.example/down');
  assert.equal(net.asked.includes('http://paper.example/insecure'), false);
  // Secure-only requests stay secure on page hops too.
  assert.equal((await net.fetch('https://t.example/down', { ...opened, httpsOnly: true })).url, 'https://t.example/down');
  await assert.rejects(net.fetch('http://paper.example/insecure', { ...opened, httpsOnly: true }), { code: 'invalid_url' });
  // Pages are followed only when asked for.
  assert.equal((await net.fetch('https://click.example/a')).url, 'https://t.example/b');
  // One deadline covers the whole chain.
  const slow = internet(pages, { delayMs: 60 });
  await assert.rejects(slow.fetch('https://t.example/slow', { ...opened, timeoutMs: 150 }), (err) => err.code === 'timeout' && err.details.reached === 'https://t.example/slow3');
});

const destinations = () => {
  const ctx = { fetchFn: fixtureFetch(), now: Date.now };
  return createDestinations(ctx, (address, signal) => fetchPage(ctx, address, { signal, opened: true }));
};

test('an opened link says the site it led to, and offers its own page when the text cannot be read', async () => {
  const open = destinations();
  const tracked = await open.get(LINKS.tracked);
  assert.equal(tracked.state, 'ready');
  assert.equal(tracked.site, 'The Quay Post', 'the site, not the tracker');
  assert.equal(tracked.url, FINAL.footbridge);
  assert.equal(tracked.website, FINAL.footbridge);
  assert.ok(tracked.blocks.length > 2);
  const substack = await open.get(LINKS.substackArticle);
  assert.deepEqual([substack.state, substack.site, substack.url], ['ready', 'Harbour Notes', FINAL.substack]);
  const paid = await open.get(LINKS.paywall);
  assert.deepEqual([paid.state, paid.site, paid.website], ['paid', 'The Quay Post', '']);
  assert.ok(paid.blocks?.length > 0, 'keeps any fetched teaser text for a subscriber article');
  const script = await open.get(LINKS.scriptOnly);
  assert.deepEqual([script.state, script.site, script.website], ['short', 'Quay Ferries', FINAL.ferry]);
  const blocked = await open.get(LINKS.blocked);
  assert.deepEqual([blocked.state, blocked.frameBlocked, blocked.website, blocked.url], ['short', true, '', FINAL.video]);
  const nowhere = await open.get('https://click.mc.quaypost.example/?qs=gone');
  assert.deepEqual([nowhere.state, nowhere.site, nowhere.website], ['failed', '', '']);
});

test('the page in the pane shows text, the site in a locked-down frame, or one sentence and the way to the browser', () => {
  const entry = (answer, website) => ({ url: LINKS.tracked, answer, website });
  assert.match(renderLinkPage(entry({ state: 'loading' })), /Opening the link/);
  const ready = renderLinkPage(entry({ state: 'ready', site: 'The Quay Post', title: 'The footbridge reopens | The Quay Post', blocks: [{ type: 'p', runs: [{ text: 'Engineers replaced the deck.' }] }] }));
  assert.match(ready, /<h2 class="detail-title" dir="auto">The footbridge reopens<\/h2>/);
  assert.match(ready, /Engineers replaced the deck/);
  const framed = renderLinkPage(entry({ state: 'short', site: 'Quay Ferries', website: FINAL.ferry }, true));
  const frame = /<iframe[^>]*>/.exec(framed)[0];
  assert.match(frame, / sandbox="allow-scripts"/);
  assert.doesNotMatch(frame, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals|allow-downloads/);
  assert.match(frame, / credentialless/);
  assert.match(frame, / referrerpolicy="no-referrer"/);
  assert.match(frame, new RegExp(` src="${FINAL.ferry}"`));
  const paidRendered = renderLinkPage(entry({
    state: 'paid', site: 'The Quay Post', title: 'Fish market prices climb | The Quay Post', url: FINAL.market, website: '',
    blocks: [{ type: 'p', runs: [{ text: 'The auction opened early on Monday.' }] }],
  }));
  assert.doesNotMatch(paidRendered, /<iframe/);
  assert.match(paidRendered, /The auction opened early on Monday\./);
  assert.match(paidRendered, /This article is for subscribers\. Open it in your browser\./);
  const refused = renderLinkPage({ ...entry({ state: 'short', site: 'Quay TV', title: 'The storm | Quay TV', frameBlocked: true, url: FINAL.video }), original: true });
  assert.equal((refused.match(/<p>/g) || []).length, 1, 'one sentence');
  assert.match(refused, new RegExp(LINK_WORDS.frameRefused));
  assert.doesNotMatch(refused, /<iframe/);
  // Only a secure web address is ever framed.
  assert.equal(isFramable('https://paper.example/a'), true);
  for (const address of ['http://paper.example/a', 'javascript:alert(1)', 'data:text/html,x', 'about:blank', '', undefined]) assert.equal(isFramable(address), false, String(address));
  assert.match(publisherFrame('https://paper.example/"onload="x', 'Site'), /src="https:\/\/paper\.example\/&quot;onload=&quot;x"/);
  // The pane exists only beside an open item, keyed by it.
  assert.equal(renderLinkPane({ selectedId: '' }, '<section></section>'), '');
  assert.match(renderLinkPane({ selectedId: 'mail:1', theme: 'paper', look: {} }, '<section></section>'), /data-key="link-pane-mail:1"[\s\S]*class="rd k-article link-page" data-key="link-page" data-kept/);
});

test('the senders once kept in Reading view stay readable in the settings, within limits', async () => {
  let saved = null;
  const prefs = await openPreferences({ read: async () => saved, write: async (value) => { saved = value; } });
  assert.deepEqual(prefs.get().readingViewSenders, []);
  await prefs.set({ readingViewSenders: ['letters@harbour.example'] });
  assert.deepEqual(saved.readingViewSenders, ['letters@harbour.example']);
  for (const bad of [['Not an address'], ['a@b.example', 'a@b.example'], 'letters@harbour.example', [42], Array.from({ length: 501 }, (_, i) => `s${i}@x.example`)]) {
    await assert.rejects(prefs.set({ readingViewSenders: bad }), { code: 'invalid_request' });
  }
  saved = { readingViewSenders: ['Mixed@Case.example', 'junk', 7] };
  assert.deepEqual((await openPreferences({ read: async () => saved, write: async () => {} })).get().readingViewSenders, ['mixed@case.example']);
});

/** A loaded newsletter, as the page has it after `/api/mail/detail`. */
function letterState(index) {
  const mail = NEWSLETTER_MAILS[index];
  const id = `mail:${index}`;
  const html = renderMailHtmlDocument(prepareMailHtml(mail.html), { plainText: '' }).html;
  const detail = { isLoaded: true, html, rich: readHtml(mail.html), text: '' };
  return {
    id, detail,
    state: { items: [{ id, kind: 'mail', author: mail.from, title: mail.subject, mail: { box: 'inbox', category: 'newsletter' } }], server: { mail: { settings: {} } },
      mail: { pictures: {}, details: { [id]: detail }, lists: {}, unfolded: [] }, look: {} },
  };
}

test('HTML mail opens in the sender’s layout, in a frame where no script can run', () => {
  const { id, detail, state } = letterState(0);
  assert.equal(showsSenderHtml(state, id, detail), true);
  const html = renderMessageText(state, id, { ...detail, displayCategory: 'newsletter' });
  const frame = /<iframe[^>]*>/.exec(html)[0];
  assert.match(frame, / sandbox="allow-same-origin"/);
  assert.doesNotMatch(frame, /allow-scripts|allow-top-navigation|allow-popups|allow-forms/);
  // The document inside: a strict policy, no script, no remote address while pictures are off.
  const doc = /srcdoc="([^"]*)"/.exec(frame)[1].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&#39;', "'").replaceAll('&amp;', '&');
  assert.match(doc, /Content-Security-Policy" content="default-src 'none'; img-src data:;[^"]*script-src 'none'/);
  assert.doesNotMatch(doc, /<script|\son\w+\s*=|src="https?:|url\(/i);
});

test('Focus shows the text of a mail without the repeated title, a newsletter’s own buttons and the address after each link', () => {
  const { state } = letterState(0);
  const html = renderMailForFocus(state, { ...state.items[0], title: SUBSTACK_TITLE });
  assert.doesNotMatch(html, /<iframe/);
  assert.doesNotMatch(html, /READ IN APP/i);
  assert.doesNotMatch(html, /Restack|>Like</);
  assert.doesNotMatch(html, /link-host/);
  assert.equal(html.split(SUBSTACK_TITLE).length - 1, 0, 'the page says the title above the text');
  assert.match(html, /<a href="https:\/\/harbournotes\.substack\.example\/redirect\/2\/[^"]+"[^>]*>harbour archive<\/a>/);
  assert.equal(isActionRow('Like 214 Comment 31 Restack Share'), true);
  assert.equal(isActionRow('READ IN APP'), true);
  assert.equal(isActionRow('Share your thoughts on the new bridge'), false);
});
