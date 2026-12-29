/**
 * Everything that may be sent to an AI. Each job says which door its items come through, and only `createSender` asks
 * a model. So a new job can't forget the door, and everything that was asked is counted.
 */
import { BUDGET_EXHAUSTED_NOTE } from '../../../src/shared/agentFirst.js';
import { talkInSteps } from '../ask/steps.mjs';
import { isItemOpenForAgent } from './agent-first.mjs';
import { AiError, failureReason } from './errors.mjs';
import { withoutSignInCodes } from '../../sign-in-codes.mjs';

/**
 * What a person can give an AI of its own, in the order of Settings. A use is shown once a job of this version belongs to it.
 * Without a choice of its own it follows the main AI.
 */
export const USES = Object.freeze(['sorting', 'brief', 'ask', 'search', 'writing', 'speech']);
export const ROLES = Object.freeze(['sorting', 'intelligence']);
export const ORIGINS = Object.freeze(['automatic', 'direct-person', 'agent', 'unknown']);

export const isAutomatic = (origin) => origin !== 'direct-person';

/**
 * Determine a call's origin from the door it entered through and any claimed origin.
 * @param {{ door?: string, claimed?: string }} [input]
 */
export function originFor({ door, claimed } = {}) {
  if (door === 'agents') return 'agent';
  if (door === 'person' && claimed === 'direct-person') return 'direct-person';
  if (claimed === 'automatic') return 'automatic';
  return 'unknown';
}

/**
 * `door` is always `agents`. `use` is one of USES, `role` is one of ROLES, and `about` says what is sent.
 * Mail is only in the jobs that say so, and only from an account that the person opened. Notes are in none. See SENT_KINDS.
 * `isBackground`: it rests while the AI only works on what the person opens.
 * `localOnly`: must only ever run on a local model (llama.cpp, Ollama or LM Studio on this computer), never the cloud.
 * @type {Readonly<Record<string, { door: 'agents', use?: string, role: 'sorting' | 'intelligence', isBackground?: boolean, localOnly?: boolean, about: string }>>}
 */
export const JOBS = Object.freeze({
  read: { door: 'agents', use: 'sorting', role: 'sorting', about: 'Public items of the feed, for a score, a summary and a reason. With the topics of the person, sources they often or seldom open, and names of subjects that items from two sources had' },
  forYou: { door: 'agents', use: 'sorting', role: 'sorting', about: 'Unread public feed items, with your topics, goals and reading habits, to pick more for you when earlier picks are read or done.' },
  localLabels: { door: 'agents', use: 'sorting', role: 'sorting', isBackground: true, localOnly: true, about: 'Unclear mail and feed items from permitted accounts, handled only by a local model already set up on this computer to choose a label (work, family, money, health or unknown). Never sent to the cloud.' },
  feedLabels: { door: 'agents', use: 'sorting', role: 'sorting', isBackground: true, about: 'Public feed items that were sorted with a rank only: source, title and the first lines, for what each is about (one of your topics, one to three subjects and the kind of story), so that learning can tell them apart. After sorting and the Brief, within your daily requests. Never mail' },
  mail: { door: 'agents', use: 'sorting', role: 'sorting', isBackground: true, about: 'Recent mail of the inbox, only from accounts that the person opened for their agent: sender, subject and text, for its place in the list, what is asked and by when, and short replies. Never private mail' },
  mailReply: { door: 'agents', use: 'brief', role: 'intelligence', about: 'One shared inbox message, the person’s instructions and, when they change it, their draft' },
  itemSummary: { door: 'agents', role: 'intelligence', about: 'Article text and messages from shared accounts for a short summary and takeaways. Never private items or mail from private accounts.' },
  itemLonger: { door: 'agents', role: 'intelligence', about: 'The same text of one item, when the person presses Longer, for one or two paragraphs and up to five takeaways. A transcript only with a local model. Never private items or mail from private accounts.' },
  itemNote: { door: 'agents', role: 'intelligence', about: 'The same text of one item with its source and author, when the person asks for a detailed note to keep. A transcript only with a local model. Never private items or mail from private accounts.' },
  sourceWeek: { door: 'agents', role: 'intelligence', isBackground: true, about: 'For each favourite with new items in Catch up, the titles, times and short summaries or descriptions of its items of the last week, for one or two sentences on what it has been saying and the new items most worth your time. No names of sources. Never full text, private items or anything from a favourite with a private item that week.' },
  mailSummary: { door: 'agents', use: 'brief', role: 'intelligence', about: 'One conversation of the inbox that the person asked to summarise, under the same conditions' },
  translate: { door: 'agents', role: 'intelligence', about: 'Text from one shared item when you ask for a translation. Never private items.' },
  reason: { door: 'agents', use: 'sorting', role: 'intelligence', about: 'One item, also a mail, on which the person clicked More or Less like this, for the likely reason' },
  judge: { door: 'agents', use: 'sorting', role: 'intelligence', about: 'Items, also mail, and the words of one rule or its exception, for yes, no or unsure' },
  rule: { door: 'agents', use: 'sorting', role: 'intelligence', about: 'A sentence of the person, without items, to say it in a form that Counterphase knows' },
  event: { door: 'agents', use: 'sorting', role: 'sorting', about: 'A line that the person typed for a calendar that is open to AI, without items, to read its day and time' },
  ask: { door: 'agents', use: 'ask', role: 'intelligence', about: 'What the person asks their agent, with the items on the screen and those that it opens or finds for the answer. Feed items, notes and reminders, and mail and events only from accounts that the person opened for their agent. Never anything private. Of Claude Code on a Mac also what it remembers about the person itself, while that is switched on' },
  search: { door: 'agents', use: 'search', role: 'intelligence', about: 'What the person typed in Find, first alone for other words, and then with at most 24 possible matches: title, source, date, the first lines and what the person did with it. Feed items, and mail and events only from accounts that the person opened for their agent. Never notes, highlights, reminders or anything private' },
  trending: { door: 'agents', use: 'sorting', role: 'intelligence', isBackground: true, about: 'Headlines and sources of feed items that share a word, to say whether they are about one subject and to name it' },
  brief: { door: 'agents', use: 'brief', role: 'intelligence', isBackground: true, about: 'Three personal editions daily using eligible titles, short summaries, sources and event times, the names of trending topics, and whether an item is from a favourite (never the list). Mail and events only from accounts that the person opened for their agent, and never notes' },
  tracking: { door: 'agents', use: 'sorting', role: 'sorting', isBackground: true, about: 'Recent mail from accounts you’ve shared with your agent, to find deliveries: carrier, tracking number, expected day and what you bought. Never private mail.' },
  setupProbe: { door: 'agents', use: 'ask', role: 'intelligence', about: 'A fixed readiness challenge with no personal content or tools.' },
  speech: { door: 'agents', use: 'speech', role: 'intelligence', about: 'A dictated sentence that you allowed to be tidied, only with a local model or a key that answers quickly. Never private or No AI fields' },
});

