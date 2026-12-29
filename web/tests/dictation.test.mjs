/** The parts of dictation in the page that need no browser. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { cutToRoom, fitText } from '../src/shared/dictation/insert.js';
import { placeNear } from '../src/shared/dictation/place.js';
import { createSending } from '../src/shared/dictation/sending.js';
import { renderSpeechModel } from '../src/shared/dictation/settings.js';
import { levelOf, RATE, resample, toText, toWhole } from '../src/shared/dictation/sound.js';
import { renderView } from '../src/shared/dictation/views.js';

test('words fit between what is there', () => {
  for (const [words, before, after, isLine, wanted] of [
    ['Dentist on Friday.', '', '', true, 'Dentist on Friday'],
    ['Call Ada. Bring the plans.', '', '', true, 'Call Ada. Bring the plans.'],
    ['Is it done?', '', '', true, 'Is it done?'],
    ['We start at nine.', '', '', false, 'We start at nine.'],
    ['We start at nine.', 'It is cold.', '', false, ' We start at nine.'],
    ['The second one.', 'I liked', '', false, ' the second one.'],
    ['The second one.', 'I liked it. ', '', false, 'The second one.'],
    ['Noor.', 'Lunch with ', ' on Friday', false, 'Noor'],
    ['Noor.', 'Lunch with', 'on Friday', false, ' Noor '],
    ['New line.', 'First line.\n', '', false, 'New line.'],
    ['Maybe.', '(', ')', false, 'Maybe'],
    ['First.', '', 'Second sentence.', false, 'First. '],
    ['Wait...', '', '', true, 'Wait...'],
    ['  ', 'a', 'b', false, ''],
  ]) {
    assert.equal(fitText(words, { before, after, isLine }), wanted, `${before}[${words}]${after}`);
  }
});

test('what does not fit is cut at a word, and the rest is kept', () => {
  assert.deepEqual(cutToRoom('one two three', 20), { text: 'one two three', rest: '' });
  assert.deepEqual(cutToRoom('one two three', 9), { text: 'one two', rest: 'three' });
  assert.deepEqual(cutToRoom('one two three', 7), { text: 'one two', rest: 'three' });
  assert.deepEqual(cutToRoom('one two', 2), { text: '', rest: 'one two' });
  assert.deepEqual(cutToRoom('one', 0), { text: '', rest: 'one' });
});

test('sound of any rate becomes 16 000 whole numbers a second', () => {
  const second = Float32Array.from({ length: 48_000 }, (_, at) => Math.sin(at / 40) / 2);
  const next = resample(second, 48_000);
  assert.equal(next.length, RATE);
  assert.ok(Math.abs(Math.max(...next) - 0.5) < 0.01);
  assert.equal(resample(new Float32Array(44_100), 44_100).length, RATE);
  assert.deepEqual([...toWhole(Float32Array.of(0, 1, -1, 2))], [0, 32_767, -32_767, 32_767]);
  assert.deepEqual([...Buffer.from(toText(Int16Array.of(1, -2)), 'base64')], [1, 0, 254, 255]);
  assert.equal(levelOf(new Int16Array(100)), 0);
  assert.ok(levelOf(new Int16Array(100).fill(300)) < levelOf(new Int16Array(100).fill(9000)));
});

/** A server that can be away. It answers with how much it heard. */
function server() {
  const open = new Map();
  const at = { isAway: false, refuses: '', starts: 0, dropped: [] };
  return Object.assign(at, {
    open,
    async call(path, body) {
      const name = path.split('/').pop();
      if (at.isAway) throw Object.assign(new Error('Away'), { code: 'unreachable' });
      if (at.refuses) throw Object.assign(new Error(at.refuses), { code: 'rejected' });
      if (name === 'start') {
        open.set(`r${(at.starts += 1)}`, 0);
        return { id: `r${at.starts}` };
      }
      if (name === 'drop') return void at.dropped.push(body.id);
      if (!open.has(body.id)) throw Object.assign(new Error('Gone'), { code: 'unreachable' });
      if (name === 'add') open.set(body.id, open.get(body.id) + Buffer.from(body.sound, 'base64').length / 2);
      const text = `${open.get(body.id) / RATE}`;
      if (name === 'finish') open.delete(body.id);
      return { text, next: body.n + 1 };
    },
  });
}
const second = () => new Int16Array(RATE);
const soon = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

