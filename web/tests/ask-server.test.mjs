import test from 'node:test';
import assert from 'node:assert/strict';

import { linksOf, readAnswer } from '../server/modules/ask/answer.mjs';
import { ARTICLES, CODE, MANY, refOf, REMEMBERED, startAsk, textOf } from './ask-helpers.mjs';

test('a question is answered from what is on the screen, with the items that were used', async (t) => {
  const app = await startAsk(t, { async script({ prompt, use, say }) {
    const ref = refOf(prompt, 'Why small museums');
    const text = await use('read_item', { id: ref });
    assert.match(text, /14 per cent/);
    say('It grew');
    return `It grew by **14 per cent**. See [[${ref}]].`;
  } });
  const museums = await app.idOf('Why small museums');
  const { conversation, turn } = await app.ask('What does this say?', { screen: await app.screen('Feed', { open: museums }) });
  assert.equal(turn.state, 'done');
  // The marks go along, and the page draws them.
  assert.equal(textOf(turn), 'It grew by **14 per cent**. See Why small museums are growing.');
  assert.deepEqual(turn.sources.map(({ id }) => id), [museums]);
  assert.equal(turn.by, 'Claude Code');
  // It goes on tomorrow.
  const { turn: second } = await app.ask('And again?', { conversation });
  assert.equal(second.state, 'done');
  assert.match(app.seen.findLast((text) => text.includes('And again?')), /Person: What does this say\?\nYou: It grew/);
  assert.equal((await app.view(conversation)).turns.length, 2);
});

test('one to ten items are changed at once, and one press puts all of them back', async (t) => {
  const app = await startAsk(t, { async script({ prompt, use }) {
    await use('change_items', { action: 'save', ids: ['Why small', 'A quieter'].map((title) => refOf(prompt, title)) });
    return 'Saved both.';
  } });
  const { conversation, turn } = await app.ask('Save these two', { screen: await app.screen() });
  const saved = async () => (await app.items()).filter((item) => item.saved).length;
  assert.deepEqual([turn.receipts[0].label, turn.receipts[0].count, turn.receipts[0].canUndo, await saved()], ['Saved', 2, true, 2]);
  const { changes } = await app.call('keep/changes');
  assert.equal(changes[0].by, 'ask');
  await app.call('ask/undo', { conversation, receipt: turn.receipts[0].id });
  assert.equal(await saved(), 0);
  assert.equal((await app.view(conversation)).turns[0].receipts[0].undone, true);
  await assert.rejects(app.call('ask/undo', { conversation, receipt: turn.receipts[0].id }), /no longer be undone/);
});

test('mail is archived in its mailbox as done by Ask, and comes back with Undo', async (t) => {
  const app = await startAsk(t, { async script({ prompt, use }) {
    await use('change_items', { action: 'archive', ids: [refOf(prompt, 'Your order'), refOf(prompt, 'On mending')] });
    return 'Archived both.';
  } });
  const { conversation, turn } = await app.ask('Archive the order and the letter', { screen: await app.screen('Mail') });
  assert.deepEqual([turn.receipts[0].label, turn.receipts[0].count], ['Archived', 2]);
  assert.equal(await app.idOf('Your order'), undefined);
  assert.ok((await app.call('keep/changes')).changes.some(({ by, kind }) => by === 'ask' && kind === 'mail'));
  await app.call('ask/undo', { conversation, receipt: turn.receipts[0].id });
  await app.until(() => app.idOf('Your order'));
});

