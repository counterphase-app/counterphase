/** A server with an invented recogniser, and a browser whose microphone beeps. Nothing is recorded or fetched. */
import fs from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

import { writeTar } from '../../packaging/build-release.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { createSpeechModule } from '../server/modules/speech/index.mjs';
import { openBrowser } from './browser.mjs';
import { openCalendarServer } from './calendar-page-helpers.mjs';
import { article, ok, PAPER } from './server-rules-helpers.mjs';

const PROGRAM = gzipSync(writeTar([{ name: 'package/a.node', bytes: Buffer.from('program'), executable: true }]));
const PARTS = {
  program: { name: 'program.tgz', url: 'https://files.example.org/p', size: PROGRAM.length, sha256: '', holds: ['a.node'] },
  model: [{ name: 'model.bin', url: 'https://files.example.org/m', size: 682e6, sha256: '' }],
};

/** The speech module with an invented recogniser and an invented download, for any test server. */
export function speechStandIn({ isReady = true, unsupported = false, ...more } = {}) {
  const said = { words: 'Lunch with Noor on Friday at noon.', fails: false };
  const coming = { fails: '', part: 0.3, gate: Promise.withResolvers() };
  if (isReady) coming.gate.resolve();
  const speech = createSpeechModule({
    ...more,
    engine: { warm() {}, isBusy: () => false, stop: async () => {}, words: async () => {
      if (said.fails) throw new Error('No');
      return said.words;
    } },
    model: {
      parts: unsupported ? null : /** @type {any} */ (PARTS), memory: 8 * 1024 ** 3,
      download: async (part, file, { onProgress, signal }) => {
        if (part.name === 'program.tgz') return void (await fs.writeFile(file, PROGRAM));
        onProgress(part.size * coming.part);
        await Promise.race([coming.gate.promise, new Promise((resolve) => signal.addEventListener('abort', resolve))]);
        if (coming.fails) throw Object.assign(new Error('x'), { code: coming.fails });
        if (!signal.aborted) await fs.writeFile(file, 'model');
      },
    },
  });
  return { module: speech, said, coming };
}

/** @param {any} t @param {{ isReady?: boolean, unsupported?: boolean, items?: any[], extraModules?: any[] }} [options] */
export async function openDictation(t, { isReady = true, unsupported = false, items = [1, 2, 3].map((n) => article(n)), extraModules = [] } = {}) {
  const { module: speech, said, coming } = speechStandIn({ isReady, unsupported });
  const server = await openCalendarServer(t, {
    modules: [...extraModules, speech, createRulesModule()], feeds: [PAPER], seed: (store) => store.recordFetch(PAPER.url, items, ok),
  });
  await server.post('brief/choices', { panel: { order: ['month'], folded: [] } });
  if (isReady && !unsupported) {
    await server.post('speech/fetch', {});
    while ((await server.person('/api/speech/status')).body.state !== 'ready') await new Promise((resolve) => setTimeout(resolve, 5));
  }
  let browser = null;
  return {
    ...server, said, coming,
    async page(path = '/', size = {}) {
      if (!browser) {
        browser = await openBrowser({ flags: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
        t.after(() => browser.close());
      }
      const page = await browser.page(server.origin + path, { ...size, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});${size.before || ''}` });
      await page.until(() => document.querySelector('.brief, [data-brief-board], .cal, [data-action="select-item"], .item-card, .settings-body'));
      return page;
    },
  };
}

export const kind = () => (document.querySelector('.dictation').hidden ? '' : document.querySelector('.dictation').dataset.kind);
export const isKind = (wanted) => !document.querySelector('.dictation').hidden && document.querySelector('.dictation').dataset.kind === wanted;
export const textOf = (selector) => document.querySelector(selector)?.innerText.replace(/\s+/g, ' ').trim() || '';
export const has = (selector, text) => document.querySelector(selector)?.innerText.replace(/\s+/g, ' ').includes(text);
/** The next time the page asks for the microphone, it gets this. */
export const refuse = (name, message = '') => void (navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException(message, name)));
