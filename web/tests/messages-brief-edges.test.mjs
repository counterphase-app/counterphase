/** Focused edge coverage for agent-message/project dedupe and matching. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateMissed } from '../server/modules/brief/missed-engine.mjs';
import { findMatchingQuestion } from '../src/places/messages/views.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const gate = {
  privacy: { isPrivate: () => false, isAnyPrivate: () => false, isSourceOpen: () => true, aiOf: () => 'agent', causeOfMail: () => undefined },
  door: { name: 'agents', getItem: (id) => ({ id }), seesSource: () => true },
};

test('findMatchingQuestion: a question naming one need still matches a multi-need folder row, and unrelated needs stay unmatched', () => {
  const state = {
    server: {
      messages: {
        list: [{
          id: 'msg-paint', kind: 'question', state: 'new', title: 'Pick paint',
          project: 'Garden Shed', statusLine: 'Pick paint', revision: 1,
        }],
      },
      progress: {
        on: true,
        projects: [{
          id: 'proj-1', title: 'Garden Shed',
          needs: [{ title: 'Pick paint' }, { title: 'Sand the door' }],
        }],
      },
    },
  };

  assert.equal(findMatchingQuestion(state, 'Garden Shed', 'Pick paint, and 1 more')?.id, 'msg-paint');
  // The other need has no matching question, so it stays visible on its own.
  assert.equal(findMatchingQuestion(state, 'Garden Shed', 'Sand the door'), null);
  // A question never leaks into another project.
  assert.equal(findMatchingQuestion(state, 'Other Shed', 'Pick paint'), null);
});

test('evaluateMissed: distinct questions naming the same project both stay, and the plain project need is deduped', () => {
  const now = Date.parse('2026-12-15T09:00:00Z');
  const base = {
    kind: 'question', priority: 'normal', state: 'new', revision: 1,
    project: 'Shared project', createdAt: now - 3 * HOUR_MS, expiresAt: now + DAY_MS,
  };
  const messages = [
    { ...base, id: 'msg-a', title: 'Do A?', statusLine: 'Do A', answers: ['Yes', 'No'], agent: 'agent-1' },
    { ...base, id: 'msg-b', title: 'Do B?', statusLine: 'Do B', answers: ['Go', 'Stop'], agent: 'agent-2' },
  ];
  const project = {
    id: 'proj-shared', kind: 'project', title: 'Shared project', state: 'waiting',
    needs: 'Do something', updatedAt: now - 2 * DAY_MS,
  };

  const res = evaluateMissed({ ...gate, messages, work: [project], now, zone: 'UTC' });
  const questions = res.candidates.filter((c) => c.kind === 'agent-question');
  assert.equal(questions.length, 2, 'both questions stay actionable');
  assert.ok(!res.candidates.some((c) => c.kind === 'project'), 'the project need is shown once, as the answerable questions');
});
