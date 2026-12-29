/**
 * Search in mail. First in what is here, which needs no network. Older mail is found by the provider, only when the person
 * asks for that, and what comes out of it stays here for a month so that it can be opened and moved like any other mail.
 */
import { keepBest } from '../../../src/shared/find/engine.js';
import { CounterphaseError } from '../../errors.mjs';
import { EXCERPT_BYTES, toRow } from './sync.mjs';
import { compareMailCursor, encodeMailCursor, findAfterCursor, parseMailCursor, wordsOf } from './table.mjs';
import { unfinished } from './outgoing-view.mjs';

const PER_PAGE = 50;
/** For one account and one question. */
const MAX_FETCHED = 50;
const MAX_FOLDERS = 40;
const MAX_REMEMBERED = 20;
/** Thrown away by the person or by the provider, so only found in the folder itself. */
const ASIDE = ['bin', 'junk'];
const ORDER = ['archive', 'inbox', 'sent', ''];
const BOXES = ['archive', 'sent', 'drafts'];

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * @param {{ table: ReturnType<typeof import('./table.mjs').openMailTable>, now: () => number, accounts: () => { source: string, label: string }[], asItem: (row: any) => object, isMarked: (row: any) => boolean,
 *   writtenItem?: (row: any) => object, withBox: <T>(source: string, work: (box: import('./imap.mjs').Mailbox) => Promise<T>) => Promise<T>, alone: <T>(source: string, work: () => Promise<T>) => Promise<T> }} parts
 */
