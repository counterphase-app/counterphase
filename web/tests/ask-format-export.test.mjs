/** How an answer looks and what a file of it holds: marks but no HTML, links and pictures of the items alone, and nothing of a mail that should stay. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LEFT_OUT, linksOf, readAnswer, withoutHalf } from '../server/modules/ask/answer.mjs';
import { conversationFile, fileOf, renderText } from '../src/places/ask/answer.js';
import { conversationsMenu } from '../src/places/ask/actions.js';
import { documentFileName, markdownOf, plainOf } from '../src/shared/noteDocument.js';
import { renderRich, withoutMarks } from '../src/shared/richText.js';
import { ARTICLES, refOf, startAsk } from './ask-helpers.mjs';

const at = new Date(2026, 11, 22, 12).getTime();
const article = { id: 'a', kind: 'reading', title: 'Seeds [on] loan', sourceUrl: 'https://gazette.example/seeds', sourceLabel: 'Oldwick Gazette', author: 'Ines Pell', body: 'More at https://seeds.example/list and nowhere else.', publishedAt: at };
const mail = { id: 'm', kind: 'mail', title: 'Your parcel', sourceUrl: 'https://mail.example/open?u=1', sourceLabel: 'Home', author: 'Shop', body: 'Track it: https://shop.example/t/99' };
const items = { i1: article, i2: mail };
const pictures = new Map([
  ['i1', { picture: 'a', words: '', address: 'https://gazette.example/lead.jpg' }],
  ['i1:2', { picture: 'a', part: 0, words: 'The seed <shelf>', address: 'https://gazette.example/shelf.jpg' }],
  ['i1:3', { picture: 'a', part: 1, words: 'Three' }], ['i1:4', { picture: 'a', part: 2, words: 'Four' }],
  ['i2', { picture: 'm', part: 'https://shop.example/pixel.png?u=1', words: 'A parcel', isMail: true }],
]);
const read = (answer) => readAnswer(answer, { find: (ref) => items[ref] || null, links: linksOf([article, mail]), pictures });
const state = { isServerMode: true, items: [article, mail], server: { knowledge: { folder: 'Notes' } }, mail: { pictures: {} } };
const html = (answer, more = {}) => renderText(read(answer), { ...state, ...more });

test('headings, bold, italic, lists and quotations are drawn, and everything else stays text', () => {
  assert.equal(html('# One\nIt is **very *good*** and _fine_.\n\n## Two\n### Three\n- a\n- b\n\n2. c\n\n> “Said.”\n> Twice.'),
    '<h4>One</h4><p>It is <strong>very <em>good</em></strong> and <em>fine</em>.</p><h4>Two</h4><h5>Three</h5><ul><li>a</li><li>b</li></ul><ol start="2"><li>c</li></ol><blockquote>“Said.”<br>Twice.</blockquote>');
  assert.equal(html('2 * 3 * 4 and snake_case_name'), '<p>2 * 3 * 4 and snake_case_name</p>');
  assert.equal(html('| a | b |\n|---|---|'), '<p>| a | b |<br>|---|---|</p>');
  const hostile = html('<script>alert(1)</script> <img src=x onerror=alert(1)> <iframe src="https://evil.example/x"></iframe>');
  assert.doesNotMatch(hostile, /<(?:script|img|iframe)/);
  assert.match(hostile, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html('\uE0000\uE001 \uE0030\uE004 [[i1]]'), /\uE000|undefined/);
  assert.equal(renderRich([{ text: '**a <b>**' }]), '<p><strong>a &lt;b&gt;</strong></p>');
  assert.equal(withoutHalf('It is **very'), 'It is very');
});

test('a link needs an address that an item has, whatever its words or marks are', () => {
  for (const invented of ['https://evil.example/x', '**https://evil.example/x**', '[the source](https://evil.example/x)', '**[the source](https://evil.example/x)**', 'https://evil.ex**ample/x**y', 'evil.exam**ple/secret', 'https://gazette.example/seeds?d=secret', '[the source](javascript:alert(1))']) {
    const drawn = html(invented);
    assert.doesNotMatch(drawn, /<a |href/, invented);
    assert.doesNotMatch(drawn, /secret|evil\.example/, invented);
  }
  assert.ok(read('[the source](https://evil.example/x)')[0].text.includes(LEFT_OUT));
  const own = html('Read [the **whole** piece](https://gazette.example/seeds).');
  assert.match(own, /<a class="ask-link" href="https:\/\/gazette\.example\/seeds"[^>]*>the whole piece<\/a> <span[^>]*>gazette\.example<\/span>/);
  // Out of the text of an item, and out of a mail, the whole address is there to read.
  assert.match(html('[here](https://seeds.example/list)'), />https:\/\/seeds\.example\/list<\/a>/);
  assert.match(html('[your bank](https://shop.example/t/99)'), />https:\/\/shop\.example\/t\/99<\/a> <span[^>]*>link from a mail/);
  assert.match(html('**https://gazette.example/seeds**'), /<strong><a class="ask-link" href="https:\/\/gazette\.example\/seeds"/);
});

test('a picture is one of the item, at most three, and never an address of the model', () => {
  const drawn = html('Look:\n[[picture:i1]]\n[[picture:i1:2]]\n[[picture:i1:2]]\n[[picture:i1:3]]\n[[picture:i1:4]]');
  assert.equal(drawn.match(/data-picture="a"/g).length, 3);
  assert.match(drawn, /data-part="0"[^>]*data-alt="The seed &lt;shelf&gt;"/);
  assert.match(drawn, /<figcaption dir="auto">The seed &lt;shelf&gt;<\/figcaption>/);
  assert.doesNotMatch(drawn, /lead\.jpg|shelf\.jpg/, 'the page asks this server and never the site');
  for (const invented of ['![x](https://evil.example/p.png)', '[[picture:https://evil.example/p.png]]', '[[picture:i9]]', '[[picture:i1:7]]']) assert.doesNotMatch(html(invented), /<img|data-picture|evil\.example\/p/, invented);
  assert.doesNotMatch(html('[[picture:i1]]', { items: [{ ...article, private: true }] }), /data-picture/);
  assert.match(html('[[picture:i2]]'), /Show the pictures in the mail/);
  assert.doesNotMatch(html('[[picture:i2]]'), /<img|shop\.example/);
  const allowed = { mail: { pictures: { m: { found: { 'https://shop.example/pixel.png?u=1': 'data:image/png;base64,AA' } } } } };
  assert.match(html('[[picture:i2]]', allowed), /<img src="data:image\/png;base64,AA" alt="A parcel">/);
});

test('the agent hears of the pictures of what is open, and of nothing else', async (t) => {
  const told = {};
  const articles = ARTICLES.map((one, n) => (n < 2 ? { ...one, more: `<enclosure url="https://museums.example/p${n}.jpg" type="image/jpeg" length="9"/>` } : one));
  const app = await startAsk(t, { articles, async script({ prompt, use }) {
    const open = refOf(prompt, 'Why small museums');
    told.open = await use('read_item', { id: open });
    told.other = await use('read_item', { id: refOf(prompt, 'A quieter') });
    return `**Growth**\n[[picture:${open}]]\n![x](https://evil.example/p.png)`;
  } });
  const museums = await app.idOf('Why small museums');
  const { turn } = await app.ask('Summarise this', { screen: await app.screen('Feed', { open: museums }) });
  assert.match(told.open, /Pictures you can show[^\n]*\[\[picture:i\d+\]\]/);
  assert.doesNotMatch(told.open, /p0\.jpg/);
  assert.doesNotMatch(told.other, /\[\[picture:/);
  assert.deepEqual(turn.parts.filter((part) => 'picture' in part).map(({ picture, part }) => [picture, part]), [[museums, undefined]]);
  assert.doesNotMatch(JSON.stringify(turn.parts), /evil\.example/);
});

test('of an open mail the agent hears which pictures it has, never their addresses, and none are loaded for it', async (t) => {
  let told = '';
  const app = await startAsk(t, { async script({ prompt, use }) {
    const open = refOf(prompt, 'On mending things');
    told = await use('read_item', { id: open });
    return `[[picture:${open}]]`;
  } });
  const open = (await app.items()).find(({ title, kind }) => kind === 'mail' && title.startsWith('On mending things'));
  const { turn } = await app.ask('Summarise this', { screen: await app.screen('Mail', { open: open.id }) });
  assert.match(told, /A chair with three legs/);
  assert.match(told, /Pictures you can show[^\n]*\[\[picture:i\d+\]\]/);
  assert.doesNotMatch(told, /chair\.png/);
  assert.deepEqual(turn.parts.map(({ picture, isMail, words }) => ({ picture, isMail, words })), [{ picture: open.id, isMail: true, words: 'A chair' }]);
  assert.ok(!app.internet.requests.some(({ url }) => url.includes('chair.png')));
});

test('a file has the text, what it is about and its public link, and no address of a mail', () => {
  const turn = { id: 't', text: 'What is this?', state: 'done', parts: read('## Loan\nSee [[i1]] and **note** <b>.\n[[picture:i1:2]]'), sources: [{ id: 'a', title: article.title }], cards: [], receipts: [] };
  const file = fileOf(turn, state, at);
  assert.equal(file.content, ['---', 'title: "Seeds [on] loan"', 'source: "Oldwick Gazette"', 'author: "Ines Pell"', 'link: "https://gazette.example/seeds"', 'published: 2026-12-22', 'date: 2026-12-22', 'made_with: "Counterphase"', '---', '',
    '# Seeds [on] loan', '', '## Loan', 'See [Seeds \\[on\\] loan](<https://gazette.example/seeds>) and **note** \\<b>.', '[Picture: The seed <shelf>](<https://gazette.example/shelf.jpg>)', ''].join('\n'));
  assert.match(file.text, /^Seeds \[on\] loan\nOldwick Gazette, Ines Pell, 2026-12-22\nhttps:\/\/gazette\.example\/seeds\nMade with Counterphase, 2026-12-22\n\nLoan\nSee Seeds \[on\] loan and note <b>\./);
  assert.equal(documentFileName(file.title, at, 'txt'), 'Seeds on loan 2026-12-22.txt');
  const ofMail = fileOf({ ...turn, parts: read('About [[i2]]:\n[[picture:i2]]\nIt left.'), sources: [{ id: 'm', title: mail.title }] }, state, at);
  assert.doesNotMatch(ofMail.content + ofMail.text, /shop\.example|mail\.example/);
  assert.match(ofMail.content, /title: "Your parcel"/);
  assert.equal(markdownOf([{ link: 'https://gazette.example/seeds', words: 'here' }]), '[here](<https://gazette.example/seeds>)');
  assert.equal(plainOf([{ text: '# A\n* **b** _c_' }]), 'A\n- b c');
  assert.equal(withoutMarks('2 * 3 * 4 < 5'), '2 * 3 * 4 < 5');
});

test('a whole conversation is one file, from the menu of the conversation', () => {
  const turn = (id, text, answer) => ({ id, text, state: 'done', parts: read(answer), sources: [], cards: [], receipts: [] });
  const ask = { id: 'c', list: [{ id: 'c', title: 'About seeds' }], conversation: { id: 'c', turns: [turn('1', 'What is it?', '# Loan\nSeeds.'), turn('2', 'And <then>?', 'In autumn.')] } };
  const file = conversationFile({ ...state, ask }, at);
  assert.equal(file.fileName, 'About seeds 2026-12-22.md');
  assert.match(file.content, /title: "About seeds"[\s\S]*\n## What is it\?\n\n### Loan\nSeeds\.\n\n## And \\<then>\?\n\nIn autumn\.\n$/);
  const labels = (one) => conversationsMenu({ store: {}, state: { ...state, ask: one } }).entries.map((entry) => entry?.label);
  assert.ok(labels(ask).includes('Export conversation…'));
  assert.ok(!labels({ list: [], id: '', conversation: null }).includes('Export conversation…'));
});
