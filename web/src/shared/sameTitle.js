/**
 * Whether a heading in a text says the title again that the page already shows above it. Case, spaces, punctuation and
 * the kind of quotes do not count, nor does "Re:" or "Fwd:" in front. The title may also carry the name of the
 * publication, as "[Quay Post] The storm" or "The storm - Quay Post", while the heading has only "The storm".
 * Used by the server for the sender's own layout of a mail, and by the page for articles and for Focus.
 */
const normal = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/[\p{Cf}\uFE0F]/gu, '').replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
const REPLY_RE = /^\s*(?:(?:re|fwd?|aw|wg|tr)\s*:\s*)+/i;
const PREFIX_RE = /^\s*\[[^\]]+\]\s*/;
const SUFFIX_RE = /^(.*\S)\s+[-–—|·]\s+\S.*$/su;

/** @param {string} heading @param {string} title */
export function repeatsTitle(heading, title) {
  const said = normal(String(heading || '').replace(REPLY_RE, ''));
  if (!said) return false;
  const whole = String(title || '').replace(REPLY_RE, '');
  const bare = whole.replace(PREFIX_RE, '').replace(REPLY_RE, '');
  return [whole, bare, whole.replace(SUFFIX_RE, '$1'), bare.replace(SUFFIX_RE, '$1')].some((one) => normal(one) === said);
}
