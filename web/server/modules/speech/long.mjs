/**
 * A long recording in parts, cut as dictation cuts it: in the quietest place between 4 and 10 seconds. Where the voice
 * runs on through the cut, the next part starts a second earlier and the words that were heard twice are taken out.
 */
import { AROUND, CUT_AFTER, hasVoice, loudness, placeToCut, QUIET, SAMPLE_RATE } from './hearing.mjs';

const FRAME = SAMPLE_RATE / 10;
/** How much earlier the part after a cut through speech starts. */
export const LEAD = SAMPLE_RATE;
/** A cut is in a pause when it is this much quieter than the part around it. */
const PAUSE = 0.2;
/** Longest stretch that two parts can share, in words. */
const SHARED_WORDS = 10;

const plain = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Where the part ends, and whether someone was speaking there. @param {Int16Array} sound */
export function nextCut(sound) {
  const at = placeToCut(sound);
  const level = loudness(sound, Math.max(0, at - 1.5 * FRAME), Math.min(sound.length, at + 1.5 * FRAME));
  return { at, isThrough: level > Math.max(2 * QUIET, PAUSE * loudness(sound)) };
}

/** Where the first voice is, so that a line starts where it is said and not in the pause before it. @param {Int16Array} sound */
export function firstVoice(sound) {
  for (let at = 0; at < sound.length; at += FRAME) if (loudness(sound, at, Math.min(sound.length, at + FRAME)) > QUIET) return at;
  return 0;
}

/**
 * The end of one part against the start of the next, allowing for a half-heard word or two on each side.
 * @param {string} before @param {string} after @returns {[string, string]} What each of the two keeps
 */
export function stitch(before, after) {
  const one = before.split(/\s+/).filter(Boolean);
  const two = after.split(/\s+/).filter(Boolean);
  for (let n = Math.min(SHARED_WORDS, one.length, two.length); n > 0; n -= 1) {
    for (const [s1, s2] of [[0, 0], [1, 0], [0, 1], [1, 1], [2, 0], [0, 2]]) {
      const end = one.length - s1;
      // One short word alone is too often a chance.
      if (end < n || s2 + n > two.length || (n === 1 && (s1 || s2 || plain(two[0]).length < 4))) continue;
      if (two.slice(s2, s2 + n).every((word, i) => plain(word) === plain(one[end - n + i]))) return [one.slice(0, end).join(' '), two.slice(s2 + n).join(' ')];
    }
  }
  return [before, after];
}

/**
 * The lines of a recording that is read a part at a time, so that it is never in memory as a whole.
 *
 * @param {object} what
 * @param {number} what.total   Samples
 * @param {(from: number, to: number) => Promise<Int16Array>} what.read
 * @param {(sound: Int16Array) => Promise<string>} what.words
 * @param {(done: number) => void} [what.onProgress]   Samples that are done
 * @returns {Promise<{ timeSec: number, endSec: number, text: string }[]>}
 */
export async function transcribe({ total, read, words, onProgress = () => {} }) {
  const cues = [];
  const seconds = (samples) => Math.round((samples / SAMPLE_RATE) * 10) / 10;
  let from = 0;
  let lead = 0;
  while (from < total) {
    const window = await read(from, Math.min(total, from + CUT_AFTER));
    if (!window.length) break;
    const cut = total - from <= CUT_AFTER ? { at: window.length, isThrough: false } : nextCut(window);
    const own = window.subarray(0, cut.at);
    if (hasVoice(own)) {
      const sound = lead ? await read(from - lead, from + cut.at) : own;
      // Silence around a part, as in dictation.
      const part = new Int16Array(sound.length + 2 * AROUND);
      part.set(sound, AROUND);
      let text = (await words(part)).trim();
      const before = lead ? cues.at(-1) : null;
      if (before && text) [before.text, text] = stitch(before.text, text);
      if (text) cues.push({ timeSec: seconds(from + firstVoice(own)), endSec: seconds(from + cut.at), text });
    }
    lead = cut.isThrough ? LEAD : 0;
    from += cut.at;
    onProgress(from);
  }
  return cues.filter(({ text }) => text);
}
