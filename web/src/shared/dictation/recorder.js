/** The microphone. Nothing is kept here: every piece of sound goes straight to whoever asked for it. */
import { RATE, resample, toWhole } from './sound.js';

const WISHES = { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } };
/** The end of a word that was said while the person pressed Done. */
const TAIL_MS = 250;
const LAST_MS = 500;

/** Why the microphone cannot be used. @returns {Promise<'denied' | 'dismissed' | 'system' | 'none' | 'busy'>} */
export async function whyNot(err) {
  if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') return 'none';
  if (err?.name !== 'NotAllowedError' && err?.name !== 'SecurityError') return 'busy';
  if (/system/i.test(err.message)) return 'system';
  const known = await navigator.permissions?.query({ name: /** @type {any} */ ('microphone') }).catch(() => null);
  return known?.state === 'prompt' ? 'dismissed' : known?.state === 'granted' ? 'system' : 'denied';
}

export const canRecord = () => Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode);

/** Not every browser can turn the microphone into another rate, so then the page does it. */
function connect(stream) {
  for (const options of [{ sampleRate: RATE }, {}]) {
    const context = new AudioContext(options);
    try {
      return { context, source: context.createMediaStreamSource(stream) };
    } catch (err) {
      void context.close();
      if (!options.sampleRate) throw err;
    }
  }
  throw new Error('No sound');
}

/**
 * @param {{ onSound: (sound: Int16Array) => void, onEnd: () => void }} options   `onEnd` is for a microphone that goes away
 * @returns {Promise<{ stop: () => Promise<void>, drop: () => void }>}
 */
export async function openMicrophone({ onSound, onEnd }) {
  const stream = await navigator.mediaDevices.getUserMedia(WISHES);
  const tracks = stream.getTracks();
  let context = null;
  const drop = () => {
    for (const track of tracks) {
      track.onended = null;
      track.stop();
    }
    if (context && context.state !== 'closed') void context.close();
  };
  try {
    const connected = connect(stream);
    ({ context } = connected);
    await context.audioWorklet.addModule(new URL('./recorderWorklet.js', import.meta.url));
    const node = new AudioWorkletNode(context, 'counterphase-recorder', { numberOfOutputs: 0 });
    const last = Promise.withResolvers();
    node.port.onmessage = ({ data }) => (data.isLast ? last.resolve() : onSound(toWhole(resample(data.samples, context.sampleRate))));
    connected.source.connect(node);
    if (context.state === 'suspended') await context.resume();
    for (const track of tracks) track.onended = onEnd;
    return {
      drop,
      async stop() {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        await wait(TAIL_MS);
        node.port.postMessage('last');
        await Promise.race([last.promise, wait(LAST_MS)]);
        drop();
      },
    };
  } catch (err) {
    drop();
    throw err;
  }
}
