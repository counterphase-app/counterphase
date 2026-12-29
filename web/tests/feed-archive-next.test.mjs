import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { CLAUDE } from './server-ai-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function buildFeedXml({ title, count, prefix, offsetMin = 0, enclosure = false }) {
  const now = Date.now();
  const items = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const pub = new Date(now - (offsetMin + n * 35) * 60_000).toUTCString();
    const audio = enclosure ? `<enclosure url="https://feed.example/audio-${n}.mp3" length="123456" type="audio/mpeg" />` : '';
    return `<item><title>${prefix} ${n}: Synthetic story about topic ${n % 5}</title><link>https://feed.example/${prefix.toLowerCase()}-${n}</link><guid>${prefix.toLowerCase()}-${n}</guid><pubDate>${pub}</pubDate><description>Synthetic body for ${prefix} ${n} with enough text for list and card layout.</description>${audio}</item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${title}</title><link>https://feed.example</link><description>Synthetic</description>${items}</channel></rss>`;
}

async function startFeedApp(t, { holdSecondFeed = false } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-feed-archive-'));
  const rssArticles = buildFeedXml({ title: 'Synthetic Daily', count: 24, prefix: 'Story' });
  const rssDelayed = buildFeedXml({ title: 'Late Wire', count: 6, prefix: 'Late', offsetMin: 5 });
  const rssPodcasts = buildFeedXml({ title: 'Harbour Radio', count: 6, prefix: 'Episode', offsetMin: 10, enclosure: true });

  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: CLAUDE,
    interests: { status: 'chosen', topics: ['topic 0', 'topic 1'] },
    accounts: 'later',
    feeds: [
      { url: 'https://feed.example/articles.xml', title: 'Synthetic Daily' },
      { url: 'https://feed.example/late.xml', title: 'Late Wire' },
      { url: 'https://feed.example/podcast.xml', title: 'Harbour Radio' },
    ],
  });

  let releaseLateSort;
  const lateGate = new Promise((r) => { releaseLateSort = r; });
  let holding = holdSecondFeed;

  const aiMod = createAiModule({
    askClaude: async (request) => {
      const parsed = JSON.parse(request.prompt);
      const batch = parsed.items || [];
      if (holding && batch.some(({ title }) => String(title || '').startsWith('Late '))) {
        await lateGate;
      }
      return {
        tokens: [100, 50],
        text: JSON.stringify({
          items: batch.map(({ n, title }) => {
            const m = /Story (\d+)/.exec(title || '');
            if (m) {
              const idx = Number(m[1]);
              if ([2, 9, 17].includes(idx)) return { n, importance: 90 - (idx % 10), why: `Lead pick #${idx}` };
              if ([4, 11, 14, 19, 22, 24].includes(idx)) return { n, importance: 60 - (idx % 10), why: `Worth knowing #${idx}` };
              if (idx % 2 === 0) return { n, importance: 45, why: `Other good choice #${idx}` };
              return { n, importance: 15 };
            }
            if (String(title || '').startsWith('Late ')) return { n, importance: 88, why: 'Breaking late pick' };
            return { n, importance: 50, why: 'Episode pick' };
          }),
          events: [],
        }),
      };
    },
    credentials: fakeCredentials(),
    platform: 'darwin',
    tickMs: 50,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
    maxBatch: 6,
    detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }], local: [] }),
  });

  const kept = MODULES.filter(({ id }) => !['ai', 'mail', 'calendar', 'phone'].includes(id));
  const server = await startServer({
    dataDir,
    port: 0,
    modules: [...kept, aiMod],
    fetchFn: async (url) => {
      const u = String(url);
      const body = u.includes('late.xml') ? rssDelayed : u.includes('podcast.xml') ? rssPodcasts : rssArticles;
      return { status: 200, url: u, headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(body) };
    },
  });
  const origin = new URL(server.url).origin;
  const session = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': new URL(server.url).hash.slice('#cap='.length) },
  }).then((r) => r.json());
  const call = (p, b) => fetch(`${origin}/api/${p}`, {
    method: b ? 'POST' : 'GET',
    headers: { Origin: origin, 'X-Counterphase-Token': session.token, ...(b ? { 'Content-Type': 'application/json' } : {}) },
    ...(b ? { body: JSON.stringify(b) } : {}),
  }).then((r) => r.json());

  t.after(async () => {
    holding = false;
    releaseLateSort?.();
    await server.close();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });

  await call('refresh', {});
  for (let i = 0; i < 80; i += 1) {
    const s = await call('items');
    const sortedStories = (s.items || []).filter((x) => x.title?.startsWith('Story ') && x.feedPlace).length;
    if (sortedStories >= 20) break;
    await pause(100);
  }

  return {
    origin,
    token: session.token,
    call,
    releaseLateSort: () => {
      holding = false;
      releaseLateSort?.();
    },
  };
}

