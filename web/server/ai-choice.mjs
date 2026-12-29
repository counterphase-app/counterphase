/** One choice of an AI, in the form that setup saves and Settings sends. Says only whether it is well formed. */
import net from 'node:net';

import { CLIS, LOCAL_SERVERS } from './ai-detect.mjs';
import { PROVIDERS } from './credentials.mjs';
import { CounterphaseError } from './errors.mjs';
import { looksLikeSecret } from './secrets-guard.mjs';

export const DEFAULT_MODEL = 'default';
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,99}$/;

const invalid = (message) => new CounterphaseError(message, 'invalid_input');

/** @typedef {{ type: 'cli', cli: string, model: string } | { type: 'local', server: string, model: string }
 *   | { type: 'api', provider: string, model: string, address?: string }} Choice */

/** @returns {Choice} Only the known fields. Throws when something is wrong with them */
export function readChoice(input) {
  const { type, cli, server, provider, address, model = DEFAULT_MODEL } = input && typeof input === 'object' ? input : {};
  if (typeof model !== 'string' || !MODEL_RE.test(model) || looksLikeSecret(model)) throw invalid('That is not a valid model name.');
  if (type === 'cli' && Object.hasOwn(CLIS, cli)) return { type, cli, model };
  if (type === 'local' && Object.hasOwn(LOCAL_SERVERS, server) && model !== DEFAULT_MODEL) return { type, server, model };
  if (type === 'api' && Object.hasOwn(PROVIDERS, provider)) {
    if (provider !== 'custom') return { type, provider, model };
    if (model === DEFAULT_MODEL) throw invalid('Enter the name of the model.');
    return { type, provider, address: readAddress(address), model };
  }
  throw invalid('Choose an AI from the list.');
}

/** The address of a service that speaks the OpenAI format, without the last slash. Plain http only on the person's own network. */
export function readAddress(text) {
  let url;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw invalid('Enter the whole address, such as https://ai.example.com/v1.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || looksLikeSecret(url.href)) {
    throw invalid('Enter only the address, without a name, key or anything after a question mark.');
  }
  if (url.protocol === 'http:' && !isOwnNetwork(url.hostname)) throw invalid('An address outside your own network has to start with https.');
  return url.href.replace(/\/+$/, '');
}

const OWN_NETWORK = new net.BlockList();
for (const [address, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]]) OWN_NETWORK.addSubnet(/** @type {string} */ (address), /** @type {number} */ (bits));
OWN_NETWORK.addAddress('::1', 'ipv6');
OWN_NETWORK.addSubnet('fc00::', 7, 'ipv6');

/** This computer, or one in the person's own network. */
export function isOwnNetwork(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) return OWN_NETWORK.check(host, net.isIPv6(host) ? 'ipv6' : 'ipv4');
  return host === 'localhost' || host.endsWith('.local');
}
