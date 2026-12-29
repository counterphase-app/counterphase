import test from 'node:test';
import assert from 'node:assert/strict';

import { createAsking } from '../server/modules/rules/asking.mjs';
import { NEW_SET } from './rules-set-new.mjs';
import { COUNT, SET, trySet } from './rules-set.mjs';

const ALL = [...SET, ...NEW_SET];
const RIGHT = new Map(ALL.flatMap(({ items }) => items).map(({ title, fits }) => [title, fits]));
const SIZES = [{ staysLocal: true }, { staysLocal: false }];

/** An AI in which `first` and `second` get the right answer of an item and say something. */
function answering(ai, first, second = first) {
  const asked = [];
  const askAi = async (job, prepare) => {
    const { prompt } = prepare(typeof ai === 'function' ? ai(asked.length) : ai);
    const input = JSON.parse(prompt);
    const isFirst = input.description !== undefined && Boolean(input.items);
    const list = input.items || [input];
    asked.push({ job, isFirst, count: list.length });
    const answers = list.map((item, index) => {
      const answer = (isFirst ? first : second)(RIGHT.get(item.title));
      return { n: index + 1, says: '', why: 'So', open: answer === 'unsure', answer };
    });
    return { text: JSON.stringify(input.items ? { answers } : answers[0]), by: 'AI' };
  };
  return { asking: createAsking(askAi), asked };
}
const movedOf = (found) => found.filter(({ is }) => is === 'moved').map(({ title }) => title);

test('the sets are large enough, and some items are unclear', () => {
  assert.ok(COUNT >= 60, String(COUNT));
  assert.equal(RIGHT.size, ALL.flatMap(({ items }) => items).length, 'no two with the same title');
  assert.ok(NEW_SET.flatMap(({ items }) => items).length >= 25);
  assert.ok(SET.flatMap(({ items }) => items).filter(({ fits }) => fits === 'unsure').length >= 10);
});

test('with an AI that is right, every rule does what its sentence says', async () => {
  for (const ai of SIZES) for (const { rule, title, right, is } of await trySet(ALL, answering(ai, (fits) => fits).asking)) assert.equal(is, right, `${rule}: ${title}`);
});

test('an item is moved only when both answers are clear', async () => {
  const flip = { yes: 'no', no: 'yes', unsure: 'no' };
  for (const ai of SIZES) {
    assert.deepEqual(movedOf(await trySet(ALL, answering(ai, (fits) => fits, () => 'unsure').asking)), []);
    assert.deepEqual(movedOf(await trySet(ALL, answering(ai, () => 'unsure', (fits) => fits).asking)), []);
    assert.deepEqual(movedOf(await trySet(ALL, answering(ai, (fits) => fits, (fits) => flip[fits]).asking)), []);
    // A first answer that is too bold is stopped by the second.
    const found = await trySet(ALL, answering(ai, (fits) => (fits === 'unsure' ? 'no' : fits), (fits) => fits).asking);
    assert.deepEqual(found.filter(({ is, right }) => is !== right), []);
  }
});

test('an answer that is silent or nonsense moves nothing', async () => {
  for (const ai of SIZES) {
    for (const reply of ['no', '{}', '{"answer":"NO","open":false}', '{"answers":[{"n":1,"answer":"NO"}]}', '{"answer":"no"}', '{"answers":[{"n":1,"answer":"no","open":"false"}]}']) {
      const { asking } = answering(ai, (fits) => fits);
      const strange = createAsking(async (_job, prepare) => (prepare(ai), { text: reply, by: 'AI' }));
      assert.deepEqual(movedOf(await trySet(ALL, { first: asking.first, areSure: strange.areSure })), [], reply);
    }
    const unusable = createAsking(async (_job, prepare) => { prepare(ai); throw Object.assign(new Error('Too long'), { kind: 'unusable' }); });
    assert.deepEqual(movedOf(await trySet(ALL, unusable)), []);
  }
});

test('a small model gets one item at a time, another AI gets few calls', async () => {
  const small = answering(SIZES[0], (fits) => fits);
  await trySet(SET, small.asking);
  assert.ok(small.asked.every(({ job, count }) => job === 'judge' && count === 1));
  const other = answering(SIZES[1], (fits) => fits);
  await trySet(SET, other.asking);
  assert.ok(other.asked.filter(({ isFirst }) => !isFirst).length <= 2, 'the second question is about all rules together');
});

test('when another AI takes over in between, each item still needs both answers', async () => {
  const { asking } = answering((calls) => ({ staysLocal: Math.floor(calls / 7) % 2 === 0 }), (fits) => fits);
  for (const { title, right, is } of await trySet(ALL, asking)) assert.equal(is, right, title);
});
