/**
 * Mail when the person goes back to a backup. What is in the mailbox does not go back in time, so the copy of it, what an
 * AI made of it and the changes for it stay as they are now. An old change that was still waiting must never be sent.
 * Only what is for later comes from the backup, like everything else that the person postponed, and drafts that are no longer
 * known here at all. One that was sent or deleted since keeps its id, so it does not come back.
 */
const STAYS = ['mail_folders', 'mail_messages', 'mail_threads', 'mail_sent_recipients', 'mail_made', 'mail_changes', 'mail_read_later', 'mail_follow_ups'];

/** What was on its way in the backup may have gone out, so the person is asked. */
function mergeOutgoing(then, now, isOutAccount) {
  const old = then.prepare("SELECT * FROM mail_outgoing WHERE state <> 'gone'").all();
  then.exec('DELETE FROM mail_outgoing');
  const put = then.prepare('INSERT INTO mail_outgoing (id, source, state, version, changed_at, claim, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const known = new Set();
  for (const { id, source, state, version, changed_at: at, claim, data } of now.prepare('SELECT * FROM mail_outgoing').all()) {
    known.add(id);
    put.run(id, source, state, version, at, claim, data);
  }
  for (const { id, source, state, version, changed_at: at, data } of old) {
    if (known.has(id) || isOutAccount(source)) continue;
    const wasGoing = ['waiting', 'sending', 'text'].includes(state);
    put.run(id, source, wasGoing ? 'unsure' : state, version, at, null, JSON.stringify({ ...JSON.parse(data), mayBeSent: true }));
  }
}

const hasTable = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
const tableColumns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => name));

/** @param {any} then   The database that is going to be used @param {any} now   The one in use until now @param {(source: string) => boolean} isOutAccount */
export function keepMailNow(then, now, isOutAccount) {
  for (const table of STAYS) {
    if (!hasTable(then, table)) continue;
    then.exec(`DELETE FROM ${table}`);
    // The current copy can predate a table when restoring immediately after an update.
    if (!hasTable(now, table)) continue;
    const allowed = tableColumns(then, table);
    for (const row of now.prepare(`SELECT * FROM ${table}`).iterate()) {
      const columns = Object.keys(row).filter((col) => allowed.has(col));
      if (!columns.length) continue;
      then.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map((col) => row[col]));
    }
  }
  if (hasTable(then, 'mail_outgoing') && hasTable(now, 'mail_outgoing')) mergeOutgoing(then, now, isOutAccount);
  if (hasTable(then, 'mail_search') && hasTable(now, 'mail_search')) {
    then.exec('DELETE FROM mail_search');
    const addWords = then.prepare('INSERT INTO mail_search (rowid, title, people, text) VALUES (?, ?, ?, ?)');
    for (const { n, title, people, text } of now.prepare('SELECT rowid AS n, title, people, text FROM mail_search').iterate()) addWords.run(n, title, people, text);
  }
  if (hasTable(then, 'mail_later')) {
    for (const { source } of then.prepare('SELECT DISTINCT source FROM mail_later').all()) if (isOutAccount(source)) then.prepare('DELETE FROM mail_later WHERE source = ?').run(source);
  }
}
