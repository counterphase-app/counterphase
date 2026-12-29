/** You speak and it happens on screen: Ask on the page that the person has in front of them. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { openPage, thing } from './agent-page-helpers.mjs';
import { connect } from './mcp-transport-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';

const browser = { skip: NO_BROWSER, timeout: 180_000 };

test('over an open mail: the reply is written at once, the person goes on typing, and Undo leaves their words', browser, async (t) => {
  const { app, open } = await openPage(t, { async script({ text, prompt, use }) {
    assert.match(prompt, /The page itself/);
    if (/^tell/.test(text)) return use('write_mail', { text: 'Hello Tomas,\n\nYes, Thursday works.', subject: 'Thursday' }).then(() => '');
    if (/^make/.test(text)) {
      assert.match(prompt, /with this selected: "Thursday works"/);
      return use('write_mail', { text: 'Friday works better', at: 'selected' }).then(() => '');
    }
    return '';
  } });
  const page = await open();
  await page.tell('tell them Thursday works');
  await page.until(() => /Yes, Thursday works/.test(document.getElementById('draft-text')?.value));
  await page.done();
  assert.match(await page.bar(), /tell them Thursday works.*Wrote in your reply.*Undo/);
  assert.ok(await page.run(() => document.querySelector('#app').dataset.panel === 'open' ? !document.querySelector('.panel-body.is-ask') : true), 'no panel opened');
  assert.equal(await page.run(() => document.querySelector('.recipient-chip')?.title), 'Tomas Wrenfield <tomas@wrenfield.example>');

  // Selected words, also after the click into the bar.
  await page.run(() => { const el = document.getElementById('draft-text'); el.focus(); const at = el.value.indexOf('Thursday works'); el.setSelectionRange(at, at + 'Thursday works'.length); });
  await page.tell('make this Friday');
  await page.until(() => /Yes, Friday works better\./.test(document.getElementById('draft-text').value));
  await page.done();

  await page.run(() => { const el = document.getElementById('draft-text'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
  await page.type('\n\nBest, Ada');
  await page.click('.agent-box [data-do="undo"]');
  await page.until(() => /undone/i.test(document.querySelector('.agent-box').textContent));
  assert.equal(await page.value('draft-text'), 'Hello Tomas,\n\nYes, Thursday works.\n\nBest, Ada');
  assert.equal(app.smtp.mails?.length ?? 0, 0);
  assert.deepEqual(page.problems, []);
});

test('a new mail: subject and people by name, marked until they are seen, and a choice when two have the name', browser, async (t) => {
  const letters = [
    { from: 'Noor Haddad <noor@haddad.example>', subject: 'Saturday', ago: 1, text: 'See you Saturday.' }, { from: 'Noor Lind <noor@lind.example>', subject: 'Tiles', ago: 2, text: 'The tiles came.' },
    { from: 'Tomas Wrenfield <tomas@wrenfield.example>', subject: 'Kitchen plans', ago: 3, text: 'Hello.' }, { from: 'Odile Farrow <odile@farrow.example>', subject: 'Stall', ago: 4, text: 'Hello.' },
  ];
  const told = [];
  const { open } = await openPage(t, { letters, async script({ use }) {
    told.push(await use('write_mail', { text: 'Hello Tomas,\n\nShall we meet on Friday at 10:00?', to: ['Tomas'] }));
    told.push(await use('write_mail', { text: 'Hello Tomas,\n\nShall we meet on Friday at 10:00?', subject: 'Meeting on Friday', to: ['Tomas'], cc: ['Noor', 'Odile Farrow', 'Bram'] }));
    return '';
  } });
  const page = await open('/feed', '');
  await page.tell('write to Tomas to meet Friday at ten, with Noor and Bram in copy');
  await page.until(() => document.getElementById('draft-subject')?.value === 'Meeting on Friday');
  // The page shows it before the answer reaches the agent.
  for (let n = 0; n < 50 && told.length < 2; n += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(told[0], /needs a subject/);
  await page.until(() => document.querySelector('.agent-card')?.textContent.includes('Who do you mean for Cc?'));
  assert.equal(await page.run(() => document.querySelector('.recipient-chip')?.title), 'Tomas Wrenfield <tomas@wrenfield.example>');
  assert.match(told[1], /“Odile Farrow” was not added: the person did not name them/);
  assert.match(told[1], /“Bram” was not added: nobody/);
  await page.until(() => document.querySelector('.compose-hint.is-added')?.textContent.includes('Tomas Wrenfield <tomas@wrenfield.example>'));
  await page.click('.agent-card [data-do="take"][data-n="1"]');
  await page.until(() => /noor@(lind|haddad)\.example/.test([...document.querySelectorAll('.recipient-chip')].map((one) => one.title).join(', ')));
  // The mark is still there after a reload, until the person says that it is right.
  await page.until(() => document.querySelector('.compose-save')?.textContent === 'Saved as a draft');
  await page.run(() => location.reload());
  await page.until(() => document.querySelector('.compose-hint.is-added')?.textContent.includes('Tomas'));
  await page.click('[data-action="draft-checked"]');
  await page.until(() => !document.querySelector('.compose-hint.is-added'));
  assert.deepEqual(page.problems, []);
});

test('buttons and fields: several steps in one call, what asks waits, and Undo of a visit elsewhere goes back', browser, async (t) => {
  const said = [];
  const { open } = await openPage(t, { async script({ text, prompt, use }) {
    if (/^go/.test(text)) return use('use_screen', { steps: [{ do: 'go', place: 'calendar' }] }).then(() => '');
    if (/lunch/.test(text)) {
      const before = await use('use_screen', { steps: [{ do: 'go', place: 'calendar' }] });
      const screen = await use('look_at_screen', {});
      said.push(before, await use('use_screen', { steps: [{ do: 'press', ref: thing(screen, 'Add') || thing(screen, 'New') || thing(screen, 'add entry') }, { do: 'replace', ref: 'cal-form-title', text: 'Lunch with Noor Friday 12:30' }] }));
      return '';
    }
    if (/^open/.test(text)) return use('use_screen', { steps: [{ do: 'press', ref: thing(await use('look_at_screen'), 'Feed') }, { do: 'press', ref: 'e999' }, { do: 'go', place: 'calendar' }] }).then((answer) => { said.push(answer); return ''; });
    return '';
  } });
  const page = await open();
  await page.tell('go to my calendar');
  await page.until(() => location.pathname === '/calendar');
  await page.done();
  // Comms, 16 Dec: a visit names the place, and Undo names where the person goes back to.
  await page.until(() => /Opened Calendar\./.test(document.querySelector('.agent-bar')?.textContent || ''));
  await page.click('.agent-box [data-do="undo"]');
  await page.until(() => /Back to Mail\./.test(document.querySelector('.agent-bar')?.textContent || ''));
  await page.until(() => location.pathname === '/mail' && /Kitchen plans/.test(document.querySelector('.detail-title')?.textContent));
  await page.tell('open the feed, then the calendar'); // more than a plain command, so the AI gets it
  await page.until(() => location.pathname === '/feed');
  await page.done();
  // The page is done before the answer has travelled back to the stand-in AI.
  for (let n = 0; n < 500 && !said.length; n += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(said[0], /1\. Done\.\n2\. There is no such thing/);
  assert.equal(await page.run(() => location.pathname), '/feed', 'the later Calendar step was skipped');
  await page.tell('open the calendar and put in lunch with Noor on Friday at half past twelve');
  await page.until(() => document.getElementById('cal-form-title')?.value === 'Lunch with Noor Friday 12:30');
  assert.deepEqual(page.problems, []);
});

test('an agent outside, through its own tools: it looks, writes the reply over the open mail, and the person chooses the address', browser, async (t) => {
  const { app, open } = await openPage(t, { script: async () => '' });
  const agent = connect(t, app.dataDir, { isApproved: false });
  const init = await agent.request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' },
  }, null);
  assert.equal(init.result.serverInfo.name, 'counterphase');
  agent.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  const list = await agent.request('tools/list', {}, null);
  for (const name of ['look_at_screen', 'write_mail', 'use_screen']) {
    assert.ok(list.result.tools.some((tool) => tool.name === name), name);
  }
  const page = await open();
  assert.equal((await agent.call('look_at_screen')).isError, true);
  const { id } = (await app.call('items')).modules.agents.list.find(({ name }) => name === 'Claude Code');
  await app.call('agents/approve', { id });
  await app.call('agents/page', { id, usesPage: true });
  const { text: seen, isError } = await agent.call('look_at_screen');
  assert.equal(isError, false, seen);
  assert.match(seen, /Place: Mail/);
  assert.match(seen, /Open item: /);
  const mail = await app.idOf('Kitchen plans');
  assert.match((await agent.call('write_mail', { text: 'Hello' })).text, /needs a subject/);
  const { text: said } = await agent.call('write_mail', { reply: mail, text: 'Hello Tomas,\n\nThursday works.', cc: ['Tomas'] });
  assert.match(said, /not sent/);
  assert.match(said, /chooses/);
  await page.until(() => /Thursday works\./.test(document.getElementById('draft-text')?.value));
  // An agent outside never adds an address itself: the person presses it.
  assert.equal(await page.value('draft-cc') ?? '', '');
  await page.until(() => document.querySelector('.agent-card')?.textContent.includes('Who do you mean for Cc?'));
  await page.click('.agent-card [data-do="take"][data-n="0"]');
  await page.until(() => /tomas@wrenfield\.example/.test([...document.querySelectorAll('.recipient-chip')].map((one) => one.title).join(', ')));
  await page.click('.agent-box [data-do="undo"]');
  await page.until(() => !document.getElementById('draft-text')?.value.includes('Thursday works.'));
  const { text: steps } = await agent.call('use_screen', { steps: [{ do: 'go', place: 'feed' }] });
  assert.match(steps, /1\. /);
  await page.until(() => location.pathname === '/feed' && /Claude Code used this page/.test(document.querySelector('.agent-box').textContent));
  await page.click('.agent-box [data-do="undo"]');
  await page.until(() => location.pathname === '/mail');
  assert.equal(app.smtp.mails?.length ?? 0, 0);
  assert.deepEqual(page.problems, []);
  for (const [place, label] of [['brief', 'Brief'], ['calendar', '(Calendar|Agenda)']]) {
    const visited = await agent.call('use_screen', { steps: [{ do: 'go', place }] });
    assert.equal(visited.isError, false, visited.text);
    await page.until((where) => location.pathname === '/' + where, place);
    assert.match((await agent.call('look_at_screen')).text, new RegExp('Place: ' + label));
  }
  assert.equal(await agent.end(), 0);
});

test('a new mail while another mail is open: it is new, with its subject, and the open mail gets no reply', browser, async (t) => {
  const told = [];
  const { app, open } = await openPage(t, { async script({ use }) {
    told.push(await use('write_mail', { new: true, id: 'i1', text: 'x' }));
    told.push(await use('write_mail', { new: true, text: 'Hello Odile,\n\nCan you take the stall on Friday?' }));
    told.push(await use('write_mail', { new: true, text: 'Hello Odile,\n\nCan you take the stall on Friday?', subject: 'The stall on Friday' }));
    return '';
  } });
  const page = await open();
  await page.tell('write a new mail to ask about the stall on Friday');
  await page.until(() => document.getElementById('draft-subject')?.value === 'The stall on Friday');
  for (let n = 0; n < 50 && told.length < 3; n += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(told[0], /has no id/);
  assert.match(told[1], /needs a subject/);
  assert.match(await page.value('draft-text'), /Can you take the stall/);
  const kitchen = await app.idOf('Kitchen plans');
  // A reply would show as a draft on its row in the list.
  assert.equal(await page.run((id) => /Draft/.test(document.querySelector(`[data-action="select-item"][data-id="${id}"]`)?.textContent || 'none'), kitchen), false, 'no reply to the open mail');
  assert.ok(await page.run((id) => Boolean(document.querySelector(`[data-action="select-item"][data-id="${id}"]`)), kitchen), 'its row is there');
  assert.deepEqual(page.problems, []);
});

test('attachments: no folder offers Settings > Mail, open mail attach, attach by name in allowed folder, key and outside refusals', browser, async (t) => {
  const allowedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-attach-ok-'));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-attach-out-'));
  t.after(async () => {
    await fs.rm(allowedDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(allowedDir, 'kitchen-drawing.pdf'), '%PDF-1.4 kitchen drawing');
  await fs.writeFile(path.join(allowedDir, 'server.pem'), 'PRIVATE KEY');
  await fs.writeFile(path.join(outsideDir, 'outside.txt'), 'not allowed');

  const told = [];
  const { app, open } = await openPage(t, { async script({ text, use }) {
    if (/no folder/.test(text)) {
      told.push(await use('write_mail', { text: 'Here is the drawing.', attach: ['kitchen drawing'] }));
      return '';
    }
    if (/measurements/.test(text)) {
      told.push(await use('write_mail', { attach: ['Measurements'] }));
      return '';
    }
    if (/kitchen v3/.test(text)) {
      told.push(await use('use_screen', { steps: [{ do: 'attach', name: 'Kitchen v3' }] }));
      return '';
    }
    if (/kitchen drawing/.test(text)) {
      told.push(await use('write_mail', { attach: ['kitchen drawing'] }));
      return '';
    }
    if (/key file/.test(text)) {
      told.push(await use('use_screen', { steps: [{ do: 'attach', name: 'server.pem' }] }));
      return '';
    }
    if (/outside/.test(text)) {
      told.push(await use('use_screen', { steps: [{ do: 'attach', file: path.join(outsideDir, 'outside.txt') }] }));
      return '';
    }
    return '';
  } });
  const page = await open();

  // 1. With no folder chosen: says so in one line and offers to open Settings > Mail.
  await page.tell('attach kitchen drawing (no folder)');
  await page.until(() => document.querySelector('.agent-card')?.textContent.includes('No folders are open'));
  assert.match(told[0], /No folders are open for your agent to attach files from\. Choose one in Settings under Mail\./);
  await page.click('.agent-card [data-do="open-setting"]');
  await page.until(() => location.pathname === '/settings' && document.body.textContent.includes('Files your agent may attach'));

  // Go back to the open mail.
  const kitchenId = await app.idOf('Kitchen plans');
  await page.run((id) => { history.pushState({}, '', `/mail?item=${id}`); window.dispatchEvent(new PopStateEvent('popstate')); }, kitchenId);
  await page.until(() => document.querySelector('.mail-files')?.textContent.includes('Measurements.txt'));

  // 2. Attach from the open mail (even with no folder configured): via write_mail and via use_screen.
  await page.tell('attach the measurements from this mail');
  await page.until(() => document.querySelector('.compose-files')?.textContent.includes('Measurements.txt'));
  assert.match(await page.run(() => document.querySelector('.compose-files')?.textContent || ''), /Added by Ask/);
  await page.done();

  await page.tell('attach kitchen v3 from this mail');
  await page.until(() => document.querySelector('.compose-files')?.textContent.includes('Kitchen v3.png'));
  await page.done();

  // 3. Configure allowed folder in Settings, then attach by name ("kitchen drawing" -> kitchen-drawing.pdf).
  await app.call('mail/attach-folders', { add: allowedDir });
  await page.tell('attach the kitchen drawing');
  await page.until(() => document.querySelector('.compose-files')?.textContent.includes('kitchen-drawing.pdf'));
  assert.match(await page.run(() => document.querySelector('.compose-files')?.textContent || ''), /kitchen-drawing\.pdf.*Added by Ask/s);
  await page.done();

  // Undo removes the agent-attached file.
  await page.click('.agent-box [data-do="undo"]');
  await page.until(() => !document.querySelector('.compose-files')?.textContent.includes('kitchen-drawing.pdf'));

  // Re-attach once, then ask for the same file a second time: adds nothing and says it is already attached.
  await page.tell('attach the kitchen drawing');
  await page.until(() => document.querySelector('.compose-files')?.textContent.includes('kitchen-drawing.pdf'));
  await page.done();
  const countBefore = await page.run(() => document.querySelectorAll('.compose-file').length);
  await page.tell('attach the kitchen drawing');
  await page.done();
  assert.equal(await page.run(() => document.querySelectorAll('.compose-file').length), countBefore, 'duplicate file must not be added twice');
  assert.match(told.at(-1), /kitchen-drawing\.pdf is already attached\./);

  // 4. Key file refused.
  await page.tell('attach key file');
  await page.done();
  assert.match(told.at(-1), /Hidden files and keys cannot be attached/);

  // 5. Outside path refused.
  await page.tell('attach outside file');
  await page.done();
  assert.match(told.at(-1), /not inside a folder you allowed/);

  assert.deepEqual(page.problems, []);
});

test('extractJsonStringField: decodes partial write_mail JSON chunks safely', async () => {
  const { extractJsonStringField } = await import('../server/modules/ask/claude.mjs');
  assert.equal(extractJsonStringField('{"reply":"i1"', 'text'), null);
  assert.equal(extractJsonStringField('{"text":"Hello Tomas,\\n\\nYes,', 'text'), 'Hello Tomas,\n\nYes,');
  assert.equal(extractJsonStringField('{"text":"Trailing escape\\', 'text'), 'Trailing escape');
  assert.equal(extractJsonStringField('{"text":"Quote \\"ok\\" and \\u00e9"}', 'text'), 'Quote "ok" and é');
});

test('streaming reply: words land progressively, Undo takes whole request back, and person typing wins', browser, async (t) => {
  let releaseSecondChunk;
  let releaseTypingTest;
  const secondChunkGate = new Promise((resolve) => { releaseSecondChunk = resolve; });
  const typingGate = new Promise((resolve) => { releaseTypingTest = resolve; });

  const { open } = await openPage(t, { async script({ text, streamMail, use }) {
    if (/thursday/.test(text)) {
      streamMail({ text: 'Hello Tomas,' });
      await secondChunkGate;
      streamMail({ text: 'Hello Tomas,\n\nYes, Thursday works.' });
      await new Promise((resolve) => setTimeout(resolve, 120));
      await use('write_mail', { text: 'Hello Tomas,\n\nYes, Thursday works.\n\nSee you at 11:00.' });
      return '';
    }
    if (/friday/.test(text)) {
      streamMail({ text: 'Hello Tomas,' });
      await typingGate;
      streamMail({ text: 'Hello Tomas,\n\nThis should not overwrite the person.' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      await use('write_mail', { text: 'Hello Tomas,\n\nThis should not overwrite the person.' });
      return '';
    }
    return '';
  } });
  const page = await open();

  // 1. Progressive streaming + measure end-of-sentence to first word on screen.
  await page.tell('tell them thursday works');
  await page.until(() => document.getElementById('draft-text')?.value === 'Hello Tomas,');
  const firstWordMs = await page.run(() => {
    const said = performance.getEntriesByName('agent:said').at(-1);
    const first = performance.getEntriesByName('agent:first-word').at(-1);
    return said && first ? Math.round(first.startTime - said.startTime) : -1;
  });
  assert.ok(firstWordMs >= 0, `expected valid first-word timing, got ${firstWordMs}`);
  console.log(`[Piece B timing] end-of-sentence to first word on screen: ${firstWordMs} ms`);
  // Still working while first chunk is already visible in the reply field.
  assert.equal(await page.run(() => document.querySelector('.agent-bar')?.dataset.kind), 'working');
  releaseSecondChunk();
  await page.until(() => /See you at 11:00\./.test(document.getElementById('draft-text')?.value));
  await page.done();

  // 2. Undo takes the whole streamed request back.
  await page.click('.agent-box [data-do="undo"]');
  await page.until(() => document.getElementById('draft-text')?.value === '');

  // 3. Person typing during stream wins and stops the stream from overwriting.
  await page.tell('tell them friday works');
  await page.until(() => document.getElementById('draft-text')?.value === 'Hello Tomas,');
  await page.run(() => {
    const el = document.getElementById('draft-text');
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
  await page.type(' I will call instead.');
  releaseTypingTest();
  await page.done();
  assert.equal(await page.value('draft-text'), 'Hello Tomas, I will call instead.');
  assert.deepEqual(page.problems, []);
});

test('agent bar does not cover the reply box footer at 1440, 1280 and 390', browser, async (t) => {
  const { open } = await openPage(t, { async script({ use }) {
    await use('write_mail', { text: 'Hello Tomas,\n\nYes, Thursday works for me.' });
    return '';
  } });
  for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
    const page = await open('/mail', 'Kitchen plans', { width, height });
    await page.tell('tell them Thursday works');
    await page.until(() => /Thursday works/.test(document.getElementById('draft-text')?.value));
    await page.done();
    const overlap = await page.run(() => {
      const box = document.querySelector('.agent-box:not([hidden])')?.getBoundingClientRect();
      const foot = document.querySelector('.route-reply .dc > .compose-foot')?.getBoundingClientRect();
      if (!box || !foot) return { missing: true };
      const horiz = box.left < foot.right && box.right > foot.left;
      const vert = box.top < foot.bottom && box.bottom > foot.top;
      return { overlaps: horiz && vert, box: { top: Math.round(box.top), left: Math.round(box.left), right: Math.round(box.right) }, foot: { bottom: Math.round(foot.bottom), right: Math.round(foot.right) } };
    });
    assert.equal(overlap.overlaps, false, `at ${width}x${height}: ${JSON.stringify(overlap)}`);
    assert.deepEqual(page.problems, []);
    await page.close();
  }
});

test('address choice card closes when the person moves to another place', browser, async (t) => {
  const letters = [
    { from: 'Noor Haddad <noor@haddad.example>', subject: 'Saturday', ago: 1, text: 'See you Saturday.' },
    { from: 'Noor Lind <noor@lind.example>', subject: 'Tiles', ago: 2, text: 'The tiles came.' },
    { from: 'Tomas Wrenfield <tomas@wrenfield.example>', subject: 'Kitchen plans', ago: 3, text: 'Hello.' },
  ];
  const { open } = await openPage(t, { letters, async script({ use }) {
    await use('write_mail', { text: 'Hello Tomas,\n\nThursday works.', cc: ['Noor'] });
    return '';
  } });
  const page = await open();
  await page.tell('reply yes with Noor in copy');
  await page.until(() => document.querySelector('.agent-card')?.textContent.includes('Who do you mean for Cc?'));
  // Navigate to Feed: the choice card must close.
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => location.pathname === '/feed' && !document.querySelector('.agent-card'));
  assert.deepEqual(page.problems, []);
});

test('bar keeps long action confirmations in the bar and opens Ask panel only for real explanations', browser, async (t) => {
  const longConfirm = 'I have written a clear, polite reply to Tomas confirming that Thursday works well for the kitchen plans meeting, and left it in the reply box so you can read it over and send it whenever you are ready.';
  const longExplain = 'Tomas sent version 3 of the kitchen plans. The three changes are: moving the sink under the window, putting oak worktop on both sides of the sink, and switching from three lamps to two. He needs a yes before the 11:00 meeting.';
  const { open } = await openPage(t, { async script({ text, use }) {
    if (/reply/.test(text)) {
      await use('write_mail', { text: 'Hello Tomas,\n\nYes, Thursday works.' });
      return longConfirm;
    }
    if (/explain/.test(text)) return longExplain;
    return '11:00 today.';
  } });
  const page = await open();
  const isAskOpen = () => page.run(() => document.querySelector('#app')?.dataset.panel === 'open' && Boolean(document.querySelector('.panel-body.is-ask')));

  // 1. Short question answer stays in the bar.
  await page.tell('what time is the meeting');
  await page.done();
  assert.equal(await isAskOpen(), false);
  assert.match(await page.bar(), /11:00 today\./);

  // 2. Action with a long confirmation stays in the bar (does not pop open Ask panel).
  await page.tell('reply that Thursday works');
  await page.done();
  assert.equal(await isAskOpen(), false, 'long confirmation after an action must not open Ask panel');
  assert.match(await page.bar(), /Wrote in your reply.*Undo.*Open/);

  // 3. Real long explanation opens the Ask panel.
  await page.tell('explain what Tomas changed in version 3');
  await page.done();
  assert.equal(await isAskOpen(), true, 'real long explanation opens Ask panel');
  assert.deepEqual(page.problems, []);
});

test('Sign mail as setting: empty by default instructs no name, and setting a name updates the prompt rule', browser, async (t) => {
  const seenPrompts = [];
  const { app, open } = await openPage(t, { async script({ systemPrompt, use }) {
    seenPrompts.push(systemPrompt);
    const match = /sign replies and new mail as "([^"]+)"/.exec(systemPrompt);
    const body = match ? `Hello Tomas,\n\nYes, Thursday works.\n\n${match[1]}` : 'Hello Tomas,\n\nYes, Thursday works.';
    await use('write_mail', { text: body });
    return '';
  } });
  const page = await open();

  // 1. Default (empty): prompt instructs ending without a name.
  await page.tell('tell them Thursday works');
  await page.until(() => /Yes, Thursday works\./.test(document.getElementById('draft-text')?.value));
  await page.done();
  assert.match(seenPrompts[0], /end replies and new mail without a name/);
  assert.equal(await page.value('draft-text'), 'Hello Tomas,\n\nYes, Thursday works.');

  // 2. Set "Sign mail as" via Settings > Accounts & calendars.
  await page.click('[data-menu="phone-places"]');
  const profileEntries = '[data-part="profile-menu"] [role="menuitem"]';
  const settingsIndex = await page.until((selector) => [...document.querySelectorAll(selector)]
    .find((button) => button.textContent.trim() === 'Settings')?.dataset.index, profileEntries);
  await page.click(`${profileEntries}[data-index="${settingsIndex}"]`);
  await page.until(() => document.querySelector('[data-action="open-section"][data-id="mail"]'));
  await page.click('[data-action="open-section"][data-id="mail"]');
  await page.until(() => document.getElementById('mail-sign-as'));
  assert.equal(await page.value('mail-sign-as'), '');
  await page.run(() => {
    const input = document.getElementById('mail-sign-as');
    input.value = 'Ada';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(async () => (await fetch('/api/mail/settings', { headers: { 'X-Counterphase-Token': sessionStorage.getItem('counterphase.web.server.token.v1') } }).then((r) => r.json())).settings.signAs === 'Ada');

  // 3. Reply to a fresh message so an existing draft does not require replacement approval.
  const reservationId = await app.idOf('Your reservation is ready');
  await page.run((id) => {
    history.pushState({}, '', `/mail?item=${id}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, reservationId);
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('Your reservation is ready'));
  await page.tell('tell them Thursday works again');
  await page.until(() => /Ada$/.test(document.getElementById('draft-text')?.value));
  await page.done();
  // The page adds the name; Ask is not told it.
  assert.match(seenPrompts[1], /end replies and new mail without a name/);
  assert.doesNotMatch(seenPrompts[1], /sign replies and new mail as/);
  assert.equal(await page.value('draft-text'), 'Hello Tomas,\n\nYes, Thursday works.\n\nAda');
  assert.deepEqual(page.problems, []);
});

for (const [place, first, openTitle, second] of [
  ['feed', 'Why small museums are growing', 'The return of the night market', 'A quieter kind of train'],
  ['mail', 'Kitchen plans', 'Today’s lesson moves to lane 4', 'Your reservation is ready'],
]) {
  test(`MCP open, press and Undo preserve unread items in ${place}`, browser, async (t) => {
    const { app, open } = await openPage(t);
    const agent = connect(t, app.dataDir);
    await agent.request('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' },
    }, null);
    const page = await open('/' + place, place === 'feed' ? '' : first);
    await agent.call('look_at_screen');
    const { id } = (await app.call('items')).modules.agents.list.find(({ name }) => name === 'Claude Code');
    await app.call('agents/approve', { id });
    await app.call('agents/page', { id, usesPage: true });
    const read = async (id) => (await app.items()).find((item) => item.id === id)?.read === true;
    const step = async (action) => {
      const answer = await agent.call('use_screen', { steps: [action] });
      assert.equal(answer.isError, false, answer.text);
      assert.match(answer.text, /1\. (Opened|Done)\./);
    };
    const showing = (title) => page.until((words) => document.querySelector('.detail-title')?.textContent.includes(words), title);
    // This request starts on the first item, so Undo returns there.
    if (place === 'mail') await showing(first);
    else await page.until((title) => [...document.querySelectorAll('[data-action="select-item"]')].some((row) => row.textContent.includes(title)), first);
    await step({ do: 'go', place: 'calendar' });
    await page.until(() => location.pathname === '/calendar');
    await app.call('mail/settings', { marksRead: true });

    await page.run(() => {
      const fetchNow = window.fetch;
      window.fetch = async (url, options) => {
        if (/\/api\/(mail\/message|reading\/article)/.test(String(url))) {
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
        return fetchNow(url, options);
      };
    });
    const original = await app.idOf(first);
    const opened = await app.idOf(openTitle);
    const pressed = await app.idOf(second);
    for (const id of [original, opened, pressed]) assert.equal(await read(id), false);
    await step({ do: 'open', item: opened });
    await showing(openTitle);
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(await read(opened), false, 'MCP open preserved unread state');
    const { text } = await agent.call('look_at_screen');
    const ref = new RegExp(`- (\\S+) item ${pressed} `).exec(text)?.[1];
    assert.ok(ref, text);
    await step({ do: 'press', ref });
    await showing(second);
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(await read(pressed), false, 'MCP press preserved unread state');
    await page.click('.agent-box [data-do="undo"]');
    await showing(first);
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(await read(original), false, 'Undo preserved unread state');

    await page.click(`[data-action="select-item"][data-id="${pressed}"]`);
    if (place === 'feed') {
      // A trusted click can open the publisher, whose title is on the iframe.
      await page.until((id, title) => new URLSearchParams(location.search).get('item') === id
        && (document.querySelector('.detail-title')?.textContent.includes(title)
          || document.querySelector('.publisher-reader iframe')?.title === title), pressed, second);
    } else await showing(second);
    await app.until(() => read(pressed));
    assert.equal(await agent.end(), 0);
  });
}
