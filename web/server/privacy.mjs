/**
 * Which items are private, and why. The strictest choice wins, and what cannot be told counts as private.
 *
 * An item is private by its account, by a rule or by a mark. That spreads to the whole conversation of a mail, and to
 * every note and event that was made from a private item, also after that item is gone.
 */
import { moduleOfItem } from './item-modules.mjs';

/** @typedef {import('./choices.mjs').Cause} Cause */
/** @typedef {{ type: 'sender' | 'domain' | 'folder', value: string }} Rule   `value` is an address, a domain, a folder or a source */

export const RULE_TYPES = Object.freeze(['sender', 'domain', 'folder']);
const STRICTNESS = ['account', 'rule', 'item'];
const REPLY_RE = /^\s*(?:(?:re|aw|antw|sv|vs|rif|fwd?|wg|tr|doorst)\s*(?:\[\d+\])?\s*:\s*)+/i;

/** A source of which nobody said anything. Feeds, public accounts and saved links are open, everything else is not. */
export const isPublicSource = (key) => /^(?:https?:\/\/|social:|saved:)/i.test(key || '');

/** What the person ticked when they removed an account or source. @param {any} body @returns {{ keepOwn: boolean, fromBackups: boolean }} */
export const readRemoval = (body) => ({ keepOwn: body?.withOwn !== true, fromBackups: body?.fromBackups === true });

/** The address behind a mail. Undefined when it has none that can be read. */
export function senderOf({ sender, author = '' }) {
  const address = sender ?? (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(author) || /^([^<>\s]+@[^<>\s]+)$/.exec(author))?.[1];
  return address ? address.trim().toLowerCase() : undefined;
}
const folderOf = ({ sourceId, folder }) => folder && `${sourceId}/${folder}`;
const sourcesOf = ({ sourceId, feedUrl, alsoIn = [] }) => (sourceId ? [sourceId] : [feedUrl, ...alsoIn]);
const bareSubject = (title) => title.replace(REPLY_RE, '').replace(/\s+/g, ' ').trim().toLowerCase();
const inDomain = (sender, domain) => sender.endsWith(`@${domain}`) || sender.endsWith(`.${domain}`);

/** What "always for this" would mean for an item. Null when it means nothing. @returns {Rule & { label: string } | null} */
export function ruleFor(item, type) {
  const isMail = moduleOfItem(item) === 'mail';
  if (type === 'sender' && !isMail) return item.feedUrl ? { type, value: sourcesOf(item)[0], label: item.sourceLabel || '' } : null;
  const sender = isMail && senderOf(item);
  const value = type === 'folder' ? isMail && folderOf(item) : type === 'domain' ? sender && sender.split('@').at(-1) : sender;
  return value ? { type, value, label: type === 'folder' ? item.folder : value } : null;
}

/** @param {Rule} rule */
function fits({ type, value }, item) {
  if (moduleOfItem(item) !== 'mail') return type === 'sender' && sourcesOf(item).includes(value);
  const isSource = isPublicSource(value) || !value.includes('@');
  if (type === 'sender' && isSource) return false;
  const known = type === 'folder' ? folderOf(item) : senderOf(item);
  if (!known) return true;
  return type === 'domain' ? inDomain(known, value) : known === value;
}

/**
 * @param {{ items: () => Map<string, any>, notes: () => Map<string, any>, choices: import('./choices.mjs').Choices,
 *   basis: ReturnType<typeof import('./based-on.mjs').openBasis> }} parts
 */
