import { answersPerson, isAnsweredIn } from './conversations.mjs';
import { extractDeliveryWindow } from '../tracking/rules.mjs';
import { classifyCategory, unwrapHideMyEmail } from './classify.mjs';
/** One mail, its files and its pictures, and lists of mail outside the inbox. All of it for the person alone. */
import { AccountError } from '../../account-error.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { timeLabel } from '../../feed-store.mjs';
import { clip, cleanLine } from '../../text.mjs';
import { MAX_FILE_BYTES } from './imap.mjs';
import { htmlPicturesOf, renderMailHtmlDocument, visiblePicturesOf } from './html-document.mjs';
import { decodeTransfer, parsePeople } from './mime.mjs';
import { asDataUrl, fetchPictures, isReported, isWorthRetrying, pictureKind, whyNotDrawn } from './pictures.mjs';
import { imagesOf, picturesOf } from './safe-html.mjs';
import { sizeLabel, syncMailbox, toRow } from './sync.mjs';
import { openAsMail, toListItem, unfinished } from './outgoing-view.mjs';
import { encodeMailCursor, findAfterCursor, parseMailCursor } from './table.mjs';
import { leaveAt, leftAt } from './unsubscribe.mjs';
import { initialsOf } from '../../../src/shared/initials.js';

function displayCategory(mail, isBulk = false) {
  const category = classifyCategory({ ...mail, isBulk });
  if (category === 'other') return {};
  const text = [mail.title, mail.text || mail.excerpt].filter(Boolean).join('\n');
  const deliveryWindow = category === 'delivery' ? extractDeliveryWindow(text) : '';
  const deliveryDay = category === 'delivery' && /\b(?:deliver(?:y|ed)|arriv(?:ing|es?|al))\s+(?:on\s+)?(today|tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i.exec(text)?.[1];
  return { displayCategory: category, ...(deliveryWindow ? { deliveryWindow } : {}), ...(deliveryDay ? { deliveryDay } : {}) };
}

const PER_PAGE = 50;
const FOLDER_REFRESH_GAP_MS = 10_000;
const MAX_REST_BYTES = 4 * 1024 * 1024;
const MAX_LOOK_CHARS = 200_000;
/** Not part of a conversation. */
const ASIDE = ['drafts', 'bin', 'junk'];
const BOXES = ['inbox', 'drafts', 'sent', 'archive'];
const TONES = ['amber', 'teal', 'violet', 'blue', 'coral', 'green', 'rose'];

/** The same sender always has the same colour. */
const toneOf = (address) => TONES[[...address.toLowerCase()].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 9973, 7) % TONES.length];

const markOf = (name) => initialsOf(cleanLine(name)) || '?';

const notFound = () => new CounterphaseError('This mail is no longer here.', 'not_found');
const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * @param {{ table: ReturnType<typeof import('./table.mjs').openMailTable>, store: any, now: () => number, fetchFn: any, days: () => number, fullInbox?: () => boolean,
 *   accounts: () => { source: string, label: string }[], withBox: <T>(source: string, work: (box: import('./imap.mjs').Mailbox) => Promise<T>) => Promise<T> }} parts
 */
