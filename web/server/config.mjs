// SECURITY REVIEW REQUIRED
/** Saved setup answers. No secrets and no feed content. */
import path from 'node:path';

import { CounterphaseError } from './errors.mjs';
import { ensureDataDir, JsonFile } from './storage.mjs';

export const CONFIG_FORMAT = 'counterphase-server-config-1';
/** Enough for the list of a feed reader that someone used for years. */
export const MAX_FEEDS = 300;

/**
 * The remote MCP endpoint is off unless `config.json` holds exactly `remoteMcp: { enabled: true }`.
 * Anything else — absent, a non-object, extra keys, or `enabled` that is not `true` — is off, so a
 * malformed value can never switch it on and never quarantines the rest of the config.
 * @param {any} config
 */
export function remoteMcpEnabled(config) {
  const flag = config?.remoteMcp;
  if (!flag || typeof flag !== 'object' || Array.isArray(flag)) return false;
  const keys = Object.keys(flag);
  return keys.length === 1 && keys[0] === 'enabled' && flag.enabled === true;
}

/**
 * @typedef {{ url: string, title: string, topic?: string, module?: string }} FeedConfig   `module` is missing in a feed from before
 * @typedef {{
 *   format: string,
 *   ai: null | { type: 'none' | 'skipped' } | { type: 'cli', cli: string, model: string }
 *       | { type: 'api', provider: string, model: string } | { type: 'local', server: string, model: string },
 *   interests: null | { status: 'chosen' | 'skipped', topics: string[] },
 *   accounts: null | 'later',
 *   feeds: FeedConfig[],
 *   isSettingUp?: true,   The person did not start yet, so no AI works
 *   proposal?: { use?: import('./setup-parts.mjs').Use, topics: string[], feeds: FeedConfig[], ai?: { label: string, choice: object }, at: number },   From an agent, until the person starts
 * }} ServerConfig
 */

export function createConfigFile(dataDir) {
  const file = new JsonFile(path.join(dataDir, 'config.json'), {
    validate: (value) => value.format === CONFIG_FORMAT && Array.isArray(value.feeds),
  });
  return {
    /** @returns {Promise<ServerConfig>} */
    async read() {
      return (await file.read()) || { format: CONFIG_FORMAT, ai: null, interests: null, accounts: null, feeds: [] };
    },
    /** @param {ServerConfig} config */
    async write(config) {
      if (config.feeds.length > MAX_FEEDS) {
        throw new CounterphaseError(`Up to ${MAX_FEEDS} feeds are supported.`, 'too_many_feeds');
      }
      await ensureDataDir(dataDir);
      await file.write(config);
    },
  };
}
