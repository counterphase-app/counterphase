/** Where the sign-ins are kept in the credential store: one account-style name for each network. */
import { createHash } from 'node:crypto';

export const SETTINGS_FILE = 'social-actions.json';
const nameOf = (network) => `account-${createHash('sha256').update(`counterphase:social-actions:${network}`).digest('hex').slice(0, 12)}`;
export const SECRET_NAMES = Object.freeze({ bluesky: nameOf('bluesky'), mastodon: nameOf('mastodon') });
