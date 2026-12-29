import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import { renderArticleText, renderBlocks } from '../src/reader/article.js';
import { renderMessageText } from '../src/places/mail/message.js';
import { prepareMailHtml, renderMailHtmlDocument } from '../server/modules/mail/html-document.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const longUrl = 'https://dispatch.example/edition/' + 'breakwater'.repeat(12);
const item = { id: 'article', kind: 'reading', sourceUrl: longUrl };
const run = (text) => [{ text }];
const blocks = [
  { type: 'p', runs: run('The harbour stays open during the work. Crews will repair the eastern wall in three stages, starting with the steps by the ferry landing.') },
  { type: 'picture', n: 0, alt: 'Light across the breakwater', caption: 'The eastern wall at low tide.' },
  { type: 'h2', runs: run('What changes on Monday') },
  { type: 'list', isOrdered: true, items: [run('Use the west entrance before noon.'), run('Check the board beside the ticket office.')] },
  { type: 'quote', parts: [run('We will keep the footpath open whenever the tide allows.')] },
  { type: 'code', text: 'harbour schedule --gate eastern-wall --format compact --include-maintenance-windows --timezone local' },
  { type: 'p', runs: [{ text: longUrl, link: longUrl }] },
];
const article = { state: 'ready', blocks };
const older = 'I can confirm the first ferry runs at eight.';
const state = {
  selectedItem: { id: 'mail', publishedAt: 2 },
  mail: { pictures: {}, details: {
    mail: { conversation: [{ id: 'old', at: 1 }] },
    old: { isLoaded: true, text: older },
  } },
};
const text = `Robin, the first interview runs eleven minutes. Can we move the second one to the afternoon?\r\n \r\nThe latest running order is here:\r\n${longUrl}?a=1&b=2.\r\n\r\nTomas\r\n\r\nOn Monday, Robin wrote:\r\n> ${older}`;
const rich = [
  { t: 'h', c: ['Spring ferry timetable'] },
  { t: 'p', c: ['The first crossing now leaves at eight. Tickets for the morning boat are available at the kiosk.'] },
  { t: 'p', c: [{ t: 'img', src: 'https://dispatch.example/boat.png', alt: 'Ferry beside the landing' }] },
  { t: 'table', c: [[['Landing'], ['First departure'], ['Service notes']], [['East Quay'], ['08:00'], [{ t: 'a', href: longUrl, c: [longUrl] }]]] },
  { t: 'ul', c: [[{ t: 'p', c: ['Arrive ten minutes early.'] }], [{ t: 'p', c: ['Bicycles travel on the lower deck.'] }]] },
  { t: 'pre', c: ['route: east-quay\nboarding: 07:50'] },
  { t: 'p', c: [{ t: 'a', href: 'https://dispatch.example/timetable', isButton: true, c: ['View the full timetable'] }] },
];
const newsletter = renderMailHtmlDocument(prepareMailHtml(`
  <table width="600" style="width:600px;background:#f6efe1;color:#29251c"><tr><td style="padding:24px">
  <h1>Harbour Dispatch</h1><p>A monthly letter from the east quay.</p>
  <img src="https://dispatch.example/newsletter.jpg" width="560" height="180" alt="The ferry landing at dusk">
  <h2>Work on the eastern wall</h2><p>The ferry will keep running during repairs. Check the departure board each morning.</p>
  <a href="https://dispatch.example/timetable">Read the new timetable</a></td></tr></table>`)).html;

test('extracted figures retain their caption and original block index alongside feed artwork', () => {
  const html = renderBlocks(article, item, true);
  assert.match(html, /<figure data-block="1">.*data-part="0".*The eastern wall at low tide/);
  assert.match(html, /<h2 data-block="2"/);
});

test('plain mail linkifies source text, preserves repeated history and handles missing bodies', () => {
  const html = renderMessageText(state, 'mail', { text });
  assert.ok(html.includes(`href="${longUrl}?a=1&amp;b=2"`));
  assert.match(html, /<details class="mail-quote"><summary>Quoted history/);
  assert.match(html, /<\/a>\.<\/p>/);
  assert.match(renderMessageText(state, 'mail', {}), /No message text/);
  assert.doesNotMatch(renderMessageText(state, 'mail', { text: '<img src=x>' }), /<img/);
  assert.doesNotMatch(renderMessageText(state, 'mail', { text: 'https://user:pw@dispatch.example/' }), /<a /);
});

