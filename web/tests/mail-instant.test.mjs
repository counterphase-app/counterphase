/**
 * Codes, sign-in links, confirmations, tickets and parcels are recognised when the mail arrives, with no AI at all, and
 * codes and links are kept from every model and agent. Invented mail only. Pictures when SHOTS names a folder.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { openDoors } from '../server/door.mjs';
import { pickupCodeOf, signInLinkOf, withoutSignInCodes } from '../server/sign-in-codes.mjs';
import { projectMailForSorting } from '../server/modules/ai/field-projection.mjs';
import { readableMail } from '../server/modules/mail/sort-prompt.mjs';
import { buildDeliveryPrompt, buildNamePrompt } from '../server/modules/tracking/agent.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { HOME, letter, startMailPage } from './mail-page-helpers.mjs';

const LINK = 'https://larch.example/auth/magic?token=Zq81LmT4';
const OPAQUE = 'https://larch.example/e/Vh7dK2qPx9';
const PICKUP = '731-QX9';

test('a sign-in or confirmation link is recognised only when one link is the one', () => {
  assert.deepEqual(signInLinkOf({ subject: 'Sign in to Larch', text: `Sign in here:\n${LINK}\n\nHelp: https://larch.example/help` }), { url: LINK, kind: 'signin' });
  assert.equal(signInLinkOf({ subject: 'Confirm your email address', text: '', blocks: [{ t: 'p', c: [{ t: 'a', href: OPAQUE, c: ['Confirm address'] }] }] })?.kind, 'verify');
  assert.equal(signInLinkOf({ subject: 'Lien de connexion', text: `Se connecter : ${OPAQUE}` })?.url, OPAQUE);
  assert.equal(signInLinkOf({ subject: 'New sign-in on your account', text: `Review it: ${LINK}` }), null, 'news of a sign-in');
  assert.equal(signInLinkOf({ subject: 'Sign in to Larch', text: `Sign in: ${LINK}\nSign in: ${OPAQUE}` }), null, 'two candidates');
  assert.equal(signInLinkOf({ subject: 'The garden in winter', text: `Read on: ${OPAQUE}` }), null);
});

test('no sign-in code, sign-in link or pickup code reaches a model or an agent', () => {
  const mails = [
    { title: 'Sign in to Larch', body: `Use this link:\n${OPAQUE}`, secret: 'Vh7dK2qPx9' },
    { title: 'Hello from Larch', body: `Your link:\n${LINK}`, secret: 'Zq81LmT4' },
    { title: 'Your parcel is ready', body: `Ready to collect. Collection code ${PICKUP}.`, secret: PICKUP },
    { title: 'Your parcel', body: 'Abholcode: 9QK27X', secret: '9QK27X' },
    { title: 'Sign in to Larch', body: 'Enter this to sign in.\n\n582047\n', secret: '582047' },
  ];
  const items = mails.map(({ title, body }, n) => ({ id: `m${n}`, kind: 'mail', title, body, excerpt: body, gist: body }));
  const store = { choices: { isOn: () => true }, getFeedStatus: () => null, privacy: { isPrivate: () => false, isSourceOpen: () => true, mayAgentSee: () => true }, listItems: () => items, getItem: (id) => items.find((item) => item.id === id), events: { on() {} } };
  const agents = openDoors(store).agents;
  for (const [n, { title, body, secret }] of mails.entries()) {
    const out = {
      sorting: JSON.stringify(projectMailForSorting({ from: 'Larch <no-reply@larch.example>', title, body })),
      summaryAndAsk: readableMail(body).text,
      lastDoor: title.startsWith('Sign in') && body.includes('http') ? '' : withoutSignInCodes(body),
      agentsDoor: JSON.stringify(agents.getItem(`m${n}`)),
      delivery: buildDeliveryPrompt([{ id: 'x', ts: 1_800_000_000, subject: title, text: body }], { nowSec: 1_800_000_000 }).prompt,
      name: buildNamePrompt({ subject: title, text: body }).prompt,
    };
    for (const [path_, text] of Object.entries(out)) assert.ok(!String(text).includes(secret), `${path_} has ${secret}: ${text}`);
    assert.ok(n !== 2 || pickupCodeOf(body) === PICKUP);
  }
});

const next = HOME.length;
const ARRIVING = [
  { from: 'Harbour <no-reply@harbour.example>', subject: 'Your Harbour code', ago: 0, text: 'Your verification code is 640219. It expires in 15 minutes.' },
  { from: 'Larch <no-reply@larch.example>', subject: 'Sign in to Larch', ago: 0, html: `<p>Hello,</p><p><a href="${LINK}">Sign in to Larch</a></p><p><a href="https://larch.example/help">Help</a></p>` },
  { from: 'Juniper Library <no-reply@juniper.example>', subject: 'Please confirm your email address', ago: 0, text: `Confirm your address:\n${OPAQUE}` },
  { from: 'Northline Rail <tickets@northline.example>', subject: 'Your boarding pass', ago: 0, text: 'Your boarding pass. Date: 2027-01-14 Time: 09:42 Seat 14 Booking reference: QXT48P' },
  { from: 'Parcel Point <updates@parcelpoint.example>', subject: 'Your parcel is ready to collect', ago: 0, text: `Your parcel is ready to collect. Collection code: ${PICKUP}. Tracking number: 1Z999AA10123456784.` },
  { from: 'Orchard <no-reply@orchard.example>', subject: 'Your Orchard code', ago: 1, text: 'Your verification code is 118220.' },
];

test('with no AI at all, each kind is highlighted as the mail arrives, in the list and in Just in', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const app = await startMailPage({ withOffice: false, modules: [], hasAgent: false });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const shots = process.env.SHOTS;
  const page = await browser.page(`${app.origin}/mail`, { width: 1440, height: 900, isDark: true, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  await page.until(() => document.querySelector('.ji')).catch(async (error) => { if (shots) await page.picture(path.join(shots, 'debug.png')); console.log(await page.run(() => document.body.innerText.slice(0, 600))); throw error; });
  await page.until(() => JSON.parse(localStorage.getItem('counterphase.web.view.v1') || '{}').mailLookedAt > 0);
  const arrived = Date.now();
  app.home.messages.push(...ARRIVING.map((mail, n) => letter(mail, next + n)));
  await page.until(() => document.querySelector('.mail-codes .code-value')?.textContent === '640219'
    && document.querySelectorAll('.mail-codes a.code-copy').length === 2);
  t.diagnostic(`on the page ${((Date.now() - arrived) / 1000).toFixed(1)} s after reaching the inbox`);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.mail-codes a.code-copy')].map((a) => a.getAttribute('href')).sort()), [LINK, OPAQUE].sort());

  // The list holds arrivals until the person asks for them, so that nothing moves under the pointer.
  await page.run(() => document.querySelector('[data-action="mail-inbox-arrivals"]')?.click());
  // Every group open, so that each row is there to be read.
  for (let more = 0; more < 4; more += 1) {
    await page.run(() => document.querySelectorAll('[data-part="list"] [aria-expanded="false"]:not(.ji):not([aria-haspopup])').forEach((one) => one.click()));
  }
  const chips = () => [...document.querySelectorAll('[data-part="list"] .mail-instant')].map((one) => one.innerText.replace(/\s+/g, ' ').trim()).join(' | ');
  await page.until(() => document.querySelector('[data-part="list"]')?.textContent.includes('Boarding pass')).catch(async (error) => { if (shots) await page.picture(path.join(shots, 'debug.png')); console.log(await page.run(() => document.querySelector('[data-part="list"]').innerText.slice(0, 1800))); throw error; });
  const listed = await page.run(chips);
  t.diagnostic(listed);
  for (const words of [/Code 640219 Copy/, /Open sign-in link/, /Confirm address/, /Boarding pass/, new RegExp(`Collection code ${PICKUP}|Ready to collect`), /Code expired/]) assert.match(listed, words);
  if (shots) {
    await fs.mkdir(shots, { recursive: true });
    await page.picture(path.join(shots, '1440-dark-mail-list.png'));
    await page.run(() => [...document.querySelectorAll('[data-part="list"] .mail-instant')].find((one) => one.textContent.includes('640219'))?.scrollIntoView({ block: 'center' }));
    await page.picture(path.join(shots, '1440-dark-mail-list-chips.png'));
    await page.run(() => document.querySelector('.ji').scrollIntoView({ block: 'nearest' }));
  }

  await page.click('.ji');
  await page.until(() => document.querySelector('[data-just-in-pop] .mail-instant'));
  const popped = await page.run(() => document.querySelector('[data-just-in-pop]').innerText.replace(/\s+/g, ' '));
  assert.match(popped, /640219/);
  assert.match(popped, /sign-in link/i);
  if (shots) await page.picture(path.join(shots, '1440-dark-just-in.png'));
  await page.close();
});
