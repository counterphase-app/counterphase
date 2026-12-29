import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, HOUR, startMailPage } from './mail-page-helpers.mjs';

/* Invented sources, people and headlines only. */
const FAVOURITES = ['The Harbour Hour', 'Workshop Notes', 'Tideline', 'Junia Park', 'Field Hours'];
const MINUTE = 1 / 60;

const podcast = (title, h, seconds, body, line) => ({ kind: 'podcast', sourceLabel: 'The Harbour Hour', author: 'The Harbour Hour', title, h, body, line, media: { url: 'https://pod.example/episode.mp3', mimeType: 'audio/mpeg', durationSec: seconds } });
const article = (sourceLabel, title, h, body, line) => ({ kind: 'reading', sourceLabel, author: '', title, h, body, line });
const post = (h, body) => ({ kind: 'social', sourceLabel: 'Junia Park', author: 'Junia Park', title: body, body, h });

const CANOE = 'Three broken ribs are replaced with new steamed wood, and the hull is checked for cracks.\n0:00 Where part 2 ended\n4:10 Steaming the new ribs\n11:35 Fitting them to the hull\n16:20 Which cracks can stay';
const STORIES = [
  podcast('How a lock works at night', 3, 2520, 'Two lock keepers walk through a night shift and explain why the gates are worked by hand below zero.', 'Two lock keepers explain why the gates are worked by hand below zero.'),
  podcast('The chandler who stayed', 14, 2280, 'An interview with a ship chandler about forty years of trade on the quay.', 'A ship chandler looks back on forty years of trade on the quay.'),
  { kind: 'video', sourceLabel: 'Workshop Notes', author: 'Workshop Notes', title: 'Restoring a wooden canoe, part 3', h: 13, url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', body: CANOE, media: { durationSec: 1084 }, line: 'Three broken ribs are replaced with steamed wood, and cracks in the hull are checked.',
    points: ['Three broken ribs are replaced with new steamed wood.', 'It shows which cracks in the hull can stay and which cannot.'] },
  article('Tideline', 'Chargers went in before the training did', 2, 'Dock workers say the new ferry chargers were switched on without the promised training. The operator says two sessions are booked for January.', 'Dock workers say ferry chargers were switched on without the promised training.'),
  article('Tideline', 'Kelp farm reports its first full harvest', 3.5, 'Eleven tonnes came from four lines, more than planned. Researchers counted more young fish between the lines than outside them.', 'Eleven tonnes came from four lines, with more young fish counted between them.'),
  post(1, 'The tide gauge is back. Three weeks of gaps, all filled from the neighbouring station.'),
  // Not from a favourite: never in Catch up.
  article('Harbour Journal', 'The quay bridge reopens on Friday', 1, 'The bridge reopens on Friday after the winter repairs to its two lifting arms and the deck.', 'The bridge reopens after winter repairs.'),
  // Older than three days: not new before the first finish.
  article('Tideline', 'Last week in the estuary', 100, 'A look back at the week in the estuary, with the surveys of birds and of the mud flats.', 'A look back at the bird surveys.'),
];
const BUSY = FAVOURITES.slice(0, 4).flatMap((name, source) => Array.from({ length: 6 }, (_, n) => {
  const title = `${['Night shift', 'Bench diary', 'Harbour briefing', 'Field post'][source]} number ${n + 1}`;
  const body = `A report about moorings, tides and repairs on the east quay, part ${n + 1} of the series from this source.`;
  if (name === 'Junia Park') return post((n + 1) * 7 * MINUTE, `${title}: the survey boat is out again this morning.`);
  return { kind: 'reading', sourceLabel: name, author: '', title, h: (n + 1) * 7 * MINUTE, body, line: 'Moorings and repairs on the east quay, with the tide times.' };
}));

/** What a model might say of each invented week, told apart by a title in it. */
const SAYINGS = [
  ['How a lock works at night', 'A night shift at the lock leads the week, after an interview on forty years of trade on the quay.'],
  ['Kelp farm', 'The ferry chargers are the new story, beside a kelp harvest and a look back at the estuary.'],
  ['Harbour briefing', 'More reports on moorings and repairs on the east quay, following the earlier look back at the estuary.'],
];

