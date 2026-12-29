/** Length-prefixed frames on a TCP socket (Swift `DirectFraming`): 4-byte big-endian length, then that many bytes. */
import { PhoneLinkError } from './errors.mjs';

export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

const tooLarge = () => new PhoneLinkError('frame_too_large', 'A frame is over the size limit');

export function encodeFrame(payload) {
  if (payload.length > MAX_FRAME_BYTES) throw tooLarge();
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length);
  return Buffer.concat([header, payload]);
}

/**
 * Reads whole frames from a socket, one `next()` at a time.
 *
 * It listens for `data` once instead of using `read(n)`: each new `readable` listener on a socket that holds half a frame
 * fires straight away, so waiting that way would spin.
 */
export class FrameReader {
  #socket;
  /** @type {Buffer[]} */
  #chunks = [];
  #buffered = 0;
  #ended = false;
  #limit = MAX_FRAME_BYTES;
  /** @type {(() => void) | null} */
  #wake = null;

  /** @param {import('node:net').Socket} socket */
  constructor(socket) {
    this.#socket = socket;
    const ended = () => { this.#ended = true; this.#wake?.(); };
    socket.on('data', (chunk) => {
      this.#chunks.push(chunk);
      this.#buffered += chunk.length;
      if (this.#isFull) socket.pause();       // the peer sends faster than we answer
      this.#wake?.();
    });
    socket.on('end', ended);
    socket.on('close', ended);
  }

  get #isFull() { return this.#buffered >= this.#limit + 4; }

  /** The largest frame accepted from here on. Small until the peer has proved who it is. */
  set limit(bytes) {
    this.#limit = bytes;
    if (!this.#isFull) this.#socket.resume();
  }

  /**
   * One frame's payload. The length is checked before the body is awaited. `signal` bounds the wait; without it a quiet
   * peer may stay connected, as a phone does between requests.
   *
   * @param {AbortSignal} [signal] @returns {Promise<Buffer>}
   */
  async next(signal) {
    const length = (await this.#take(4, signal)).readUInt32BE();
    if (length > this.#limit) throw tooLarge();
    return this.#take(length, signal);
  }

  async #take(count, signal) {
    while (this.#buffered < count) {
      if (signal?.aborted) throw new PhoneLinkError('timed_out', 'The other side was too slow');
      if (this.#ended) throw new PhoneLinkError('truncated_frame', 'The connection closed before a whole frame arrived');
      await new Promise((resolve) => {
        const done = () => { this.#wake = null; signal?.removeEventListener('abort', done); resolve(undefined); };
        this.#wake = done;
        signal?.addEventListener('abort', done);
      });
    }
    const all = this.#chunks.length === 1 ? this.#chunks[0] : Buffer.concat(this.#chunks, this.#buffered);
    this.#chunks = all.length > count ? [all.subarray(count)] : [];
    this.#buffered -= count;
    if (!this.#isFull) this.#socket.resume();
    return all.subarray(0, count);
  }
}
