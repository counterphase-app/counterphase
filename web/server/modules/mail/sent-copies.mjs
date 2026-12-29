/**
 * The copy of a sent mail in the folder for sent mail, once. Some providers put it there themselves, so the folder is always
 * looked through first. This never sends anything: a mail gets here after the mail server took it.
 */
import { keepsCopies } from './outlet.mjs';

/** The first time is only to look. What fails goes on at the next one, and after the last at the next start. */
const COPIES_MS = [2000, 15_000, 60_000, 10 * 60_000, 60 * 60_000];

/** @param {any} parts   As in outbox.mjs. `after` runs something later, unless Counterphase stops before that */
export function createSentCopies({ table, now, after, alone, visit, signInOf, readFolder, attachments, onChange, copiesMs = COPIES_MS }) {
  const { outgoing } = table;

  function follow(row, turn = 0) {
    if (turn < copiesMs.length) after(copiesMs[turn], () => settle(row.id, turn).catch(() => false).then((isDone) => (isDone ? undefined : follow(row, turn + 1))));
  }

  async function settle(id, turn) {
    const { source } = outgoing.get(id) || {};
    if (!source) return true;
    const signIn = await signInOf(source);
    return alone(source, async () => {
      const row = outgoing.get(id);
      if (row?.state !== 'sent' || row.data.copy !== 'waiting') return true;
      return visit(source, async (box) => {
        const findFolder = async () => (await box.folders()).find(({ role }) => role === 'sent');
        let folder = await findFolder();
        const isThere = async () => {
          if (!folder) return false;
          await box.open(folder.path);
          return (await box.findId(row.data.messageId)).length > 0;
        };
        if (!(await isThere())) {
          // Its text is nowhere else, so it stays here until the mailbox shows it. At the next start it is looked for again.
          if (turn === 0 || keepsCopies(signIn) || row.data.isPut) return false;
          if (!folder) await box.makeFolder('Sent');
          folder ||= (await findFolder()) || { path: 'Sent' };
          await box.append(folder.path, row.data.raw, { at: row.data.sentAt });
          outgoing.step(id, { from: ['sent'] }, { data: { isPut: true } }, now());
          if (!(await isThere())) return false;
        }
        // Keep the readable local copy until the Sent row is in the local mailbox.
        // A failed refresh retries the lookup, never the SMTP submission.
        if (!folder) return false;
        await readFolder(box, source, folder.path);
        if (!table.isSent(source, row.data.messageId)) return false;
        settled(id);
        onChange();
        return true;
      });
    });
  }
  /** What went out is in the mailbox now. Only its id stays, so that no older copy of the data can send it again. */
  function settled(id) {
    const before = outgoing.get(id);
    outgoing.step(id, { from: ['sent'] }, { data: ({ messageId, pastIds, sentAt, createdAt }) => ({ to: '', cc: '', subject: '', text: '', hasQuote: false, messageId, ...(pastIds ? { pastIds } : {}), sentAt, createdAt, copy: 'done' }) }, now());
    if (attachments && before?.data) {
      for (const f of [...(before.data.files || []), ...(before.data.removedFiles || [])]) void attachments.remove(f.id);
    }
  }
  return { follow, settled };
}
