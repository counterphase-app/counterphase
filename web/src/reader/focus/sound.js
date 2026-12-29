/** The background sounds, made in the page as they play: no file, nothing fetched. */
export const NOISES = Object.freeze([['white', 'White noise'], ['pink', 'Pink noise'], ['grey', 'Grey noise'], ['brown', 'Brown noise'], ['rain', 'Soft rain']]);
const LOOP_SECONDS = 4;
/** Drops that came back every four seconds would be heard as a pattern. */
const RAIN_SECONDS = 16;
/** In and out, as in the Mac app. */
const FADE_SECONDS = 1.2;
/** The Mac app's loudness: full volume is 0.6 of what the noise could be. */
const LOUDNESS = 0.6;
const JOIN = 2048;

/** One sample after another of the colour asked for, with its own memory. */
function noiseSource(kind, sampleRate) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  const white = () => Math.random() * 2 - 1;
  if (kind === 'brown') return () => {
    last = (last + 0.02 * white()) / 1.02;
    return last * 3.5;
  };
  if (kind === 'white') return () => white() * 0.35;
  // Pink (also under grey and rain): Paul Kellet's refined filter, -3 dB an octave.
  const pink = () => {
    const w = white();
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    return out * 0.11;
  };
  if (kind !== 'rain') return pink;
  // The Mac app's rain: a soft low wash, and about 40 short bright drops a second.
  let bed = 0, drop = 0, decay = 0.99, before = 0, tone = 0;
  return () => {
    bed += (pink() - bed) * 0.18;
    if (Math.random() < 40 / sampleRate) {
      drop = 0.25 + Math.random() * 0.45;
      decay = 0.992 + Math.random() * 0.005;
    }
    const w = white();
    tone += (w - before - tone) * 0.6;
    before = w;
    drop *= decay;
    return bed * 1.1 + tone * drop * 0.5;
  };
}

/** A loop of the noise whose end runs into its start, so the join cannot be heard. */
export function noiseSamples(kind, length, sampleRate = 44_100) {
  const next = noiseSource(kind, sampleRate);
  const tail = new Float32Array(JOIN);
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i += 1) samples[i] = next();
  for (let i = 0; i < JOIN; i += 1) tail[i] = next();
  for (let i = 0; i < JOIN; i += 1) {
    const mix = i / JOIN;
    samples[i] = samples[i] * mix + tail[i] * (1 - mix);
  }
  return samples;
}

/**
 * Grey noise is pink noise shaped by an equal-loudness curve: the lows and the highs lifted, the ear's most sensitive
 * band around 3.5 kHz lowered, so that it sounds equally loud from low to high.
 */
const GREY = [['lowshelf', 160, 0, 10], ['peaking', 3500, 1, -7], ['highshelf', 9000, 0, 4]];

// Only a control activated by the person may open or resume an audio context.
export function createFocusSound() {
  let context;
  let ambient;
  let ambientGain;
  let shaping = [];
  let chimeArmed = false;

  /** Takes the graph apart once it cannot be heard any more. */
  function fadeOut(seconds) {
    if (!ambient) return;
    const [source, gain, filters, now] = [ambient, ambientGain, shaping, context.currentTime || 0];
    ambient = null;
    ambientGain = null;
    shaping = [];
    gain.gain.setTargetAtTime(0, now, seconds / 4);
    source.onended = () => [source, ...filters, gain].forEach((node) => node.disconnect());
    source.stop(now + seconds);
  }

  /** @param {{ fades?: boolean }} [options]   Leaving fades it out; something else that plays silences it at once */
  function release({ fades = false } = {}) {
    const previous = context;
    const isHeard = Boolean(ambient);
    fadeOut(fades ? FADE_SECONDS : 0.05);
    context = null;
    chimeArmed = false;
    if (!previous) return;
    const close = () => void previous.close().catch(() => {});
    if (fades && isHeard) setTimeout(close, FADE_SECONDS * 1000 + 100);
    else close();
  }

  async function ready() {
    try {
      context ||= new AudioContext();
      const current = context;
      if (current.state !== 'running') await current.resume();
      return context === current && current.state === 'running' ? current : null;
    } catch {
      return null;
    }
  }

  return {
    release,
    async armChime() {
      chimeArmed = true;
      await ready();
    },
    disarmChime() {
      chimeArmed = false;
    },
    chime() {
      if (!chimeArmed) return;
      chimeArmed = false;
      if (context?.state !== 'running') return;
      const now = context.currentTime;
      const gain = context.createGain();
      const tone = context.createOscillator();
      tone.frequency.value = 523.25;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.07, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);
      tone.connect(gain).connect(context.destination);
      tone.onended = () => { tone.disconnect(); gain.disconnect(); };
      tone.start(now);
      tone.stop(now + 0.7);
    },
    /** @param {() => number | null} getVolume   Null when it may not play after all @param {string} kind */
    async playAmbient(getVolume, kind = 'pink') {
      const current = await ready();
      const volume = getVolume();
      if (!current || volume === null) return false;
      const length = current.sampleRate * (kind === 'rain' ? RAIN_SECONDS : LOOP_SECONDS);
      const buffer = current.createBuffer(1, length, current.sampleRate);
      buffer.getChannelData(0).set(noiseSamples(kind, length, current.sampleRate));
      ambient = current.createBufferSource();
      ambientGain = current.createGain();
      ambientGain.gain.value = 0;
      ambientGain.gain.setTargetAtTime(volume * LOUDNESS, current.currentTime || 0, FADE_SECONDS / 4);
      ambient.buffer = buffer;
      ambient.loop = true;
      shaping = kind === 'grey' ? GREY.map(([type, frequency, q, gain]) => {
        const filter = current.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = frequency;
        if (q) filter.Q.value = q;
        filter.gain.value = gain;
        return filter;
      }) : [];
      [ambient, ...shaping].reduce((from, to) => from.connect(to)).connect(ambientGain).connect(current.destination);
      ambient.start();
      return true;
    },
    stopAmbient: () => fadeOut(FADE_SECONDS),
    setVolume(volume) {
      ambientGain?.gain.setTargetAtTime(volume * LOUDNESS, context.currentTime, 0.03);
    },
  };
}
