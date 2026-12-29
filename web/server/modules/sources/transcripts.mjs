import { TRANSCRIPT_CONSENT } from '../../../src/player/transcript-request.js';
import { CounterphaseError } from '../../errors.mjs';
import { decodeBody } from '../../feed-parser.mjs';
import { cleanLine, cleanParagraphs, decodeEntities, htmlToText } from '../../text.mjs';
import { TRANSCRIPT_TYPES, transcriptType } from './transcript-metadata.mjs';

const MAX_BYTES = 512 * 1024;
const MAX_CUES = 5000;
const MAX_DURATION_SEC = 48 * 3600;
const MAX_IN_FLIGHT = 4;
const UNAVAILABLE = { body: { state: 'unavailable' } };

function timestamp(value) {
  const parts = /^(?:(\d{2,6}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(value);
  if (!parts) return NaN;
  const [, hours, minutes, seconds, ms] = parts;
  return Number(hours || 0) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(ms) / 1000;
}

function* timedText(text, vtt) {
  const blocks = text.split(/\n[ \t]*\n/);
  if (vtt && !/^WEBVTT(?:[ \t][^\n]*)?(?:\n|$)/.test(blocks.shift() || '')) return;
  for (const block of blocks) {
    if (vtt && /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block)) continue;
    const lines = block.split('\n');
    const index = lines[0].includes('-->') ? 0 : 1;
    const timing = /^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t].*)?$/.exec(lines[index]?.trim() || '');
    if (!timing) continue;
    const content = lines.slice(index + 1).join(' ');
    const speaker = /^<v\s+([^<>]+)>/i.exec(content)?.[1];
    const text = decodeEntities(content.replace(/<[^<>]*>/g, ''));
    yield { timeSec: timestamp(timing[1]), endSec: timestamp(timing[2]), text, speaker: speaker && decodeEntities(speaker) };
  }
}

function* jsonSegments(text) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    return;
  }
  if (!Array.isArray(document?.segments)) return;
  for (const entry of document.segments) {
    if (!entry || typeof entry !== 'object') continue;
    yield { timeSec: entry.startTime, endSec: entry.endTime, text: entry.body, speaker: entry.speaker };
  }
}

export function parseTranscript(body, type, contentType, durationSec) {
  if (!TRANSCRIPT_TYPES.includes(type) || !Buffer.isBuffer(body) || body.length > MAX_BYTES) return [];
  const mime = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
  if (mime && !transcriptType(mime) && mime !== 'application/octet-stream') return [];
  if (type !== 'text/html' && mime && transcriptType(mime) === 'text/html') return [];
  const text = decodeBody(body, contentType).replace(/\r\n?/g, '\n').trim();
  if (!text || text.includes('\0')) return [];
  if (type !== 'text/html' && /^\s*<(?:!doctype|\?xml|html\b)/i.test(text)) return [];

  if (type === 'text/html') {
    const stripped = text.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    const plain = htmlToText(stripped);
    if (!plain) return [];
    const lines = cleanParagraphs(plain).match(/[^\n]{1,2000}/gu) || [];
    return lines.length <= MAX_CUES ? lines.map((line) => ({ text: line })) : [];
  }

  if (type === 'text/plain') {
    const lines = cleanParagraphs(text).match(/[^\n]{1,2000}/gu) || [];
    return lines.length <= MAX_CUES ? lines.map((text) => ({ text })) : [];
  }

  const limit = Math.min(durationSec > 0 ? durationSec : MAX_DURATION_SEC, MAX_DURATION_SEC);
  const cues = [];
  const segments = type === 'application/json' ? jsonSegments(text) : timedText(text, type === 'text/vtt');
  for (const { timeSec, endSec, text, speaker } of segments) {
    if (!Number.isFinite(timeSec) || timeSec < 0 || timeSec >= limit || typeof text !== 'string') continue;
    const end = Math.min(endSec, limit);
    if (endSec != null && (!Number.isFinite(endSec) || end <= timeSec)) continue;
    const line = cleanLine(text, 2000);
    if (!line) continue;
    if (cues.length >= MAX_CUES) return [];
    cues.push({
      timeSec, text: line,
      ...(endSec == null ? {} : { endSec: end }),
      ...(typeof speaker === 'string' ? { speaker: cleanLine(speaker, 120) } : {}),
    });
  }
  return cues.sort((a, b) => a.timeSec - b.timeSec);
}

export function publicEpisode({ store, door }, id, revision) {
  const item = door.getItem(id);
  return item?.kind === 'podcast' && !item.sourceId && !store.privacy.isPrivate(id)
    && item.media?.transcript && (revision === undefined || item.media.transcript.revision === revision) ? item : null;
}

/** One guarded fetch path for episode requests and preparation. */
export function createTranscriptLoader(fetchFn) {
  const inFlight = new Map();
  return function load(id, media, signal) {
    const { revision, url, type } = media.transcript;
    const key = `${id}:${revision}`;
    if (inFlight.has(key)) return inFlight.get(key);
    if (inFlight.size >= MAX_IN_FLIGHT || signal?.aborted) return Promise.resolve([]);
    const request = (async () => {
      try {
        const answer = await fetchFn(url, {
          headers: { Accept: TRANSCRIPT_TYPES.join(', ') },
          maxBytes: MAX_BYTES, timeoutMs: 10_000, maxRedirects: 3, httpsOnly: true, signal,
        });
        return !signal?.aborted && answer.status === 200
          ? parseTranscript(answer.body, type, answer.headers?.['content-type'], media.durationSec)
          : [];
      } catch {
        return [];
      }
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, request);
    return request;
  };
}

export function transcriptRoute(store, load, transcripts, madeHere) {
  return {
    method: 'POST',
    path: '/api/sources/transcript',
    door: 'person',
    maxBodyBytes: 1024,
    async handle({ body, door }) {
      if (body?.consent !== TRANSCRIPT_CONSENT || typeof body.id !== 'string' || !/^(?:feed|src)-[a-f0-9]{24}$/.test(body.id)
        || typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)
        || Object.keys(body).some((key) => !['id', 'revision', 'consent'].includes(key))) {
        throw new CounterphaseError('Choose Load transcript on the episode page.', 'invalid_request');
      }
      const { id, revision } = body;
      // One that was made on this computer is read from its file. Nothing is fetched.
      const own = madeHere?.(door, id);
      if (own?.revision === revision) {
        const cues = own.read();
        if (!cues?.length) return UNAVAILABLE;
        transcripts.remember(id, revision, cues);
        return { body: { state: 'shown', cues } };
      }
      const current = () => publicEpisode({ store, door }, id, revision);
      const item = current();
      if (!item) return UNAVAILABLE;
      const cached = transcripts.read(id, revision);
      if (cached) return { body: { state: 'shown', cues: cached.cues } };
      const cues = await load(id, item.media);
      if (!cues.length || !current()) return UNAVAILABLE;
      transcripts.remember(id, revision, cues);
      return { body: { state: 'shown', cues } };
    },
  };
}
