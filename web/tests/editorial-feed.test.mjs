import assert from 'node:assert/strict';
import test from 'node:test';

import layout from '../server/modules/layout/index.mjs';
import { renderEditorialFeed } from '../src/places/feed/editorial.js';
import { groupVisibleItems } from '../src/shared/lists.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startServer } from '../server/run-server.mjs';
import { FEED, openPaper, paper } from './server-reading-helpers.mjs';

const story = (id, fields = {}) => ({
  id, title: `Story ${id}`, status: 'active', kind: 'reading', author: 'Writer',
  body: 'Synthetic article text.', sourceLabel: 'Synthetic Review', avatarTone: 'world', avatarInitials: 'SR',
  timestampLabel: 'Today, 09:00', publishedAt: 10, ...fields,
});

function render(items, overrides = {}) {
  const state = {
    place: { id: 'feed' }, section: 'feed', statusFilter: 'active', query: '',
    view: { folded: [], whole: [], density: {} }, podcast: {}, isServerMode: true,
    items, felt: {}, feed: { moreGrouping: 'source' }, server: { ask: {} },
    ...overrides,
  };
  const groups = groupVisibleItems(state.section, state.statusFilter, items, state.interestMatchesById, state.feed)
    .map((group) => ({ ...group, dropSection: group.feedTier === 'forYou' ? 'for-you' : 'more' }));
  return renderEditorialFeed(state, groups);
}

test('editorial Feed uses ranked picks, real media and existing actions', () => {
  const lead = story('lead', { hasPicture: true, forYouPick: true, why: 'You often save items about mountain railways.', whyLearnt: true });
  const next = story('next', {
    kind: 'podcast', forYouPick: true, sourceLabel: 'Synthetic Radio',
    durationSec: 1200, media: { url: 'https://example.test/synthetic.mp3' },
  });
  const rest = Array.from({ length: 5 }, (_, index) => story(`other-${index}`, { publishedAt: index }));
  const html = render([lead, next, ...rest, story('low', { lowered: true })]);
  assert.match(html, /editorial-lead[^>]*id="item-lead"/);
  assert.match(html, /data-picture="lead" data-size="large"/);
  assert.match(html, /You often save items about mountain railways/);
  assert.match(html, /Up next/);
  assert.match(html, /data-action="save" data-id="lead"/);
  assert.match(html, /Podcast · 20 min/);
  assert.match(html, /data-action="pod-play" data-id="next"/);
  assert.match(html, /data-drop-section="for-you" draggable="true"/);
  assert.match(html, /data-action="for-you-tell-agent"/);
  assert.match(html, /Everything else/);
  assert.match(html, /data-menu="feedGrouping"/);
  assert.match(html, /data-action="toggle-more-group" data-id="source:synthetic review"/);
  assert.equal([...html.matchAll(/id="item-lead"/g)].length, 1);
  assert.doesNotMatch(html, /id="item-low"/);

  const regrouped = render([lead, next, ...rest], { feed: { moreGrouping: 'type', openMoreGroups: ['type:reading'] } });
  assert.match(regrouped, /data-more-group="type:reading"/);
  assert.match(regrouped, /id="item-other-0"/);
  assert.equal([...regrouped.matchAll(/id="item-lead"/g)].length, 1);
});

test('private and generic reasons stay out of the lead, and unavailable Ask is hidden', () => {
  const generic = story('lead', { why: 'You follow this writer.' });
  assert.doesNotMatch(render([generic]), /You follow|class="why"/);
  const item = { ...generic, private: true, hasPicture: true, why: 'Private reason' };
  const html = render([item], { isReadOnly: true });
  assert.match(html, /item-lead/);
  assert.doesNotMatch(html, /Private reason|data-picture="lead"|data-action="save"|data-action="for-you-tell-agent"|draggable="true"/);
  assert.doesNotMatch(render([generic], { server: {} }), /for-you-tell-agent/);
});

