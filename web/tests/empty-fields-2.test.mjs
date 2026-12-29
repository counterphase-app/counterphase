import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { PRESS } from '../src/agent/table.js';
import { panelActions } from '../src/panel/actions.js';
import { renderAiWidget, renderUsage } from '../src/panel/aiUsage.js';
import { renderWeather } from '../src/panel/dayWidgets.js';
import { addDays, civil, named } from '../src/places/calendar/days.js';
import { renderLater, renderUpcoming } from '../src/places/calendar/upcoming.js';
import { progressCardMenuItems, truncatePathMiddle } from '../src/places/progress/actions.js';
import { renderReader } from '../src/reader/views.js';

const zero = { calls: 0, cost: 0 };

test('item 4: Your AI hides empty window lines and zero-call Counterphase lines', () => {
  const usage = {
    ais: [
      { id: 'claude', label: 'Claude Code', kind: 'plan', windows: [], today: zero, month: zero },
      { id: 'openai', label: 'OpenAI key', kind: 'key', windows: [], today: zero, month: { calls: 5, cost: 0.4 } },
    ],
    uses: [],
  };
  const fullHtml = renderUsage(usage);
  const widgetHtml = renderAiWidget({ server: { ai: { usage } } });
  for (const html of [fullHtml, widgetHtml]) {
    assert.doesNotMatch(html, /said what is left|say what is left/);
    assert.doesNotMatch(html, /Counterphase:/);
    assert.match(html, /Claude Code/);
  }

  const activeHtml = renderUsage({
    ais: [{ id: 'claude', label: 'Claude Code', kind: 'plan', windows: [{ name: 'session', leftShare: 0.8 }], today: { calls: 3, cost: 0 }, month: { calls: 12, cost: 0 } }],
    uses: [],
  });
  assert.match(activeHtml, /80% left/);
  assert.match(activeHtml, /Counterphase: 3 requests today/);
});

test('item 5: Settings Used for hides zero rows and shows dim line when all are zero', () => {
  const mixed = renderUsage({
    ais: [{ id: 'claude', label: 'Claude Code', kind: 'plan', windows: [], today: zero, month: zero }],
    uses: [
      { use: 'sorting', today: zero, month: zero },
      { use: 'brief', today: { calls: 0 }, month: { calls: 4 } },
      { use: 'ask', today: { calls: 2 }, month: { calls: 2 } },
      { use: 'search', today: zero, month: zero },
    ],
  });
  assert.doesNotMatch(mixed, /Sorting and summaries/);
  assert.doesNotMatch(mixed, />Search</);
  assert.match(mixed, /Brief/);
  assert.match(mixed, /Ask/);
  assert.doesNotMatch(mixed, /No model requests recorded this month\./);

  const allZero = renderUsage({
    ais: [{ id: 'claude', label: 'Claude Code', kind: 'plan', windows: [], today: zero, month: zero }],
    uses: [
      { use: 'sorting', today: zero, month: zero },
      { use: 'brief', today: zero, month: zero },
    ],
  });
  assert.doesNotMatch(allZero, /Sorting and summaries|Brief/);
  assert.match(allZero, /<em>No model requests recorded this month\.<\/em>/);
});

function calendarState(day, events = []) {
  return {
    items: [],
    reminders: null,
    calendar: {
      day,
      view: 'upcoming',
      loaded: true,
      calendars: [{ id: 'work', tone: 'today' }],
      hiddenCalendars: [],
      hiddenLists: [],
      events,
    },
    server: { calendar: { calendars: [], lists: [] } },
  };
}

