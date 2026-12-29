import assert from 'node:assert/strict';
import test from 'node:test';
import { renderStories } from '../src/places/feed/story-view.js';

// Test 6: "Other good choices" held 346 items in the run. Opened, it draws the first 30 and "Show all 346", as Lower
// priority does; the rest come only when asked.
const items = (place) => Array.from({ length: 346 }, (_, i) => ({
  id: `s${i}`, kind: 'feed', title: `Story ${i}`, sourceLabel: `Source ${i % 20}`, sourceId: `src${i % 20}`,
  publishedAt: new Date(Date.UTC(2026, 11, 1) - i * 60000).toISOString(), url: `https://example.org/${i}`,
  sortState: 'sorted', sortedByAgentAt: Date.UTC(2026, 11, 1), feedPlace: { place, rank: i },
}));
const state = (list, whole = []) => ({ visibleItems: list, section: 'feed', view: { whole }, flow: { desktopLook: 'priority' }, feed: {}, server: {}, interests: [], query: '' });
const fold = (html, cls) => html.match(new RegExp(`<details class="${cls}"[\\s\\S]*?</details>`))[0];
const rowsIn = (html) => new Set(html.match(/data-story-id="s\d+"/g)).size;

test('Other good choices and Lower priority each draw 30 rows, then Show all', () => {
  for (const [place, cls, key] of [['more', 'priority-more', 'feed:show-more'], ['lower', 'priority-lower', 'feed:lower']]) {
    const part = fold(renderStories(state(items(place))), cls);
    assert.equal(rowsIn(part), 30, cls);
    assert.match(part, new RegExp(`data-id="${key}"[^>]*>Show all 346<`), cls);
    const whole = fold(renderStories(state(items(place), [key])), cls);
    assert.equal(rowsIn(whole), 346, cls);
    assert.doesNotMatch(whole, /Show all/, cls);
  }
});
