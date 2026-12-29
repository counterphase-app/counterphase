/**
 * A long newsletter that arrived by mail reaches the model whole for the longer summary, the detailed note and Ask, and
 * a private account's mail reaches none. Everything here is invented.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createItemNotes } from '../server/modules/ai/item-notes.mjs';
import { createItemSummaries } from '../server/modules/ai/item-summaries.mjs';
import { readableMail } from '../server/modules/mail/sort-prompt.mjs';
import { parseMessage } from '../server/modules/mail/mime.mjs';
import { refOf, startAsk } from './ask-helpers.mjs';

const LAST = 'The keeper left a blue envelope under the ninth stair of the lighthouse.';
const QUOTE = 'A tide table is a promise that the sea did not sign.';
const AFTER_RULE = 'Under the dividing line the committee turns to the ferry.';
const SUBJECT = 'Why harbour tables are printed twice';
const pad = ' '.repeat(36);
const paragraph = (n) => `Part ${n}. The invented harbour committee met again and weighed how the tide tables are printed, and who reads them before setting out on a cold morning.`;
const block = (text, tag = 'p') => `${pad}<div class="body-markup">\n${pad}  <${tag} style="margin:0 0 20px"><span style="font-size:16px">${text}</span></${tag}>\n${pad}</div>`;
/** As a newsletter service writes it: indented tables, much style, a link to the browser. Larger than one first fetch. */
const HTML = `<!DOCTYPE html><html><head><style>${'.a{color:#123456;line-height:1.6}'.repeat(400)}</style></head><body>
<a href="https://harbour.example/view">View in browser</a>
<!--[if mso]><table><tr><td><![endif]-->
<table role="presentation"><tr><td>
${Array.from({ length: 300 }, (_, n) => block(paragraph(n + 1)) + `\n<!-- ${'spacing '.repeat(70)} -->`).join('\n')}
${block('___')}
${block('On the matter of tides, one reader wrote:')}
<blockquote>${block(QUOTE)}</blockquote>
${block(AFTER_RULE)}
${block(LAST)}
</td></tr></table></body></html>`;
const LETTER = { from: 'The Harbour Letter <post@harbourletter.example>', subject: SUBJECT, ago: 3, html: HTML, headers: { 'List-Id': '<harbour.example>', 'List-Unsubscribe': '<https://harbourletter.example/off>' } };

const CARD = 'The committee weighed how harbour tide tables are printed and who reads them.';
const longer = { n: 1, overview: CARD, paragraphs: ['The committee met again about printing tide tables before cold mornings.', 'A keeper left an envelope under a stair of the lighthouse.'], points: ['The ferry comes after the dividing line.', 'Readers check the tables before setting out.'] };
const NOTE = `## In short\n- The committee weighed how tide tables are printed.\n- A keeper left a blue envelope under the ninth stair.\n\n## The argument\n${'The invented harbour committee met again and weighed who reads the tables before setting out. '.repeat(3)}`;

async function start(t) {
  const sent = [];
  let read = '';
  const app = await startAsk(t, {
    letters: [LETTER], withOffice: false, ai: {
      summaryTickMs: 60_000, isIdle: () => true,
      async askClaude({ systemPrompt, prompt }) {
        sent.push({ systemPrompt, prompt });
        if (systemPrompt.startsWith('Write a longer summary')) return { text: JSON.stringify({ items: [longer] }) };
        if (systemPrompt.includes('## In short')) return { text: NOTE };
        let input = {};
        try { input = JSON.parse(prompt); } catch { /* not a request for rows */ }
        return { text: JSON.stringify({ items: (input.items || input.mails || []).map(({ n }) => ({ n, overview: CARD, importance: 18 })) }) };
      },
    },
    async script({ prompt, use }) {
      const ref = refOf(prompt, SUBJECT) || /(i\d+) \[[^\]]*\] "Why harbour/.exec(prompt)?.[1];
      let from = 0;
      for (let step = 0; step < 10; step += 1) {
        const page = await use('read_item', { id: ref, ...(from ? { from } : {}) });
        read += page;
        const next = /Call read_item with from (\d+)/.exec(page);
        if (!next) break;
        from = Number(next[1]);
      }
      return 'Done.';
    },
  });
  const modelSaw = () => [...sent.map(({ prompt }) => prompt), ...app.seen].join('\n');
  return { ...app, sent, read: () => read, modelSaw };
}

