/**
 * What the page says about the screen, on its way to an agent. The page leaves out what is private, and here it is looked
 * at once more through the agents' door, because only the server knows every rule: an item, a mail or an account that the
 * agent may not see is gone, and words that stand in something private are taken out wherever they are. So are sign-in
 * codes, sign-in links and pickup codes (sign-in-codes.mjs).
 */
import { isSignInLinkMail, withoutSignInSecrets } from '../../sign-in-codes.mjs';
import { line, paragraphs } from '../ask/answer.mjs';

const MAX_THINGS = 260;
const MIN_SECRET = 5;
/** `private` is the only word about something private. */
const PRIVATE = Object.freeze({ role: 'private', name: 'private' });
const ROLES = ['item', 'button', 'field', 'choice', 'tick', 'slider', 'tab', 'switch', 'option', 'menuitem', 'private'];
const STATES = ['on', 'chosen', 'here', 'unfolded', 'off', 'fixed', 'ticked'];
const REF_RE = /^[a-z][a-z0-9-]{0,40}$/;
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => line(typeof value === 'string' ? value : '', max);

/** @param {{ store: any, doors: any }} ctx @param {{ alsoSees?: (id: string) => boolean }} [options]   `alsoSees`: archived mail, which only Ask can read */
export function createCleaner({ store, doors }, { alsoSees = () => false } = {}) {
  let known = { revision: '', words: /** @type {string[]} */ ([]) };

  /** Titles, names and addresses that only stand in what is private. A name that is also in something open stays. */
  function secrets() {
    const revision = store.getRevision();
    if (known.revision === revision) return known.words;
    const wordsIn = (all) => new Set([...all].flatMap((item) => [item.title, item.author, item.sender, item.account, ...(/^(.*?)\s*<([^<>]+)>$/.exec(item.author || '')?.slice(1) || [])])
      .filter((one) => typeof one === 'string' && one.trim().length >= MIN_SECRET).map((one) => one.replace(/\s+/g, ' ').trim().toLowerCase()));
    const all = doors.person.listAll();
    const open = doors.agents.listAll();
    const seen = wordsIn(open.values());
    const words = [...wordsIn([...all.values()].filter(({ id }) => !open.has(id)))].filter((one) => !seen.has(one)).sort((a, b) => b.length - a.length);
    known = { revision, words };
    return words;
  }
  /**
   * Whether this is mail that is there for its link: then no address stays in what is said of it. Reading it through the
   * agents' door also makes its code known, wherever on the page that then stands.
   */
  function isLinkMail(id) {
    const item = typeof id === 'string' ? doors.agents.getItem(id) : null;
    return item?.kind === 'mail' && isSignInLinkMail(item);
  }
  function scrub(value, isLink = false) {
    let out = value;
    for (const word of secrets()) {
      for (let at = out.toLowerCase().indexOf(word); at >= 0; at = out.toLowerCase().indexOf(word, at + 7)) out = `${out.slice(0, at)}private${out.slice(at + word.length)}`;
    }
    return withoutSignInSecrets(out, isLink);
  }
  const sees = (id) => typeof id === 'string' && (doors.agents.getItem(id) !== null || doors.agents.listAll().has(id) || alsoSees(id));
  const seesDraft = (draft) => isRecord(draft) && typeof draft.account === 'string' && doors.agents.seesSource(draft.account) && (draft.reply === undefined || sees(draft.reply));
  const mayHave = ({ item, draft }) => (item === undefined || sees(item)) && (draft === undefined || seesDraft(draft));

  function cleanThing(thing, isLinkOpen) {
    if (!isRecord(thing)) return [];
    if (thing.role === 'private' || !mayHave(thing)) return [PRIVATE];
    if (!REF_RE.test(thing.ref)) return [];
    const isLink = isLinkOpen || isLinkMail(thing.item) || isLinkMail(thing.draft?.reply);
    return [{
      ref: thing.ref, role: ROLES.includes(thing.role) ? thing.role : 'button', name: scrub(text(thing.name, 160), isLink),
      ...(thing.item ? { item: thing.item } : {}), ...(typeof thing.value === 'string' ? { value: scrub(paragraphs(thing.value), isLink) } : {}),
      ...(Array.isArray(thing.options) ? { options: thing.options.slice(0, 40).map((one) => scrub(text(one, 60), isLink)) } : {}),
      ...(Array.isArray(thing.state) ? { state: thing.state.filter((one) => STATES.includes(one)) } : {}), ...(thing.asks === true ? { asks: true } : {}), ...(thing.viaMail === true ? { viaMail: true } : {}),
    }];
  }

  return {
    scrub,
    /** @param {any} said @returns {any | null} */
    page(said) {
      if (!isRecord(said) || !Array.isArray(said.things)) return null;
      // The open mail first: what it holds can stand anywhere else on the page.
      const isLink = isLinkMail(said.open) || isLinkMail(said.selected?.item);
      for (const thing of said.things.slice(0, MAX_THINGS)) isLinkMail(thing?.item);
      const things = said.things.slice(0, MAX_THINGS).flatMap((thing) => cleanThing(thing, isLink)).filter((one, at, all) => one.role !== 'private' || all[at - 1]?.role !== 'private');
      const isPrivateOpen = said.isPrivateOpen === true || (said.open !== undefined && !sees(said.open));
      const cursor = isRecord(said.cursor) && things.some(({ ref }) => ref === said.cursor.ref) ? said.cursor : null;
      const selected = isRecord(said.selected) && sees(said.selected.item) && typeof said.selected.text === 'string' ? said.selected : null;
      return {
        place: scrub(text(said.place, 60)), things, ...(isPrivateOpen ? { isPrivateOpen } : said.open ? { open: said.open } : {}), ...(sees(said.row) ? { row: said.row } : {}),
        ...(cursor ? { cursor: { ref: cursor.ref, at: Number(cursor.at) || 0, ...(typeof cursor.selected === 'string' ? { selected: scrub(paragraphs(cursor.selected), isLink) } : {}) } } : {}),
        ...(selected ? { selected: { item: selected.item, text: scrub(paragraphs(selected.text), isLink).slice(0, 6000) } } : {}),
        ...(said.isCovered === true ? { isCovered: true } : {}), ...(Number.isInteger(said.more) ? { more: said.more } : {}),
      };
    },
    /** One part of the page: its words, its HTML or how it looks. @param {any} said @returns {string | null} */
    part(said) {
      if (!isRecord(said) || typeof said.text !== 'string') return null;
      if (!mayHave(said)) return 'private';
      return scrub(paragraphs(said.text), isLinkMail(said.item) || isLinkMail(said.draft?.reply));
    },
  };
}

