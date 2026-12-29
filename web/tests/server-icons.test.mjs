/** The small picture of a site comes through the server, once, and never for something private. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { iconsIn, isSectionName, openIcons, siteNameIn, siteOf, SITES_DIR } from '../server/modules/reading/icons.mjs';
import { NO_BROWSER } from './browser.mjs';
import { FEED, openPaper, openPaperPages, png } from './server-reading-helpers.mjs';

const HOME = 'https://paper.example/';
const ICON = 'https://paper.example/touch.png';
const pages = {
  [HOME]: { headers: { 'content-type': 'text/html' }, body: '<head><link rel="icon" href="/small.svg"><link rel="apple-touch-icon" sizes="180x180" href="/touch.png"></head>' },
  [ICON]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png(64, 64) }),
};

test('a feed has the picture of its own site, also when it links to others', () => {
  assert.equal(siteOf({ url: 'https://www.paper.example/a', feedUrl: 'https://feeds.paper.example/all' }), 'https://www.paper.example');
  assert.equal(siteOf({ url: 'https://elsewhere.example/a', feedUrl: 'https://news.links.example/rss' }), 'https://news.links.example');
  assert.equal(siteOf({ url: 'https://elsewhere.example/a', feedUrl: 'https://feeds.links.example/rss' }), 'https://links.example');
  assert.equal(siteOf({ url: 'https://blog.example/a', feedUrl: 'https://feeds.feedburner.com/blog' }), 'https://blog.example');
  assert.equal(siteOf({ url: 'javascript:alert(1)' }), null);
});

test('a page can name pictures, and only those that can be shown count', () => {
  const html = `<link rel="icon" sizes="32x32" href="/32.png"><link href='/512.png' sizes=512x512 rel='icon'><link rel="shortcut icon" href="/favicon.ico"><link rel="apple-touch-icon" href="touch.png?a=1&amp;b=2"><link rel="icon" href="javascript:alert(1)"><link rel="stylesheet" href="/a.css">`;
  assert.deepEqual(iconsIn(html, 'https://paper.example/home/'), ['https://paper.example/home/touch.png?a=1&b=2', 'https://paper.example/favicon.ico', 'https://paper.example/512.png']);
});

test('a title that only names a part of a site is not a name, and the site says its own', () => {
  for (const title of ['International Homepage', 'Latest news', 'Home', 'RSS feed', 'World News', '']) assert.ok(isSectionName(title), title);
  for (const title of ['The Invented Paper', 'Science', 'The World', 'Harbour Notes', 'Europe']) assert.ok(!isSectionName(title), title);
  assert.equal(siteNameIn('<meta property="og:site_name" content="The Harbour &amp; Tide"><title>News | Other</title>', 'paper.example'), 'The Harbour & Tide');
  assert.equal(siteNameIn('<title>International Homepage | The Invented Paper</title>', 'www.paper.example'), 'The Invented Paper');
  assert.equal(siteNameIn('<title>Paper Daily - everything that happens at the harbour, every single day</title>', 'paper.example'), 'Paper Daily');
  assert.equal(siteNameIn('<title>Just a moment...</title>', 'paper.example'), '');
});

/** A small .ico with one entry. */
const ico = () => {
  const bytes = Buffer.alloc(22 + 40);
  bytes.writeUInt16LE(1, 2);
  bytes.writeUInt16LE(1, 4);
  bytes.writeUInt32LE(40, 14);
  bytes.writeUInt32LE(22, 18);
  return bytes;
};

async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-icons-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a site is asked once, and after a week again when it had nothing', async (t) => {
  let now = 1;
  const asked = [];
  const icons = await openIcons({ dataDir: await folder(t), now: () => now, fetchFn: async (url) => { asked.push(url); return { status: 404, url, headers: {}, body: Buffer.alloc(0) }; } });
  for (let i = 0; i < 3; i += 1) assert.equal(await icons.get({ url: `${HOME}${i}` }), null);
  assert.deepEqual(asked, [HOME, `${HOME}favicon.ico`]);
  now += 6 * 86_400_000;
  await icons.get({ url: HOME });
  assert.equal(asked.length, 2);
  now += 2 * 86_400_000;
  await icons.get({ url: HOME });
  assert.equal(asked.length, 4);
});