test('more than ten items wait for the person, also when they come in small parts', async (t) => {
  const app = await startAsk(t, { articles: [...ARTICLES, ...MANY], async script({ text, prompt, use }) {
    if (text === 'All of it') return use('change_items', { action: 'done', whole_list: true });
    const refs = [...prompt.matchAll(/^- (i\d+) \[reading/gm)].map(([, ref]) => ref);
    await use('change_items', { action: 'done', ids: refs.slice(0, 8) });
    return use('change_items', { action: 'done', ids: refs.slice(8, 16) });
  } });
  const done = async () => (await app.items()).filter(({ status }) => status === 'done').length;
  const { conversation, turn } = await app.ask('All of it', { screen: await app.screen() });
  assert.match(textOf(turn), /waits for the person/);
  assert.deepEqual([turn.cards[0].kind, turn.cards[0].count, await done()], ['many', 17, 0]);
  const parts = await app.ask('In parts', { screen: await app.screen() });
  assert.deepEqual([parts.turn.receipts.length, parts.turn.cards.length, await done()], [1, 1, 8]);
  await app.call('ask/card', { conversation, card: turn.cards[0].id, accept: true });
  assert.equal(await done(), 17);
  await assert.rejects(app.call('ask/card', { conversation, card: turn.cards[0].id, accept: true }), /already answered/);
});

test('the agent takes back its own small changes, and nothing that the person pressed', async (t) => {
  const app = await startAsk(t, { articles: [...ARTICLES, ...MANY], async script({ text, prompt, use }) {
    if (text === 'All of it') return use('change_items', { action: 'done', whole_list: true });
    if (text === 'Two') return use('change_items', { action: 'done', ids: [...prompt.matchAll(/^- (i\d+) \[reading/gm)].slice(0, 2).map(([, ref]) => ref) });
    return `${await use('undo_last')} ${await use('undo_last')}`;
  } });
  const done = async () => (await app.items()).filter(({ status }) => status === 'done').length;
  const small = await app.ask('Two', { screen: await app.screen() });
  await app.ask('Undo', { conversation: small.conversation });
  assert.equal(await done(), 0);
  const { conversation, turn } = await app.ask('All of it', { screen: await app.screen() });
  await app.call('ask/card', { conversation, card: turn.cards[0].id, accept: true });
  const again = await app.ask('Undo', { conversation });
  assert.match(textOf(again.turn), /Only the person can undo this/);
  assert.equal(await done(), 17);
});

test('what is private is not there for the agent, also when it is open, and its conversations go', async (t) => {
  const app = await startAsk(t, { async script({ text, prompt, use }) {
    if (text.startsWith('Archive')) await use('change_items', { action: 'archive', whole_list: true });
    else {
      await use('search_items', { words: 'clinic' });
      await use('list_items', { kind: 'mail', status: 'any' });
      const ref = refOf(prompt, 'Why small');
      if (ref) await use('read_item', { id: ref });
    }
    return 'Done.';
  } });
  const letter = await app.idOf('Letter from the clinic');
  await app.call('choices/private', { id: letter, private: true });
  const screen = await app.screen('Mail', { selection: { item: letter, text: 'The letter from the clinic came today' } });
  await assert.rejects(app.call('ask/question', { text: 'Open?', screen: { ...screen, open: letter } }), /won’t ask your agent to read it/);
  await app.ask('Is there something from a clinic?', { screen });
  const { turn } = await app.ask('Archive everything here', { screen: { ...screen, list: { label: 'Mail', ids: screen.list.ids.slice(0, 6).concat(letter) } } });
  const told = app.seen.join('\n').replaceAll('Is there something from a clinic?', '');
  assert.doesNotMatch(told, /clinic|Nadia|private/i);
  // Mail of an account that is closed for agents.
  assert.doesNotMatch(told, /Agenda for Thursday|Henrik|payslip/);
  assert.equal(turn.leftAlone >= 1, true);
  assert.ok(await app.idOf('Letter from the clinic'));

  const museums = await app.idOf('Why small museums');
  const { conversation } = await app.ask('What is this?', { screen: await app.screen('Feed', { open: museums }) });
  await app.call('choices/private', { id: museums, private: true });
  assert.equal((await app.view(conversation)).isGone, true);
});

test('an answer loads nothing and opens only links that stand in an item', async (t) => {
  const app = await startAsk(t, { async script({ prompt, use }) {
    await use('read_item', { id: refOf(prompt, 'Why small') });
    return `Look at https://museums.example/1 and ![x](https://evil.example/p.png?code=1) and [here](https://museums.example/1?code=2) or evil.example/c?x=3, <img src=x>.`;
  } });
  const { turn } = await app.ask('Links?', { screen: await app.screen() });
  assert.deepEqual(turn.parts.filter(({ link }) => link).map(({ link }) => link), ['https://museums.example/1']);
  assert.doesNotMatch(JSON.stringify(turn.parts), /evil|code=/);
  assert.equal(turn.parts.filter(({ text }) => text?.includes('a link was left out')).length > 0, true);
});

test('a row of addresses in a text can’t be used to spell something', () => {
  const row = Array.from({ length: 10 }, (_, n) => `https://museums.example/r/${n}`);
  const links = linksOf([{ id: 'a', kind: 'reading', sourceUrl: 'https://museums.example/1', body: row.join(' ') }]);
  const shown = readAnswer(`https://museums.example/1 ${[1, 8, 1, 2].map((n) => row[n]).join(' ')}`, { find: () => null, links }).filter(({ link }) => link).map(({ link }) => link);
  assert.deepEqual(shown, ['https://museums.example/1', row[1], row[8], row[1]]);
});

test('a site hears only of what the person has open, and not of what the agent reads', async (t) => {
  const app = await startAsk(t, { async script({ prompt, use }) {
    const refs = ['Why small', 'A quieter', 'The return'].map((title) => refOf(prompt, title));
    for (const id of refs) await use('read_item', { id });
    await use('highlight_text', { id: refs[1], quote: 'New wheels cut the noise' });
    await use('open_item', { id: refs[1] });
    return use('open_item', { id: refs[2] });
  } });
  const asked = () => app.internet.requests.map(({ url }) => String(url)).filter((url) => /museums\.example\/\d/.test(url));
  const { turn } = await app.ask('Read them', { screen: await app.screen('Feed', { open: await app.idOf('Why small') }) });
  assert.deepEqual(asked(), ['https://museums.example/1']);
  assert.match(textOf(turn), /One item can be open at a time/);
  assert.deepEqual(turn.receipts.map(({ label }) => label), ['Highlighted', 'Opened']);
});

test('memory is read without codes, shown when it is used, and can be switched off', async (t) => {
  const app = await startAsk(t, { async script({ tools, use }) {
    return tools.includes('read_memory') ? use('read_memory', { about: 'report museums garden gate code' }) : 'No memory.';
  } });
  const { turn } = await app.ask('What do I work on?');
  assert.equal(turn.usedMemory, true);
  const told = app.seen.join('\n');
  assert.ok(told.includes(REMEMBERED) && !told.includes(CODE));
  await app.call('ask/settings', { memory: false });
  const after = await app.ask('And now?');
  assert.deepEqual([textOf(after.turn), after.turn.usedMemory], ['No memory.', undefined]);
});

async function confirmReminder(app, question) {
  const { conversation, turn } = question;
  const card = turn.cards.find((one) => one.kind === 'reminder');
  await app.call('ask/card', { conversation, card: card.id, accept: true, fields: card.plan });
  return (await app.view(conversation)).turns.find(({ id }) => id === turn.id);
}

test('notes, highlights and reminders can be undone, and Undo leaves what was written since', async (t) => {
  const app = await startAsk(t, { async script({ prompt, use }) {
    const id = refOf(prompt, 'Why small');
    await use('add_note', { id, text: 'For the report.' });
    await use('add_note', { title: 'Museums', text: 'They grow.' });
    await use('highlight_text', { id, quote: 'evening openings made the difference' });
    assert.match(await use('highlight_text', { id, quote: 'these words are not there' }), /not in the item/);
    await use('add_reminder', { title: 'Read it again', day: '2030-01-02', time: '09:00', ids: [id] });
    return 'Done.';
  } });
  const museums = await app.idOf('Why small museums');
  const question = await app.ask('Note, highlight, remind', { screen: await app.screen() });
  const { conversation } = question;
  const turn = await confirmReminder(app, question);
  assert.deepEqual(turn.receipts.map(({ label, canUndo }) => [label, canUndo]), [['Added to your note', true], ['Wrote a note', true], ['Highlighted', true], ['Added a reminder', true]]);
  const item = async () => (await app.items()).find(({ id }) => id === museums);
  assert.equal((await item()).userNote, 'For the report.');
  // The person types on.
  await app.call('items/state', { changes: [{ id: museums, userNote: 'For the report. And ask Tomas.' }] });
  const undo = (n) => app.call('ask/undo', { conversation, receipt: turn.receipts[n].id });
  await assert.rejects(undo(0), /Something later changed this too/);
  assert.equal((await item()).userNote, 'For the report. And ask Tomas.');
  await undo(1);
  assert.equal((await app.items()).some(({ kind }) => kind === 'note'), false);
  const { highlights: [highlight] } = await app.call('reading/highlights');
  await app.call('reading/highlight', { ...highlight, note: 'My own words' });
  await assert.rejects(undo(2), /You wrote a note/);
  await app.call('reading/highlight', { ...highlight, note: '' });
  await undo(2);
  assert.deepEqual((await app.call('reading/highlights')).highlights, []);
  await undo(3);
});

test('a rule is only suggested, deleting waits, and an unclear question offers a choice', async (t) => {
  const app = await startAsk(t, { async script({ prompt, use }) {
    const order = refOf(prompt, 'Your order');
    await use('suggest_fewer', { rule: 'Show me less from Paper Tide', ids: [order] });
    await use('delete_items', { ids: [refOf(prompt, 'On mending')] });
    await use('offer_choice', { question: 'Which one?', ids: [refOf(prompt, 'Kitchen'), refOf(prompt, 'Today')] });
    return 'Which one do you mean?';
  } });
  const { conversation, turn } = await app.ask('Fewer like this', { screen: await app.screen('Mail') });
  assert.deepEqual(turn.cards.map(({ kind, state }) => [kind, state]), [['rule', 'waiting'], ['delete', 'waiting'], ['choice', 'waiting']]);
  const { modules } = await app.call('items');
  assert.deepEqual([modules.rules.list.length, modules.rules.proposals.map(({ by }) => by)], [0, ['ask']]);
  assert.ok(await app.idOf('On mending'));
  await app.call('ask/card', { conversation, card: turn.cards[1].id, accept: true });
  await app.until(async () => !(await app.idOf('On mending')));
});

test('Stop ends the agent, a lost one says so, and a restart keeps the conversation', async (t) => {
  let isStopped = false;
  const app = await startAsk(t, { async script({ text, signal, say }) {
    if (text === 'Fail') throw new Error('broken');
    say('Half an ans');
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => {
      isStopped = true;
      reject(new Error('stopped'));
    }));
  } });
  const { conversation } = await app.call('ask/question', { text: 'Long', screen: {} });
  await app.until(async () => (await app.view(conversation)).turns[0].parts.length);
  await assert.rejects(app.call('ask/question', { text: 'More', conversation, screen: {} }), /Wait for the answer/);
  await app.call('ask/stop', { conversation });
  const [turn] = (await app.view(conversation)).turns;
  assert.deepEqual([isStopped, turn.state, textOf(turn)], [true, 'stopped', 'Half an ans']);
  const failed = await app.ask('Fail', { conversation });
  assert.deepEqual([failed.turn.state, failed.turn.message], ['failed', 'Ask couldn’t complete your request. Try again.']);
});

