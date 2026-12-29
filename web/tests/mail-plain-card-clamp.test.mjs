/** Plain Mail cards in Cards view clamp long quoted and fallback previews to a sensible height. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { mailInCards } from './page-helpers.mjs';

const LONG_PERSON = [
  'Hi Sam, we walked the whole footpath along the north harbour wall after breakfast and photographed the timber steps by the slipway.',
  'The willow branches near the footbridge have grown across the handrail and need pruning before the spring tide comes through.',
  'Please bring the folding saw and two pairs of gardening gloves on Saturday morning if the weather holds.',
  '',
  'On Mon, 20 Dec 2026 at 14:22, Odile Farrow <odile@farrow.example> wrote:',
  '> Hello everyone, could someone walk the north wall path this week and check whether the steps held up after the windstorm?',
  '> Last autumn two planks came loose near the benches and water pooled behind the stone bench whenever the wind blew from the east.',
].join('\n');

const LONG_MONEY = [
  'Hi Sam, here are the notes from Tuesday evening about the boatyard roof and the timber order for next spring.',
  'We checked the rafters along the north wall and found three beams that need splicing before the rain returns.',
  'Tomas will bring the drawings on Friday morning and Henrik offered to pick up the oak planks from Millbridge.',
  'Please let us know whether the quote from Alder Joinery fits the committee budget for the first quarter.',
].join('\n');

test('plain Mail cards clamp long quoted previews and fallback lines to two lines', { skip: NO_BROWSER }, async (t) => {
  const mail = await startMailPage({
    withOffice: false, draftsOnly: true,
    home: [
      { from: 'Jules Mere <jules@mere.example>', subject: 'North harbour wall walk', ago: 1, text: LONG_PERSON },
      { from: 'Robin Vale <robin@vale.example>', subject: 'Boatyard roof and timber order', ago: 2, text: LONG_MONEY },
    ],
    modules: [aiStandIn(({ prompt }) => {
      const { mails } = JSON.parse(prompt);
      if (!mails) return { tokens: [10, 10], text: '{"items":[]}' };
      return { tokens: [30, 30], text: JSON.stringify({ items: mails.map(({ n }) => ({ n, group: 'good' })) }) };
    })],
  });
  t.after(() => mail.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${mail.origin}/mail`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(mail.token)});`,
  });
  await mailInCards(page);
  await page.until(() => document.querySelectorAll('.lp article.mail-row-card').length >= 2);
  const measured = await page.run(() => [...document.querySelectorAll('.lp article.mail-row-card')].map((card) => {
    const preview = card.querySelector('.u3, .fct');
    const style = preview ? getComputedStyle(preview) : null;
    return {
      title: card.querySelector('.u2')?.textContent?.trim(),
      cardHeight: Math.round(card.getBoundingClientRect().height),
      previewHeight: preview ? Math.round(preview.getBoundingClientRect().height) : 0,
      clamp: style?.webkitLineClamp,
      overflow: style?.overflow,
    };
  }));
  for (const row of measured) {
    assert.equal(row.clamp, '2', `${row.title}: preview is clamped to 2 lines (got ${row.clamp})`);
    assert.equal(row.overflow, 'hidden', `${row.title}: preview hides overflow`);
    assert.ok(row.previewHeight <= 52, `${row.title}: preview height ${row.previewHeight}px <= 52px`);
    assert.ok(row.cardHeight <= 150, `${row.title}: card height ${row.cardHeight}px <= 150px`);
  }
  assert.deepEqual(page.problems, []);
});
