/** What Ask writes for saving is always in the conversation, whatever becomes of the save (finding 77). Invented data only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { createKnowledgeModule } from '../server/modules/knowledge/index.mjs';
import { isLostText } from '../server/modules/ask/texts.mjs';
import { fileOf, renderTurn } from '../src/places/ask/answer.js';
import { refOf, startAsk } from './ask-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const SUMMARY = 'Small museums had 14 per cent more visitors this year.\n\nVolunteers and evening openings made the difference in 210 museums.';
const TALK = 'The summary is ready, but it isn’t saved yet because no notes folder is set.';
const page = (knowledge, items = []) => ({ isServerMode: true, isReadOnly: false, items, ask: { busy: new Set() }, server: { knowledge } });
const shows = (html) => /<p>Small museums had 14 per cent more visitors this year\.<\/p><p>Volunteers and evening openings/.test(html);
const markdownIn = async (folder) => (await fs.readdir(folder)).filter((name) => name.endsWith('.md'));

async function start(t, script) {
  const app = await startAsk(t, { modules: [createKnowledgeModule()], script });
  const museums = await app.idOf('Why small museums');
  return { app, museums, ask: async (text) => app.ask(text, { screen: await app.screen('Feed', { open: museums }) }) };
}

test('without a notes folder the summary is shown in full, and stays after No', async (t) => {
  const { app, ask } = await start(t, async ({ prompt, use }) => {
    await use('save_to_notes_folder', { id: refOf(prompt, 'Why small museums'), summary: SUMMARY });
    return TALK;
  });
  const { conversation, turn } = await ask('make me an obsidian summary of this article');
  const none = page({ folder: '' });
  const html = renderTurn(turn, none, { isLast: true });
  assert.ok(shows(html));
  assert.ok(html.indexOf('Small museums had 14') < html.indexOf('ask-card'), 'the text first, the offer below it');
  assert.match(html, /Choose notes folder…/);
  await app.call('ask/card', { conversation, card: turn.cards[0].id, accept: false });
  const after = (await app.view(conversation)).turns[0];
  const declined = renderTurn(after, none, { isLast: true });
  assert.ok(shows(declined));
  assert.doesNotMatch(declined, /You said no/);
  assert.match(declined, /data-action="ask-copy-text"/);
  assert.match(renderTurn(after, page({ folder: '/notes' }), { isLast: true }), /data-action="ask-save-text"[^>]*>Save to notes</);
});

test('a failed save says why in one line and leaves the text; the next one writes a new file', async (t) => {
  const { app, ask, museums } = await start(t, async ({ prompt, use }) => {
    await use('save_to_notes_folder', { id: refOf(prompt, 'Why small museums'), summary: SUMMARY });
    return TALK;
  });
  const { turn } = await ask('Summarise this for my notes');
  const items = await app.items();
  const file = fileOf(turn, page({ folder: '/notes' }, items));
  assert.equal(file.id, museums);
  const save = () => app.call('knowledge/save-text', { title: file.title, content: file.content, id: file.id });
  await assert.rejects(save(), /Choose a notes folder first/);
  const failed = page({ folder: '/notes' });
  failed.ask.problems = { [turn.id]: 'The notes folder is unavailable. Try again when it is connected.' };
  const html = renderTurn(turn, failed, { isLast: true });
  assert.match(html, /role="alert">The notes folder is unavailable\. Try again when it is connected\.</);
  assert.ok(shows(html));

  const folder = await tempDir(t);
  await app.call('knowledge/folder', { folder });
  const [first, second] = [await save(), await save()];
  assert.notEqual(first.fileName, second.fileName);
  assert.deepEqual((await markdownIn(folder)).sort(), [first.fileName, second.fileName].sort());
  const saved = await fs.readFile(path.join(folder, first.fileName), 'utf8');
  assert.match(saved, /^---\ntitle: "Why small museums are growing"\n/);
  assert.ok(saved.includes(SUMMARY));
  // A name is never a path.
  const { fileName } = await app.call('knowledge/save-text', { title: '../../outside', content: 'Text' });
  assert.ok((await markdownIn(folder)).includes(fileName));
  await app.call('choices/private', { id: museums, private: true });
  await assert.rejects(save(), /private now/);
});

test('a save without the text that was asked for is refused once, and a bare “it is ready” is asked again', async (t) => {
  let asked = 0;
  let refusal = '';
  const { app, ask } = await start(t, async ({ prompt, use }) => {
    asked += 1;
    if (asked > 1) return SUMMARY;
    const id = refOf(prompt, 'Why small museums');
    refusal = await use('save_to_notes_folder', { id });
    await use('save_to_notes_folder', { id });
    return TALK;
  });
  const { turn } = await ask('make me a summary of this for obsidian');
  assert.match(refusal, /asked for a text/);
  assert.equal(asked, 2);
  assert.match(app.seen.at(-1), /Write the whole text in your answer now/);
  assert.ok(shows(renderTurn(turn, page({ folder: '' }), { isLast: true })));
  assert.equal(turn.cards.length, 0);
  assert.equal(isLostText({ text: 'Save this', answer: TALK, cards: [] }), false, 'only when a text was asked for');
});

test('a note that Ask writes is shown too, and text that the answer has already is not shown twice', async (t) => {
  const { ask } = await start(t, async ({ text, prompt, use }) => {
    if (text.startsWith('Note')) {
      await use('add_note', { title: 'Museums', text: SUMMARY });
      return 'Saved.';
    }
    await use('save_to_notes_folder', { id: refOf(prompt, 'Why small museums'), summary: SUMMARY });
    return SUMMARY;
  });
  const note = await ask('Note this down');
  assert.ok(shows(renderTurn(note.turn, page({ folder: '' }), { isLast: true })));
  const twice = await ask('Write a summary for my notes');
  const html = renderTurn(twice.turn, page({ folder: '/notes' }), { isLast: true });
  assert.ok(shows(html));
  assert.equal(html.replace(/<form[\s\S]*?<\/form>/g, '').match(/Small museums had 14 per cent/g).length, 1);
});
