/** Exercise Mail amount settings against a real browser and a synthetic loopback mailbox. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';

const amountControl = '[id="control-mail.density"]';
const amountValues = ['calm', 'balanced', 'more'];
const search = '#search-input[aria-label="Filter mail"]';

test('Mail amount controls cap open groups, persist the choice and leave search uncapped', { skip: NO_BROWSER }, async (t) => {
  const letters = (kind, count) => Array.from({ length: count }, (_, i) => ({
    from: `Sender ${i} <sender-${i}@${kind}.example>`,
    subject: `${kind} specimen ${i + 1}`,
    ago: i + 1,
    text: `Synthetic ${kind} message.`,
  }));
  const home = [...letters('unsorted', 12), ...letters('matters', 8), ...letters('recent', 12), ...letters('held', 15)];
  let grouped = false;
  let refresh;
  const fixture = {
    id: 'mail-density-fixture',
    start({ store }) {
      refresh = () => store.touch();
      return {
        decorate(items) {
          return items.map((item) => {
            if (item.kind !== 'mail') return item;
            const { group, lane, sortState, sortedByAgentAt, line, ...mail } = item.mail;
            const kind = item.title.split(' ')[0];
            if (grouped && kind !== 'unsorted') {
              mail.lane = kind;
              mail.sortState = 'model';
              if (kind === 'matters') {
                mail.group = 'reply';
                mail.canFeatureReply = true;
                mail.sourceQuestion = 'Could you confirm this specimen?';
              }
              if (kind === 'held') mail.category = 'promotion';
            }
            return { ...item, mail };
          });
        },
      };
    },
  };
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const app = await startMailPage({ home, modules: [aiStandIn(), fixture], withOffice: false });
  t.after(() => app.close());
  const url = `${app.origin}/mail`;
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`;
  const page = await browser.page(url, { before });
  const chooseAmount = async (index) => {
    const value = amountValues[index];
    await page.goTo(`${app.origin}/settings#mail.density`);
    await page.until((selector) => document.querySelector(selector), amountControl);
    await page.run((selector, next) => {
      const select = document.querySelector(selector);
      select.value = next;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, amountControl, value);
    await app.until(async () => (await app.call('layout/state')).layout.mailAmount === value);
    await page.goTo(url);
    await page.until(() => document.querySelector('.feed-col .item-card'));
  };
  const openLower = async () => {
    await page.run(() => {
      const details = document.querySelector('.mail-lower-priority');
      if (details && !details.open) details.open = true;
    });
    const fold = '[data-id="open:mail:held-promotion"]';
    if (await page.run((css) => document.querySelector(css)?.getAttribute('aria-expanded') === 'false', fold)) {
      await page.run((css) => document.querySelector(css).click(), fold);
    }
  };
  const rows = (group) => page.run((id) => document.querySelectorAll(id === 'recent' ? '.mail-knowing .item-card' : `[data-group="${id}"] .item-card`).length, group);
  const awaitCount = (n) => page.until((count) => document.querySelectorAll('.feed-col .item-card').length === count, n);
  const messages = async () => (await app.call('items')).items;
  const initial = await app.until(async () => {
    const items = await messages();
    return items.length === home.length && items;
  });
  const messageStates = (items) => items.map(({ id, status, read, pinned, mail }) =>
    [id, { status, read, pinned, box: mail.box }]).sort(([a], [b]) => a.localeCompare(b));
  await page.until((sel) => document.querySelector(sel) && document.querySelector('.feed-col .item-card'), search);
  assert.equal((await app.call('layout/state')).layout.mailAmount ?? 'balanced', 'balanced');
  await chooseAmount(0);
  assert.equal(await rows('new'), 5, 'Not sorted yet shows 5 rows before Show all');
  await chooseAmount(2);
  assert.equal(await rows('new'), 5);
  await page.click('[data-id="mail:new"][data-action="show-whole"]');
  assert.equal(await rows('new'), home.length, 'Show all reveals every unsorted conversation');

  grouped = true;
  refresh();
  await page.goTo(url);
  await page.until(() => document.querySelector('[data-group="matters"]'));
  assert.equal((await app.call('layout/state')).layout.mailAmount, 'more');
  assert.equal(await rows('new'), 5, 'temporary expansion cleared on reload');
  assert.equal(await rows('held-promotion'), 0);
  await openLower();
  const counts = async () => Promise.all(['new', 'matters', 'recent', 'held-promotion'].map(rows));
  assert.deepEqual(await counts(), [5, 6, 12, 12]);
  await chooseAmount(1);
  await openLower();
  assert.deepEqual(await counts(), [5, 3, 12, 8]);
  await chooseAmount(0);
  await openLower();
  assert.deepEqual(await counts(), [5, 2, 12, 5]);
  const moreMatters = '[data-id="mail:matters"][data-action="show-whole"]';
  await page.run((selector) => document.querySelector(selector).scrollIntoView({ block: 'center' }), moreMatters);
  await page.click(moreMatters);
  assert.equal(await rows('matters'), 8, 'remaining important mail is available from its group');

  await page.resize(320, 700);
  assert.equal(await page.run((selector) => {
    const box = document.querySelector(selector).getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
  }, search), true);
  await chooseAmount(1);
  await openLower();
  assert.deepEqual(await counts(), [5, 3, 12, 8], 'changing amount resets temporary expansion');
  await page.click(search);
  assert.equal(await page.run(() => document.activeElement.id), 'search-input');
  await page.type('held specimen');
  await page.until(() => document.querySelector('[data-action="mail-find"]'));
  await awaitCount(15);
  await page.run(() => {
    const input = document.querySelector('#search-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.until(() => document.querySelector('[data-group="matters"]'));
  await openLower();
  assert.deepEqual(await counts(), [5, 3, 12, 8]);
  assert.deepEqual(messageStates(await messages()), messageStates(initial));
  assert.deepEqual(page.problems, []);
});
