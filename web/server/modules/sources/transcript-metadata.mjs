import { createHash } from 'node:crypto';
import { assertFetchableUrl } from '../../safe-fetch.mjs';
import { safeHttpUrl } from '../../text.mjs';

export const TRANSCRIPT_TYPES = ['text/vtt', 'application/x-subrip', 'application/json', 'text/plain', 'text/html'];

const typeOf = (type) => String(type || '').split(';', 1)[0].trim().toLowerCase();

export function transcriptType(type) {
  const mime = typeOf(type);
  if (mime === 'application/srt' || mime === 'text/srt') return 'application/x-subrip';
  if (mime === 'application/json+transcript') return 'application/json';
  if (mime === 'application/xhtml+xml') return 'text/html';
  return TRANSCRIPT_TYPES.includes(mime) ? mime : undefined;
}

export function publisherTranscript(links, feedUrl, mediaUrl, durationSec) {
  let preferred;
  for (const link of links || []) {
    const url = safeHttpUrl(link.url, feedUrl);
    const type = transcriptType(link.type);
    if (!type || !url?.startsWith('https:')) continue;
    try {
      const address = assertFetchableUrl(url);
      address.hash = '';
      if (address.href === mediaUrl.split('#', 1)[0]) continue;
      if (preferred && TRANSCRIPT_TYPES.indexOf(preferred.type) <= TRANSCRIPT_TYPES.indexOf(type)) continue;
      preferred = { url: address.href, type };
    } catch {
      // An unusable transcript link does not make the episode unusable.
    }
  }
  if (!preferred) return undefined;
  const revision = createHash('sha256').update(JSON.stringify([feedUrl, mediaUrl, durationSec, preferred])).digest('hex');
  return { ...preferred, revision };
}