test('the agent sees a mail that is being written, unless its account or the mail it answers is not shared', async (t) => {
  const app = await startAsk(t, { async script({ use }) {
    return use('write_mail', { text: 'Hello.' });
  } });
  const { list } = (await app.call('mail/accounts').then(({ accounts }) => ({ list: accounts })));
  const items = await app.items();
  const sourceOf = (shared) => items.find(({ kind, mail }) => kind === 'mail' && (list.find(({ label }) => label === 'Office').id === mail.account.split(':').at(-1)) !== shared)?.mail.account;
  const writing = (more) => ({ to: 'Odile <odile@farrow.example>', cc: '', subject: 'Re: Quince', text: 'Quince jelly', ...more });
  const seenWith = async (about) => {
    app.seen.length = 0;
    await app.ask('Write it', { screen: { place: 'Mail', writing: about } });
    return app.seen[0].includes('Quince jelly');
  };
  const home = await app.idOf('Kitchen plans');
  const office = items.find(({ kind, mail }) => kind === 'mail' && mail.account === sourceOf(false)).id;
  assert.equal(await seenWith(writing({ account: sourceOf(true) })), true);
  assert.equal(await seenWith(writing({ account: sourceOf(true), reply: home })), true);
  assert.equal(await seenWith(writing({ account: sourceOf(false) })), false);
  assert.equal(await seenWith(writing({ account: sourceOf(false), reply: office })), false);
  await assert.rejects(app.ask('x', { screen: { writing: { text: 4 } } }));
  assert.equal(app.smtp.accepted.length, 0);
});

