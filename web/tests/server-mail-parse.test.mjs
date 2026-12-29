import test from 'node:test';
import assert from 'node:assert/strict';

import { decodeHeader, MAX_BODY_CHARS, parseAddress, parseMessage, parseParameters } from '../server/modules/mail/mime.mjs';
import { message } from './server-mail-helpers.mjs';

const b64 = (text, encoding = 'utf8') => Buffer.from(text, encoding).toString('base64');
const multipart = (type, parts, boundary = 'b1') => ({
  header: `multipart/${type}; boundary="${boundary}"`,
  body: `${parts.map(([headers, body]) => `--${boundary}\r\n${headers}\r\n\r\n${body}\r\n`).join('')}--${boundary}--\r\n`,
});
const parse = (headers, body) => parseMessage(message({ From: 'Ada <ada@example.org>', Subject: 'Hi', ...headers }, body));

test('headers: encoded words, folding, raw bytes and split characters', () => {
  assert.equal(decodeHeader('=?utf-8?Q?Caf=C3=A9_=3D?= =?utf-8?Q?_bar?= plain'), 'Café = bar plain');
  // One character split over two words.
  assert.equal(decodeHeader('=?UTF-8?B?4oI=?= =?UTF-8?B?rDU=?='), '€5');
  assert.equal(decodeHeader('=?iso-8859-1?q?Gr=FC=DFe?= =?koi8-r?B?8NLJ18XU?='), 'GrüßeПривет');
  assert.equal(decodeHeader('=?x-none?q?abc?= =?utf-8?x?no?='), 'abc =?utf-8?x?no?=');
  assert.equal(parse({ Subject: '=?utf-8?Q?A=0D=0Ab=E2=80=AEc?=\r\n folded' }).subject, 'A bc folded');
  assert.equal(parseMessage(Buffer.from('Subject: Gr\xfc\xdfe\r\n\r\nx', 'latin1')).subject, 'Grüße');
  assert.equal(parse({ Subject: '' }).subject, '(no subject)');
});

test('the sender: a name cannot pass itself off as an address', () => {
  assert.deepEqual(parseAddress('"Doe, \\"J\\"" <jane@example.org>, other@example.org'), { name: 'Doe, "J"', address: 'jane@example.org' });
  assert.deepEqual(parseAddress('jane@example.org (Jane)'), { name: 'Jane', address: 'jane@example.org' });
  assert.deepEqual(parseAddress('jane@example.org'), { name: '', address: 'jane@example.org' });
  const fake = parseAddress(`=?utf-8?B?${b64('Your Bank <help@bank.example>')}?= <x@evil.example>`);
  assert.deepEqual(fake, { name: 'Your Bank help@bank.example', address: 'x@evil.example' });
  assert.deepEqual(parseAddress(''), { name: '', address: '' });
});