const visibleFeedRows = (page) => page.run(() => {
  const s = document.querySelector('.feed-col .lst') || document.querySelector('.feed-col');
  const rows = [...document.querySelectorAll('[data-part="list"] [data-feed-type][data-id]')]
    .filter((el) => !el.closest('details:not([open])') && el.getClientRects().length)
    .map((el) => ({
      id: el.dataset.id,
      title: el.querySelector('h3')?.textContent?.trim() || el.textContent.replace(/\s+/g, ' ').trim().slice(0, 60),
      height: Math.round(el.getBoundingClientRect().height),
      inDetails: el.closest('details')?.dataset.remember || '',
    }));
  const sel = document.querySelector('[data-part="list"] [data-feed-type].on, [data-part="list"] .item-card.is-selected');
  return {
    scrollTop: Math.round(s?.scrollTop || 0),
    selectedId: sel?.dataset.id || null,
    rows,
    moreOpen: Boolean(document.querySelector('.priority-more')?.open),
    lowerOpen: Boolean(document.querySelector('.priority-lower')?.open),
  };
});

async function archiveAndVerify(page, target, expected, label, { allowDetailsChange = false } = {}) {
  await page.run((id) => {
    document.querySelector(`[data-part="list"] [data-feed-type][data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
  }, target.id);
  await pause(100);
  await page.click(`[data-part="list"] [data-feed-type][data-id="${target.id}"] [data-action="select-item"]`);
  await page.until((id) => {
    const sel = document.querySelector('[data-part="list"] [data-feed-type].on, [data-part="list"] .item-card.is-selected');
    return sel?.dataset.id === id;
  }, target.id);
  await pause(120);
  const pre = await visibleFeedRows(page);
  await page.press('e');
  await page.until((id) => !document.querySelector(`[data-part="list"] [data-feed-type][data-id="${id}"]`), target.id);
  await pause(300);
  const post = await visibleFeedRows(page);
  assert.equal(post.selectedId, expected.id, `${label}: expected "${expected.title}", got "${post.rows.find((r) => r.id === post.selectedId)?.title || post.selectedId}"`);
  assert.ok(Math.abs(post.scrollTop - pre.scrollTop) <= target.height + 100, `${label}: scrollTop jumped (${pre.scrollTop} -> ${post.scrollTop}, h=${target.height})`);
  if (!allowDetailsChange) {
    assert.equal(post.moreOpen, pre.moreOpen, `${label}: Other good choices fold unexpectedly changed`);
    assert.equal(post.lowerOpen, pre.lowerOpen, `${label}: Lower priority fold unexpectedly changed`);
  }
}

test('Feed Priority (Cards & List): E selects the exact next row in screen order across every section without jumping into closed folds, even while sorting delivers live results', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const app = await startFeedApp(t, { holdSecondFeed: true });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, {
    width: 1280,
    height: 720,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}');`,
  });
  try {
    await page.until(() => document.querySelector('.priority-list h2.g1') && document.querySelector('.priority-more'), undefined, 20_000);
    await pause(300);

    // 1. Cards view: archive first lead in Don't miss -> selects 2nd lead (NOT an item in another section)
    await page.click('[data-action="feed-presentation"][data-view="cards"]').catch(() => {});
    await pause(200);
    let st = await visibleFeedRows(page);
    await archiveAndVerify(page, st.rows[0], st.rows[1], 'Cards: Don’t miss lead 1');

    // Release live sorting right before archiving in Worth knowing so sort results land during E!
    app.releaseLateSort();
    st = await visibleFeedRows(page);
    const topRows = st.rows.filter((r) => !r.inDetails);
    const midIdx = Math.min(3, topRows.length - 2);
    await archiveAndVerify(page, topRows[midIdx], topRows[midIdx + 1], 'Cards: Worth knowing while live sort delivers');

    // 2. Switch to List view: test last row of Worth knowing (when Other good choices is closed, moves UP instead of opening closed fold!)
    await page.click('[data-action="feed-presentation"][data-view="list"]');
    await pause(250);
    st = await visibleFeedRows(page);
    const visibleBeforeFolds = await page.run(() => {
      const more = document.querySelector('.priority-more');
      const all = [...document.querySelectorAll('[data-part="list"] [data-feed-type][data-id]')]
        .filter((el) => !el.closest('details:not([open])') && el.getClientRects().length);
      return all.filter((el) => !more || (el.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING))
        .map((el) => ({ id: el.dataset.id, title: el.querySelector('h3')?.textContent?.trim() || '', height: Math.round(el.getBoundingClientRect().height) }));
    });
    assert.ok(visibleBeforeFolds.length >= 2, 'at least 2 rows above closed Other good choices');
    await archiveAndVerify(
      page,
      visibleBeforeFolds.at(-1),
      visibleBeforeFolds.at(-2),
      'List: last row before closed Other good choices selects row above and leaves fold closed',
    );

    // 3. Expand Other good choices and archive inside it (scrolled)
    await page.run(() => {
      const d = document.querySelector('.priority-more');
      if (d && !d.open) d.querySelector('summary')?.click();
    });
    await pause(200);
    st = await visibleFeedRows(page);
    const inMore = st.rows.filter((r) => r.inDetails === 'feed-show-more');
    assert.ok(inMore.length >= 2, 'at least 2 rows in Other good choices');
    await archiveAndVerify(page, inMore[0], inMore[1], 'List: inside expanded Other good choices');

    // 4. Expand Lower priority and archive inside it (scrolled)
    await page.run(() => {
      const d = document.querySelector('.priority-lower');
      if (d && !d.open) d.querySelector('summary')?.click();
    });
    await pause(200);
    st = await visibleFeedRows(page);
    const inLower = st.rows.filter((r) => r.inDetails === 'feed-lower-priority');
    assert.ok(inLower.length >= 2, 'at least 2 rows in Lower priority');
    await archiveAndVerify(page, inLower[0], inLower[1], 'List: inside expanded Lower priority');

    // 5. Read tab (scrolled list)
    await page.click('[data-action="set-section"][data-section="reading"], [data-feed-tab="reading"], a[href="/reading"]').catch(async () => {
      await page.run(() => {
        const btn = [...document.querySelectorAll('.pills button, [role="tablist"] button, .feed-tabs button')].find((b) => b.textContent.trim() === 'Read');
        btn?.click();
      });
    });
    await page.until(() => document.querySelectorAll('[data-part="list"] [data-feed-type][data-id]').length >= 4, undefined, 10_000);
    await pause(200);
    st = await visibleFeedRows(page);
    await archiveAndVerify(page, st.rows[2], st.rows[3], 'Read tab: middle row', { allowDetailsChange: true });

    // 6. Listen & watch tab
    await page.run(() => {
      const btn = [...document.querySelectorAll('.pills button, [role="tablist"] button, .feed-tabs button')].find((b) => b.textContent.includes('Listen'));
      btn?.click();
    });
    await page.until(() => document.querySelectorAll('[data-part="list"] [data-feed-type][data-id]').length >= 3, undefined, 10_000);
    await pause(200);
    st = await visibleFeedRows(page);
    await archiveAndVerify(page, st.rows[1], st.rows[2], 'Listen & watch tab: row 2', { allowDetailsChange: true });
  } finally {
    await page.close();
  }
});
