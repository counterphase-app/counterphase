/**
 * Browser media helpers for the private Journal:
 * - Chunked base64 encoding for pictures and audio up to 25 MB.
 * - Microphone recording via MediaRecorder (asks for permission ONLY on click; auto-stops at 10 minutes).
 * - Local-only transcription via the on-device speech model (/api/speech/start, /add, /finish — never cloud polish).
 */
import { RATE, resample, toText, toWhole } from '../../shared/dictation/sound.js';

export const MAX_RECORD_SECONDS = 10 * 60;
const SEGMENT_SECONDS = 4 * 60;
const CHUNK_SECONDS = 4;

/** Encodes bytes to base64 in chunks so large files never exceed call stack limits. @param {Uint8Array} bytes */
export function bytesToBase64(bytes) {
  let out = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(out);
}

/** Converts a base64 data URL into a Blob and object URL for smooth inline <audio> playback. */
export function dataUrlToBlob(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',');
  if (comma < 0) return null;
  const header = dataUrl.slice(0, comma);
  const mime = /^data:([^;]+)/i.exec(header)?.[1] || 'application/octet-stream';
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** Formats seconds as m:ss. */
export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

/** Reads an audio Blob's duration in seconds when the browser can decode its metadata. */
export function probeAudioDuration(blob) {
  return new Promise((resolve) => {
    if (typeof Audio === 'undefined' || typeof URL?.createObjectURL !== 'function') return resolve(0);
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    const finish = (sec) => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(sec) && sec > 0 ? Math.round(sec) : 0);
    };
    const timer = setTimeout(() => finish(0), 3000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      finish(audio.duration);
    };
    audio.onerror = () => {
      clearTimeout(timer);
      finish(0);
    };
    audio.src = url;
  });
}

function preferredAudioMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg']) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

/**
 * Starts recording audio in the browser. Requests microphone access ONLY when called.
 * @param {{ onTick?: (sec: number) => void, onDone: (result: { blob: Blob, durationSec: number, mimeType: string }) => void, onCancel?: () => void, onError: (message: string) => void }} callbacks
 */
export async function startAudioRecorder({ onTick, onDone, onCancel, onError }) {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    onError('Recording audio isn’t supported in this browser.');
    return null;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
    onError(denied ? 'Microphone access was blocked. Allow microphone access in your browser to record a voice note.' : 'Couldn’t open the microphone.');
    return null;
  }

  const mimeType = preferredAudioMime();
  let recorder;
  try {
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  } catch {
    stream.getTracks().forEach((t) => t.stop());
    onError('Couldn’t start recording in this browser.');
    return null;
  }

  const chunks = [];
  const startedAt = Date.now();
  let cancelled = false;
  let finished = false;

  const stopTracks = () => stream.getTracks().forEach((t) => t.stop());
  const timer = setInterval(() => {
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    onTick?.(sec);
    if (sec >= MAX_RECORD_SECONDS && recorder.state === 'recording') {
      recorder.stop();
    }
  }, 500);

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };
  recorder.onerror = () => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    stopTracks();
    onError('Recording stopped unexpectedly.');
  };
  recorder.onstop = () => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    stopTracks();
    if (cancelled) {
      onCancel?.();
      return;
    }
    const finalType = recorder.mimeType || mimeType || 'audio/webm';
    const blob = new Blob(chunks, { type: finalType });
    const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    onDone({ blob, durationSec, mimeType: finalType });
  };

  recorder.start(500);
  onTick?.(0);
  return {
    stop() {
      if (recorder.state !== 'inactive') recorder.stop();
    },
    cancel() {
      cancelled = true;
      if (recorder.state !== 'inactive') recorder.stop();
      else {
        clearInterval(timer);
        stopTracks();
        onCancel?.();
      }
    },
  };
}

/**
 * Decodes an audio Blob in the browser and transcribes it using ONLY the local speech model
 * (/api/speech/start, /add, /finish). Never sends audio or text to the cloud.
 */
export async function transcribeAudioLocal(blob, callFeature) {
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Ctx) throw new Error('This browser can’t process audio for transcription.');
  const ctx = new Ctx();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
  } catch {
    throw new Error('Couldn’t read that audio clip for transcription.');
  } finally {
    void ctx.close?.().catch(() => {});
  }

  // Mix channels down to mono.
  const len = decoded.length;
  const mono = new Float32Array(len);
  const channels = Math.max(1, decoded.numberOfChannels);
  for (let ch = 0; ch < channels; ch += 1) {
    const data = decoded.getChannelData(ch);
    for (let i = 0; i < len; i += 1) mono[i] += data[i] / channels;
  }
  const pcm = toWhole(resample(mono, decoded.sampleRate));
  if (!pcm.length) return '';

  const segSamples = SEGMENT_SECONDS * RATE;
  const chunkSamples = CHUNK_SECONDS * RATE;
  const parts = [];

  for (let offset = 0; offset < pcm.length; offset += segSamples) {
    const segment = pcm.subarray(offset, Math.min(pcm.length, offset + segSamples));
    const { id } = await callFeature('/api/speech/start', { tidy: true });
    let n = 0;
    try {
      for (let at = 0; at < segment.length; at += chunkSamples) {
        const piece = segment.subarray(at, Math.min(segment.length, at + chunkSamples));
        await callFeature('/api/speech/add', { id, n, sound: toText(piece) });
        n += 1;
      }
      const { text } = await callFeature('/api/speech/finish', { id });
      if (text && text.trim()) parts.push(text.trim());
    } catch (err) {
      await callFeature('/api/speech/drop', { id }).catch(() => {});
      throw err;
    }
  }

  return parts.join(' ').trim();
}
