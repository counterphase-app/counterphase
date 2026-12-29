/** Sign-in codes in mail: found without a model, never sent to one. Invented mail only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { signInCodeOf, signInMail, withoutSignInCodes } from '../server/sign-in-codes.mjs';
import { openDoors } from '../server/door.mjs';
import { projectMailForSorting } from '../server/modules/ai/field-projection.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const CODES = [
  ['Your verification code', 'Your verification code is 482913. It expires in 10 minutes.', '482913'],
  ['Sign in to Harbour', 'Use this code to sign in: 731 204', '731 204'],
  ['Login attempt', '559021 is your login code. Do not share it.', '559021'],
  ['Votre code de vérification', 'Votre code de vérification est : 604117', '604117'],
  ['Connexion à votre compte', 'Voici votre code de connexion : 8812', '8812'],
  ['Security code', 'Enter the security code K7Q2M9 to continue.', 'K7Q2M9'],
  ['Tu código', 'Tu código de verificación es 220945.', '220945'],
];
const LOOK_ALIKES = [
  ['Your order 48291355 has shipped', 'Order number: 48291355. Tracking: 1Z999AA10123456784.'],
  ['Invoice', 'Amount due: £1,250.00 by 20 January 2027. Invoice no. 20261231.'],
  ['Parcel', 'Your parcel 552190 is out for delivery today.'],
  ['Meeting', 'Call me on 020 7946 0958 after 1400. Room 4102.'],
  ['Commande confirmée', 'Votre commande n° 7781204 est confirmée. Total : 89,90 €.'],
  ['Year in review', 'Our 2026 code of conduct review starts in 2027.'],
];

test('codes are found in English, French and Spanish mail, and order numbers, amounts and telephones are not', () => {
  for (const [subject, text, code] of CODES) {
    assert.deepEqual(signInCodeOf({ subject, text }), { code }, subject);
    const clean = withoutSignInCodes(text);
    assert.ok(!clean.includes(code) && !clean.includes(code.replace(/[ -]/g, '')), `${subject}: ${clean}`);
  }
  for (const [subject, text] of LOOK_ALIKES) {
    assert.equal(signInCodeOf({ subject, text }), null, subject);
    assert.equal(withoutSignInCodes(text), text, subject);
  }
});

// Mail that the inbox shows in Codes: what the Mac app recognised by sender and subject, with the code beside its words.
const SIGN_IN_MAIL = [
  [{ subject: 'Your Harbour code', text: 'Your verification code is 640219. It expires in 15 minutes.' }, '640219'],
  [{ subject: 'Sign in to Larch', text: 'Hello,\n\nUse 739201 to sign in. If this was not you, change your password.' }, '739201'],
  [{ subject: 'Code de connexion', text: 'Votre code de connexion : 551 204' }, '551 204'],
  [{ subject: 'Vérification de votre adresse', text: 'Saisissez ce code de vérification : 302118' }, '302118'],
  [{ subject: 'Security alert', text: 'Code de sécurité 112233. Il expire dans 10 minutes.' }, '112233'],
];
// Look-alikes: offers, orders, tracking, receipts and replies that mention a code are never shown as one.
const NOT_SIGN_IN_MAIL = [
  { subject: '20% off this weekend', text: 'Use code SAVE20 at checkout. Your discount code is 482913.' },
  { subject: 'Your order #123456 is confirmed', text: 'Order 123456. Total £48.20. Tracking 1Z999AA10123456784.' },
  { subject: 'Re: gate code', text: 'The gate code is 4512, see you at six.' },
  { subject: 'Your receipt', text: 'Receipt reference 774120. Amount paid: 32,50 €.' },
  { subject: 'Offre spéciale : code promo', text: 'Votre code promo 557712 vous offre 10 %.' },
  { subject: 'Parcel on its way', text: 'Tracking number 552190. Delivery code for the driver: 4417.' },
];

test('mail for Codes is told apart from offers, orders, tracking, receipts and replies', () => {
  for (const [mail, code] of SIGN_IN_MAIL) assert.deepEqual(signInMail(mail), { code }, mail.subject);
  for (const mail of NOT_SIGN_IN_MAIL) assert.equal(signInMail(mail), null, mail.subject);
  assert.equal(signInMail({ subject: 'Your Harbour code', text: 'Your verification code is 640219.', isReply: true }), null, 'a reply');
});

test('the Mail projection for a model carries no code', () => {
  const out = projectMailForSorting({ from: 'Harbour <no-reply@harbour.example>', title: 'Your code is 913377', at: T0, body: 'Hello,\n\nYour sign-in code is 913377.\n\nHarbour' });
  assert.doesNotMatch(JSON.stringify(out), /913377/);
});

test('a fresh sign-in code in the inbox never reaches a model, whatever asks', async (t) => {
  const asked = [];
  const ai = { id: 'ai', start: async () => ({ askAs: async (job, request) => {
    asked.push(JSON.stringify(request));
    const { mails = [] } = JSON.parse(request.prompt);
    return { by: 'Stand-in', text: JSON.stringify({ items: mails.map(({ n }) => ({ n, lane: 'held', group: 'rest', category: 'notification', line: 'A sign-in message.' })) }) };
  } }) };
  const raw = (uid, subject, body) => ({ uid, at: imapTime(T0 - uid * 60_000), raw: message({ From: 'Harbour <no-reply@harbour.example>', To: USER, Subject: subject, 'Message-ID': `<code${uid}@harbour.example>` }, body) });
  const imap = await startImap(t, { messages: [raw(1, 'Your Harbour code', 'Your verification code is 640219. It expires in 15 minutes.'), raw(2, 'Ferry times', 'The ferry leaves at 0915 from pier 4.')] });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [ai], sorting: { tickMs: 20, settleMs: 5 } });
  const { accounts: [account] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home' });
  await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().length === 2 && app.items().every((item) => item.mail.group), 'sorting');
  assert.ok(asked.length > 0, 'the sorter was asked');
  assert.doesNotMatch(asked.join('\n'), /640219/);
  // The person still sees it, and their page is told the code for Codes. A program never is.
  assert.match(app.items().find((item) => item.title === 'Your Harbour code').body, /640219/);
  const doors = openDoors(app.store);
  assert.equal(app.items().find((item) => item.title === 'Your Harbour code').mail.signInCode, undefined, 'without a door nobody is told');
  const { decorateFor } = app;
  if (decorateFor) {
    assert.equal(decorateFor(doors.person).find((item) => item.title === 'Your Harbour code').mail.signInCode, '640219');
    assert.doesNotMatch(JSON.stringify(decorateFor(doors.agents)), /640219"|signInCode/);
  }
});
