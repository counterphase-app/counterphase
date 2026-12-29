import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A few tests read fixtures that live elsewhere in the Counterphase repository. Plugin hosts copy
// `web/` (including tests/) without them, so those tests skip in an installed copy. Inside the
// repository they always run, and fail loudly if a fixture goes missing.
const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const REPO_ROOT = path.resolve(WEB_ROOT, '..');

export const IN_REPO_CHECKOUT =
  existsSync(path.join(REPO_ROOT, '.agents', 'plugins', 'marketplace.json')) ||
  existsSync(path.join(REPO_ROOT, 'legacy', 'mac-app', 'Packages', 'ToplineKit', 'Package.swift'));

export const REPO_ONLY_SKIP = IN_REPO_CHECKOUT
  ? false
  : 'needs repository fixtures that are not shipped with the installed plugin';
