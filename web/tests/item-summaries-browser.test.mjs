import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const article = {
  line: 'Volunteers and evening openings brought small museums 14 per cent more visitors.',
  // Longer adds facts the card line does not give.
  summary: 'A study of 210 museums found visitors rose 14 per cent this year, thanks to volunteers and evening openings.',
  points: ['The study looked at 210 museums.', 'Volunteers made the difference.', 'Evening openings helped bring in visitors.'],
};
const mail = {
  line: 'Bram cannot cover the stall, and Odile needs your answer by noon.',
  summary: 'Bram has a cold, so Odile asks you to take the Friday stall from 13:00 to 16:00 and needs a yes or no by noon.',
  points: ['The boxes are already packed.', 'The stall runs from 13:00 to 16:00.', 'Odile has to tell the hall by noon.'],
};

test('Feed and Mail summarise on the card on desktop and phone, with loading, takeaways, Context and keyboard access', { skip: NO_BROWSER, timeout: 240_000 }, async t => {
  let held = null;
  const app = await startAsk(t, { withOffice: false, ai: {
    summaryTickMs: 150,
    async askClaude({ systemPrompt, prompt }) {
      if (systemPrompt.startsWith('Translate the provided text')) return { text: 'Texte traduit pour le lecteur.' };
      const input = JSON.parse(prompt);
      const evidence = title => /museums/.test(title) ? article : /book stall/.test(title) ? mail : null;
      // The card line and the longer summary are two jobs, each with its own words.
      if (systemPrompt.startsWith('Write summaries for the reader') || systemPrompt.startsWith('Write a longer summary for the reader')) {
        if (input.detail && held) await held.promise;
        return { text: JSON.stringify({ items: input.items.flatMap(({ n, title, text }) => {
          const words = evidence(title);
          return [{ n, overview: words?.line || text, ...(input.detail && words ? { paragraphs: [words.summary], points: words.points } : {}) }];
        }) }) };
      }
      if (systemPrompt.startsWith('You sort the mail')) {
        return { text: JSON.stringify({ items: input.mails.map(({ n, subject }) => ({ n, rank: 88, line: evidence(subject)?.line || 'There is an update in the message.', lane: /book stall/.test(subject) ? 'matters' : 'recent' })) }) };
      }
      return { text: JSON.stringify({ items: (input.items || []).map(({ n, title }) => ({ n, importance: /museums/.test(title) ? 89 : 22 })) }) };
    },
  } });
  await app.call('layout/change', { theme: 'light', summaryOpen: true });
  assert.ok(Number(new URL(app.origin).port) > 4950);
  const ids = { feed: await app.idOf('Why small museums'), mail: await app.idOf('Friday’s book stall') };
  const browser = await openBrowser();
  t.after(() => browser.close());
  const shots = process.env.SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const shot = async (page, name) => shots && page.picture(path.join(shots, name + '.png'));
  for (const [width, height] of [[1440, 900], [1100, 850], [390, 844]]) {
    const isPhone = width === 390;
    for (const [place, expected] of [['feed', article], ['mail', mail]]) {
      const page = await browser.page(`${app.origin}/${place}?item=${ids[place]}`, {
        width, height, isPhone,
        before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.theme.v1', 'light')`,
      });
      const selector = '.detail-col [data-action="summarise-item"]';
      await page.until(css => document.querySelector(css), selector);
      const fromMenu = await page.run(css => document.querySelector(css).hasAttribute('data-overflowed'), selector);
      const summarise = async () => {
        if (!fromMenu) return page.click(selector);
        await page.click('.detail-col [data-reader-toolbar] [data-menu="item"]');
        await page.run(() => [...document.querySelectorAll('.pop button')].find(button => button.textContent.trim() === 'Summarise').click());
      };
      if (!isPhone) {
        await page.until(words => [...document.querySelectorAll('.item-overview')].some(node => node.textContent.includes(words)), expected.line);
        await shot(page, `${width}-${place}-by-importance`);
        if (place === 'mail') {
          await page.click('[data-action="mail-presentation"][data-view="list"]');
          await page.until(() => document.querySelector('[data-action="mail-presentation"][data-view="list"][aria-pressed="true"]'));
          const overviewCount = await page.run((id, line) => {
            const row = document.getElementById(`item-${id}`);
            return row?.textContent.split(line).length - 1;
          }, ids.mail, expected.line);
          assert.equal(overviewCount, 1, 'the overview appears once in List');
          await page.click('[data-action="mail-presentation"][data-view="cards"]');
        }
      }
      if (width === 1440 && place === 'feed') {
        held = Promise.withResolvers();
        await summarise();
        try {
          await page.until(() => document.querySelector('.detail-col .ai-sum .ai-writing'));
          await shot(page, '1440-card-writing');
        } finally {
          held.resolve();
          held = null;
        }
      } else if (place === 'mail' && !isPhone) {
        await page.run(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true })));
      } else {
        await summarise();
      }
      // One summary, in one place: the card above the item grows to the longer one, and Context stays shut.
      await page.until(words => document.querySelector('.detail-col .ai-sum.is-long .ai-sum-text')?.textContent.includes(words)
        && document.querySelectorAll('.detail-col .ai-sum-points li').length === 3, expected.summary);
      assert.equal(await page.run(() => document.querySelector('.cx')), null);
      assert.deepEqual(await page.run(() => [...document.querySelectorAll('.detail-col .ai-sum-points li')].map(node => node.textContent)), expected.points);
      assert.deepEqual(await page.run(() => [...document.querySelectorAll('.detail-col .ai-sum-foot button')].map(node => node.textContent)), ['Shorter', 'Detailed', 'Ask']);
      await shot(page, `${width}-card-${place === 'feed' ? 'article' : 'email'}`);
      // Context, opened beside it, keeps its own things and says neither the summary nor the takeaways again.
      // The way in differs with the width and with how the panel was left: its tab, or the button that opens the panel.
      await page.until(() => {
        const shown = css => [...document.querySelectorAll(css)].find(one => one.getClientRects().length);
        if (document.querySelector('.cx')) return true;
        // On a phone the reader covers the rest of the app, and Context is under View in the item's menu.
        const entry = label => [...document.querySelectorAll('.pop button')].find(one => one.textContent.trim() === label);
        (entry('Context') || entry('View…') || shown('[data-action="open-panel"][data-tab="summary"]') || shown('[data-action="toggle-panel"]')
          || shown('.detail-col [data-menu="item"]'))?.click();
        return false;
      });
      assert.equal(await page.run(words => document.querySelector('.cx').textContent.includes(words), expected.summary), false);
      assert.equal(await page.run(() => document.querySelectorAll('.cx ul li').length), 0);
      await page.click('.cx [data-action="toggle-translation"]');
      if (place === 'mail') {
        await page.click('#translate-context button[type="submit"]');
        await page.until(() => document.querySelector('.context-translation-text')?.textContent === 'Texte traduit pour le lecteur.');
      }
      if (isPhone) assert.ok(await page.run(() => Math.abs(document.querySelector('.panel').getBoundingClientRect().top - 111) < 2));
      await shot(page, `${width}-context-${place === 'feed' ? 'article' : 'email'}`);
      await page.run(() => document.querySelector('.cx [data-action="toggle-translation"]').focus());
      await page.press('Escape');
      await page.until(() => !document.querySelector('.cx'));
      await page.close();
    }
  }
});
