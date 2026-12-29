import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { renderSenderMark } from '../src/places/mail/rows.js';
import { bookingFacts, parcelFacts } from '../src/places/mail/designFacts.js';
import { blocksToText, readHtml } from '../server/modules/mail/safe-html.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, PICTURE, startMailPage } from './mail-page-helpers.mjs';
import { mailInCards, sortMail } from './page-helpers.mjs';

const pickupHtml = `<p>Votre colis est disponible en point relais.</p><table>
<tr><th>Adresse de retrait</th><td>324 Creek Road</td></tr>
<tr><th>Date limite de retrait</th><td>vendredi 25 décembre 2099</td></tr>
<tr><th>Code de retrait</th><td>AB123</td></tr></table>
<script>throw Error('This must never run')</script>`;

test('Mail facts read sanitised HTML tables and reject quoted, ambiguous and conditional evidence', () => {
  const now = Date.UTC(2099, 11, 20);
  const title = 'Information de livraison';
  const body = blocksToText(readHtml(pickupHtml));
  const facts = parcelFacts({ title, body, publishedAt: now }, body, now);
  assert.equal(facts.status, 'Ready to collect');
  assert.equal(facts.shortDeadline, 'Fri 25 Dec');
  assert.equal(facts.address, '324 Creek Road');
  assert.equal(facts.code, 'AB123');
  const delivered = { title: 'Votre colis a été livré.', publishedAt: Date.UTC(2099, 11, 19) };
  assert.equal(parcelFacts(delivered, '', now).status, 'Delivered yesterday');
  assert.equal(parcelFacts({ title, body: `Le 18 décembre, Alice a écrit :\n${body}` }), null);
  assert.equal(parcelFacts({ title, body: 'Votre colis sera disponible en point relais.' }), null);
  assert.equal(parcelFacts({ title, body: `Begin forwarded message:\n${body}` }), null);
  assert.equal(parcelFacts({ title, body: `${body}\nCollect your parcel by tomorrow.` }).deadline, '');
  assert.equal(parcelFacts({ title, body: 'Your parcel was delivered to the wrong address.' }), null);
  assert.equal(parcelFacts({ title, body: `${body}\nCode de retrait: ZE789` }).code, '');
  const booking = bookingFacts({ title: 'Booking confirmation', body: 'Date | 2099-12-25\nTime | 09:00\nVenue | Harbour Studio' });
  assert.equal(booking.place, 'Harbour Studio');
  assert.equal(booking.timing, 'Friday 25 December, 09:00');
});

test('Mail uses existing sender artwork without exposing artwork on private items', () => {
  const item = { id: 'person', author: 'Garden Desk <desk@garden.example>', mail: { group: 'good' },
    picture: 'https://pictures.example/article.png', extra: { avatar: 'https://pictures.example/sender.png' } };
  assert.match(renderSenderMark(item, true), /class="lgo mail-design-sender idt idt-\d[^"]*"[^>]*data-picture="person"[^>]*data-part="avatar"/);
  const company = { ...item, mail: { group: 'news' } };
  assert.match(renderSenderMark(company, true), /class="lgo mail-design-sender idt idt-\d[^"]*"[^>]*data-picture="person"/);
  for (const hidden of [{ private: true }, { localLabel: { localOnly: true } }]) {
    assert.doesNotMatch(renderSenderMark({ ...item, ...hidden }, true), /data-picture/);
  }
});

