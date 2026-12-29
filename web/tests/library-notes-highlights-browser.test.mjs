import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { renderKnowledgeMarkdown, mergeKnowledgeMarkdown } from '../server/modules/knowledge/format.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { MAILS, startListWorld, STORIES } from './list-presentation-fixture.mjs';

const SHOTS = process.env.COUNTERPHASE_LIB_SHOTS || '';
const shot = (page, name) => (SHOTS ? page.picture(path.join(SHOTS, `${name}.png`)) : undefined);

async function writeNote(page, text) {
  await page.until(() => document.activeElement?.matches('.passage-note textarea'));
  await page.run((value) => {
    document.activeElement.value = value;
    document.activeElement.form.requestSubmit();
  }, text);
}

test('knowledge Markdown export keeps highlights stored under quote as well as text', () => {
  const md = renderKnowledgeMarkdown({
    item: { id: 'art-1', title: 'Harbour Notes', sourceLabel: 'Harbour Journal', sourceUrl: 'https://harbour.example/1', publishedAt: Date.UTC(2026, 11, 20), kind: 'reading' },
    summary: 'Short overview.',
    highlights: [{ id: 'hl-1', quote: 'The ferry timetable changes in spring.', note: 'Check Monday' }],
    note: 'Ask the harbour master.',
  });
  assert.ok(md.includes('> The ferry timetable changes in spring.'), md);
  assert.ok(md.includes('- Note: Check Monday'), md);
  assert.ok(md.includes('Ask the harbour master.'), md);

  const merged = mergeKnowledgeMarkdown(md, {
    highlights: [
      { id: 'hl-1', quote: 'The ferry timetable changes in spring.', note: 'Check Monday' },
      { id: 'hl-2', quote: 'Second passage from the jetty.' },
    ],
  }, {});
  assert.ok(merged.content.includes('> Second passage from the jetty.'), merged.content);
});

