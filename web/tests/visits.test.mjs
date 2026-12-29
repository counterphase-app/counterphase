import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createVisits } from '../src/ui/visits.js';

const words = (count) => 'word '.repeat(count).trim();

/** A Focus visit in a page without a browser. Time only passes through `pass`. */
function startVisit(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.UTC(2026, 11, 14, 8) });
  const start = Date.now();
  const reports = [];
  let handlers;
  let state = {
    server: { ai: { measure: { idleSeconds: 60, seenShare: 0.5, seenSeconds: 2 } } },
    items: [],
    podcast: {},
    focus: { isOpen: true },
    articles: {},
    selectedItem: null,
  };
  let update;
  const visits = createVisits({
    store: { getState: () => state, subscribe: (listener) => { update = listener; return () => {}; } },
    send: (report) => reports.push(report),
    now: () => Date.now() - start,
    view: {
      isNarrow: () => false,
      isInUse: () => true,
      seenRange: () => ({ start: 0, end: 0.5 }),
      cards: () => [],
      listen: (given) => { handlers = given; },
      stopListening() {},
    },
  });
  const pass = (seconds) => { for (let n = 0; n < seconds; n += 1) t.mock.timers.tick(1000); };
  // 460 words at 230 wpm = 120 seconds expected reading time.
  const item = { id: 'invented', kind: 'reading', status: 'active', body: words(460) };
  handlers.onInput();
  pass(1);
  state = { ...state, items: [item], selectedItem: item, openedId: item.id };
  update(state);
  return { reports, handlers, pass, visits };
}

test('scrolling after a gesture is input, and the time of the Focus visit goes on', (t) => {
  const { reports, handlers, pass, visits } = startVisit(t);
  pass(50);
  handlers.onInput();
  pass(1);
  handlers.onScroll();
  pass(59);
  handlers.onHide();
  visits.stop();
  // 110 / 120 = 0.9167
  assert.equal(reports.at(-1).readRatio, 0.9167);
  assert.equal(reports.at(-1).seenRatio, 0.5);
  assert.equal(reports.at(-1).focus, true);
  assert.equal('seconds' in reports.at(-1), false);
  assert.equal(reports.at(-1).idle, undefined);
});

test('a page that moves by itself is not somebody reading', (t) => {
  const { reports, handlers, pass, visits } = startVisit(t);
  pass(600);
  // For example because a new item was announced above the list.
  handlers.onScroll();
  pass(30);
  handlers.onHide();
  visits.stop();
  // 59 / 120 = 0.4917 (stopped counting after 60 s idle)
  assert.equal(reports.at(-1).readRatio, 0.4917);
  assert.equal(reports.at(-1).idle, 631);
});
