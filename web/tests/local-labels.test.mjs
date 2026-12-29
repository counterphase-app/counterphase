/** Unit tests for L5 local labels: privacy gate, quote/signature stripping, local rules, explicit rules, and local-model answer validation. */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildLocalLabelPrompt,
  canLabelItem,
  classifyByRules,
  isSensitiveLabel,
  LOCAL_LABELS,
  normaliseRuleValue,
  readLocalLabelAnswer,
  stripQuotedAndSignature,
} from '../server/modules/ai/local-labels.mjs';

test('stripQuotedAndSignature removes quoted replies, forward blocks, RFC signatures, mobile footers and sign-offs', () => {
  const withQuote = [
    'Please review the quarterly roadmap before Friday.',
    '',
    'On Tue, 15 Dec 2026 at 09:00, Dr Sam Patel <sam@clinic.example.com> wrote:',
    '> Your blood test and prescription are ready at the hospital pharmacy.',
    '> Invoice #901 for £120 is attached.',
  ].join('\n');
  assert.equal(stripQuotedAndSignature(withQuote), 'Please review the quarterly roadmap before Friday.');

  const withSig = [
    'See you at 10am for the stand-up.',
    '',
    '-- ',
    'Alex Reed',
    'Head of Finance & Medical Compliance',
    'Bank & Hospital Advisory Group',
  ].join('\n');
  assert.equal(stripQuotedAndSignature(withSig), 'See you at 10am for the stand-up.');

  const withSignoff = [
    'Can you check the sprint planning notes?',
    '',
    'Best regards,',
    'Jordan Lee',
    'Director of Tax & Payroll',
  ].join('\n');
  assert.equal(stripQuotedAndSignature(withSignoff), 'Can you check the sprint planning notes?');

  const withMobile = [
    'Picking up milk on the way back.',
    '',
    'Sent from my iPhone',
  ].join('\n');
  assert.equal(stripQuotedAndSignature(withMobile), 'Picking up milk on the way back.');

  const withOutlook = [
    'Thanks for sending the agenda.',
    '',
    'From: billing@bank.example.com',
    'Sent: Monday, 14 December 2026 11:00',
    'Subject: Monthly bank statement and invoice',
    'Your mortgage direct debit is due.',
  ].join('\n');
  assert.equal(stripQuotedAndSignature(withOutlook), 'Thanks for sending the agenda.');
});

test('classifyByRules ignores quoted replies and signatures so old thread text cannot distort labels', () => {
  const mail = {
    id: 'src-m1',
    kind: 'mail',
    sourceId: 'mail:personal',
    sourceLabel: 'Personal',
    title: 'Re: Quick question',
    author: 'Sam <sam@example.com>',
    body: [
      'Sounds good, see you tomorrow.',
      '',
      'On 14 Dec 2026, Billing <billing@bank.example.com> wrote:',
      '> Monthly bank statement and mortgage invoice payment due.',
      '',
      '-- ',
      'Dr Sam, Hospital Clinic',
    ].join('\n'),
  };
  const result = classifyByRules(mail);
  assert.equal(result.label, 'unknown');
});