export function createFinding({ table, now, accounts, asItem, writtenItem, isMarked, withBox, alone }) {
  /** What the provider found and the words here do not, by what was asked. @type {Map<string, { ids: Set<string>, isFull: boolean }>} */
  const asked = new Map();

  function readAsked({ words: text, accounts: sources, folder = '', box = '' } = {}) {
    const known = accounts().map(({ source }) => source);
    if (typeof text !== 'string' || typeof folder !== 'string' || !Array.isArray(sources) || !sources.length || !sources.every((source) => known.includes(source))
      || (folder && sources.length !== 1) || (box !== '' && (!BOXES.includes(box) || folder))) {
      throw invalid('Choose where to search.');
    }
    const words = wordsOf(text);
    const scope = [...new Set(sources)].sort();
    return { words, text, sources: scope, folder, box, key: JSON.stringify([words, scope, folder, box]) };
  }

  /** One row for each conversation: its newest message that has the words. */
  function find(query, paging = undefined) {
    const { words, text, sources, folder, box, key } = readAsked(query);
    if (!words.length) return { items: [], hasMore: false };
    let cursor = null;
    if (typeof paging === 'number' && Number.isFinite(paging)) cursor = { at: paging };
    else if (typeof paging === 'string') {
      cursor = parseMailCursor(paging);
      if (!cursor) throw invalid('Choose where to search.');
    } else if (paging && typeof paging === 'object') {
      if (!Number.isFinite(paging.at)) throw invalid('Choose where to search.');
      if (paging.id !== undefined && (typeof paging.id !== 'string' || !paging.id || paging.id.length > 200)) throw invalid('Choose where to search.');
      cursor = paging;
    }
    const numbers = new Set(table.search(text));
    const found = asked.get(key);
    const byN = new Map();
    for (const row of table.rowsByNumbers(numbers)) byN.set(row.n, row);
    if (found?.ids.size) {
      for (const id of found.ids) {
        for (const row of table.lightById(id) || []) byN.set(row.n, row);
      }
    }
    const candidates = [...byN.values()].sort((a, b) => b.at - a.at || b.n - a.n);
    const heads = new Map();
    for (const row of candidates) {
      if (!sources.includes(row.source) || (folder ? row.folder !== folder : ASIDE.includes(row.role))) continue;
      if (box && row.role !== box) continue;
      if (box === 'archive' && table.lightById(row.id)?.some(({ role }) => ['inbox', 'sent', 'drafts'].includes(role))) continue;
      const thread = box === 'drafts' ? row.id : (row.conversation || table.lightById(row.id)?.[0]?.conversation || row.id);
      if (!heads.has(thread)) heads.set(thread, row);
    }
    if (writtenItem && ['drafts', 'sent'].includes(box)) {
      for (const row of table.outgoing.all()) {
        if (!sources.includes(row.source) || !unfinished(row) || (row.state === 'sent' ? 'sent' : 'drafts') !== box) continue;
        if (matchesDraft(row.data, words)) heads.set(row.id, { id: row.id, at: row.changedAt, written: row });
      }
    }
    const ordered = [...heads.values()].sort(compareMailCursor);
    const start = findAfterCursor(ordered, cursor);
    const slice = ordered.slice(start, start + PER_PAGE);
    const hasMore = start + PER_PAGE < ordered.length;
    const last = slice.at(-1);
    // The same mail can be in two folders. The inbox says more than a folder with all mail.
    const best = ({ id, n }) => table.lightById(id)?.find((row) => row.role && !ASIDE.includes(row.role)) || { n };
    return {
      items: slice.map((row) => row.written ? writtenItem(row.written) : toItem(folder || box ? row : best(row))),
      hasMore,
      ...(hasMore && last ? { nextCursor: encodeMailCursor(last.at, last.id) } : {}),
      ...(found ? { isWhole: !found.isFull } : {}),
    };
  }
  const toItem = ({ n }) => {
    const row = table.read(n);
    return asItem({ ...row, role: table.folders(row.source).find(({ path }) => path === row.folder)?.role || '' });
  };

  /** The same answer, after the provider has looked too. One account that cannot be reached does not stop the others. */
  async function ask(query) {
    const { words, sources, folder, box, key } = readAsked(query);
    if (words.join('').length < 2) throw invalid('Type at least two letters.');
    const found = { ids: new Set(), isFull: false };
    const problems = [];
    await Promise.all(sources.map((source) => alone(source, () => withBox(source, (mailbox) => lookIn({ mailbox, source, words, only: folder, role: box, found }))).catch((err) => problems.push(err.message))));
    asked.delete(key);
    asked.set(key, found);
    if (asked.size > MAX_REMEMBERED) asked.delete(asked.keys().next().value);
    return { ...find(query), ...(problems.length ? { message: problems[0], isWhole: false } : {}) };
  }

  async function lookIn({ mailbox: box, source, words, only, role, found }) {
    const listed = await box.folders();
    table.saveFolders(source, listed);
    let left = MAX_FETCHED;
    for (const folder of foldersFor(listed, only, role)) {
      try {
        const { uidValidity } = await box.open(folder.path);
        table.openFolder(source, folder.path, { uidValidity });
        const known = table.known(source, folder.path);
        const uids = await box.findText(words);
        for (const uid of uids) if (known.has(uid)) found.ids.add(known.get(uid).id);
        const missing = uids.filter((uid) => !known.has(uid));
        if (missing.length > left) found.isFull = true;
        const some = missing.slice(0, left);
        left -= some.length;
        for (let at = 0; at < some.length; at += 10) {
          const rows = [];
          await box.fetch(some.slice(at, at + 10), (message) => rows.push(toRow(message, { source, now: now(), isArchive: true, foundAt: now() })), { bytes: EXCERPT_BYTES });
          table.add(source, folder.path, rows);
          rows.forEach(({ id }) => found.ids.add(id));
        }
      } catch (err) {
        // One folder that does not open must not stop the search.
        if (only || role || err.kind !== 'temporary' || err.isLost) throw err;
      }
    }
  }

  /** For Find, over every folder that is kept here. One entry for each mail, where the person would look for it first. */
  function findable() {
    const known = new Map(accounts().map(({ source, label }) => [source, label]));
    const folderNames = new Map();
    const folderNameOf = (source, folderPath) => {
      let map = folderNames.get(source);
      if (!map) {
        map = new Map(table.folders(source).map(({ path, name }) => [path, name]));
        folderNames.set(source, map);
      }
      return map.get(folderPath) || '';
    };
    const isShown = ({ source, role }) => known.has(source) && !ASIDE.includes(role);
    const placeOf = (id) => table.lightById(id)?.find(isShown);
    return {
      isName: table.words.isName,
      warm: table.words.warm,
      isPrivate: (id) => Boolean(placeOf(id)) && isMarked({ ...table.read(placeOf(id).n), role: placeOf(id).role }),
      index: {
        size: table.count(),
        lookup(word, isLast) {
          const numbers = table.words.lookup(word, isLast);
          const found = new Map();
          if (numbers.size) {
            for (const row of table.shownIdsByNumbers(numbers.keys())) {
              if (isShown(row)) keepBest(found, row.id, numbers.get(row.n));
            }
          }
          return found;
        },
      },
      read(id) {
        const row = placeOf(id);
        if (!row) return null;
        const { title, author, at, source, conversation, role } = row;
        return { id, kind: 'mail', title, author, source: known.get(source), at, conversation, account: source, place: role === 'inbox' ? '' : folderNameOf(source, row.folder) };
      },
    };
  }

  return { find, ask, findable };
}

function foldersFor(folders, only, role) {
  if (only) return folders.filter(({ path }) => path === only);
  if (role) return folders.filter((folder) => folder.role === role);
  const all = folders.find(({ isAll }) => isAll);
  if (all) return [all];
  const place = ({ role }) => (ORDER.includes(role) ? ORDER.indexOf(role) : ORDER.length);
  return folders.filter(({ role }) => ![...ASIDE, 'drafts'].includes(role)).sort((a, b) => place(a) - place(b)).slice(0, MAX_FOLDERS);
}

/** Local drafts use the same whole-word matching, with a prefix for the word still being typed. */
function matchesDraft({ subject, text, to, cc, bcc }, words) {
  const fold = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const tokens = new Set(fold([subject, text, to, cc, bcc].join(' ')).match(/[\p{L}\p{N}]+/gu) || []);
  const query = words.map(fold);
  return query.slice(0, -1).every((word) => tokens.has(word)) && [...tokens].some((word) => word.startsWith(query.at(-1)));
}
