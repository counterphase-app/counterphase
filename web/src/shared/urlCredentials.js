const SECRET_PARAM_RE = /^(api[_-]?key|key|token|access[_-]?token|auth|secret|password|passwd|pwd|sig|signature|private)$/i;

/** Recognise URL credentials using the same check for setup, import and browser copy. */
export function urlCarriesSecret(value) {
  try {
    const url = new URL(value);
    return Boolean(url.username || url.password || [...url.searchParams.keys()].some((name) => SECRET_PARAM_RE.test(name)));
  } catch {
    return false;
  }
}

/** An address that by its own words signs somebody in or confirms them. */
export const ONE_TIME_URL = /[/?&=#._-](?:magic(?:[-_]?link)?|token|otp|sign[-_]?in|log[-_]?in|verify|verification|confirm(?:ation)?|activat(?:e|ion)|passwordless|reset|auth|one[-_]?time)(?=$|[/?&=#._-])/i;
