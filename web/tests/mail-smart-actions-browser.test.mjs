/**
 * Smart actions, part 1, in the page: an invitation in French offers its event and Translate; Translate asks only on the
 * click and stands in place, Show original takes it back without asking again, and a dismissed chip stays dismissed
 * after a reload. Synthetic mail and a stand-in model only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, HOME, SORTED, startMailPage } from './mail-page-helpers.mjs';

const HOUR = 3_600_000;
const stamp = (at) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const FRENCH = 'Bonjour à tous,\n\nNous avons le plaisir de vous inviter au concert du chœur qui aura lieu dans la petite salle. Merci de venir avec vos partitions et de nous dire si vous êtes là pour le dîner après le concert.\n\nÀ bientôt,\nCamille';
const start = new Date(Date.now() + 10 * 86_400_000).toISOString().replace(/[-:]/g, '').slice(0, 11) + '0000Z';
const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Synthetic//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:concert-1@choeur.example', 'DTSTAMP:20261220T100000Z',
  'SUMMARY:Concert du chœur', `DTSTART:${start}`, 'LOCATION:Salle Pleyel', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const INVITE = { from: 'Camille Roux <camille@choeur.example>', subject: 'Invitation : concert du chœur', ago: 1, text: FRENCH,
  files: [{ name: 'invite.ics', type: 'text/calendar; method=REQUEST', base64: Buffer.from(ICS).toString('base64') }] };

test('an invitation in French: its event and Translate, asked only on the click, Show original, and Dismiss that lasts', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const asked = [];
  const ai = aiStandIn(async ({ systemPrompt, prompt }) => {
    if (systemPrompt.startsWith('Translate the provided text')) {
      asked.push({ systemPrompt, prompt });
      return { tokens: [200, 80], text: 'Hello everyone,\n\nWe are pleased to invite you to the choir concert in the small hall.' };
    }
    const { mails } = JSON.parse(prompt);
    if (!mails) return { tokens: [10, 10], text: '{"items":[]}' };
    return { tokens: [900, 300], text: JSON.stringify({ items: mails.map(({ n, subject }) => {
      const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'An ordinary mail.' };
      return { n, ...made, ...(hours ? { due: stamp(Date.now() + hours * HOUR) } : {}) };
    }) }) };
  });
  const app = await startMailPage({ modules: [ai], home: [...HOME, INVITE] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { width: 1280, height: 860, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  const open = async () => {
    const rows = '.feed-col .open[data-action="select-item"]';
    await page.until((css) => [...document.querySelectorAll(css)].some((row) => row.textContent.includes('concert du chœur')), rows);
    await page.run((css) => [...document.querySelectorAll(css)].find((row) => row.textContent.includes('concert du chœur')).click(), rows);
    await page.until(() => document.querySelector('.smart-actions'));
  };
  const chips = () => page.run(() => [...document.querySelectorAll('.smart-actions .sa-chip')].map((chip) => [chip.dataset.key, chip.textContent.trim()]));
  await open();
  const shown = await chips();
  assert.deepEqual(shown.map(([key]) => key), ['ics', 'translate']);
  assert.match(shown[0][1], /^Add to calendar · .+, Salle Pleyel$/);
  assert.equal(shown[1][1], 'Translate from French');
  assert.equal(asked.length, 0, 'nothing is asked by opening it');

  await page.click('.smart-actions .sa-chip[data-key="translate"]');
  await page.until(() => document.querySelector('.translated')?.textContent.includes('choir concert'));
  assert.equal(asked.length, 1);
  assert.match(asked[0].systemPrompt, /^Translate the provided text into English\./);
  assert.match(await page.run(() => document.querySelector('.translated-note').textContent), /Translated into English by Intelligence/);
  assert.equal((await chips())[1][1], 'Show original');
  await page.click('.smart-actions .sa-chip[data-key="translate"]');
  await page.until(() => !document.querySelector('.translated'));
  await page.click('.smart-actions .sa-chip[data-key="translate"]');
  await page.until(() => document.querySelector('.translated'));
  assert.equal(asked.length, 1, 'shown again without a second request');

  await page.click('.smart-actions .sa-x[data-key="ics"]');
  await page.until(() => !document.querySelector('.smart-actions .sa-chip[data-key="ics"]'));
  assert.deepEqual((await app.call('mail/settings')).settings.dismissedActions[Object.keys((await app.call('mail/settings')).settings.dismissedActions)[0]], ['ics']);
  await page.run(() => location.reload());
  await open();
  assert.deepEqual((await chips()).map(([key]) => key), ['translate'], 'still dismissed after a reload');
});
