import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { mailFact, mailPreview, mailRuns } from '../src/places/mail/kinds.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

test('rows use source facts and remove mailing-list furniture', () => {
  const item = { title: 'December bill', gist: 'Logo Web Version', body: 'Having trouble reading this?\nTotal: £24.50', mail: { category: 'receipt' } };
  assert.equal(mailPreview(item), 'Total: £24.50');
  assert.equal(mailFact(item), '£24.50');
  assert.equal(mailFact({ ...item, body: 'You saved £50' }), '');
  assert.equal(mailFact({ ...item, body: 'Total: £24.50. Payment due: 24 Dec.' }), 'Due 24 Dec');

});

test('alert runs stay scoped to sender, account and problem', () => {
  const base = { author: 'Alerts <alerts@device.example>', title: 'Disk space low', mail: { account: 'test' } };
  const items = [
    { ...base, id: 'a', publishedAt: 1 },
    { ...base, id: 'b', publishedAt: 2 },
    { ...base, id: 'c', publishedAt: 3, mail: { account: 'different' } },
    { ...base, id: 'd', publishedAt: 4, title: 'Backup failed' },
    { ...base, id: 'e', publishedAt: 5, private: true },
  ];
  assert.deepEqual(mailRuns(items, 'alert').find((run) => run.length > 1).map(({ id }) => id), ['b', 'a']);
});

const out = process.env.CP_MAIL_SHOTS_DIR;
const home = [
  { from: 'Tomas <tomas@sender.example>', subject: 'Friday at the pool', ago: 2, text: 'Lane four is open at eight.' },
  { from: 'Mac alerts <alerts@device.example>', subject: 'Backup disk is nearly full', ago: 3, text: 'The backup stopped when the disk ran out of space.' },
  { from: 'Mac alerts <alerts@device.example>', subject: 'Backup disk is nearly full', ago: 4, text: 'The backup disk has less than 1 GB free.' },
  { from: 'Parcel Post <tracking@carrier.example>', subject: 'Your parcel is ready to collect', ago: 5, text: 'Collect by: tomorrow\nCollection address: 324 Creek Road\nPickup code: AB123' },
  { from: 'Power House <billing@energy.example>', subject: 'Your electricity bill', ago: 6, text: 'Amount due: £24.50' },
  { from: 'The Harbour Letter <editor@harbour.example>', subject: 'Life at the water’s edge', ago: 7, headers: { 'List-Id': 'Harbour Letter <letter.harbour.example>' },
    html: '<p>View in a browser</p><p>The longest tides of the year are changing how the harbour is used.</p><img src="https://pictures.example/harbour.png" alt="The harbour">' },
  { from: 'The Harbour Letter <editor@harbour.example>', subject: 'A walk on the breakwater', ago: 8, headers: { 'List-Id': 'Harbour Letter <letter.harbour.example>' }, text: 'The path over the breakwater opens this week.' },
  { from: 'Tape Letter <editor@tape.example>', subject: 'What baking does to old tape', ago: 8, headers: { 'List-Id': 'Tape Letter <letter.tape.example>' }, text: 'Number 26. A letter about restoring analogue tape.' },
  { from: 'Sales <offers@store.example>', subject: 'Flash sale', ago: 9, text: '20% off this weekend.' },
];

