/**
 * For `rollback --restore-data` of the installer: older data comes back the way it does on the page. What the person
 * deleted or made private since stays that way. The installer loads this from the version that is in use, and makes a
 * copy of the data first.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { BACKUP_FILE, DATABASE_FILE, hasBackupDatabase } from '../database.mjs';
import { CounterphaseError } from '../errors.mjs';
import { openFeedStore } from '../feed-store.mjs';
import { finish, putInPlace } from '../modules/keep/restore.mjs';

const exists = (file) => fs.access(file).then(() => true, () => false);

/**
 * Call it while no server runs.
 * @param {{ dataDir: string, folder: string, versionDir: string }} options   `versionDir` is of the version that will use the data
 * @returns {Promise<boolean>} False when there is nothing here yet that could have been made private or deleted
 */
export async function bringBack({ dataDir, folder, versionDir }) {
  if (!(await exists(path.join(dataDir, DATABASE_FILE))) && !(await exists(path.join(dataDir, BACKUP_FILE)))) return false;
  const canKeepPrivate = (await hasBackupDatabase(folder)) && (await exists(path.join(versionDir, 'web', 'server', 'choices.mjs')));
  if (!canKeepPrivate) throw new CounterphaseError('Your older data cannot come back, because something that you made private since could be open again. Go back without --restore-data to use the data you have now.', 'not_private');
  const store = await openFeedStore({ dataDir });
  try {
    // Finishes what is still being deleted from the copies.
    await store.maintain();
  } finally {
    await store.close();
  }
  await putInPlace({ dataDir, backup: { id: path.basename(folder), at: 0, kind: 'update', dir: folder }, at: Date.now(), preserveVersion: true });
  await finish(dataDir);
  return true;
}
