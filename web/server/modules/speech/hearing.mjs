/**
 * What is being said now. The sound comes in pieces while the person speaks, and is only ever in memory: a piece is let go
 * as soon as its words are certain, and everything goes when the person is done, stops, or is not heard from any more.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { tidyParts } from './tidy.mjs';

export const SAMPLE_RATE = 16_000;
export const MAX_SECONDS = 5 * 60;
const MAX_AT_ONCE = 2;
const FORGET_AFTER_MS = 60_000;
/** A long text is recognised in parts, cut where the voice is quietest. In longer parts whole sentences went missing. */
export const CUT_AFTER = 10 * SAMPLE_RATE;
const CUT_FROM = 4 * SAMPLE_RATE;
/** Silence around a part. Without it the first and last words are more often wrong. */
export const AROUND = SAMPLE_RATE / 2;
const FRAME = SAMPLE_RATE / 10;
/** Below this there is no voice, and a recogniser would make something up. */
export const QUIET = 60;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

export function loudness(sound, from = 0, to = sound.length) {
  let sum = 0;
  for (let at = from; at < to; at += 1) sum += sound[at] * sound[at];
  return Math.sqrt(sum / Math.max(1, to - from));
}

/** @param {Int16Array} sound */
export function hasVoice(sound) {
  for (let at = 0; at < sound.length; at += FRAME) if (loudness(sound, at, Math.min(sound.length, at + FRAME)) > QUIET) return true;
  return false;
}

/** The middle of the quietest 0.3 seconds. @param {Int16Array} sound */
export function placeToCut(sound) {
  let best = { at: CUT_AFTER, level: Infinity };
  for (let at = CUT_FROM; at + 3 * FRAME <= Math.min(sound.length, CUT_AFTER); at += FRAME) {
    const level = loudness(sound, at, at + 3 * FRAME);
    if (level < best.level) best = { at: at + Math.round(1.5 * FRAME), level };
  }
  return best.at;
}

function readSound(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw invalid('That is not sound.');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length % 2) throw invalid('That is not sound.');
  const sound = new Int16Array(bytes.length / 2);
  for (let at = 0; at < sound.length; at += 1) sound[at] = bytes.readInt16LE(at * 2);
  return sound;
}

const joined = (parts, tidy = true) => tidyParts(parts, { tidy });

/** @param {{ engine: Pick<ReturnType<typeof import('./engine.mjs').createEngine>, 'words' | 'warm' | 'isBusy'>, forgetAfterMs?: number }} options */
export function createHearing({ engine, forgetAfterMs = FORGET_AFTER_MS }) {
  /** @type {Map<string, { sound: Int16Array, heard: number, next: number, certain: string[], maybe: string, tidy: boolean, work: Promise<any>, timer?: NodeJS.Timeout }>} */
  const open = new Map();

  function drop(id) {
    clearTimeout(open.get(id)?.timer);
    open.delete(id);
  }

  function find(id) {
    const one = typeof id === 'string' ? open.get(id) : undefined;
    if (!one) throw new CounterphaseError('That recording is no longer here.', 'not_found');
    clearTimeout(one.timer);
    one.timer = setTimeout(() => drop(id), forgetAfterMs);
    one.timer.unref();
    return one;
  }

  async function wordsOf(sound) {
    if (!hasVoice(sound)) return '';
    const part = new Int16Array(sound.length + 2 * AROUND);
    part.set(sound, AROUND);
    return engine.words(part);
  }

  async function settle(one) {
    while (one.sound.length > CUT_AFTER) {
      const at = placeToCut(one.sound);
      one.certain.push(await wordsOf(one.sound.subarray(0, at)));
      one.sound = one.sound.slice(at);
      one.maybe = '';
    }
  }

  /** One thing at a time for each recording. */
  function inTurn(one, work) {
    const turn = one.work.then(work);
    one.work = turn.catch(() => {});
    return turn;
  }

  return {
    start({ tidy = true } = {}) {
      if (open.size >= MAX_AT_ONCE) throw new CounterphaseError('Someone is already dictating. Try again in a moment.', 'conflict');
      const id = crypto.randomUUID();
      open.set(id, { sound: new Int16Array(), heard: 0, next: 0, certain: [], maybe: '', tidy: tidy !== false, work: Promise.resolve() });
      find(id);
      engine.warm();
      return { id, seconds: MAX_SECONDS };
    },
    /**
     * The next piece. One that was sent before counts once, so a page can repeat it when no answer came.
     * @param {{ id: string, n: number, sound: string }} piece @returns {Promise<{ next: number, text: string }>}
     */
    async add({ id, n, sound }) {
      const one = find(id);
      if (!Number.isInteger(n) || n < 0 || n > one.next) throw invalid('A piece is missing.');
      if (n === one.next) {
        const piece = readSound(sound);
        if (one.heard + piece.length > (MAX_SECONDS + 5) * SAMPLE_RATE) throw new CounterphaseError('That recording is too long.', 'payload_too_large');
        one.next += 1;
        one.heard += piece.length;
        const all = new Int16Array(one.sound.length + piece.length);
        all.set(one.sound);
        all.set(piece, one.sound.length);
        one.sound = all;
      }
      // Words while speaking are a help, so they wait for nobody.
      if (!engine.isBusy()) {
        await inTurn(one, async () => {
          await settle(one);
          one.maybe = await wordsOf(one.sound);
        });
      }
      return { next: one.next, text: joined([...one.certain, one.maybe], one.tidy) };
    },
    /** All the words. The sound is gone after this. When it fails the page still has it. @param {{ id: string }} what */
    async finish({ id }) {
      const one = find(id);
      try {
        return await inTurn(one, async () => {
          await settle(one);
          const parts = [...one.certain, await wordsOf(one.sound)];
          return { text: joined(parts, one.tidy), raw: joined(parts, false) };
        });
      } finally {
        drop(id);
      }
    },
    drop: ({ id }) => drop(String(id)),
    isOpen: () => open.size > 0,
    stop: () => [...open.keys()].forEach(drop),
  };
}
