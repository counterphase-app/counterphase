import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import tls from 'node:tls';

import { run as runMailCommand } from '../server/commands/mail.mjs';
import { createCredentialStore } from '../server/credentials.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { openMailbox } from '../server/modules/mail/imap.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { readMailForm } from '../server/modules/mail/mail-account.mjs';
import { startServer } from '../server/run-server.mjs';
import { createServerAdapter } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';
import { renderAccounts, renderMailForm, renderMailHelp } from '../src/ui/mailSettings.js';
import { renderAppHtml } from '../src/ui/render.js';
import { approveAgent, registerKeeper, testAgent } from './approved-agent.mjs';
import { fakeCredentials, message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const mail = (uid, extra = {}) => ({ uid, raw: message({ From: 'Bo <bo@example.org>', Subject: `Letter ${uid}` }, `Text ${uid}.`), ...extra });
const form = (port, extra = {}) => ({ type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port, password: PASSWORD, label: 'Home', ...extra });
const signIn = (port) => ({ host: '127.0.0.1', port, user: USER, password: PASSWORD });
async function openInbox(...options) {
  const box = await openMailbox(...options);
  await box.open('INBOX').catch(async (err) => {
    await box.close();
    throw err;
  });
  return box;
}
/** Everything that reading may ever say to a mail server. */
const READ_ONLY = /^(CAPABILITY|AUTHENTICATE PLAIN|LOGIN|LIST "" "\*"|EXAMINE (INBOX|"[^"]+")|UID SEARCH SINCE \S+(?: BEFORE \S+)? UNDELETED|UID SEARCH BEFORE \S+ UNDELETED(?: OR UNSEEN OR FLAGGED ANSWERED)?|UID FETCH [\d,:]+ \(UID (FLAGS|FLAGS INTERNALDATE RFC822\.SIZE BODYSTRUCTURE BODY\.PEEK\[\]<0\.\d+>)\)|LOGOUT)$/;
const isText = (command) => command.includes('BODY.PEEK[]');

async function allFiles(dir) {
  // A learning write can rename its temporary file between enumeration and reading.
  for (let remaining = 5; ; remaining -= 1) {
    try {
      const names = await fs.readdir(dir, { recursive: true, withFileTypes: true });
      const files = names.filter((entry) => entry.isFile());
      const contents = await Promise.all(files.map((entry) => fs.readFile(path.join(entry.parentPath, entry.name), 'utf8')));
      return contents.join('\n');
    } catch (error) {
      if (error.code !== 'ENOENT' || remaining === 0) throw error;
    }
  }
}

test('a mail account is checked, read without changes, and only new messages are fetched later', async (t) => {
  const imap = await startImap(t, { messages: [mail(1), mail(2)] });
  const dataDir = await tempDir(t);
  const app = await startModule(t, { dataDir });
  const { accounts } = await app.call('accounts', form(imap.port));
  assert.deepEqual([accounts.length, accounts[0].label, accounts[0].state, accounts[0].items], [1, 'Home', 'ok', 2]);
  const first = app.items().find((item) => item.title === 'Letter 1');
  assert.deepEqual([first.kind, first.sourceLabel, first.author, first.gist, first.publishedAt], ['mail', 'Home', 'Bo <bo@example.org>', 'Text 1.', Date.UTC(2026, 11, 13, 9)]);

  const contentRevision = app.status().contentRevision;
  const checkedAt = app.status().list[0].checkedAt;
  app.clock.at += 6 * 60_000;
  await until(() => app.status().list[0].checkedAt > checkedAt, 'an unchanged mailbox was checked');
  assert.equal(app.status().contentRevision, contentRevision, 'checking again changed only mailbox health');

  imap.messages.push(mail(3));
  imap.messages.shift();
  app.clock.at += 6 * 60_000;
  await until(() => app.items().some((item) => item.title === 'Letter 3'), 'the new message');
  assert.deepEqual(app.items().map((item) => item.title).sort(), ['Letter 2', 'Letter 3']);
  assert.notEqual(app.status().contentRevision, contentRevision, 'arriving and disappearing mail changes the content revision');
  assert.ok(imap.commands.filter(isText)[1].startsWith('UID FETCH 3 '));
  assert.ok(imap.commands.every((command) => READ_ONLY.test(command)), imap.commands.join('\n'));

  // A restart reads the list again, not the messages. Done stays done.
  await app.store.applyChanges({ changes: [{ id: app.items().find((item) => item.title === 'Letter 2').id, status: 'done' }] });
  await app.stop();
  const fetches = () => imap.commands.filter(isText).length;
  const before = fetches();
  const again = await startModule(t, { dataDir, credentials: app.credentials, clock: app.clock });
  await until(async () => (await again.call('accounts')).accounts[0].state === 'ok', 'the first check');
  assert.equal(fetches(), before);
  assert.equal(again.items().find((item) => item.title === 'Letter 2').status, 'done');

  // Only the time of the check is new while nothing changes.
  const revision = again.store.getRevision().split('-')[1];
  const seen = () => again.store.listSource(`mail:${accounts[0].id}`);
  const unchanged = seen();
  const connections = imap.connections;
  again.clock.at += 6 * 60_000;
  await until(() => imap.connections > connections && !imap.commands.at(-1).startsWith('UID'), 'another check');
  await until(async () => (await again.call('accounts')).accounts[0].state === 'ok');
  assert.deepEqual(seen(), unchanged);
  assert.equal(again.store.getFeedStatus(`mail:${accounts[0].id}`).lastSuccessAt, again.clock.at);
  assert.ok(Number(again.store.getRevision().split('-')[1]) - Number(revision) <= 2);
});

test('sign-in details stay in the credential store, and removing an account removes everything', async (t) => {
  const imap = await startImap(t, { messages: [mail(1), mail(2)] });
  // A four-digit password fragment can also occur in random account IDs or timestamps.
  const marker = 'imap-secret-7421';
  const password = PASSWORD.replace('7421', marker);
  imap.password = password;
  const dataDir = await tempDir(t);
  const app = await startModule(t, { dataDir });
  const answers = [JSON.stringify(await app.call('accounts', form(imap.port, { password })))];
  const { accounts: [account] } = await app.call('accounts');
  assert.equal(JSON.parse([...app.credentials.secrets.values()][0]).password, password);
  assert.match([...app.credentials.secrets.values()][0], /^[\x20-\x7e]+$/);
  await app.store.applyChanges({ changes: [{ id: app.items().find((item) => item.title === 'Letter 2').id, saved: true }] });

  imap.password = 'changed';
  await app.call('check', { id: account.id });
  await until(async () => (await app.call('accounts')).accounts[0].state === 'attention', 'the refused sign-in');
  answers.push(JSON.stringify(await app.call('accounts')), JSON.stringify(app.status()));
  const { settings: _settings, contentRevision, ...status } = app.status();
  assert.equal(typeof contentRevision, 'string');
  assert.deepEqual(status, { accounts: 1, changes: {}, writing: [], needAttention: 1, sorting: { waiting: 0, job: status.sorting.job }, list: [{
    source: `mail:${account.id}`, id: account.id, type: 'mail', label: 'Home', ai: 'none', aiAnswered: true, state: 'attention',
    checkedAt: status.list[0].checkedAt, message: status.list[0].message,
  }] });
  assert.equal(status.sorting.job.state, 'off');
  assert.equal(status.sorting.job.privateAccounts, 1);
  // The status line for one account says what went wrong in fixed words, and never carries the sign-in details.
  assert.equal(typeof status.list[0].checkedAt, 'number');
  assert.match(status.list[0].message, /refused the sign-in/);
  for (const secret of [password, USER]) assert.ok(!JSON.stringify(status).includes(secret), 'the status carries no sign-in details');
  await app.store.flush();
  for (const text of [...answers, await allFiles(dataDir)]) {
    for (const secret of [password, JSON.stringify(password).slice(1, -1), marker, USER, '127.0.0.1', 'was expected']) assert.ok(!text.includes(secret), secret);
  }
  // A refused sign-in is not repeated, however long it takes.
  const { connections } = imap;
  app.clock.at += 48 * 3_600_000;
  await app.call('check', {});
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(imap.connections, connections);

  imap.password = password;
  const replaced = await app.call('accounts', form(imap.port, { password, id: account.id, label: '' }));
  assert.deepEqual(replaced.accounts.map(({ id, label, state }) => [id, label, state]), [[account.id, 'Home', 'ok']]);
  assert.ok(app.items().some((item) => item.saved));

  assert.deepEqual((await app.call('remove', { id: account.id })).accounts, []);
  assert.deepEqual([app.items(), app.credentials.secrets.size], [[], 0]);
  await app.store.flush();
  // What they saved stays as its title alone, as the question before removal says (0a4af82f). Nothing else of the mail does.
  const own = app.store.listOwn();
  assert.deepEqual(own.map(({ id: _id, removedAt: _removedAt, publishedAt: _publishedAt, ...one }) => one), [{ title: 'Letter 2', kind: 'mail', saved: true }]);
  assert.doesNotMatch(await allFiles(dataDir), /Letter 1|Text 1|Text 2|bo@example/);
  // And once they let that one go too, no byte of either mail is left in any file.
  assert.equal(app.store.changeOwn(own[0].id, { saved: false }), true);
  await app.store.flush();
  // A delete that they asked for empties the log itself, where secure_delete overwrites it. No checkpoint here.
  assert.doesNotMatch(await allFiles(dataDir), /Letter|Text 1|bo@example/);
  await assert.rejects(app.call('remove', { id: account.id }), { code: 'not_found' });
});

test('an account is refused with a clear reason and nothing is kept', async (t) => {
  const imap = await startImap(t);
  const dataDir = await tempDir(t);
  const app = await startModule(t, { dataDir });
  const refused = async (body, code, pattern) => assert.rejects(app.call('accounts', body), (err) => {
    assert.equal(err.code, code, err.message);
    assert.match(err.message, pattern);
    assert.ok(err.message.length <= 200 && !err.message.includes(PASSWORD) && !err.message.includes('wrong one'));
    return true;
  });
  await refused(form(imap.port, { password: 'wrong one' }), 'invalid_request', /refused the sign-in/);
  await refused(form(1), 'unavailable', /could not be reached/);
  await refused(form(imap.port, { address: 'nobody' }), 'invalid_request', /full email address/);
  await refused({ type: 'mail', ai: 'none', address: 'a@outlook.com', password: 'x' }, 'invalid_request', /Microsoft is not available yet/);
  await refused({ type: 'mail', ai: 'none', address: 'a@unknown.example', password: 'x' }, 'invalid_request', /Enter the IMAP server/);
  await refused(form(imap.port, { host: 'imap.example.org/x' }), 'invalid_request', /only the name/);
  await refused(form(imap.port, { password: 'a\r\nc9 LOGOUT' }), 'invalid_request', /cannot be used/);
  await refused(form(imap.port, { password: '' }), 'invalid_request', /app password/);
  await refused(form(99_999), 'invalid_request', /port/);
  await refused({ type: 'constructor' }, 'invalid_request', /Choose/);
  assert.deepEqual([(await app.call('accounts')).accounts, app.credentials.secrets.size, app.items()], [[], 0, []]);

  const without = await startModule(t, { dataDir: await tempDir(t), credentials: fakeCredentials({ available: false }) });
  const { connections } = imap;
  await assert.rejects(without.call('accounts', form(imap.port)), { code: 'unavailable' });
  assert.equal(imap.connections, connections);
  assert.equal((await without.call('accounts')).canAdd, false);
});

test('“Check now” during a check looks once more when it ends, so new mail is not left waiting', async (t) => {
  const imap = await startImap(t, { messages: [mail(1)] });
  const app = await startModule(t, { dataDir: await tempDir(t) });
  const { accounts: [account] } = await app.call('accounts', form(imap.port));
  // The next check is held after it has read the Inbox.
  let release;
  imap.answer = (command, socket, tag) => {
    if (command !== 'LOGOUT' || release) return null;
    release = () => socket.write(`${tag} OK bye\r\n`);
    return true;
  };
  await app.call('check', { id: account.id });
  await until(() => release, 'the check reaching its end');
  imap.messages.push(mail(2));
  await app.call('check', { id: account.id });
  await app.call('check', { id: account.id });
  const { connections } = imap;
  release();
  await until(() => app.items().some((item) => item.title === 'Letter 2'), 'the new mail');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(imap.connections, connections + 1, 'once, however often it was asked');
});

test('a server that does not answer is tried three times quietly, then said, and cleared by itself when it answers', async (t) => {
  const imap = await startImap(t, { messages: [mail(1)] });
  const app = await startModule(t, { dataDir: await tempDir(t) });
  await app.call('accounts', form(imap.port));
  const account = async () => (await app.call('accounts')).accounts[0];
  imap.answer = (command, socket) => (command === 'EXAMINE INBOX' ? (socket.destroy(), true) : null);
  const step = async (ms) => {
    app.clock.at += ms;
    await new Promise((resolve) => setTimeout(resolve, 30));
    await until(async () => (await account()).state !== 'checking');
  };
  const before = imap.connections;
  await app.call('check', { id: (await account()).id });
  await step(0);
  assert.deepEqual([imap.connections - before, (await account()).state, (await account()).message], [1, 'ok', '']);
  await step(5_000);
  assert.deepEqual([imap.connections - before, (await account()).state], [2, 'ok']);
  await step(19_000);
  assert.equal(imap.connections - before, 2, 'the third try waits 20 seconds');
  await step(1_000);
  assert.deepEqual([imap.connections - before, (await account()).state, (await account()).message], [3, 'waiting', 'The connection to the mail server was lost.']);
  await step(110_000);
  assert.equal(imap.connections - before, 3, 'then every two minutes');
  imap.answer = null;
  await step(10_000);
  assert.deepEqual([(await account()).state, (await account()).message, app.items().length], ['ok', '', 1]);
});

test('a refused password is said at once and not tried again', async (t) => {
  const imap = await startImap(t, { messages: [mail(1)] });
  const app = await startModule(t, { dataDir: await tempDir(t) });
  await app.call('accounts', form(imap.port));
  const [{ id }] = (await app.call('accounts')).accounts;
  imap.password = 'changed';
  const before = imap.connections;
  await app.call('check', { id });
  await until(async () => (await app.call('accounts')).accounts[0].state === 'attention', 'the card');
  app.clock.at += 60 * 60_000;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(imap.connections - before, 1);
});

test('signing in works in three ways, and a password is never sent without encryption', async (t) => {
  for (const capabilities of ['IMAP4rev1 SASL-IR AUTH=PLAIN', 'IMAP4rev1 AUTH=PLAIN']) {
    const imap = await startImap(t, { capabilities });
    await (await openInbox(signIn(imap.port), { plainLoopback: true })).close();
  }
  const plain = await startImap(t, { capabilities: 'IMAP4rev1' });
  await assert.rejects(openInbox(signIn(plain.port), { plainLoopback: true }), { kind: 'attention' });
  plain.password = 'a "quoted\\" one';
  await (await openInbox({ ...signIn(plain.port), password: plain.password }, { plainLoopback: true })).close();
  const closed = await startImap(t, { capabilities: 'IMAP4rev1 LOGINDISABLED' });
  await assert.rejects(openInbox(signIn(closed.port), { plainLoopback: true }), { kind: 'attention' });

  // The normal client speaks only TLS, also to this computer, and the test option works nowhere else.
  const before = plain.commands.length;
  await assert.rejects(openInbox(signIn(plain.port)), { kind: 'attention' });
  await assert.rejects(openInbox({ ...signIn(plain.port), host: 'imap.example.org' }, { plainLoopback: true }), { kind: 'attention' });
  assert.equal(plain.commands.length, before);
});

test('TLS needs a valid certificate for the server name', { skip: !hasOpenssl() && 'needs openssl' }, async (t) => {
  const dir = await tempDir(t);
  const make = (name) => {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name}`, '-keyout', `${dir}/${name}.key`, '-out', `${dir}/${name}.pem`], { stdio: 'ignore' });
    return Promise.all([fs.readFile(`${dir}/${name}.key`, 'utf8'), fs.readFile(`${dir}/${name}.pem`, 'utf8')]);
  };
  for (const [name, trusted, works] of [['localhost', true, true], ['localhost', false, false], ['other.example', true, false]]) {
    const [key, cert] = await make(name);
    const imap = await startImap(t, { messages: [mail(5)], createServer: (handler) => tls.createServer({ key, cert }, handler) });
    const opening = openInbox({ ...signIn(imap.port), host: 'localhost' }, trusted ? { ca: cert } : {});
    if (works) {
      const inbox = await opening;
      assert.deepEqual(await inbox.listSince(T0), [5]);
      await inbox.close();
    } else {
      await assert.rejects(opening, (err) => err.kind === 'attention' && /certificate/.test(err.message));
      assert.deepEqual(imap.commands, []);
    }
  }
});

function hasOpenssl() {
  try {
    return Boolean(execFileSync('openssl', ['version']));
  } catch {
    return false;
  }
}

test('a hostile or broken mail server cannot hang, flood or confuse the client', async (t) => {
  const attempt = async (answer, options = {}) => {
    const imap = await startImap(t, { messages: [mail(1)], answer });
    const inbox = await openInbox(signIn(imap.port), { plainLoopback: true, idleMs: 150, ...options });
    const seen = [];
    try {
      const uids = await inbox.listSince(T0);
      await inbox.fetch(uids, (entry) => seen.push(entry.uid));
      return { uids, seen };
    } finally {
      await inbox.close();
    }
  };
  const on = (name, act) => (command, socket, tag) => (command.startsWith(name) ? act(socket, tag) : null);
  const fails = (answer) => assert.rejects(attempt(answer), (err) => err.name === 'AccountError' && !/evil/.test(err.message));
  await fails(on('UID SEARCH', () => true)); // silence
  await fails(on('UID SEARCH', (socket) => (socket.write('* SEARCH 1 {99999999999}\r\n'), true)));
  await fails(on('UID FETCH', (socket) => (socket.write('* 1 FETCH (UID 1 BODY[]<0> {999999999}\r\n'), true)));
  await fails(on('UID FETCH', (socket) => (socket.write('* 1 FETCH (UID 1 BODY[]<0> {50}\r\nshort'), socket.end(), true)));
  await fails(on('UID FETCH', () => [`* 1 FETCH (UID 1 X ${'('.repeat(5000)}\r\n`]));
  await fails(on('UID FETCH', (socket) => (socket.write('evil nonsense\r\n'), true)));
  await fails(on('UID FETCH', (socket, tag) => (socket.write(`${tag} NO evil\r\n`), true)));
  await fails(on('EXAMINE', () => ['* 3 EXISTS\r\n']));
  await fails(on('UID SEARCH', (socket) => {
    const send = () => socket.writable && socket.write('x'.repeat(65_536), send);
    send();
    return true;
  }));
  // Messages nobody asked for, a message twice, and numbers that are not numbers.
  const odd = await attempt((command) => {
    if (command.startsWith('UID SEARCH')) return ['* SEARCH 1 0 -4 1 abc 99999999999 7\r\n'];
    if (command.startsWith('UID FETCH')) return ['* 1 FETCH (UID 8 BODY[]<0> "not asked")\r\n', '* 1 FETCH (FLAGS (\\Seen (a b)) BODY[]<0> "hello" UID 1)\r\n* 2 FETCH (UID 1 BODY[] "again")\r\n* 3 FETCH (UID 7 BODY[]<0> NIL)\r\n* 4 EXPUNGE\r\n'];
    return null;
  });
  assert.deepEqual(odd, { uids: [7, 1], seen: [1] });
});

test('hostile text in a message stays text, and large messages are cut', async (t) => {
  const seenLimit = 256 * 1024;
  const huge = message({ From: 'x@example.org', Subject: '<img src=x onerror=alert(1)>' }, `Start. ${'a'.repeat(seenLimit)}`);
  const imap = await startImap(t, { messages: [{ uid: 4, raw: huge, at: 'nonsense' }, mail(9, { at: '31-Dec-2030 10:00:00 +0000' })] });
  const app = await startModule(t, { dataDir: await tempDir(t) });
  await app.call('accounts', form(imap.port));
  const big = app.items().find((item) => item.title.startsWith('<img'));
  assert.ok(big.body.length < 21_000 && /The rest of this message is in your mail program\.$/.test(big.body));
  assert.equal(big.publishedAt, T0);
  assert.equal(app.items().find((item) => item.title === 'Letter 9').publishedAt, T0, 'a time in the future is not believed');
});

test('agents see mail only after the person switches it on, and other agent settings stay', async (t) => {
  const imap = await startImap(t, { messages: [mail(1)] });
  const dataDir = await tempDir(t);
  const running = await startServer({ dataDir, port: 0, refreshInBackground: false, modules: [registerKeeper, choices, createMailModule({ credentials: fakeCredentials(), imapOptions: { plainLoopback: true } })] });
  t.after(() => running.close());
  const key = await approveAgent(dataDir);
  await fs.writeFile(path.join(dataDir, 'modules', 'mcp.json'), JSON.stringify({ other: 1 }));

  // The terminal command talks to the running server. The password goes nowhere else.
  const printed = [];
  const answers = ['', '', '2', USER, '127.0.0.1'];
  const env = {};
  const terminal = { isWindow: true, print: (line) => printed.push(line), ask: async () => answers.shift(), askHidden: async () => `\u001b[200~${PASSWORD}\u001b[201~` };
  await assert.rejects(runMailCommand({ argv: [], dataDir, script: 'x', terminal, env }), { code: 'refused' }, 'port 993 has no server here');
  assert.match(printed.join('\n'), /Share this account with your agent\?\n {2}1\) Share with your agent[\s\S]*\n {2}2\) Keep private/);
  for (const agent of [{ env: { CLAUDECODE: '1' } }, { env, terminal: { ...terminal, isWindow: false } }]) await assert.rejects(runMailCommand({ argv: [], dataDir, script: 'x', terminal, ...agent }), { code: 'needs_terminal' });
  assert.doesNotMatch(printed.join('\n'), /7421/);
  await assert.rejects(runMailCommand({ argv: ['secret-arg'], dataDir, script: 'x', terminal, env }), (err) => !err.message.includes('secret-arg'));
  await assert.rejects(runMailCommand({ argv: [], dataDir: await tempDir(t), script: 'x', terminal, env }), { code: 'not_running' });

  const { port, controlToken } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
  const origin = `http://127.0.0.1:${port}`;
  const { token } = await (await fetch(`${origin}/api/control/session`, { method: 'POST', headers: { 'X-Counterphase-Control': controlToken } })).json();
  const post = async (name, body, headers = { Origin: origin, 'X-Counterphase-Token': token, 'X-Counterphase-Agent': key }) => {
    const response = await fetch(`${origin}/api/mail/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  assert.equal((await post('accounts', form(imap.port), { Origin: origin })).status, 403);
  assert.equal((await post('accounts', form(imap.port), { Origin: 'http://evil.example', 'X-Counterphase-Token': token })).status, 403);
  assert.equal((await post('accounts', form(imap.port, { ai: 'agent' }))).status, 403, 'an agent connects nothing');

  const session = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': new URL(running.url).hash.slice('#cap='.length) } });
  const person = { Origin: origin, 'X-Counterphase-Token': (await session.json()).token };
  const { body: connected } = await post('accounts', form(imap.port), person);
  const answer = (ai, headers) => post('../choices/account', { account: connected.accounts[0].id, ai }, headers);
  const agent = createServerClient({ dataDir, startCommand: 'x', whoIsIt: testAgent });
  const first = await agent.readFeed();
  assert.deepEqual([first.items, first.checks], [[], []], 'nor does it learn that there is a mail account');
  assert.equal((await answer('agent')).status, 403, 'only the person says so');
  assert.equal((await answer('agent', person)).body.ai, 'agent');
  assert.deepEqual((await agent.readFeed()).items.map((item) => item.title), ['Letter 1']);
  assert.deepEqual((await agent.readFeed()).checks.map(({ title, state }) => [title, state]), [['Home', 'ok']]);
  assert.equal((await answer('none', person)).body.ai, 'none');
  assert.deepEqual((await agent.readFeed()).items, []);
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'mcp.json'), 'utf8')).other, 1);
});

test('account details travel to the credential tools on standard input only', async () => {
  const calls = [];
  let stored = null;
  const run = async (file, args, input = '', { capture } = {}) => {
    calls.push(args.join(' '));
    const hex = /-X ([0-9a-f]+)/.exec(input)?.[1];
    if (hex) stored = Buffer.from(hex, 'hex').toString();
    if (args[0] === 'store') stored = input;
    if (/^(delete-generic-password|clear)/.test(args[0])) stored = null;
    if (/^(find-generic-password|lookup|search)/.test(args[0]) && stored === null) return { code: file.includes('security') ? 44 : 1, hadOutput: false, output: '' };
    return { code: 0, hadOutput: true, ...(capture ? { output: `${stored}\n` } : {}) };
  };
  const value = JSON.stringify({ password: 'top secret 1' });
  // Any program that exists will do: `run` never starts it.
  const linuxEnv = { PATH: path.dirname(process.execPath), DBUS_SESSION_BUS_ADDRESS: 'x' };
  for (const options of [{ platform: 'darwin' }, { platform: 'linux', env: linuxEnv }]) {
    const store = createCredentialStore({ ...options, run });
    if (options.platform === 'linux' && !(await store.availability()).available) continue;
    assert.equal(await store.get('account-0123456789ab'), null);
    await store.set('account-0123456789ab', value);
    assert.equal(await store.get('account-0123456789ab'), value);
    await store.remove('account-0123456789ab');
    assert.equal(await store.get('account-0123456789ab'), null);
    await assert.rejects(store.set('account-0123456789ab', 'x'.repeat(1501)), { code: 'invalid_key' });
    await assert.rejects(store.set('account-0123456789ab', 'line\nbreak'), { code: 'invalid_key' });
    await assert.rejects(store.get('account-../x'), { code: 'invalid_provider' });
  }
  assert.doesNotMatch(calls.join('\n'), /top secret/);
  const locked = createCredentialStore({ platform: 'darwin', run: async () => ({ code: 36, hadOutput: false, output: '' }) });
  await assert.rejects(locked.get('account-0123456789ab'), { code: 'key_read_failed' });
  await assert.rejects(locked.remove('account-0123456789ab'), { code: 'key_remove_failed' });
});

test('Mail shows hostile text safely, exposes the real address, and offers setup on an empty profile', async (t) => {
  const item = {
    id: 'src-1', kind: 'mail', title: '<b>x</b>', gist: 'Short', body: '<script>alert(1)</script>\n\nTwo', author: 'Your Bank <x@evil.example>',
    sourceLabel: 'Home', avatarInitials: 'HO', avatarTone: 'teal', timestampLabel: 'Now', status: 'active', priority: 'normal',
    saved: false, pinned: false, read: false, sortOrder: 0, chips: [], extra: { attachments: 'a<i>.pdf (3 KB)\nb.zip (1.0 MB)' },
  };
  const adapterFor = (items, mail) => createServerAdapter({
    token: 't',
    fetchFn: async () => new Response(JSON.stringify({ format: 'counterphase-server-snapshot-1', revision: 'r', items, chosen: { sources: { mail: mail.accounts } }, modules: { mail: { list: [], ...mail } } })),
  });
  const options = { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null };
  const store = createStore(adapterFor([item], { accounts: 1, needAttention: 1 }), options);
  await store.init();
  assert.match(renderAppHtml(store.getState()), /Mail needs you to sign in again/);
  store.setSection('mail');
  const html = renderAppHtml(store.getState());
  assert.match(html, /data-section="mail"/);
  assert.match(html, /class="nm who">Your Bank</);
  assert.match(html, /<h[12][^>]*class="detail-title[^>]*>&lt;b&gt;x&lt;\/b&gt;<\/h[12]>/);
  assert.match(html, /Your Bank[\s\S]*x@evil\.example/);
  assert.match(html, /a&lt;i&gt;\.pdf \(3 KB\)/);
  assert.doesNotMatch(html, /<script>|<b>x|Sending is unavailable/);

  const empty = createStore(adapterFor([], { accounts: 0, needAttention: 0 }), options);
  await empty.init();
  empty.setSection('mail');
  assert.match(renderAppHtml(empty.getState()), /data-action="connect-mail"/);
  assert.match(renderAppHtml(empty.getState()), /Connect your mail/);

  const accounts = renderAccounts({ canAdd: true, accounts: [{ id: 'a', type: 'mail', label: '<u>', state: 'attention', message: 'Refused.', checkedAt: null, items: 0 }] });
  assert.match(accounts, /&lt;u&gt;[\s\S]*Refused\.[\s\S]*Enter details again/);
  assert.match(accounts, /checked \/> Mark as private/);
  assert.match(renderAccounts({ canAdd: true, accounts: [{ id: 'a', type: 'mail', label: 'A', state: 'new', ai: 'none', aiAnswered: true }] }), /data-account="a"[^>]*checked \/>/);
  assert.match(renderMailForm({}), /name="password" type="password"/);
});

test('a Gmail address is enough, and the spaces in Google’s password do not count', () => {
  const read = (body) => readMailForm(body).signIn;
  for (const address of ['a@gmail.com', 'A@GoogleMail.com']) {
    assert.deepEqual(read({ address, password: ' abcd\u00a0efgh ijkl mnop\n' }), { host: 'imap.gmail.com', port: 993, user: address.toLowerCase(), password: 'abcdefghijklmnop', address: address.toLowerCase() });
  }
  // Anything else is left as it is.
  assert.equal(read({ address: 'a@gmail.com', password: 'my own words' }).password, 'my own words');
  assert.equal(read({ address: 'a@icloud.com', password: 'abcd efgh ijkl mnop' }).password, 'abcd efgh ijkl mnop');
  assert.equal(read({ address: 'a@example.org', host: 'imap.gmail.com', password: 'abcd efgh ijkl mnop' }).password, 'abcdefghijklmnop');
});

test('the form says what to do at Gmail and iCloud, also in other capitals, and nothing at others', () => {
  assert.match(renderMailHelp('a@Gmail.com '), /myaccount\.google\.com\/apppasswords/);
  assert.match(renderMailHelp('a@icloud.com'), /account\.apple\.com/);
  for (const other of ['', 'a', 'a@', 'a@gmail.co', 'a@gmail.com.evil.example', 'a@constructor', 'a@example.org']) assert.equal(renderMailHelp(other), '', other);
});
