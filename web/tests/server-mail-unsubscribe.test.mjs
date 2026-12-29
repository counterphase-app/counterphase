/** Leaving a newsletter: only by the standard header, only when the person asks, and only one request. */
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';

import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { message, PASSWORD, startImap, startModule, tempDir, until, USER } from './server-mail-helpers.mjs';

const ONE_CLICK = { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
const LETTERS = {
  Good: { 'List-Unsubscribe': '<mailto:off@slow.example>, <https://slow.example/off?id=1>', ...ONE_CLICK },
  'Only a link': { 'List-Unsubscribe': '<https://slow.example/off?id=2>' },
  'Only mail': { 'List-Unsubscribe': '<mailto:off@slow.example>', ...ONE_CLICK },
  'Not safe': { 'List-Unsubscribe': '<http://slow.example/off?id=3>', ...ONE_CLICK },
  'In the text': {},
  Inside: { 'List-Unsubscribe': '<https://router.example/off>', ...ONE_CLICK },
};

async function open(t) {
  const asked = [];
  let answer = { status: 200 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk)).on('end', () => {
      asked.push({ method: req.method, url: req.url, body, type: req.headers['content-type'], cookie: req.headers.cookie, referer: req.headers.referer });
      if (answer.breaks) return void req.socket.destroy();
      setTimeout(() => res.writeHead(answer.status, answer.headers).end('<form action="/really">Sure?</form>'), answer.waits || 0);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  // The checks of every address run as always. Only the way to a public host leads to the server here.
  const resolver = (host, _options, done) => done(null, [{ address: host === 'router.example' ? '192.168.1.1' : '93.184.216.34', family: 4 }]);
  const transport = async (url, options) => {
    await new Promise((resolve, reject) => options.lookup(url.hostname, { all: true }, (err) => (err ? reject(err) : resolve(undefined))));
    return requestOnce(new URL(`http://127.0.0.1:${port}${url.pathname}${url.search}`), { ...options, lookup: undefined, isAllowedAddress: () => true });
  };
  const box = await startImap(t, {
    messages: Object.entries(LETTERS).map(([title, headers], n) => ({ uid: n + 1, raw: message({ From: `The ${title} Letter <post@${n}.example>`, Subject: title, 'Message-ID': `<${n}@slow.example>`, ...headers }, 'To unsubscribe click https://slow.example/trap') })),
  });
  const app = await startModule(t, { dataDir: await tempDir(t), fetchFn: (url, options) => safeFetch(url, { ...options, resolver, transport }) });
  await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label: 'Home' });
  await until(() => app.store.mail.all().length === Object.keys(LETTERS).length, 'the mail');
  const idOf = (title) => app.store.mail.all().find((row) => row.title === title).id;
  return { app, box, asked, idOf, answerWith: (next) => (answer = next), detail: (title) => app.call(`message?id=${idOf(title)}`), leave: (title) => app.call('unsubscribe', { id: idOf(title) }) };
}

test('only a mail with the standard header can be used, and reading it sends nothing', async (t) => {
  const { asked, detail, leave } = await open(t);
  assert.deepEqual((await detail('Good')).unsubscribe, { at: 'slow.example' });
  for (const title of ['Only a link', 'Only mail', 'Not safe', 'In the text']) {
    assert.equal((await detail(title)).unsubscribe, undefined, title);
    await assert.rejects(async () => leave(title), { code: 'conflict' }, title);
  }
  assert.deepEqual(asked, []);
});

test('one request with the fixed words, once for a double click, and it is in the log', async (t) => {
  const { app, box, asked, answerWith, detail, leave } = await open(t);
  answerWith({ status: 202, waits: 50 });
  const before = box.commands.length;
  assert.deepEqual(await Promise.all([leave('Good'), leave('Good')]), [{ state: 'done', at: 'slow.example' }, { state: 'done', at: 'slow.example' }]);
  assert.deepEqual(asked, [{ method: 'POST', url: '/off?id=1', body: 'List-Unsubscribe=One-Click', type: 'application/x-www-form-urlencoded', cookie: undefined, referer: undefined }]);
  assert.equal((await detail('Good')).unsubscribe.leftAt, app.clock.at);
  const { changes: [change] } = await app.call('changes');
  assert.deepEqual([change.label, change.state, change.canUndo], ['Unsubscribed from The Good Letter', 'done', undefined]);
  await assert.rejects(app.call('undo', { n: change.n }), { code: 'conflict' });
  assert.ok(!box.commands.slice(before).some((command) => /STORE|MOVE|COPY|APPEND/.test(command)), 'the mailbox does not change');
});

test('a redirect, a refusal and a broken connection are said, and nothing else is tried', async (t) => {
  const { app, asked, answerWith, detail, leave } = await open(t);
  for (const [answer, words] of [[{ status: 302, headers: { location: 'https://slow.example/confirm' } }, /did not accept/], [{ status: 500 }, /did not accept/], [{ breaks: true }, /did not answer, so you may still get/]]) {
    answerWith(answer);
    await assert.rejects(leave('Good'), { message: words });
  }
  assert.deepEqual(asked.map(({ method, url }) => `${method} ${url}`), Array(3).fill('POST /off?id=1'));
  assert.equal((await detail('Good')).unsubscribe.leftAt, undefined);
  const { changes } = await app.call('changes');
  assert.deepEqual(changes.map(({ label, state }) => [label, state]), Array(3).fill(['Not unsubscribed from The Good Letter', 'refused']));
  assert.equal(app.status().changes.refused, undefined, 'it was said at once, so not again');
});

test('an address inside the network gets nothing', async (t) => {
  const { asked, leave } = await open(t);
  await assert.rejects(leave('Inside'), { message: 'router.example is not a public address, so nothing was sent.' });
  assert.deepEqual(asked, []);
});

test('private mail has no such button, and the server refuses it too', async (t) => {
  const { app, asked, idOf, leave } = await open(t);
  const { accounts: [{ id }] } = await app.call('accounts');
  await app.choose('account', { account: id, ai: 'agent' });
  await app.choose('private', { id: idOf('Good'), private: true });
  await assert.rejects(async () => leave('Good'), { code: 'conflict' });
  assert.deepEqual(asked, []);
});
