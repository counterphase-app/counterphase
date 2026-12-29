// SECURITY REVIEW REQUIRED
/**
 * The one way out for signing in and sending. Everything goes through the safe fetcher that the module is given, over https
 * only and with no redirects, so a password or a token reaches the address it was meant for and nothing else.
 */
import { CounterphaseError } from '../../errors.mjs';

/** Nothing came back, so nobody knows whether it arrived. */
export class NoAnswer extends CounterphaseError {
  constructor(host) {
    super(`${host} did not answer. Try again in a moment.`, 'unavailable');
  }
}

/** @param {import('../../contract.mjs').ModuleContext['fetchFn']} fetchFn */
export function createHttp(fetchFn) {
  /** @param {string} url @param {{ method?: 'POST', token?: string, json?: unknown, form?: Record<string, string>, headers?: Record<string, string> }} [options] */
  return async function call(url, { method, token, json, form, headers = {} } = {}) {
    let answer;
    try {
      answer = await fetchFn(url, {
        headers: { Accept: 'application/json', ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(method ? { method } : {}),
        ...(json === undefined ? {} : { json: JSON.stringify(json) }),
        ...(form === undefined ? {} : { form: new URLSearchParams(form).toString() }),
        httpsOnly: true,
        maxRedirects: 0,
        maxBytes: 2 * 1024 * 1024,
      });
    } catch (err) {
      // Refused before anything was sent, such as a private address.
      if (err.code === 'private_address' || err.code === 'invalid_url') throw new CounterphaseError(err.message, 'invalid_request');
      throw new NoAnswer(new URL(url).hostname);
    }
    let value = null;
    try {
      value = JSON.parse(Buffer.from(answer.body).toString('utf8'));
    } catch {
      // A refusal, or some other kind of site.
    }
    return { status: answer.status, value: value && typeof value === 'object' ? value : null };
  };
}