/** The sentences under each favourite, picking two of the busy source's reports as worth the time. */
function weekStandIn(prompt) {
  const { sources } = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1, prompt.lastIndexOf('\n')));
  return sources.map(({ source, items }) => ({
    source,
    saying: SAYINGS.find(([title]) => items.some((item) => item.title.startsWith(title)))?.[1] || 'Repairs on the east quay run through the week.',
    worth: items.filter((item) => item.new && /briefing number (4|9)$/.test(item.title))
      .map((item) => ({ item: item.item, why: item.title.endsWith('4') ? 'adds the tide times' : 'the repairs still to do' })),
  }));
}

function standIn(lines) {
  return ({ systemPrompt = '', prompt }) => {
    const answer = (value) => ({ tokens: [20, 20], text: JSON.stringify(value) });
    if (systemPrompt.startsWith('Tell the reader what each')) return answer({ sources: weekStandIn(prompt) });
    let input;
    try { input = JSON.parse(prompt); } catch { return answer({}); }
    if (/^Write (?:a longer )?summar/.test(systemPrompt)) {
      return answer({ items: input.items.flatMap(({ n, title }) => {
        const story = lines.find((one) => one.title === title);
        return story?.line ? [{ n, overview: story.line, ...(input.detail && story.points ? { paragraphs: [`${story.points.join(' ')} The hull is checked for cracks.`], points: story.points } : {}) }] : [];
      }) });
    }
    return answer({ items: (input.items || []).map(({ n }) => ({ n, importance: 50 })) });
  };
}

async function world(t) {
  let store;
  const upsert = (stories, from = 0) => store.upsertItems('saved:list', stories.map(({ h, line, points, url, ...story }, index) => ({
    ...story, externalId: `catch-${from + index}`, url: url || `https://paper.example/catch-${from + index}`, publishedAt: Date.now() - h * HOUR,
  })));
  const seeder = { id: 'catch-seed', async start(ctx) { store = ctx.store; await upsert(STORIES); return {}; } };
  const app = await startMailPage({
    withOffice: false, draftsOnly: true, home: [], config: { interests: { status: 'skipped', topics: [] }, feeds: [{ url: 'https://field.example/feed', title: 'Field Hours' }] },
    modules: [aiStandIn(standIn([...STORIES, ...BUSY]), { summaryTickMs: 150, sourceWeekGapMs: 0 }), seeder],
    fetchFn: async (url) => ({ status: 404, url: String(url), headers: {}, body: Buffer.alloc(0) }),
  });
  t.after(() => app.close());
  // Taking pictures opens many pages, more than the usual day's requests allow for.
  await app.call('ai/settings', { usageLevel: { preset: 'high' } });
  for (const name of FAVOURITES) await app.call('sources/favourites', { name, on: true });
  await app.call('refresh', {});
  await app.until(async () => (await app.call('items')).items.some((item) => item.title === STORIES[0].title));
  return { ...app, add: (stories, from = 100) => upsert(stories, from) };
}

const press = (page, key) => page.run((key) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })), key);
const titles = (page) => page.run(() => [...document.querySelectorAll('.cu-row :is(.cu-title, .cu-post)')].map((node) => node.textContent.trim()));
const groups = (page) => page.run(() => [...document.querySelectorAll('.cu-group')].map((node) => [node.getAttribute('aria-label'), node.querySelector('.cu-src .cu-mute').textContent]));
const weeks = (page) => page.run(() => [...document.querySelectorAll('.cu-group:has(.cu-week)')].map((node) => [node.getAttribute('aria-label'), node.querySelector('.cu-week small').textContent]));
const badge = (page) => page.run(() => document.querySelector('.cu-count')?.textContent || '');
const selected = (page) => page.run(() => document.querySelector('.cu-row.on :is(.cu-title, .cu-post)')?.textContent.trim() || '');
const choose = (page, title) => page.run((title) => [...document.querySelectorAll('.cu-row .cu-main')].find((node) => node.textContent.includes(title)).click(), title);
const has = (page, words) => page.until((words) => document.querySelector('[data-part="list"]').textContent.includes(words), words);