test('name and picture are one record, kept on disk for 30 days, and go with the source', async (t) => {
  const dataDir = await folder(t);
  let now = 1;
  const asked = [];
  const fetchFn = async (url) => {
    asked.push(url);
    const body = url === HOME ? Buffer.from('<meta property="og:site_name" content="The Invented Paper">') : url === `${HOME}favicon.ico` ? ico() : null;
    return { status: body ? 200 : 404, url, headers: {}, body: body || Buffer.alloc(0) };
  };
  const first = await openIcons({ dataDir, now: () => now, fetchFn });
  const item = { url: `${HOME}a`, feedUrl: `${HOME}feed` };
  assert.match(await first.get(item), /^data:image\/x-icon;base64,/);
  now += 29 * 86_400_000;
  const again = await openIcons({ dataDir, now: () => now, fetchFn });
  assert.equal(again.nameOf('https://paper.example'), 'The Invented Paper');
  assert.match(await again.get(item), /^data:image\/x-icon/);
  assert.equal(asked.length, 2, 'nothing more is asked');
  assert.ok(await again.size() > 0);
  await again.prune((source) => source !== item.feedUrl);
  assert.equal(again.nameOf('https://paper.example'), '');
  assert.deepEqual(await fs.readdir(path.join(dataDir, SITES_DIR)), ['sites.json']);
  await again.get(item);
  await again.clear();
  assert.deepEqual(await fs.readdir(path.join(dataDir, SITES_DIR)), []);
});

test('offline is not written down, and a consent page on another address gives no name', async (t) => {
  const dataDir = await folder(t);
  let now = 1;
  let isOffline = true;
  const icons = await openIcons({ dataDir, now: () => now, fetchFn: async (url) => {
    if (isOffline) throw Object.assign(new Error('offline'), { code: 'unreachable' });
    return { status: 200, url: 'https://consent.elsewhere.example/', headers: {}, body: Buffer.from('<title>Elsewhere Consent</title>') };
  } });
  await icons.get({ url: HOME });
  assert.deepEqual(await fs.readdir(path.join(dataDir, SITES_DIR)), []);
  isOffline = false;
  now += 2 * 3600_000;
  await icons.get({ url: HOME });
  assert.equal(icons.nameOf('https://paper.example'), '');
});

test('a feed titled after a section is called by the site, with matching initials, and its star moves with it', async (t) => {
  const feeds = [{ url: 'https://paper.example/feed', title: 'International Homepage' }];
  const { person, idOf } = await openPaper(t, {
    feeds, pages: { ...pages, [HOME]: { headers: { 'content-type': 'text/html' }, body: '<head><meta property="og:site_name" content="The Invented Paper"><link rel="apple-touch-icon" href="/touch.png"></head>' } },
  });
  const id = await idOf('About boat');
  const item = async () => (await person('/api/items')).body.items.find((one) => one.id === id);
  assert.deepEqual([(await item()).sourceLabel, (await item()).avatarInitials], ['paper.example', 'PA'], 'until the site is asked: its address');
  await person('/api/sources/favourites', { name: 'International Homepage', on: true });
  assert.match((await person(`/api/reading/picture?id=${id}&size=icon`)).body.picture, /^data:image\/png/);
  assert.deepEqual([(await item()).sourceLabel, (await item()).avatarInitials, (await item()).configuredFeedTitle], ['The Invented Paper', 'TI', 'International Homepage']);
  // The star is written down just after the answer.
  const stars = async () => (await person('/api/sources/favourites')).body.favourites;
  for (let tries = 0; tries < 100 && (await stars())[0] !== 'The Invented Paper'; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await stars(), ['The Invented Paper']);
});

test('the person gets it, an agent does not, and a private item asks nothing', async (t) => {
  const { person, agent, idOf, asked } = await openPaper(t, { pages });
  const id = await idOf('About boat');
  const address = `/api/reading/picture?id=${id}&size=icon`;
  assert.equal((await agent(address)).status, 403);
  await person('/api/choices/private', { id, private: true });
  assert.equal((await person(address)).body.picture, null);
  assert.equal(asked(HOME), 0);
  await person('/api/choices/private', { id, private: false });
  // A whole source kept private: nothing is asked of its site either.
  await person('/api/choices/private', { id, private: true, alwaysFor: 'sender' });
  const other = (await person('/api/items')).body.items.find((item) => item.id !== id)?.id || id;
  assert.equal((await person(`/api/reading/picture?id=${other}&size=icon`)).body.picture, null);
  assert.equal(asked(HOME), 0);
  await person('/api/choices/private', { rule: `sender:${FEED.url}`, private: false });
  await person('/api/choices/private', { id, private: false });
  assert.match((await person(address)).body.picture, /^data:image\/png;base64,/);
  await person(address);
  assert.equal(asked(ICON), 1);
  const gone = await person('/api/reading/picture?id=no-such-item&size=icon');
  assert.equal(gone.status, 200, 'an item that went is quietly no icon');
  assert.equal(gone.body.picture, null);
});

test('the Brief shows the site’s picture', { skip: NO_BROWSER }, async (t) => {
  const { page } = await openPaperPages(t, { pages });
  const tab = await page('/');
  await tab.until(() => document.querySelector('.avatar.is-shown img'));
  if (process.env.SHOTS) await tab.picture(`${process.env.SHOTS}/brief-icon.png`);
  assert.deepEqual(tab.problems.filter((problem) => !problem.includes('/api/ai/')), []);
});
