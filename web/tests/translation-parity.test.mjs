import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chooseEntry } from './menu-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { openPanelTab } from './page-helpers.mjs';

const subject = 'Programme de la chorale';
const source = 'La répétition aura lieu jeudi à dix-huit heures.\n\nApportez les partitions.';
const translation = 'The rehearsal will take place at six on Thursday evening.\n\nBring the sheet music.';
const home = [{ from: 'Ana Borel <ana@choir.example>', subject, text: source, ago: 1 }];

async function fixture(t, translate) {
  const asked = [];
  const model = aiStandIn(async ({ systemPrompt, prompt }) => {
    if (systemPrompt.startsWith('Translate the provided text')) {
      asked.push({ systemPrompt, ...JSON.parse(prompt) });
      const text = await translate();
      return { tokens: [55, 40], text };
    }
    return { tokens: [10, 1], text: '{"items":[]}' };
  });
  const app = await startMailPage({ home, withOffice: true, modules: [model] });
  t.after(() => app.close());
  await app.call('ai/settings', { mode: 'open' });
  const items = (await app.call('items')).items;
  return { app, asked, shared: items.find(({ title }) => title === subject), privateMail: items.find(({ title }) => title === 'Agenda for Thursday') };
}

test('translation sends only the shared item to Intelligence and drops results after privacy changes', async (t) => {
  let held;
  const { app, asked, shared, privateMail } = await fixture(t, () => held?.promise || translation);
  const ask = (id, language = 'en', more = {}) => app.call('ai/translate', { id, language, ...more });
  await assert.rejects(ask(privateMail.id), { status: 403 });
  await assert.rejects(ask(shared.id, 'arbitrary'), { status: 400 });
  assert.equal(asked.length, 0);
  assert.deepEqual(await ask(shared.id), { text: translation, partial: false });
  assert.equal(asked.length, 1);
  assert.match(asked[0].systemPrompt, /Translate the provided text into English/);
  assert.equal(asked[0].text, source);
  // Kept for the Translate chip, which asks for that: asked again, the same text is not sent again.
  assert.deepEqual(await ask(shared.id, 'en', { keep: true }), { text: translation, partial: false });
  assert.equal(asked.length, 2);
  assert.deepEqual(await ask(shared.id, 'en', { keep: true }), { text: translation, partial: false, isKept: true });
  assert.equal(asked.length, 2);
  held = Promise.withResolvers();
  const inFlight = assert.rejects(ask(shared.id, 'de'), { status: 403 });
  await app.until(() => asked.length === 3);
  await assert.rejects(ask(shared.id, 'de'), { status: 409 });
  await app.call('choices/private', { id: shared.id, private: true });
  held.resolve(translation);
  await inFlight;
  await assert.rejects(ask(shared.id, 'en', { keep: true }), { status: 403 }, 'a kept translation is not given for a private item');
  await assert.rejects(ask(shared.id, 'de'), { status: 403 });
  assert.equal(asked.length, 3);
  await app.call('choices/private', { id: shared.id, private: false });
  await app.call('ai/settings', { mode: 'off' });
  await assert.rejects(ask(shared.id, 'de'), { status: 503 });
  assert.equal(asked.length, 3);
});

test('Context translates on demand and shows progress, result and failure in desktop and phone', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  let waiting;
  const { app, asked } = await fixture(t, () => waiting.promise);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(`${app.origin}/mail`, { width, height, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});` });
    try {
      await page.until((title) => {
        const row = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((el) => el.checkVisibility() && el.textContent.includes(title));
        row?.click();
        return Boolean(row);
      }, subject);
      if (width < 760) {
        await page.click('[data-mail-toolbar] [data-menu="item"]');
        await chooseEntry(page, 'Context');
      } else {
        await openPanelTab(page, 'summary');
      }
      const prior = asked.length;
      await page.click('[data-action="toggle-translation"]');
      await page.until(() => document.querySelector('[data-action="toggle-translation"]')?.getAttribute('aria-expanded') === 'true');
      assert.equal(asked.length, prior);
      waiting = Promise.withResolvers();
      await page.click('#translate-context [type="submit"]');
      await page.until(() => document.querySelector('#translate-context [role="status"]')?.textContent === 'Translating…');
      await page.click('[data-action="toggle-translation"]');
      await page.click('[data-action="toggle-translation"]');
      await page.until(() => document.querySelector('#translate-context [role="status"]')?.textContent === 'Translating…');
      waiting.resolve(translation);
      await page.until((answer) => document.querySelector('.context-translation-text')?.textContent === answer, translation);
      assert.equal(asked.length, prior + 1);
      if (shots) await page.picture(path.join(shots, `context-translation-${width}.png`));
      waiting = Promise.withResolvers();
      await page.click('#translate-context [type="submit"]');
      waiting.resolve('');
      await page.until(() => document.querySelector('#translate-context [role="alert"]')?.textContent.includes('could not translate'));
      assert.equal(await page.run(() => Boolean(document.querySelector('.context-translation-text'))), false);
    } finally {
      await page.close();
    }
  }
});