export const useOf = (job) => JOBS[job]?.use || (USES.includes(job) ? job : 'sorting');
export const roleOf = (job) => JOBS[job]?.role || 'sorting';

/**
 * Split one `read` job into its two passes. The ranking pass stays `role: 'sorting'`, and the opened-item
 * summary pass is `mailSummary`, which has `role: 'intelligence'`. Other jobs are returned as they are.
 * This keeps the `JOBS` table small: no extra keys are needed to route the two passes apart.
 * @param {string} job
 * @param {{ needsSummary?: boolean }} [options]
 */
export function splitReadJob(job, { needsSummary = false } = {}) {
  if (job === 'read' && needsSummary) return { job: 'mailSummary', role: roleOf('mailSummary'), use: useOf('mailSummary') };
  return { job, role: roleOf(job), use: useOf(job) };
}

export const usesNow = () => USES.filter((use) => Object.keys(JOBS).some((job) => useOf(job) === use));
export const DAILY_LIMIT_MESSAGE = BUDGET_EXHAUSTED_NOTE;

/** @param {import('./index.mjs').Desk} desk */
export function createSender({ doors, abort, meter, allowance, data, limits, lanes }) {
  /**
   * @param {string} job   One of JOBS
   * @param {{ ask: Function }} ai
   * @param {{ ids: string[], systemPrompt: string, prompt: string, schema?: object, signal?: AbortSignal, timeoutMs?: number, talk?: Talk, onDispatch?: (label: string, provider: object) => void, canDispatch?: () => boolean, origin?: string, share?: 'fresh' | 'catchUp', ledgerAs?: string }} request   `ids` are of every item in the
   *   prompt. `schema` is the form of the answer, for an AI that can be held to it. `signal` stops it. With `talk` it has the tools of Ask
   */
  async function dispatch(job, ai, { ids, systemPrompt: givenSystemPrompt, prompt: givenPrompt, schema, signal, timeoutMs, maxAnswerTokens, talk, onDispatch, canDispatch, origin = 'unknown', share, ledgerAs, experience = false, roleOverride, priorityMail = false, onAttempt, isAsked = !isAutomatic(origin) }) {
    abort.signal.throwIfAborted();
    // The last door before a model: no sign-in code goes out, whichever path its text took (see sign-in-codes.mjs).
    const systemPrompt = withoutSignInCodes(givenSystemPrompt);
    const prompt = withoutSignInCodes(givenPrompt);
    const door = doors[JOBS[job]?.door];
    if (JOBS[job]?.door !== 'agents' || !door) throw new Error(`The job “${job}” does not say which door it uses.`);
    // Local-only jobs can never reach a cloud model or non-local provider.
    if (JOBS[job]?.localOnly && !ai?.isLocal) throw new AiError('attention', 'Local labels only use a local model on this computer.');
    const automaticSorting = isAutomatic(origin) && (job === 'read' || job === 'mail' || job === 'feedLabels');
    const checkItems = () => {
      const allowed = (id) => automaticSorting
        ? isItemOpenForAgent(door.getItem(id), { door })
        : door.getItem(id) || door.getGone?.(id);
      if (!ids.every(allowed)) throw new AiError('withdrawn', 'An item is no longer there.');
    };
    // Something can have become private since the prompt was made.
    checkItems();
    const options = { job, experience, roleOverride, isAsked };
    const checkAvailable = (metered = false) => {
      if (automaticSorting && data && data.mode !== 'background') throw new AiError('withdrawn', 'Automatic sorting is paused.');
      const pause = limits?.blockedBy(ai, { ...options, metered });
      if (pause) throw new AiError(pause.until === null ? 'attention' : 'limit', pause.message, { until: pause.until ?? undefined, reason: pause.reason, usagePause: pause.usagePause });
    };
    const stop = signal ? AbortSignal.any([abort.signal, signal]) : abort.signal;
    const meta = { job, role: experience ? 'experience' : roleOf(job), origin, ...(priorityMail ? { priorityMail } : {}), ...(share !== undefined ? { share } : {}), ...(ledgerAs ? { ledgerAs } : {}) };
    /** Counted before it is sent. */
    async function counted(size, work) {
      if (!isAsked) await meter?.refresh?.(ai);
      checkAvailable();
      if (canDispatch && !canDispatch()) throw new AiError('withdrawn', 'The review changed before it could be sent.');
      const slot = allowance ? allowance.reserve(meta, ai) : null;
      if (slot && !slot.ok) throw new AiError('limit', DAILY_LIMIT_MESSAGE, { daily: true, reason: slot.fair ? 'fair' : slot.reason, pool: slot.pool || 'subscription', ...(Number.isFinite(slot.resumesAt) ? { until: slot.resumesAt } : {}) });
      if (slot) onAttempt?.(slot.id);
      let settle;
      try {
        try {
          settle = await meter?.begin?.(ai, useOf(job), size, meta);
        } catch (err) {
          if (err?.reason === 'credit') limits?.pauseAfter?.(ai, err, options);
          throw err;
        }
        if (job === 'brief' || job === 'mail' || job === 'read' || job === 'feedLabels' || job === 'setupProbe' || ['itemSummary', 'itemLonger', 'itemNote', 'sourceWeek'].includes(job)) stop.throwIfAborted();
        checkAvailable(true);
        // Metering may wait for a write while the person changes privacy choices.
        checkItems();
        if (canDispatch && !canDispatch()) throw new AiError('withdrawn', 'The review changed before it could be sent.');
        if (experience || job === 'mail' || job === 'brief') onDispatch?.(ai.label, ai);
        const before = limits?.inLane?.(ai, options);
        let answer;
        try {
          answer = await work();
          limits?.answered?.(ai, options, before);
        } catch (err) {
          if (err instanceof AiError) limits?.pauseAfter?.(ai, err, options);
          throw err;
        }
        settle?.(answer);
        if (slot) allowance.settle(slot.id, { outcome: 'answered', tokens: answer?.tokens, cost: answer?.cost, usage: answer?.usage, model: answer?.model || ai.model, provider: ai.account });
        return answer;
      } catch (err) {
        settle?.(null, err);
        // A rate-limit or overload answer narrows the CLI to one lane for a while.
        if (automaticSorting) lanes?.noteProblem(ai, err);
        if (slot) {
          const outcome = err?.name === 'AbortError' || err?.name === 'TimeoutError' ? 'unknown' : 'failed';
          allowance.settle(slot.id, { outcome, reason: failureReason(err, { signal }) });
        }
        throw err;
      }
    }
    const one = (question) => counted(question.systemPrompt.length + question.prompt.length, () => ai.ask({ ...question, signal: stop }));
    if (!talk) return one({ systemPrompt, prompt, schema, ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(maxAnswerTokens ? { maxAnswerTokens } : {}) });
    if (ai.talk) return counted(systemPrompt.length + prompt.length, () => ai.talk({ systemPrompt, prompt, talk, signal: stop }));
    return talkInSteps(one, { systemPrompt, prompt, talk, codex: ai.account === 'codex' });
  }

  const pending = new Set();
  const send = (...args) => {
    const work = dispatch(...args);
    pending.add(work);
    const finish = () => pending.delete(work);
    void work.then(finish, finish);
    return work;
  };
  send.finished = () => Promise.allSettled(pending);
  return send;
}

