/**
 * An earlier version knows one switch for mail and calendars together, in a file. If the person goes back to it, that
 * switch must not share more than they chose here. So it is on only while nothing at all is private.
 */
import path from 'node:path';

import { sourceOfAccount } from '../../account-book.mjs';
import { MODULES } from '../../contract.mjs';
import { JsonFile } from '../../storage.mjs';

/** @param {import('../../contract.mjs').ModuleContext} ctx */
export function tellOldVersions({ dataDir, now, store, accounts }) {
  const file = new JsonFile(path.join(dataDir, 'modules', 'mcp.json'), { now });
  const { choices, privacy } = store;
  return {
    async update() {
      const all = accounts.all();
      const isAllOpen = all.length > 0 && all.every((account) => privacy.aiOf(sourceOfAccount(account)) === 'agent')
        && !choices.all('rule').size && !choices.all('mark').size && choices.modules().every(({ id, on, ready }) => on || ready === false || MODULES[id]?.defaultOff === true);
      const saved = await file.read();
      if ((saved?.shareMail === true) !== isAllOpen) await file.write({ ...saved, shareMail: isAllOpen });
    },
  };
}