test('classifyByRules applies account context, subject, new body text, and explicit person rules', () => {
  const workByAccount = classifyByRules({
    id: 'src-w1',
    kind: 'mail',
    sourceId: 'mail:work',
    sourceLabel: 'Work',
    title: 'Weekly sync meeting',
    body: 'Please bring your deliverable updates.',
  });
  assert.equal(workByAccount.label, 'work');
  assert.equal(workByAccount.action, 'rule');
  assert.ok(workByAccount.confidence >= 0.65);

  // Fault 6: an account named "Office" or "Work" must NOT label personal mail as Work without content evidence.
  for (const personal of [
    { id: 'p-supper', title: 'Friday supper?', body: 'Yes, count me in! Should I bring dessert or a bottle of wine?' },
    { id: 'p-lunch', title: 'Lunch with Mum - Aster Library', body: 'Could you confirm by tomorrow if you can bring soup?' },
    { id: 'p-walk', title: 'A photo from our walk - Fernhill', body: 'The rowan trees have turned red. I took the long loop with Finch.' },
    { id: 'p-keys', title: 'Re: The flat keys', body: 'Got them, thanks. All sorted, I will drop them back next week.' },
  ]) {
    const res = classifyByRules({
      ...personal,
      kind: 'mail',
      sourceId: 'mail:office',
      sourceLabel: 'Office',
      folder: 'INBOX',
    });
    assert.equal(res.label, 'unknown', `${personal.title} in Office account must not be labelled work`);
    assert.equal(res.ambiguous, false);
  }

  const moneyMail = classifyByRules({
    id: 'src-money1',
    kind: 'mail',
    sourceId: 'mail:home',
    sourceLabel: 'Home',
    title: 'Monthly bank statement and invoice #44',
    body: 'Your direct debit payment due is £85.00.',
  });
  assert.equal(moneyMail.label, 'money');
  assert.equal(moneyMail.action, 'rule');

  const healthFeed = classifyByRules({
    id: 'feed-h1',
    kind: 'reading',
    feedUrl: 'https://healthnews.example.com/rss',
    sourceLabel: 'Daily Health',
    title: 'NHS vaccination clinic and blood test guidance',
    body: 'New clinic appointment booking and repeat prescription guidance.',
  });
  assert.equal(healthFeed.label, 'health');
  assert.equal(healthFeed.action, 'rule');

  // Explicit person rule overrides automatic heuristics, with sender beating domain.
  const rules = [
    { id: 'r-domain', matchType: 'domain', value: 'example.com', label: 'work', createdAt: 10 },
    { id: 'r-sender', matchType: 'sender', value: 'claire@example.com', label: 'family', createdAt: 20 },
  ];
  const fromClaire = classifyByRules(
    {
      id: 'src-f1',
      kind: 'mail',
      sourceId: 'mail:home',
      sourceLabel: 'Home',
      title: 'Invoice and sprint planning',
      author: 'Claire <claire@example.com>',
      body: 'Monthly bank statement.',
    },
    { rules },
  );
  assert.equal(fromClaire.label, 'family');
  assert.equal(fromClaire.action, 'person-rule');
  assert.equal(fromClaire.confidence, 1);
  assert.equal(fromClaire.ruleId, 'r-sender');
  assert.equal(fromClaire.ambiguous, false);

  // Domain rule works on feed URLs too.
  const fromDomainFeed = classifyByRules(
    {
      id: 'feed-d1',
      kind: 'reading',
      feedUrl: 'https://blog.example.com/rss',
      url: 'https://blog.example.com/post-1',
      title: 'A quiet afternoon',
      body: 'Walking by the river.',
    },
    { rules },
  );
  assert.equal(fromDomainFeed.label, 'work');
  assert.equal(fromDomainFeed.action, 'person-rule');
  assert.equal(fromDomainFeed.ruleId, 'r-domain');
});

