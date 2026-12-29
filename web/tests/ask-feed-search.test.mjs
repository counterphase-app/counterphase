import assert from 'node:assert/strict';
import test from 'node:test';

import { feedTopic } from '../server/modules/ask/find.mjs';
import { findFeed } from '../server/modules/search/ordinary.mjs';
import { openPage } from './agent-page-helpers.mjs';
import { startAsk, textOf } from './ask-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';

const QUESTION = 'Can you show me everything about iPhone Duo in the my feed?';
const TITLE = 'iPhone Duo first look';
const articles = [
  { title: TITLE, text: 'A foldable phone.', guid: 'duo-a', link: 'https://museums.example/duo-a' },
  { title: 'The foldable prototype', text: 'The iPhone Duo has two displays.', guid: 'duo-b', link: 'https://museums.example/duo-b' },
  { title: 'iPhone Duo confidential preview', text: 'A private article.', guid: 'duo-c', link: 'https://museums.example/duo-c' },
  { title: 'iPhone battery tips', text: 'A different phone.', guid: 'other', link: 'https://museums.example/other' },
];
const idsOf = (turn) => turn.parts.flatMap((part) => part.item || []);

test('only explicit Feed lookups select the local search', () => {
  for (const text of [QUESTION, 'Search my Feed for iPhone Duo.', 'Could you please find articles about iPhone Duo from the feed?', 'Look for iPhone Duo in Feed']) {
    assert.equal(feedTopic(text), 'iPhone Duo', text);
  }
  for (const text of ['Show me the Feed', 'Find iPhone Duo', 'Summarise iPhone Duo in my Feed', 'Show me this in my Feed', 'Search the web for iPhone Duo in my Feed', 'Find iPhone Duo in my Feed and send it', 'Find iPhone Duo and then archive it in my Feed', 'Show me everything in my Feed']) {
    assert.equal(feedTopic(text), '', text);
  }
});

test('local Ask searches Feed titles and text, keeping privacy and Ask source restrictions', async (t) => {
  const providerPrompts = [];
  const app = await startAsk(t, {
    articles, withOffice: false,
    letters: [{ from: 'Sender <sender@example.com>', subject: 'iPhone Duo order receipt', ago: 1, text: 'Mail must stay outside Feed.' }],
    script: ({ text }) => {
      providerPrompts.push(text);
      return 'Normal Ask answer.';
    },
  });
  const visible = await app.idOf(TITLE);
  const bodyMatch = await app.idOf('The foldable prototype');
  const privateItem = await app.idOf('iPhone Duo confidential');
  const mail = await app.idOf('iPhone Duo order');
  await app.call('choices/private', { id: privateItem, private: true });
  await assert.rejects(app.call('search/asked', { query: 'iPhone Duo', scope: 'feed' }));
  const before = app.internet.requests.length;
  const { conversation, turn } = await app.ask(QUESTION, { screen: { place: 'Brief' } });
  assert.equal(turn.state, 'done');
  assert.equal(turn.by, 'Counterphase');
  assert.deepEqual(idsOf(turn), [visible, bodyMatch]);
  assert.deepEqual(turn.sources.map(({ id }) => id), [visible, bodyMatch]);
  assert.deepEqual(turn.receipts, []);
  assert.doesNotMatch(textOf(turn), /confidential|receipt|battery tips/i);

  const { turn: limited } = await app.ask(QUESTION, {
    screen: { place: 'Feed', isOnly: true, added: [bodyMatch, privateItem, mail] },
  });
  assert.deepEqual(idsOf(limited), [bodyMatch]);

  await app.call('ask/drop', { conversation, id: visible });
  const { turn: remaining } = await app.ask(QUESTION, { conversation });
  assert.deepEqual(idsOf(remaining), [bodyMatch]);

  const { turn: empty } = await app.ask('Search my Feed for zebrawort.');
  assert.equal(empty.state, 'done');
  assert.equal(textOf(empty), 'No matching items in your Feed.');
  assert.deepEqual(empty.sources, []);
  assert.deepEqual(providerPrompts, []);
  assert.equal(app.internet.requests.length, before);

  await app.call('choices/private', { id: bodyMatch, private: true });
  assert.equal((await app.view(conversation)).isGone, true);
  const { modules } = await app.call('choices/modules');
  await app.call('choices/modules', { modules: modules.map((module) => module.id === 'feeds' ? { ...module, on: false } : module) });
  const { turn: disabled } = await app.ask(QUESTION);
  assert.equal(textOf(disabled), 'No matching items in your Feed.');
  assert.deepEqual(disabled.sources, []);
  const { turn: normal } = await app.ask('Summarise what I have open.');
  assert.equal(textOf(normal), 'Normal Ask answer.');
  assert.deepEqual(providerPrompts, ['Summarise what I have open.']);
});

