import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { pretendInternet } from './server-sources-helpers.mjs';
import { openPanelTab, sortFeed, sortMail, mailInCards } from './page-helpers.mjs';

test('server routes mount the design components with local data', { skip: NO_BROWSER }, async t => {
  const feed = 'https://design-routes.example/rss';
  const headline = 'Library opens a new reading room';
  const { fetchFn } = pretendInternet({
    [feed]: `<rss version="2.0"><channel><title>Library bulletin</title><item>
      <guid>reading-room</guid><title>${headline}</title><link>https://design-routes.example/reading-room</link>
      <pubDate>${new Date().toUTCString()}</pubDate><description>Volunteers will open the room on Monday.</description>
      </item></channel></rss>`,
  });
  const server = await startMailPage({
    withOffice: false, draftsOnly: true, fetchFn, config: { feeds: [{ url: feed, title: 'Library bulletin' }] },
  });
  t.after(server.close);
  await server.call('brief/choices', { name: 'Sam Wilder' });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const capture = (page, name) => process.env.COUNTERPHASE_ROUTE_PROOF
    ? page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `${name}.png`)) : undefined;
  const routes = {
    brief: ['.route-design .memo .bd-in', 'today'],
    feed: ['.route-design .lp.feed > .lst', 'feed'],
    mail: ['.route-design .lp[aria-label="Messages"] > .lst', 'mail'],
    calendar: ['.route-design .ag .agin .ag2', 'event'],
  };
  for (const [route, [selector, section]] of Object.entries(routes)) {
    const page = await browser.page(`${server.origin}/${route}`, {
      width: 1440, height: 900,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
        localStorage.setItem('counterphase.web.view.v1', '{"localGlance":{"order":["month","note"],"folded":[]}}');`,
    });
    await page.until(css => document.querySelector(css)?.getClientRects().length, selector);
    assert.equal(await page.run(section => document.querySelector(`.hd [data-section="${section}"]`)?.classList.contains('on'), section), true);
    assert.equal(await page.run(() => getComputedStyle(document.querySelector('.route-design-header')).fontFamily.includes('Geist')), true);
    assert.equal(await page.run(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (route === 'feed') {
      await sortFeed(page, 'list');
      await page.until(title => [...document.querySelectorAll('.lp .tyr .open h3')].some(node => node.textContent === title), headline);
      await capture(page, 'feed');
      const open = '.lp .tyr [data-action="select-item"]';
      await page.call('Network.enable');
      await page.call('Network.setBlockedURLs', { urls: ['https://design-routes.example/*'] });
      await page.click(open);
      await page.until(title => {
        const reader = document.querySelector('.detail-col');
        return reader && (reader.querySelector('.detail-title')?.textContent === title ||
          reader.querySelector('iframe')?.title === title || reader.textContent.includes(title));
      }, headline);
      await capture(page, 'feed-open');
      await page.press('Escape');
    }
    if (route === 'brief') {
      const menu = '.route-design-profile > .menu';
      const profile = '.hd [data-menu="phone-places"]';
      await page.click(profile);
      await page.until(css => document.querySelector(css)?.getClientRects().length, menu);
      assert.deepEqual(await page.run(css => [...document.querySelectorAll(`${css} .opt`)].map(button => button.textContent.trim()), menu),
        ['Settings', 'Library', 'Archive', 'Paper', 'Mist', 'Ink', 'Harbour']);
      // No picture or initials at the top of the menu any more: the name, then the accounts line.
      assert.equal(await page.run(css => document.querySelector(`${css} .av`), menu), null);
      assert.match(await page.run(css => document.querySelector(`${css} .menu-who`).textContent, menu), /accounts? connected/);
      await capture(page, 'profile');
      await page.press('Escape');
      assert.equal(await page.run(css => document.activeElement?.matches(css), profile), true);
      const activity = '.hd [data-menu="design-activity"]';
      await page.click(activity);
      await page.until(() => document.querySelector('.route-design-activity .acp .jb'));
      await capture(page, 'activity');
      await page.press('Escape');
      assert.equal(await page.run(css => document.activeElement?.matches(css), activity), true);
      await page.until(() => document.querySelector('.memo[data-brief-board] .bh'));
      // Nothing is open on the Brief, so the panel offers no Context, and nothing shows an empty panel.
      assert.equal(await page.run(() => [...document.querySelectorAll('[role="tab"][data-tab="summary"], .ask .ah [data-tab="summary"]')].some(one => one.getClientRects().length)), false);
      assert.equal(await page.run(() => Boolean(document.querySelector('.panel-empty'))), false);
      // Waiting for you: one 80-high row per mail, the whole row opens it in place.
      const waiting = '.memo [aria-labelledby="part-needs"] .br';
      await page.until(css => [...document.querySelectorAll(css)].some(row =>
        row.querySelector('.bl1 b')?.textContent === 'Odile Farrow' && row.querySelector('.bl2')?.textContent.startsWith('Friday’s book stall')), waiting);
      assert.equal(await page.run(css => [...document.querySelectorAll(css)].filter(row => row.getClientRects().length).every(row => {
        const open = row.querySelector('.bo-open');
        return open.getBoundingClientRect().width >= 150 && open.dataset.action === 'brief-row-open';
      }), waiting), true);
    }
    if (route === 'mail') {
      await page.until(() => document.querySelector('.lp [data-action="select-item"]'));
      await page.click('.lp [data-action="select-item"]');
      await page.until(() => document.querySelector('.detail-col:not(.is-empty)'));
      await capture(page, 'mail');
      await page.click('.lp [data-action="mail-write"]');
      await page.click('#draft-text');
      await page.type('Offline draft retained during a panel update.');
      await openPanelTab(page, 'glance');
      await page.until(() => document.querySelector('.route-design-glance .ask .gd .wd'));
      assert.equal(await page.run(() => document.querySelector('.gd > .wd')?.dataset.widget), 'month');
      await page.click('.gd [data-action="fold-widget"][data-id="month"]');
      assert.equal(await page.run(() => document.querySelector('.gd [data-widget="month"] .wb')), null);
      await page.click('.gd [data-action="fold-widget"][data-id="month"]');
      assert.equal(await page.run(() => document.querySelector('#draft-text')?.textContent), 'Offline draft retained during a panel update.');
      await capture(page, 'mail-draft');
    }
    if (route === 'calendar') {
      await page.click('.agin [data-action="add-entry"]');
      await page.until(() => document.querySelector('.cal-card'));
      await page.press('Escape');
    }
    if (route !== 'feed' && route !== 'mail') await capture(page, route);
    await page.resize(390, 844);
    assert.equal(await page.run(() => document.documentElement.scrollWidth <= innerWidth), true);
    await capture(page, `${route}-390`);
    if (route === 'calendar') {
      await page.click('.route-design-tabs [data-action="toggle-panel"]');
      const glance = await page.until(() => [...document.querySelectorAll('[role="menuitem"]')]
        .find(button => button.textContent.trim() === 'Glance')?.dataset.index);
      await page.click(`[role="menuitem"][data-index="${glance}"]`);
      await page.until(() => document.querySelector('.route-design-glance .ask .gd .wd'));
      await page.until(() => {
        const sheet = document.querySelector('.route-design-glance .ask');
        const rect = sheet.getBoundingClientRect();
        return rect.right <= innerWidth && rect.bottom <= innerHeight &&
          sheet.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 24));
      });
      await capture(page, 'glance-390');
      await page.press('Escape');
    }
    if (route === 'brief') {
      const nav = '.route-design-tabs > .tab';
      await page.until(css => document.querySelector(`${css} [aria-current="page"][data-section="today"]`)?.getClientRects().length, nav);
      await page.click(`${nav} [data-section="feed"]`);
      await page.until(css => document.querySelector(`${css} [aria-current="page"][data-section="feed"]`), nav);
      assert.equal(await page.run(() => document.querySelector('.tabs') === null), true);
    }
  }
  const sidebar = await browser.page(`${server.origin}/brief`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
      localStorage.setItem('counterphase.web.view.v1', '{"navigationLayout":"sidebar"}');`,
  });
  await sidebar.until(() => document.querySelector('.route-design-header.sn .sb')?.getClientRects().length);
  assert.equal(await sidebar.run(() => document.querySelector('header.menu') === null), true);
  const toggle = '.sb [data-action="toggle-sidebar"]';
  await sidebar.click(toggle);
  await sidebar.until(css => document.querySelector(css)?.getAttribute('aria-expanded') === 'false', toggle);
  assert.equal(await sidebar.run(() => document.querySelector('.sb').getBoundingClientRect().width), 66);
  assert.equal(await sidebar.run(() => document.documentElement.scrollWidth <= innerWidth), true);
  await capture(sidebar, 'sidebar-collapsed');
  await sidebar.click(toggle);
  await sidebar.until(css => document.querySelector(css)?.getAttribute('aria-expanded') === 'true', toggle);
  await capture(sidebar, 'sidebar-expanded');
  await openPanelTab(sidebar, 'glance');
  await sidebar.until(() => document.querySelector('.route-design-glance [data-widget="month"] .mc'));
  assert.equal(await sidebar.run(() => document.querySelector('#app').dataset.panel), 'open');
  await sidebar.click('.route-design-glance [data-action="toggle-panel"]');
  await sidebar.until(() => !document.querySelector('.route-design-glance'));
  assert.equal(await sidebar.run(() => document.querySelector('#app').dataset.panel), 'closed');
  for (const panelView of ['tracking', 'summary']) {
    const reopened = await browser.page(`${server.origin}/brief`, {
      width: 1440, height: 900,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
        localStorage.setItem('counterphase.web.view.v1', ${JSON.stringify(JSON.stringify({
          panelView, panelVisibility: { desktop: true },
        }))});`,
    });
    await reopened.until(() => document.querySelector('.memo .bd-in'));
    // Tracking is live in this server since 14b4ccc7 and the mail here has a parcel, so that panel comes back; an empty Summary does not.
    assert.equal(await reopened.run(() => document.querySelector('#app').dataset.panel), panelView === 'tracking' ? 'open' : 'closed', panelView);
  }
});

test('Activity groups real source failures and exposes the reason by keyboard', { skip: NO_BROWSER }, async t => {
  const url = 'https://design-routes.example/unavailable';
  const { fetchFn } = pretendInternet({ [url]: { status: 503 } });
  const server = await startMailPage({
    withOffice: false, draftsOnly: true, fetchFn,
    config: { feeds: [{ url, title: 'Workshop bulletin' }] },
  });
  t.after(server.close);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const activity = '.hd [data-menu="design-activity"]';
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const theme of ['light', 'black']) {
      const page = await browser.page(`${server.origin}/brief`, {
        width, height, before: `
          sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
          localStorage.setItem('counterphase.web.theme.v1', ${JSON.stringify(JSON.stringify(theme))});
        `,
      });
      await page.click(activity);
      await page.until(() => document.querySelector('.acp .jb.s-failed summary'));
      assert.deepEqual(await page.run(() => [...document.querySelectorAll('.acp .jb b')].map(node => node.textContent)),
        ['Sources', 'Feed sorting', 'Mail sorting', 'Intelligence', 'What items are about', 'Brief']);
      assert.equal(await page.run(() => document.activeElement?.tagName), 'SUMMARY');
      await page.press('Enter');
      await page.until(() => document.querySelector('.acp .jb details[open] li')?.textContent.includes('Workshop bulletin'));
      await page.press('Tab');
      assert.equal(await page.run(() => Boolean(document.activeElement.closest('[role="dialog"]'))), true);
      assert.equal(await page.run(() => {
        const rect = document.querySelector('.acp').getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      }), true);
      if (process.env.COUNTERPHASE_ROUTE_PROOF) {
        await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `sources-${width}-${theme}.png`));
      }
      await page.press('Escape');
      assert.equal(await page.run(css => document.activeElement?.matches(css), activity), true);
      assert.deepEqual(page.problems, []);
      await page.close();
    }
  }
});

test('production Mail keeps one editable reply and hides replies to automated senders', { skip: NO_BROWSER }, async t => {
  const { HOME, PICTURE, aiStandIn } = await import('./mail-page-helpers.mjs');
  const subject = 'Equipment reservation';
  const request = 'Re: Revised workshop plan';
  const parcel = 'Your parcel is ready at pickup point';
  const service = 'Equipment fitting';
  const withQr = 'Your parcel is ready in locker';
  const prior = 'Your parcel has shipped';
  const observed = [];
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const server = await startMailPage({
    withOffice: false, draftsOnly: true,
    modules: [aiStandIn(request => {
      const payload = JSON.parse(request.prompt);
      if (payload.instruction) {
        observed.push(payload.instruction);
        return { tokens: [20, 10], text: JSON.stringify({ text: 'Drawing ready to review.' }) };
      }
      return { tokens: [20, 10], text: JSON.stringify({ items: (payload.mails || []).map(({ n, subject }) => subject?.endsWith('Revised workshop plan')
        ? { n, group: 'reply', line: 'Please confirm the revised plan.' } : { n, group: 'good' }) }) };
    })],
    home: [HOME[1], {
      subject: request, from: 'Workshop staff <staff@workshop.example>', ago: 1,
      text: 'Please confirm the revised plan.',
    }, {
      subject, from: 'Equipment desk <no-reply@equipment.example>', ago: 1,
      text: `Date: ${date}\nTime: 10:00 to 10:30\nService: ${service}\nPlace: Community centre\nTotal: £15\n\nPlease bring your membership card.`,
    }, {
      subject: parcel, from: 'InPost <no-reply@inpost.example>', ago: 2,
      text: 'Your InPost parcel is ready at pickup point.\nTracking number: 123456789012345678901234\nPickup code: 7741\nCollection address: 10 Station Road\nCollect by: Friday 25 December',
    }, {
      subject: 'Previous parcel at the pickup point', from: 'Locker service <no-reply@lockers.example>', ago: 6,
      text: 'Your parcel is ready for collection.\nCollect by: 2026-01-01\nCollection code: EXP123\nCollection address: 6 Market Road',
    }, {
      subject: prior, from: 'InPost <no-reply@inpost.example>', ago: 4,
      text: 'Your InPost parcel has shipped.\nTracking number: 123456789012345678901234',
    }, {
      subject: withQr, from: 'Locker service <no-reply@lockers.example>', ago: 3,
      text: 'Your parcel is ready in locker.\nCollection code: 482910\nCollection address: 8 Market Road',
      files: [{ name: 'pickup-qr.png', type: 'image/png', base64: PICTURE }],
    }],
  });
  t.after(server.close);
  const browser = await openBrowser();
  t.after(() => browser.close());
  await server.call('tracking/refresh', { force: true });
  for (const [route, card] of [['brief', '[data-brief-board] [data-kind="mail"] .bl2'], ['mail', '.lp .mq']]) {
    const page = await browser.page(`${server.origin}/${route}`, {
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`,
    });
    if (route === 'mail') await mailInCards(page);
    await page.until(css => [...document.querySelectorAll(css)].some(node => node.textContent.trim() === 'Revised workshop plan'), card);
    await page.close();
  }
  for (const [width, height, theme] of [
    [1440, 900, 'paper'], [390, 844, 'paper'],
    [1280, 800, 'paper'], [2508, 1300, 'paper'],
    [1440, 900, 'ink'], [390, 844, 'ink'],
    [1280, 800, 'ink'], [2508, 1300, 'ink'],
  ]) {
    const page = await browser.page(`${server.origin}/mail`, {
      width, height,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`,
    });
    if (theme === 'ink') {
      await page.click('.hd [data-menu="phone-places"]');
      await page.click('.route-design-profile [data-index="5"]');
      await page.until(() => document.querySelector('.route-design-header.dark'));
    }
    await sortMail(page, 'newest');
    const open = async title => {
      const selector = await page.until(title => {
        const row = [...document.querySelectorAll('.lp .open[data-action="select-item"]')]
          .find(button => button.closest('[data-key]').textContent.includes(title));
        return row && `.lp .open[data-id="${CSS.escape(row.dataset.id)}"]`;
      }, title);
      await page.click(selector);
      await page.until(title => document.querySelector('.route-mail-reader .detail-title')?.textContent === title, title);
    };
    await open(subject);
    await page.until(() => document.querySelector('.route-mail-reader .fcs')?.textContent.includes('Community centre'));
    assert.match(await page.run(() => document.querySelector('.route-mail-reader .fcs').textContent), /£15/);
    const original = '.route-mail-reader details[data-key^="original-"]';
    await page.click(`${original} > summary`);
    await page.until(css => document.querySelector(css)?.open, original);
    assert.match(await page.run(css => document.querySelector(css).textContent, original), /Please bring your membership card/);
    const actions = await page.run(() => [...document.querySelectorAll('.route-mail-reader [data-mail-toolbar] .b')].map(button => button.textContent.trim()));
    // A notice is not from a person: Summarise comes first.
    assert.deepEqual(actions.filter(Boolean).slice(0, 2), ['Summarise', 'Archive']);
    for (const label of ['Ask', 'Later', 'Forward']) assert.ok(actions.includes(label), label);
    // More and Less like this moved from the toolbar into ··· (design of 21 December).
    for (const label of ['More', 'Less']) assert.equal(actions.includes(label), false, label);
    await page.click('.route-mail-reader [data-mail-toolbar] [data-menu="item"]');
    // Under Tune… in that menu.
    const tune = await page.until(() => [...document.querySelectorAll('.pop [data-index]')].find(node => node.querySelector('b')?.textContent === 'Tune…')?.dataset.index);
    await page.click(`.pop [data-index="${tune}"]`);
    await page.until(() => ['More like this', 'Less like this'].every(text => [...document.querySelectorAll('.pop [data-index] b')].some(node => node.textContent === text)));
    await page.press('Escape');
    if (await page.run(() => Boolean(document.querySelector('.pop [data-index]')))) await page.press('Escape');
    await page.until(() => !document.querySelector('.pop [data-index]'));
    assert.equal(await page.run(() => document.querySelector('.route-mail-reader [data-action="mail-answer"]')), null);
    if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `quiet-${width}-${theme}.png`));
    await page.press('Escape');
    await open(parcel);
    assert.equal(await page.run(title => [...document.querySelectorAll('.lp .mrs')].some(row => row.textContent === title), prior), false);
    await page.until(() => document.querySelector('.route-mail-reader .fcs')?.textContent.includes('7741'));
    assert.match(await page.run(() => document.querySelector('.route-mail-reader .fcs').textContent), /10 Station Road/);
    assert.equal(await page.run(css => document.querySelector(css)?.open, original), true);
    if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `parcel-${width}-${theme}.png`));
    await page.press('Escape');
    if (width === 1440 && theme === 'paper') {
      await open('Previous parcel at the pickup point');
      const expired = await page.run(() => document.querySelector('.route-mail-reader .fcs')?.textContent);
      assert.match(expired, /Collection deadline passed[\s\S]*6 Market Road/);
      assert.doesNotMatch(expired, /Ready to collect|Show pickup code|EXP123/);
      await page.press('Escape');
    }
    await open(withQr);
    await page.until(() => document.querySelector('.fcs [data-action="mail-look"]'));
    await page.click('.fcs [data-action="mail-look"]');
    await page.until(() => document.querySelector('.fcs .mail-look img')?.naturalWidth === 2);
    if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `parcel-qr-${width}-${theme}.png`));
    await page.press('Escape');
    await open(HOME[1].subject);
    await page.until(() => document.querySelector('.route-mail-reader .mail-current-message .mail-frame')?.contentDocument?.body?.textContent.includes('The sink moves'));
    if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `message-${width}-${theme}.png`));
    await page.click('.route-mail-reader [data-action="mail-answer"]');
    await page.until(() => document.activeElement?.id === 'draft-text');
    assert.equal(await page.run(() => document.querySelectorAll('.route-reply #draft-text').length), 1);
    assert.equal(await page.run(() => document.querySelector('.route-reply #draft-instruction')), null);
    await page.type('The revised drawing is ready to review.');
    assert.equal(await page.run(() => document.querySelector('#draft-text')?.textContent), 'The revised drawing is ready to review.');
    assert.equal(await page.run(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.COUNTERPHASE_ROUTE_PROOF) {
      await page.until(() => document.querySelector('.route-reply .compose-save')?.textContent.includes('Saved'));
      await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `reply-${width}-${theme}.png`));
    }
    // The full composer has the short reply's assist and its header fields (tester run 7): Suggest, Shorter, Warmer, Subject.
    assert.ok(await page.run(() => ['assist-suggest', 'assist-style'].every((action) => document.querySelector(`.route-reply .reply-assist [data-action="${action}"]`))));
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('.route-reply .ra-styles button')].map((b) => b.textContent)), ['Shorter', 'Warmer', 'More formal', 'Try again']);
    assert.ok((await page.run(() => document.querySelector('.route-reply #draft-subject')?.value)).includes(HOME[1].subject));
    await page.click('.route-reply [data-action="assist-style"][data-style="shorter"]');
    await page.until(() => document.querySelector('#draft-text').textContent === 'Drawing ready to review.');
    assert.match(observed.at(-1), /shorter/i);
    await page.run(() => document.querySelector('[data-action="dismiss-toast"]')?.click());
    const editorLayout = () => page.run(() => {
      const editor = document.querySelector('#draft-text');
      const card = editor.closest('.dc').getBoundingClientRect();
      const scroll = editor.closest('.compose-scroll');
      const actions = document.querySelector('.dc > .compose-foot').getBoundingClientRect();
      return {
        overflows: editor.scrollHeight > editor.clientHeight || scroll.scrollHeight > scroll.clientHeight,
        dockHeight: card.height,
        // Taller since 6b3c5b89: a long reply takes the reading pane and scrolls inside it.
        cap: editor.closest('.detail-col').clientHeight,
        actionsVisible: actions.top >= 0 && actions.bottom <= innerHeight,
        actionsInside: actions.top >= card.top && actions.bottom <= card.bottom,
      };
    });
    const short = await editorLayout();
    // Longer than 60% of the tallest window here: up to there the reply grows without scrolling inside.
    const longDraft = Array.from({ length: 40 }, (_, i) => `Drawing note ${i + 1}.\n`).join('');
    await page.run(() => document.querySelector('#draft-text').focus());
    await page.type(longDraft);
    const long = await editorLayout();
    assert.ok(long.overflows, JSON.stringify(long));
    assert.ok(long.dockHeight <= long.cap + 2, JSON.stringify(long));
    assert.ok(short.actionsVisible && long.actionsInside, JSON.stringify({ short, long }));
    await page.run(() => document.querySelector('.compose-foot').scrollIntoView({ block: 'nearest' }));
    assert.equal((await editorLayout()).actionsVisible, true);
    assert.equal(await page.run(() => document.activeElement?.id), 'draft-text');
    if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `reply-long-${width}-${theme}.png`));
    // Keep each viewport's draft independent without ever sending.
    await page.click('.route-reply [data-action="draft-bin"]');
    await page.click('.compose-discard[open] [data-action="draft-discard-confirm"]');
    await page.until(() => !document.querySelector('.route-reply'));
    await page.close();
  }
});

test('Mail facts use sender evidence and only collapse verified parcel siblings in the same account', async () => {
  const { bookingFacts, latestMailUpdates, parcelFacts } = await import('../src/places/mail/designFacts.js');
  const { mailImportance } = await import('../src/shared/importance.js');
  const sameParcel = { activeParcel: { id: 'parcel-a' }, mail: { account: 'home' } };
  const earlier = { ...sameParcel, id: 'earlier', publishedAt: 1 };
  const latest = { ...sameParcel, id: 'latest', publishedAt: 2 };
  const siblingAccount = { ...earlier, id: 'other', mail: { account: 'studio' } };
  assert.deepEqual(latestMailUpdates([earlier, siblingAccount, latest]), [siblingAccount, latest]);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  assert.deepEqual(parcelFacts({ title: 'Your parcel was delivered', publishedAt: yesterday.getTime() }), { status: 'Delivered yesterday' });
  assert.equal(bookingFacts({ title: 'Booking enquiry', gist: 'Date: 2020-01-01\nTime: 10:00' }), null);
  const expired = { mail: { group: 'reply', canFeatureReply: true, sourceQuestion: 'Could you confirm?', sourceDeadline: { at: 1 } } };
  assert.equal(mailImportance(expired).tier, 'second');
  assert.equal(mailImportance({
    author: 'Automated sender <no-reply@notices.example>',
    mail: { ...expired.mail, sourceDeadline: { at: Date.now() + 60_000 } },
  }).tier, 'second');
});

test('Mail and Feed reader Ask submits about the open item and excludes private items', { skip: NO_BROWSER }, async t => {
  const { ARTICLES, startAsk } = await import('./ask-helpers.mjs');
  const { clickMediaTarget } = await import('./media-click.mjs');
  const { HOME } = await import('./mail-page-helpers.mjs');
  const mail = HOME[1].subject;
  const article = ARTICLES[0].title;
  const privateArticle = ARTICLES[1].title;
  const server = await startAsk(t, { withOffice: false, script: ({ text }) => `Received: ${text}` });
  await server.call('choices/private', { id: await server.idOf(privateArticle), private: true });
  await server.call('layout/change', { askBarOpen: true });
  const browser = await openBrowser();
  t.after(() => browser.close());
  for (const [route, title] of [['mail', mail], ['feed', article]]) {
    for (const width of [390, 1440]) {
      const page = await browser.page(`${server.origin}/${route}`, {
        width, height: 844,
        before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`,
      });
      const open = async (title) => {
        const selector = await page.until(title => {
          const row = [...document.querySelectorAll('.lp .open[data-id]')].find(button => button.textContent.includes(title));
          return row && `.lp .open[data-id="${CSS.escape(row.dataset.id)}"]`;
        }, title);
        await clickMediaTarget(page, selector);
        if (route === 'feed') {
          await page.until(() => document.querySelector('.route-feed-reader, .publisher-reader'));
          if (await page.run(() => Boolean(document.querySelector('.publisher-reader')))) {
            await page.click('.publisher-reader [data-action="toggle-publisher"]');
          }
        }
        await page.until(title => document.querySelector('.detail-title')?.textContent === title, title);
      };
      if (route === 'feed') {
        await sortFeed(page, 'list');
        await open(privateArticle);
        assert.equal(await page.run(() => document.querySelector('#reader-ask-form')), null);
        if (width === 390) {
          await page.click('.route-feed-reader .back');
          await page.until(() => document.querySelector('.lp .open')?.getClientRects().length);
        }
      }
      await open(title);
      if (route === 'mail') {
        const actions = await page.run(() => [...document.querySelectorAll('[data-mail-toolbar] .b')]
          .filter(button => button.getClientRects().length).map(button => button.textContent.trim()).filter(Boolean));
        assert.deepEqual(actions.slice(0, 2), ['Reply', 'Summarise']);
        // On a phone there is no room for Archive beside both, and it is in the menu.
        if (width === 1440) assert.ok(actions.includes('Archive'));
        if (width === 390) assert.ok(await page.run(() => document.querySelector('[data-mail-reply-menu]').getClientRects().length));
        const later = '[data-mail-toolbar] [data-menu="mailLater"]';
        if (await page.run(css => document.querySelector(css)?.hasAttribute('data-overflowed'), later)) {
          await page.click('[data-mail-toolbar] [data-menu="item"]');
          await page.until(() => [...document.querySelectorAll('[role="menuitem"]')].some(button => button.textContent.trim() === 'Later'));
          await page.press('Escape');
        } else {
          assert.ok(await page.run(css => document.querySelector(css)?.getClientRects().length, later));
        }
      }
      const question = `What matters in this ${route} item at width ${width}?`;
      if (route === 'mail') {
        const ask = '[data-mail-toolbar] [data-action="open-ask"]';
        if (await page.run(css => document.querySelector(css)?.hasAttribute('data-overflowed'), ask)) {
          await page.click('[data-mail-toolbar] [data-menu="item"]');
          await page.run(() => [...document.querySelectorAll('.pop button')].find(button => button.textContent.trim() === 'Ask').click());
        } else await page.click(ask);
        await page.click('#ask-input');
        await page.type(question);
        await page.click('#ask-form .ask-send');
      } else {
        assert.equal(await page.run(() => {
          const dock = document.querySelector('#reader-ask-form');
          const { left, top, right, bottom } = dock.getBoundingClientRect();
          return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight
            && getComputedStyle(dock.closest('.rd')).maskImage === 'none';
        }), true);
        if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `dock-${route}-${width}.png`));
        await page.click('#reader-ask-form textarea');
        await page.type(question);
        if (width === 390) await page.click('#reader-ask-form [type="submit"]');
        else await page.press('Enter');
      }
      await page.until(question => [...document.querySelectorAll('.ask-text')].at(-1)?.textContent.includes('Received: ' + question), question);
      assert.ok(server.seen.some(prompt => prompt.includes(title) && prompt.includes(question)));
      if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(path.join(process.env.COUNTERPHASE_ROUTE_PROOF, `ask-${route}-${width}.png`));
      await page.close();
    }
  }
});
