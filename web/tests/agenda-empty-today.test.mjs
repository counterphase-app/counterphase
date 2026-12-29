// Test 6 walkthrough: on a fresh profile the Agenda's Today had a heading and nothing under it, while the days beside it
// said "Clear". Every empty day now says "Nothing planned." (the grey "Clear" read like a button).
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderDesignAgenda } from '../src/design/agenda.js';

test('an empty Today says that nothing is planned', () => {
  const html = renderDesignAgenda({ allDay: [], today: [], later: [], controls: '<div></div>', overdue: [], undated: [] });
  assert.match(html, /id="agenda-current"[^]*<p class="cal-none">Nothing planned\.<\/p>/);
});

test('an empty later day says the same as Today', () => {
  const html = renderDesignAgenda({ allDay: [], today: [], later: [{ title: 'Tomorrow', dates: 'Tue 22', events: [] }], controls: '<div></div>', overdue: [], undated: [] });
  assert.match(html, /Tomorrow[^]*Nothing planned\./);
  assert.doesNotMatch(html, />Clear</);
});
