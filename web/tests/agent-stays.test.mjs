/** Marc, 16 Dec 2026: whatever the agent changes, the person stays where they are, here reading an article half way down. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { openPage } from './agent-page-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';

const ARTICLE = { title: 'The long walk through the old mill', link: 'https://museums.example/mill', guid: 'mill-1', more: '', text: Array.from({ length: 30 }, (_, n) => `Part ${n + 1}. The wheel turned slowly while the visitors walked past the grinding stones, and the guide told them how the river was led along the wall.`).join(' ') };

async function script({ text, use }) {
  if (/dark mode/i.test(text)) return use('change_settings', { changes: [{ setting: 'appearance', value: 'dark' }] }).then(() => 'Done.');
  if (/shortcut/i.test(text)) return use('change_settings', { changes: [{ setting: 'shortcuts', value: 'archive: v' }] }).then(() => 'Done.');
  // An agent that tries to drive the page to Settings anyway is refused: nobody asked to go there.
  if (/model/i.test(text)) {
    const refused = await use('use_screen', { steps: [{ do: 'go', place: 'settings' }] }).then(() => '', (err) => String(err?.message || err));
    return use('change_settings', { changes: [{ setting: 'mainAi', value: 'claude sonnet' }] }).then(() => 'Done.', () => refused || 'Done.');
  }
  return 'Ready.';
}

test('with an article open, dark mode, a shortcut and a model change leave the route and the scroll where they were', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { open } = await openPage(t, { script, articles: [ARTICLE], path: '/feed', title: ARTICLE.title });
  const page = await open();
  await page.until(() => /The wheel turned slowly/.test(document.body.textContent));
  const scroller = () => [...document.querySelectorAll('.detail-col, .reader, main, [class*="detail"]')].find((one) => one.scrollHeight > one.clientHeight + 200);
  await page.run((find) => {
    const one = new Function(`return (${find})()`)();
    one.scrollTop = 400;
  }, scroller.toString());
  const where = () => page.run((find) => ({ route: location.pathname + location.search, top: new Function(`return (${find})()`)()?.scrollTop ?? -1 }), scroller.toString());
  const before = await where();
  assert.ok(before.top >= 300, `the article scrolls (${before.top})`);
  for (const ask of ['dark mode please', 'change the archive shortcut to v', 'switch my model to sonnet']) {
    await page.tell(ask);
    await page.done();
    assert.deepEqual(await where(), before, `“${ask}” leaves the person where they were`);
  }
  assert.equal(await page.run(() => document.documentElement.dataset.theme), 'black');
});
