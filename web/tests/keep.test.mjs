/** The page's part of keeping and finding back. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { describeUse } from '../src/places/keep/older.js';

const at = (day) => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - day, 12).getTime();

test('what the person did last, in words', () => {
  assert.match(describeUse({ opened: at(3), played: { at: at(2), positionSec: 310, isFinished: false } }), /^Stopped at 5 min · \d+ \w+$/);
  assert.match(describeUse({ opened: at(3), played: { at: at(2), positionSec: 0, isFinished: true } }), /^Finished · /);
  assert.match(describeUse({ opened: at(3), saved: at(2) }), /^Saved · /);
  assert.equal(describeUse({}), '');
});
