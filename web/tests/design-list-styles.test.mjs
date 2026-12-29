import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { openPaper } from './server-reading-helpers.mjs';
import { mailInCards, sortFeed } from './page-helpers.mjs';

test('Mail and Feed production lists use the design surfaces in Paper and Ink', { skip: NO_BROWSER }, async t => {
  const subjects = ['Workshop rota', 'Garden rota', 'Library opening hours'];
  const mail = await startMailPage({
    withOffice: false, draftsOnly: true,
    home: subjects.map((subject, index) => ({
      subject, from: `Person ${index} <person-${index}@workshop.example>`, ago: index + 1,
      text: index < 2 ? 'Could you confirm the revised rota?' : 'The library now opens at ten.',
    })),
    modules: [aiStandIn(request => ({
      tokens: [20, 10],
      text: JSON.stringify({ items: JSON.parse(request.prompt).mails.map(({ n, subject }) =>
        subject?.endsWith('rota') ? { n, group: 'reply', line: 'Could you confirm the revised rota?' } : { n, group: 'good', line: 'The library now opens at ten.' }) }),
    }))],
  });
  t.after(mail.close);
  const feed = await openPaper(t, {
    entries: [], feeds: [],
    seed: store => store.upsertItems('saved:design-style-test', [{
      externalId: 'post', kind: 'social', itemType: 'post', title: 'The harbour clock',
      url: 'https://paper.example/clock', author: 'Rosa Bell', sourceLabel: 'Harbour Journal',
      body: 'The clock was repaired this morning.', publishedAt: Date.now(),
    }]),
  });
  const browser = await openBrowser({ flags: [
    '--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => browser.close());
  const proof = process.env.COUNTERPHASE_ROUTE_PROOF;
  for (const theme of ['paper', 'ink']) {
    for (const [route, fixture] of [['mail', mail], ['feed', feed]]) {
      const page = await browser.page(`${fixture.origin}/${route}`, {
        width: 1440, height: 900,
        before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});`,
      });
      if (theme === 'ink') {
        await page.click('.hd [data-menu="phone-places"]');
        await page.click('.route-design-profile [data-index="5"]');
        await page.until(() => document.querySelector('.route-design-header.dark'));
      }
      if (route === 'mail') {
        await mailInCards(page);
        // Reply cards only: since Test 7 B1 the other groups are plain cards too (.mail-row-card).
        await page.until(() => document.querySelectorAll('.lp .pc.ml:not(.mail-row-card)').length === 2);
        await page.click('.lp .mail-knowing .it .open');
        await page.until(() => document.querySelector('.lp .mail-knowing .it.on'));
        const styles = await page.run(() => {
          const row = getComputedStyle(document.querySelector('.lp .mail-knowing .it.on'));
          const card = getComputedStyle(document.querySelectorAll('.lp .pc.ml:not(.mail-row-card)')[1]);
          return {
            rowBg: row.backgroundColor,
            rowBorder: row.borderTopColor,
            rowShadow: row.boxShadow,
            cardBg: card.backgroundColor,
            cardRadius: card.borderRadius,
            cardShadow: card.boxShadow,
          };
        });
        // Selected rows/cards carry the 2px --ai accent ring and lifted surface (Test 8.1, 8c719ef4).
        const accent = theme === 'paper' ? 'rgb(99, 54, 198)' : 'rgb(187, 161, 255)';
        assert.ok(
          styles.rowShadow.includes(accent) || styles.rowBorder === accent,
          `${theme}: selected row must show the --ai accent ring (${accent}), got border=${styles.rowBorder}, shadow=${styles.rowShadow}`,
        );
        assert.notEqual(styles.rowBg, styles.cardBg, `${theme}: selected row surface must lift above card background`);
        assert.deepEqual([styles.cardBg, styles.cardRadius, styles.cardShadow], theme === 'paper'
          ? ['rgb(255, 255, 255)', '22px', 'rgb(221, 217, 208) 0px 0px 0px 1px, rgba(10, 20, 30, 0.35) 0px 10px 26px -14px']
          : ['rgb(25, 25, 25)', '22px', 'rgb(50, 50, 50) 0px 0px 0px 1px, rgba(10, 20, 30, 0.35) 0px 10px 26px -14px']);
      } else {
        // Newest is in the sort menu and the rows are the List presentation now (design of 21 December).
        await sortFeed(page, 'list');
        await page.click('[data-action="feed-presentation"][data-view="list"]');
      }
      const markSelector = route === 'mail' ? '.lp .pc.ml .lgo' : '.lp .k-post :is(.ava, .lgo)'; // In List every kind uses the same tile (design of 21 December).
      await page.until(selector => document.querySelector(selector)?.textContent.trim(), markSelector);
      // No black squares: initials sit on one of the six identity tiles of the theme (design/reference.css --t1b…6b, --t1f…6f).
      const tiles = theme === 'paper'
        ? [['220, 232, 251', '27, 79, 168'], ['219, 238, 223', '31, 92, 55'], ['245, 231, 198', '112, 72, 0'], ['251, 221, 212', '154, 47, 23'], ['211, 238, 240', '10, 90, 98'], ['226, 230, 234', '61, 70, 80']]
        : [['29, 49, 87', '169, 200, 255'], ['28, 59, 41', '155, 224, 180'], ['63, 48, 16', '240, 203, 127'], ['74, 34, 24', '255, 181, 163'], ['18, 58, 63', '147, 223, 230'], ['43, 50, 56', '199, 208, 215']];
      const shown = await page.run(selector => {
        const mark = getComputedStyle(document.querySelector(selector));
        return [mark.backgroundColor, mark.color];
      }, markSelector);
      assert.ok(tiles.some(([back, letters]) => shown[0] === `rgb(${back})` && shown[1] === `rgb(${letters})`), `${route} ${theme}: the mark is an identity tile, got ${shown.join(' on ')}`);
      // Marc's B3: the hover actions never sit on line 1's text (source, kind, time).
      const rowCss = route === 'mail' ? '.lp .it.mty:is(.urow, .mail-row-card)' : '.lp .urow';
      const point = await page.run(css => {
        const row = document.querySelector(css);
        if (!row) return null;
        row.scrollIntoView({ block: 'center', behavior: 'instant' });
        // A long source or sender name, as real ones can be, so the line is full up to the actions.
        const name = row.querySelector('.u1 > b');
        if (name) name.textContent = 'The Harbour and Estuary Evening Chronicle and Review';
        const { x, y, width, height } = row.getBoundingClientRect();
        return { x: x + width * 0.6, y: y + height / 2 };
      }, rowCss);
      assert.ok(point, `${route} ${theme}: expected a row matching ${rowCss} for hover check`);
      if (point) {
        await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
        const clash = await page.until(css => {
          const row = document.querySelector(css);
          const controls = [...row.querySelectorAll(':scope .qa-row > *, :scope .qa-menu, :scope .sv2, :scope > .tray')]
            .filter(one => getComputedStyle(one).opacity !== '0' && one.getClientRects().length).map(one => one.getBoundingClientRect());
          if (!controls.length) return null;
          const words = [...row.querySelectorAll('.u1 > *')].filter(one => one.getClientRects().length && getComputedStyle(one).visibility !== 'hidden').map(one => {
            const range = document.createRange(); range.selectNodeContents(one);
            const box = range.getBoundingClientRect(); const line = one.closest('.u1').getBoundingClientRect();
            return { left: box.left, right: Math.min(box.right, line.right - parseFloat(getComputedStyle(one.closest('.u1')).paddingRight)), top: box.top, bottom: box.bottom, text: one.textContent.trim() };
          });
          return { clash: words.filter(w => controls.some(c => w.left < c.right && w.right > c.left && w.top < c.bottom && w.bottom > c.top)).map(w => w.text) };
        }, rowCss);
        assert.deepEqual(clash.clash, [], `${route} ${theme}: hover actions cover line 1`);
      }
      if (proof) await page.picture(path.join(proof, `list-styles-${route}-${theme}.png`));
      await page.close();
    }
  }
});
