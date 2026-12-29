import assert from 'node:assert/strict';
import test from 'node:test';
import { PRESS } from '../src/agent/table.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';

const mockSpeech = () => {
  const synth = new EventTarget();
  Object.assign(synth, {
    voices: [], spoken: [], calls: [], paused: false,
    getVoices() { return this.voices; },
    speak(utterance) { this.spoken.push(utterance); },
    pause() { this.calls.push('pause'); this.paused = true; },
    resume() { this.calls.push('resume'); this.paused = false; },
    cancel() { this.calls.push('cancel'); },
    changeVoices(voices) {
      this.voices = voices;
      this.dispatchEvent(new Event('voiceschanged'));
    },
  });
  Object.defineProperty(window, 'speechSynthesis', { value: synth });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
};

const read = '[data-action="focus-read-aloud"]';
const stop = '[data-action="focus-read-aloud-stop"]';
const speed = '[data-action="focus-read-aloud-speed"]';
const local = { name: 'Local English', lang: 'en-GB', voiceURI: 'on-device', localService: true };
const remote = { name: 'Remote English', lang: 'en', voiceURI: 'remote', default: true, localService: false };
const paragraph = 'The harbour is quiet at dawn. The fishing boats are tied to the quay.';

test('every Read aloud action is person-only', () => {
  for (const name of ['focus-read-aloud', 'focus-read-aloud-stop', 'focus-read-aloud-speed']) {
    assert.equal(PRESS[name], 'person');
  }
});

test('Focus uses matching on-device voices only after a person starts and stops for interruptions', { skip: NO_BROWSER }, async (t) => {
  const article = (name) => ({
    headers: { 'content-type': 'text/html' },
    body: `<article><h1>About ${name}</h1><p>${paragraph}</p><p>${(paragraph + ' ').repeat(10)}</p></article>`,
  });
  const { page } = await openPaperPages(t, {
    entries: [{ id: 'first', hoursAgo: 1 }, { id: 'second', hoursAgo: 2 }],
    pages: {
      'https://paper.example/first': article('first'),
      'https://paper.example/second': article('second'),
    },
  });
  const tab = await page('/feed', { width: 320, height: 420, before: `(${mockSpeech})()` });
  await tab.click('[data-action="select-item"][data-id]');
  await tab.press('f');
  await tab.until(() => document.querySelector('.focus .prose.is-whole'));
  const spoken = () => tab.run(() => speechSynthesis.spoken.map(({ text, voice, rate }) => ({ text, voice: voice.voiceURI, rate })));
  const setVoices = (voices) => tab.run((list) => speechSynthesis.changeVoices(list), voices);
  const status = () => tab.run(() => document.querySelector('.focus-speech-status').textContent);

  await tab.click(read);
  assert.match(await status(), /No matching on-device voice/);
  assert.deepEqual(await spoken(), []);
  await setVoices([remote, { ...local, lang: 'fr' }, { ...local, localService: 1 }]);
  await tab.click(read);
  assert.match(await status(), /No matching on-device voice/);
  assert.deepEqual(await spoken(), []);

  await setVoices([remote, local]);
  assert.equal(await status(), '');
  await tab.run((selector) => document.querySelector(selector).click(), read);
  assert.deepEqual(await spoken(), [], 'late voices and synthetic clicks must not start speech');
  await tab.run((selector) => document.querySelector(selector).focus(), read);
  await tab.press('Enter');
  assert.deepEqual(await spoken(), [{ text: paragraph, voice: 'on-device', rate: 1 }]);
  await tab.click(read);
  assert.equal(await tab.run(() => speechSynthesis.paused), true);
  await tab.click(speed);
  await tab.press('>');
  assert.equal((await spoken()).length, 1);
  await tab.click(read);
  await tab.run(() => speechSynthesis.spoken[0].onend());
  assert.deepEqual((await spoken()).map(({ rate }) => rate), [1, 1.25]);
  assert.ok((await spoken())[1].text.length <= 220);
  assert.ok(await tab.run(() => [...document.querySelectorAll('.focus-speech button')].every((button) => {
    const box = button.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.height >= 44;
  })));

  await tab.click(read);
  await tab.click(stop);
  assert.equal(await tab.run(() => document.activeElement.dataset.action), 'focus-read-aloud');
  assert.equal(await tab.run(() => speechSynthesis.paused), false);
  await tab.click(read);
  await setVoices([remote]);
  await tab.run(() => speechSynthesis.spoken.at(-1).onend());
  assert.match(await status(), /No matching on-device voice/);
  assert.equal((await spoken()).length, 3, 'a missing voice never falls back between passages');

  await setVoices([local]);
  await tab.click(read);
  await tab.press('j');
  await tab.until(() => document.querySelector('.focus h1')?.textContent === 'About second'
    && document.querySelector('.focus .is-whole'));
  await tab.run(() => speechSynthesis.spoken.at(-1).onend());
  assert.equal((await spoken()).length, 4, 'a stale callback cannot restart after navigation');
  await tab.click(read);
  assert.equal((await spoken()).length, 5);
  await tab.run(() => {
    const audio = document.createElement('audio');
    document.body.append(audio);
    audio.dispatchEvent(new Event('play'));
    audio.remove();
  });
  assert.equal(await tab.run(() => speechSynthesis.calls.at(-1)), 'cancel');
  const afterMedia = await tab.run((selector) => ({
    label: document.querySelector(selector)?.textContent,
    article: document.querySelector('.focus h1')?.textContent,
    chrome: document.querySelector('.focus-head')?.innerText,
  }), read);
  assert.equal(afterMedia.label, 'Read aloud', JSON.stringify(afterMedia));

  await tab.click(read);
  await tab.press('Escape');
  assert.equal(await tab.run(() => speechSynthesis.calls.filter((call) => call === 'cancel').length), 5);
  assert.equal(await tab.run(() => document.querySelector('.focus')), null);
  await tab.close();

  const unsupported = await page('/feed', { before: 'window.SpeechSynthesisUtterance = undefined;' });
  await unsupported.click('[data-action="select-item"][data-id]');
  await unsupported.press('f');
  await unsupported.until(() => document.querySelector('.focus.is-reading'));
  assert.equal(await unsupported.run((selector) => document.querySelector(selector), read), null);
});
