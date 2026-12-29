/**
 * Sign-in codes and sign-in links on the page: the server takes them out of whatever the page says, and the page itself
 * leaves out the places that show them. All mail is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCleaner } from '../server/modules/page/clean.mjs';
import { openPage } from './agent-page-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';
import { connect } from './mcp-transport-helpers.mjs';
import { FEEDS, letter, openKeep, T0 } from './server-keep-helpers.mjs';

const CODE = '583917';
const ALONE = '640275';
const TOKEN = 'tokz4mqp';
const PLAIN = 'kw5rrd';
const LINK = `https://site.example/magic?token=${TOKEN}`;
const OTHER = `https://site.example/x/${PLAIN}`;

test('no text of the page reaches an agent with a sign-in code or link in it', async (t) => {
  const app = await openKeep(t);
  await app.store.choose([['account', `mail:${'a'.repeat(12)}`, { ai: 'agent' }]]);
  await app.mail([
    // Told only by its subject: the number alone says nothing.
    letter('alone', T0, { title: 'Your sign-in code', body: `Enter this code to sign in.\n\n${ALONE}` }),
    letter('plain', T0, { title: 'Hello from Example', body: `Click this link to sign in: ${OTHER}` }),
  ]);
  const idOf = (title) => app.doors.person.listItems(FEEDS).find((item) => item.title === title).id;
  const [alone, plain] = [idOf('Your sign-in code'), idOf('Hello from Example')];
  const cleaner = createCleaner({ store: app.store, doors: app.doors });

  const says = `Your verification code is ${CODE}. Open ${LINK}`;
  const page = cleaner.page({
    place: says,
    // The bare number stands before the mail that it is from.
    things: [
      { ref: 'e1', role: 'button', name: `Copy ${ALONE}` },
      { ref: 'e2', role: 'field', name: says, value: says, options: [says] },
      { ref: 'e3', role: 'item', name: `Open ${OTHER}`, item: plain },
      { ref: 'e4', role: 'item', name: ALONE, item: alone },
    ],
    row: alone,
    cursor: { ref: 'e2', at: 3, selected: says },
    selected: { item: alone, text: `${says} ${ALONE}` },
  });
  const parts = [
    cleaner.part({ text: `<p>${says}</p> <b>${ALONE}</b>`, item: alone }),
    cleaner.part({ text: `<a href="${OTHER}">Open</a>`, item: plain }),
    cleaner.part({ text: says }),
    cleaner.scrub(says),
  ];
  const open = cleaner.page({ place: 'Mail', open: plain, things: [{ ref: 'e1', role: 'button', name: OTHER }] });
  const answer = JSON.stringify([page, parts, open]);
  for (const secret of [CODE, ALONE, TOKEN, PLAIN]) assert.ok(!answer.includes(secret), `${secret}: ${answer}`);
  assert.equal(page.things.length, 4);
  assert.match(page.things[1].name, /verification code is \[code\]/);
  assert.equal(parts[1], '<a href="[link]">Open</a>');
});

test('the page leaves out the places that show a code, also in the open mail', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const letters = [
    { from: 'Example <no-reply@site.example>', subject: 'Your sign-in code', ago: 0.02, text: `Enter this code to sign in.\n\n${ALONE}` },
    { from: 'Tomas Wrenfield <tomas@wrenfield.example>', subject: 'Kitchen plans', ago: 2, text: 'Hello.' },
  ];
  const { app, open } = await openPage(t, { letters, script: async () => '' });
  const agent = connect(t, app.dataDir);
  const page = await open('/mail', 'Your sign-in code');
  await page.until((code) => document.querySelector('.mail-codes')?.textContent.includes(code) && document.querySelector('.detail-col .detail-body')?.textContent.includes(code), ALONE);
  // The first call is how the agent comes to be known. Then the person lets it use the page.
  assert.equal((await agent.call('look_at_screen')).isError, true);
  const [{ id }] = (await app.call('items')).modules.agents.list;
  await app.call('agents/page', { id, usesPage: true });

  const { text: seen, isError } = await agent.call('look_at_screen');
  assert.equal(isError, false, seen);
  assert.match(seen, /Place: Mail/);
  assert.ok(!seen.includes(ALONE), seen);
  // Every ref, in every form: also the rows and the open mail around the code.
  const refs = [...seen.matchAll(/- (e\d+) /g)].map(([, ref]) => ref);
  assert.ok(refs.length > 3, seen);
  for (const ref of refs) {
    for (const as of ['text', 'html']) await agent.call('look_at_screen', { ref, as });
  }
  // What the page itself sent, before the server took anything out.
  const said = await page.said();
  assert.ok(said.includes('Kitchen plans'), 'the page did answer');
  assert.ok(!said.includes(ALONE), said.slice(Math.max(0, said.indexOf(ALONE) - 200), said.indexOf(ALONE) + 100));
  assert.ok(!said.includes(ALONE.split('').join(' ')), 'nor digit by digit, as its button reads it out');
  assert.deepEqual(page.problems, []);
});
