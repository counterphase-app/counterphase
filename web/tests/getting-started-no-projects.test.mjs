// Test 6 walkthrough: Getting started still offered "Choose project folders" on a fresh profile, although Projects is
// out of navigation for now (Marc, 21 December; docs/DEFERRED.md). The step is there once Projects is switched on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { gettingStartedSteps } from '../src/places/brief/gettingStarted.js';

const state = (progress) => ({ isServerMode: true, items: [], felt: {}, rules: { felt: {} }, reminders: { open: [], done: [] }, gettingStarted: { dismissed: [] }, server: { brief: { choices: {} }, ...(progress ? { progress } : {}) } });

test('a fresh profile, with Projects off, has no project step', () => {
  assert.deepEqual(gettingStartedSteps(state()).map(({ id }) => id), ['task', 'reminder', 'shape']);
  assert.deepEqual(gettingStartedSteps(state({ on: false, folders: [], projects: [] })).map(({ id }) => id), ['task', 'reminder', 'shape']);
});

test('with Projects switched on, the step comes back', () => {
  assert.ok(gettingStartedSteps(state({ on: true, folders: [], projects: [] })).some(({ id }) => id === 'projects'));
});
