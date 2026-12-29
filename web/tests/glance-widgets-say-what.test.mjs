/** Test 7, B9: a Glance widget that was added shows its content or says what will appear there; none does nothing. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { designGlanceWidgets } from '../src/design/glance.js';
import { widgetsFor } from '../src/panel/widgets.js';
import { trackerTitle, cardSubtitle } from '../server/modules/tracking/rules.mjs';

const state = (panel) => ({
  isServerMode: true, isReadOnly: false, items: [], places: [], calendar: null, reminders: null, section: 'today',
  server: { brief: { choices: {} }, tracking: null, ai: {} }, podcast: { currentId: null }, chosen: { modules: [] },
  panel: { order: [], folded: [], editing: false, widgetOptions: {}, ...panel },
});

test('Projects, which is put away, cannot be added', () => {
  assert.equal(widgetsFor(state()).some(({ id }) => id === 'progress'), false);
});

test('an added widget with nothing yet says what will appear and how to get it, and its head folds it', () => {
  // Added: the person chose it, so it is Always. Reminders and Deliveries are what Marc added.
  const added = state({ order: ['tasks', 'deliveries', 'weather'], widgetOptions: { tasks: { visibility: 'Always' }, deliveries: { visibility: 'Always' }, weather: { visibility: 'Always' } } });
  const html = designGlanceWidgets(added);
  const widget = (id) => html.match(new RegExp(`<section[^>]*data-widget="${id}"[\\s\\S]*?</section>`))?.[0] || '';
  assert.match(widget('tasks'), /Reminders that are due soon show here\.[\s\S]*data-action="nav" data-section="event"[^>]*>Add one in Agenda/);
  assert.match(widget('deliveries'), /Parcels on their way show here/);
  assert.match(widget('weather'), /data-action="open-setting" data-id="modules\.weather"[^>]*>Choose a place/);
  for (const id of ['tasks', 'deliveries', 'weather']) assert.match(widget(id), new RegExp(`class="wh" data-action="fold-widget" data-id="${id}"`), `${id}: the head opens and closes it`);
  // Small widgets showing setup prompts or empty explanations span the full Glance column rather than overflowing half width.
  for (const id of ['deliveries', 'weather']) {
    assert.match(widget(id), /^<section class="wd widget w\b/, `${id}: uses full width when empty or setting up`);
  }
  const folded = designGlanceWidgets({ ...added, panel: { ...added.panel, folded: ['tasks'] } });
  assert.doesNotMatch(folded.match(/<section[^>]*data-widget="tasks"[\s\S]*?<\/section>/)[0], /due soon/);
  // One that came with Glance and is "When useful" still stays out of the way while it has nothing.
  assert.equal(designGlanceWidgets(state({ order: ['tasks'] })), '');
});

test('a parcel whose item name is no name, such as {}, is called by its shop', () => {
  const tracker = { item: '{}', merchant: 'First Post', carrier: '', status: 'Ready to collect' };
  assert.equal(trackerTitle(tracker), 'First Post');
  assert.equal(cardSubtitle({ tracker, received: false }), 'Ready to collect');
  assert.equal(trackerTitle({ ...tracker, item: 'Two notebooks' }), 'Two notebooks');
});
