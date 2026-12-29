/** What the small window of dictation shows, for every state it can be in. */
import { escapeHtml } from '../html.js';
import { iconSvg } from '../icons.js';

export const STAYS = 'Your voice stays on this computer and is deleted as soon as the words are there.';
export const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;
export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const PROBLEMS = {
  insecure: ['The microphone is off for this address', 'Browsers only allow it on a secure page. Open Counterphase on the computer it runs on, or through an address that starts with https.'],
  old: ['This browser cannot record', 'Update it, or open Counterphase in another browser.'],
  denied: ['The microphone is blocked for this page', 'Click the icon beside the address of this page, allow the microphone, and try again.'],
  system: ['Your computer does not let this browser use the microphone', 'Allow it in the privacy settings of your computer, under Microphone. Then start the browser again.'],
  none: ['No microphone found', 'Connect one and try again.'],
  busy: ['The microphone did not start', 'Another app may be using it. Close that app and try again.'],
  unheard: ['No words heard', 'Speak a little closer, or check which microphone your browser uses.'],
  full: ['This field is full', 'Make some room, or copy what you said.'],
};

const button = (what, label, isFirst = false) => `<button type="button" class="btn ${isFirst ? 'is-first' : ''}" data-dictation="${what}">${label}</button>`;
const buttons = (...html) => `<div class="dictation-buttons">${html.join('')}</div>`;
const asked = (title, text, ...html) => `<h3>${escapeHtml(title)}</h3>${text ? `<p>${escapeHtml(text)}</p>` : ''}${html.join('')}`;
const quote = (words) => `<p class="dictation-words is-kept">${escapeHtml(words)}</p>`;

export const renderBar = ({ done = 0, bytes }) => `
  <svg class="dictation-bar" viewBox="0 0 100 1" preserveAspectRatio="none" role="progressbar" aria-label="Speech model" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round((done / bytes) * 100)}"><rect class="is-rest" width="100" height="1"/><rect width="${Math.round((done / bytes) * 1000) / 10}" height="1"/></svg>`;

const VIEWS = {
  offer: ({ speech }) => asked('Speak instead of typing', `One download, ${megabytes(speech.bytes)}. After that it works without the internet.`,
    '<p class="dictation-model">Model: NVIDIA Parakeet TDT 0.6B v3, from Hugging Face</p>',
    `<p>${STAYS}</p>`, speech.problem ? `<p class="dictation-problem">${escapeHtml(speech.problem)}</p>` : '',
    buttons(button('fetch', speech.problem ? 'Try again' : 'Download model', true), button('close', 'Not now'))),
  fetching: ({ speech }) => asked('Downloading the speech model', '', renderBar(speech), `<p class="num">${megabytes(speech.done || 0)} of ${megabytes(speech.bytes)}</p>`,
    buttons(button('close', 'Hide'), button('stop-fetch', 'Stop'))),
  ready: () => asked('Dictation is ready', STAYS, buttons(button('again', 'Start speaking', true), button('close', 'Close'))),
  opening: () => asked('Opening the microphone…', 'Your browser may ask whether this page can use it.', buttons(button('cancel', 'Cancel'))),
  listening: ({ words, left, isCutOff }) => `
    <div class="dictation-top"><span class="dictation-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><b>Listening</b><span class="dictation-time num"></span></div>
    <p class="dictation-words ${words ? '' : 'is-empty'}">${words ? `<span>${escapeHtml(words)}</span>` : STAYS}</p>
    ${isCutOff ? '<p class="dictation-problem">No connection to Counterphase. Go on speaking: this page keeps what you say and tries again.</p>' : left <= 30 ? `<p class="dictation-problem">${left} seconds left.</p>` : ''}
    ${buttons(button('done', 'Done <kbd>Enter</kbd>', true), button('cancel', 'Cancel <kbd>Esc</kbd>'))}`,
  finishing: ({ words }) => `<div class="dictation-top"><b>Writing it down…</b></div>${words ? `<p class="dictation-words"><span>${escapeHtml(words)}</span></p>` : ''}${buttons(button('cancel', 'Cancel'))}`,
  added: ({ note, rest }) => `
    <div class="dictation-top">${iconSvg('check', 16)}<b>Added</b>${button('undo', 'Undo')}${button('close', 'Close')}</div>
    ${note ? `<p>${escapeHtml(note)}</p>` : ''}
    ${rest ? `<p>The field is full. This did not fit:</p>${quote(rest)}${buttons(button('copy', 'Copy'))}` : ''}`,
  lost: ({ message }) => asked('Your words are not there yet', `${message} What you said is still on this page.`, buttons(button('retry', 'Try again', true), button('cancel', 'Throw it away'))),
  gone: ({ words }) => asked('The text field is no longer open', 'This is what you said:', quote(words), buttons(button('copy', 'Copy', true), button('close', 'Close'))),
  full: ({ words }) => asked(...PROBLEMS.full, quote(words), buttons(button('copy', 'Copy', true), button('close', 'Close'))),
  copied: () => `<div class="dictation-top">${iconSvg('check', 16)}<b>Copied</b></div>`,
  problem: ({ problem }) => asked(...PROBLEMS[problem], buttons(['insecure', 'old'].includes(problem) ? '' : button('again', 'Try again', true), button('close', 'Close'))),
};

/** The states that ask something get the focus. During the others the person goes on in their text. */
export const ASKS = new Set(['offer', 'fetching', 'ready', 'lost', 'gone', 'full', 'problem']);

export const renderView = (view) => VIEWS[view.kind](view);

/** What a screen reader says by itself. The states that ask something get the focus, and are read then. */
export const spokenOf = (view) => ({
  opening: 'Opening the microphone', listening: view.isCutOff ? 'No connection. Your words are kept.' : 'Listening. Press Enter when you are done, or Escape to cancel.',
  finishing: 'Writing it down', added: `Added: ${view.words || ''}`, copied: 'Copied',
})[view.kind] || '';