test('item 7: Calendar Upcoming hides empty tiles and headings, and shows dim line when all empty', () => {
  const now = { day: '2026-12-16', minute: 600 };
  const from = '2026-12-23'; // last day shown above is 2026-12-22 (Tuesday)

  const oneWeekEvent = {
    id: 'e1',
    title: 'Design review',
    allDay: true,
    day: '2026-12-24',
    lastDay: '2026-12-24',
    calendar: 'work',
  };
  const partialHtml = renderLater(calendarState('2026-12-16', [oneWeekEvent]), from, 1, now);
  assert.doesNotMatch(partialHtml, /Nothing yet/);
  assert.match(partialHtml, /<h3>Later<\/h3>/);
  assert.match(partialHtml, /Design review/);
  assert.doesNotMatch(partialHtml, /<h3>Months<\/h3>/);
  assert.equal((partialHtml.match(/class="cal-tile"/g) || []).length, 1);

  const emptyHtml = renderLater(calendarState('2026-12-16', []), from, 1, now);
  assert.doesNotMatch(emptyHtml, /Nothing yet|<h3>Later<\/h3>|<h3>Months<\/h3>|cal-tile/);
  assert.match(emptyHtml, /<p class="cal-none">Nothing planned after Tuesday\.<\/p>/);

  // When the last day shown above is tomorrow (now.day + 1), wording uses "tomorrow".
  const tomorrowFrom = addDays(now.day, 2); // 2026-12-18 -> last day shown above is 2026-12-17 (tomorrow)
  const tomorrowHtml = renderLater(calendarState(addDays(now.day, -5), []), tomorrowFrom, 1, now);
  assert.match(tomorrowHtml, /<p class="cal-none">Nothing planned after tomorrow\.<\/p>/);

  // Through renderUpcoming: a clear week is the day card and one line, with no empty columns.
  const today = civil(Date.now()).day;
  const clear = renderUpcoming(calendarState(today, []), { first: 1 });
  assert.match(clear, /class="cal-run is-clear"/);
  assert.match(clear, /<p class="cal-none cal-after">No events or reminders in the next 7 days\.<\/p>/);
  assert.doesNotMatch(clear, /cal-next|cal-sliver|cal-later|Nothing planned after/);

  // Two events this week: the strip stays, empty days are slivers, and the line sits under the strip.
  const two = renderUpcoming(calendarState(today, [
    { id: 'e2', title: 'Dentist', allDay: true, day: addDays(today, 2), lastDay: addDays(today, 2), calendar: 'work' },
    { id: 'e3', title: 'Lunch with Bo', allDay: true, day: addDays(today, 4), lastDay: addDays(today, 4), calendar: 'work' },
  ]), { first: 1 });
  assert.match(two, /class="cal-run has-after"/);
  assert.equal((two.match(/class="cal-next"/g) || []).length, 2, 'a day with something in it is a card');
  assert.equal((two.match(/class="cal-sliver"/g) || []).length, 4, 'only empty days are slivers');
  assert.match(two, new RegExp(`<p class="cal-none cal-after">Nothing planned after ${named(addDays(today, 6), { weekday: 'long' })}\\.</p>`));
  assert.doesNotMatch(two, /No events or reminders in the next 7 days/);

  // Today busy, the coming 6 days empty: the day card and its own line, no strip.
  const busy = renderUpcoming(calendarState(today, [{ id: 'e4', title: 'Haircut', allDay: true, day: today, lastDay: today, calendar: 'work' }]), { first: 1 });
  assert.match(busy, /class="cal-run is-clear"/);
  assert.match(busy, /Haircut/);
  assert.match(busy, /<p class="cal-none cal-after">No more events or reminders in the next 7 days\.<\/p>/);
  assert.doesNotMatch(busy, /cal-next|cal-sliver|clear too/);
});

function readerState(summaryWait) {
  const item = {
    id: 'art-1',
    kind: 'reading',
    title: 'A quiet morning',
    author: 'Example',
    sourceLabel: 'Example',
    timestampLabel: '09:00',
    body: '<p>Hello world.</p>',
    gist: '',
    summaryBy: '',
    private: false,
  };
  return {
    section: 'feed',
    place: { id: 'feed', label: 'Feed' },
    isServerMode: true,
    isLiveMode: false,
    isReadOnly: false,
    selectedItem: item,
    items: [item],
    visibleItems: [item],
    summaryWait,
    felt: {},
    highlights: [],
    articles: {},
    shortcuts: {},
    focus: { isOpen: false },
    mail: { writing: null, drafts: {} },
    look: {},
    readerScale: 'normal',
  };
}

