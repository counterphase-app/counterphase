/** Every text box can be dictated into (finding 60). Invented data only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { has, isKind, openDictation, speechStandIn } from './dictation-page-helpers.mjs';
import { aiStandIn, SORTED, startMailPage } from './mail-page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 110_000 };
const SRC = path.join(import.meta.dirname, '../src');

/** Every box with a microphone, by its id or name. A new box has to go here or below. */
const WITH = `ask-input reader-ask find-input agent-input assist-say draft-instruction draft-text draft-subject brief-reply-
  search-input settings-search feed-source-find people-find transcript-search-input pr-archive-search-input
  quick-note note-composer-title note-composer-body note-edit-title note-edit-body passage-note note-text
  brief-journal-input journal-edit-input cal-line cal-form-title cal-form-place cal-form-note
  goal-input interest-input rule-text rule-words mute-word favourite-name-input start-add-text start-priority-text
  src-address src-discovery-query x-topic-input add-task-title task-add-title task-add-note msg-reply dll-edit- dll-flag-
  tracking-rename-input social-reply-text share-post-text glance-reminder rm-title rm-note ask-title ask-summary context-field place-name place-town countdown-name countdown-widget`.split(/\s+/);

/** Boxes without one, and why. */
const WITHOUT = {
  'a password, key or token': ['password', 'calendarAddress', 'x-key-input', 'key', 'start-todoist-token', 'todoist-token-input', 'mail-private-address', 'social-app-password'],
  'an address of a person, account or server': ['address', 'calendarServer', 'host', 'user', 'smtpHost', 'calendarUser', 'url', 'people-address', 'x-people-input', 'label-rule-value', 'draft-to', 'compose-link', 'journal-link-input', 'social-handle', 'social-server'],
  'a number, date or time': ['port', 'smtpPort'],
  'a folder, file or code': ['journal-files-path', 'progress-folder-input', 'path-', 'notes-folder-path', 'work-file-path', 'mail-attach-folder-input', 'customization-json-input', 'override-jsonc-input', 'about-report-text', 'x-model-input', 'ai-model-', 'model'],
  'one word or a name, or words to repeat exactly': ['label', 'agent-name', 'glance-clock-input', 'brief-name', 'mail-sign-as', 'keep-words'],
};

