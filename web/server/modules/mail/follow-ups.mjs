/** Local waiting-for-reply reminders. Only the person’s Mail page reads or changes them. */
import { CounterphaseError } from '../../errors.mjs';

const DAY_MS = 86_400_000;
const MESSAGE_ID = /^<[^<>\s@]+@[^<>\s@]+>$/;
const addressOf = (person) => String(person?.address || '').trim().toLowerCase();
const missing = () => new CounterphaseError('This sent message is no longer available in Mail.', 'not_found');

export const FOLLOW_UP_TABLES = `
  CREATE TABLE IF NOT EXISTS mail_follow_ups (
    source TEXT NOT NULL, id TEXT NOT NULL, message_id TEXT NOT NULL, sent_at INTEGER NOT NULL,
    subject TEXT NOT NULL, recipients TEXT NOT NULL, due_at INTEGER NOT NULL,
    PRIMARY KEY (source, id)
  ) WITHOUT ROWID;`;

export function openFollowUpTable(db, onChange = () => {}) {
  const list = db.prepare(`SELECT id, source, subject, due_at AS dueAt,
    EXISTS (SELECT 1 FROM mail_messages AS m WHERE m.source = f.source AND m.id = f.id) AS canOpen
    FROM mail_follow_ups AS f ORDER BY due_at, id`);
  const put = db.prepare(`INSERT INTO mail_follow_ups VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source, id) DO UPDATE SET due_at = excluded.due_at`);
  const cancel = db.prepare('DELETE FROM mail_follow_ups WHERE source = ? AND id = ?');
  const forget = db.prepare('DELETE FROM mail_follow_ups WHERE source = ?');
  const has = db.prepare('SELECT 1 FROM mail_follow_ups WHERE source = ? AND id = ?');
  // Require a later incoming message from a recipient that names the actual sent Message-ID.
  // A sibling reply sharing an older conversation root does not qualify.
  const resolve = db.prepare(`DELETE FROM mail_follow_ups AS f WHERE f.source = ? AND EXISTS (
    SELECT 1 FROM mail_messages AS m
    JOIN mail_folders AS folder ON folder.source = m.source AND folder.path = m.folder
    WHERE m.source = f.source AND m.at > f.sent_at AND m.id <> f.id
      AND folder.role NOT IN ('sent', 'drafts', 'junk', 'bin')
      AND NOT EXISTS (
        SELECT 1 FROM mail_messages AS copy JOIN mail_folders AS loc
          ON loc.source = copy.source AND loc.path = copy.folder
        WHERE copy.id = m.id AND copy.source = m.source AND loc.role IN ('sent', 'drafts')
      )
      AND COALESCE(m.data ->> '$.isAutomated', 0) = 0
      AND COALESCE(m.data ->> '$.isBulk', 0) = 0
      AND COALESCE(m.data ->> '$.isFutureDate', 0) = 0
      AND m.data ->> '$.unsubscribe' IS NULL
      AND LOWER(TRIM(m.data ->> '$.from.address')) IN (SELECT value FROM json_each(f.recipients))
      AND (m.data ->> '$.inReplyTo' = f.message_id
        OR f.message_id IN (SELECT value FROM json_each(m.data, '$.refs')))
  )`);
  function changed(result) {
    if (result.changes) onChange();
    return result;
  }
  return {
    list: () => list.all(),
    keep: ({ source, id, messageId, at, subject, recipients, dueAt }) =>
      changed(put.run(source, id, messageId, at, subject, JSON.stringify(recipients), dueAt)),
    cancel: (source, id) => changed(cancel.run(source, id)),
    forget: (source) => changed(forget.run(source)),
    has: (source, id) => Boolean(has.get(source, id)),
    resolve: (source) => changed(resolve.run(source)),
  };
}

export function followUpRoutes({ table, accounts, now, onChange }) {
  const refs = table.followUps;
  const sources = () => new Set(accounts().map(({ source }) => source));
  const list = () => {
    const connected = sources();
    return { followUps: refs.list().filter(({ source }) => connected.has(source))
      .map((row) => ({ ...row, canOpen: Boolean(row.canOpen) })) };
  };
  const path = '/api/mail/follow-ups';
  return [
    { method: /** @type {const} */ ('GET'), path, door: /** @type {const} */ ('person'), onlyPage: true,
      handle() {
        for (const source of new Set(list().followUps.map((row) => row.source))) {
          if (refs.resolve(source).changes) onChange();
        }
        return { body: list() };
      },
    },
    { method: /** @type {const} */ ('POST'), path, door: /** @type {const} */ ('person'), onlyPage: true,
      handle({ body }) {
        const { id, source, dueAt } = body || {};
        if (typeof id !== 'string' || !id || typeof source !== 'string' || !sources().has(source)) throw missing();
        if (dueAt === null) {
          if (refs.cancel(source, id).changes) onChange();
          return { body: list() };
        }

        const time = now();
        if (!Number.isSafeInteger(dueAt) || dueAt <= time || dueAt > time + 31 * DAY_MS) {
          throw new CounterphaseError('Choose a follow-up time within the next month.', 'invalid_request');
        }
        const sentFolders = new Set(table.folders(source).filter(({ role }) => role === 'sent').map(({ path }) => path));
        const sent = table.places(id).find((row) => row.source === source && sentFolders.has(row.folder));
        if (!sent) throw missing();
        const { from, to, cc, messageId, title: subject, isFutureDate } = sent.data;
        const sender = addressOf(from);
        const recipients = [...new Set([...to, ...cc].map(addressOf))].filter((address) => address.includes('@') && address !== sender);
        if (isFutureDate || !MESSAGE_ID.test(messageId) || messageId.length > 250 || !recipients.length) {
          throw new CounterphaseError('Mail needs a message ID and a recipient to track replies.', 'invalid_request');
        }
        refs.keep({ id, source, messageId, at: sent.at, subject, recipients, dueAt });
        refs.resolve(source);
        onChange();
        return { body: { ...list(), alreadyAnswered: !refs.has(source, id) } };
      },
    },
  ];
}
