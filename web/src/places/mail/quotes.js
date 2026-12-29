const ATTRIBUTION = /^On .{3,500} wrote:$/i;
const FORWARD = /(?:^|\n)[\s>]*(?:[-–]+\s*Forwarded message|Begin forwarded message:|[-–]+\s*Original Message)/i;
export const hasForwardedHeader = (text) => FORWARD.test(text);
const normalized = (text) => text.replace(/\s+/g, ' ').trim();

export function isReplyAttribution(text) {
  return ATTRIBUTION.test(normalized(text));
}

export function earlierMessageText(state, id) {
  const selected = state.selectedItem?.id;
  const messages = state.mail.details?.[selected]?.conversation || [];
  const at = messages.find(({ id: other }) => other === id)?.at
    ?? (selected === id ? state.selectedItem?.publishedAt : undefined);
  return new Set(messages.flatMap((message) => {
    const detail = state.mail.details[message.id];
    return message.id !== id && message.at < at && detail?.isLoaded && !detail.hasRest && !detail.isCut && detail.text
      ? [normalized(detail.text)] : [];
  }));
}

export function repeatsEarlier(text, earlier) {
  return Boolean(normalized(text)) && !hasForwardedHeader(text) && earlier.has(normalized(text));
}

export function plainQuoteStart(lines, earlier) {
  if (!earlier.size || hasForwardedHeader(lines.join('\n'))) return -1;
  const firstContent = lines.findIndex((line) => line.trim());
  let markedStart = lines.length;
  while (markedStart > firstContent + 1 && (!lines[markedStart - 1].trim() || /^\s*>/.test(lines[markedStart - 1]))) markedStart--;
  for (let start = firstContent + 1; start < markedStart; start++) {
    if (!/^\s*On\s/i.test(lines[start])) continue;
    for (let end = start; end < Math.min(start + 4, markedStart); end++) {
      if (!isReplyAttribution(lines.slice(start, end + 1).join(' '))) continue;
      const quoted = lines.slice(end + 1);
      const marked = quoted.every((line) => !line.trim() || /^\s*>/.test(line));
      const text = (marked ? quoted.map((line) => line.replace(/^\s*> ?/, '')) : quoted).join('\n');
      if (repeatsEarlier(text, earlier)) return start;
      break;
    }
  }
  if (markedStart < lines.length) {
    const text = lines.slice(markedStart).map((line) => line.replace(/^\s*> ?/, '')).join('\n');
    if (repeatsEarlier(text, earlier)) return markedStart;
  }
  return -1;
}

const isBlank = (node) => node.nodeName === 'BR' || (node.nodeType === 3 && !node.textContent.trim());

// Move only a terminal quotation. Keeping the existing nodes preserves formatting and links
// inside the sandboxed message document.
export function foldFrameQuote(doc, earlier) {
  if (!earlier.size || doc.querySelector('[data-cp-quoted-history]') || hasForwardedHeader(doc.body.innerText || '')) return false;
  const quotes = doc.querySelectorAll('blockquote');
  for (const quote of Array.from(quotes).reverse()) {
    if (quote.parentElement.closest('blockquote, table, details') || quote.querySelector('img, .ap-blocked')) continue;
    let terminal = true;
    for (let node = quote; node !== doc.body; node = node.parentElement) {
      for (let next = node.nextSibling; next; next = next.nextSibling) {
        if (!isBlank(next)) terminal = false;
      }
    }
    if (!terminal) continue;

    let start = quote;
    let previous = quote.previousSibling;
    while (previous && isBlank(previous)) previous = previous.previousSibling;
    if (previous && isReplyAttribution(previous.textContent)) start = previous;
    const lines = (quote.innerText || quote.textContent).trim().split('\n');
    if (isReplyAttribution(lines[0])) lines.shift();
    if (!repeatsEarlier(lines.join('\n'), earlier)) continue;
    const before = doc.createRange();
    before.setStart(doc.body, 0);
    before.setEndBefore(start);
    if (!before.toString().trim()) continue;

    const details = doc.createElement('details');
    details.dataset.cpQuotedHistory = '';
    const summary = doc.createElement('summary');
    summary.textContent = 'Quoted history';
    summary.style.cssText = 'cursor:pointer;padding-block:5px;font-size:0.875em';
    details.append(summary);
    start.before(details);
    for (let node = start, next; node; node = next) {
      next = node.nextSibling;
      details.append(node);
      if (node === quote) break;
    }
    return true;
  }
  return false;
}
