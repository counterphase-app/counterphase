/** A mail as it goes over the wire. Whatever people type or other mail says, it cannot add a header, a command or a receiver. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { composeMail, composeSubject, newMessageId, plainRefs, readPeople, usableAddress } from '../server/modules/mail/compose.mjs';
import { addressOf, keepsCopies, outletOf } from '../server/modules/mail/outlet.mjs';
import { readMailForm } from '../server/modules/mail/mail-account.mjs';
import { parseMessage, splitHeaders } from '../server/modules/mail/mime.mjs';
import { transmit } from '../server/modules/mail/smtp.mjs';
import { certificate } from './send-helpers.mjs';
import { mimeParts, PASSWORD, USER } from './server-mail-helpers.mjs';
import { startSmtp } from './smtp-server.mjs';

const ADA = { name: 'Ada Byron', address: USER };
const ID = '<1@example.org>';
const compose = (more = {}) => composeMail({ from: ADA, to: [{ name: '', address: 'odile@farrow.example' }], cc: [], subject: 'Hi', text: 'Hello.', at: Date.UTC(2026, 11, 13, 9), messageId: ID, ...more });
const read = (raw) => ({ ...parseMessage(Buffer.from(raw, 'latin1')), headers: splitHeaders(Buffer.from(raw, 'latin1')).headers });
const isClean = (raw) => {
  assert.match(raw, /^[\t\r\n\x20-\x7e]*$/);
  assert.doesNotMatch(raw.replaceAll('\r\n', ''), /[\r\n]/);
  for (const line of raw.split('\r\n')) assert.ok(line.length <= 998, 'no line is too long');
};

test('subject, names and addresses cannot add a header', () => {
  const raw = compose({
    subject: 'Boat\r\nBcc: eve@evil.example\r\n\r\nNew body X-Evil: 1',
    to: [{ name: 'Odile\r\nBcc: eve@evil.example', address: 'odile@farrow.example' }, { name: 'A "quoted\\" =?utf-8?q?name?=', address: 'b@example.net' }],
    answers: '<a@b>\r\nX-Evil: 1', refs: ['<ok@b>', '<bad\r\nX-Evil: 1@b>', '<ünsafe@b>', 'x'],
  });
  isClean(raw);
  const { headers, to, subject } = read(raw);
  assert.deepEqual([...headers.keys()], ['date', 'from', 'to', 'subject', 'message-id', 'references', 'mime-version', 'content-type']);
  assert.deepEqual(to.map(({ address }) => address), ['odile@farrow.example', 'b@example.net']);
  assert.equal(subject, 'Boat Bcc: eve@evil.example New body X-Evil: 1');
  assert.equal(headers.get('references'), '<ok@b>');
});

test('other alphabets, emoji and very long lines arrive as they were typed', () => {
  const subject = `Überraschung für Łucja 🎂 ${'très long '.repeat(20)}`.trim();
  const text = ['Grüße aus Köln, 東京 и Киев 👩‍👩‍👧', '', '.', '..two', 'From here on', `${'word '.repeat(600)}end`, 'a=3D', 'x'.repeat(3000), 'trailing'].join('\n');
  const raw = compose({ subject, text, to: [{ name: 'Žofie Nováková, PhD', address: 'zofie@example.net' }] });
  isClean(raw);
  for (const line of raw.split('\r\n')) assert.ok(line.length <= 78);
  const seen = read(raw);
  assert.equal(seen.subject, subject);
  assert.equal(seen.to[0].name, 'Žofie Nováková, PhD');
  assert.equal(mimeParts(raw)[0].body.trimEnd().replaceAll('\r\n', '\n'), text);
  assert.equal(read(compose({ subject: `${'plain words '.repeat(20)}` })).subject, 'plain words '.repeat(20).trim());
  assert.equal(read(compose({ subject: 'y'.repeat(290) })).subject, 'y'.repeat(290));
});

test('a quote marks every line, also of what was quoted before', () => {
  const raw = compose({ text: 'Yes.\n', quote: { intro: 'On Sunday, Odile wrote:', text: 'One\n\n> Two' } });
  assert.equal(mimeParts(raw)[0].body.trimEnd(), 'Yes.\r\n\r\nOn Sunday, Odile wrote:\r\n> One\r\n>\r\n>> Two');
});

test('compose subjects keep one prefix of the requested kind', () => {
  assert.equal(composeSubject(' Re: AW: RE[2]: Plans '), 'Re: Plans');
  assert.equal(composeSubject('Fwd: FW: Plans', 'forward'), 'Fwd: Plans');
  assert.equal(composeSubject('(no subject)'), 'Re:');
  assert.equal(composeSubject('Re: Plans', 'forward'), 'Fwd: Re: Plans');
  assert.ok(composeSubject('x'.repeat(400)).length <= 300);
});

test('rich MIME decodes to clean text and allowlisted HTML with related inline files', () => {
  const cid = 'a'.repeat(32) + '@inline.counterphase';
  const text = 'One\nTwo\n<img onerror="evil">\n\uFFFC';
  const raw = compose({
    text,
    marks: [
      { start: 0, end: 3, block: 'ol', bold: true, colour: '#236537' },
      { start: 4, end: 7, block: 'ol', underline: true, size: 24 },
      { start: 8, end: text.length - 1, font: 'Arial; background:url(https://example.invalid)', link: 'javascript:evil', strike: true, onclick: 'evil', colour: 'red;background:url(https://example.invalid)' },
      { start: text.length - 1, end: text.length, image: cid },
    ],
    attachments: [
      { name: 'sketch.png', type: 'image/png', bytes: Buffer.from('picture bytes'), cid },
      { name: '測'.repeat(60) + '.txt', type: 'text/plain', bytes: Buffer.from('Fictional measurements') },
    ],
    answers: '<answer@example.org>',
    refs: ['<first@example.org>', '<bad\r\nX-Bad: header>'],
  });
  isClean(raw);
  const [plain, html, inline, file] = mimeParts(raw);
  assert.deepEqual([plain.type, html.type, inline.type, file.type], ['text/plain', 'text/html', 'image/png', 'text/plain']);
  assert.match(plain.body, /^1\. One\r\n2\. Two\r\n<img onerror="evil">\r\n\[sketch\.png\]/);
  assert.match(html.body, /<ol><li>.*<strong>One<\/strong>.*<\/li><li>.*<u>Two<\/u>.*<\/li><\/ol>/);
  assert.match(html.body, /&lt;img onerror=&quot;evil&quot;&gt;/);
  assert.match(html.body, new RegExp(`<img src="cid:${cid}"`));
  assert.doesNotMatch(html.body, /javascript:|onclick=|background:|https:\/\//);
  assert.equal(inline.headers.get('content-id'), `<${cid}>`);
  assert.equal(inline.body.trimEnd(), 'picture bytes');
  assert.equal(file.body.trimEnd(), 'Fictional measurements');
  const parsed = read(raw);
  assert.equal(parsed.headers.get('in-reply-to'), '<answer@example.org>');
  assert.equal(parsed.headers.get('references'), '<first@example.org> <answer@example.org>');
  assert.equal(parsed.attachments[0].name, '測'.repeat(60) + '.txt');
});

test('addresses: what can be used, and nothing left out in silence', () => {
  assert.deepEqual(readPeople('Odile <ODILE@farrow.example>, "Farrow, Bram" <bram@example.net>;\n odile@farrow.example, '), [{ name: 'Odile', address: 'ODILE@farrow.example' }, { name: 'Farrow, Bram', address: 'bram@example.net' }]);
  assert.equal(usableAddress('info@bücher.example'), 'info@xn--bcher-kva.example');
  for (const bad of ['a@b', 'a@b.1', '@b.example', 'a..b@c.example', 'a>b@c.example', 'a\u0000@c.example', 'a@c_d.example', 'a@[127.0.0.1]', `${'a'.repeat(65)}@c.example`, '"a b"@c.example']) assert.equal(usableAddress(bad), '', bad);
  assert.throws(() => readPeople('josé@example.net'), /letters before the @/);
  assert.throws(() => readPeople('odile@farrow.example, bram@'), /“bram@” is not a full email address/);
  assert.throws(() => readPeople(Array.from({ length: 101 }, (_, n) => `p${n}@example.net`).join(',')), /100 people/);
  assert.match(newMessageId(USER), /^<[0-9a-f]{32}@example\.org>$/);
  const many = Array.from({ length: 50 }, (_, n) => `<${n}@x>`);
  assert.deepEqual([plainRefs(many).length, plainRefs(many)[0], plainRefs(many).at(-1)], [20, '<0@x>', '<49@x>']);
});

test('the address that the person sees is the one that is used', () => {
  const refuses = (typed, why = /is not a full email address/) => assert.throws(() => readPeople(typed), why, typed);
  for (const trick of ['/', '?', '#', '\\', '%2E', '%2e', ':25', '\u2044', '\uff0f']) {
    refuses(`odile@evil.example${trick}farrow.example`);
    refuses(`Odile <odile@evil.example${trick}farrow.example>`);
  }
  for (const other of ['odile@ｆarrow.example', 'odile@farrow。example', 'odile@far row.example', `odile@evil.example${'.'.repeat(1)}${'a'.repeat(200)}`]) assert.throws(() => readPeople(other), other);
  assert.deepEqual(readPeople('Zoë <zoe@bücher.example>'), [{ name: 'Zoë', address: 'zoe@xn--bcher-kva.example' }]);
});

test('nobody is dropped in silence: a forgotten comma is an error', () => {
  const comma = /Put a comma between the addresses/;
  for (const typed of [
    'Odile <odile@farrow.example> Bram <bram@example.net>', 'odile@farrow.example Bram <bram@example.net>', 'Odile <odile@farrow.example> bram@example.net',
    'odile@farrow.example bram@example.net', 'odile@farrow.example (bram@example.net)', '<odile@farrow.example><bram@example.net>',
  ]) assert.throws(() => readPeople(typed), comma, typed);
  assert.throws(() => readPeople('Odile <odile@farrow.example> and Bram'), /is not a full email address/);
  for (const typed of ['odile@farrow.example', '<odile@farrow.example>', 'odile@farrow.example <odile@farrow.example>', '"Odile @ home" <odile@farrow.example>', 'Odile (home) <odile@farrow.example>', 'odile@farrow.example (Odile)']) {
    assert.deepEqual(readPeople(typed).map(({ address }) => address), ['odile@farrow.example'], typed);
  }
});

test('where mail goes out', () => {
  const signIn = (address, more = {}) => readMailForm({ address, password: 'x', ...more }).signIn;
  const at = (one) => (({ host, port }) => `${host}:${port}`)(outletOf(one));
  assert.equal(at(signIn('ada@icloud.com')), 'smtp.mail.me.com:587');
  assert.equal(at(signIn('ada@fastmail.com')), 'smtp.fastmail.com:465');
  assert.equal(at(signIn('ada@example.org', { host: 'imap.example.org' })), 'smtp.example.org:465');
  assert.equal(at(signIn('ada@example.org', { host: 'mail.example.org', smtpHost: 'out.example.org', smtpPort: '587' })), 'out.example.org:587');
  assert.throws(() => signIn('ada@example.org', { host: 'mail.example.org', smtpHost: 'out.example.org\r\nX' }), /outgoing mail/);
  assert.throws(() => signIn('ada@example.org', { host: 'mail.example.org', smtpHost: 'out.example.org', smtpPort: '0' }), /port for outgoing/);
  assert.equal(addressOf(signIn('ada@example.org', { host: 'h.example', user: 'ada' })), 'ada@example.org');
  assert.throws(() => addressOf({ host: 'h', port: 1, user: 'ada', password: '' }), { kind: 'attention' });
  assert.equal(at(signIn('ada@gmail.com')), 'smtp.gmail.com:465');
  assert.equal(at(signIn('ada@example.org', { host: 'imap.gmail.com' })), 'smtp.gmail.com:465', 'a name of one’s own at Google');
  assert.equal(keepsCopies({ host: 'imap.gmail.com' }), true);
  assert.equal(keepsCopies({ host: 'outlook.office365.com' }), true);
  assert.equal(keepsCopies({ host: 'imap.notgmail.com' }), false);
  assert.equal(keepsCopies({ host: 'imap.gmail.com', smtp: { host: 'out.example.org', port: 465 } }), false, 'the server that sends decides');
  assert.equal(keepsCopies({ host: 'imap.example.org', smtp: { host: 'smtp.gmail.com', port: 465 } }), false, 'a copy at Google is not in this mailbox');
});

// ---- The connection -----------------------------------------------------------------------------------

const mail = { from: USER, recipients: ['odile@farrow.example'], raw: compose({ text: '.\n.hidden\n.' }) };
const run = (server, options = {}, host = 'localhost') => {
  const said = [];
  return transmit({ host, port: server.port, user: USER, password: PASSWORD }, mail, { beforeText: () => said.push('text'), answerMs: 400, acceptMs: 400, ...options }).then(() => said);
};
test('a single dot does not end the mail, and both ways to sign in work', async (t) => {
  for (const offers of [['AUTH PLAIN LOGIN'], ['AUTH LOGIN'], ['AUTH=LOGIN', 'SIZE']]) {
    const server = await startSmtp(t, { offers });
    assert.deepEqual(await run(server, { plainLoopback: true }, '127.0.0.1'), ['text']);
    assert.equal(server.accepted[0].raw, mail.raw);
    assert.ok(!JSON.stringify(server.commands).includes('7421'));
  }
});

test('encryption from the first byte, and after STARTTLS, with a certificate that is checked', async (t) => {
  const good = await certificate(t);
  const other = await certificate(t, 'other.example');
  const implicit = await startSmtp(t, { ...good, isSecure: true });
  await run(implicit, { ca: good.cert, securePort: implicit.port });
  const upgraded = await startSmtp(t, good);
  await run(upgraded, { ca: good.cert });
  assert.deepEqual([implicit.accepted.length, upgraded.accepted.length], [1, 1]);
  assert.deepEqual(upgraded.commands.slice(0, 4), ['EHLO [127.0.0.1]', 'STARTTLS', 'EHLO [127.0.0.1]', 'AUTH PLAIN']);

  for (const [server, options] of [[await startSmtp(t, good), {}], [await startSmtp(t, other), { ca: other.cert }]]) {
    await assert.rejects(run(server, options), (err) => err.kind === 'attention' && /certificate/.test(err.message) && err.isOut === false);
    assert.ok(!server.commands.some((one) => one.startsWith('AUTH')));
    await assert.rejects(run(server, { ...options, securePort: server.port }), { kind: 'attention' });
  }
});

test('the encryption cannot be taken away', async (t) => {
  const good = await certificate(t);
  const says = async (change) => {
    const server = await startSmtp(t, good);
    change(server);
    await assert.rejects(run(server, { ca: good.cert }), (err) => err.name === 'AccountError' && err.isOut === false);
    assert.ok(!server.commands.some((one) => /^(AUTH|MAIL|DATA)/.test(one)), 'nothing is said without encryption');
    assert.equal(server.accepted.length, 0);
  };
  // Not offered, refused, and answers pushed in front of the encrypted part.
  await says((server) => (server.answer = (line) => (line.startsWith('EHLO') ? '250-mail.example.org\r\n250 AUTH PLAIN' : null)));
  await says((server) => (server.answer = (line) => (line === 'STARTTLS' ? '454 not now' : null)));
  await says((server) => (server.answer = (line) => (line === 'STARTTLS' ? '220 go on\r\n250-mail.example.org\r\n250 AUTH PLAIN' : null)));
  const plain = await startSmtp(t);
  await assert.rejects(run(plain, {}, '127.0.0.1'), { kind: 'attention' });
  await assert.rejects(run(plain, { plainLoopback: true }, 'localhost'), { kind: 'attention' });
  assert.ok(!plain.commands.some((one) => one.startsWith('AUTH')));
});

test('a hostile or broken server cannot hang, flood or confuse the client', async (t) => {
  const says = async (answer) => {
    const server = await startSmtp(t);
    server.answer = answer;
    await assert.rejects(run(server, { plainLoopback: true }, '127.0.0.1'), (err) => err.name === 'AccountError' && !/evil/.test(err.message) && err.isOut === false);
  };
  await says(() => true);
  await says((line) => (line.startsWith('EHLO') ? 'evil nonsense' : null));
  await says((line) => (line.startsWith('EHLO') ? `250-${'x'.repeat(100_000)}` : null));
  await says((line) => (line.startsWith('EHLO') ? '250-x\r\n'.repeat(5000) : null));
  await says((line) => (line.startsWith('MAIL') ? '999 evil' : null));
  await says((line) => (line.startsWith('MAIL') ? '421 evil' : null));
  await says((line) => (line === 'DATA' ? '250 evil' : null));
  await says((line) => (line.startsWith('EHLO') ? '250-mail\r\n250 AUTH GSSAPI' : null));
  const server = await startSmtp(t);
  await assert.rejects(transmit({ host: '127.0.0.1', port: server.port, user: USER, password: PASSWORD }, { ...mail, recipients: ['a@b.example>\r\nDATA'] }, { beforeText() {}, plainLoopback: true }), { kind: 'attention' });
});

test('a Gmail address is enough to send too: Google’s server for sending, with the same password', async (t) => {
  const keys = await certificate(t, 'smtp.gmail.com');
  const server = await startSmtp(t, { ...keys, isSecure: true });
  server.password = 'abcdefghijklmnop';
  server.user = 'ada@gmail.com';
  const { signIn } = readMailForm({ address: 'ada@gmail.com', password: 'abcd efgh ijkl mnop' });
  const goTo = { host: '127.0.0.1', port: server.port };
  await transmit(outletOf(signIn), { ...mail, from: addressOf(signIn) }, { beforeText() {}, ca: keys.cert, goTo, answerMs: 2000, acceptMs: 2000 });
  assert.equal(server.accepted[0].from, 'ada@gmail.com');
  // The name in the certificate has to be Google's.
  const other = await certificate(t, 'smtp.evil.example');
  const false_ = await startSmtp(t, { ...other, isSecure: true });
  await assert.rejects(transmit(outletOf(signIn), mail, { beforeText() {}, ca: other.cert, goTo: { host: '127.0.0.1', port: false_.port } }), /no valid certificate/);
  assert.equal(false_.commands.length, 0);
});

test('the second code of the server says what is wrong', async (t) => {
  const said = async (where, answer) => {
    const server = await startSmtp(t);
    server.refuse[where] = where === 'to' ? { 'odile@farrow.example': answer } : answer;
    const err = await run(server, { plainLoopback: true }, '127.0.0.1').then(() => null, (reason) => reason);
    assert.equal(err?.isOut, false);
    assert.doesNotMatch(err.message, /7421/);
    return err.message;
  };
  for (const where of ['from', 'to', 'data', 'text']) {
    assert.match(await said(where, '550-5.4.5 Daily user sending limit exceeded 7421\r\n550 5.4.5 x'), /allows in one day/, where);
    assert.match(await said(where, '452 4.5.3 too many recipients'), /this many people/, where);
    assert.match(await said(where, '552 5.3.4 too big'), /too large/, where);
  }
  assert.match(await said('text', '552 too big'), /too large/);
  assert.match(await said('text', '552-5.7.0 This message was blocked\r\n552 5.7.0 x'), /spam or breaks one of its rules/);
  assert.match(await said('text', '550 5.7.26 not authenticated'), /spam or breaks one of its rules/);
  assert.match(await said('text', '552 5.2.2 over quota'), /refused this mail\.$/);
  assert.match(await said('to', '550 5.7.1 relaying denied'), /does not let you send to odile@farrow\.example/);
  assert.match(await said('to', '550 5.1.1 no such user'), /Check the address/);
});