test('the invented newsletter is long and is only kept in part, so the fix has to fetch the rest', () => {
  const raw = Buffer.from(`Subject: x\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${HTML}`);
  assert.ok(raw.length > 256 * 1024, `${raw.length}`);
  const first = parseMessage(raw.subarray(0, 256 * 1024), { totalBytes: raw.length });
  assert.equal(first.isTextCut, true);
  assert.doesNotMatch(first.text, /blue envelope/);
  const whole = parseMessage(raw, { maxChars: 200_000 });
  assert.ok(whole.text.length > 40_000, `${whole.text.length}`);
  assert.match(whole.text, /blue envelope/);
  // As an issue: the dividing line, the quotation and what follows them are all part of it. As a reply they are not.
  const issue = readableMail(whole.text, 100_000, { isIssue: true }).text;
  for (const part of [QUOTE, AFTER_RULE, LAST]) assert.ok(issue.includes(part), part);
  assert.ok(!readableMail(whole.text, 100_000).text.includes(LAST));
});

test('the longer summary, the detailed note and Ask read a long newsletter to its last paragraph', async (t) => {
  const app = await start(t);
  await app.call('ai/settings', { mode: 'open' });
  const id = await app.idOf(SUBJECT);

  const longerSummary = () => app.call('ai/summary', { id, viewer: 'long-letter-test', itemSummary: true, detail: true });
  await app.until(async () => (await longerSummary()).state === 'done');
  const summary = app.sent.filter(({ systemPrompt }) => systemPrompt.startsWith('Write a longer summary'));
  assert.equal(summary.length, 1, 'one request to a model with room for it');
  const text = JSON.parse(summary[0].prompt).items[0].text;
  for (const part of ['Part 1.', 'Part 300.', QUOTE, AFTER_RULE, LAST]) assert.ok(text.includes(part), part);
  assert.ok(!text.includes('The rest of this message'), 'nothing says it is cut');
  assert.ok((await app.items()).find((one) => one.id === id).contextSummary?.text, 'and it is shown');

  await app.until(async () => (await app.call('ai/note', { id })).state !== 'working');
  const note = app.sent.find(({ systemPrompt }) => systemPrompt.includes('## In short'));
  assert.ok(note, 'a note was asked for');
  assert.ok(JSON.parse(note.prompt).text.includes(LAST));
  assert.ok(!note.prompt.includes('The rest of this message'));

  await app.ask(`What does “${SUBJECT}” end with?`, { screen: { place: 'Mail', open: id } });
  for (const part of ['Part 1.', QUOTE, AFTER_RULE, LAST]) assert.ok(app.read().includes(part), part);
  assert.doesNotMatch(app.read(), /only the start of a longer mail|could not be loaded/);
});

test('a long newsletter of a private account reaches no model: not for a summary, a note or Ask', async (t) => {
  const app = await start(t);
  const id = await app.idOf(SUBJECT);
  const { accounts: [home] } = await app.call('mail/accounts');
  await app.call('choices/account', { account: home.id, ai: 'none' });
  // Only what is asked from here on counts: the account was shared until now.
  app.sent.length = 0;
  app.seen.length = 0;
  await app.call('ai/settings', { mode: 'background' });
  assert.equal((await app.call('ai/summary', { id, viewer: 'long-letter-test', itemSummary: true })).state, 'private');
  assert.equal((await app.call('ai/summary', { id, viewer: 'long-letter-test', itemSummary: true, detail: true })).state, 'private');
  assert.equal((await app.call('ai/note', { id })).state, 'private');
  await assert.rejects(app.ask('What does it end with?', { screen: { place: 'Mail', open: id } }), /won’t ask your agent to read it/);
  assert.doesNotMatch(app.modelSaw(), /blue envelope|invented harbour committee|sea did not sign|Why harbour tables/);
});

