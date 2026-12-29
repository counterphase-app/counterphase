const promotion = /^(?:(?:[-*•]\s*)?(?:sponsors?\b|advertisements?\b|upcoming events?\b|(?:this episode is )?(?:sponsored by|brought to you by)\b|support our work\b|(?:buy|get) tickets\b))/i;
const linkHeading = /^(?:(?:useful|related|episode)\s+)?(?:links|resources)(?:\s+and\s+resources)?\s*:?$/i;
const urlPattern = /https?:\/\/[^\s<>"'“”]+/gi;

export function episodeNotes(body) {
  const prose = [];
  const links = new Map();
  for (const block of String(body || '').trim().split(/\n\s*\n/u)) {
    if (promotion.test(block.trim())) continue;
    const lines = [];
    for (const line of block.split('\n')) {
      const text = line.trim();
      if (!text || promotion.test(text) || linkHeading.test(text)) continue;
      const urls = [...text.matchAll(urlPattern)].map(([url]) => url.replace(/[.,!?;:)\]]+$/u, ''));
      for (const address of urls) {
        try {
          const url = new URL(address);
          if (!url.username && !url.password && !links.has(url.href)) links.set(url.href, url.hostname);
        } catch {
          // Broken links are omitted.
        }
      }
      const withoutLinks = text.replace(urlPattern, '').replace(/^[-*•]\s*|\s*[:–—-]\s*$/gu, '').trim();
      if (!urls.length || /[.!?]$/u.test(withoutLinks)) lines.push(withoutLinks);
    }
    if (lines.some(Boolean)) prose.push(lines.join('\n'));
  }
  return { text: prose.join('\n\n'), links: [...links] };
}
