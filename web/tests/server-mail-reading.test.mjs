/** Several folders, conversations, files and pictures, against our own mail server. Invented mail only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { blocksToText, picturesOf, readHtml } from '../server/modules/mail/safe-html.mjs';
import { safeName } from '../server/modules/mail/reading.mjs';
import { imapTime } from './mail-server.mjs';
import { fakeCredentials, message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const DAY = 86_400_000;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const form = (port, extra = {}) => ({ type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port, password: PASSWORD, label: 'Home', ...extra });
const mail = (uid, subject, { at = T0 - uid * 60_000, headers = {}, body = `Text of ${subject}.`, flags } = {}) => ({
  uid, at: imapTime(at), flags, raw: message({ From: 'Bo <bo@example.org>', To: USER, Subject: subject, 'Message-ID': `<${subject.replace(/\W/g, '')}@example.org>`, ...headers }, body),
});
const isText = (command) => command.includes('BODY.PEEK[]');

async function connect(t, imap, options = {}) {
  const app = await startModule(t, { dataDir: await tempDir(t), ...options });
  const { accounts: [account] } = await app.call('accounts', form(imap.port));
  const source = `mail:${account.id}`;
  await settled(app);
  return { ...app, source };
}
const settled = (app) => until(async () => (await app.call('accounts')).accounts.every(({ state }) => state === 'ok') && !app.busy?.(), 'the mailbox');
const titles = ({ items }) => items.map(({ title }) => title);

test('the folders for sent, drafts and archived mail are read, others only when they are opened', async (t) => {
  const imap = await startImap(t, {
    messages: [mail(1, 'Question', { flags: ['\\Seen'] }), mail(2, 'Very old', { at: T0 - 200 * DAY, flags: ['\\Seen'] })],
    folders: {
      'Sent Messages': { mark: '\\Sent', messages: [mail(1, 'Re: Question', { at: T0 - 1000, headers: { To: 'Bo <bo@example.org>', 'In-Reply-To': '<Question@example.org>' } })] },
      Drafts: { messages: [mail(1, 'Half a letter')] }, Archive: { mark: '\\Archive', messages: [mail(1, 'Settled', { at: T0 - 60 * DAY, body: 'Long ago. '.repeat(100) })] },
      'Work/Boats': { messages: [mail(1, 'Sails')] }, Trash: { mark: '\\Trash', messages: [mail(1, 'Thrown away')] },
    },
  });
  const app = await connect(t, imap);
  await until(async () => titles(await app.call('list?box=archive')).length, 'the other folders');
  assert.deepEqual(titles(await app.call('list?box=inbox')), ['Question'], 'the earlier seen message has no priority flag');
  assert.deepEqual(titles(await app.call('list?box=drafts')), ['Half a letter']);
  const [sent] = (await app.call('list?box=sent')).items;
  assert.deepEqual([sent.title, sent.author, sent.mail.count], ['Re: Question', 'To Bo', 2]);
  assert.ok(app.items().every(({ title }) => title === 'Question'), 'only the inbox becomes items');
  assert.deepEqual([app.items()[0].read, app.items()[0].mail.count, app.items()[0].mail.isAnswered], [true, 2, true]);
  assert.equal(imap.commands.some((command) => /Trash|Boats/.test(command)), false);

  const [{ account, folders }] = (await app.call('folders')).accounts;
  assert.deepEqual(folders.map(({ name }) => name).sort().reverse(), ['Work / Boats', 'Trash']);
  const firstOpen = await app.call(`list?box=folder&account=${account}&folder=Work/Boats`);
  assert.equal(firstOpen.downloaded, false);
  await until(async () => (await app.call(`list?box=folder&account=${account}&folder=Work/Boats&refresh=0`)).downloaded, 'custom folder background sync');
  assert.deepEqual(titles(await app.call(`list?box=folder&account=${account}&folder=Work/Boats&refresh=0`)), ['Sails']);
  await assert.rejects(app.call(`list?box=folder&account=${account}&folder=Nowhere`), { code: 'not_found' });

  // Archived mail is here with its first lines. The rest comes from the provider, and is not kept.
  const [old] = (await app.call('list?box=archive')).items;
  const opened = await app.call(`message?id=${old.id}`);
  assert.ok(opened.hasRest && opened.text.length < 250);
  assert.ok((await app.call('rest', { id: old.id })).text.length > 900);
  assert.ok((await app.call(`message?id=${old.id}`)).hasRest);
});

test('a conversation is one row, and each message can be opened from it', async (t) => {
  const reply = (uid, id, of) => mail(uid, 'Re: Keys', { at: T0 - (10 - uid) * 60_000, headers: { 'Message-ID': `<${id}@x>`, References: of.map((one) => `<${one}@x>`).join(' ') }, body: `Answer ${id}.` });
  const imap = await startImap(t, { messages: [mail(1, 'Keys', { at: T0 - DAY, headers: { 'Message-ID': '<a@x>' } }), reply(2, 'b', ['a']), reply(3, 'c', ['a', 'b']), mail(4, 'Keys', { headers: { 'Message-ID': '<other@x>' } })] });
  const app = await connect(t, imap);
  await until(() => app.items().length === 4);
  const { items } = await app.call('list?box=inbox');
  assert.deepEqual(items.map(({ title, mail: { count } }) => [title, count]).sort(), [['Keys', 1], ['Re: Keys', 3]]);
  const newest = await app.call(`message?id=${items.find(({ title }) => title === 'Re: Keys').id}`);
  assert.deepEqual(newest.conversation.map(({ excerpt }) => excerpt), ['Text of Keys.', 'Answer b.', 'Answer c.']);
  assert.equal((await app.call(`message?id=${newest.conversation[1].id}`)).text, 'Answer b.');
  await assert.rejects(app.call('message?id=src-nothing'), { code: 'not_found' });
  await assert.rejects(app.call(`message?id=${newest.id}`, undefined, 'agent'), { code: 'not_allowed' });
});

test('a connection that breaks goes on where it stopped', async (t) => {
  const messages = Array.from({ length: 75 }, (_, index) => mail(index + 1, `Letter ${index + 1}`, { at: T0 - (75 - index) * 3_600_000 }));
  const imap = await startImap(t, { messages });
  let left = Infinity;
  imap.answer = (command, socket) => (isText(command) && (left -= 1) < 0 ? (socket.destroy(), true) : null);
  // Said at once here; the quiet retries before that have their own test in server-mail.test.mjs.
  const app = await startModule(t, { dataDir: await tempDir(t), imapOptions: { plainLoopback: true, quietRetryMs: [] } });
  left = 5;
  await app.call('accounts', form(imap.port));
  assert.equal(app.items().length, 30, 'the first answer is quick and has the newest');
  await until(async () => (await app.call('accounts')).accounts[0].state === 'waiting', 'the broken connection');
  const seen = () => imap.commands.filter(isText).flatMap((command) => command.split(' ')[2].split(',').map(Number));
  assert.equal((await app.call('list?box=inbox')).items.length, 50, 'what came is kept');
  const before = seen().length;
  left = Infinity;
  app.clock.at += 60 * 60_000;
  await until(() => app.items().length === 75, 'the rest');
  assert.deepEqual(seen().slice(before).sort((a, b) => a - b), Array.from({ length: 25 }, (_, index) => index + 1), 'only what was missing is fetched');
});

test('a mailbox that numbers its messages anew keeps every item as it was', async (t) => {
  const imap = await startImap(t, { messages: [mail(1, 'One'), mail(2, 'Two')] });
  const app = await connect(t, imap);
  await until(() => app.items().length === 2);
  const ids = app.items().map(({ id }) => id).sort();
  await app.store.choose([['mark', ids[0], {}]]);
  imap.uidValidity = 78;
  imap.messages = imap.messages.map((one) => ({ ...one, uid: one.uid + 10 }));
  app.clock.at += 10 * 60_000;
  await until(() => imap.commands.some((command) => /FETCH 1[12]/.test(command)));
  await settled(app);
  assert.deepEqual(app.items().map(({ id }) => id).sort(), ids);
  assert.equal(app.items().filter((item) => item.private?.by === 'item').length, 0, 'the account is the stricter reason');
  assert.ok(app.store.choices.get('mark', ids[0]));
});

test('two accounts stay apart, and each has the answer of its own', async (t) => {
  const [one, two] = [await startImap(t, { messages: [mail(1, 'Same')] }), await startImap(t, { messages: [mail(1, 'Same'), mail(2, 'Extra')] })];
  const app = await startModule(t, { dataDir: await tempDir(t) });
  await app.call('accounts', form(one.port));
  const { accounts } = await app.call('accounts', form(two.port, { label: 'Office', ai: 'agent' }));
  assert.deepEqual(accounts.map(({ ai, aiAnswered }) => [ai, aiAnswered]), [['none', true], ['agent', true]]);
  assert.deepEqual(app.status().list.map(({ label, ai }) => [label, ai]), [['Home', 'none'], ['Office', 'agent']]);
  assert.equal(app.items().length, 3);
  assert.equal((await app.call(`list?box=inbox&account=mail:${accounts[1].id}`)).items.length, 2);
  await app.call('remove', { id: accounts[1].id });
  assert.equal((await app.call('list?box=inbox')).items.length, 1);
});

test('files are looked at and saved with safe names, and only as what they are', async (t) => {
  const part = (headers, body) => `--b1\r\n${headers}\r\n\r\n${body}\r\n`;
  const file = (type, name, bytes) => part(`Content-Type: ${type}; name="${name}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${name}"`, bytes.toString('base64'));
  const body = `${part('Content-Type: text/plain', 'See here.')}${file('image/png', '../../up.png', PNG)}${file('image/png', 'fake.png', Buffer.from('<script>alert(1)</script> and so on'))}${
    file('application/octet-stream', 'run.exe', Buffer.from('MZ program'))}${file('text/html', 'page.html', Buffer.from('<b>x</b>'))}${file('application/pdf', 'plan.pdf', Buffer.from('%PDF-1.4 hello'))}--b1--\r\n`;
  const imap = await startImap(t, { messages: [{ ...mail(1, 'Files'), raw: message({ From: 'x@example.org', Subject: 'Files', 'Content-Type': 'multipart/mixed; boundary=b1' }, body) }] });
  const app = await connect(t, imap);
  const [{ id }] = app.items();
  const { files } = await app.call(`message?id=${id}`);
  assert.deepEqual(files.map(({ name, look }) => [name, look]), [['up.png', 'picture'], ['fake.png', 'picture'], ['run.exe', ''], ['page.html', ''], ['plan.pdf', 'pdf']]);
  assert.match((await app.call('file', { id, n: 0 })).picture, /^data:image\/png;base64,/);
  await assert.rejects(app.call('file', { id, n: 1 }), /not what its name says/);
  await assert.rejects(app.call('file', { id, n: 2 }), /not shown here/);
  await assert.rejects(app.call('file', { id, n: 3 }), /not shown here/);
  assert.ok((await app.call('file', { id, n: 4 })).pdf);
  assert.deepEqual(await app.call('file', { id, n: 2, toSave: true }), { name: 'run.exe', data: Buffer.from('MZ program').toString('base64') });
  for (const n of [9, -1, '0', undefined]) await assert.rejects(app.call('file', { id, n }), { code: 'not_found' });

  assert.deepEqual(['..\\..\\evil.exe', 'CON', 'a:b?.txt', '.hidden', 'photo‮gnp.exe', ''].map(safeName), ['_.._evil.exe', '_CON', 'a_b_.txt', 'hidden', 'photognp.exe', 'file']);
});

test('pictures come only when they are asked for, through the server, and only those of the mail', async (t) => {
  const asked = [];
  const fetchFn = async (url, { headers }) => {
    asked.push([url, headers]);
    if (url.includes('script')) return { body: Buffer.from('<svg onload=alert(1)>'.repeat(4)) };
    if (url.includes('gone')) throw new Error('gone');
    return { body: PNG };
  };
  const html = '<p>Hello</p><img src="https://pics.example/a.png" alt="A boat"><img src="https://pics.example/script.svg"><img src="https://pics.example/gone.png"><img src="https://track.example/open.gif" width="1" height="1"><img src="cid:logo">';
  const body = `--b1\r\nContent-Type: text/html\r\n\r\n${html}\r\n--b1\r\nContent-Type: image/png\r\nContent-ID: <logo>\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: inline\r\n\r\n${PNG.toString('base64')}\r\n--b1--\r\n`;
  const imap = await startImap(t, { messages: [{ ...mail(1, 'Pictures'), raw: message({ From: 'x@example.org', Subject: 'Pictures', 'Content-Type': 'multipart/related; boundary=b1' }, body) }] });
  const app = await connect(t, imap, { fetchFn });
  const [{ id }] = app.items();
  const shown = await app.call(`message?id=${id}`);
  assert.deepEqual([shown.pictures, shown.files, asked], [4, [], []]);
  const { pictures, missing } = await app.call('pictures', { id });
  assert.deepEqual([Object.keys(pictures).sort(), missing], [['cid:logo', 'https://pics.example/a.png'], 1], 'the drawn program is refused on purpose, so nobody is told');
  assert.deepEqual(asked.map(([url]) => url).filter((url) => url.includes('track')), []);
  assert.deepEqual(Object.keys(asked[0][1]), ['Accept'], 'nothing about the person goes with it');
});

// ---- HTML -----------------------------------------------------------------------------------------

test('HTML of a mail becomes data: no scripts, forms, styles or hidden text, and links say where they go', () => {
  const text = (html) => blocksToText(readHtml(html));
  const hostile = [
    '<script>bad()</script>', '<SCRIPT SRC=//evil.example/x.js></SCRIPT>', '<style>@import url(https://evil.example/bad.css)</style>', '<iframe src="https://evil.example/bad"></iframe>',
    '<form action="https://evil.example/bad"><input value="bad"><textarea>bad</textarea><button>bad</button></form>', '<svg><a href="https://evil.example"><text>bad</text></a></svg>',
    '<object data="bad"></object>', '<p style="display:none">bad</p>', '<div style="color:red;visibility: hidden">bad<b>bad</b></div>', '<span hidden>bad</span>', '<div style="font-size:0px">bad</div>',
    '<div style="opacity:0">bad</div>', '<div style="max-height:0;overflow:hidden">bad</div>', '<div style="mso-hide:all">bad</div>', '<!-- bad -->', '<title>bad</title>', '<noscript>bad</noscript>', '<template>bad</template>',
  ];
  for (const one of hostile) {
    const blocks = readHtml(`<p>Good.</p>${one}<p>Fine.</p>`);
    assert.doesNotMatch(JSON.stringify(blocks), /bad|evil/, one);
    assert.equal(blocksToText(blocks), 'Good.\n\nFine.', one);
  }
  assert.equal(text('<div style="font-size:0"><span style="font-size:14px">Shown</span>no</div>'), 'Shown');
  const links = (html) => JSON.stringify(readHtml(html));
  assert.match(links('<a href="https://evil.example/login">bank.example</a>'), /"href":"https:\/\/evil\.example\/login"/);
  assert.match(links('<a href="mailto:a@b.example?subject=Pay&body=now">Write</a>'), /"href":"mailto:a@b\.example"/);
  for (const href of ['javascript:bad()', ' java\nscript:bad()', 'data:text/html,bad', 'file:///etc/bad', '//evil.example', 'https://user:bad@evil.example', 'vbscript:bad', 'mailto:', 'x:bad']) assert.equal(links(`<a href="${href}">Go</a>`), '[{"t":"p","c":["Go"]}]', href);
  assert.deepEqual(picturesOf(readHtml('<img src="https://a.example/1.png" width=1><img src="https://a.example/2.png" style="height:1px"><img src="javascript:x"><img src="data:image/png;base64,x"><img src="https://a.example/3.png" width="100%">')), ['https://a.example/3.png']);
});

test('HTML keeps what carries meaning: headings, lists, quotes and small tables, not the layout', () => {
  const blocks = readHtml(`<table width="600"><tr><td><h2>Your order</h2><p>Dear <b>Ada</b>,<br>thank you.</p>
    <table><tr><th>Item</th><th>Price</th></tr><tr><td>Rope</td><td>£4.00</td></tr></table>
    <ul><li>First<li>Second <a href="https://shop.example/x">here</a></ul><blockquote>Earlier words</blockquote><hr><pre>a  b
 c</pre></td></tr></table>`);
  assert.deepEqual(blocks.map(({ t }) => t), ['h', 'p', 'table', 'ul', 'quote', 'hr', 'pre']);
  assert.deepEqual(blocks[1].c, ['Dear ', { t: 'b', c: ['Ada'] }, ',\nthank you.']);
  assert.deepEqual(blocks[2].c[1], [['Rope'], ['£4.00']]);
  assert.equal(blocks[3].c.length, 2);
  assert.equal(blocks[6].c[0], 'a  b\n c');
  assert.match(blocksToText(blocks), /Rope \| £4\.00\n\n• First\n• Second here\n\n> Earlier words/);
});

test('broken and enormous HTML stays fast and small', () => {
  const started = performance.now();
  const big = 250_000;
  for (const html of ['<div>'.repeat(big / 5), '<table><tr><td>'.repeat(big / 15), '<a href="x">'.repeat(big / 12), '<b>'.repeat(big / 3), '<li>'.repeat(big / 4), '</p>'.repeat(big / 4), '<p style="'.repeat(big / 10), '<p a=b '.repeat(big / 8), 'x '.repeat(big), '<img src=https://a.example/x.png>'.repeat(5000), '<script>'.repeat(big / 8), '<blockquote>x'.repeat(big / 13), '<div style="width:1px;height:1px;'.repeat(5000)]) {
    const blocks = readHtml(html);
    assert.ok(JSON.stringify(blocks).length < 400_000, html.slice(0, 20));
    blocksToText(blocks);
  }
  assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`);
});

test('a picture keeps the width that the sender gave it, signs stand in a row, and a drawn button stays one', () => {
  const picture = (more) => `<img src="https://news.example/a.png" alt="a" ${more}>`;
  const widths = ['width="120"', 'width="50%"', 'style="width:40px"', 'width="99999"', 'width="x"'].map((more) => /** @type {any} */ (readHtml(`<p>${picture(more)}</p>`))[0].c[0].width);
  assert.deepEqual(widths, [120, undefined, 40, undefined, undefined]);
  const sign = (n) => `<td><a href="https://news.example/${n}">${picture('width="24"')}</a></td>`;
  const [row, ...others] = /** @type {any[]} */ (readHtml(`<table><tr>${sign(1)}<td>&nbsp;</td>${sign(2)}</tr></table>`));
  assert.deepEqual([row.t, row.c.filter(({ t }) => t === 'a').length, others.length], ['p', 2, 0]);
  const button = (style) => Boolean(/** @type {any} */ (readHtml(`<a href="https://news.example/" style="${style}">Read</a>`))[0].c[0].isButton);
  assert.deepEqual([button('padding:10px 20px;background:#d33'), button('padding:10px;background-color: transparent'), button('color:red'), button('background:#fff;padding:2px')], [true, false, false, false]);
});