/** What has no id of its own, told by its markup. */
const NAMED = [[/reader-ask/, 'reader-ask'], [/aria-label="Your note"/, 'passage-note'], [/data-draft="msg-reply/, 'msg-reply'], [/name="\$\{name\}" aria-label="\$\{label\}"/, 'context-field'],
  [/ask-card-\$\{id\}-title/, 'ask-title'], [/ask-card-\$\{id\}-summary/, 'ask-summary'], [/placeholder="Town or city"/, 'place-town'], [/placeholder="What you look forward to" aria-label="Name"/, 'countdown-widget'],
  [/id="draft-\$\{field\}"/, 'draft-to'], [/compose-link-feedback/, 'compose-link'], [/about-report-text/, 'about-report-text']];
const SKIPPED = /type="(?:range|checkbox|radio|file|hidden|color|date|time|datetime-local|number)"/;

function boxesIn(text) {
  const found = [];
  for (const match of text.matchAll(/<(?:input|textarea|mail-body-editor)\b/g)) {
    const at = match.index;
    let depth = 0;
    let end = at;
    // To the end of the tag, past the `>` of what stands in `${…}`.
    for (; end < text.length; end += 1) {
      if (text.startsWith('${', end)) depth += 1;
      else if (text[end] === '}' && depth) depth -= 1;
      else if (text[end] === '>' && !depth) break;
    }
    const tag = text.slice(at, end + 1);
    if (SKIPPED.test(tag)) continue;
    const name = NAMED.find(([pattern]) => pattern.test(tag))?.[1] || /\bid="([^"$]+)/.exec(tag)?.[1] || /\bname="([^"$]+)/.exec(tag)?.[1] || tag.slice(0, 80);
    const rest = text.slice(end + 1, end + 700).replace(/^(?:(?!<\/textarea>|<\/mail-body-editor>)[\s\S])*?<\/(?:textarea|mail-body-editor)>/, (inner) => (match[0] === '<input' ? inner : ''));
    const hasMic = /withMic\(`\s*$/.test(text.slice(0, at)) || /^\s*(?:`\}\s*)?(?:\$\{clear[^\n]*\n\s*)?(?:\$\{renderMic\(\)\}|\$\{hasAi\(state\) \? `<button type="button" class="ib" data-mic)/.test(rest);
    found.push({ name, hasMic });
  }
  return found;
}

test('every text box in the source has the microphone, or a reason why not', async () => {
  const excluded = new Set(Object.values(WITHOUT).flat());
  const seen = new Set();
  const wrong = [];
  for (const file of await fs.readdir(SRC, { recursive: true })) {
    // The files of design/ keep the drawings; only the quick note of Glance is used from there.
    if (!/\.m?js$/.test(file) || (/^design\//.test(file) && file !== 'design/glance.js')) continue;
    const text = await fs.readFile(path.join(SRC, file), 'utf8');
    for (const { name, hasMic } of boxesIn(text)) {
      if (file === 'shared/parts.js') continue;
      // One function there makes the text, date and time fields.
      if (name === 'context-field') {
        seen.add(name);
        assert.match(text, /type === 'text' \? withMic\(input, \{ ai: false \}\) : input/);
        continue;
      }
      if (file === 'places/calendar/card.js' && name.startsWith('<input type="${type}"')) continue;
      if (name === 'draft-text' || WITH.includes(name)) {
        seen.add(name);
        if (!hasMic) wrong.push(`${file}: ${name} has no microphone`);
      } else if (excluded.has(name)) {
        if (hasMic) wrong.push(`${file}: ${name} should have none`);
      } else wrong.push(`${file}: ${name} is in neither list`);
    }
    for (const [, id, rest] of text.matchAll(/renderField\(\{\s*id: '([^']+)'([\s\S]*?)\}\)/g)) {
      const isOff = /hasMic: false/.test(rest);
      if (WITH.includes(id)) seen.add(id);
      if (isOff !== excluded.has(id) || (!isOff && !WITH.includes(id))) wrong.push(`${file}: ${id} ${isOff ? 'has none' : 'has one'}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(WITH.filter((name) => !seen.has(name) && !name.startsWith('cal-form-place')), []);
});

async function dictate(page, selector) {
  await page.click(`:has(> ${selector}) > [data-mic]`);
  await page.until(has, '.dictation', 'Done');
  await page.until(() => !document.querySelector('.dictation-words.is-empty'));
  // A real click: it fails when the window is under something, or out of reach behind a dialog.
  await page.click('[data-dictation="done"]');
  await page.until(isKind, 'added');
}

/** The microphone stands inside its box, over no other button, and the box is as high as without it. */
function measure(selector) {
  const field = document.querySelector(selector);
  field.scrollIntoView({ block: 'center' });
  const mic = field.parentElement.querySelector('[data-mic]');
  const box = (one) => one.getBoundingClientRect();
  const [f, m] = [box(field), box(mic)];
  const problems = [];
  if (!m.width) return [`${selector}: not shown`];
  const frame = field.parentElement.matches('.mic-field, .rb-text') ? f : box(field.parentElement);
  if (m.left < frame.left - 1 || m.right > frame.right + 1 || m.top < frame.top - 1 || m.bottom > frame.bottom + 1) problems.push('stands outside its box');
  if (m.right > innerWidth) problems.push('is off the screen');
  if (m.right > f.left && m.left < f.right - parseFloat(getComputedStyle(field).paddingRight) - 1) problems.push('covers the text');
  if (field.tagName === 'INPUT' && Math.abs((m.top + m.bottom) / 2 - (f.top + f.bottom) / 2) > 2) problems.push('is not in the middle');
  for (const button of (field.closest('#all-boxes') || document).querySelectorAll('button')) {
    const b = box(button);
    if (button !== mic && b.width && button.closest('form, .compose, header, .reply-assist') === field.closest('form, .compose, header, .reply-assist')
      && b.left < m.right - 1 && b.right > m.left + 1 && b.top < m.bottom - 1 && b.bottom > m.top + 1) problems.push(`covers ${button.outerHTML.slice(0, 80)}`);
  }
  const wrapper = field.parentElement;
  if (wrapper.matches('.mic-field')) {
    const before = [f.width, f.height];
    const place = document.createComment('');
    wrapper.replaceWith(place);
    place.after(field);
    const plain = box(field);
    // The other way round it keeps its place in the page.
    place.replaceWith(wrapper);
    wrapper.prepend(field);
    if (Math.abs(before[1] - plain.height) > 1) problems.push(`is ${before[1]} high, ${plain.height} without`);
    if (before[0] < plain.width - 2) problems.push(`is ${before[0]} wide, ${plain.width} without`);
  }
  return problems.map((one) => `${selector}: ${one}`);
}

const stamp = (at) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

test('“Say what to change” and the reply take spoken words at the caret, and nothing is asked or sent', browser, async (t) => {
  const asked = [];
  const ai = aiStandIn(async ({ systemPrompt, prompt }) => {
    if (systemPrompt.includes('"intents"') || systemPrompt.includes('{"text":"..."} with the whole body')) {
      asked.push(prompt);
      return { tokens: [1, 1], text: '{"text":"Hello."}' };
    }
    const { mails } = JSON.parse(prompt);
    return { tokens: [9, 3], text: JSON.stringify({ items: (mails || []).map(({ n, subject }) => {
      const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'An ordinary mail.' };
      return { n, ...made, ...(hours ? { due: stamp(Date.now() + hours * 3_600_000) } : {}) };
    }) }) };
  });
  const speech = speechStandIn();
  speech.said.words = 'and warmer';
  const app = await startMailPage({ modules: [ai, speech.module] });
  t.after(() => app.close());
  await app.call('speech/fetch', {});
  await app.until(async () => (await app.call('speech/status')).state === 'ready');
  const chrome = await openBrowser({ flags: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  t.after(() => chrome.close());
  const page = await chrome.page(`${app.origin}/brief`, { width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  const id = await page.until(() => [...document.querySelectorAll('[aria-labelledby="part-needs"] .br')].find((li) => li.textContent.includes('book stall'))?.dataset.id);
  await page.run((id) => document.querySelector(`[data-key="br-${id}"] .btr [data-action="brief-row-reply"]`).click(), id);
  await page.until(() => document.querySelector('#assist-say'));
  await page.run(() => document.querySelector('#draft-text').focus());
  await page.type('See you Friday.');
  await page.until(() => document.querySelector('#assist-say').placeholder === 'Say what to change');
  await page.click('#assist-say');
  await page.type('Make it shorter please');
  await page.run(() => document.querySelector('#assist-say').setSelectionRange(15, 15));
  await dictate(page, '#assist-say');
  assert.equal(await page.run(() => document.querySelector('#assist-say').value), 'Make it shorter and warmer please');
  await page.click('[data-dictation="undo"]');
  speech.said.words = 'Bring the keys.';
  await dictate(page, '#draft-text');
  assert.match(await page.run(() => document.querySelector('#draft-text').innerText.trim()), /^See you Friday\. Bring the keys\.$/);
  await page.press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(asked, [], 'the agent was not asked');
  assert.equal(app.smtp.messages?.length || 0, 0, 'nothing was sent');

  const wrong = [];
  wrong.push(...await page.run(measure, '#assist-say'), ...await page.run(measure, '.rb-text > #draft-text'));
  await page.click('[data-action="reply-box-full"]');
  await page.until(() => document.querySelector('.compose-card #draft-subject'));
  for (const one of ['#draft-subject', '#assist-say']) wrong.push(...await page.run(measure, one));
  assert.equal(await page.run(() => document.querySelectorAll('#draft-to ~ [data-mic]').length), 0, 'addresses have none');
  await page.resize(320, 700);
  for (const one of ['#draft-subject', '#assist-say']) wrong.push(...await page.run(measure, one));
  await page.goTo(`${app.origin}/mail`);
  await page.until(() => document.querySelector('#search-input') && document.documentElement.hasAttribute('data-dictation'));
  wrong.push(...await page.run(measure, '#search-input'));
  assert.deepEqual(wrong, []);
});

/** The boxes of the other places as they stand in their forms, drawn by the page's own code where that is exported. */
async function drawAll() {
  const [{ withMic }, work, goals, tasks, dll, messages, days, transcript, feed, people, x] = await Promise.all([
    'shared/dictation/mic.js', 'places/work/views.js', 'places/algorithm/goalsViews.js', 'places/taskApps/views.js', 'shared/doneLooksLikeView.js', 'places/messages/message-item.js',
    'panel/dayWidgets.js', 'player/transcript.js', 'places/feed/views.js', 'places/settings/peopleDialog.js', 'places/settings/xSettings.js',
  ].map((file) => import(`/src/${file}`)));
  void x;
  const parts = [
    work.renderAdd({ work: {} }),
    goals.renderGoals({ goals: { data: { goals: [], proposals: [] }, input: '' }, server: {} }),
    tasks.renderTaskAddDialog({ taskApps: { addDialog: { provider: 'todoist' }, todoist: { connected: true } } }).replace('modal-backdrop task-add-backdrop', ''),
    dll.renderDoneLooksLike({ id: 'a', prefix: 'work', doneLooksLike: 'Done', editor: { id: 'a', mode: 'edit' } }),
    dll.renderDoneLooksLike({ id: 'b', prefix: 'work', doneLooksLike: 'Done', editor: { id: 'b', mode: 'flag' } }),
    messages.renderMessageControls({ messages: {} }, { kind: 'question', messageId: 'm', title: 'Which day?', allowFreeText: true, actions: [] }),
    days.renderWeather({ server: { brief: { choices: {} } } }),
    transcript.renderTranscript({}, { id: 'e', transcript: [{ text: 'Hello' }] }),
    feed.renderManageFavourites({ feed: { manageFavouritesOpen: true, favourites: [] }, items: [] }),
    people.renderPeople({ people: [{ id: 'p', title: 'Noor', handle: '@noor' }], hidden: 0, chosen: new Set(), followed: new Set(), go: 'Add' }),
    `<form class="tracking-rename-form">${withMic('<input type="text" id="tracking-rename-input">')}<button class="btn">Save</button><button class="btn">Cancel</button></form>`,
    `<div class="brief-waiting"><div class="wy-reply">${withMic('<textarea id="brief-reply-a" rows="3"></textarea>')}</div></div>`,
    `<form class="ask-review"><label>Title${withMic('<input name="title" id="ask-title">')}</label><label>Summary${withMic('<textarea name="summary" id="ask-summary" rows="6"></textarea>')}</label></form>`,
    `<section class="context-editor"><form><label>Title${withMic('<input type="text" id="context-title">')}</label></form></section>`,
    `<div class="src-add">${withMic('<input id="src-address" type="text">')}<button class="primary-pill">Add</button></div>`,
    `<div class="x-add">${withMic('<input type="text" id="x-topic-input">')}<button class="pill-btn">Add public topic</button></div>`,
    `<div class="pr-archive-search">${withMic('<input type="search" id="pr-archive-search-input" class="field">')}</div>`,
    `<form class="agent-row">${withMic('<input class="field" id="agent-input" type="text">')}<button class="btn is-first">Send instruction</button></form>`,
  ];
  const host = document.createElement('div');
  host.id = 'all-boxes';
  host.className = document.querySelector('.app')?.className || 'app';
  host.style.cssText = 'position:fixed;inset:0;z-index:990;display:block;overflow:auto;background:#fff;height:100%;width:100%;padding:8px';
  host.innerHTML = parts.map((html) => `<div style="margin:12px 0">${html}</div>`).join('');
  document.body.append(host);
  return [...host.querySelectorAll('[data-mic]')].map((mic, at) => {
    const field = mic.parentElement.querySelector('input, textarea');
    field.dataset.box = `${field.id || field.name || 'box'}-${at}`;
    return `[data-box="${field.dataset.box}"]`;
  });
}

test('in every place it stands inside its box, on a wide screen and at 320 pixels, and goes away with the setting', browser, async (t) => {
  const app = await openDictation(t);
  const page = await app.page('/feed');
  await page.until(() => document.querySelector('#search-input') && document.documentElement.hasAttribute('data-dictation'));
  const wrong = [...await page.run(measure, '#search-input')];
  const boxes = await page.run(drawAll);
  assert.ok(boxes.length >= 20, `${boxes.length}`);
  for (const width of [1100, 320]) {
    await page.resize(width, 800, width < 600);
    for (const one of boxes) wrong.push(...(await page.run(measure, one)).map((text) => `${width}: ${text}`));
  }
  assert.deepEqual(wrong, []);
  await page.run(() => document.documentElement.removeAttribute('data-dictation'));
  assert.equal(await page.run(() => [...document.querySelectorAll('[data-mic]')].filter((mic) => mic.getClientRects().length).length), 0);
});

test('in a dialog the window of dictation is within reach, and the words are not submitted', browser, async (t) => {
  const app = await openDictation(t);
  app.said.words = 'Football';
  const page = await app.page('/feed');
  await page.until(() => document.documentElement.hasAttribute('data-dictation'));
  await page.run(async () => {
    window.muted = [];
    const { openMuteWord } = await import('/src/places/algorithm/muteActions.js');
    openMuteWord(new Proxy({}, { get: (_, name) => (...args) => void window.muted.push([name, args]) }), document.body);
  });
  await page.type('women');
  await page.run(() => document.querySelector('#mute-word').setSelectionRange(0, 0));
  await dictate(page, '#mute-word');
  assert.equal(await page.run(() => document.querySelector('#mute-word').value), 'Football women');
  assert.deepEqual(await page.run(() => window.muted), []);
  await page.press('Escape');
  await page.until(() => !document.querySelector('.mute-word-dialog[open]'));
  await page.run(() => document.activeElement?.blur());
  await page.press('g');
  await page.until(() => document.querySelector('#find-input'));
  await dictate(page, '#find-input');
  assert.equal(await page.run(() => document.querySelector('.dictation').parentElement === document.body), true, 'back in the page after the dialog');
});

test('where dictation cannot work there is no button', browser, async (t) => {
  const app = await openDictation(t, { unsupported: true });
  const page = await app.page('/feed');
  await page.until(() => document.querySelector('#search-input'));
  await page.run(drawAll);
  assert.equal(await page.run(() => [...document.querySelectorAll('.mic, [data-mic]')].filter((mic) => mic.getClientRects().length).length), 0);
});