export function createReading({ table, store, now, fetchFn, days, fullInbox = () => false, accounts, withBox, alone, selfAddressOf = () => undefined }) {
  const labelOf = (source) => accounts().find((one) => one.source === source)?.label || 'Mail';
  /** In-flight and recent background refreshes for custom folders, keyed by `${account}\0${path}`. */
  const folderRefreshes = new Map();
  const folderKey = (account, path) => `${account}\0${path}`;

  function startFolderRefresh(account, path, { force = false } = {}) {
    const key = folderKey(account, path);
    const entry = folderRefreshes.get(key) || { running: null, error: '', refreshedAt: 0, rerun: false };
    folderRefreshes.set(key, entry);
    if (entry.running) {
      if (force) entry.rerun = true;
      return entry;
    }
    if (!force && entry.refreshedAt && now() - entry.refreshedAt < FOLDER_REFRESH_GAP_MS) return entry;
    entry.error = '';
    entry.rerun = false;
    entry.running = alone(account, () => withBox(account, (open) => syncMailbox({ box: open, table, source: account, now: now(), days: days(), fullInbox: fullInbox(), only: path })))
      .then(() => {
        entry.error = '';
        entry.refreshedAt = now();
      }, (err) => {
        entry.error = err?.message || 'Could not reach your mailbox.';
        entry.refreshedAt = now();
      })
      .finally(() => {
        entry.running = null;
        store.touch();
        if (entry.rerun) {
          entry.rerun = false;
          startFolderRefresh(account, path, { force: true });
        }
      });
    return entry;
  }

  function checkedAtFor({ box, account, path }) {
    if (box === 'folder') {
      return table.folders(account).find((folder) => folder.path === path)?.checkedAt ?? null;
    }
    const sources = account ? [account] : accounts().map(({ source }) => source);
    const times = sources
      .flatMap((source) => table.folders(source).filter(({ role }) => role === box).map(({ checkedAt }) => checkedAt))
      .filter((at) => Number.isFinite(at));
    return times.length ? Math.max(...times) : null;
  }

  /** Where a message is now. The inbox first, then a place that has its text. */
  function placeOf(id) {
    const places = table.places(id);
    const roles = new Map(places.length ? table.folders(places[0].source).map(({ path, role }) => [path, role]) : []);
    const place = places.find(({ folder }) => roles.get(folder) === 'inbox') || places.find(({ data }) => data.text) || places[0];
    if (!place) throw notFound();
    // What the person did shows at once, but a file is still where the mailbox has it.
    const row = table.lightById(id)?.find(({ n }) => n === place.n);
    return { ...place, role: row?.role ?? roles.get(place.folder) ?? '', shownIn: row?.folder ?? place.folder };
  }

  function privateMark(row) {
    const cause = store.privacy.causeOfMail({ id: row.id, sourceId: row.source, sender: row.data.from.address.toLowerCase(), folder: row.role === 'inbox' ? 'INBOX' : row.shownIn ?? row.folder, thread: row.thread });
    return cause ? { private: { by: cause.by } } : {};
  }

  /** An answer is as private as what it answers. @param {import('./outgoing-table.mjs').Outgoing} row */
  function markOfDraft({ id, source, data }) {
    const cause = store.privacy.causeOfMail({ id, sourceId: source, sender: '', folder: 'Drafts', thread: data.reply?.thread || [] })
      || (data.reply && store.privacy.causeOfMail({ id: data.reply.id, sourceId: source, sender: '', folder: 'Drafts', thread: data.reply.thread }));
    if (cause) return { private: { by: cause.by } };
    if (data.reply?.private) return { private: data.reply.private };
    if (data.reply && table.places(data.reply.id).length) return privateMark(placeOf(data.reply.id));
    if (!data.forward) return {};
    const { origin, private: wasPrivate } = data.forward;
    if (wasPrivate) return { private: wasPrivate };
    if (table.places(origin).length) return privateMark(placeOf(origin));
    return {};
  }

  /** Everything of a message that the page can show without asking the provider. */
  function shown(place) {
    const { id, at, source, shownIn, role, data } = place;
    const { title, author, from, to, cc, text, rich, html, files, isCut, excerpt } = data;
    const inside = new Set(files.flatMap(({ cid }) => (cid ? [`cid:${cid}`] : [])));
    const row = table.lightById(id)?.[0];
    const conversation = row?.conversation;
    const leave = leaveAt({ role, data });
    const left = leave && leftAt(table.changes, from.address);
    const htmlDoc = html ? renderMailHtmlDocument(html, { pictures: {}, plainText: text ?? excerpt, title }) : null;
    const allPictures = [...new Set([...picturesOf(rich || []), ...htmlPicturesOf(html)])];
    return {
      id, title, author, from, to, cc, at, ...privateMark(place),
      ...displayCategory(data, Boolean(data.isBulk || data.unsubscribe)),
      ...([from, ...to].some(({ address } = {}) => unwrapHideMyEmail(address)) ? {
        relayAddresses: [from, ...to].map(({ address }) => address).filter((address) => unwrapHideMyEmail(address)),
      } : {}),
      text: text ?? excerpt, ...(rich ? { rich } : {}),
      ...(htmlDoc ? { html: htmlDoc.html } : {}),
      // Only the first lines are kept of archived mail, and a very long one is cut.
      ...(text === undefined || isCut ? { hasRest: true } : {}),
      files: files.flatMap(({ name, bytes, path, event }, n) => (name ? [{ n, name, size: sizeLabel(bytes), ...(path && bytes <= MAX_FILE_BYTES ? {} : { isAway: true }), look: lookOf(name), ...(event ? { event } : {}) }] : [])),
      pictures: allPictures.filter((one) => !one.startsWith('cid:') || inside.has(one)).length,
      ...(leave ? { unsubscribe: { at: leave, ...(left ? { leftAt: left } : {}) } } : {}),
      box: role || 'folder', folder: table.folders(source).find(({ path }) => path === shownIn)?.name || shownIn, account: labelOf(source),
      conversation: row ? conversationOf(row) : [],
    };
  }

  /** Oldest first, each message once. */
  function conversationOf(rowOrKey) {
    const seen = new Map();
    const list = typeof rowOrKey === 'string'
      ? (table.conversations().get(rowOrKey) || [])
      : table.conversationOf(rowOrKey);
    for (const row of list) if (!seen.has(row.id) && !ASIDE.includes(row.role)) seen.set(row.id, row);
    const messages = [...seen.values()].slice(0, 50).map((row) => {
      const { data } = table.read(row.n);
      return { id: row.id, at: row.at, author: data.author, excerpt: data.excerpt, isMine: row.role === 'sent' };
    });
    // SMTP can accept a reply well before the provider makes its Sent copy visible.
    // Only attach an accepted reply to its exact parent in the sending mailbox.
    for (const { id, source, state, data } of table.outgoing.all()) {
      if (state !== 'sent' || !data.reply || data.copy !== 'waiting') continue;
      if (seen.get(data.reply.id)?.source !== source || table.isSent(source, data.messageId)) continue;
      messages.push({ id, at: data.sentAt, author: '', excerpt: cleanLine(data.text, 220), isMine: true });
    }
    return messages.sort((a, b) => b.at - a.at).slice(0, 50).reverse();
  }

  const answering = () => new Map(table.outgoing.all().filter((row) => row.data.reply && unfinished(row) && row.state !== 'sent').map((row) => [row.data.reply.id, row.id]));

  function open(id, { withItem = false, source = '' } = {}) {
    const written = table.outgoing.get(id);
    if (!withItem && unfinished(written)) return { ...openAsMail(written), ...markOfDraft(written), account: labelOf(written.source) };
    const answer = answering().get(id);
    const place = placeOf(id);
    if (source && place.source !== source) throw notFound();
    return {
      ...shown(place), ...(answer ? { answer } : {}),
      ...(withItem ? { item: asItem({
        ...place, folder: place.shownIn, role: [...BOXES, 'bin', 'junk'].includes(place.role) ? place.role : 'folder',
      }) } : {}),
    };
  }

  /** The whole message row from the provider (not persisted). */
  async function fetchWholeRow(place) {
    return withBox(place.source, async (box) => {
      let found;
      await box.open(place.folder);
      await box.fetch([place.uid], (message) => (found = toRow(message, { source: place.source, now: now(), externalId: place.data.externalId, maxChars: MAX_LOOK_CHARS })), { bytes: MAX_REST_BYTES });
      if (!found) throw notFound();
      return found;
    });
  }

  /** The whole text of a mail that is only here in part. It is not kept. */
  async function rest(id) {
    const place = placeOf(id);
    const row = await fetchWholeRow(place);
    const { hasRest: _hasRest, ...whole } = shown({ ...place, data: row.data });
    return row.data.isCut ? { ...whole, isCut: true } : whole;
  }

  /** Whether the text that is kept here is only a part of the mail. */
  const isPart = (id) => {
    const { data } = placeOf(id);
    return data.text === undefined || Boolean(data.isCut);
  };

  /** The bytes of a file, only from the mailbox itself. */
  async function readFile(place, { path, encoding = '', bytes }) {
    if (!path) throw new CounterphaseError('Open this file in your mail program.', 'not_found');
    if (bytes > MAX_FILE_BYTES) throw new CounterphaseError('This file is too large to open here. Open it in your mail program.', 'too_large');
    return withBox(place.source, async (box) => {
      await box.open(place.folder);
      return decodeTransfer(await box.part(place.uid, path), encoding);
    });
  }

  async function file({ id, n, toSave }) {
    const place = placeOf(id);
    const one = Number.isInteger(n) ? place.data.files[n] : undefined;
    if (!one?.name) throw notFound();
    const bytes = await readFile(place, one);
    const name = safeName(one.name);
    if (toSave) return { name, data: bytes.toString('base64') };
    const picture = pictureKind(bytes);
    if (picture) return { name, picture: asDataUrl(picture, bytes) };
    if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return { name, pdf: bytes.toString('base64') };
    if (lookOf(one.name) === 'text') return { name, text: clip(new TextDecoder().decode(bytes), MAX_LOOK_CHARS) };
    throw new CounterphaseError('This file is not what its name says, so it is not shown here. You can save it.', 'invalid_request');
  }

  /** The last mail whose pictures did not all come, so that trying again asks for those alone. One mail, in memory only. */
  let halfLoaded = null;

  /** Which pictures a mail that is here has, and their words. Nothing is loaded. The smallest are lines and logos. */
  function picturesIn(id) {
    const { rich, html } = placeOf(id).data;
    if (html) {
      const seen = new Set(visiblePicturesOf(html));
      const all = new Map(html.slots.filter(({ key, w, h }) => seen.has(key) && !(w && w < 64) && !(h && h < 40)).map(({ key, alt }) => [key, alt || '']));
      return [...all].map(([key, words]) => ({ key, words }));
    }
    return imagesOf(rich || []).filter(({ width }) => !(width < 64)).map(({ src, cid, alt }) => ({ key: src || `cid:${cid}`, words: alt || '' }));
  }

  /** `retry` asks again only for what may come this time. The page is told how many are missing and why, never which address. */
  async function pictures({ id, retry }) {
    const place = placeOf(id);
    const data = place.data.rich || place.data.html ? place.data : (await fetchWholeRow(place)).data;
    const inText = picturesOf(data.rich || []);
    // The layout and the text can name two sizes of one picture. The person sees the layout, so its pictures come first
    // under the limits, and only they count.
    const seen = new Set(data.html ? visiblePicturesOf(data.html) : inText);
    const wanted = [...new Set([...seen, ...htmlPicturesOf(data.html), ...inText])];
    const before = retry === true && halfLoaded?.id === id ? halfLoaded : null;
    const due = before ? wanted.filter((one) => seen.has(one) && isWorthRetrying(before.failed[one])) : wanted;
    const fetched = await fetchPictures(due.filter((one) => !one.startsWith('cid:')), fetchFn, before?.total);
    const found = { ...before?.found, ...fetched.found };
    const failed = { ...before?.failed, ...fetched.failed };
    for (const one of due) if (one.startsWith('cid:')) failed[one] = 'absent';
    const attached = place.data.files.filter(({ cid }) => cid && due.includes(`cid:${cid}`));
    for (const { cid, bytes } of attached) failed[`cid:${cid}`] = bytes < MAX_REST_BYTES ? 'many' : 'large';
    const inside = attached.filter(({ bytes }) => bytes < MAX_REST_BYTES).slice(0, 20);
    for (const { cid } of inside) failed[`cid:${cid}`] = 'unreachable';
    if (inside.length) {
      await withBox(place.source, async (box) => {
        await box.open(place.folder);
        for (const { cid, path, encoding } of inside) {
          const bytes = decodeTransfer(await box.part(place.uid, path), encoding);
          const kind = pictureKind(bytes);
          if (kind) found[`cid:${cid}`] = asDataUrl(kind, bytes);
          else failed[`cid:${cid}`] = whyNotDrawn(bytes);
        }
      }).catch(() => {});
    }
    const htmlDoc = data.html ? renderMailHtmlDocument(data.html, { pictures: found, hasAsked: true, plainText: data.text ?? data.excerpt, title: data.title }) : null;
    for (const one of Object.keys(found)) delete failed[one];
    const reasons = [...seen].map((one) => failed[one]).filter(isReported);
    const canRetry = reasons.some(isWorthRetrying);
    halfLoaded = canRetry ? { id, found, failed, total: fetched.total } : null;
    /** @type {Record<string, number>} */
    const failures = {};
    for (const reason of reasons) failures[reason] = (failures[reason] || 0) + 1;
    return { pictures: found, missing: reasons.length, failures, canRetry, ...(htmlDoc ? { html: htmlDoc.html } : {}) };
  }

  function selfMail(source, author) {
    const address = (/<([^<>]+)>$/.exec(author || '')?.[1] || author || '').toLowerCase();
    return address && address === selfAddressOf(source)?.toLowerCase() ? { isSelf: true } : {};
  }

  /** @param {import('./table.mjs').MailRow & { role: string, conversation?: string }} row */
  function asItem(row) {
    const { data, source, id, at, role, folder } = row;
    const other = role === 'sent' || role === 'drafts' ? data.to[0] : data.from;
    const name = other?.name || other?.address || '';
    const mail = table.lightById(id)?.find((one) => one.n === row.n) || row;
    return {
      id, kind: 'mail', module: 'mail', sourceLabel: labelOf(source), author: role === 'sent' || role === 'drafts' ? (name ? `To ${name}` : 'No address yet') : data.author,
      avatarInitials: markOf(name),
      avatarTone: toneOf(other?.address || name),
      title: data.title, gist: data.excerpt, body: data.text ?? data.excerpt, timestampLabel: timeLabel(at, now()), priority: 'normal', chips: [],
      publishedAt: at, status: 'active', saved: false, pinned: false, userNote: '', read: row.isSeen, sortOrder: 0,
      mail: { ...describe(mail, role || 'folder', folder), ...displayCategory(data, Boolean(data.isBulk || data.unsubscribe)), ...selfMail(source, data.from?.address) }, ...privateMark({ ...row, shownIn: row.folder, role }),
    };
  }

  function writtenItem(row) {
    const to = parsePeople(row.data.to)[0];
    const name = to?.name || to?.address || cleanLine(row.data.to, 80);
    return { ...toListItem(row, name), sourceLabel: labelOf(row.source), avatarInitials: markOf(name), avatarTone: toneOf(to?.address || name), timestampLabel: timeLabel(row.changedAt, now()), ...markOfDraft(row) };
  }

  function describe(row, box, folder) {
    const all = table.conversationOf(row);
    return {
      account: row.source, box, ...(box === 'folder' ? { folder } : {}), conversation: row.conversation || row.id,
      count: new Set(all.filter(({ role }) => !ASIDE.includes(role)).map(({ id }) => id)).size || 1,
      hasFiles: Boolean(row.hasFiles), isAnswered: isAnswered(row, all),
      // Only the mailbox's flag says so: no later message of the person's own. The list keeps a fresh reply in view.
      ...(row.isAnswered && !all.some(({ role, at }) => role === 'sent' && at >= row.at) ? { answeredBy: 'flag' } : {}),
      ...(row.isReply ? { isReply: true } : {}),
      ...(row.isBulk || row.isAutomated ? { isAutomatedOrBulk: true } : {}),
      ...(row.invitation ? { invitation: row.invitation } : {}),
    };
  }

  const answeredIds = (onlyIds = null) => table.answeredInboxIds(onlyIds);

  /** In the mailbox, or by a message of the person that came later in the conversation. See conversations.mjs. */
  const isAnswered = (row, all) => isAnsweredIn(row, all) || Boolean(table.repliedHere?.().has(row.id));

  /** One row for each conversation, newest first. Uses incremental SQL cursor paging when `all()` is not loaded. */
  function list({ box, account = '', path = '', cursor = null }) {
    const { slice, hasMore } = table.folderPage({ box, account, path, cursor, limit: PER_PAGE });
    const last = slice.at(-1);
    const items = slice.map((entry) => (entry.kind === 'outgoing' ? writtenItem(entry.row) : asItem({ ...table.read(entry.n), role: entry.role })));
    return { items, hasMore, ...(hasMore && last ? { nextCursor: encodeMailCursor(last.at, last.id) } : {}) };
  }

  async function listBox(query) {
    const box = query.get('box');
    const account = query.get('account') || '';
    const path = query.get('folder') || '';
    let cursor = null;
    if (query.has('cursor')) {
      cursor = parseMailCursor(query.get('cursor'));
      if (!cursor) throw invalid('Choose which mail to show.');
    } else if (query.has('before')) {
      const rawBefore = query.get('before');
      const at = rawBefore === '' ? NaN : Number(rawBefore);
      if (!Number.isFinite(at)) throw invalid('Choose which mail to show.');
      if (query.has('beforeId')) {
        const id = query.get('beforeId');
        if (!id || id.length > 200) throw invalid('Choose which mail to show.');
        cursor = { at, id };
      } else {
        cursor = { at };
      }
    }
    if (!(BOXES.includes(box) || box === 'folder')) throw invalid('Choose which mail to show.');
    if (account && !accounts().some(({ source }) => source === account)) throw notFound();
    let refreshEntry = null;
    if (box === 'folder') {
      if (!table.folders(account).some((folder) => folder.path === path)) throw notFound();
      const refreshMode = query.get('refresh');
      if (!cursor && refreshMode !== '0') {
        refreshEntry = startFolderRefresh(account, path, { force: refreshMode === '1' });
      } else {
        refreshEntry = folderRefreshes.get(folderKey(account, path)) || null;
      }
    }
    const page = list({ box, account, path, cursor });
    const checkedAt = checkedAtFor({ box, account, path });
    const downloaded = checkedAt !== null || (box === 'drafts' && page.items.length > 0);
    const message = refreshEntry?.error || undefined;
    return {
      ...page,
      checkedAt,
      downloaded,
      ...(box === 'folder' ? { refreshing: Boolean(refreshEntry?.running) } : {}),
      ...(message ? { message } : {}),
    };
  }

  /** Folders without a place of their own in the menu, including cached check time and count. */
  const folders = () => {
    const counts = table.folderCounts();
    return {
      accounts: accounts().map(({ source, label }) => ({
        account: source,
        label,
        ...(!store.privacy.isSourceOpen(source) ? { private: true } : {}),
        folders: table.folders(source)
          .filter(({ role }) => !BOXES.includes(role))
          .map(({ path, name, role, checkedAt }) => ({ path, name, role, checkedAt: checkedAt ?? null, count: counts.get(`${source}\0${path}`) || 0 })),
      })),
    };
  };

  return {
    open, rest, isPart, file, pictures, picturesIn, listBox, folders, asItem, writtenItem, placeOf, privateMark, markOfDraft, readFile, answeredIds,
    async refreshFolder(account, path) {
      if (!accounts().some(({ source }) => source === account) ||
          !table.folders(account).some((folder) => folder.path === path)) throw notFound();
      const current = folderRefreshes.get(folderKey(account, path));
      const entry = current?.running ? current : startFolderRefresh(account, path, { force: true });
      while (entry.running) await entry.running;
      return !entry.error;
    },
    /** The mails that the person is answering here, each with its draft. */
    answering,
    /** What the list needs to know about an item from the inbox. */
    describeItem(item, sortOf = () => ({}), later = undefined, hasDraft = false) {
      const row = table.lightById(item.id)?.[0];
      if (!row) return { ...item, mail: { account: item.account, box: '', conversation: item.id, count: 1, hasFiles: Boolean(item.extra?.attachments), isAnswered: false } };
      const address = /<([^<>]+)>$/.exec(item.author)?.[1] || item.author;
      // A person answering the person's own mail, for the list's floor (places/mail/kinds.js). See conversations.mjs.
      const all = table.conversationOf(row);
      const answersYou = row.role === 'inbox' && !item.private && answersPerson({ ...row, isAnswered: false }, all, { isBulk: row.isBulk, isAutomated: row.isAutomated, from: { address } });
      return { ...item, read: row.isSeen, avatarTone: toneOf(address), mail: { ...describe(row, row.role || 'folder', row.folder), ...(answersYou ? { answersYou: true } : {}), ...displayCategory({ author: item.author, title: item.title, excerpt: item.gist, text: item.body }, row.isBulk), ...sortOf(item, row), ...selfMail(row.source, item.author), ...(hasDraft ? { hasDraft } : {}), ...(later && item.status === 'later' ? { until: later.until } : {}) } };
    },
  };
}

/** What the page can show itself. Judged again by the first bytes when the file is there. */
const lookOf = (name) => (/\.(png|jpe?g|gif|webp)$/i.test(name) ? 'picture' : /\.pdf$/i.test(name) ? 'pdf' : /\.(txt|md|csv|log|ics|eml)$/i.test(name) ? 'text' : '');

const RESERVED_RE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
/** A name that is safe in a folder of any system, and that shows what kind of file it is. */
export function safeName(name) {
  const plain = cleanLine(name, 400).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '') || 'file';
  const [, stem, end = ''] = /^(.*?)(\.[^.\s]{1,12})?$/.exec(plain);
  return `${RESERVED_RE.test(plain) ? '_' : ''}${stem.slice(0, 100).trim() || 'file'}${end}`;
}

/** For the page. @param {unknown} err */
export function readable(err) {
  if (err instanceof AccountError) return new CounterphaseError(err.message, err.kind === 'gone' ? 'not_found' : err.kind === 'refused' ? 'conflict' : 'unavailable');
  return err;
}