test('bodies: transfer encodings, character sets and flowed text', () => {
  assert.equal(parse({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Transfer-Encoding': 'quoted-printable' }, 'a=20=3D =\r\nb caf=C3=A9 100%= x').text, 'a = b café 100%= x');
  assert.equal(parse({ 'Content-Type': 'text/plain; charset="iso-8859-15"', 'Content-Transfer-Encoding': 'BASE64' }, b64('5 \xa4', 'latin1')).text, '5 €');
  assert.equal(parse({ 'Content-Type': 'text/plain; charset=shift_jis', 'Content-Transfer-Encoding': 'base64' }, b64('\x82\xb1\x82\xf1', 'latin1')).text, 'こん');
  assert.equal(parse({ 'Content-Type': 'text/plain; charset=made-up' }, 'café').text, 'café');
  assert.equal(parse({ 'Content-Type': 'text/plain; format=flowed' }, 'one \r\ntwo\r\n\r\nthree').text, 'one two\n\nthree');
  assert.equal(parse({}, '').text, 'This message has no text.');
});

test('HTML becomes plain text without scripts, images or hidden preview padding', () => {
  const html = `<html><head><title>T</title><style>p{}</style></head><body><img src="https://track.example/p.gif">
    <div>News\u200c\u00a0\u200c\u00a0\u200c\u00a0</div><script>steal()</script><p>Hello &amp; <b>bye</b></p><p>İstanbul<script>x()</script> a &lt; b</p></body></html>`;
  const { text } = parse({ 'Content-Type': 'text/html; charset=utf-8' }, html);
  assert.equal(text, 'News\n\nHello & bye\n\nİstanbul a < b');
});

test('parts: the version with HTML counts, as that is what the person sees, and attachments give only a name and size', () => {
  const alternative = (plain, html) => multipart('alternative', [['Content-Type: text/plain', plain], ['Content-Type: text/html', html]]);
  let { header, body } = alternative('Plain words.', '<p>HTML words.</p>');
  assert.equal(parse({ 'Content-Type': header }, body).text, 'HTML words.');
  ({ header, body } = alternative('Plain words.', '<p style="display:none">Hidden.</p>'));
  assert.equal(parse({ 'Content-Type': header }, body).text, 'Plain words.', 'HTML with nothing to read');

  const inner = alternative('See the file.', '<p>See the file.</p>');
  const outer = multipart('mixed', [
    [`Content-Type: ${inner.header}`, inner.body],
    ["Content-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment;\r\n filename*0*=utf-8''Rapport%20%C3;\r\n filename*1*=%A9.pdf", b64('x'.repeat(3000))],
    ['Content-Type: text/html; name="../../etc/page.html"\r\nContent-Disposition: attachment', '<p>not shown</p>'],
    ['Content-Type: image/png; name=logo.png\r\nContent-ID: <logo>\r\nContent-Disposition: inline', 'xx'],
    ['Content-Type: text/calendar', 'BEGIN:VCALENDAR'],
  ], 'b1-outer');
  const result = parse({ 'Content-Type': outer.header }, outer.body);
  assert.equal(result.text, 'See the file.');
  assert.deepEqual(result.attachments, [{ name: 'Rapport é.pdf', bytes: 3000 }, { name: 'page.html', bytes: 16 }, { name: 'Invitation', bytes: 15 }]);
  assert.equal(parse({ 'Content-Type': 'multipart/encrypted; boundary=b1' }, '--b1\r\nContent-Type: application/octet-stream\r\n\r\nx\r\n--b1--').text, 'This message is encrypted. Open it in your mail program.');
});

test('a message that was cut off says so', () => {
  const { header, body } = multipart('mixed', [['Content-Type: text/plain', 'Look.'], ['Content-Type: application/zip; name=a.zip\r\nContent-Transfer-Encoding: base64', 'A'.repeat(4000)]]);
  const raw = message({ 'Content-Type': header }, body);
  const cut = parseMessage(raw.subarray(0, raw.length - 1000), { totalBytes: 2_000_000 });
  assert.equal(cut.text, 'Look.');
  assert.ok(cut.isCut && cut.attachments[0].isEstimate && cut.attachments[0].bytes > 1_400_000);
  assert.match(parseMessage(message({}, 'word '.repeat(100)), { totalBytes: 900_000 }).text, /The rest of this message is in your mail program\.$/);
  assert.ok(parse({}, 'word '.repeat(50_000)).text.length < MAX_BODY_CHARS + 100);
});

test('broken and hostile messages never throw, and stay fast', () => {
  const nested = (depth) => (depth ? `--b${depth}\r\nContent-Type: multipart/mixed; boundary=b${depth - 1}\r\n\r\n${nested(depth - 1)}` : 'deep');
  const big = 250_000;
  const bodies = [
    ['multipart/mixed; boundary=b50', nested(50)],
    ['multipart/mixed; boundary=a', '--a\r\n\r\nx\r\n'.repeat(20_000)],
    ['multipart/mixed; boundary=a', '--ab\n'.repeat(50_000)],
    ['multipart/mixed', 'no boundary'],
    ['multipart/mixed; boundary=', '--\r\n\r\nx'],
    ['text/html', '<'.repeat(big)],
    ['text/html', '<a href="'.repeat(big / 9)],
    ['text/html', '<!--'.repeat(big / 4)],
    ['text/html', '&#0;&#x110000;&bogus;'],
    ['text/html', '<div>'.repeat(big / 5)],
    ['text/plain', ' \u200c'.repeat(80_000)],
    ['text/plain; format=flowed', ' \n'.repeat(big / 2)],
    [';;;==;"', '\0\x01\x02'],
    ['text/plain; charset=utf-16', 'abc'],
    [`text/plain; ${'a*0="x";'.repeat(10_000)}`, 'x'],
    ['application/x; name="unclosed', 'x'],
  ];
  const started = performance.now();
  for (const [type, body] of bodies) {
    for (const encoding of ['', 'base64', 'quoted-printable']) {
      const result = parseMessage(message({ From: '<'.repeat(5000), Subject: '=?'.repeat(3000), Date: '('.repeat(5000), 'Content-Type': type, 'Content-Transfer-Encoding': encoding }, body));
      assert.ok(result.text && result.excerpt && result.subject);
      assert.doesNotMatch(result.text, /[\u0000-\u0008\u202e]/);
    }
  }
  assert.ok(parseMessage(Buffer.from('=3D=?'.repeat(50_000))).subject);
  // Random damage to a normal message.
  const { header, body } = multipart('mixed', [['Content-Type: text/plain; charset=utf-8', 'Hello'], ['Content-Type: image/png; name=a.png', 'x']]);
  const sample = message({ From: 'Ada <ada@example.org>', Subject: '=?utf-8?q?x?=', 'Content-Type': header }, body);
  let seed = 7;
  const random = (max) => (seed = (seed * 48271) % 2147483647) % max;
  for (let i = 0; i < 3000; i += 1) {
    const damaged = Buffer.from(sample);
    for (let j = 0; j < 6; j += 1) damaged[random(damaged.length)] = random(256);
    assert.ok(parseMessage(damaged.subarray(0, 1 + random(damaged.length))).text);
  }
  for (const empty of [Buffer.alloc(0), Buffer.from('\r\n'), Buffer.from('\n\n\n')]) assert.equal(parseMessage(empty).text, 'This message has no text.');
  assert.ok(performance.now() - started < 20_000, 'took too long');
  assert.equal(parseParameters('text/plain; __proto__=x; constructor=y').params.constructor, 'y');
});