test('sound goes in pieces, and the last bit too', async () => {
  const one = server();
  const words = [];
  const sending = createSending({ call: one.call, onWords: (text) => words.push(text) });
  sending.start();
  for (let piece = 0; piece < 12; piece += 1) {
    sending.add(new Int16Array(RATE / 10));
    await soon(2);
  }
  assert.ok(words.length >= 1 && words.length <= 2, `${words}`);
  assert.equal(await sending.finish(), '1.2');
  assert.equal(one.open.size, 0);
});

test('a lost connection, or a server that started again, loses nothing', async () => {
  const one = server();
  const trouble = [];
  const sending = createSending({ call: one.call, onTrouble: (isThere) => trouble.push(isThere), waits: [5] });
  sending.add(second());
  await soon();
  one.isAway = true;
  sending.add(second());
  await soon(30);
  sending.add(second());
  one.isAway = false;
  await soon(30);
  assert.deepEqual(trouble, [true, false]);
  one.open.clear();
  sending.add(second());
  await soon(30);
  assert.equal(await sending.finish(), '4');
  assert.equal(one.starts, 3);
  assert.ok(one.dropped.includes('r1'), 'the server only takes a few at once');
});

test('when the end fails the sound is still there for another try', async () => {
  const one = server();
  const sending = createSending({ call: one.call, waits: [2] });
  sending.add(second());
  one.isAway = true;
  await assert.rejects(sending.finish(), /Away/);
  one.isAway = false;
  one.refuses = 'Someone is already dictating.';
  await assert.rejects(sending.finish(), /already/);
  one.refuses = '';
  assert.equal(await sending.finish(), '1');
});

test('what is thrown away is forgotten on the server as well', async () => {
  const one = server();
  const heard = [];
  const sending = createSending({ call: one.call, onWords: (text) => heard.push(text), waits: [2] });
  sending.add(second());
  await soon();
  sending.drop();
  sending.add(second());
  await soon();
  assert.deepEqual(one.dropped, ['r1']);
  assert.deepEqual(heard, ['1']);
  assert.equal(sending.seconds(), 0);
  // Thrown away while the first answer was still on its way.
  const late = createSending({ call: one.call });
  late.start();
  late.drop();
  await soon();
  assert.deepEqual(one.dropped, ['r1', 'r2']);
});

test('the window stands near the field and never outside the screen', () => {
  const free = { top: 0, bottom: 800, width: 1000 };
  const size = { width: 340, height: 120 };
  const box = (top, bottom, left = 500, right = 900) => ({ top, bottom, left, right });
  assert.deepEqual(placeNear([box(100, 140)], size, free), { left: 560, top: 148 });
  assert.deepEqual(placeNear([box(700, 760)], size, free), { left: 560, top: 572 });
  assert.deepEqual(placeNear([box(20, 780), box(60, 90)], size, free), { left: 560, top: 98 });
  assert.deepEqual(placeNear([box(100, 140, 0, 100)], size, free), { left: 10, top: 148 });
  assert.deepEqual(placeNear([box(900, 940)], size, free), { left: 330, top: 670 });
  assert.deepEqual(placeNear([], { width: 370, height: 120 }, { top: 0, bottom: 400, width: 390 }), { left: 10, top: 270 });
});

test('dictation offer, fetching and settings name NVIDIA Parakeet TDT 0.6B v3 verbatim', () => {
  const offer = renderView({ kind: 'offer', speech: { bytes: 682_000_000 } });
  assert.ok(offer.includes('<h3>Speak instead of typing</h3>'));
  assert.ok(offer.includes('<p>One download, 682 MB. After that it works without the internet.</p>'));
  assert.ok(offer.includes('<p class="dictation-model">Model: NVIDIA Parakeet TDT 0.6B v3, from Hugging Face</p>'));
  assert.ok(!offer.includes('int8'));
  assert.ok(!offer.includes('CC BY 4.0'));
  assert.ok(offer.includes('Download model</button>'));

  const fetching = renderView({ kind: 'fetching', speech: { done: 120_000_000, bytes: 682_000_000 } });
  assert.ok(fetching.includes('<h3>Downloading the speech model</h3>'));
  assert.ok(fetching.includes('120 MB of 682 MB'));

  const settings = renderSpeechModel({ server: { speech: { state: 'missing', bytes: 682_000_000 } } });
  assert.ok(settings.includes('NVIDIA Parakeet TDT 0.6B v3 (int8, CC BY 4.0), downloaded once from Hugging Face.'));
  assert.ok(settings.includes('Download model</button>'));
});