test('the lead shows a prepared summary and uses real media when available', () => {
  const lead = story('lead', { summaryBy: 'Synthetic agent', gist: 'A prepared summary about the new device.' });
  assert.match(render([lead]), /item-gist">A prepared summary/);
  assert.doesNotMatch(render([lead]), /editorial-lead-art|data-size="large"/);
  assert.match(render([{ ...lead, hasPicture: true }]), /data-picture="lead" data-size="large"/);
});

test('related coverage connects specific subjects across sources and excludes unavailable or duplicate stories', () => {
  const lead = story('lead', {
    title: 'A first look at iPhone Duo', sourceLabel: 'Hardware Journal',
    forYouPick: true, subjects: ['iPhone Duo'], chips: [{ label: 'Tech news', tone: 'grey' }],
  });
  const substack = story('letter', { title: 'What Apple is testing', sourceLabel: 'Display Notes',
    subjects: ['iPhone Duo'], forYouPick: true, sourceUrl: 'https://example.test/letter?utm_source=feed' });
  const x = story('x', { title: 'A thinner hinge', gist: 'The iPhone Duo could fold flat.',
    kind: 'social', extra: { network: 'x' }, sourceLabel: 'Display Lab' });
  const mastodon = story('mastodon', { title: 'Supplier details', kind: 'social',
    extra: { network: 'mastodon' }, sourceLabel: 'Hardware Desk', groupLead: 'lead' });
  const possible = [
    lead, substack, x, mastodon,
    story('duplicate', { ...substack, id: 'duplicate', title: 'Syndicated newsletter',
      sourceLabel: 'Reprint', sourceUrl: 'https://example.test/letter#top' }),
    story('broad', { title: 'Another tech story', sourceLabel: 'Press', chips: lead.chips, subjects: ['iPhone'] }),
    story('private', { ...x, id: 'private', private: true, sourceLabel: 'Private' }),
    story('no-ai', { ...x, id: 'no-ai', localLabel: { localOnly: true } }),
    story('disabled', { ...x, id: 'disabled', module: 'synthetic-off' }),
    story('hidden', { ...x, id: 'hidden', hiddenBy: 'rule' }),
    story('hidden-topic', { ...x, id: 'hidden-topic' }),
  ];
  const html = render(possible, {
    chosen: { modules: [{ id: 'synthetic-off', on: false }] },
    feed: { hiddenTopicItemIds: ['hidden-topic'] },
  });
  const coverage = html.match(/<div class="editorial-related">[\s\S]*?<\/ul>/)?.[0];
  assert.ok(coverage);
  assert.match(coverage, /data-id="letter"[\s\S]*Display Notes[\s\S]*Both cover iPhone Duo/);
  assert.match(coverage, /data-id="x"[\s\S]*X · Display Lab/);
  assert.match(coverage, /data-id="mastodon"[\s\S]*Mastodon · Hardware Desk[\s\S]*Same event/);
  assert.doesNotMatch(html, /id="item-(?:letter|x|mastodon)"/);

  const excluded = render(possible.filter(({ id }) => !['letter', 'x', 'mastodon', 'duplicate'].includes(id)), {
    chosen: { modules: [{ id: 'synthetic-off', on: false }] },
    feed: { hiddenTopicItemIds: ['hidden-topic'] },
  });
  assert.doesNotMatch(excluded, /Related coverage/);
});

test('search, topics, reader and other looks stay on their existing paths', () => {
  const items = [story('lead')];
  for (const overrides of [
    { query: 'story' }, { statusFilter: 'done' }, { mobileDetailOpen: true },
    { openedId: 'lead', selectedId: 'lead' }, { feed: { topic: { ids: ['lead'] } } }, { section: 'reading' },
    { flow: { desktopLook: 'cards' } }, { flow: { isPhone: true, phoneLook: 'flow' } },
  ]) assert.equal(render(items, overrides), '');
});

test('personal picks precede general rankings in edition order, with manual tiers and grouping intact', () => {
  const general = Array.from({ length: 5 }, (_, index) => story(`general-${index}`, {
    priority: 'lifted', sourceLabel: `Journal ${index}`, why: 'Matches your reading picks',
  }));
  const items = [
    ...general,
    story('manual', { sectionChoice: 'for-you', lowered: true }),
    story('learnt', { whyLearnt: true, why: 'You often read items about orchards.' }),
    story('topic', { forYouPick: true }),
    story('starred', { author: 'Starred Writer' }),
    story('manual-more', { sectionChoice: 'more', forYouPick: true, priority: 'lifted' }),
    story('ordinary'),
  ];
  const html = render(items, {
    view: { folded: [], whole: ['feed:matters'], density: {} },
    interestMatchesById: new Map([['topic', { matchedInterests: [{ interest: 'orchards' }] }]]),
    feed: {
      edition: { first: items.slice(0, -2).map(({ id }) => id) },
      favourites: ['Starred Writer'], moreGrouping: 'type', openMoreGroups: ['type:reading'],
    },
  });
  assert.match(html, /editorial-lead[^>]*id="item-manual"/);
  const queue = html.slice(html.indexOf('id="editorial-next"'), html.indexOf('class="groups editorial-rest"'));
  assert.deepEqual([...queue.matchAll(/id="item-([^"]+)"/g)].map(([, id]) => id), ['starred', 'learnt', 'topic', 'general-0']);
  assert.match(queue, /You starred Starred Writer/);
  assert.match(queue, /Matches your interest in orchards/);
  assert.match(html, /Worth your time[\s\S]*item-general-1[\s\S]*Everything else[\s\S]*item-manual-more/);
  assert.doesNotMatch(html, /Matches your reading picks/);
});

test('empty and sparse Feed avoid an empty queue and preserve explicit More placement', () => {
  assert.equal(render([], { server: {} }), '');
  const html = render([story('recent')]);
  assert.match(html, /editorial-lead[^>]*id="item-recent"/);
  assert.doesNotMatch(html, /Up next|Worth your time|class="why"/);
  const manual = render([story('manual', { sectionChoice: 'more', forYouPick: true })], {
    feed: { moreGrouping: 'latest' },
  });
  assert.match(manual, /Everything else[\s\S]*item-manual/);
  assert.doesNotMatch(manual, /editorial-lead|Up next|Worth your time/);
});

test('large Feed shelves count and cap the stories left after the lead and queue', () => {
  const ranked = Array.from({ length: 100 }, (_, index) => story(`ranked-${index}`, {
    priority: 'lifted', sourceLabel: `Journal ${index}`,
  }));
  const latest = Array.from({ length: 151 }, (_, index) => story(`recent-${index}`, {
    publishedAt: 200 - index,
  }));
  const html = render([...ranked, ...latest], { feed: { moreGrouping: 'latest' } });
  const shelf = html.slice(html.indexOf('aria-label="Worth your time"'), html.indexOf('aria-label="Everything else"'));
  assert.match(shelf, /group-count">95</);
  assert.match(shelf, /Show 90 more/);
  assert.deepEqual([...shelf.matchAll(/id="item-(ranked-\d+)"/g)].map(([, id]) => id), ranked.slice(5, 10).map(({ id }) => id));
  assert.match(html, /aria-label="Everything else"[\s\S]*group-count">151</);
  assert.match(html, /aria-label="Everything else"[\s\S]*id="item-recent-0"/);
});

test('editorial Feed renders ranked synthetic articles at desktop and phone widths', { skip: NO_BROWSER }, async (t) => {
  const fixture = await openPaper(t, {
    entries: [{ id: 'general', title: 'General story' }, { id: 'personal', title: 'Orchard story' },
      { id: 'next', title: 'Orchard seed story' }, { id: 'recent', title: 'Recent story' },
      { id: 'related', title: 'Rootstock report' }],
    modules: [layout, {
      id: 'synthetic-rank',
      async start() {
        return { decorate: (items) => items.map((item) => {
          if (item.title === 'Rootstock report') {
            return { ...item, subjects: ['Apple rootstock'], sourceLabel: 'Plant Review' };
          }
          if (item.title === 'General story') return { ...item, priority: 'lifted' };
          if (['Orchard story', 'Orchard seed story'].includes(item.title)) {
            return { ...item, sourceLabel: item.title === 'Orchard story' ? 'Orchard Weekly' : 'Seed Review', forYouPick: true, whyLearnt: true,
              why: 'You often read items about orchards.',
              ...(item.title === 'Orchard story' ? { subjects: ['Apple rootstock'], sectionChoice: 'for-you' } : {}),
              summaryBy: 'Synthetic agent', gist: 'Notes from a trial of hardy rootstock.' };
          }
          return item;
        }) };
      },
    }],
  });
  assert.equal((await fixture.person('/api/layout/change', { interests: ['Orchard'] })).status, 200);
  const { body: { items } } = await fixture.person('/api/items');
  const promoted = items.filter(item => item.title.startsWith('Orchard'));
  assert.equal((await fixture.person('/api/items/state', { changes: promoted.map(({ id }) => ({ id, pinned: true })) })).status, 200);
  const browser = await openBrowser();
  t.after(() => browser.close());
  for (const width of [1920, 1280, 390]) {
    const { url } = await startServer({ dataDir: fixture.dataDir });
    const { origin, hash } = new URL(url);
    const page = await browser.page(`${origin}/feed${hash}`, { width, height: 844 });
    await page.until(() => document.querySelector('.priority-list .pcs .pc.hero'));
    const result = await page.run(() => {
      const pcs = document.querySelector('.priority-list .g1 + .pcs');
      const hero = pcs.querySelector('.pc.hero');
      const half = pcs.querySelector('.pc.half');
      return {
        titles: [...document.querySelectorAll('.priority-list .open')].map(button => button.textContent),
        raised: [...pcs.querySelectorAll('.pc .open h3')].map(h => h.textContent),
        columns: getComputedStyle(pcs).gridTemplateColumns.split(' ').length,
        stackedAtNarrow: hero && half ? Math.abs(half.getBoundingClientRect().width - hero.getBoundingClientRect().width) < 2 : false,
        fits: document.documentElement.scrollWidth <= innerWidth,
      };
    });
    assert.ok(result.titles.some(title => title.includes('Orchard story')));
    assert.ok(result.titles.some(title => title.includes('Orchard seed story')));
    assert.deepEqual(result.raised.sort(), ['Orchard seed story', 'Orchard story']);
    assert.equal(result.columns, 2);
    if (width === 390) assert.equal(result.stackedAtNarrow, true);
    assert.equal(result.fits, true);
    const id = await page.run(() => [...document.querySelectorAll('.priority-list .open')]
      .find(button => button.textContent.includes('Orchard story')).dataset.id);
    await page.click(`[data-story-id="${id}"] [data-action="save"]`);
    // It stays where it is, with its bookmark filled, until the person puts it away.
    const bookmark = (on) => page.until((itemId, pressed) => document.querySelector(`.priority-list [data-story-id="${itemId}"] [data-action="save"]`)?.getAttribute('aria-pressed') === pressed, id, String(on));
    await bookmark(true);
    await page.until(() => document.querySelector('.toast')?.textContent.includes('Saved'));
    await page.press('z');
    await bookmark(false);
    await page.click(`.priority-list .open[data-id="${id}"]`);
    await page.until(() => document.querySelector('.detail-col')?.textContent.includes('Orchard story'));
    await page.press('f');
    await page.until(() => document.querySelector('[data-action="leave-focus"]'));
    await page.click('[data-action="leave-focus"]');

  }
});

for (const width of [1280, 390]) {
  test(`Feed keeps its edition and reader through arrivals at ${width}px`, { skip: NO_BROWSER }, async (t) => {
    const original = [
      { id: 'orchard', title: 'Restoring the community orchard', text: 'The orchard volunteers grafted new branches onto old rootstock. '.repeat(80) },
      { id: 'rail', title: 'Rail timetable consultation' },
      { id: 'radio', title: 'Garden Radio', more: '<enclosure url="https://paper.example/radio.mp3" type="audio/mpeg"/>' },
      ...Array.from({ length: 16 }, (_, i) => ({ id: `bulletin-${i}`, title: `Local bulletin ${i}` })),
    ];
    let arrivals = [];
    let ranked = false;
    const fixture = await openPaper(t, {
      pages: { [FEED.url]: () => paper([...arrivals, ...original]) },
      modules: [{
        id: 'arrival-ranking',
        async start() {
          return { decorate: (items) => items.map((item) => {
            if (item.title === original[0].title) return { ...item, forYouPick: true,
              ...(ranked ? { gist: 'New ranking summary for the orchard.', summaryBy: 'Synthetic agent' } : {}) };
            if (item.title === 'Garden Radio') return { ...item, forYouPick: true };
            if (!ranked) return item;
            if (item.title === original[1].title) return { ...item, sortOrder: -20, forYouPick: true, priority: 'lifted',
              whyLearnt: true, why: 'You often read items about rail timetables.' };
            if (item.title === 'Council votes on orchard lease') return { ...item, priority: 'lifted' };
            if (item.title === 'Local weather roundup') return { ...item, forYouPick: true };
            return item;
          }) };
        },
      }],
    });
    const browser = await openBrowser();
    t.after(() => browser.close());
    const { url } = await startServer({ dataDir: fixture.dataDir });
    const { origin, hash } = new URL(url);
    const page = await browser.page(`${origin}/feed${hash}`, { width, height: 800, before: `
      Object.defineProperties(HTMLMediaElement.prototype, {
        src: { get() { return this.fixtureSrc; }, set(value) { this.fixtureSrc = value; this.started = false; this.currentTime = 0; } },
        readyState: { get() { return this.started ? 4 : 0; } },
        paused: { get() { return !this.started; } },
        currentTime: { get() { return this.position || 0; }, set(value) { this.position = value; } },
        play: { value() { window.playingAudio = this; this.started = true; setTimeout(() => this.dispatchEvent(new Event('playing'))); return Promise.resolve(); } },
        pause: { value() { this.started = false; this.dispatchEvent(new Event('pause')); } },
      });`
    });
    await page.until(() => [...document.querySelectorAll('.priority-list .open')].some(button => button.textContent.includes('Restoring the community orchard')));
    const refreshPage = () => page.run(() => document.dispatchEvent(new Event('visibilitychange')));
    const publishArrivals = async () => {
      // Advance the synthetic source past the server's manual refresh cooldown.
      await fixture.store.recordFetch(FEED.url, null, { lastAttemptAt: Date.now() - 120_000 });
      await fixture.refresh();
      assert.ok((await fixture.titles(fixture.person)).includes(arrivals.at(-1).title));
      await refreshPage();
    };
    await page.run(() => {
      const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
      const opener = [...list.querySelectorAll('.priority-list .open')].find(button => button.textContent.includes('Restoring the community orchard'));
      opener.focus();
      list.scrollTop = 200;
      window.beforeArrival = {
        opener, top: list.scrollTop, cards: [...list.querySelectorAll('.priority-list [data-story-id]')].map((node) => node.dataset.storyId),
      };
    });
    arrivals = [{ id: 'weather', title: 'Local weather roundup', hoursAgo: 0 }];
    await publishArrivals();
    await page.until(() => document.querySelector('[data-action="show-new-in-feed"]')?.textContent.includes('1 new item'));
    assert.deepEqual(await page.run(() => {
      const list = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
      const before = window.beforeArrival;
      return {
        focused: document.activeElement === before.opener,
        scrolled: before.top > 0 && list.scrollTop === before.top,
        sameCards: JSON.stringify([...list.querySelectorAll('.priority-list [data-story-id]')].map((node) => node.dataset.storyId)) === JSON.stringify(before.cards),
        quiet: document.querySelector('[data-action="view-next-feed-arrival"]').disabled,
      };
    }), { focused: true, scrolled: true, sameCards: true, quiet: true });

    const radio = await page.run(() => [...document.querySelectorAll('.priority-list .open')].find(button => button.textContent.includes('Garden Radio'))?.dataset.id);
    await page.click(`.priority-list .open[data-id="${radio}"]`);
    await page.click(`.detail-col [data-action="pod-play"][data-id="${radio}"]`);
    await page.until(() => Boolean(window.playingAudio?.started));
    if (width <= 860) await page.click('.detail-col [data-action="close-detail"]');
    await page.run(() => {
      window.playingAudio.currentTime = 42;
      [...document.querySelectorAll('.priority-list .open')].find(button => button.textContent.includes('Restoring the community orchard')).click();
    });
    await page.until(() => document.querySelector('.reader-in')?.textContent.includes('grafted new branches'));
    // A newly opened item is put at its top in the next frame.
    await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50)))));
    await page.run(() => {
      const reader = document.querySelector('.reader-in');
      const paragraph = [...reader.querySelectorAll('p')].find((node) => node.textContent.includes('grafted new branches'));
      const range = document.createRange();
      reader.focus();
      range.setStart(paragraph.firstChild, 4);
      range.setEnd(paragraph.firstChild, 28);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const pane = reader.closest('.detail-col');
      pane.scrollTop = 220;
      window.beforeRank = { reader, text: getSelection().toString(), pane, top: pane.scrollTop, audio: window.playingAudio };
    });
    ranked = true;
    arrivals.push({ id: 'lease', title: 'Council votes on orchard lease', hoursAgo: 0 });
    await publishArrivals();
    await page.until(() => document.querySelector('[data-action="view-next-feed-arrival"]:enabled'));
    assert.deepEqual(await page.run(() => {
      const { reader, pane, text, top, audio } = window.beforeRank;
      return {
        sameReader: document.querySelector('.reader-in') === reader,
        focused: document.activeElement === reader,
        sameSummary: !reader.textContent.includes('New ranking summary for the orchard.'),
        selected: text.length > 0 && getSelection().toString() === text,
        scrolled: top > 0 && pane.scrollTop === top,
        playing: window.playingAudio === audio && !audio.paused && audio.currentTime === 42,
        waiting: document.querySelector('[data-action="view-next-feed-arrival"]').ariaLabel,
      };
    }), { sameReader: true, focused: true, sameSummary: true, selected: true, scrolled: true, playing: true, waiting: 'View next important new item (1 item waiting)' });

    if (width <= 860) await page.run(() => document.querySelector('.detail-col [data-action="close-detail"]').click());
    await page.until(() => [...document.querySelectorAll('.priority-list .open')].some(button => button.textContent.includes('Restoring the community orchard')));
    assert.equal(await page.run(() => [...document.querySelectorAll('.priority-list [data-story-id]')].some((entry) => entry.textContent.includes('Council votes on orchard lease'))), false);
    await page.run(() => document.querySelector('[data-action="view-next-feed-arrival"]').click());
    await page.until(() => document.querySelector('.detail-title')?.textContent === 'Council votes on orchard lease');
    arrivals.push({ id: 'calendar', title: 'Weekend events calendar', hoursAgo: 0 });
    await publishArrivals();
    await page.until(() => document.querySelector('[data-action="show-new-in-feed"]')?.textContent.includes('3 new items'));
    assert.equal(await page.run(() => document.querySelector('.detail-title')?.textContent), 'Council votes on orchard lease');
    if (width <= 860) await page.run(() => document.querySelector('.detail-col [data-action="close-detail"]').click());
    await page.until(() => document.querySelector('[data-action="show-new-in-feed"]'));
    await page.run(() => document.querySelector('[data-action="show-new-in-feed"]').click());
    await page.until(() => document.querySelector('.feed-col')?.textContent.includes('Local weather roundup'));
  });
}
