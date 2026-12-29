// The owner: content comes first, so the AI above and under an opened item is one line and a small button until the person opens it.
// Everything here is invented.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ARTICLES, startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const GOOD = 'Volunteers and evening openings brought small museums 14 per cent more visitors.';
const ROW = '.detail-col .ai-sum.is-min';
const OPEN = '.detail-col .ai-sum:not(.is-min)';
const PILL = '.detail-col .ask-pill-open';
const FIELD = '#reader-ask-form textarea';

test('the AI around an opened item starts minimised, opens by hand, and keeps the choice', { skip: NO_BROWSER, timeout: 200_000 }, async (t) => {
  let held = Promise.withResolvers();
  // Long enough to be summarised.
  const articles = ARTICLES.map((one) => (/train/.test(one.title) ? { ...one, text: `${one.text} The quieter carriages were tried for two winters on a hill railway.` } : one));
  const app = await startAsk(t, { withOffice: false, articles, ai: {
    summaryTickMs: 150,
    async askClaude({ systemPrompt, prompt }) {
      const input = JSON.parse(prompt);
      if (!systemPrompt.startsWith('Write summaries for the reader')) return { text: JSON.stringify({ items: [] }) };
      if (input.items.some(({ title }) => /train/.test(title))) await held.promise;
      return { text: JSON.stringify({ items: input.items.map(({ n, title }) => ({ n, overview: /museums/.test(title) ? GOOD : 'New wheels cut the noise by 73 per cent on the first line in 1987.' })) }) };
    },
  } });
  t.after(() => held.resolve());
  await app.call('layout/change', { theme: 'light' });
  const museums = await app.idOf('Why small museums');
  const train = await app.idOf('A quieter kind');
  const browser = await openBrowser();
  t.after(() => browser.close());
  // The browser forgets everything before each load, so what is kept comes from the profile.
  const open = (id, size = {}) => browser.page(`${app.origin}/feed?item=${id}`, { ...size,
    before: `localStorage.clear(); sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  const seen = (page, css) => page.run((one) => Boolean(document.querySelector(one)?.getClientRects().length), css);
  const focused = (page, css) => page.until((one) => document.activeElement?.matches(one), css);
  const kept = async (name) => (await app.call('layout/state')).layout[name];

  await t.test('a new profile: one line and a small button, on desktop and phone, light and dark', async () => {
    for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844, isDark: true }]) {
      const page = await open(museums, size);
      await page.until((css, words) => document.querySelector(css)?.textContent.includes(words), ROW, GOOD);
      await page.until((css) => document.querySelector(css), PILL);
      const is = await page.run((row, pill) => {
        const box = (css) => document.querySelector(css).getBoundingClientRect();
        const dock = document.querySelector('.detail-col .qr');
        const [line, first, ask, reader] = [box(row), document.querySelector(`${row} .ai-sum-first`), box('.detail-col .ask-pill'), box('.detail-col .rd')];
        const style = getComputedStyle(dock);
        return { line: line.height, oneLine: getComputedStyle(first).whiteSpace, isIn: line.right <= reader.right + 1, offCentre: Math.abs(ask.left + ask.width / 2 - reader.left - reader.width / 2),
          band: [style.backgroundImage, style.backgroundColor, style.borderTopWidth, style.pointerEvents], dock: dock.getBoundingClientRect().height,
          expanded: [document.querySelector(`${row} button`), document.querySelector(pill)].map((one) => one.getAttribute('aria-expanded')) };
      }, ROW, PILL);
      assert.ok(is.line <= 40, JSON.stringify(is));
      assert.ok(is.isIn && is.oneLine === 'nowrap' && is.offCentre <= 2 && is.dock <= 60, JSON.stringify(is));
      assert.deepEqual(is.band, ['none', 'rgba(0, 0, 0, 0)', '0px', 'none']);
      assert.deepEqual(is.expanded, ['false', 'false']);
      assert.equal(await seen(page, `${OPEN}, ${FIELD}, .detail-col .ask-ideas`), false);
      assert.deepEqual(page.problems, []);
      await page.close();
    }
  });

  await t.test('Summarise opens the summary of this item only, and is no choice for the others', async () => {
    const page = await open(museums);
    await page.until((css) => document.querySelector(css), ROW);
    await page.press('s');
    await page.until((css) => document.querySelector(css), OPEN);
    assert.notEqual(await kept('summaryOpen'), true);
    await page.close();
  });

  await t.test('while it is written and when it is not shown, the line says so at the same height', async () => {
    const page = await open(train);
    const state = () => page.run((css) => ({ text: document.querySelector(css)?.textContent.replace(/\s+/g, ' '), height: document.querySelector(css)?.getBoundingClientRect().height }), ROW);
    await page.until((css) => document.querySelector(css)?.textContent.includes('Writing…'), ROW);
    const writing = await state();
    held.resolve();
    await page.until((css) => document.querySelector(css)?.textContent.includes('Not shown'), ROW);
    const failed = await state();
    assert.match(failed.text, /Not shown.*·.*Try again/);
    assert.equal(failed.height, writing.height);
    assert.equal(await seen(page, `${ROW} [data-action="summary-retry"]`), true);
    await page.close();
  });

  await t.test('the line opens with the keyboard and stays open after a reload; its chevron minimises it', async () => {
    let page = await open(museums);
    await page.until((css) => document.querySelector(css), `${ROW} button`);
    await page.run((css) => document.querySelector(css).focus(), `${ROW} button`);
    await page.press('Enter');
    await focused(page, `${OPEN} [data-action="summary-minimise"][aria-expanded="true"]`);
    await app.until(async () => await kept('summaryOpen') === true);
    await page.close();
    page = await open(museums);
    await page.until((css, words) => document.querySelector(css)?.textContent.includes(words), OPEN, GOOD);
    await page.click(`${OPEN} [data-action="summary-minimise"]`);
    await focused(page, `${ROW} [data-action="summary-open"]`);
    await app.until(async () => await kept('summaryOpen') === false);
    await page.close();
  });

  await t.test('Ask opens on a click and on its key, Escape minimises it when empty, and it stays open after a reload', async () => {
    let page = await open(museums);
    await page.click(PILL);
    await focused(page, FIELD);
    await page.type('Why');
    await page.press('Escape');
    assert.equal(await seen(page, FIELD), true, 'words in it are not put away');
    await page.run((css) => { const field = document.querySelector(css); field.value = ''; field.dispatchEvent(new Event('input', { bubbles: true })); field.focus(); }, FIELD);
    await page.press('Escape');
    await focused(page, PILL);
    await page.run(() => document.activeElement.blur());
    await page.press('a');
    await focused(page, FIELD);
    assert.equal(await page.run((css) => document.querySelector(css).value, FIELD), '');
    await app.until(async () => await kept('askBarOpen') === true);
    await page.close();
    page = await open(museums);
    await page.until((css) => document.querySelector(css), FIELD);
    await page.click('.detail-col [data-action="ask-bar-close"]');
    await focused(page, PILL);
    await page.close();
  });
});