test('Catch up lists only what is new from favourites, takes one press per item and ends', { skip: NO_BROWSER, timeout: 240_000 }, async (t) => {
  const app = await world(t);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const shots = process.env.SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const open = async ({ width = 1440, height = 900, theme = 'dark', isPhone = false } = {}) => {
    const id = theme === 'dark' ? 'black' : theme;
    await app.call('layout/change', { theme: id });
    const page = await browser.page(`${app.origin}/feed`, {
      width, height, isPhone, isDark: theme === 'dark',
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.theme.v1', '${id}')`,
    });
    await page.until(() => document.querySelector('[data-action="catch-up"]'));
    return page;
  };
  const picture = async (name, size = {}) => {
    if (!shots) return;
    for (const theme of ['dark', 'light']) {
      const page = await open({ ...size, theme });
      await page.click('[data-action="catch-up"]');
      await page.until(() => document.querySelector('.cu-list'));
      await size.arrange?.(page);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await page.picture(path.join(shots, `${name}-${theme}.png`));
      // Pages left open would go on asking, and slow the ones that come after.
      await page.call('Page.close');
    }
  };

  const page = await open();
  assert.equal(await page.run(() => document.querySelector('.cu-list')), null, 'it is never chosen by itself');
  assert.equal(await page.run(() => document.querySelector('.feed-look button').dataset.action), 'catch-up', 'first in the row');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '6');
  await page.click('[data-action="catch-up"]');
  await page.until(() => document.querySelector('.cu-group'));
  assert.deepEqual(await groups(page), [['The Harbour Hour', '2 new'], ['Workshop Notes', '1 new'], ['Tideline', '2 new'], ['Junia Park', '1 new']], 'the order of the favourites');
  assert.deepEqual((await titles(page)).slice(0, 2), ['How a lock works at night', 'The chandler who stayed'], 'newest first');
  assert.equal(await selected(page), 'How a lock works at night');
  await has(page, 'could not be checked');
  // What each favourite has been saying, only where there are two items of this week or more.
  await page.until(() => document.querySelectorAll('.cu-week').length === 2);
  assert.deepEqual(await weeks(page), [['The Harbour Hour', 'from 2 items this week'], ['Tideline', 'from 3 items this week']]);
  await has(page, 'A night shift at the lock leads the week');
  assert.ok(await page.run(() => document.querySelector('.cu-week .ai-mark')), 'marked as written by the AI');
  // The summaries come through the path that writes them for rows on screen.
  await has(page, 'Three broken ribs are replaced with steamed wood');
  await page.until(() => [...document.querySelectorAll('.cu-row')].find((row) => row.textContent.includes('canoe'))?.querySelector('.ai-mark'));
  assert.match(await page.run(() => [...document.querySelectorAll('.cu-row')].find((row) => row.textContent.includes('canoe')).textContent), /From description/);
  assert.equal(await page.run(() => [...document.querySelectorAll('.cu-row')].find((row) => row.textContent.includes('tide gauge')).querySelector('.cu-gist')), null, 'a post is its own words');

  // Folding a section keeps its header and sentences, hides its rows, and is kept for the next visit.
  const fold = '.cu-group[aria-label="Tideline"] .cu-fold';
  const shape = (on) => on.run(() => {
    const group = document.querySelector('.cu-group[aria-label="Tideline"]');
    return [group.querySelector('.cu-fold').getAttribute('aria-expanded'), group.querySelectorAll('.cu-row').length, Boolean(group.querySelector('.cu-week')), group.querySelector('.cu-src .cu-mute').textContent];
  });
  await page.click(fold);
  await page.until(() => !document.querySelector('.cu-group[aria-label="Tideline"] .cu-row'));
  assert.deepEqual(await shape(page), ['false', 0, true, '2 new']);
  assert.equal(await page.run(() => document.activeElement.dataset.group), 'tideline', 'the header keeps the keyboard');
  if (shots) await page.picture(path.join(shots, 'folded-one-dark.png'));
  await app.until(async () => (await app.call('items')).modules.sources.catchUpFolded?.length === 1);
  const later = await open();
  await later.click('[data-action="catch-up"]');
  await later.until(() => document.querySelector('.cu-week'));
  assert.equal((await shape(later))[0], 'false');
  await later.click('[data-action="catch-up-fold-all"][data-on="true"]');
  await later.until(() => !document.querySelector('.cu-row'));
  assert.equal(await later.run(() => document.querySelectorAll('.cu-group').length), 4);
  if (shots) await later.picture(path.join(shots, 'folded-all-dark.png'));
  await later.click('[data-action="catch-up-fold-all"][data-on="false"]');
  await later.until(() => document.querySelectorAll('.cu-row').length === 6);
  await later.call('Page.close');
  await app.until(async () => !(await app.call('items')).modules.sources.catchUpFolded);
  // Back to the first tab. A tab that stays in view looks again only at its next regular turn, up to a minute on, and
  // headless Chrome never hides one, so it is told what a browser tells a tab that the person returns to.
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() => document.querySelector('.cu-group[aria-label="Tideline"] .cu-row'));

  await choose(page, 'canoe');
  await page.until(() => document.querySelector('.detail-col .cu-chapters li'));
  assert.equal(await page.run(() => document.querySelectorAll('.detail-col .cu-chapters li').length), 4);
  // The longer summary is the app's own, asked for by the person. Where one is present, its points stand here.
  assert.equal(await page.run(() => document.querySelector('.detail-col .cu-say')), null);
  await page.click('.detail-col [data-action="summary-open"]');
  await page.click('.detail-col [data-action="summary-longer"]');
  await app.until(async () => (await app.call('items')).items.find((item) => item.title.includes('canoe'))?.contextSummary?.points?.length);
  await picture('normal', { arrange: async (other) => { await choose(other, 'canoe'); await other.until(() => document.querySelector('.detail-col .cu-say li') && document.querySelector('.detail-col .cu-chapters li'));
    // The video stands above its words: the pane is scrolled to what Catch up adds.
    await new Promise((resolve) => setTimeout(resolve, 600));
    await other.run(() => document.querySelector('.detail-col .cu-say').scrollIntoView({ block: 'center' }));
  } });
  await app.call('layout/change', { theme: 'black' });

  // Done, then Undo: the row goes, the next one is selected, and it comes back.
  await choose(page, 'How a lock works at night');
  await press(page, 'e');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '5');
  assert.equal(await selected(page), 'The chandler who stayed');
  await press(page, 'z');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '6');
  assert.equal(await selected(page), 'How a lock works at night');

  // Up next, with an Undo the queue itself does not have. A poll that left before the press and lands after the server
  // has answered it knows nothing of it, and must not take it back. The poll is held here until then.
  await page.run(() => {
    const real = window.fetch;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    window.__held = 0;
    window.__release = () => { window.fetch = real; release(); };
    window.fetch = async (url, init) => {
      const answer = await real(url, init);
      if (String(url).includes('/api/reading/queue')) window.__queued = true;
      if (/\/api\/items(\?|$)/.test(String(url))) { window.__held += 1; await gate; }
      return answer;
    };
  });
  // Something for the poll to bring.
  await app.call('layout/change', { theme: 'light' });
  await page.until(() => window.__held > 0);
  await press(page, 'u');
  await page.until(() => window.__queued && document.querySelector('.cu-count')?.textContent === '5');
  // Every number the badge shows from now on: a later poll would put a wrong one right again within a moment.
  await page.run(() => {
    window.__counts = [];
    new MutationObserver(() => window.__counts.push(document.querySelector('.cu-count')?.textContent)).observe(document.body, { subtree: true, childList: true, characterData: true });
    window.__release();
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(await page.run(() => window.__counts.filter((count) => count && count !== '5')), [], 'the late poll did not take it back');
  await app.call('layout/change', { theme: 'black' });
  await press(page, 'z');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '6');

  await press(page, 'j');
  assert.equal(await selected(page), 'The chandler who stayed');
  await press(page, 'b');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '5');
  await press(page, 'z');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '6');

  // All done for one source, and back.
  await page.click('[data-action="catch-up-done"][data-key="tideline"]');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '4');
  await press(page, 'z');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '6');

  // A choice each way, then everything: the end.
  await choose(page, 'How a lock works at night');
  await press(page, 'u');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '5');
  await press(page, 'b');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '4');
  await page.click('.cu-foot [data-action="catch-up-done"]');
  await has(page, 'You are caught up');
  assert.equal(await badge(page), '');
  await has(page, '1 saved, 1 in Up next, 4 done.');
  if (shots) await page.picture(path.join(shots, 'caught-up-just-finished-dark.png'));
  const again = await open();
  await again.click('[data-action="catch-up"]');
  await has(again, 'You are caught up');
  await picture('caught-up');
  await app.call('layout/change', { theme: 'black' });

  // Undo last takes the finish back with the items.
  await page.click('.cu-end [data-action="undo"]');
  await page.until(() => document.querySelector('.cu-count')?.textContent === '4');
  await page.click('.cu-foot [data-action="catch-up-done"]');
  await has(page, 'You are caught up');

  // A busy morning: the newest in full, the next as a title, the rest behind "N more".
  await new Promise((resolve) => setTimeout(resolve, 500));
  await app.add(BUSY);
  const busy = await open();
  await busy.until(() => document.querySelector('.cu-count')?.textContent === '24');
  await busy.click('[data-action="catch-up"]');
  await busy.until(() => document.querySelector('.cu-group'));
  assert.equal(await busy.run(() => document.querySelectorAll('.cu-row').length), 4);
  assert.equal(await busy.run(() => document.querySelectorAll('.cu-next').length), 4);
  await has(busy, '4 more');
  await has(busy, 'in full.');
  await busy.click('.cu-more');
  await busy.until(() => document.querySelectorAll('.cu-row').length === 9);
  await picture('busy');

  // One busy source: the two worth the time first, in full and saying why, the rest behind "N more". All still counted.
  await app.add(Array.from({ length: 4 }, (_, n) => ({ ...BUSY[12], title: `Harbour briefing number ${n + 7}`, h: (n + 7) * 7 * MINUTE })), 200);
  const full = await open();
  await full.until(() => document.querySelector('.cu-count')?.textContent === '28');
  await full.click('[data-action="catch-up"]');
  // What was written before the last four came stays until the new answer is here.
  await full.until(() => document.querySelectorAll('.cu-why').length === 2);
  const tideline = () => full.run(() => {
    const group = document.querySelector('.cu-group[aria-label="Tideline"]');
    return {
      count: group.querySelector('.cu-src .cu-mute').textContent, all: group.querySelector('.cu-src .cu-link').textContent.trim(),
      rows: [...group.querySelectorAll('.cu-row')].map((row) => [row.querySelector('.cu-title').textContent, row.querySelector('.cu-why')?.textContent || '']),
      lines: group.querySelectorAll('.cu-next').length, more: group.querySelector('.cu-more')?.textContent.trim() || '',
    };
  });
  assert.deepEqual(await tideline(), {
    count: '10 new', all: 'All 10 done', lines: 0, more: '8 more',
    rows: [['Harbour briefing number 4', 'Worth your time: adds the tide times'], ['Harbour briefing number 9', 'Worth your time: the repairs still to do']],
  });
  await picture('busy-source', { arrange: async (other) => {
    await other.until(() => document.querySelectorAll('.cu-why').length === 2);
    await other.run(() => document.querySelector('.cu-group[aria-label="Tideline"]').scrollIntoView({ block: 'start' }));
  } });
  await app.call('layout/change', { theme: 'black' });
  await full.click('.cu-group[aria-label="Tideline"] .cu-more');
  await full.until(() => document.querySelectorAll('.cu-group[aria-label="Tideline"] .cu-row').length === 10);
  assert.deepEqual((await tideline()).rows.slice(0, 4).map(([title]) => title.slice(-1)), ['4', '9', '1', '2'], 'then the rest in time order');

  // Smaller windows keep inside their width.
  for (const size of [{ width: 1280, height: 740 }, { width: 390, height: 844, isPhone: true }]) {
    const small = await open(size);
    await small.click('[data-action="catch-up"]');
    await small.until(() => document.querySelector('.cu-group'));
    assert.ok(await small.run(() => document.documentElement.scrollWidth <= innerWidth + 1), `${size.width} px`);
    if (shots) await small.picture(path.join(shots, `busy-${size.width}.png`));
  }
});
