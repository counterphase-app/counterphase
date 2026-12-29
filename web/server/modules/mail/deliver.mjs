/**
 * Brings one change to the mailbox. It can be called again after a connection that broke at any moment: it first looks
 * where the mail is, so nothing is done twice, and no mail is ever taken away before it is in the other folder.
 */
import { AccountError } from '../../account-error.mjs';
import { parseMessage } from './mime.mjs';
import { EXCERPT_BYTES, identify } from './sync.mjs';

const DAY_MS = 86_400_000;
const MAX_ASKED = 20;

/**
 * @param {{ box: import('./imap.mjs').Mailbox, table: ReturnType<typeof import('./table.mjs').openMailTable>, change: import('./change-table.mjs').Change }} parts
 * @returns {Promise<{ rows: { n: number, folder?: string, uid?: number, isSeen?: boolean }[], gone: number[], to?: import('./change-table.mjs').Place }>}
 *   `rows` is where everything is now, and `gone` is what another program took away before
 */
export async function deliver({ box, table, change }) {
  return change.to ? move({ box, table, change }) : mark({ box, table, change });
}

async function mark({ box, table, change }) {
  const isSeen = change.kind === 'read';
  const rows = [];
  for (const [path, mails] of byFolder(table, change)) {
    const uids = await placesIn({ box, table, source: change.source, path, mails });
    if (uids.size) await box.markSeen([...uids.values()], isSeen);
    rows.push(...[...uids.keys()].map((n) => ({ n, isSeen })));
  }
  return { rows, gone: missing(change.mails, rows) };
}

async function move({ box, table, change }) {
  const { source } = change;
  const to = change.to.path ? change.to : await findOrMake({ box, table, source, place: change.to });
  const rows = [];
  for (const [path, mails] of byFolder(table, change)) {
    if (path === to.path) rows.push(...mails.flatMap(({ n }) => (table.placeOf(n) ? [{ n, folder: path, uid: table.placeOf(n).uid }] : [])));
    else rows.push(...(await moveFrom({ box, table, source, from: path, to: to.path, mails })));
  }
  return { rows, gone: missing(change.mails, rows), to };
}

async function moveFrom({ box, table, source, from, to, mails }) {
  const before = await placesIn({ box, table, source, path: from, mails });
  const here = mails.filter(({ n }) => before.has(n));
  if (here.length && box.canMove()) await box.move(here.map(({ n }) => before.get(n)), to);
  else if (here.length) {
    // A copy can be there already, from a connection that broke before the answer came.
    const there = await locate({ box, table, source, path: to, mails: here });
    await box.open(from, { toChange: true });
    const left = here.filter(({ n }) => !there.has(n));
    if (left.length) await box.copy(left.map(({ n }) => before.get(n)), to);
    await box.takeOut(here.map(({ n }) => before.get(n)));
  }
  const after = await locate({ box, table, source, path: to, mails });
  return mails.filter(({ n }) => after.has(n) || before.has(n)).map(({ n }) => ({ n, folder: to, uid: after.get(n) }));
}

/** Where the mailbox has them. An earlier change can have been refused, so that is not always where the person saw them. */
function byFolder(table, { mails, from }) {
  const groups = new Map();
  for (const mail of mails) {
    const path = table.placeOf(mail.n)?.folder ?? from?.path;
    if (path) groups.set(path, [...(groups.get(path) || []), mail]);
  }
  return groups;
}

const missing = (mails, rows) => mails.filter(({ n }) => !rows.some((row) => row.n === n)).map(({ n }) => n);

/** The numbers these messages have in a folder now, which is then open. Those that are gone are missing. @returns {Promise<Map<number, number>>} */
async function placesIn({ box, table, source, path, mails }) {
  const { uidValidity } = await box.open(path, { toChange: true });
  const folder = table.folders(source).find((one) => one.path === path);
  const known = new Map(mails.map((mail) => [mail.n, table.placeOf(mail.n)]).filter(([, place]) => place?.folder === path).map(([n, { uid }]) => [n, uid]));
  let found = new Map();
  if (known.size && folder?.uidValidity === uidValidity) {
    const there = await box.flags([...known.values()]);
    found = new Map([...known].filter(([, uid]) => there.has(uid)));
  }
  const lost = mails.filter(({ n }) => !known.has(n) || folder?.uidValidity !== uidValidity);
  if (lost.length) for (const [n, uid] of await locate({ box, table, source, path, mails: lost, isOpen: true })) found.set(n, uid);
  return found;
}

/** Finds messages in a folder by what they are, because a message gets another number in every folder. */
async function locate({ box, table, source, path, mails, isOpen = false }) {
  if (!mails.length) return new Map();
  const { uidValidity } = isOpen ? { uidValidity: null } : await box.open(path);
  const isKnown = table.folders(source).find((folder) => folder.path === path)?.uidValidity === uidValidity;
  const known = isKnown ? table.known(source, path) : new Map();
  const found = new Map();
  for (const [uid, { id }] of known) for (const mail of mails) if (mail.id === id) found.set(mail.n, uid);
  if (found.size) {
    const there = await box.flags([...found.values()]);
    for (const [n, uid] of found) if (!there.has(uid)) found.delete(n);
  }
  const look = async (uids) => {
    if (uids.length) await box.fetch(uids, ({ uid, raw }) => mails.filter((mail) => isSame(mail, raw)).forEach(({ n }) => found.set(n, uid)), { bytes: EXCERPT_BYTES });
  };
  const left = () => mails.filter(({ n }) => !found.has(n));
  // What just arrived in a folder has its highest numbers.
  if (left().length) await look((await box.listSince(Math.min(...mails.map(({ at }) => at)) - 2 * DAY_MS)).filter((uid) => !known.has(uid)).slice(0, mails.length + MAX_ASKED));
  for (const { messageId } of left().slice(0, MAX_ASKED)) if (/^[\x21-\x7e]{3,900}$/.test(messageId)) await look((await box.findId(messageId)).slice(0, 5));
  return found;
}

function isSame({ externalId, messageId }, raw) {
  if (externalId.startsWith('m-')) return identify(raw) === externalId;
  return Boolean(messageId) && parseMessage(raw, { totalBytes: raw.length }).messageId === messageId;
}

/** The folder with this task. Only an archive is made when there is none. */
async function findOrMake({ box, table, source, place }) {
  const find = async () => {
    table.saveFolders(source, await box.folders());
    return table.folders(source).find(({ role }) => role === place.role);
  };
  let folder = await find();
  if (!folder && place.role === 'archive') {
    await box.makeFolder(place.name);
    folder = await find();
  }
  if (!folder) throw new AccountError('refused', 'This mailbox has no folder for that.');
  return { path: folder.path, name: folder.name, role: folder.role };
}