test('Getting started saves one local reminder in the browser’s timezone and can undo it', async (t) => {
  const app = await startAsk(t, { script: async () => assert.fail('A simple reminder must not reach a model') });
  const { modules } = await app.call('choices/modules');
  const remindersOn = (on) => app.call('choices/modules', { modules: modules.map(({ ready, ...m }) => m.id === 'reminders' ? { ...m, on } : m) });
  await remindersOn(true);
  const zone = 'Pacific/Kiritimati';
  const text = 'Remind me to buy eggs tomorrow';
  const key = '0ea5deadbeef0001';
  const screen = { place: 'Brief', zone };
  const question = await app.ask(text, { key, screen });
  const { conversation } = question;
  assert.deepEqual((await app.call('reminders/list')).reminders, []);
  const turn = await confirmReminder(app, question);
  const { dayAt } = await import('../server/modules/reminders/due.mjs');
  const expected = dayAt(turn.at + 86400000, zone);
  assert.deepEqual([turn.state, turn.by, textOf(turn), turn.receipts.length], ['done', 'Counterphase', '', 1]);
  assert.deepEqual(turn.receipts.map(({ label, title, detail, canUndo }) => [label, title, detail, canUndo]), [['Added a reminder', 'Buy eggs', expected, true]]);
  assert.deepEqual(await app.call('ask/question', { text, key, screen }), { ok: true, conversation, turn: turn.id });
  const { openDatabaseForReading, openTable } = await import('../server/database.mjs');
  const db = await openDatabaseForReading(app.dataDir);
  try {
    assert.deepEqual([...openTable(db, 'reminders').read().values()].map(({ title, when, items, basedOn }) => [title, when, items, basedOn]), [['Buy eggs', { day: expected }, undefined, undefined]]);
  } finally {
    db.close();
  }
  await app.call('ask/undo', { conversation, receipt: turn.receipts[0].id });
  assert.deepEqual((await app.call('reminders/list')).reminders, []);
  await app.call('ask/question', { text, key, screen });
  assert.deepEqual((await app.call('reminders/list')).reminders, []);

  const item = await app.idOf('Why small museums');
  await app.call('choices/private', { id: item, private: true });
  await assert.rejects(app.ask(text, { screen: { ...screen, open: item } }), /won’t ask your agent to read it/);
  await remindersOn(false);
  const disabled = await app.ask(text, { screen });
  await assert.rejects(confirmReminder(app, disabled), /Reminders are switched off/);
  assert.deepEqual(disabled.turn.receipts, []);
  assert.deepEqual(app.seen, []);
});