test('structured mail exposes a scrollable table and keeps remote pictures blocked', () => {
  const updated = { ...state, mail: { ...state.mail, pictures: { mail: { found: {
    'https://dispatch.example/boat.png': 'https://dispatch.example/boat.png',
  } } } } };
  const html = renderMessageText(updated, 'mail', { rich });
  assert.match(html, /role="region" aria-label="Message table" tabindex="0"/);
  assert.match(html, /Ferry beside the landing/);
  assert.doesNotMatch(html, /<img/);
});

const shots = process.env.CP_READER_RENDERING_SHOTS;
test('reading layouts contain realistic content at desktop and phone widths', { skip: NO_BROWSER }, async (t) => {
  const web = new URL('../', import.meta.url);
  const stylesheet = await fs.readFile(new URL('styles.css', web), 'utf8');
  const css = (await Promise.all([...stylesheet.matchAll(/@import '(.+?)';/g)].map(([, file]) =>
    fs.readFile(new URL(file, web), 'utf8')))).join('\n');
  if (shots) await fs.mkdir(shots, { recursive: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-rendering-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const fixture = path.join(directory, 'fixture.html');
  const browser = await openBrowser({ flags: ['--allow-file-access-from-files', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  const picture = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 300"><rect width="760" height="300" fill="#143939"/><circle cx="560" cy="90" r="46" fill="#efbc72"/><path fill="#4d7975" d="M0 150h760v150H0z"/><path fill="#22312e" d="M0 210l310-70 90 14L0 280z"/></svg>');
  const examples = [
    ['article', 'The eastern wall', renderArticleText({ articles: { article } }, item), 'kind-reading'],
    ['personal', 'Running order', renderMessageText(state, 'mail', { text }), 'kind-mail'],
    ['rich', 'Changes at East Quay', renderMessageText(state, 'mail', { rich }), 'kind-mail'],
    ['newsletter', 'Harbour Dispatch', renderMessageText(state, 'mail', { html: newsletter }), 'kind-mail'],
  ];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page('about:blank', { width, height, isPhone: width === 390 });
    for (const [theme, size] of [['paper', ''], ['black', ''], ['paper', 'size-6'], ['black', 'size-6']]) {
      for (const [name, title, body, kind] of examples) {
        const markup = `<!doctype html><html data-theme="${theme}"><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>${css} body{margin:0}.fixture{min-height:100vh}</style>
        <body data-mobile-detail="open"><main class="detail-col fixture ${kind}"><div class="reader-in width-normal ${size}"><h1 class="detail-title">${title}</h1>
        <div class="detail-body">${body}</div></div></main>
        <script type="module">
          import { loadPictures } from '${new URL('src/reader/pictures.js', web)}';
          import { syncMailFrames } from '${new URL('src/places/mail/frame.js', web)}';
          loadPictures(document.body, async () => ({ picture: ${JSON.stringify(picture)} }));
          syncMailFrames(document.body, { theme: ${JSON.stringify(theme)}, mail: {} });
          document.body.dataset.ready = 'true';
        </script></html>`;
        await fs.writeFile(fixture, markup);
        await page.goTo(`${pathToFileURL(fixture)}?${width}-${theme}-${size}-${name}`);
        await page.until(() => document.body.dataset.ready === 'true');
        if (name === 'article') await page.until(() => document.querySelector('.article-picture.is-shown'));
        if (name === 'newsletter') {
          await page.until(() => document.querySelector('iframe')?.getBoundingClientRect().height > 240);
          assert.equal(await page.run(() => document.querySelector('iframe').contentDocument.querySelectorAll('img').length), 0);
        }
        if (shots) await page.picture(path.join(shots, `${width}-${theme}-${size || 'default'}-${name}.png`));
        assert.equal(await page.run(() => document.documentElement.scrollWidth), width, `${name} at ${width}px, ${theme}, ${size || 'default size'}`);
        if (name !== 'newsletter') {
          assert.equal(await page.run(() => getComputedStyle(document.querySelector('.prose')).fontSize), size ? '28px' : '17px');
        }
      }
    }
    await page.close();
  }
});
