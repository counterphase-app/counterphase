/**
 * Test 6 (tester's real run): the written Brief had no Feed articles and left out a person waiting for a reply.
 * A real model opened a news sentence with "Separately", which the name check took for an unknown name, and the whole
 * news section was dropped. The Brief also offers Feed stories in the Feed's own order and replies from people first.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collect, readEdition } from '../server/modules/brief/editions.mjs';

const now = Date.UTC(2026, 11, 21, 17);
const fact = (id, section, title, text) => ({ id, entry: { section, kind: section === 'mail' ? 'mail' : 'reading', title, from: 'Guardian Business', text } });

test('a news paragraph that opens a sentence with "Separately" is kept; only a sentence with an unknown name is left out', () => {
  const facts = [
    fact('ev', 'news', "EU and UK agree to suspend tariffs on each other's EV exports", 'The UK and EU suspend Brexit-era 10% tariffs on electric vehicles for two years.'),
    fact('lords', 'news', 'Is this how the Lords ends?', "The prime minister's plan would replace the Lords with an elected senate."),
  ];
  const answer = (text) => JSON.stringify({ sections: [{ section: 'news', text, items: [1, 2], action: 'none', target: 0 }] });
  const kept = readEdition(answer('The UK and EU will suspend 10% tariffs on electric vehicles for two years. Separately, the prime minister plans an elected senate to replace the Lords.'), facts);
  assert.equal(kept.length, 1);
  assert.match(kept[0].text, /^The UK and EU .* Separately, the prime minister/);
  const trimmed = readEdition(answer('The UK and EU will suspend 10% tariffs on electric vehicles. Rishi Moran called it a turning point.'), facts);
  assert.equal(trimmed[0].text, 'The UK and EU will suspend 10% tariffs on electric vehicles.');
  assert.throws(() => readEdition(answer('Rishi Moran called it a turning point.'), facts), /Unsupported/);
});

test("the Brief offers the Feed's Don't miss stories first, and replies from people before other mail", () => {
  const base = (id, extra) => ({ id, status: 'active', title: `Title ${id}`, excerpt: `Some new detail about ${id} that the title lacks.`, sourceLabel: 'Source', publishedAt: now - 3600_000, sortState: 'model', ...extra });
  const feed = [
    ...Array.from({ length: 6 }, (_, i) => base(`pick${i}`, { kind: 'reading', publishedAt: now - i * 1000, feedPlace: { place: 'pick', rank: 10 + i } })),
    base('lead', { kind: 'reading', publishedAt: now - 9 * 3600_000, feedPlace: { place: 'lead', rank: 0 } }),
  ];
  const mail = [
    ...Array.from({ length: 5 }, (_, i) => base(`ask${i}`, { kind: 'mail', publishedAt: now - i * 1000, mail: { group: 'reply', lane: 'matters', line: `Asks ${i} something.` } })),
    base('priya', { kind: 'mail', publishedAt: now - 18 * 3600_000, mail: { group: 'reply', lane: 'matters', answersYou: true, line: 'Priya needs your worktop choice by Friday.' } }),
  ];
  const view = [...feed, ...mail];
  const door = { getItem: (id) => view.find((item) => item.id === id) };
  const facts = collect(view, door, now, [], {});
  const ids = facts.map(({ id }) => id);
  assert.ok(ids.includes('lead'), 'the Don’t miss story is offered although it is older than the picks');
  assert.equal(facts.filter(({ entry }) => entry.section === 'news')[0].id, 'lead');
  assert.ok(ids.includes('priya'), 'the person answering is offered although five newer mails ask something');
});

test('a live blog author list is not shown as the source; the source name is used', async () => {
  const { personName } = await import('../server/modules/brief/editions.mjs');
  assert.equal(personName('Lucy Campbell (now); Léonie Chao-Fong, Kirsty McEwen and Tom Ambrose (earlier)'), '');
  assert.equal(personName('Andrew Sparrow'), 'Andrew Sparrow');
});
