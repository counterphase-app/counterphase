/** Sound as the speech model wants it: one channel, 16 000 numbers a second, whole numbers of two bytes. */
export const RATE = 16_000;

/** @param {Float32Array} samples @param {number} from   How many a second there are now */
export function resample(samples, from) {
  if (from === RATE) return samples;
  const step = from / RATE;
  const next = new Float32Array(Math.floor(samples.length / step));
  for (let at = 0; at < next.length; at += 1) {
    const start = Math.floor(at * step);
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((at + 1) * step)));
    let sum = 0;
    for (let one = start; one < end; one += 1) sum += samples[one];
    next[at] = sum / (end - start);
  }
  return next;
}

/** @param {Float32Array} samples */
export const toWhole = (samples) => Int16Array.from(samples, (value) => Math.round(Math.max(-1, Math.min(1, value)) * 32_767));

/** @param {Int16Array} sound */
export function toText(sound) {
  const bytes = new Uint8Array(sound.length * 2);
  const view = new DataView(bytes.buffer);
  sound.forEach((value, at) => view.setInt16(at * 2, value, true));
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}

/** From 0 for silence to 1 for a loud voice, in steps that look even to the eye. @param {Int16Array} sound */
export function levelOf(sound) {
  let sum = 0;
  for (const value of sound) sum += value * value;
  const loud = Math.sqrt(sum / Math.max(1, sound.length)) / 32_767;
  return Math.max(0, Math.min(1, (20 * Math.log10(loud + 1e-6) + 55) / 40));
}
