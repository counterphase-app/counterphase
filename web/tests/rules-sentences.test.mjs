import test from 'node:test';
import assert from 'node:assert/strict';

import { parseSentence } from '../server/modules/rules/parse.mjs';
import { describeRule, describeWhat, fits, fitsAll } from '../src/shared/moreLess/match.js';
import { findReasons } from '../src/shared/moreLess/reasons.js';

const names = { sources: [{ value: 'https://harbour.example/feed', label: 'Harbour Lab' }], creators: ['Mia Tan', 'Sam Reed'], senders: ['Amazon', 'amazon.example', 'amazon'] };
const item = { id: 'v1', kind: 'video', title: 'Knots with Mia', author: 'Mia Tan', sourceLabel: 'Harbour Lab', sources: ['https://harbour.example/feed'], chips: [{ label: 'Boats' }] };
const read = (text, open = item) => parseSentence(text, { names, item: open });

test('the sentences of the plan become what, less or never, and the exception', () => {
  assert.deepEqual(read('Show me less of this channel unless it’s this presenter.'), {
    effect: 'less', what: [{ by: 'source', value: 'https://harbour.example/feed', label: 'Harbour Lab' }], unless: { text: 'Mia Tan', facts: [{ by: 'creator', value: 'Mia Tan' }] },
  });
  assert.deepEqual(read("Don't show me email from Amazon unless it's an order update."), { effect: 'never', what: [{ by: 'format', value: 'mail' }, { by: 'sender', value: 'Amazon' }], unless: { text: 'order update' } });
});

test('other ways to say it', () => {
  const said = {
    'less of Harbour Lab': 'Less of Harbour Lab',
    'Never show me videos from harbour lab': 'Never videos from Harbour Lab',
    'Fewer articles about politics': 'Less of articles about politics',
    'less about football': 'Less of football',
    'Show me less clickbait': 'Less of clickbait',
    'hide videos longer than 40 minutes': 'Never videos over 40 minutes',
    'Show me less long podcasts': 'Less of episodes over 59 minutes',
    'Please don’t show me posts by Sam Reed': 'Never posts with Sam Reed',
    'No more emails about webinars': 'Never email with “webinars” in the subject',
    'Show me less videos where people shout': 'Less of videos where people shout',
    'More about boats': 'More of boats',
    'never show me mail from offers@shop.example': 'Never email from offers@shop.example',
  };
  for (const [text, label] of Object.entries(said)) {
    const rule = /** @type {any} */ (read(text));
    assert.equal(rule.problem, undefined, text);
    assert.equal(describeRule(rule), label, text);
  }
  const exceptions = {
    'less of Harbour Lab unless it is longer than 1 hour': [{ by: 'longer', value: 60 }],
    'less of Harbour Lab except articles': [{ by: 'format', value: 'reading' }],
    'never email from Amazon unless the subject says “refund”': [{ by: 'words', value: ['refund'] }],
    'less about boats unless it’s from Harbour Lab': [{ by: 'source', value: 'https://harbour.example/feed', label: 'Harbour Lab' }],
  };
  for (const [text, facts] of Object.entries(exceptions)) assert.deepEqual([read(text).unless.facts, read(text).unless.isPlain], [facts, true], text);
});

test('what is not clear is said, and never guessed', () => {
  for (const text of ['football', 'less', 'never', 'Show me less of this channel unless it rains unless it is sunny']) assert.ok(read(text).problem, text);
  assert.match(read('less of this channel', null).problem, /Open the item/);
  assert.match(read('less of football unless it’s this presenter', null).problem, /Open the item/);
});

test('a sender is an address, a domain or the name it shows, and only of a mail', () => {
  const mail = (sender, author = `Someone <${sender}>`) => ({ kind: 'mail', sender, author, title: 'Hello' });
  const amazon = /** @type {const} */ ({ by: 'sender', value: 'Amazon' });
  assert.ok(fits(amazon, mail('order@amazon.example')) && fits(amazon, mail('x@mail.amazon.co.example')) && fits(amazon, mail('a@b.example', 'Amazon Orders <a@b.example>')));
  assert.ok(!fits(amazon, mail('amazon@one.example')) && !fits(amazon, mail('x@notamazon.example')) && !fits(amazon, { kind: 'reading', author: 'Amazon', title: 'Amazon' }));
  assert.ok(fits({ by: 'sender', value: '@one.example' }, mail('a@sub.one.example')) && !fits({ by: 'sender', value: '@one.example' }, mail('a@someone.example')));
  assert.ok(fits({ by: 'words', value: ['order'] }, { title: 'Your ORDER is here' }) && !fits({ by: 'words', value: ['order'] }, { title: 'A border town' }));
  assert.ok(fits({ by: 'creator', value: 'José Núñez' }, { author: 'Jose Nunez and Ada' }));
});

test('every reason that is offered is true for the item', () => {
  const items = [
    item, { ...item, durationSec: 5400 }, { id: 'a', kind: 'reading', title: 'On bread', author: 'Sam Reed', sourceLabel: 'The Paper', sources: ['https://paper.example'], body: 'word '.repeat(4000), chips: [{ label: 'Baking' }] },
    { id: 'm', kind: 'mail', title: 'Sale', author: 'Shop <a@shop.example>', sender: 'a@shop.example' }, { id: 'p', kind: 'podcast', title: 'Talk', author: 'Pod', sourceLabel: 'Pod', durationSec: 300 },
  ];
  for (const one of items) for (const wish of /** @type {const} */ (['more', 'less'])) for (const reason of findReasons(one, wish)) assert.ok(fitsAll(reason.what, one) && describeWhat(reason), `${one.id} ${reason.id}`);
  assert.equal(findReasons(items[2], 'less')[0].label, 'Baking');
  assert.equal(findReasons(items[2], 'more').some(({ id }) => id === 'known'), false);
  assert.ok(findReasons(items[1], 'more').some(({ label }) => label === 'long videos'));
  assert.ok(findReasons({ ...items[1], author: items[1].sourceLabel }, 'less').some(({ label }) => label === 'long videos'));
});