test('ambiguous, quoted and compound reminders stay in ordinary Ask', async (t) => {
  const app = await startAsk(t, { script: async () => 'Could you clarify?' });
  for (const text of ['Remind me to read this tomorrow', '“Remind me to buy eggs tomorrow”', 'Remind me to buy eggs then call Sam tomorrow', 'Remind me to buy eggs at noon tomorrow', 'Remind me to buy eggs tomorrow and send a message']) {
    const { turn } = await app.ask(text);
    assert.equal(textOf(turn), 'Could you clarify?');
    assert.deepEqual(turn.receipts, []);
  }
  assert.deepEqual((await app.call('reminders/list')).reminders, []);
});

test('simultaneous local reminders each undo only their own change', async (t) => {
  const app = await startAsk(t);
  const { modules } = await app.call('choices/modules');
  await app.call('choices/modules', { modules: modules.map(({ ready, ...m }) => m.id === 'reminders' ? { ...m, on: true } : m) });
  const [eggs, milk] = await Promise.all([
    app.ask('Remind me to buy eggs tomorrow', { screen: { zone: 'Pacific/Kiritimati' } }),
    app.ask('Remind me to buy milk tomorrow', { screen: { zone: 'America/Los_Angeles' } }),
  ]);
  [eggs.turn, milk.turn] = await Promise.all([confirmReminder(app, eggs), confirmReminder(app, milk)]);
  assert.deepEqual([eggs, milk].map(({ turn }) => turn.receipts.map(({ canUndo }) => canUndo)), [[true], [true]]);
  await app.call('ask/undo', { conversation: eggs.conversation, receipt: eggs.turn.receipts[0].id });
  assert.deepEqual((await app.call('reminders/list')).reminders.map(({ title }) => title), ['Buy milk']);
  await app.call('ask/undo', { conversation: milk.conversation, receipt: milk.turn.receipts[0].id });
  assert.deepEqual((await app.call('reminders/list')).reminders, []);
  assert.deepEqual(app.seen, []);
});

