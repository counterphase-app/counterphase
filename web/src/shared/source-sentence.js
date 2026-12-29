const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const normalise = value => String(value ?? '').replace(/\s+/gu, ' ').trim();

/** Match a complete sentence from one source block, preserving its words and punctuation. */
export function sourceContainsClaim(text, claim) {
  if (typeof claim !== 'string') return false;
  const target = normalise(claim);
  if (!/[.!?][”"'’)]*$/u.test(target) || !/\p{L}/u.test(target)) return false;
  if (/^["'“‘]|https?:\/\/|\bwww\.|<[a-z!/]/i.test(target)) return false;
  for (const block of String(text ?? '').split(/\n\s*\n/u)) {
    const source = normalise(block);
    if (!source.includes(target)) continue;
    for (const { segment } of sentences.segment(source)) {
      if (segment.trim() === target) return true;
    }
  }
  return false;
}
