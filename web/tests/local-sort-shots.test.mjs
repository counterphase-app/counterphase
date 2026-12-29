/**
 * Browser verification and opt-in screenshots for local-sort AI usage and AI settings dialog copy.
 * Synthetic data only; zero external requests.
 *
 * Opt-in screenshots:
 *   LOCAL_SORT_SHOTS=/path/to/dir node --test tests/local-sort-shots.test.mjs
 *   (or LOCAL_SORT_SHOTS=1 to write to /tmp)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openNewServer } from './new-server-helpers.mjs';

const RAW_SHOTS = process.env.LOCAL_SORT_SHOTS || '';
const SHOTS_DIR = RAW_SHOTS === '1' ? '/tmp' : RAW_SHOTS;

async function startServerWithSavedCalls(t, savedCount = 3) {
  const seedServer = await openNewServer({ after: () => {} });
  const dir = seedServer.dataDir;
  await seedServer.close();

  const store = await openFeedStore({ dataDir: dir });
  const aiState = store.readRecords('ai_state');
  const today = new Date().toLocaleDateString('en-CA');
  aiState.progress = {
    ...(aiState.progress || {}),
    agentSorting: {
      day: today,
      calls: 1,
      byJob: { mail: 1 },
      byDay: { [today]: 1 },
      saved: savedCount,
      savedByJob: { mail: savedCount },
      savedByDay: { [today]: savedCount },
    },
  };
  store.saveRecords({ ai_state: aiState });
  store.close();

  const server = await openNewServer(t, { dataDir: dir });
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return server;
}

test('AI usage dimmed saved row and scrolled AI dialog saved line render cleanly at 1280 and 390', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  if (SHOTS_DIR) await fs.mkdir(SHOTS_DIR, { recursive: true });

  const server = await startServerWithSavedCalls(t, 3);
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`;
  const browser = await openBrowser();
  t.after(() => browser.close());

  const saveShot = async (page, filename) => {
    if (!SHOTS_DIR) return;
    await page.picture(path.join(SHOTS_DIR, filename));
  };

  // ---- Desktop 1280×900 (light) ----
  const desk = await browser.page(`${server.origin}/settings#ai.usage`, { width: 1280, height: 900, isPhone: false, scale: 1, before });
  t.after(() => desk.close().catch(() => {}));
  await desk.until(() => Boolean(document.querySelector('#setting-ai\\.usage .use-saved')));
  await desk.run(() => document.getElementById('setting-ai.usage')?.scrollIntoView({ block: 'center' }));
  const deskUsage = await desk.run(() => {
    const row = document.querySelector('#setting-ai\\.usage .use-saved');
    return {
      innerWidth: window.innerWidth,
      label: row?.querySelector('span')?.textContent?.trim() || '',
      value: row?.querySelector('b')?.textContent?.trim() || '',
    };
  });
  assert.equal(deskUsage.innerWidth, 1280);
  assert.equal(deskUsage.label, 'Sorted on this computer');
  assert.equal(deskUsage.value, '3 agent requests avoided today');
  await saveShot(desk, 'ai-usage-1280-light.png');

  // Open AI settings dialog and scroll so #ai-sorting-saved is clearly in view
  await desk.goTo(`${server.origin}/settings#ai.use`);
  await desk.until(() => Boolean(document.getElementById('setting-ai.use')?.querySelector('button')));
  await desk.run(() => document.getElementById('setting-ai.use')?.querySelector('button')?.click());
  await desk.until(() => Boolean(document.querySelector('.ai-dialog[open] #ai-sorting-saved')));
  const deskDialog = await desk.run(() => {
    const dialog = document.querySelector('.ai-dialog[open]');
    const saved = document.getElementById('ai-sorting-saved');
    saved.scrollIntoView({ block: 'center' });
    const dRect = dialog.getBoundingClientRect();
    const sRect = saved.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      text: saved.textContent.trim(),
      inView: sRect.top >= dRect.top && sRect.bottom <= dRect.bottom,
    };
  });
  assert.equal(deskDialog.innerWidth, 1280);
  assert.equal(deskDialog.text, '3 agent requests avoided today by sorting on this computer.');
  assert.equal(deskDialog.inView, true, '#ai-sorting-saved must be visible inside desktop AI dialog');
  await saveShot(desk, 'ai-dialog-saved-1280-light.png');
  await desk.close();

  // ---- Mobile 390×844 (CDP mobile: true, dpr: 2, check innerWidth === 390) ----
  const mob = await browser.page(`${server.origin}/settings#ai.usage`, { width: 390, height: 844, isPhone: true, scale: 2, before });
  t.after(() => mob.close().catch(() => {}));
  await mob.until(() => Boolean(document.querySelector('#setting-ai\\.usage .use-saved')));
  await mob.run(() => document.getElementById('setting-ai.usage')?.scrollIntoView({ block: 'center' }));
  const mobUsage = await mob.run(() => {
    const row = document.querySelector('#setting-ai\\.usage .use-saved');
    return {
      innerWidth: window.innerWidth,
      dpr: window.devicePixelRatio,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      label: row?.querySelector('span')?.textContent?.trim() || '',
      value: row?.querySelector('b')?.textContent?.trim() || '',
    };
  });
  assert.equal(mobUsage.innerWidth, 390, 'mobile viewport innerWidth must be 390');
  assert.equal(mobUsage.dpr, 2);
  assert.equal(mobUsage.overflow, false, 'no horizontal overflow at 390');
  assert.equal(mobUsage.label, 'Sorted on this computer');
  assert.equal(mobUsage.value, '3 agent requests avoided today');
  await saveShot(mob, 'ai-usage-390.png');

  // Open AI settings dialog at 390 and scroll so #ai-sorting-saved is in view
  await mob.goTo(`${server.origin}/settings#ai.use`);
  await mob.until(() => Boolean(document.getElementById('setting-ai.use')?.querySelector('button')));
  await mob.run(() => document.getElementById('setting-ai.use')?.querySelector('button')?.click());
  await mob.until(() => Boolean(document.querySelector('.ai-dialog[open] #ai-sorting-saved')));
  const mobDialog = await mob.run(() => {
    const dialog = document.querySelector('.ai-dialog[open]');
    const saved = document.getElementById('ai-sorting-saved');
    saved.scrollIntoView({ block: 'center' });
    const dRect = dialog.getBoundingClientRect();
    const sRect = saved.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      dpr: window.devicePixelRatio,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      text: saved.textContent.trim(),
      inView: sRect.top >= dRect.top && sRect.bottom <= dRect.bottom,
    };
  });
  assert.equal(mobDialog.innerWidth, 390);
  assert.equal(mobDialog.dpr, 2);
  assert.equal(mobDialog.overflow, false);
  assert.equal(mobDialog.text, '3 agent requests avoided today by sorting on this computer.');
  assert.equal(mobDialog.inView, true, '#ai-sorting-saved must be visible inside mobile AI dialog');
  await saveShot(mob, 'ai-dialog-saved-390.png');
  await mob.close();
});