test('production Mail aligns reply and Ask controls with the message on desktop and phone', { skip: NO_BROWSER }, async (t) => {
  const out = process.env.CP_MAIL_SHOTS_DIR;
  if (out) await mkdir(out, { recursive: true });
  const mail = await startMailPage({
    withOffice: false, draftsOnly: true, baseModules: ['choices', 'ask', 'brief', 'layout'],
    home: [
      { from: 'Tomas <tomas@drawing.example>', subject: 'Review the drawing', ago: 1, text: 'Would Sunday suit you to review the drawing?' },
      { from: 'Studio Desk <desk@drawing.example>', subject: 'Yesterday’s studio hours', ago: 27,
        text: 'The studio is open till around 13:30 today. Can you come by?' },
      { from: 'Field Journal <newsletter@journal.example>', subject: 'A walk by the canal', ago: 2,
        headers: { 'List-Id': '<journal.example>', 'List-Unsubscribe': '<https://journal.example/off>' },
        text: 'The canal towpath reopened this week.' },
      { from: 'Studio Desk <desk@drawing.example>', subject: 'Note to self', ago: 3, text: 'Buy a pencil.' },
      { from: 'Parcel Point <no-reply@carrier.example>', subject: 'Information de livraison', ago: 2,
        html: pickupHtml, files: [{ name: 'pickup-qr.png', type: 'image/png', base64: PICTURE }] },
      { from: 'Locker <no-reply@locker.example>', subject: 'Your package is ready to collect', ago: 4,
        text: 'Your package is ready to collect.\nPickup address: 8 Grove Lane\nCollect by: 2099-12-25\nPickup code: XY456' },
      { from: 'Harbour Studio <no-reply@studio.example>', subject: 'Booking confirmation', ago: 3,
        text: 'Date: 2099-12-25\nTime: 09:00\nVenue: Harbour Studio' },
    ],
    modules: [aiStandIn(({ prompt }) => ({
      tokens: [50, 25],
      text: JSON.stringify({ items: (JSON.parse(prompt).mails || []).map(({ n, subject }) =>
        subject === 'Review the drawing'
          ? { n, group: 'reply', line: 'Tomas asks you to review the drawing.', ask: 'Review the drawing', replies: [{ label: 'Yes, Sunday works', text: 'Yes, Sunday works.' }, { label: 'Ask about Sunday', text: 'Could we find another time?' }] }
          : subject === 'Yesterday’s studio hours' ? { n, group: 'reply', ask: 'Can you come by?' }
            : subject === 'A walk by the canal' ? { n, group: 'news', category: 'newsletter', line: 'The canal towpath reopened this week.' }
              : subject === 'Note to self' ? { n, group: 'news', category: 'newsletter', line: 'Buy a pencil.' }
              : { n, group: 'rest', line: 'A sender update.', category: subject === 'Booking confirmation' ? 'notification' : 'delivery' }) }),
    }))],
  });
  t.after(() => mail.close());
  await mail.until(async () => (await mail.call('items')).items.find(item => item.title === 'Review the drawing')?.mail?.replies?.length);
  const items = (await mail.call('items')).items;
  const sample = items.find(item => item.title === 'Review the drawing');
  t.diagnostic(JSON.stringify(items.filter(item => ['A walk by the canal', 'Note to self'].includes(item.title)).map(({ title, mail }) => ({ title, category: mail?.category, group: mail?.group, lane: mail?.lane }))));
  assert.equal(sample.mail.canFeatureReply, true, JSON.stringify(sample.mail));
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  for (const [width, height] of [[2508, 1300], [1440, 900], [1280, 800], [390, 844]]) {
    for (const theme of ['paper', 'black']) {
      await mail.call('layout/change', { theme, askBarOpen: true });
      const options = {
        width, height, scale: 1, isPhone: width === 390, isDark: theme === 'black',
        before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${mail.token}'); localStorage.setItem('counterphase.web.theme.v1', '${theme}')`,
      };
      const brief = await browser.page(`${mail.origin}/brief`, options);
      try {
        await brief.until(expected => document.documentElement.dataset.theme === expected, theme);
        // The board has one row for each mail under Waiting for you.
        const row = '[aria-labelledby="part-needs"] [data-kind="mail"]';
        await brief.until((css) => [...document.querySelectorAll(css)].some((one) => one.textContent.includes('Would Sunday suit you to review the drawing?')), row);
        assert.doesNotMatch(await brief.run((css) => [...document.querySelectorAll(css)].map((one) => one.textContent).join(' '), row), /Can you come by|Yes, Sunday works/);
        if (out) await brief.picture(path.join(out, `${width}-${theme}-brief.png`));
      } finally {
        await brief.close();
      }
      const page = await browser.page(`${mail.origin}/mail`, options);
      try {
        const open = async subject => {
          const { items } = await mail.call('items');
          const id = items.find(item => item.title === subject).id;
          const selector = `.feed-col [data-action="select-item"][data-id="${id}"]`;
          await page.until(css => document.querySelector(css), selector);
          await page.run(css => {
            const row = document.querySelector(css);
            const lower = row.closest('.mail-lower-priority');
            if (lower) lower.open = true;
            row.click();
          }, selector);
          await page.until(words => document.querySelector('.detail-title')?.textContent.includes(words), subject);
        };
        const save = async type => {
          if (out) await page.picture(path.join(out, `${width}-${theme}-${type}.png`));
        };
        const geometry = async (body, dock, slack = 1) => {
          const result = await page.run(([body, dock]) => {
            const bounds = selector => {
              const { left, right } = document.querySelector(selector).getBoundingClientRect();
              return [left, right];
            };
            return { text: bounds(body), dock: bounds(dock), width: innerWidth, scroll: document.documentElement.scrollWidth };
          }, [body, dock]);
          t.diagnostic(JSON.stringify({ theme, ...result }));
          assert.ok(result.scroll <= result.width);
          assert.ok(result.text.every((edge, index) => Math.abs(edge - result.dock[index]) <= slack), JSON.stringify(result));
        };
        await page.until(expected => document.documentElement.dataset.theme === expected, theme);
        // The previous pass ended in Newest, which the server keeps; Cards and List are offered in Priority.
        await sortMail(page, 'inbox');
        await mailInCards(page);
        await page.until(() => document.querySelector('.pc.ml .mq')?.textContent === 'Would Sunday suit you to review the drawing?');
        assert.notEqual(await page.run(() => getComputedStyle(document.querySelector('.pc.ml')).boxShadow), 'none');
        await page.until(() => [...document.querySelectorAll('.nlc')].some(card => card.textContent.includes('A walk by the canal')));
        assert.equal(await page.run(() => [...document.querySelectorAll('.nlc')].some(card => card.textContent.includes('Note to self'))), false);
        // Not a reply card; since Test 7 B1 it may be a plain card (.mail-row-card) in Cards.
        assert.equal(await page.run(() => [...document.querySelectorAll('.pc.ml:not(.mail-row-card)')].some(card => card.textContent.includes('Can you come by?'))), false);
        await save('inbox');
        await open('Note to self');
        // An update is a plain card in Cards: the open one is the only one with the selection's own tint.
        const tints = await page.run(() => {
          const cards = [...document.querySelectorAll('.feed-col .mail-row-card')];
          const tint = (one) => getComputedStyle(one).backgroundColor;
          const open = cards.find((one) => one.textContent.includes('Note to self'));
          return { isOn: open.matches('.on.is-selected'), open: tint(open), others: cards.filter((one) => one !== open).map(tint) };
        });
        assert.ok(tints.isOn && tints.others.length && tints.others.every((one) => one !== tints.open), JSON.stringify(tints));
        await save('selected-update');
        if (width === 390) await page.click('[data-mail-toolbar] [data-action="close-detail"]');
        await open('Review the drawing');
        await page.until(() => document.querySelector('.mail-write [data-action="mail-answer"]')?.textContent.includes('Write to Tomas'));
        await page.until(() => document.querySelector('.mail-write [data-action="mail-quick-reply"]'));
        assert.deepEqual(await page.run(() => [...document.querySelectorAll('.mail-write [data-action="mail-quick-reply"]')].map(button => button.textContent)), ['Could we find another time?']);
        await page.until(() => document.querySelector('.detail-body .mail-text') && document.querySelector('.mail-write .cmp'));
        await geometry('.detail-body .mail-text', '.mail-write .cmp');
        await save('personal');
        await page.click('.mail-write [data-action="mail-quick-reply"]');
        await page.until(() => document.querySelector('#draft-text[contenteditable="true"]')?.textContent.includes('Could we find another time?'));
        await geometry('.detail-body .mail-text', '.compose.reply-box', width === 390 ? 6 : 1); // On a phone the short reply is a card a little wider than the words.
        await save('draft');
        // A reply that was begun is kept and opens again with its mail, so each pass throws its own away.
        await page.click('.reply-box [data-action="reply-box-full"]');
        await page.until(() => document.querySelector('.route-reply [data-action="draft-bin"]'));
        await page.click('.route-reply [data-action="draft-bin"]');
        await page.click('.compose-discard[open] [data-action="draft-discard-confirm"]');
        await page.until(() => !document.querySelector('.route-reply'));
        if (width === 390) await page.click('[data-mail-toolbar] [data-action="close-detail"]');
        await sortMail(page, 'newest');
        await open('Information de livraison');
        await page.until(() => document.querySelector('.fcs')?.textContent.includes('324 Creek Road'));
        assert.match(await page.run(() => document.querySelector('.fcs').textContent), /Until Friday 25 December.*324 Creek Road/s);
        await page.until(() => document.querySelector('.fcs [data-action="mail-look"]')?.textContent === 'Show pickup code');
        assert.equal(await page.run(() => Boolean(document.querySelector('.route-mail-reader [data-action="mail-answer"]'))), false);
        assert.ok(await page.run(() => document.querySelector('.route-mail-reader [data-action="mail-forward"]')));
        await geometry('.fcs', '#reader-ask-form');
        await save('parcel');
        await page.click('.fcs [data-action="mail-look"]');
        await page.until(() => document.querySelector('.fcs .mail-look img')?.naturalWidth === 2);
        assert.ok(await page.run(() => document.querySelector('.fcs .mail-look img').getBoundingClientRect().width >= 128));
        await save('pickup-code');
        await page.click('.fcs [data-action="mail-look-close"]');
        const original = '.detail-body details[data-key^="original-"]';
        if (!await page.run(css => document.querySelector(css).open, original)) await page.click(`${original} > summary`);
        await page.until(css => {
          const details = document.querySelector(css);
          return details?.open && (details.textContent.includes('AB123')
            || details.querySelector('.mail-frame')?.contentDocument?.body?.textContent.includes('AB123'));
        }, original);
        if (width === 390) await page.click('[data-mail-toolbar] [data-action="close-detail"]');
        await open('Your package is ready to collect');
        assert.match(await page.run(() => document.querySelector('.fcs').textContent), /8 Grove Lane.*XY456/s);
        await page.until(() => document.querySelector('.detail-body details[data-key^="original-"]')?.open);
        await save('pickup-text');
        if (width === 390) await page.click('[data-mail-toolbar] [data-action="close-detail"]');
        await open('Booking confirmation');
        await page.until(() => document.querySelector('.fcs')?.textContent.includes('Harbour Studio'));
        assert.equal(await page.run(() => Boolean(document.querySelector('.item-card.on .bdg'))), false);
        await save('booking');
      } finally {
        await page.close();
      }
    }
  }
  // An open row on the Brief has the same suggestions and keeps a draft, so it comes last: never a yes to a day the person did not give.
  const brief = await browser.page(`${mail.origin}/brief`, { width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${mail.token}')` });
  const row = '[aria-labelledby="part-needs"] [data-kind="mail"]';
  await brief.until((css) => [...document.querySelectorAll(css)].some((one) => one.textContent.includes('Would Sunday suit you')), row);
  await brief.run((css) => [...document.querySelectorAll(css)].find((one) => one.textContent.includes('Would Sunday suit you')).querySelector('.bo-open').click(), row);
  await brief.until(() => document.querySelector('.bo .bo-chips') && document.querySelector('.bo #draft-text, .bo [contenteditable="true"]')?.textContent.trim());
  const waiting = await brief.run(() => document.querySelector('.bo').textContent);
  assert.match(waiting, /Could we find another time\?/);
  assert.doesNotMatch(waiting, /Yes, Sunday works/);
});
