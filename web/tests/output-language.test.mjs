import assert from 'node:assert/strict';
import test from 'node:test';

import { describeQuestion } from '../server/modules/ask/prompt.mjs';
import { parseForYouAnswer } from '../server/modules/ai/for-you-refill.mjs';
import { readAnswer } from '../server/modules/ai/prompt.mjs';
import { readBriefAnswer } from '../server/modules/brief/check.mjs';
import { readSorting, readSummary } from '../server/modules/mail/sort-prompt.mjs';

const encode = JSON.stringify;
const source = 'La autora presenta una nueva función de audio y explica cómo activarla en la configuración.';
const english = 'The author explains how to enable “Una nueva función de audio” in Settings.';
const spanish = 'Un nuevo episodio trata sobre una función de audio y presenta las opciones para activarla.';
const generic = 'El autor es alguien a quien sigues.';

test('feed sorting keeps valid scores, quotes and English reasons when generated fields use the wrong language', () => {
  const batch = [{ title: 'Una nueva función de audio', text: source }];
  const parse = (fields) => readAnswer(encode({ items: [{ n: 1, importance: 80, ...fields }] }), batch, [])[0];
  assert.deepEqual(parse({ summary: spanish, why: generic }), { score: 80 });
  assert.deepEqual(parse({ summary: english, why: spanish, keyPoints: [spanish, 'The tool uses less power.'] }),
    { score: 80, summary: english, keyPoints: ['The tool uses less power.'] });
  assert.deepEqual(parse({ summary: 'この記事では新しい機能について説明しています。', why: 'It explains how the tool works.' }),
    { score: 80, why: 'It explains how the tool works.' });
});

test('For you keeps the selection and drops foreign and generic reasons', () => {
  const picks = [generic, spanish, 'It explains how the tool works.'].map((why, i) => ({ n: i + 1, why }));
  assert.deepEqual(parseForYouAnswer(encode({ picks }), [{ id: 'a' }, { id: 'b' }, { id: 'c' }]),
    [{ id: 'a', why: '' }, { id: 'b', why: '' }, { id: 'c', why: 'It explains how the tool works.' }]);
});

test('mail summaries use English and suggested replies keep the language of the mail', () => {
  const mails = [{ title: 'Función de audio', from: 'Editorial', text: source, at: Date.UTC(2026, 11, 17) }];
  assert.throws(() => readSummary(encode({ summary: spanish }), mails), { kind: 'unusable' });
  assert.deepEqual(readSummary(encode({ summary: english, points: [spanish] }), mails), { summary: english });
  const replies = [{ label: 'Sí, gracias', text: 'Sí, puedo probar la función esta tarde.' }];
  const items = [{ n: 1, lane: 'matters', line: spanish, ask: 'Responde a la autora', replies }];
  assert.deepEqual(readSorting(encode({ items }), mails), [{ lane: 'matters', group: 'reply', replies }]);
});

test('Brief omits foreign generated prose even when the source is in that language', () => {
  const glance = [{ text: spanish, items: [1] }];
  const facts = [{ id: 'story', text: spanish }];
  assert.deepEqual(readBriefAnswer(encode({ glance, greeting: 'A quiet start' }), facts, { now: 'Thursday', lines: ['A quiet start'] }),
    { sentences: [], greeting: null, isSerious: false });
});

test('Ask gives the requested language precedence over the language of the question', () => {
  const question = describeQuestion({ turns: [], rows: [], screen: source, text: 'Summarise this in Spanish.' });
  assert.match(question, /language the person explicitly asks for/);
  assert.ok(question.endsWith('Summarise this in Spanish.'));
});
