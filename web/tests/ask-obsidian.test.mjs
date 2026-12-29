/**
 * Ask knows Counterphase's capabilities (cached capability sheet) + Save to notes folder / Obsidian
 * via Ask (`save_to_notes_folder`, door: asks), one-tap "Choose notes folder" when unset, MCP proposal flow,
 * path safety, and privacy guarantees.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { CHOICES, FIELDS, FORMS, PRESS } from '../src/agent/table.js';
import { renderTurn, saveNotesAnswerText } from '../src/places/ask/answer.js';
import { knowledgeMenuEntries, renderNotesFolderButton } from '../src/places/knowledge/views.js';
import { SETTINGS as PAGE_SETTINGS } from '../src/places/settings/table.js';
import { SETTINGS as AGENT_SETTINGS } from '../server/modules/layout/settings/table.mjs';
import { buildCapabilitySheet, getCapabilitySheet } from '../server/modules/ask/capabilities.mjs';
import { systemPrompt } from '../server/modules/ask/prompt.mjs';
import { safeTargetPath } from '../server/modules/knowledge/folder.mjs';
import { safeFileName } from '../server/modules/knowledge/format.mjs';
import { createKnowledgeModule } from '../server/modules/knowledge/index.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { createTools as createMcpTools } from '../server/mcp/tools.mjs';
import { approveAgent, testAgent } from './approved-agent.mjs';
import { startAsk, refOf, textOf } from './ask-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

test('capability sheet lists every settings entry and every agent table entry, is cached, and enters Ask systemPrompt', () => {
  const sheet = getCapabilitySheet();
  assert.equal(sheet, getCapabilitySheet(), 'capability sheet is cached');
  assert.equal(sheet, buildCapabilitySheet());

  for (const setting of AGENT_SETTINGS) {
    assert.ok(sheet.includes(setting.id), `missing agent setting id: ${setting.id}`);
    assert.ok(sheet.includes(setting.title), `missing agent setting title: ${setting.title}`);
  }
  for (const row of PAGE_SETTINGS) {
    assert.ok(sheet.includes(row.id), `missing page setting row id: ${row.id}`);
  }
  for (const [label, table] of [['PRESS', PRESS], ['FORMS', FORMS], ['CHOICES', CHOICES], ['FIELDS', FIELDS]]) {
    for (const name of Object.keys(table)) {
      assert.ok(sheet.includes(name), `missing ${label} entry: ${name}`);
    }
  }

  const fullPrompt = systemPrompt();
  assert.ok(fullPrompt.includes(sheet));
  assert.match(fullPrompt, /Never say "I didn't look"/);
  assert.match(fullPrompt, /save_to_notes_folder/);
  assert.match(fullPrompt, /Obsidian/);
  assert.match(fullPrompt, /⇧S/);
});

test('Ask save_to_notes_folder saves item + summary at top of file in a temp synthetic Obsidian vault and preserves person edits', async (t) => {
  const vault = await tempDir(t);
  await fs.mkdir(path.join(vault, '.obsidian'), { recursive: true });

  const writtenSummary = 'Small museums grew 14 per cent this year, driven by volunteers and evening openings.';
  let sawPrompt = '';
  const app = await startAsk(t, {
    modules: [createKnowledgeModule()],
    async script({ prompt, systemPrompt: sys, use }) {
      sawPrompt = sys;
      const ref = refOf(prompt, 'Why small museums');
      const reply = await use('save_to_notes_folder', { id: ref, summary: writtenSummary });
      assert.doesNotMatch(reply, new RegExp(vault.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'never leaks local folder path to model');
      return `I prepared a save for [[${ref}]] with a summary. Click Save to Obsidian to write the file.`;
    },
  });

  const setFolder = await app.call('knowledge/folder', { folder: vault });
  assert.equal(setFolder.ok, true);
  assert.equal(setFolder.isObsidian, true);

  const museums = await app.idOf('Why small museums');
  const { conversation, turn } = await app.ask('Can you save a summary of this article to Obsidian?', {
    screen: await app.screen('Feed', { open: museums }),
  });

  assert.equal(turn.state, 'done');
  assert.ok(sawPrompt.includes('notesFolder'));
  assert.equal(turn.cards.length, 1);
  assert.equal(turn.cards[0].kind, 'save-notes');
  assert.equal(turn.cards[0].needsFolder, false);
  assert.equal(turn.cards[0].isObsidian, true);
  assert.equal(turn.cards[0].state, 'waiting');

  // Nothing written before the person clicks the card.
  const entriesBefore = (await fs.readdir(vault)).filter((name) => name.endsWith('.md'));
  assert.deepEqual(entriesBefore, []);

  // Person clicks Save to Obsidian.
  await app.call('ask/card', { conversation, card: turn.cards[0].id, accept: true });
  const afterView = await app.view(conversation);
  assert.equal(afterView.turns[0].cards[0].state, 'done');
  assert.equal(afterView.turns[0].receipts[0].label, 'Saved to Obsidian');

  const files = (await fs.readdir(vault)).filter((name) => name.endsWith('.md'));
  assert.equal(files.length, 1);
  const filePath = path.join(vault, files[0]);
  const content = await fs.readFile(filePath, 'utf8');
  assert.match(content, /## Summary\nSmall museums grew 14 per cent/);
  const summaryIdx = content.indexOf('## Summary');
  const highlightsIdx = content.indexOf('## Highlights');
  assert.ok(summaryIdx > 0 && summaryIdx < highlightsIdx, 'summary sits at the top under ## Summary');

  // Person edits the file; saving again must never overwrite their edits.
  const edited = `${content}\n## My own notes\nVisit the canal museum next Saturday.\n`;
  await fs.writeFile(filePath, edited, 'utf8');
  const second = await app.ask('Update this in Obsidian with the summary', {
    conversation,
    screen: await app.screen('Feed', { open: museums }),
  });
  await assert.rejects(app.call('ask/card', { conversation, card: second.turn.cards[0].id, accept: true }), /already exists/);
  const afterSecond = await fs.readFile(filePath, 'utf8');
  assert.match(afterSecond, /Visit the canal museum next Saturday\./);
  assert.match(afterSecond, /Small museums grew 14 per cent/);
});

test('no folder set -> Ask offers one-tap Choose notes folder, then saves once folder is chosen', async (t) => {
  const vault = await tempDir(t);
  await fs.mkdir(path.join(vault, '.obsidian'), { recursive: true });

  const app = await startAsk(t, {
    modules: [createKnowledgeModule()],
    async script({ prompt, use }) {
      const ref = refOf(prompt, 'Why small museums');
      const reply = await use('save_to_notes_folder', { id: ref, summary: 'Short summary for Obsidian.' });
      assert.match(reply, /No notes folder is set/);
      return 'Choose a notes folder and I can save this there.';
    },
  });

  const museums = await app.idOf('Why small museums');
  const { conversation, turn } = await app.ask('Save this to Obsidian with a summary', {
    screen: await app.screen('Feed', { open: museums }),
  });

  assert.equal(turn.cards.length, 1);
  assert.equal(turn.cards[0].kind, 'save-notes');
  assert.equal(turn.cards[0].needsFolder, true);
  assert.equal(turn.cards[0].state, 'waiting');

  // Trying to accept before choosing a folder fails cleanly and leaves the card waiting.
  await assert.rejects(app.call('ask/card', { conversation, card: turn.cards[0].id, accept: true }), /Choose a notes folder first/);
  assert.equal((await app.view(conversation)).turns[0].cards[0].state, 'waiting');

  // Person chooses the vault in Settings, then taps Save on the waiting card.
  await app.call('knowledge/folder', { folder: vault });
  await app.call('ask/card', { conversation, card: turn.cards[0].id, accept: true });

  const files = (await fs.readdir(vault)).filter((name) => name.endsWith('.md'));
  assert.equal(files.length, 1);
  const savedText = await fs.readFile(path.join(vault, files[0]), 'utf8');
  assert.match(savedText, /Short summary for Obsidian\./);
});

test('path safety: traversal, hidden files and symlinks outside folder are refused', async (t) => {
  const vault = await tempDir(t);
  const outside = await tempDir(t);
  const secretFile = path.join(outside, 'secret.md');
  await fs.writeFile(secretFile, 'top secret', 'utf8');

  const safe = safeFileName({ id: 'art-escape', title: '../../etc/passwd: <bad>? *name*' });
  assert.ok(!safe.includes('/') && !safe.includes('\\') && !safe.startsWith('.') && safe.endsWith('.md'));

  await fs.symlink(secretFile, path.join(vault, 'escape.md'));
  const realVault = await fs.realpath(vault);
  assert.equal((await safeTargetPath(realVault, 'escape.md')).ok, false);
  assert.equal((await safeTargetPath(realVault, '../escape.md')).ok, false);
  assert.equal((await safeTargetPath(realVault, '.obsidian')).ok, false);
  assert.equal((await safeTargetPath(realVault, safe)).ok, true);
});

test('privacy: private and No AI items cannot be read or saved via Ask or MCP, and one-time private warning holds', async (t) => {
  const vault = await tempDir(t);
  await fs.mkdir(path.join(vault, '.obsidian'), { recursive: true });

  const app = await startAsk(t, {
    modules: [createKnowledgeModule()],
    async script({ prompt, use }) {
      const ref = refOf(prompt, 'Why small museums');
      await use('save_to_notes_folder', { id: ref, summary: 'Museums summary.' });
      return 'Ready to save.';
    },
  });
  await app.call('knowledge/folder', { folder: vault });

  const privateMail = await app.idOf('Letter from the clinic');
  const noAiMail = await app.idOf('Agenda for Thursday');
  const publicArticle = await app.idOf('Why small museums');
  assert.ok(privateMail && noAiMail && publicArticle);
  await app.call('choices/private', { id: privateMail, private: true });

  // Ask refuses to open a private item.
  await assert.rejects(
    app.call('ask/question', { text: 'Save this to Obsidian', screen: await app.screen('Mail', { open: privateMail }) }),
    /won’t ask your agent to read it/,
  );

  // Connected agent (MCP) cannot propose saving private or No AI items.
  await approveAgent(app.dataDir);
  const mcpClient = createServerClient({ dataDir: app.dataDir, startCommand: 'counterphase open', whoIsIt: testAgent });
  const mcpTools = createMcpTools({ client: mcpClient });
  const saveTool = mcpTools.find((one) => one.definition.name === 'save_to_notes_folder');
  assert.ok(saveTool, 'save_to_notes_folder is exposed in MCP');
  assert.equal(saveTool.door, 'agents');

  await assert.rejects(saveTool.run({ id: privateMail, summary: 'Should fail' }), /no longer there|not found/i);
  await assert.rejects(saveTool.run({ id: noAiMail, summary: 'Should fail' }), /no longer there|not found/i);

  // Connected agent CAN propose saving a public item with a summary; nothing written until person confirms.
  const proposed = await saveTool.run({ id: publicArticle, summary: 'MCP summary of small museums.' });
  assert.match(proposed.join('\n'), /confirm the save to Obsidian/i);
  assert.deepEqual((await fs.readdir(vault)).filter((f) => f.endsWith('.md')), []);

  const statusBefore = await app.call('knowledge/status');
  assert.equal(statusBefore.proposals.length, 1);
  const proposalId = statusBefore.proposals[0].id;

  // Confirming writes the file with the summary at the top.
  const confirmed = await app.call('knowledge/confirm', { proposalId });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.proposals.length, 0);
  const files = (await fs.readdir(vault)).filter((f) => f.endsWith('.md'));
  assert.equal(files.length, 1);
  assert.match(await fs.readFile(path.join(vault, files[0]), 'utf8'), /MCP summary of small museums\./);

  // Marking an item private drops any pending save proposal for it.
  const train = await app.idOf('A quieter kind of train');
  await saveTool.run({ id: train, summary: 'Train summary.' });
  assert.equal((await app.call('knowledge/status')).proposals.length, 1);
  await app.call('choices/private', { id: train, private: true });
  assert.equal((await app.call('knowledge/status')).proposals.length, 0);

  // Direct person save of a private item still enforces the one-time warning.
  const warn = await app.call('knowledge/save', { id: privateMail });
  assert.equal(warn.needsPrivateWarning, true);
  const afterConfirm = await app.call('knowledge/save', { id: privateMail, confirmPrivate: true });
  assert.equal(afterConfirm.ok, true);
  assert.equal(afterConfirm.queued, false);
});

test('Ask answer text and card copy follow every save state verbatim (no folder, folder set, Obsidian, saved, waiting)', () => {
  const baseTurn = {
    id: 't1',
    text: 'Save this to Obsidian',
    state: 'done',
    parts: [{ text: 'It is ready, but not saved yet.' }],
    receipts: [],
    sources: [],
    cards: [{
      id: 'c1',
      kind: 'save-notes',
      state: 'waiting',
      title: 'Save “Why small museums are growing” to your notes?',
      summary: 'A concise summary.',
      items: [{ id: 'a1', title: 'Why small museums are growing', kind: 'reading' }],
    }],
  };

  // 1) No folder set
  const stateNoFolder = { ask: { busy: new Set() }, server: { knowledge: { folder: '', isObsidian: false, saved: {} } } };
  assert.equal(saveNotesAnswerText(baseTurn, stateNoFolder), 'Choose a notes folder and I can save this there.');
  const htmlNoFolder = renderTurn(baseTurn, stateNoFolder, { isLast: true });
  assert.match(htmlNoFolder, /Choose a notes folder and I can save this there\./);
  assert.match(htmlNoFolder, /Choose where to save your notes\./);
  assert.match(htmlNoFolder, />Choose notes folder…</);
  assert.match(htmlNoFolder, />Not now</);

  // 2) Plain notes folder set
  const statePlain = { ask: { busy: new Set() }, server: { knowledge: { folder: '/notes', isObsidian: false, saved: {} } } };
  assert.equal(saveNotesAnswerText(baseTurn, statePlain), 'Want me to save this to your notes?');
  const htmlPlain = renderTurn(baseTurn, statePlain, { isLast: true });
  assert.match(htmlPlain, /Want me to save this to your notes\?/);
  assert.match(htmlPlain, /<summary>Edit before saving<\/summary><label>Summary<span class="mic-field"[^>]*><textarea/);
  assert.match(htmlPlain, / title="\/notes">Save to notes in notes</);
  assert.match(htmlPlain, />Not now</);

  // 3) Obsidian vault set
  const stateObsidian = { isServerMode: true, isReadOnly: false, ask: { busy: new Set() }, server: { knowledge: { folder: '/vault', isObsidian: true, saved: {} } } };
  assert.equal(saveNotesAnswerText(baseTurn, stateObsidian), 'Want me to save this to Obsidian?');
  const htmlObsidian = renderTurn(baseTurn, stateObsidian, { isLast: true });
  assert.match(htmlObsidian, /Want me to save this to Obsidian\?/);
  assert.match(htmlObsidian, /Save “Why small museums are growing” to Obsidian\?/);
  assert.match(htmlObsidian, / title="\/vault">Save to Obsidian in vault</);

  // 4) Saved
  const savedTurn = {
    ...baseTurn,
    cards: [{ ...baseTurn.cards[0], state: 'done', outcome: 'saved' }],
    receipts: [{ id: 'r1', label: 'Saved to Obsidian', title: 'Why small museums are growing' }],
  };
  assert.equal(saveNotesAnswerText(savedTurn, stateObsidian), 'Saved.');
  const htmlSaved = renderTurn(savedTurn, stateObsidian, { isLast: true });
  assert.match(htmlSaved, /<p>Saved\.<\/p>/);
  assert.match(htmlSaved, /Saved to Obsidian/);

  // 5) Waiting for folder (queued)
  const queuedTurn = {
    ...baseTurn,
    cards: [{ ...baseTurn.cards[0], state: 'done', outcome: 'queued' }],
    receipts: [{ id: 'r2', label: 'Will save when your notes folder is available', title: 'Why small museums are growing' }],
  };
  assert.equal(saveNotesAnswerText(queuedTurn, statePlain), 'I’ll save it when your notes folder is available.');
  const htmlQueued = renderTurn(queuedTurn, statePlain, { isLast: true });
  assert.match(htmlQueued, /I’ll save it when your notes folder is available\./);

  // Reader bar button is removed; More menu carries Save / Saved state
  assert.equal(renderNotesFolderButton(stateObsidian, { id: 'a1', kind: 'reading' }), '');
  const store = { saveToNotesFolder() {} };
  const unsavedEntries = knowledgeMenuEntries(store, stateObsidian, { id: 'a1', kind: 'reading' });
  assert.equal(unsavedEntries[0].label, 'Save to Obsidian');
  assert.equal(unsavedEntries[0].isOn, undefined);
  const savedState = { ...stateObsidian, isServerMode: true, isReadOnly: false, server: { knowledge: { folder: '/vault', isObsidian: true, saved: { a1: { obsidianUri: 'obsidian://open?vault=V&file=A' } } } } };
  const savedEntries = knowledgeMenuEntries(store, savedState, { id: 'a1', kind: 'reading' });
  assert.equal(savedEntries[0].label, 'Saved to Obsidian');
  assert.equal(savedEntries[0].isOn, true);
  assert.equal(savedEntries[0].isDim, true);
});