test('item 9: Reader AI summary Writing box renders only while waiting or working, not when failed or unavailable', () => {
  for (const stateName of ['waiting', 'working']) {
    const html = renderReader(readerState({ id: 'art-1', state: stateName }));
    assert.match(html, /class="ai-sum is-writing"[\s\S]*class="ai-sum-note ai-writing"[^>]*>[\s\S]*<span>Writing…<\/span>/, `${stateName} shows Writing…`);
  }
  for (const stateName of ['failed', 'unavailable', 'none', 'off', 'done', 'ready']) {
    const html = renderReader(readerState({ id: 'art-1', state: stateName }));
    assert.doesNotMatch(html, /ai-writing|voice-wait/, `${stateName} renders no writing box`);
    assert.doesNotMatch(html, /class="ai-sum|voice-box/, `${stateName} renders no empty summary box`);
  }
});

test('item 10: Glance weather renders Not now button wired to hide-widget in person agent table', () => {
  const html = renderWeather({
    server: { brief: { choices: { place: null, unit: 'c' }, weather: null } },
    weatherLocation: { isBusy: false, problem: '' },
  });
  assert.match(html, /data-action="hide-widget"[^>]*data-id="weather"[^>]*>Not now<\/button>/);
  assert.equal(PRESS['hide-widget'], 'person');

  const removed = [];
  panelActions['hide-widget']({ store: { removeWidget: (id) => removed.push(id) }, id: 'weather' });
  assert.deepEqual(removed, ['weather']);
});

test('item M: middle path truncation helper and Copy folder path menu item title', () => {
  assert.equal(truncatePathMiddle('/private/var/folders/xx/dwv/v/site'), '/private/…/v/site');
  assert.equal(truncatePathMiddle('/private/var/site'), '/private/var/site');
  assert.equal(truncatePathMiddle('~/work/projects/counterphase/web'), '~/…/counterphase/web');
  assert.equal(truncatePathMiddle(String.raw`C:\Users\marc\work\app\site`), String.raw`C:\…\app\site`);
  assert.equal(truncatePathMiddle('/a/b/c/d/'), '/a/…/c/d');
  assert.equal(truncatePathMiddle(''), '');

  const fullPath = '/private/var/tmp/counterphase/workspaces/site';
  const copied = [];
  const items = progressCardMenuItems(
    { isReadOnly: false, server: { progress: { canRevealFolder: true } } },
    { id: 'p1', title: 'Site', folder: fullPath, state: 'active' },
    { copyProgressFolderPath: (id) => copied.push(id) },
  );
  const copyItem = items.find((entry) => entry && entry.label === 'Copy folder path');
  assert.ok(copyItem, 'Copy folder path entry exists');
  assert.equal(copyItem.note, '/private/…/workspaces/site');
  assert.equal(copyItem.title, fullPath);
  assert.equal(copyItem.isOneLineNote, true);
  copyItem.act();
  assert.deepEqual(copied, ['p1']);
});

test('item Z: open menus, popovers and panel sheet sit above the mic bar (z-index 58)', async () => {
  const read = (rel) => fs.readFile(new URL(rel, import.meta.url), 'utf8');
  const [agentCss, dialogCss, panelCss, cardCss] = await Promise.all([
    read('../src/agent/agent.css'),
    read('../src/shared/dialog.css'),
    read('../src/panel/panel.css'),
    read('../src/places/calendar/card.css'),
  ]);
  const zOf = (css, re) => Number(css.match(re)?.[1]);
  assert.equal(zOf(agentCss, /\.agent-bar\s*\{[^}]*z-index:\s*(\d+)/), 58);
  assert.ok(zOf(dialogCss, /\.pop\s*\{[^}]*z-index:\s*(\d+)/) >= 60);
  assert.ok(zOf(panelCss, /\.panel\s*\{[^}]*z-index:\s*(\d+)/) >= 60);
  assert.ok(zOf(cardCss, /\.cal-card\s*\{[^}]*z-index:\s*(\d+)/) >= 60);
});
