/**
 * Browser verification for the neutral "Open AI settings" notice on a fresh Brief when AI is not set up.
 * Synthetic data only; zero external requests. Optional screenshots to /tmp via AI_NOTICE_SHOTS=1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import choices from '../server/modules/choices/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const SHOTS = process.env.AI_NOTICE_SHOTS === '1';
const HOUR_MS = 3_600_000;

async function startBriefServer(t) {
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { type: 'none' },
    interests: { status: 'chosen', topics: [] },
    accounts: 'later',
    feeds: [],
  });
  const nowMs = Date.now();
  const seeder = {
    id: 'seed',
    async start(ctx) {
      await ctx.store.upsertItems('mail:demo-home', [
        {
          externalId: 'note-1',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Tea on Sunday afternoon',
          author: 'Alex <alex@friends.example.com>',
          sender: 'alex@friends.example.com',
          excerpt: 'Let us know if Sunday around 3 works.',
          body: 'Let us know if Sunday around 3 works.',
          publishedAt: nowMs - 2 * HOUR_MS,
        },
        {
          externalId: 'note-2',
          kind: 'mail',
          sourceLabel: 'Home',
          title: 'Bookshop reading next Thursday',
          author: 'Corner Bookshop <events@bookshop.example.com>',
          sender: 'events@bookshop.example.com',
          excerpt: 'Doors open at 18:30 with coffee beforehand.',
          body: 'Doors open at 18:30 with coffee beforehand.',
          publishedAt: nowMs - 4 * HOUR_MS,
        },
      ]);
      return {};
    },
  };

  const server = await startServer({
    dataDir,
    port: 0,
    fetchFn: async () => { throw new Error('Network disabled'); },
    modules: [
      seeder,
      choices,
      createAiModule({ detect: async () => ({ clis: [], local: [] }), checkKey: async () => {} }),
      layout,
      brief,
    ],
    refreshInBackground: false,
    onWarning: () => {},
  });
  t.after(() => server.close());
  return server;
}

test('Brief "Open AI settings" notice is neutral and visible at 1280x860 light', { skip: NO_BROWSER }, async (t) => {
  const server = await startBriefServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());

  const page = await browser.page(server.url, { width: 1280, height: 860, isDark: false, isPhone: false, scale: 2 });
  try {
    await page.until(() => {
      const btn = document.querySelector('.ai-notice button, .notice-line button');
      return btn && btn.textContent.includes('Open AI settings');
    });

    const info = await page.run(() => {
      const notice = document.querySelector('.ai-notice, .notice-line');
      const btn = notice?.querySelector('button');
      const box = notice?.getBoundingClientRect();
      return {
        text: notice?.textContent?.trim() || '',
        btnText: btn?.textContent?.trim() || '',
        btnClass: btn?.className || '',
        visible: Boolean(box && box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight),
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });

    assert.equal(info.innerWidth, 1280);
    assert.ok(info.btnText.includes('Open AI settings'), `Expected "Open AI settings" button, got: ${info.btnText}`);
    assert.ok(info.btnClass.includes('fallback-link'), `Expected fallback-link class, got: ${info.btnClass}`);
    assert.equal(info.visible, true, 'Notice must be visible within 1280x860 viewport');
    assert.ok(info.overflow <= 1, `Desktop horizontal overflow: ${info.overflow}`);

    if (SHOTS) {
      await page.picture(path.join('/tmp', 'ai-notice-1280-light.png'));
    }

    assert.deepEqual(page.problems, [], `Desktop browser errors: ${page.problems.join('; ')}`);
  } finally {
    await page.close();
  }
});

test('Brief "Open AI settings" notice is neutral and visible at 390x844 mobile light (dpr 2)', { skip: NO_BROWSER }, async (t) => {
  const server = await startBriefServer(t);
  const browser = await openBrowser();
  t.after(() => browser.close());

  const page = await browser.page(server.url, { width: 390, height: 844, isDark: false, isPhone: true, scale: 2 });
  try {
    await page.call('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });

    await page.until(() => {
      const btn = document.querySelector('.ai-notice button, .notice-line button');
      return btn && btn.textContent.includes('Open AI settings');
    });

    const info = await page.run(() => {
      const notice = document.querySelector('.ai-notice, .notice-line');
      notice?.scrollIntoView({ block: 'center', inline: 'nearest' });
      const btn = notice?.querySelector('button');
      const box = notice?.getBoundingClientRect();
      return {
        text: notice?.textContent?.trim() || '',
        btnText: btn?.textContent?.trim() || '',
        btnClass: btn?.className || '',
        visible: Boolean(box && box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight),
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });

    assert.equal(info.innerWidth, 390, `Expected innerWidth 390, got ${info.innerWidth}`);
    assert.ok(info.btnText.includes('Open AI settings'), `Expected "Open AI settings" button, got: ${info.btnText}`);
    assert.ok(info.btnClass.includes('fallback-link'), `Expected fallback-link class, got: ${info.btnClass}`);
    assert.equal(info.visible, true, 'Notice must be visible within 390x844 viewport');
    assert.ok(info.overflow <= 1, `Mobile 390px horizontal overflow: ${info.overflow}`);

    if (SHOTS) {
      await page.picture(path.join('/tmp', 'ai-notice-390-light.png'));
    }

    assert.deepEqual(page.problems, [], `Mobile browser errors: ${page.problems.join('; ')}`);
  } finally {
    await page.close();
  }
});
