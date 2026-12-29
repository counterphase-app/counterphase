/**
 * Test 6 (CTO's real run of 12eae0c9): the Brief's News paragraph ended with author strings after the last sentence:
 * "…received £110m in taxpayer-funded property loans. [icon] Lucy Campbell (now); Léonie Chao-Fong, Kirsty McEwen and
 * Tom Ambrose (earlier) · [icon] Josh Halliday North of England editor". Built from that shape.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { personName } from '../src/shared/showName.js';
import { editionText } from '../src/places/brief/views.js';
import { readEdition } from '../server/modules/brief/editions.mjs';

const LIVE = 'Lucy Campbell (now); Léonie Chao-Fong, Kirsty McEwen and Tom Ambrose (earlier)';
const liveBlog = { id: 'live', kind: 'reading', author: LIVE, sourceLabel: 'Guardian US', title: 'UK politics live: developer received £110m in taxpayer-funded property loans', excerpt: 'The developer received £110m in taxpayer-funded property loans, figures show.' };
const north = { id: 'north', kind: 'reading', author: 'Josh Halliday North of England editor', sourceLabel: 'The Guardian', title: 'Northern rail upgrade delayed again', excerpt: 'The Transpennine upgrade will open two years late.' };
const sources = new Map([[liveBlog.id, liveBlog], [north.id, north]]);

test('a live blog author list and a name with a job title are not names', () => {
  assert.equal(personName(LIVE), '');
  assert.equal(personName('Josh Halliday North of England editor'), '');
  assert.equal(personName('Andrew Sparrow'), 'Andrew Sparrow');
});

test('a cited source goes after the sentence about it, named by its source; a citation no sentence is about is not printed', () => {
  const row = { section: 'news', ids: ['live', 'north'], text: 'A developer received £110m in taxpayer-funded property loans. Ministers will publish the figures in spring.' };
  const html = editionText(row, sources, false, true);
  assert.doesNotMatch(html, /Lucy Campbell|Chao-Fong|Halliday|editor/);
  assert.match(html, /property loans\. <a [^>]*data-id="live"[^>]*>.* Guardian US<\/a> Ministers/);
  assert.doesNotMatch(html, /data-id="north"/, 'no sentence is about the rail story');
  assert.match(html, /spring\.$/, 'nothing after the last sentence');
});

test('a sentence the check drops takes its source with it', () => {
  const facts = [
    { id: 'live', entry: { section: 'news', title: liveBlog.title, from: 'Guardian US', text: liveBlog.excerpt } },
    { id: 'north', entry: { section: 'news', title: north.title, from: 'The Guardian', text: north.excerpt } },
  ];
  const answer = JSON.stringify({ sections: [{ section: 'news', items: [1, 2], action: 'none', target: 0,
    text: 'A developer received £110m in taxpayer-funded property loans. Grayling Moss says the Transpennine upgrade will open late.' }] });
  const [paragraph] = readEdition(answer, facts);
  assert.equal(paragraph.text, 'A developer received £110m in taxpayer-funded property loans.');
  assert.deepEqual(paragraph.ids, ['live']);
});

test('a mail sender keeps its name, address and all (Greenway Dental <desk@…> is not a byline)', async () => {
  const { creatorName } = await import('../src/shared/showName.js');
  assert.equal(creatorName({ kind: 'mail', mail: {}, author: 'Greenway Dental <desk@greenway.example>' }), 'Greenway Dental <desk@greenway.example>');
  assert.equal(creatorName({ kind: 'reading', author: 'Josh Halliday North of England editor', sourceLabel: 'The Guardian' }), '');
});