/** The same desk as a small local model has it: what does not fit one request is read in sections. */
function harness({ account = 'llama', isLocal = true } = {}) {
  const part = `The mail so far.\n${Array.from({ length: 140 }, (_, n) => paragraph(n + 1)).join('\n\n')}`;
  const whole = `${part}\n\n${Array.from({ length: 160 }, (_, n) => paragraph(n + 141)).join('\n\n')}\n\n${LAST}`;
  const item = { id: 'letter', kind: 'mail', title: SUBJECT, body: part, sourceId: 'mail:home', sourceLabel: 'Home', author: 'The Harbour Letter', publishedAt: 1 };
  const privateIds = new Set();
  const sent = [];
  const loaded = [];
  let rest = '';
  const ai = { supported: true, account, key: 'stub', isLocal };
  const desk = {
    data: { mode: 'open', itemSummaries: Object.create(null), results: {} }, now: () => Date.UTC(2026, 11, 20), abort: new AbortController(), saved: { saveSoon() {} },
    items: { name: 'agents', getItem: (id) => (privateIds.has(id) ? null : id === item.id ? item : null), listAll: () => new Map() },
    calls: { isSent: () => false }, mailSortingJob: () => null, briefBusy: () => false,
    store: { touch() {}, privacy: { isPrivate: (id) => privateIds.has(id), isSourceOpen: () => true } },
    limits: { provider: () => ai, pauseOf: () => null },
    mailSummaryBody: () => rest || undefined, mailIsIssue: () => true,
    async loadMailText(id) { loaded.push(id); rest = whole; },
    async send(_job, _ai, request) {
      if (!request.canDispatch()) throw Object.assign(new Error('withdrawn'), { kind: 'withdrawn' });
      sent.push(request);
      if (request.systemPrompt.startsWith('Write a longer summary')) return { text: JSON.stringify({ items: [longer] }) };
      if (request.systemPrompt.startsWith('Extract concrete claims')) return { text: request.prompt.includes('blue envelope') ? LAST : 'The committee weighed the tide tables.' };
      if (request.systemPrompt.startsWith('Write summaries')) return { text: JSON.stringify({ items: [{ n: 1, overview: CARD }] }) };
      return { text: NOTE };
    },
  };
  const summaries = createItemSummaries(desk);
  desk.itemSummaries = summaries;
  const notes = createItemNotes(desk);
  const door = { getItem: () => item };
  const ask = (detail) => summaries.request({ id: item.id, viewer: 'a', door, detail });
  const run = async () => { await new Promise(setImmediate); await summaries.finished(); };
  return { item, desk, sent, loaded, summaries, notes, door, ask, run, privateIds, whole };
}

test('a small model reads a long mail in sections, the last paragraph with them', async () => {
  const h = harness();
  h.ask(true);
  await h.run();
  assert.deepEqual(h.loaded, ['letter']);
  const sections = h.sent.filter(({ systemPrompt }) => systemPrompt.startsWith('Extract concrete claims'));
  assert.ok(sections.length > 2, `${sections.length}`);
  assert.ok(sections.some(({ prompt }) => prompt.includes('blue envelope')));
  assert.match(h.sent.at(-1).prompt, /blue envelope/);
  assert.equal(h.ask(true).state, 'done');

  h.sent.length = 0;
  h.notes.request({ id: 'letter', door: h.door });
  for (let n = 0; n < 50 && h.notes.working(); n += 1) await new Promise(setImmediate);
  assert.ok(h.sent.some(({ prompt }) => prompt.includes('blue envelope')));
});

test('the card line still reads only the start, and a longer summary made from the start is written again', async () => {
  const h = harness({ account: 'claude', isLocal: false });
  h.ask(false);
  await h.run();
  assert.equal(h.loaded.length, 0, 'nothing is fetched for the card line');
  assert.ok(JSON.parse(h.sent[0].prompt).items[0].text.length <= 1800);

  // What an earlier version kept: a longer summary with no mark of what it was made from.
  const saved = h.desk.data.itemSummaries;
  saved.letter = { ...saved.letter, overview: CARD, summary: 'The available text breaks off.', points: [] };
  const shown = h.summaries.decorate([h.item], { name: 'person' })[0];
  assert.equal(shown.contextSummary, undefined, 'it is not shown again');
  assert.equal(shown.overview, CARD);
  h.sent.length = 0;
  h.ask(true);
  await h.run();
  assert.ok(JSON.parse(h.sent[0].prompt).items[0].text.includes(LAST));
  assert.equal(h.summaries.decorate([h.item], { name: 'person' })[0].contextSummary.text, longer.paragraphs.join('\n\n'));
});

test('a mail that became private is not fetched or sent', async () => {
  const h = harness();
  h.privateIds.add('letter');
  assert.equal(h.ask(true).state, 'private');
  assert.equal(h.notes.request({ id: 'letter', door: h.door }).state, 'private');
  await h.run();
  assert.equal(h.sent.length, 0);
  assert.equal(h.loaded.length, 0);
});