test('canLabelItem privacy gate fails closed on private items, No AI accounts, notes, events and missing data', () => {
  const openPrivacy = {
    isPrivate: (id) => id === 'priv-1',
    aiOf: (source) => (source === 'mail:open' ? 'agent' : 'none'),
    isSourceOpen: (key) => key === 'mail:open' || key === 'https://open.example.com/rss',
  };
  const openDoor = {
    getItem: (id) => (id === 'hidden-door' ? null : { id }),
    seesSource: (key) => key === 'mail:open' || key === 'https://open.example.com/rss',
  };

  assert.equal(canLabelItem({ id: 'm-ok', kind: 'mail', sourceId: 'mail:open' }, { privacy: openPrivacy, door: openDoor }), true);
  assert.equal(canLabelItem({ id: 'f-ok', kind: 'reading', feedUrl: 'https://open.example.com/rss' }, { privacy: openPrivacy, door: openDoor }), true);

  // Private item
  assert.equal(canLabelItem({ id: 'priv-1', kind: 'mail', sourceId: 'mail:open' }, { privacy: openPrivacy, door: openDoor }), false);
  assert.equal(canLabelItem({ id: 'm-ok', kind: 'mail', sourceId: 'mail:open', private: { by: 'item' } }, { privacy: openPrivacy, door: openDoor }), false);
  // No AI account
  assert.equal(canLabelItem({ id: 'm-noai', kind: 'mail', sourceId: 'mail:closed' }, { privacy: openPrivacy, door: openDoor }), false);
  // Missing sourceId / uncertain
  assert.equal(canLabelItem({ id: 'm-missing', kind: 'mail' }, { privacy: openPrivacy, door: openDoor }), false);
  assert.equal(canLabelItem({ id: 'f-missing', kind: 'reading' }, { privacy: openPrivacy, door: openDoor }), false);
  // Unsupported kinds (note, event, unknown)
  assert.equal(canLabelItem({ id: 'note-1', kind: 'note' }, { privacy: openPrivacy, door: openDoor }), false);
  assert.equal(canLabelItem({ id: 'ev-1', kind: 'event', sourceId: 'mail:open' }, { privacy: openPrivacy, door: openDoor }), false);
  assert.equal(canLabelItem({ id: 'x-1', kind: 'weird', feedUrl: 'https://open.example.com/rss' }, { privacy: openPrivacy, door: openDoor }), false);
  // Not visible through agents door
  assert.equal(canLabelItem({ id: 'hidden-door', kind: 'reading', feedUrl: 'https://open.example.com/rss' }, { privacy: openPrivacy, door: openDoor }), false);
  // Missing gate or throwing privacy fails closed
  assert.equal(canLabelItem({ id: 'm-ok', kind: 'mail', sourceId: 'mail:open' }), false);
  assert.equal(canLabelItem({ id: 'm-ok', kind: 'mail', sourceId: 'mail:open' }, { privacy: { isPrivate: () => { throw new Error('boom'); } }, door: openDoor }), false);
});

test('normaliseRuleValue validates sender and domain rules strictly', () => {
  assert.equal(normaliseRuleValue('sender', ' Claire <Claire@Example.COM> '), 'claire@example.com');
  assert.equal(normaliseRuleValue('domain', 'https://www.Bank.Example.com/path'), 'bank.example.com');
  assert.equal(normaliseRuleValue('domain', '@Clinic.Example.org'), 'clinic.example.org');

  assert.throws(() => normaliseRuleValue('sender', 'not-an-email'), { code: 'invalid_request' });
  assert.throws(() => normaliseRuleValue('domain', 'localhost'), { code: 'invalid_request' });
  assert.throws(() => normaliseRuleValue(/** @type {any} */ ('keyword'), 'bank'), { code: 'invalid_request' });
});

test('local model prompt strips URLs and answer parser validates labels and confidence strictly', () => {
  const prompt = buildLocalLabelPrompt([
    { kind: 'mail', account: 'Personal', subject: 'Check https://secret.example.com/a', text: 'See https://evil.example.com/x for details.' },
  ]);
  assert.ok(!prompt.includes('https://'));
  assert.ok(!prompt.includes('src-'));

  const okAnswer = JSON.stringify({
    items: [
      { n: 1, label: 'work', confidence: 0.84 },
      { n: 2, label: 'health', confidence: 0.45 },
      { n: 3, label: 'invalid-label', confidence: 0.9 },
    ],
  });
  const parsed = readLocalLabelAnswer(okAnswer, 3);
  assert.deepEqual(parsed[0], { label: 'work', confidence: 0.84 });
  assert.deepEqual(parsed[1], { label: 'unknown', confidence: 0 });
  assert.equal(parsed[2], null);

  assert.deepEqual(LOCAL_LABELS, ['work', 'family', 'money', 'health', 'unknown']);
  assert.equal(isSensitiveLabel('health'), true);
  assert.equal(isSensitiveLabel('money'), true);
  assert.equal(isSensitiveLabel('family'), true);
  assert.equal(isSensitiveLabel('work'), false);
  assert.equal(isSensitiveLabel('unknown'), false);
});
