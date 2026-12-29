/** Refuse secrets in structured setup input. Detection errs towards refusing, and never repeats the value. */
import { CounterphaseError } from './errors.mjs';
import { urlCarriesSecret } from '../src/shared/urlCredentials.js';

export { urlCarriesSecret };

const SECRET_KEY_RE = /(api[_-]?key|secret|token|passw|passphrase|credential|bearer|private[_-]?key|access[_-]?key|^key$|^auth$|authorization|cookie)/i;
const KNOWN_PREFIX_RE = /(^|[^A-Za-z0-9])(sk-[A-Za-z0-9_-]{8,}|sk_(live|test)_\w{8,}|AIza[\w-]{20,}|ya29\.[\w-]+|xai-[\w-]{12,}|gh[pousr]_\w{16,}|github_pat_\w{16,}|xox[a-z]-[\w-]{8,}|AKIA[A-Z0-9]{12,}|hf_[A-Za-z0-9]{16,}|gsk_\w{16,}|eyJ[\w-]{10,}\.[\w-]{10,}|Bearer\s+\S{8,}|-----BEGIN)/i;

export function looksLikeSecret(text) {
  if (KNOWN_PREFIX_RE.test(text)) return true;
  if (/^https?:\/\//i.test(text.trim())) return urlCarriesSecret(text.trim());
  // Long unbroken runs that mix letters and digits. Model names use separators, so they pass.
  return (text.match(/[A-Za-z0-9+/=]{24,}/g) || []).some((run) => /\d/.test(run) && /[A-Za-z]/.test(run));
}

/**
 * @param {unknown} input
 * @param {string} whereToEnter  Tells the person where a secret belongs
 */
export function assertNoSecrets(input, whereToEnter) {
  const visit = (value) => {
    if (typeof value === 'string') return looksLikeSecret(value);
    if (Array.isArray(value)) return value.some(visit);
    if (value && typeof value === 'object') {
      return Object.entries(value).some(([key, child]) => SECRET_KEY_RE.test(key) || looksLikeSecret(key) || visit(child));
    }
    return false;
  };
  if (visit(input)) {
    throw new CounterphaseError(
      `Refused: the input looks like it contains a key, password or token. Nothing was saved. ${whereToEnter}`,
      'secret_refused',
    );
  }
}
