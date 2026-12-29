// Test 6: priorities written during the start name sources the person chose a step earlier, before those
// sources are followed. Before the fix "Never miss a new Rest Is History episode" became the topic
// "a new rest is history episode", because the preview only knew the feeds already followed (none yet).
import assert from 'node:assert/strict';
import test from 'node:test';
import { describeGoal, parsePlainGoal } from '../server/modules/ai/goals.mjs';

const TEXT = 'Never miss a new Rest Is History episode or anything from Ben Thompson. Rumoured Apple devices. Less celebrity news.';
const CHOSEN = [{ url: 'https://feeds.example.test/rest-is-history', title: 'The Rest Is History' }];

test('a priority names a source chosen during the start', () => {
  const summary = describeGoal(parsePlainGoal(TEXT, { feeds: CHOSEN }));
  assert.match(summary, /Show more from The Rest Is History\./);
  assert.match(summary, /Show more rumoured apple devices\./);
  assert.match(summary, /Show less celebrity news\./);
  assert.doesNotMatch(summary, /a new rest is history/i);
});

test('without that source the topic is the show, not the sentence around it', () => {
  const summary = describeGoal(parsePlainGoal(TEXT, { feeds: [] }));
  assert.match(summary, /Show more rest is history\./);
  assert.doesNotMatch(summary, /a new|episode/i);
});

test('the start sends its chosen sources with the preview', async () => {
  const { readFile } = await import('node:fs/promises');
  const actions = await readFile(new URL('../src/places/start/actions.js', import.meta.url), 'utf8');
  const routes = await readFile(new URL('../server/modules/ai/goal-routes.mjs', import.meta.url), 'utf8');
  assert.match(actions, /previewGoal\(\{ text, feeds \}\)/);
  assert.match(routes, /feeds: \[\.\.\.desk\.feeds, \.\.\.chosenFeeds\(body\.feeds\)\]/);
});