export function createPrivacy({ items, notes, choices, basis }) {
  /** @type {{ causes: Map<string, Cause>, threads: Map<string, any[]>, byThread: Map<string, Set<string>> } | null} */
  let known = null;

  const aiOf = (source) => choices.get('account', source)?.ai ?? 'none';
  const isClosed = (source) => !isPublicSource(source) && aiOf(source) !== 'agent';

  /** A cause from before can have gone since: the account was opened, or the rule or mark was taken away. */
  function isValid({ by, from }) {
    if (by === 'account') return isClosed(from);
    return Boolean(choices.get(by === 'rule' ? 'rule' : 'mark', from));
  }

  /** Apart from what it is part of or made from. @returns {Cause | undefined} */
  function ownCause(item, rules) {
    if (!moduleOfItem(item)) return { by: 'account', from: item.sourceId || '' };
    if (item.sourceId?.startsWith('bluesky-search:')) {
      // Discovery is always private. An explicit choice also keeps it out of the person's Stories.
      if (choices.get('mark', item.id)) return { by: 'item', from: item.id };
      const rule = rules.find(([, one]) => fits(one, item));
      if (rule) return { by: 'rule', from: rule[0] };
      return { by: 'account', from: item.sourceId };
    }
    if (item.sourceId && isClosed(item.sourceId)) return { by: 'account', from: item.sourceId };
    const rule = rules.find(([, one]) => fits(one, item));
    if (rule) return { by: 'rule', from: rule[0] };
    return choices.get('mark', item.id) ? { by: 'item', from: item.id } : undefined;
  }

  /** Mails that belong together, by the ids in their headers. A reply without them goes by its subject. */
  function findThreads(mails) {
    const orphans = new Set(mails.filter(({ title, thread = [] }) => REPLY_RE.test(title) && thread.length < 2).map(({ title }) => bareSubject(title)));
    const parent = new Map();
    const root = (key) => {
      let at = key;
      while (parent.get(at) !== at) at = parent.get(at);
      parent.set(key, at);
      return at;
    };
    const keysOf = (mail) => [...(mail.thread || []), ...(orphans.has(bareSubject(mail.title)) ? [`subject:${bareSubject(mail.title)}`] : []), `id:${mail.id}`];
    for (const mail of mails) {
      const keys = keysOf(mail);
      for (const key of keys) if (!parent.has(key)) parent.set(key, key);
      for (const key of keys) parent.set(root(key), root(keys[0]));
    }
    /** @type {Map<string, any[]>} */
    const groups = new Map();
    for (const mail of mails) {
      const key = root(`id:${mail.id}`);
      groups.set(key, [...(groups.get(key) || []), mail]);
    }
    return [...groups.values()];
  }

  function look() {
    if (known) return known;
    /** @type {Map<string, Cause>} */
    const causes = new Map();
    const threads = new Map();
    /** Mail item ids by account and thread key, so an archived sibling finds its conversation. */
    const byThread = new Map();
    const rules = [...choices.all('rule')];
    const all = [...items().values()];
    for (const item of all) {
      const cause = ownCause(item, rules);
      if (cause) causes.set(item.id, cause);
    }
    for (const item of all) {
      if (moduleOfItem(item) !== 'mail') continue;
      for (const key of item.thread || []) {
        const scoped = `${item.sourceId || ''}\u0000${key}`;
        const ids = byThread.get(scoped) || new Set();
        ids.add(item.id);
        byThread.set(scoped, ids);
      }
    }
    for (const mails of findThreads(all.filter((item) => moduleOfItem(item) === 'mail'))) {
      const gone = mails.flatMap(({ thread = [] }) => thread.map((key) => choices.get('thread', key))).filter((cause) => cause && isValid(cause));
      const [strictest] = [...mails.map(({ id }) => causes.get(id)).filter(Boolean), ...gone].sort((a, b) => STRICTNESS.indexOf(a.by) - STRICTNESS.indexOf(b.by));
      for (const { id } of mails) {
        threads.set(id, mails);
        if (strictest && !causes.has(id)) causes.set(id, strictest);
      }
    }
    for (const id of notes().keys()) if (choices.get('mark', id)) causes.set(id, { by: 'item', from: id });
    spread(causes);
    known = { causes, threads, byThread };
    return known;
  }

  /** To notes and events, and to what was made from those. */
  function spread(causes) {
    const made = [...basis.list('note'), ...basis.list('event')].filter(([id]) => notes().has(id) || items().has(id));
    for (let hasChanged = true; hasChanged;) {
      hasChanged = false;
      for (const [id, from] of made) {
        if (causes.has(id)) continue;
        const cause = from.map((one) => causes.get(one) || causeOfGone(one)).find(Boolean);
        if (!cause) continue;
        causes.set(id, cause);
        hasChanged = true;
      }
    }
  }

  /** @returns {Cause | undefined} */
  function causeOfGone(id) {
    // Feeds are public, so nothing had to be written down about their items unless they were private.
    if (items().has(id) || notes().has(id)) return undefined;
    const left = choices.get('left', id);
    if (left?.by) return isValid(left) ? left : undefined;
    if (choices.get('mark', id)) return { by: 'item', from: id };
    return left || id.startsWith('feed-') ? undefined : { by: 'item', from: id };
  }

  /**
   * A currently-private mail item in the same account and conversation makes an archived sibling
   * (which is no longer an item) private too, so the whole conversation stays private.
   * @returns {Cause | undefined}
   */
  function siblingCause(mail) {
    if (!mail || !Array.isArray(mail.thread) || !mail.thread.length) return undefined;
    const { causes, byThread } = look();
    for (const key of mail.thread) {
      const ids = byThread.get(`${mail.sourceId || ''}\u0000${key}`);
      if (!ids) continue;
      for (const id of ids) {
        const cause = causes.get(id);
        if (cause) return cause;
      }
    }
    return undefined;
  }

  return {
    /** Call after anything changed that this depends on. */
    changed() {
      known = null;
    },
    /** @param {string} id   Of an item or a note @returns {Cause | undefined} */
    causeOf: (id) => look().causes.get(id),
    /** The same for a mail that is not an item, such as an archived one. @param {{ id: string, sourceId: string, sender?: string, folder: string, thread: string[] }} mail */
    causeOfMail: (mail) => look().causes.get(mail.id) || ownCause({ ...mail, kind: 'mail' }, [...choices.all('rule')])
      || mail.thread.map((key) => choices.get('thread', key)).find((cause) => cause && isValid(cause))
      || siblingCause(mail),
    /** Everything that is private now. */
    ids: () => new Set(look().causes.keys()),
    isPrivate: (id) => look().causes.has(id),
    /** The same for what something was made from, which can be gone since. @param {string[]} ids */
    isAnyPrivate: (ids) => ids.some((id) => look().causes.has(id) || Boolean(causeOfGone(id))),
    /** Whether anything from this source, a feed or an account, is open to agents. A rule can be about a whole source. */
    isSourceOpen: (key) => (isPublicSource(key) || aiOf(key) === 'agent')
      && ![...choices.all('rule').values()].some(({ type, value }) => type === 'sender' && value === key),
    aiOf,

    /** The marks that make this item private: its own, and those of its conversation. @returns {string[]} */
    marksOf(id) {
      const mails = look().threads.get(id) || [];
      const gone = mails.flatMap(({ thread = [] }) => thread.map((key) => choices.get('thread', key))).filter((cause) => cause?.by === 'item').map(({ from }) => from);
      return [...new Set([id, ...mails.map((mail) => mail.id), ...gone])].filter((one) => choices.get('mark', one));
    },

    /**
     * What to write down before these items go, so that what was made from them, and the rest of their conversation, stays private.
     * @param {string[]} ids
     * @returns {[string, string, object][]}
     */
    beforeLeaving(ids) {
      const { causes, threads } = look();
      const changes = [];
      for (const id of ids) {
        const cause = causes.get(id);
        const item = items().get(id);
        const hasMade = basis.find(id).some(({ type }) => type === 'note' || type === 'event');
        if (hasMade && (cause || item?.sourceId)) changes.push(['left', id, cause || {}]);
        // An account says this about each of its mails anyway. It matters only for a conversation in two accounts.
        const isNeeded = cause && (cause.by !== 'account' || (threads.get(id) || []).some(({ sourceId }) => sourceId !== item.sourceId));
        if (isNeeded) for (const key of item?.thread || []) changes.push(['thread', key, cause]);
      }
      return changes;
    },
  };
}
