/** "Transcribe on this computer" as a person uses it, in a real browser. Invented show, synthetic sound, stand-in models. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { createAiModule } from '../server/modules/ai/index.mjs';
import { NO_BROWSER } from './browser.mjs';
import { speechStandIn } from './dictation-page-helpers.mjs';
import { OLLAMA } from './server-ai-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';

const RATE = 16_000;
const SHOW = 'https://harbour.example/feed';
const notes = 'Ines Calder visits the Oldwick tide gauge, which was moved to the north quay in 2026.';
const rss = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Harbour Notes</title>
  <item><guid>gauge</guid><title>The tide gauge, a year on</title><description>${notes}</description><pubDate>${new Date(Date.now() - 7_200_000).toUTCString()}</pubDate><itunes:duration>720</itunes:duration>
  <enclosure url="https://harbour.example/gauge.mp3" type="audio/mpeg" length="1000"/></item></channel></rss>`;
const LINES = [
  'Welcome to Harbour Notes. This week we are back at the north quay in Oldwick.',
  'A year ago the tide gauge was moved here from the old pier.',
  'Ines Calder looks after it, and she reads it twice a day.',
  'The highest tide she recorded was in January, at 5 metres.',
  'The council wants a second gauge by the lifeboat station.',
  'She thinks the new one could be working before the winter.',
];
const short = { n: 1, overview: 'Ines Calder’s highest reading at the north quay was 5 metres, in January.' };
const longer = { ...short, paragraphs: ['The gauge was moved to the north quay in Oldwick. The highest tide Ines Calder recorded was in January, at 5 metres.'], points: ['The council wants a second gauge by the lifeboat station.'] };

/** Twelve minutes of tones with a pause after every six seconds. */
function talk(seconds) {
  const samples = new Int16Array(seconds * RATE);
  for (let at = 0; at < samples.length; at += 1) samples[at] = at % (7 * RATE) < 6 * RATE ? Math.round(3000 * Math.sin(at / 6)) : 0;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length * 2, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(samples.length * 2, 40);
  return Buffer.concat([head, Buffer.from(samples.buffer)]);
}

const SILENT = `Object.defineProperties(HTMLMediaElement.prototype, {
  play: { configurable: true, value() { this.__on = true; this.dispatchEvent(new Event('play')); this.dispatchEvent(new Event('playing')); return Promise.resolve(); } },
  pause: { configurable: true, value() { this.__on = false; this.dispatchEvent(new Event('pause')); } },
  paused: { configurable: true, get() { return !this.__on; } },
});`;

test('one button, how far it is, and then the transcript with its times', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  // A clock that moves a second and a half for every part, so that there is an estimate to give.
  let clock = 0;
  const held = Promise.withResolvers();
  let part = 0;
  const speech = speechStandIn({
    summaryEveryMs: 100,
    episodes: {
      decoder: async () => ({ name: 'ffmpeg', path: '/invented' }), isLow: async () => false, estimateAfterMs: 0, now: () => (clock += 1500),
      download: async (_url, file) => fs.writeFile(file, Buffer.from('ID3\x04\0\0\0\0\0\0\xff\xfb\x90\0\0\0\0\0\0\0\0\0\0\0\0\0', 'latin1')),
      decode: async (_found, { output }) => fs.writeFile(output, talk(720)),
    },
  });
  Object.defineProperty(speech.said, 'words', {
    get() {
      const at = part;
      part += 1;
      // It stops a third of the way, so that the page can be looked at.
      return (at === 34 ? held.promise : Promise.resolve()).then(() => LINES[at % LINES.length]);
    },
  });
  const prompts = [];
  const ai = createAiModule({
    askLocal: async (request) => {
      prompts.push(request.prompt);
      const spoken = request.prompt.includes('Transcript:');
      const row = request.prompt.includes('"detail":true') && spoken ? longer : spoken ? short : { n: 1, overview: 'The Oldwick tide gauge was moved to the north quay in 2026.' };
      return { text: JSON.stringify({ items: [row] }) };
    },
    credentials: fakeCredentials(), platform: 'darwin', tickMs: 50, quietMs: 0, detect: async () => ({ clis: [], local: [] }),
  });
  const app = await openPaperPages(t, { ai: OLLAMA, modules: [ai, speech.module], feeds: [{ url: SHOW, title: 'Harbour Notes' }], pages: { [SHOW]: rss } });
  await app.person('/api/speech/fetch', {});
  while ((await app.person('/api/speech/status')).body.state !== 'ready') await new Promise((resolve) => setTimeout(resolve, 5));

  const tab = await app.page('/feed', { width: 1440, height: 900, isDark: true, before: `localStorage.setItem('counterphase.web.theme.v1', 'black');${SILENT}` });
  const shot = async (name) => process.env.TRANSCRIBE_SHOTS && tab.picture(path.join(process.env.TRANSCRIBE_SHOTS, `${name}.png`));
  const text = (css) => tab.run((selector) => document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() || '', css);
  await tab.run(() => [...document.querySelectorAll('[data-action="select-item"]')].find((one) => one.textContent.includes('The tide gauge'))?.click());
  const button = '[data-part="reader"] .media-acts [data-action="pod-transcribe"]';
  await tab.until((css) => document.querySelector(css), button);
  assert.equal(await text(button), 'Transcribe on this computer');
  assert.equal(await tab.run(() => document.querySelector('[data-part="reader"] .transcript-section')), null);
  await shot('transcribe-1-button');

  await tab.click(button);
  await tab.until(() => /About \d+ minutes? left|Less than a minute left/.test(document.querySelector('[data-part="reader"] .transcribe')?.textContent || ''));
  assert.match(await text('[data-part="reader"] .transcribe'), /Transcribing on this computer: \d+ of 12 minutes\. .*Cancel.*Stops if Counterphase restarts\./);
  await shot('transcribe-2-progress');

  // The page is closed and opened again: the server went on, and says how far it is.
  await tab.reload();
  await tab.until(() => document.querySelector('[data-part="reader"] .transcribe [data-action="pod-transcribe-cancel"]'));
  held.resolve();
  await tab.until(() => document.querySelector('[data-part="reader"] .transcript-made'));
  await tab.until(() => !/Writing the summary/.test(document.querySelector('[data-part="reader"] .transcript-made').textContent));
  if (await tab.run(() => Boolean(document.querySelector('[data-part="reader"] [data-action="pod-load-transcript"]')))) await tab.click('[data-part="reader"] [data-action="pod-load-transcript"]');
  await tab.until(() => document.querySelector('[data-part="reader"] .cue-row'));
  await tab.until(() => !/show notes/.test(document.querySelector('[data-part="reader"] .transcript-made').textContent));
  assert.ok(prompts.some((prompt) => prompt.includes('Transcript:') && prompt.includes('5 metres')), 'a model on this computer read it');
  assert.match(await text('[data-part="reader"] .transcript-made'), /^Transcribed on this computer, \d+ \w+\.$/);
  assert.equal(await tab.run((css) => document.querySelector(css), button), null, 'there is nothing left to transcribe');

  // A line takes the player to its time.
  const second = '[data-part="reader"] .transcript-list li:nth-child(2) .cue-row';
  await tab.run((css) => document.querySelector(css).scrollIntoView({ block: 'center' }), second);
  await tab.click(second);
  await tab.until((css) => document.querySelector(css).classList.contains('is-current'), second);
  await tab.run(() => document.querySelector('[data-part="reader"] .media-acts').scrollIntoView({ block: 'start' }));
  await shot('transcribe-3-finished');
});