test('Mail redesign screenshots use local fictional mail only', { skip: NO_BROWSER, timeout: 100_000 }, async (t) => {
  if (out) await fs.mkdir(out, { recursive: true });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  for (const [fixture, data] of [['empty', []], ['messages', home]]) {
    const mail = await startMailPage({ home: data, withOffice: false, draftsOnly: true });
    t.after(() => mail.close());
    for (const width of [1440, 390]) {
      const page = await browser.page(`${mail.origin}/mail`, {
        width, height: width === 1440 ? 900 : 844, isPhone: width === 390, scale: 1,
        before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${mail.token}')`,
      });
      try {
        if (fixture === 'empty') {
          await page.until(() => document.body.innerText.includes('Nothing waiting'));
          if (out) await page.picture(path.join(out, `${width}-empty-inbox.app.png`));
          continue;
        }
        await page.until(() => document.querySelector('.mail-shelf') && document.querySelector('.t-alert .cnt'));
        assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth));
        for (const [kind, selector] of [['alert', '.t-alert .cnt'], ['delivery', '.t-parcel .open'], ['newsletter', '.t-news .open, .is-newsletter-sheet .open']]) {
          await page.click(selector);
          await page.until(() => Boolean(document.querySelector('.detail-col .detail-body')));
          if (kind === 'newsletter') {
            await page.until(() => document.querySelector('.m-news .ppr')?.textContent.includes('Pictures are off.'));
            const fits = await page.run(() => {
              const root = document.documentElement;
              const theme = root.dataset.theme;
              const size = root.style.fontSize;
              const failures = [];
              for (const colour of ['light', 'paper', 'black', 'graphite']) {
                root.dataset.theme = colour;
                root.style.fontSize = '20px';
                for (const selector of ['.m-news .ppr', '.m-news .mst', '.mail-shelf-grid', '.nlc .nlf']) {
                  for (const el of document.querySelectorAll(selector)) {
                    if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) failures.push([colour, selector, el.clientWidth, el.scrollWidth]);
                  }
                }
              }
              root.style.fontSize = size;
              root.dataset.theme = theme;
              return failures;
            });
            assert.deepEqual(fits, []);
            const layout = await page.run(() => ({
              sticky: getComputedStyle(document.querySelector('[data-mail-toolbar]')).position,
              originalShown: Boolean(document.querySelector('.m-news .ppr iframe')),
              replyVisible: Boolean(document.querySelector('.kind-mail [data-action="mail-answer"]')),
            }));
            assert.deepEqual(layout, { sticky: 'sticky', originalShown: true, replyVisible: true });
            const sticky = await page.run(() => {
              const reader = document.querySelector('.kind-mail.detail-col');
              const header = reader.querySelector('[data-mail-toolbar]');
              const spacer = document.createElement('div');
              spacer.style.height = '1500px';
              reader.querySelector('.reader-in').append(spacer);
              reader.scrollTop = 100;
              const initial = header.getBoundingClientRect().top;
              reader.scrollTop = 200;
              const geometry = { scroll: reader.scrollTop, initial, after: header.getBoundingClientRect().top, height: reader.clientHeight, content: reader.scrollHeight };
              reader.scrollTop = 0;
              spacer.remove();
              return geometry;
            });
            assert.ok(sticky.scroll > 0 && Math.abs(sticky.after - sticky.initial) <= 1, JSON.stringify({ width, ...sticky }));

          }
          if (kind === 'delivery') {
            await page.until(() => document.querySelector('.fcs')?.textContent.includes('324 Creek Road'));
            assert.match(await page.run(() => document.querySelector('.fcs').textContent), /Ready to collect.*Until.*AB123/s);
          }
          if (kind === 'alert') await page.until(() => document.querySelector('.mail-alert-times')?.textContent.includes('Archive both'));
          if (out) await page.picture(path.join(out, `${width}-${kind}-in-mail.app.png`));
          if (kind === 'newsletter') {
            if (width === 390) await page.click('[data-mail-toolbar] .back-pill');
            if (out) await page.picture(path.join(out, `${width}-mail-nothing-waiting.app.png`));
          }
          if (width === 390 && kind !== 'newsletter') await page.click('[data-mail-toolbar] .back-pill');
        }
        if (width === 390) {
          await page.click('[data-menu="mailAccounts"]');
          assert.ok(await page.run(() => {
            const select = [...document.querySelectorAll('.pop button')].find((button) => button.querySelector('b')?.textContent === 'Select');
            if (!select) return false;
            select.click();
            return true;
          }));
          await page.until(() => Boolean(document.querySelector('.mail-select-row')));
          await page.click('[data-action="mail-select-mode"]');
          await page.click('.t-alert .cnt');
          await page.until(() => Boolean(document.querySelector('[data-action="mail-archive-alerts"]')));
          await page.click('[data-action="mail-archive-alerts"]');
          await page.until(() => !document.querySelector('.t-alert .cnt'));
          const list = await mail.call('mail/list?box=inbox');
          assert.ok(!list.items.some(({ title }) => title === 'Backup disk is nearly full'));
        }
      } finally {
        await page.close();
      }
    }
  }
});