/** @typedef {{ tools: import('../ask/endpoint.mjs').Tool[], onText: (text: string) => void }} Talk   Each tool reads through the agents' door itself */
/** @typedef {{ ids: string[], systemPrompt: string, prompt: string, schema?: object, signal?: AbortSignal, timeoutMs?: number, talk?: Talk, origin?: string, canDispatch?: () => boolean }} Request */

/** The person waits for these, so they go on when the background has to stop. */
const ASKED = ['ask', 'search', 'writing', 'speech'];

/**
 * For a job that needs one answer: picks the AI that the person chose, and the backup when that one can't answer and
 * nothing was paid. Sorting has its own way, because it also marks what was sent. See calls.mjs.
 * @param {import('./index.mjs').Desk} desk
 */
export function createAsk(desk) {
  /**
   * @param {string} job
   * @param {Request | ((ai: { staysLocal: boolean, key: string, talk?: Function }) => Request)} request   A function when the question depends on who gets it
   * @param {{ isAsked?: boolean, triesAgain?: boolean, fallbackOnError?: boolean, origin?: string, share?: 'fresh' | 'catchUp', roleOverride?: 'sorting' | 'intelligence', ledgerAs?: string, choice?: object }} [options]   `choice`: see ask-models.mjs. `triesAgain`: once, also when something went wrong a moment ago
   * @returns {Promise<{ text: string, by: string, model?: string }>} `by` is the AI that answered. Throws an AiError with a plain message
   */
  return async function ask(job, request, { isAsked = ASKED.includes(useOf(job)), triesAgain = false, fallbackOnError = false, origin, share, roleOverride, ledgerAs, choice } = {}) {
    const tried = new Set();
    let fallback;
    for (let isFirst = true; ; isFirst = false) {
      const limitsOptions = { job, isAsked, triesAgain: triesAgain && isFirst, roleOverride, ...(choice ? { choice } : {}) };
      if (!isAsked && desk.meter?.refresh) {
        for (const provider of desk.limits.candidates(job, limitsOptions)) await desk.meter.refresh(provider);
      }
      const ai = fallback || desk.limits.provider(job, limitsOptions);
      tried.add(ai?.key);
      if (!ai?.supported) throw new AiError('attention', JOBS[job]?.localOnly ? 'No local model is set up on this computer.' : 'Counterphase needs an AI. Choose one in Settings.', { reason: 'no_sorter' });
      if (JOBS[job]?.localOnly && !ai.isLocal) throw new AiError('attention', 'Local labels only use a local model on this computer.');
      const pause = desk.limits.blockedBy(ai, limitsOptions);
      if (pause) throw new AiError(pause.until === null ? 'attention' : 'limit', pause.message, { until: pause.until ?? undefined, reason: pause.reason, failures: pause.failures, usagePause: pause.usagePause });
      try {
        const built = typeof request === 'function' ? request(ai) : request;
        const payload = { ...built, roleOverride, isAsked, ...(origin !== undefined ? { origin } : {}), ...(share !== undefined ? { share } : {}), ...(ledgerAs ? { ledgerAs } : {}) };
        const { text } = await desk.send(job, ai, payload);
        const model = job === 'ask' && (ai.talkModel || ai.model);
        return { text, by: ai.label, ...(model ? { model } : {}) };
      } catch (err) {
        // A stopped Ask turn must never replay its actions or disable unrelated sorting.
        if (job === 'ask' && err.reason === 'codex_tool_blocked') {
          throw new AiError('unusable', err.message, { reason: err.reason });
        }
        if (err.daily) throw err;
        const blocked = desk.limits.blockedBy(ai, limitsOptions);
        if (!blocked && (fallbackOnError || err.kind !== 'temporary')) throw err;
        fallback = desk.limits.candidates?.(job, limitsOptions).find((next) =>
          next.supported && !tried.has(next.key) && !desk.limits.blockedBy(next, limitsOptions));
        if (blocked) desk.store.touch();
        if (!fallback) throw err;
      }
    }
  };
}
