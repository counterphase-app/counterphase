// The header pill, Activity, the line above each list and "Update list", walked through five moments of first-run sorting
// by a fake sorter: a proxy in front of the real server that rewrites the status contract and the per-item sort states.
// Synthetic data only. Set COUNTERPHASE_SORTING_SHOTS to a folder outside the repository to keep screenshots.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { MAILS, startListWorld, STORIES } from './list-presentation-fixture.mjs';

const sizes = [[1440, 900], [390, 844]];
const palettes = [['mist', 'paper', 'Mist'], ['ink', 'black', 'Ink']];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FEED_KINDS = new Set(['reading', 'podcast', 'video', 'social']);
const tomorrowAt7 = () => new Date(new Date().setHours(24 + 7, 0, 0, 0)).getTime();

/** What the fake sorter has done by each moment. Counts follow the items: Feed has 35, Mail 31. */
function moments() {
  const feedTotal = STORIES.length;
  const mailTotal = MAILS.length;
  const feed = (state, sorted, more = {}) => ({ state, sorted, total: feedTotal, pending: feedTotal - sorted, failed: 0, windowDays: 14, sorter: 'Jev', allowance: { pool: 'decision', used: sorted, limit: 3000 }, ...more });
  const mail = (state, sorted, more = {}) => ({ state, sorted, total: mailTotal, pending: mailTotal - sorted, failed: 0, byRules: 0, windowDays: 7, sorter: 'Jev', privateAccounts: 1, ...more });
  const intelligence = (state, covered, more = {}) => ({ state, covered, visible: 12, feed: { covered, visible: 12 }, model: 'Codex', source: 'review', allowance: { pool: 'subscription', used: covered, limit: 24 }, ...more });
  const firstRun = (sorted) => ({ state: 'waitingForSorting', sorted, total: 40, feed: { sorted: Math.min(sorted, 24), total: 24 }, mail: { sorted: Math.max(0, sorted - 24), total: 16 }, waitUntil: Date.now() + 240_000 });
  return {
    started: { feedSorted: 4, mailSorted: 6, jobs: { feed: feed('working', 4), mail: mail('working', 6), intelligence: intelligence('queued', 0) }, firstRun: firstRun(10) },
    reading: { feedSorted: 12, mailSorted: 14, jobs: { feed: feed('working', 12), mail: mail('working', 14), intelligence: intelligence('working', 3) }, firstRun: firstRun(26) },
    newer: { feedSorted: 20, mailSorted: 20, jobs: { feed: feed('working', 20), mail: mail('queued', 20), intelligence: intelligence('working', 6) }, firstRun: firstRun(36) },
    limit: { feedSorted: 20, mailSorted: 20, jobs: { feed: feed('limit', 20, { reason: 'daily', resetsAt: tomorrowAt7() }), mail: mail('limit', 20, { reason: 'daily', resetsAt: tomorrowAt7() }), intelligence: intelligence('working', 8) } },
    failed: { feedSorted: 20, mailSorted: 31, jobs: { feed: feed('failed', 20, { reason: 'auth', resumesAt: null, sorter: 'Codex' }), mail: mail('done', 31), intelligence: intelligence('working', 9) } },
    done: { feedSorted: feedTotal, mailSorted: mailTotal, jobs: { feed: feed('done', feedTotal), mail: mail('done', mailTotal), intelligence: intelligence('done', 12) } },
  };
}