test('Library Notes & highlights fixes all highlighting/note faults, places Notes under reader title, redirects legacy routes, finds note text, and exports Markdown', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const fixture = await startListWorld(t, {
    mails: MAILS,
    stories: [
      ...STORIES.slice(0, 3),
      { kind: 'podcast', title: 'Spring on the estuary', body: 'Harbour pilots discuss the spring tides and the new buoy lights along the channel.', h: 2, score: 85, durationSec: 1800 },
    ],
  });
  const browser = await openBrowser();
  t.after(() => browser.close());

  const page = await browser.page(null, {
    width: 1440, height: 900,
    before: `(() => {
      localStorage.clear();
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(fixture.token)});
      window.__downloads = [];
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        if (blob instanceof Blob) {
          const entry = { type: blob.type, text: '' };
          window.__downloads.push(entry);
          blob.text().then((txt) => { entry.text = txt; });
        }
        return origCreate(blob);
      };
    })();`,
  });
  t.after(() => page.close().catch(() => {}));

  // 1. Open article in Feed, select text in designed reader (.tx) and highlight with H!
  await page.goTo(fixture.origin + '/feed');
  const articleTitle = STORIES[1].title;
  const articleId = await page.until((title) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.textContent.includes(title))?.dataset.id, articleTitle);
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), articleId);
  await page.until(() => document.querySelector('.reader-in .tx p'));

  await page.run(() => {
    const p = document.querySelector('.reader-in .tx p');
    const r = document.createRange();
    r.setStart(p.firstChild, 0);
    r.setEnd(p.firstChild, 30);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.until(() => !document.querySelector('.selection-bar')?.hidden);
  await page.press('h');
  await page.until(() => (CSS.highlights.get('kept')?.size ?? 0) === 1);

  // 2. Press N on article (0 notes yet) -> adds note, Notes block directly under title/summary (above body), with time, edit, delete.
  await page.press('n');
  await writeNote(page, 'Verify bridge timetable cobalt88');
  await page.until(() => document.querySelector('[data-part="reader"] .item-notes .passage-words')?.textContent?.includes('cobalt88'));
  const placement = await page.run(() => {
    const notes = document.querySelector('[data-part="reader"] .item-notes');
    const title = document.querySelector('[data-part="reader"] .detail-title');
    const body = document.querySelector('[data-part="reader"] .tx, [data-part="reader"] .afg');
    return {
      heading: notes?.querySelector('h2')?.textContent?.trim(),
      time: notes?.querySelector('.note-time')?.textContent?.trim(),
      edit: Boolean(notes?.querySelector('[data-action="change-item-note"]')),
      del: Boolean(notes?.querySelector('[data-action="remove-item-note"]')),
      afterTitle: Boolean(title && notes && notes.getBoundingClientRect().top >= title.getBoundingClientRect().top),
      aboveBody: Boolean(!body || notes.getBoundingClientRect().top < body.getBoundingClientRect().top),
    };
  });
  assert.equal(placement.heading, 'Notes');
  assert.ok(placement.time);
  assert.equal(placement.edit, true);
  assert.equal(placement.del, true);
  assert.equal(placement.afterTitle, true, JSON.stringify(placement));
  assert.equal(placement.aboveBody, true, JSON.stringify(placement));

  // Row/card shows note mark with count.
  const artMark = await page.run((id) => document.querySelector(`[data-part="list"] [data-id="${id}"] .item-note-mark`)?.textContent?.trim(), articleId);
  assert.equal(artMark, '1');
  await shot(page, 'lib-tab2-reader-notes');

  // 3. Add a note on podcast (without saving it!) and mark it Done; add a note & highlight on Mail and archive it.
  const podId = await page.until(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.textContent.includes('Spring on the estuary'))?.dataset.id);
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), podId);
  await page.until(() => document.querySelector('[data-part="reader"]')?.textContent?.includes('Spring on the estuary'));
  await page.press('n');
  await writeNote(page, 'Listen to buoy lights segment');
  await page.until(() => document.querySelector('[data-part="reader"] .item-notes')?.textContent?.includes('buoy lights'));
  const podSaved = await page.run(async (id, origin, token) => {
    const res = await fetch(`${origin}/api/items`, { headers: { 'X-Counterphase-Token': token } });
    return (await res.json()).items.find((i) => i.id === id)?.saved;
  }, podId, fixture.origin, fixture.token);
  assert.equal(podSaved, false, 'writing a note must not silently save the item');
  await page.click(`[data-reader-toolbar] [data-action="done"][data-id="${podId}"]`);
  await page.until((id) => !document.querySelector(`[data-part="list"] [data-id="${id}"]`), podId);

  // Mail note + highlight + archive
  await page.click('[data-action="nav"][data-section="mail"]');
  const mailTitle = MAILS[0].subject;
  const mailId = await page.until((title) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')]
    .find((node) => node.textContent.includes(title))?.dataset.id, mailTitle);
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), mailId);
  await page.until((title) => document.querySelector('[data-part="reader"]')?.textContent?.includes(title), mailTitle);
  await new Promise((r) => setTimeout(r, 25));
  await page.press('n');
  await writeNote(page, 'Bring two crates amber99');
  await page.until(() => document.querySelector('[data-part="reader"] .item-notes')?.textContent?.includes('amber99'));
  const mailMark = await page.run((id) => document.querySelector(`[data-part="list"] [data-id="${id}"] .item-note-mark`)?.textContent?.trim(), mailId);
  assert.equal(mailMark, '1');
  await page.click(`[data-reader-toolbar] [data-action="done"][data-id="${mailId}"]`);
  await page.until((id) => !document.querySelector(`[data-part="list"] [data-id="${id}"]`), mailId);

  // 4. Legacy Settings #saved and /saved/notes both route straight to Library › Notes & highlights!
  await page.goTo(fixture.origin + '/settings#saved');
  await page.until(() => location.pathname === '/library/notes' && document.querySelector('[data-library-list="notes"]'));
  await page.goTo(fixture.origin + '/saved/notes');
  await page.until(() => location.pathname === '/library/notes' && document.querySelectorAll('.passages-of').length === 3);

  // Verify newest-first ordering (mail -> podcast -> article) and click highlight opens article & paints it!
  const titles = await page.run(() => [...document.querySelectorAll('.passages-of .passages-from b')].map((b) => b.textContent.trim()));
  assert.equal(titles[0], mailTitle, JSON.stringify(titles));
  await shot(page, 'lib-tab2-notes-highlights');

  // Click the article's highlight -> opens article and paints kept highlight!
  await page.run(() => document.querySelector('.passages [data-action="open-highlight"]')?.click());
  await page.until(() => document.querySelector('[data-part="reader"] .detail-title')?.textContent?.includes('quay bridge')
    && (CSS.highlights.get('kept')?.size ?? 0) === 1);

  // Edit a note in place, delete a note in place, reload -> stays on /library/notes with edits persisted!
  await page.click(`.passages-of[data-id="${mailId}"] [data-action="change-item-note"]`);
  await writeNote(page, 'Bring three crates amber99');
  await page.until((id) => document.querySelector(`.passages-of[data-id="${id}"] .passage-words`)?.textContent?.includes('three crates'), mailId);
  await page.click(`.passages-of[data-id="${podId}"] [data-action="remove-item-note"]`);
  await page.until((id) => !document.querySelector(`.passages-of[data-id="${id}"]`), podId);
  await page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await page.reload();
  await page.until(() => location.pathname === '/library/notes' && document.querySelectorAll('.passages-of').length === 2);
  assert.ok((await page.run((id) => document.querySelector(`.passages-of[data-id="${id}"]`)?.textContent, mailId)).includes('three crates'));

  // 5. Export Markdown (single item and all) contains the highlight text!
  await page.click(`.passages-of[data-id="${articleId}"] [data-action="download-highlights"]`);
  await page.until(() => window.__downloads.length >= 1 && window.__downloads[0].text.includes('ferry timetable'));
  await page.click('.passages .highlight-download [data-action="download-highlights"]');
  await page.until(() => window.__downloads.length >= 2 && window.__downloads[1].text.includes('three crates') && window.__downloads[1].text.includes('ferry timetable'));

  // 6. Search ("Find or ask") finds note text for both the article and the archived mail!
  await page.click('[data-action="open-find"]');
  await page.until(() => document.activeElement?.id === 'find-input');
  await page.type('cobalt88');
  await page.until((title) => [...document.querySelectorAll('.find-row')].some((row) => row.textContent.includes(title)), articleTitle);
  await page.run(() => {
    const input = document.getElementById('find-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.type('amber99');
  await page.until((title) => [...document.querySelectorAll('.find-row')].some((row) => row.textContent.includes(title)), mailTitle);

  assert.deepEqual(page.problems.filter((p) => !p.includes('/api/ai/')), []);
});
