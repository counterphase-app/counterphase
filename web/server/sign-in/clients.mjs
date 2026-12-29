/**
 * Which app registrations Counterphase signs in with. None is in the code: the owner of a copy creates them (docs/web-sign-in.md)
 * and names them here. Without one, signing in with that provider is not offered.
 *
 * In order: `counterphase.toml` (the same section the Mac app reads for Outlook), then the environment, which is where a
 * build puts its own. Google calls the second value of a desktop client a secret, but says that such a client cannot keep one;
 * it is still kept out of every answer to the page and out of the repository.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MICROSOFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO_ID = '00000000-0000-0000-0000-000000000000';
const GOOGLE_ID = /^[\w.-]{1,200}\.apps\.googleusercontent\.com$/;
const GOOGLE_SECRET = /^[\w-]{8,200}$/;
const MAX_FILE_BYTES = 256 * 1024;

/** @typedef {{ microsoft: { clientId: string } | null, google: { clientId: string, clientSecret: string } | null }} Clients */

/** Where the Mac app keeps it unless the person chose another folder. @param {NodeJS.ProcessEnv} env */
export function configFile(env = process.env) {
  if (env.COUNTERPHASE_TOML) return env.COUNTERPHASE_TOML;
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'counterphase', 'counterphase.toml');
}

/**
 * Only `[accounts.outlook]` and `[accounts.google]` with their `client_id` and `client_secret`. Everything else in the file
 * belongs to the Mac app and is not read here.
 * @param {string} text @returns {Record<string, Record<string, string>>}
 */
export function readSections(text) {
  const sections = {};
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s+|\s+$/g, '');
    if (!line || line.startsWith('#')) continue;
    const header = /^\[\s*([\w.-]+)\s*\]$/.exec(line);
    if (header) {
      current = ['accounts.outlook', 'accounts.google'].includes(header[1]) ? (sections[header[1]] ||= {}) : null;
      continue;
    }
    const pair = /^(client_id|client_secret)\s*=\s*"([^"\\]*)"\s*(#.*)?$/.exec(line);
    if (current && pair) current[pair[1]] = pair[2];
  }
  return sections;
}

/** @param {{ env?: NodeJS.ProcessEnv, file?: string }} [options] @returns {Clients} */
export function readClients({ env = process.env, file = configFile(env) } = {}) {
  let sections = {};
  try {
    const stat = fs.statSync(file);
    if (stat.isFile() && stat.size <= MAX_FILE_BYTES) sections = readSections(fs.readFileSync(file, 'utf8'));
  } catch {
    // No file: only the environment.
  }
  const outlook = sections['accounts.outlook'] || {};
  const google = sections['accounts.google'] || {};
  const microsoftId = [outlook.client_id, env.COUNTERPHASE_MS_CLIENT_ID].find((one) => usableMicrosoft(one));
  const ownGoogle = usableGoogle(google.client_id, google.client_secret);
  const builtGoogle = usableGoogle(env.COUNTERPHASE_GOOGLE_CLIENT_ID, env.COUNTERPHASE_GOOGLE_CLIENT_SECRET);
  return {
    microsoft: microsoftId ? { clientId: microsoftId.trim() } : null,
    google: ownGoogle ? { clientId: google.client_id.trim(), clientSecret: google.client_secret.trim() }
      : builtGoogle ? { clientId: String(env.COUNTERPHASE_GOOGLE_CLIENT_ID).trim(), clientSecret: String(env.COUNTERPHASE_GOOGLE_CLIENT_SECRET).trim() } : null,
  };
}

/** Empty, an unexpanded `$(…)` from a build and the example's zero GUID count as none, as in the Mac app. */
const usableMicrosoft = (value) => typeof value === 'string' && MICROSOFT_ID.test(value.trim()) && value.trim() !== ZERO_ID;
const usableGoogle = (id, secret) => typeof id === 'string' && typeof secret === 'string' && GOOGLE_ID.test(id.trim()) && GOOGLE_SECRET.test(secret.trim());