const quote = (value) => JSON.stringify(value);
/**
 * As the agent reads it. Words of others are in quotes.
 * @param {any} page @param {{ nameOf: (id: string) => string }} how   What the agent calls an item
 */
export function describeThings(page, { nameOf }) {
  const row = ({ ref, role, name, item, value, options, state = [], asks, viaMail }) => {
    if (role === 'private') return '- private';
    const marks = [...state, asks && 'the person confirms', viaMail && 'only through write_mail'].filter(Boolean).join(', ');
    return `- ${ref} ${role} ${item && role === 'item' ? `${nameOf(item)} ` : ''}${quote(name)}${value === undefined ? '' : ` = ${quote(value)}`}${options ? ` of ${quote(options)}` : ''}${marks ? ` [${marks}]` : ''}`;
  };
  return [
    `Place: ${page.place}`,
    ...(page.isCovered ? ['A window of Counterphase is in front of the page. Only the person can use it.'] : []),
    ...(page.isPrivateOpen ? ['Open item: private'] : page.open ? [`Open item: ${nameOf(page.open)}`] : []), ...(page.row ? [`Selected row: ${nameOf(page.row)}`] : []),
    ...(page.selected ? [`Selected text, in ${nameOf(page.selected.item)}: ${quote(page.selected.text)}`] : []),
    ...(page.cursor ? [`Cursor: in ${page.cursor.ref}${page.cursor.selected ? `, with this selected: ${quote(page.cursor.selected)}` : `, after ${page.cursor.at} characters`}`] : []),
    'In view:', ...page.things.map(row), ...(page.more ? [`… and ${page.more} more`] : []),
  ].join('\n');
}
