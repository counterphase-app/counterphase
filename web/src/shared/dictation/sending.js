/**
 * Brings the sound to the server while the person speaks, and keeps all of it until the words are back. So when the
 * connection drops, or the server starts again, nothing has to be said twice.
 */
import { RATE, toText } from './sound.js';

const SMALLEST = 0.6 * RATE;
const LARGEST = 60 * RATE;
const WAITS = [1000, 2000, 4000];
const ANSWER_MS = 75_000;
const TRIES_AT_END = 3;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{ call: (path: string, payload: any) => Promise<any>, onWords?: (text: string) => void, onTrouble?: (isThere: boolean) => void,
 *   waits?: number[], tidy?: boolean }} options   `waits` is for tests
 */
export function createSending({ call, onWords = () => {}, onTrouble = () => {}, waits = WAITS, tidy = true }) {
  /** @type {Int16Array[]} */
  let pieces = [];
  let total = 0;
  let isOver = false;
  let isEnding = false;
  let failures = 0;
  let rawWords = '';
  /** @type {{ id: string, n: number, sent: number } | null} */
  let open = null;
  /** Recordings that the server may still hold. It only takes a few at once, so they go before the next one starts. */
  const left = new Set();
  /** @type {Promise<void> | null} */
  let pumping = null;

  async function ask(name, payload) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('No answer')), ANSWER_MS);
    });
    try {
      return await Promise.race([call(`/api/speech/${name}`, payload), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  const clean = () => Promise.allSettled([...left].map(async (id) => {
    await call('/api/speech/drop', { id });
    left.delete(id);
  }));

  function forget() {
    if (open) left.add(open.id);
    open = null;
    return clean();
  }

  function cut(from, to) {
    const part = new Int16Array(to - from);
    let at = 0;
    for (const piece of pieces) {
      const start = Math.max(from, at);
      const end = Math.min(to, at + piece.length);
      if (start < end) part.set(piece.subarray(start - at, end - at), start - from);
      at += piece.length;
    }
    return part;
  }

  async function sendNext() {
    if (!open) {
      if (left.size) await clean();
      const { id } = await ask('start', { tidy });
      open = { id, n: 0, sent: 0 };
      if (isOver) return void (await forget());
    }
    const mine = open;
    const to = Math.min(total, mine.sent + LARGEST);
    if (to === mine.sent) return;
    const { text, next } = await ask('add', { id: mine.id, n: mine.n, sound: toText(cut(mine.sent, to)) });
    Object.assign(mine, { n: next, sent: to });
    if (failures) onTrouble(false);
    failures = 0;
    if (!isOver && text) onWords(text);
  }

  const isWaiting = () => total - (open?.sent || 0) >= (isEnding ? 1 : SMALLEST);

  /** While the person speaks a failure is tried again by itself. */
  async function pump() {
    do {
      try {
        await sendNext();
      } catch (err) {
        void forget();
        if (isOver || isEnding) return;
        failures += 1;
        if (failures === 1) onTrouble(true);
        await pause(waits[Math.min(failures, waits.length) - 1]);
      }
    } while (!isOver && !isEnding && isWaiting());
  }

  const follow = () => {
    pumping ||= pump().finally(() => (pumping = null));
  };

  function end() {
    isOver = true;
    pieces = [];
    total = 0;
    void forget();
  }

  return {
    /** Lets the server load its model while the person takes a breath. */
    start: follow,
    add(sound) {
      if (isOver) return;
      pieces.push(sound);
      total += sound.length;
      if (isWaiting()) follow();
    },
    seconds: () => total / RATE,
    /** All the words. When this fails the sound is still here, so it can be asked again. @returns {Promise<string>} */
    async finish() {
      isEnding = true;
      await pumping;
      for (let round = 1; ; round += 1) {
        try {
          while (!isOver && (!open || isWaiting())) await sendNext();
          if (isOver) return '';
          const { text, raw } = await ask('finish', { id: open.id });
          rawWords = typeof raw === 'string' ? raw : text;
          open = null;
          end();
          return text;
        } catch (err) {
          void forget();
          if (isOver) return '';
          if (err.code === 'rejected' || round >= TRIES_AT_END) throw err;
          await pause(waits[0]);
        }
      }
    },
    lastRaw: () => rawWords,
    drop: end,
  };
}