/** A proxy that stands for the sorter: the server's own snapshot, with the sorting status of the current moment. */
async function startFakeSorter(t, server) {
  const target = new URL(server.origin);
  const fake = { moment: null };
  const rank = (list, title) => list.findIndex((one) => one.title === title || one.subject === title);
  const rewrite = (body) => {
    const now = fake.moment;
    if (!now || !body.modules) return body;
    body.revision = `${body.revision}~${now.name}`;
    const ai = body.modules.ai ||= {};
    ai.sortingJobs = { feed: now.jobs.feed, mail: now.jobs.mail, intelligence: now.jobs.intelligence };
    ai.waiting = now.jobs.feed.pending;
    if (body.modules.mail) body.modules.mail.sorting = { ...body.modules.mail.sorting, job: now.jobs.mail };
    const edition = body.modules.brief?.edition;
    if (edition) {
      if (now.firstRun) Object.assign(edition, { state: 'waiting', firstRun: now.firstRun, paragraphs: [] });
      else {
        delete edition.firstRun;
        // The stand-in writes no Brief, so a real attempt fails after a while. These moments are about sorting only.
        if (edition.state === 'unavailable') edition.state = 'waiting';
      }
    }
    for (const item of body.items || []) {
      if (FEED_KINDS.has(item.kind)) {
        const index = rank(STORIES, item.title);
        if (index < 0) continue;
        if (index < now.feedSorted) Object.assign(item, { sortState: 'model', sortedByAgentAt: item.sortedByAgentAt || Date.now() });
        else {
          item.sortState = 'provisional';
          delete item.sortedByAgentAt;
        }
      } else if (item.kind === 'mail' && item.mail && !item.mail.isAnswered) {
        const index = rank(MAILS, item.title);
        if (index < 0) continue;
        item.mail.sortState = index < now.mailSorted ? 'model' : 'pending';
        if (index < now.mailSorted && !item.mail.group) item.mail.group = 'good';
      }
    }
    return body;
  };
  const proxy = http.createServer((req, res) => {
    const headers = { ...req.headers, host: target.host };
    if (headers.origin) headers.origin = target.origin;
    if (headers.referer) headers.referer = headers.referer.replace(/^http:\/\/[^/]+/, target.origin);
    delete headers['accept-encoding'];
    // The snapshot comes whole each time, so the moment always shows.
    const isSnapshot = req.method === 'GET' && req.url.split('?')[0] === '/api/items';
    if (isSnapshot) for (const name of Object.keys(headers)) if (/revision/i.test(name)) delete headers[name];
    const upstream = http.request({ host: target.hostname, port: target.port, path: isSnapshot ? '/api/items' : req.url, method: req.method, headers }, (answer) => {
      if (!isSnapshot || answer.statusCode !== 200) {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
        return;
      }
      const parts = [];
      answer.on('data', (part) => parts.push(part));
      answer.on('end', () => {
        const text = JSON.stringify(rewrite(JSON.parse(Buffer.concat(parts).toString('utf8'))));
        const { 'content-length': _length, ...rest } = answer.headers;
        res.writeHead(200, { ...rest, 'content-length': Buffer.byteLength(text) });
        res.end(text);
      });
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  return { origin: `http://127.0.0.1:${proxy.address().port}`, set: (name) => (fake.moment = { name, ...moments()[name] }) };
}

/** Back to the top of the list without a wheel, so the page does not take it for reading. */
const toTop = (page) => page.run(() => { for (const node of document.querySelectorAll('[data-part="list"] .sc, [data-part="list"] .feed-col')) node.scrollTop = 0; });

async function until(page, check, ...args) {
  const end = Date.now() + 15_000;
  for (;;) {
    const value = await page.run(check, ...args);
    if (value) return value;
    if (Date.now() > end) assert.fail(`Waited too long for ${check.toString().slice(0, 140)}`);
    await pause(100);
  }
}

async function choosePalette(page, theme, label) {
  if (await page.run(() => document.documentElement.dataset.theme) === theme) return;
  await until(page, () => { const menu = document.querySelector('.hd [data-menu="phone-places"]'); menu?.click(); return Boolean(menu); });
  await until(page, (name) => {
    const item = [...document.querySelectorAll('.route-design-profile [role="menuitemradio"]')].find((node) => node.textContent.includes(name));
    item?.click();
    return Boolean(item);
  }, label);
  await until(page, (expected) => document.documentElement.dataset.theme === expected, theme);
  await page.press('Escape');
}

/** What the page says about sorting. */
function readStatus() {
  const pill = document.querySelector('.hd .sp-pill');
  const box = pill?.getBoundingClientRect();
  const line = document.querySelector('[data-sorting-line]');
  const nav = document.querySelector('.hd .nav')?.getBoundingClientRect();
  const lineButton = line?.querySelector('button');
  return {
    pill: pill ? { text: pill.textContent.trim(), label: pill.getAttribute('aria-label'), width: box.width, height: box.height, labelShown: getComputedStyle(pill.querySelector('.lb')).display !== 'none', spinning: Boolean(pill.querySelector('.sp1:not(.still)')), ring: pill.querySelector('.sp-ring')?.style.getPropertyValue('--share') || null } : null,
    line: line ? { text: line.innerText.replace(/\s+/g, ' ').trim(), label: line.getAttribute('aria-label'), button: lineButton?.textContent.trim(), buttonHeight: lineButton?.getBoundingClientRect().height, bar: Boolean(line.querySelector('.sst-bar')) } : null,
    update: document.querySelector('[data-action="sorting-update-list"]')?.textContent.trim() || null,
    navCentre: nav ? Math.round(nav.left + nav.width / 2) : null,
    selected: document.querySelector('[data-part="list"] [data-action="select-item"][aria-current="true"]')?.dataset.id || null,
    unsorted: document.querySelector('.priority-unsorted h2, .item-group[data-group="new"] h2')?.textContent.replace(/\s+/g, ' ').trim() || null,
  };
}

/** The colour contrast of the line's own text against its background. */
function lineContrast() {
  const lum = (rgb) => {
    const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const line = document.querySelector('[data-sorting-line]');
  if (!line) return null;
  const bg = getComputedStyle(line).backgroundColor;
  const back = bg === 'rgba(0, 0, 0, 0)' ? getComputedStyle(line.closest('.app')).getPropertyValue('--bg') : bg;
  const toRgb = (value) => {
    if (value.startsWith('rgb')) return value;
    const digits = value.trim().replace('#', '');
    const hex = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits;
    return `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`;
  };
  return Math.min(...[...line.querySelectorAll('b, .sst-text span')].map((node) => ratio(getComputedStyle(node).color, toRgb(back))));
}

test('sorting progress walks from setup to done: pill, Activity, list line and Update list', { skip: NO_BROWSER, timeout: 600_000 }, async (t) => {
  const server = await startListWorld(t);
  const sorter = await startFakeSorter(t, server);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_SORTING_SHOTS;
  const picture = async (page, name) => { if (shots) await page.picture(path.join(shots, `${name}.png`)); };

  for (const [width, height] of sizes) for (const [palette, theme, label] of palettes) {
    await t.test(`${width}x${height} ${palette}`, async () => {
      const where = `${width} ${palette}`;
      const wide = width > 760;
      sorter.set('started');
      const page = await browser.page(null, { width, height, isDark: theme === 'black', before: `
        localStorage.clear();
        sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});` });
      try {
        // 1. Setup just finished: few sorted, the first Brief waits.
        await page.goTo(`${sorter.origin}/feed`);
        await until(page, () => document.querySelector('[data-part="list"] h2'));
        await choosePalette(page, theme, label);
        await until(page, () => document.querySelector('[data-sorting-line]'));
        let status = await page.run(readStatus);
        assert.equal(status.pill.text, 'Sorting · 10 of 66', where);
        assert.equal(status.pill.label, 'Sorting, 10 of 66 items. Open Activity');
        assert.deepEqual([status.pill.spinning, status.pill.ring], [false, '15%'], `${where}: the ring is filled by the share sorted, 10 of 66`);
        assert.ok(status.pill.height >= 44 && status.pill.width >= 44, `${where}: pill is a 44 px target`);
        assert.equal(status.pill.labelShown, wide, `${where}: the ring alone on a phone`);
        assert.equal(status.line.text, 'Sorting your Feed 4 of 35, newest first');
        assert.equal(status.line.label, 'Sorting your Feed · 4 of 35, newest first');
        assert.equal(status.line.bar, true);
        assert.doesNotMatch(status.line.text + status.pill.text, /%/);
        assert.match(status.unsorted, /^Sorting \d+ now · newest first$/);
        assert.ok(await page.run(lineContrast) >= 4.5, `${where}: line text contrast`);
        if (wide) assert.ok(Math.abs(status.navCentre - width / 2) <= 2, `${where}: navigation stays centred (${status.navCentre})`);
        await picture(page, `1-started-feed-${width}-${palette}`);
        await page.goTo(`${sorter.origin}/brief`);
        await until(page, () => document.querySelector('[data-first-run]'));
        const brief = await page.run(() => ({
          text: document.querySelector('.first-run-brief')?.innerText.replace(/\s+/g, ' '),
          wave: Boolean(document.querySelector('.first-run-brief svg')),
          buttons: [...document.querySelectorAll('.first-run-brief .edition-open button')].map((node) => node.textContent.trim()),
        }));
        assert.match(brief.text, /Your first Brief It is written once the newest items are sorted\. 10 of 40 items from the last 48 hours sorted\./, where);
        assert.ok(brief.wave, `${where}: the wave graphic stays`);
        assert.deepEqual(brief.buttons, ['Open Feed', 'Open Mail']);
        await picture(page, `1-started-brief-${width}-${palette}`);
        await page.goTo(`${sorter.origin}/mail`);
        await until(page, () => document.querySelector('[data-sorting-line="mail"]'));
        const mailLine = await page.run(() => document.querySelector('[data-sorting-line="mail"]').innerText.replace(/\s+/g, ' ').trim());
        assert.equal(mailLine, 'Sorting your inbox 6 of 31, newest first 1 private account is left out.', where);
        assert.match((await page.run(readStatus)).unsorted, /^Sorting 25 now · newest first$/, `${where}: pending mail waits`);
        await picture(page, `1-started-mail-${width}-${palette}`);

        // 2. Mid-sorting. The person selects an item; newer results wait for Update list.
        sorter.set('reading');
        await page.goTo(`${sorter.origin}/feed`);
        await until(page, () => document.querySelector('.hd .sp-pill')?.textContent.includes('26 of 66'));
        const order = () => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].map((node) => node.dataset.id).join(',');
        const pick = await page.run(() => [...document.querySelectorAll('[data-part="list"] .priority-unsorted [data-action="select-item"]')][1]?.dataset.id);
        assert.ok(pick, `${where}: an unsorted row to read`);
        await page.click(`[data-part="list"] [data-action="select-item"][data-id="${pick}"]`);
        if (!wide) {
          await until(page, () => document.querySelector('[data-mobile-detail="open"]'));
          await page.press('Escape');
          await until(page, () => document.querySelector('[data-mobile-detail="closed"]'));
        }
        await until(page, (id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.getAttribute('aria-current') === 'true', pick);
        const before = await page.run(order);
        assert.equal((await page.run(readStatus)).unsorted, 'Sorting 23 now · newest first');
        sorter.set('newer');
        await until(page, () => /newly sorted · Update list$/.test(document.querySelector('[data-action="sorting-update-list"]')?.textContent || ''));
        status = await page.run(readStatus);
        assert.equal(status.update, '8 newly sorted · Update list', where);
        assert.equal(await page.run(order), before, `${where}: the list keeps its place while it is read`);
        assert.equal(status.unsorted, 'Sorting 15 now · 8 sorted, waiting for Update list');
        assert.equal(status.selected, pick, `${where}: the selection stays`);
        assert.equal(status.pill.text, 'Sorting · 40 of 66');
        assert.equal(await page.run(() => document.querySelector('.sorting-news [data-news="polite"]')?.textContent), '8 newly sorted. Update list to see them.');
        assert.ok(await page.run(() => {
          const button = document.querySelector('[data-action="sorting-update-list"]');
          const box = button.getBoundingClientRect();
          return box.height >= 44 && getComputedStyle(button).backgroundColor !== getComputedStyle(button.closest('.app')).backgroundColor;
        }), `${where}: Update list is a filled 44 px target`);
        await picture(page, `2-reading-held-${width}-${palette}`);
        await page.click('[data-action="sorting-update-list"]');
        await until(page, () => !document.querySelector('[data-action="sorting-update-list"]'));
        status = await page.run(readStatus);
        assert.equal(status.unsorted, 'Sorting 15 now · newest first', `${where}: Update list applies the new order`);
        assert.equal(status.selected, pick, `${where}: the selected item stays selected`);
        assert.ok(await page.run((id) => {
          const row = document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`).getBoundingClientRect();
          return row.bottom > 0 && row.top < innerHeight;
        }, pick), `${where}: and in view`);
        await picture(page, `2-reading-updated-${width}-${palette}`);

        // 3. Today's limit is used: paused until 07:00 with See usage, never shown as done.
        sorter.set('limit');
        await until(page, () => document.querySelector('.hd .sp-pill')?.textContent.includes('Sorting paused'));
        status = await page.run(readStatus);
        assert.equal(status.pill.text, 'Sorting paused', where);
        assert.equal(status.pill.spinning, false);
        const tomorrowWeekday = new Date(tomorrowAt7()).toLocaleDateString('en-GB', { weekday: 'long' });
        assert.equal(status.line.text, `Sorting paused 20 of 35 sorted. Today’s limit is used. Sorting continues ${tomorrowWeekday} at 07:00. Keep sorting today`);
        assert.equal(status.line.button, 'Keep sorting today');
        assert.ok(status.line.buttonHeight >= 44, `${where}: See usage is a 44 px target`);
        assert.ok(await page.run(lineContrast) >= 4.5, `${where}: paused line contrast`);
        await toTop(page);
        await picture(page, `3-limit-feed-${width}-${palette}`);
        const fits = () => {
          const label = document.querySelector('.hd .sp-pill .lb');
          const nav = document.querySelector('.hd .nav').getBoundingClientRect();
          return { whole: label.scrollWidth <= label.clientWidth, centre: Math.round(nav.left + nav.width / 2) };
        };
        if (wide) {
          for (const across of [1440, 1280]) {
            await page.resize(across, height);
            const room = await page.run(fits);
            assert.ok(room.whole, `${across} ${palette}: the whole pill text shows`);
            assert.ok(Math.abs(room.centre - across / 2) <= 2, `${across} ${palette}: navigation stays centred (${room.centre})`);
            if (across === 1280) await picture(page, `3-limit-feed-1280-${palette}`);
          }
          await page.resize(width, height);
        }
        await page.click('.hd .sp-pill');
        await until(page, () => document.querySelector('.route-design-activity .acp .jb'));
        const activity = await page.run(() => [...document.querySelectorAll('.route-design-activity .jb')].map((row) => ({
          title: row.querySelector('.jn b').textContent, state: row.querySelector('.jws').textContent,
          detail: row.querySelector('.jd').textContent, notes: [...row.querySelectorAll('.jt')].map((node) => node.textContent),
          action: row.querySelector('.jn > .b')?.textContent || null,
        })));
        assert.deepEqual(activity.map(({ title }) => title), ['Sources', 'Feed sorting', 'Mail sorting', 'Intelligence', 'Brief']);
        const [, feedRow, mailRow, intelligenceRow] = activity;
        assert.deepEqual([feedRow.state, feedRow.detail, feedRow.action], ['Paused', `20 of 35 sorted. Today’s limit is used. Sorting continues ${tomorrowWeekday} at 07:00.`, 'Keep sorting today']);
        assert.deepEqual(feedRow.notes, ['Sorted by Jev']);
        assert.deepEqual(mailRow.notes, ['Sorted by Jev', '1 private account is left out.']);
        assert.equal(intelligenceRow.detail, 'Summaries and suggested actions · 8 of 12 on screen ready');
        assert.equal(intelligenceRow.action, null, 'one action on the affected job only');
        await picture(page, `3-limit-activity-${width}-${palette}`);
        await page.click('.route-design-activity .dtl summary');
        await page.run(() => { window.activityDetails = document.activeElement; });

        // 4. Keep Activity open across a new snapshot.
        sorter.set('failed');
        await until(page, () => document.querySelector('.route-design-activity [data-job="Feed sorting"] .jn > .b')?.textContent === 'Try again');
        assert.equal(await page.run(() => document.activeElement === window.activityDetails && document.activeElement.parentElement.open), true);
        await page.press('Escape');
        await until(page, () => document.querySelector('.hd .sp-pill')?.textContent.includes('stopped'));
        status = await page.run(readStatus);
        assert.equal(status.pill.text, 'Sorting stopped', where);
        assert.equal(status.line.text, 'Sorting stopped. Sign in to Codex, then try again. Unsorted items stay under Not sorted yet. Try again');
        assert.ok(await page.run(() => Boolean(document.querySelector('.hd .hd-settings .dot'))), `${where}: the dot on the profile button`);
        assert.equal(await page.run(() => document.querySelector('.sorting-news [data-news="assertive"]')?.textContent), 'Sorting stopped. Sign in to Codex, then try again.');
        await toTop(page);
        await picture(page, `4-failed-feed-${width}-${palette}`);
        await page.click('.hd .sp-pill');
        await until(page, () => document.querySelector('.route-design-activity .acp .jb'));
        assert.equal(await page.run(() => document.querySelector('.route-design-activity .jb[data-job="Feed sorting"] .jn > .b')?.textContent), 'Try again');
        await picture(page, `4-failed-activity-${width}-${palette}`);
        await page.press('Escape');

        // 5. All done: the pill goes, the finished line shows for a while.
        sorter.set('done');
        await until(page, () => !document.querySelector('.hd .sp-pill'));
        status = await page.run(readStatus);
        assert.equal(status.pill, null, where);
        assert.match(status.line?.text || '', /^Feed sorted · 35 items Finished \d\d:\d\d$/, `${where}: the finished line`);
        // Still being read: the rest waits for Update list.
        assert.equal(status.update, '15 newly sorted · Update list', where);
        assert.match(status.unsorted, /^\d+ sorted, waiting for Update list$/, `${where}: sorting finished while the list stayed in place`);
        assert.equal(status.selected, pick, `${where}: the selection stays until Update list`);
        await toTop(page);
        await picture(page, `5-done-feed-${width}-${palette}`);
        await page.click('[data-action="sorting-update-list"]');
        await until(page, () => !document.querySelector('[data-action="sorting-update-list"]'));
        status = await page.run(readStatus);
        assert.equal(status.unsorted, null, `${where}: nothing waits`);
        assert.equal(status.selected, pick, `${where}: the selection stays`);
        await picture(page, `5-done-updated-${width}-${palette}`);
        await page.goTo(`${sorter.origin}/mail`);
        await until(page, () => document.querySelector('[data-part="list"] h2'));
        assert.equal(await page.run(() => document.querySelector('[data-sorting-line]')), null, `${where}: Mail finished unseen, so nothing to say after a reload`);
        await picture(page, `5-done-mail-${width}-${palette}`);
      } finally {
        await page.close();
      }
    });
  }
});

test('daily allowance and sign-in recovery are readable on desktop and phone', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const server = await startListWorld(t);
  const sorter = await startFakeSorter(t, server);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_SORTING_SHOTS;
  for (const [width, height] of sizes) {
    sorter.set('limit');
    const page = await browser.page(null, { width, height, before: `
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
      const originalFetch = window.fetch;
      window.sortingResponses = [];
      window.fetch = async (...args) => {
        const answer = await originalFetch(...args);
        if (String(args[0]).endsWith('/api/ai/retry')) window.sortingResponses.push({ status: answer.status, body: JSON.parse(args[1].body) });
        return answer;
      };
    ` });
    try {
      await page.goTo(`${sorter.origin}/feed`);
      await until(page, () => document.querySelector('[data-sorting-line]')?.textContent.includes('Keep sorting today'));
      const tomorrowWeekday = new Date(tomorrowAt7()).toLocaleDateString('en-GB', { weekday: 'long' });
      assert.match((await page.run(readStatus)).line.text, new RegExp(`20 of 35 sorted.*Sorting continues ${tomorrowWeekday} at 07:00`));
      if (shots) await page.picture(path.join(shots, `daily-allowance-${width}.png`));
      await page.click('[data-sorting-line] button');
      await until(page, () => window.sortingResponses.length > 0);
      assert.deepEqual(await page.run(() => window.sortingResponses[0]), { status: 200, body: { scope: 'read', today: true } });
      sorter.set('failed');
      await until(page, () => document.querySelector('[data-sorting-line] button')?.textContent === 'Try again');
      await page.click('.hd .sp-pill');
      await until(page, () => document.querySelector('.route-design-activity'));
      assert.equal(await page.run(() => Boolean(document.activeElement.closest('[role="dialog"]'))), true);
      if (shots) await page.picture(path.join(shots, `sign-in-activity-${width}.png`));
      await page.press('Escape');
      assert.equal(await page.run(() => document.activeElement.matches('.hd .sp-pill')), true);
      await page.click('[data-sorting-line] button');
      await until(page, () => window.sortingResponses.length === 2);
      assert.deepEqual(await page.run(() => window.sortingResponses[1]), { status: 200, body: { scope: 'read', today: false } });
    } finally {
      await page.close();
    }
  }
});