test('Feed search reports when its result limit leaves more matches', async () => {
  const items = new Map(Array.from({ length: 31 }, (_, index) => {
    const id = String(index);
    return [id, { id, kind: 'reading', title: `iPhone Duo report ${index}`, publishedAt: 1000 }];
  }));
  const ctx = { listView: async () => [...items.values()], store: { choices: { modules: () => [] } }, now: () => 1000 };
  const { ids, hasMore } = await findFeed(ctx, { getItem: (id) => items.get(id) }, 'iPhone Duo', {});
  assert.equal(hasMore, true);
  assert.equal(ids.length, 30);
  assert.equal(new Set(ids).size, 30);
});

test('Brief quick Ask and the Ask panel return working local item links', { skip: NO_BROWSER }, async (t) => {
  const { app, open } = await openPage(t, {
    articles: articles.slice(0, 1), letters: [], withOffice: false,
    script: () => { throw new Error('This lookup must never reach the provider'); },
  });
  const page = await open('/brief', '');
  const id = await app.idOf(TITLE);
  await page.tell(QUESTION);
  await page.done();
  assert.match(await page.bar(), /1 match in your Feed/);
  await page.click('.agent-bar [data-do="read"]');
  await page.until((item) => document.querySelector('.ask-text .ask-item')?.dataset.id === item, id);
  await page.click('#ask-input');
  await page.type('Search my Feed for iPhone Duo');
  await page.press('Enter');
  await page.until((item) => document.querySelectorAll('.ask-text .ask-item').length === 2 &&
    [...document.querySelectorAll('.ask-text .ask-item')].at(-1).dataset.id === item, id);
  await page.click('.ask-turn:last-of-type .ask-text .ask-item');
  await page.until((title) => document.querySelector('.detail-title')?.textContent.includes(title), TITLE);
  assert.deepEqual(app.seen, []);
});

test('notes-only search ignores publisher words and private annotations', async t => {
  let found;
  const app = await startAsk(t, {articles,withOffice:false,async script({use}) {
    found = await use('search_items',{words:'iPhone Duo',notesOnly:true});
    return 'Done.';
  }});
  const id = await app.idOf('iPhone battery tips');
  const hidden = await app.idOf('iPhone Duo confidential');
  await app.call('items/state',{changes:[{id,userNote:'[10:00] Compare iPhone Duo screens.'},{id:hidden,userNote:'Private iPhone Duo review.'}]});
  await app.call('choices/private',{id:hidden,private:true});
  await app.ask('What did I write about the Duo?');
  assert.match(found,/iPhone battery tips/);
  assert.doesNotMatch(found,/first look|foldable prototype|confidential/);
});

test('Saved topic summary opens an editable question without sending note contents', {skip:NO_BROWSER}, async t => {
  const app = await startAsk(t,{articles,withOffice:false});
  const id = await app.idOf(TITLE);
  await app.call('items/state',{changes:[{id,userNote:'Compare battery life on the train.'}]});
  const browser = await (await import('./browser.mjs')).openBrowser();
  t.after(()=>browser.close());
  const tab = await browser.page(app.origin+'/library/notes',{before:`sessionStorage.setItem('counterphase.web.server.token.v1','${app.token}')`});
  await tab.until(() => document.querySelector('#search-input'));
  await tab.click('#search-input');
  await tab.type('battery');
  await tab.click('[data-action=ask-note-topic]');
  await tab.until(()=>document.querySelector('#ask-input')?.value.includes('battery'));
  assert.doesNotMatch(await tab.run(()=>document.querySelector('#ask-input').value),/train/);
  assert.equal(app.seen.length,0);
  assert.deepEqual(tab.problems,[]);
});

test('a described item asks for a choice before consulting the model', async (t) => {
  const app = await startAsk(t, { articles, withOffice: false });
  const visible = await app.idOf(TITLE);
  const privateItem = await app.idOf('iPhone Duo confidential');
  const unrelated = await app.idOf('iPhone battery tips');
  await app.call('choices/private', { id: privateItem, private: true });
  const question = 'Summarise the article about iPhone Duo';
  const { conversation, turn } = await app.ask(question, { screen: { open: unrelated } });
  const [card] = turn.cards;
  assert.equal(card?.kind, 'choice', JSON.stringify(turn));
  assert.deepEqual(card.items.map(({ id }) => id), [visible, await app.idOf('The foldable prototype')]);
  assert.deepEqual(app.seen, []);
  await assert.rejects(app.call('ask/card', { conversation, card: card.id, accept: true, choice: unrelated }));
  await app.call('ask/card', { conversation, card: card.id, accept: true, choice: visible });
  const resumed = await app.ask('Use the attached item for my previous request.', { conversation });
  assert.equal(resumed.turn.state, 'done');
  assert.match(app.seen.join(' '), /iPhone Duo first look/);
  assert.doesNotMatch(app.seen.join(' '), /confidential|battery tips/);
});
