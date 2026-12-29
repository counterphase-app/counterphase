/**
 * The detailed note about one item: the third depth of a summary, made only when the person asks for it. It is checked
 * (note-check.mjs) and kept with the item, so the next time it is there at once. Private items never get here.
 */
import { CounterphaseError } from '../../errors.mjs';
import { NOTE_SYSTEM, NOTE_WORDS } from './summary-words.mjs';
import { classifyAiPauseReason } from './limits.mjs';
import { readNote } from './note-check.mjs';
import { maxInputTokensOf } from './pack.mjs';

const JOB = 'itemNote';
const KINDS = ['reading', 'mail', 'podcast', 'video'];
const MIN_SOURCE = 400;
const MAX_RUNNING = 2;
const MAX_TRIES = 2;
/** They are written with the rest of what the AI made, so there is an end to them. The oldest goes first. */
const MAX_KEPT = 100;
const TIMEOUT_MS = 150_000;

export function wordsFor(text) {
  const words = (text.match(/\S+/g) || []).length;
  return Math.round(Math.max(NOTE_WORDS.min, Math.min(NOTE_WORDS.max, words / NOTE_WORDS.share)) / 10) * 10;
}

/** @param {import('./index.mjs').Desk} desk */
export function createItemNotes(desk) {
  const { data, now, store } = desk;
  const saved = data.itemNotes ||= Object.create(null);
  /** @type {Map<string, { key: string }>} */
  const running = new Map();
  /** @type {Map<string, { key: string, reason?: string, message?: string, state: string }>} */
  const failed = new Map();
  const { evidence, inFull, madeFromAll, isOpen, spokenOf, condense } = desk.itemSummaries.forNotes;
  const isCurrent = (entry, note) => Boolean(note) && (entry.long ? note.base === entry.base && madeFromAll(entry, note)
    : note.key === entry.key || Boolean(note.full && !entry.full && note.base === entry.base));
  const versionOf = entry => entry.deep ? `${entry.key}:${entry.deep}` : entry.key;

  function view(id) {
    const { body, at, by, leftOut, basis } = saved[id];
    return { state: 'done', note: { body, at, ...(by ? { by } : {}), ...(leftOut ? { leftOut } : {}), ...(basis ? { basis } : {}) } };
  }

  /** Returns at once. The page asks again while it is being written. */
  function request({ id, door, retry = false, fromTranscript = false }) {
    if (typeof id !== 'string' || !id || id.length > 500) throw new CounterphaseError('That request is not valid.', 'invalid_request');
    const item = door.getItem(id);
    if (!item) return { state: 'unavailable' };
    if (!KINDS.includes(item.kind || 'reading')) return { state: 'none' };
    if (!isOpen(item)) return { state: 'private' };
    const entry = inFull(evidence(item));
    // Asked for from the transcript, a note that was made from the description is written again.
    if (isCurrent(entry, saved[id]) && (!fromTranscript || saved[id].basis === 'transcript')) return view(id);
    if (fromTranscript && !['podcast', 'video'].includes(item.kind)) return { state: 'no_transcript' };
    if (running.has(id)) return { state: 'working' };
    const before = failed.get(id);
    const failKey = `${versionOf(entry)}${fromTranscript ? ':spoken' : ''}`;
    if (before?.key === failKey && !retry) {
      const { key: _key, ...why } = before;
      return why;
    }
    const ai = desk.limits.provider(JOB, { isAsked: true });
    if (data.mode === 'off' || !ai?.supported || ai.decision) return { state: 'off' };
    const spoken = spokenOf(item);
    if (fromTranscript && !spoken) return { state: 'no_transcript' };
    const text = [entry.text, spoken && `Transcript:\n${spoken}`].filter(Boolean).join('\n\n');
    if (text.length < MIN_SOURCE) return { state: 'none' };
    const pause = desk.limits.pauseOf(JOB, { isAsked: true });
    if (pause) return { state: 'paused', reason: pause.reason, ...(pause.message ? { message: pause.message } : {}) };
    if (running.size >= MAX_RUNNING) return { state: 'busy' };
    failed.delete(id);
    const basis = spoken ? 'transcript' : ['podcast', 'video'].includes(item.kind) ? 'notes' : item.kind !== 'mail' && !entry.full ? 'feed' : '';
    const job = { key: versionOf(entry) };
    running.set(id, job);
    // Taken out here too when it became private meanwhile, so an answer that comes late has nowhere to go.
    void write({ item, entry: { ...entry, text }, ai, basis, job, failKey }).catch(() => desk.onWarning?.('A detailed note could not be written.')).finally(() => {
      if (running.get(id) === job) running.delete(id);
      store.touch();
    });
    return { state: 'working' };
  }

  async function write({ item, entry, ai, basis, job, failKey }) {
    const { id } = entry;
    // Of a mail that is only here in part, the rest is fetched first.
    if (entry.mail && desk.loadMailText) {
      await desk.loadMailText(id);
      const latest = desk.items.getItem(id);
      if (running.get(id) !== job || !latest || !isOpen(latest)) return;
      entry = inFull(evidence(latest));
      job.key = versionOf(entry);
    }
    const stillCurrent = () => {
      const latest = desk.items.getItem(id);
      return running.get(id) === job && data.mode !== 'off' && Boolean(latest) && isOpen(latest) && versionOf(inFull(evidence(latest))) === job.key;
    };
    let attemptId = null;
    const send = (_entries, question) => desk.send(JOB, ai, {
      ...question, ids: [id], canDispatch: stillCurrent, signal: AbortSignal.timeout(TIMEOUT_MS), timeoutMs: TIMEOUT_MS, origin: 'direct-person',
      onAttempt: (one) => { attemptId = one; },
    });
    const fail = (about) => failed.set(id, { key: failKey, state: 'failed', ...about });
    const source = `${entry.title}\n${item.author || ''}\n${item.sourceLabel || ''}\n${entry.text}`;
    try {
      const isLong = basis === 'transcript' || Boolean(entry.deep);
      const size = maxInputTokensOf(ai, { isLong });
      const { text } = await condense({ ...entry, key: `${entry.key}:note${isLong ? ':spoken' : ''}` }, size, send, { isLong: size > maxInputTokensOf(ai) });
      const words = wordsFor(entry.text);
      const prompt = JSON.stringify({ words, title: entry.title, source: item.sourceLabel || '', author: item.author || '', text });
      let why;
      for (let n = 0; n < MAX_TRIES; n += 1) {
        const answer = await send([entry], { systemPrompt: NOTE_SYSTEM, prompt, maxAnswerTokens: Math.round(words * 2.2) + 400 });
        if (!stillCurrent()) return;
        const read = readNote(answer.text, source, { title: entry.title, isMail: entry.mail });
        if ('body' in read) {
          const by = { claude: 'Claude', codex: 'Codex' }[ai.account] || (ai.isLocal ? 'Local AI' : '');
          saved[id] = { key: entry.key, base: entry.base, full: entry.full, ...(entry.deep ? { deep: entry.deep, deepWhole: entry.deepWhole } : {}), body: read.body, leftOut: read.leftOut, at: now(), ...(by ? { by } : {}), ...(basis ? { basis } : {}) };
          for (const old of Object.keys(saved).sort((a, b) => saved[b].at - saved[a].at).slice(MAX_KEPT)) delete saved[old];
          desk.saved.saveSoon();
          return;
        }
        ({ why } = read);
        if (why === 'rejected') desk.allowance?.noteRejected?.(attemptId);
      }
      fail(why === 'rejected' ? { reason: 'rejected' } : {});
    } catch (err) {
      if (desk.abort.signal.aborted || err?.kind === 'withdrawn') return;
      fail({ reason: err?.reason || classifyAiPauseReason(err), ...(['limit', 'attention'].includes(err?.kind) && err.message ? { message: err.message } : {}) });
    }
  }

  function forget(matches) {
    for (const all of [running, failed]) for (const id of all.keys()) if (matches(id)) all.delete(id);
    for (const id of Object.keys(saved)) if (matches(id)) delete saved[id];
  }

  return { request, forget, working: () => running.size > 0 };
}