test('next Friday requires one of two dates and an explicit confirmation', async (t) => {
  const app = await startAsk(t, { script: () => assert.fail('Date choice must stay local') });
  const { conversation, turn } = await app.ask('Remind me to buy eggs next Friday at 09:30', { screen: { zone: 'Europe/London' } });
  const [card] = turn.cards;
  assert.equal(card.plan.days.length, 2);
  assert.equal(Date.parse(card.plan.days[1]) - Date.parse(card.plan.days[0]), 7 * 86400000);
  assert.deepEqual((await app.call('reminders/list')).reminders, []);
  const confirm = (day) => app.call('ask/card', { conversation, card: card.id, accept: true, fields: { title: 'Buy duck eggs', day, time: '09:30' } });
  await assert.rejects(confirm(''));
  await confirm(card.plan.days[1]);
  assert.deepEqual((await app.call('reminders/list')).reminders.map(({ title }) => title), ['Buy duck eggs']);
  await assert.rejects(confirm(card.plan.days[1]));
});

test('an Ask blocked by model attention is held and can be cancelled', async (t) => {
  const { AiError } = await import('../server/modules/ai/errors.mjs');
  const app = await startAsk(t, { script() { throw new AiError('attention', 'Sign in again.'); } });
  const { conversation, turn } = await app.ask('What changed in the museum report?');
  assert.equal(turn.state, 'held', JSON.stringify(turn));
  assert.deepEqual(turn.receipts, []);
  await app.call('ask/stop', { conversation });
  const [cancelled] = (await app.view(conversation)).turns;
  assert.equal(cancelled.state, 'stopped');
  assert.equal(cancelled.message, 'Cancelled.');
});

test('a held question resumes once with read-only tools after model recovery', async (t) => {
  const { AiError } = await import('../server/modules/ai/errors.mjs');
  let recovered = false;
  let answers = 0;
  const app = await startAsk(t, { articles: [], letters: [], withOffice: false, script({ tools }) {
    if (!recovered) throw new AiError('attention', 'Sign in again.');
    answers += 1;
    assert.deepEqual(tools, ['read_item', 'list_items', 'search_items']);
    return 'The museum report is ready.';
  } });
  await app.call('ai/settings', { mode: 'open' });
  const { conversation, turn } = await app.ask('What changed in the museum report?');
  assert.equal(turn.state, 'held');
  recovered = true;
  await app.call('ai/retry', {});
  const view = await app.until(async () => {
    const view = await app.view(conversation);
    return !['held', 'working'].includes(view.turns[0].state) && view;
  }, 8500).catch(async () => assert.fail(JSON.stringify({ turn: (await app.view(conversation)).turns[0], assistant: (await app.call('items')).modules.ai.roles.assistant, answers })));
  assert.equal(view.turns[0].state, 'done', JSON.stringify(view.turns[0]));
  assert.equal(view.turns.length, 1);
  assert.equal(view.turns[0].id, turn.id);
  assert.equal(answers, 1);
});
