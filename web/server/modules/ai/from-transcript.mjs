/**
 * After a transcript: the person's summary is asked for from it, the same way as their own press of Summarise. The AI
 * feature writes it with the model they chose, and never for a private item. For an episode that was transcribed here
 * and for a video whose captions were fetched.
 */
import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

/** How long a summary from a transcript is waited for. */
const SUMMARY_WAIT_MS = 5 * 60_000;

/**
 * @param {import('../../contract.mjs').ModuleContext['request']} request
 * @param {string} id
 * @param {{ isAuto?: boolean, isStopped?: () => boolean, every?: number }} [options]
 * @returns {Promise<'written' | 'notes'>}
 */
export async function summariseFromTranscript(request, id, { isAuto = false, isStopped = () => false, every = 3000 } = {}) {
  const viewer = crypto.randomUUID();
  for (let waited = 0; waited < SUMMARY_WAIT_MS && !isStopped(); waited += every) {
    const { state } = await request('POST', '/api/ai/summary', { id, viewer, itemSummary: true, fromTranscript: true, detail: true, retry: waited === 0, ...(isAuto ? { automatic: true } : {}) }, 'person');
    if (!['waiting', 'working', 'busy'].includes(state)) return state === 'done' ? 'written' : 'notes';
    await sleep(every, undefined, { ref: false });
  }
  return 'notes';
}
