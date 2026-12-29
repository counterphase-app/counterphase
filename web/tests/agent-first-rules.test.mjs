/**
 * Step 6: Plain-words rules (agent-first) — sends rules through askAi('rule') first;
 * parseSentence and the title-word short-circuit become offline fallback only;
 * compares agent-agrees vs offline-fallback paths for explicit rules;
 * tests fast / slow / absent / over-budget fake agent and privacy gate. Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAgentFirst, FALLBACK_NOTE, FALLBACK_TOOLTIP } from '../server/modules/ai/agent-first.mjs';
import { createJudge } from '../server/modules/rules/judge.mjs';
import { parseRuleAgentFirst, parseSentence } from '../server/modules/rules/parse.mjs';
import { describeRule } from '../src/shared/moreLess/match.js';
import { HOME } from './server-choices-helpers.mjs';
import { judging, letter, openRules, standIn, video } from './server-rules-helpers.mjs';

const NAMES = {
  sources: [{ value: 'https://harbour.example/feed', label: 'Harbour Lab' }],
  creators: ['Mia Tan', 'Sam Reed'],
  senders: ['Amazon', 'amazon.example', 'amazon', 'ShopBox', 'shopbox.example'],
};
const OPEN_VIDEO = {
  id: 'v1', kind: 'video', title: 'Knots with Mia', author: 'Mia Tan',
  sourceLabel: 'Harbour Lab', sources: ['https://harbour.example/feed'], chips: [{ label: 'Boats' }],
};

test('plain-words rules go through askAi("rule") first and cache identical requests', async () => {
  const seen = [];
  const runner = createAgentFirst({ data: { agentSortingBudget: 10 }, timeoutMs: 200 });
  const fakeAskAi = async (job, request) => {
    assert.equal(job, 'rule');
    const { text } = JSON.parse(request.prompt);
    seen.push(text);
    return { text: JSON.stringify({ sentence: 'Show me less about football' }), by: 'fake-agent' };
  };

  // Even a sentence parseSentence understands locally goes to askAi('rule') first!
  const first = await parseRuleAgentFirst('Show me less about football', { names: NAMES }, { askAi: fakeAskAi, agentFirst: runner });
  assert.equal(first.source, 'agent');
  assert.equal(first.fallback, null);
  assert.equal(seen.length, 1);
  assert.equal(describeRule(first.parsed), 'Less of football');
  assert.equal(runner.callsToday(), 1);

  // Same sentence again -> cache hit, 0 extra calls.
  const cached = await parseRuleAgentFirst('Show me less about football', { names: NAMES }, { askAi: fakeAskAi, agentFirst: runner });
  assert.equal(cached.source, 'cache');
  assert.equal(seen.length, 1);
  assert.equal(runner.callsToday(), 1);
});

test('fake agent modes for rules: fast, slow, absent, and over budget fall back immediately to parseSentence', async () => {
  let mode = 'fast';
  const runner = createAgentFirst({
    data: { agentSortingBudget: 2 },
    hasAi: () => mode !== 'absent',
    timeoutMs: 35,
  });

  const fakeAskAi = async (_job, request) => {
    if (mode === 'slow') {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 400);
        request.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    }
    const { text } = JSON.parse(request.prompt);
    return { text: JSON.stringify({ sentence: text }), by: 'fake-agent' };
  };

  // 1. Fast agent (call 1 of 2)
  const fast = await parseRuleAgentFirst('less of Harbour Lab', { names: NAMES }, { askAi: fakeAskAi, agentFirst: runner });
  assert.equal(fast.source, 'agent');
  assert.equal(fast.fallback, null);
  assert.equal(describeRule(fast.parsed), 'Less of Harbour Lab');

  // 2. Slow agent -> timeout -> immediate parseSentence fallback (call 2 of 2)
  mode = 'slow';
  const slow = await parseRuleAgentFirst('never show me videos from Harbour Lab', { names: NAMES }, { askAi: fakeAskAi, agentFirst: runner });
  assert.equal(slow.source, 'fallback');
  assert.equal(slow.fallback.reason, 'slow');
  assert.equal(slow.fallback.note, FALLBACK_NOTE);
  assert.equal(slow.fallback.tooltip, FALLBACK_TOOLTIP);
  assert.equal(describeRule(slow.parsed), 'Never videos from Harbour Lab');

  // 3. Over budget (2 of 2 spent) -> immediate parseSentence fallback with 0 calls
  mode = 'fast';
  const over = await parseRuleAgentFirst('more about boats', { names: NAMES }, { askAi: () => assert.fail('over budget must not call agent'), agentFirst: runner });
  assert.equal(over.source, 'fallback');
  assert.equal(over.fallback.reason, 'budget');
  assert.equal(over.fallback.note, FALLBACK_NOTE);
  assert.equal(over.fallback.budgetUsedUp, true);
  assert.equal(describeRule(over.parsed), 'More of boats');

  // 4. Absent agent -> immediate parseSentence fallback with 0 calls
  const absentRunner = createAgentFirst({ hasAi: () => false, data: { agentSortingBudget: 10 } });
  const absent = await parseRuleAgentFirst('less about football', { names: NAMES }, { askAi: () => assert.fail('absent must not call agent'), agentFirst: absentRunner });
  assert.equal(absent.source, 'fallback');
  assert.equal(absent.fallback.reason, 'absent');
  assert.equal(absent.fallback.note, FALLBACK_NOTE);
  assert.equal(describeRule(absent.parsed), 'Less of football');
});

test('explicit rules behave identically when the agent agrees vs offline parseSentence + title-word fallback', async () => {
  const sentences = [
    'Show me less of this channel unless it’s this presenter.',
    'Don’t show me email from Amazon unless it’s an order update.',
    'less of Harbour Lab',
    'Never show me videos from Harbour Lab',
    'Fewer articles about politics',
    'hide videos longer than 40 minutes',
    'Show me less long podcasts',
    'Please don’t show me posts by Sam Reed',
    'More about boats',
    'less of Harbour Lab unless it is longer than 1 hour',
  ];

  // Compare parse outputs between agent-agrees path and offline fallback path
  const runner = createAgentFirst({ data: { agentSortingBudget: 50 }, timeoutMs: 200 });
  const agreeingAskAi = async (_job, request) => {
    const { text } = JSON.parse(request.prompt);
    return { text: JSON.stringify({ sentence: text }), by: 'agreeing-agent' };
  };

  for (const sentence of sentences) {
    const known = { names: NAMES, item: OPEN_VIDEO };
    const agentOut = await parseRuleAgentFirst(sentence, known, { askAi: agreeingAskAi, agentFirst: runner });
    const offlineOut = parseSentence(sentence, known);
    assert.equal(agentOut.source, 'agent', sentence);
    assert.deepEqual(agentOut.parsed, offlineOut, `parsed rule matches offline fallback: ${sentence}`);
    assert.equal(describeRule(agentOut.parsed), describeRule(offlineOut), sentence);
  }

  // Compare judge decisions on an explicit rule with `unless.words` when agent agrees vs offline fallback!
  const rule = {
    id: 'r-order', at: 1000, changedAt: 1000, origin: 'words', effect: 'never',
    what: [{ by: 'format', value: 'mail' }, { by: 'sender', value: 'ShopBox' }],
    unless: { text: 'order update', words: ['order', 'delivery'] },
  };
  const realOrder = { id: 'm1', kind: 'mail', sender: 'post@shopbox.example', author: 'ShopBox <post@shopbox.example>', title: 'Your order has shipped', body: 'Order #42 is on its way.' };
  const promoSpam = { id: 'm2', kind: 'mail', sender: 'post@shopbox.example', author: 'ShopBox <post@shopbox.example>', title: 'Deals of the week', body: 'Save 20% today.' };

  // Agent path (online, agent agrees that m1 is an order update and m2 is not)
  const verdicts = new Map([
    ['order update:m1', { answer: 'yes', sure: true, at: 2000 }],
    ['order update:m2', { answer: 'no', sure: true, at: 2000 }],
  ]);
  const onlineJudge = createJudge((q, id) => verdicts.get(`${q}:${id}`), { isOffline: () => false });
  // Offline fallback path (no verdicts yet, title-word short-circuit handles m1)
  const offlineJudge = createJudge(() => undefined, { isOffline: () => true });

  // For realOrder: both paths agree the rule does NOT hide it (exception holds)!
  assert.equal(onlineJudge.apply(rule, realOrder).holds, false);
  assert.equal(offlineJudge.apply(rule, realOrder).holds, false);
  // For promoSpam: agent hides it once sure; offline stays safe (does not wrongly hide without verdict).
  assert.equal(onlineJudge.apply(rule, promoSpam).holds, true);
  assert.equal(offlineJudge.apply(rule, promoSpam).holds, false);
});

test('title-word short-circuit is offline fallback only: online agent decides first even when title contains keyword', () => {
  const rule = {
    id: 'r-order', at: 1000, changedAt: 1000, origin: 'words', effect: 'never',
    what: [{ by: 'format', value: 'mail' }, { by: 'sender', value: 'ShopBox' }],
    unless: { text: 'order update', words: ['order'] },
  };
  // Misleading promo mail that contains the word "order" in the title!
  const misleadingPromo = {
    id: 'm-promo', kind: 'mail', sender: 'post@shopbox.example', author: 'ShopBox <post@shopbox.example>',
    title: 'Order now and save 50%', body: 'Limited time sale on everything.',
  };

  // 1. Online with no verdict yet -> waits for the agent instead of short-circuiting on the title word!
  const waitingJudge = createJudge(() => undefined, { isOffline: () => false });
  assert.equal(waitingJudge.apply(rule, misleadingPromo).isWaiting, true);
  assert.equal(waitingJudge.questions(rule, misleadingPromo).length, 1);

  // 2. Online once agent judges "no" (not an order update) -> agent decision wins and hides the spam!
  const agentJudge = createJudge(() => ({ answer: 'no', sure: true, at: 2000 }), { isOffline: () => false });
  assert.equal(agentJudge.apply(rule, misleadingPromo).holds, true);

  // 3. Offline fallback (absent / over budget / slow) -> title-word short-circuit protects the item!
  const offlineJudge = createJudge(() => undefined, { isOffline: () => true });
  const offlineRes = offlineJudge.apply(rule, misleadingPromo);
  assert.equal(offlineRes.holds, false);
  assert.equal(offlineRes.isWaiting, false);
});

test('privacy gate: private names, private open item, and No AI items never call askAi("rule") or askAi("judge")', async (t) => {
  let called = 0;
  const neverAsk = async () => { called += 1; throw new Error('must not be called'); };

  // 1. Sentence naming someone from private mail -> never calls askAi('rule').
  const privNameRes = await parseRuleAgentFirst(
    'Never show me email from DrClinic unless it is urgent',
    { names: NAMES },
    { askAi: neverAsk, privateNames: { areIn: (text) => /drclinic/i.test(text) } },
  );
  assert.equal(privNameRes.source, 'private-local');
  assert.equal(called, 0);

  // 2. Open item marked private or No AI -> never calls askAi('rule').
  for (const flag of [{ private: { by: 'item' } }, { noAi: true }, { ai: 'none' }]) {
    const res = await parseRuleAgentFirst(
      'less of this channel',
      { names: NAMES, item: { ...OPEN_VIDEO, ...flag } },
      { askAi: neverAsk },
    );
    assert.equal(res.source, 'private-local');
    assert.equal(called, 0);
  }

  // 3. Judge never queues private or No AI items for agent; title-word check runs strictly locally.
  const rule = {
    id: 'r-priv', at: 1000, changedAt: 1000, origin: 'words', effect: 'never',
    what: [{ by: 'format', value: 'mail' }, { by: 'sender', value: 'ShopBox' }],
    unless: { text: 'order update', words: ['order'] },
  };
  const onlineJudge = createJudge(() => undefined, { isOffline: () => false });
  for (const privFlag of [{ private: { by: 'account' } }, { noAi: true }, { ai: 'none' }]) {
    const orderMail = { id: 'p1', kind: 'mail', sender: 'post@shopbox.example', title: 'Your order shipped', ...privFlag };
    const promoMail = { id: 'p2', kind: 'mail', sender: 'post@shopbox.example', title: 'Big sale today', ...privFlag };
    assert.deepEqual(onlineJudge.questions(rule, orderMail), []);
    assert.deepEqual(onlineJudge.questions(rule, promoMail), []);
    assert.equal(onlineJudge.apply(rule, orderMail).holds, false, 'private title-word stays locally');
    assert.equal(onlineJudge.apply(rule, promoMail).holds, true, 'private non-matching mail hidden locally');
  }

  // 4. End-to-end server check: private mail account rule never hits AI, open mail account hits AI first.
  const ai = standIn({
    rule: ({ text }) => ({ sentence: text }),
    judge: judging(({ title }) => (/shipped/i.test(title) ? 'yes' : 'no')),
  });
  const mails = [[HOME, [
    letter('1', { title: 'Your order shipped', sender: 'post@privateshop.example', author: 'PrivateShop <post@privateshop.example>' }),
  ]]];
  const app = await openRules(t, { ai, mails, videos: [video(1)] });
  await app.call('draft', { text: 'Never show me email from PrivateShop unless it is an order update', words: ['order'] });
  assert.equal(ai.of('rule').length, 0, 'private sender name blocked before askAi("rule")');
  assert.equal(ai.of('judge').length, 0, 'private mail never sent to askAi("judge")');
});
