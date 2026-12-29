/**
 * The three ways to items. Nothing reads items around them: features get no other way (see module-host.mjs), and the
 * live server uses them too.
 *
 * - `person`: everything from modules that are on, private items included.
 * - `agents`: for everything that an AI or an agent gets, and for learning. Nothing private, nothing from an account
 *   without the person's yes, nothing that cannot be told, nothing from a module that is off.
 * - `phone(knowsMark)`: like the person's, but private items only for an app that knows the mark.
 *
 * What a door does not show is not there: the answer is the same as for an id that never existed.
 */
import { currentAgent } from './agents/current.mjs';
import { holdsSignInSecret, isSecuritySubject, isSignInLinkMail, recentSignInCodesVersion, rememberSignInCode, signInCodeOf, withoutSignInSecrets } from './sign-in-codes.mjs';
import { CounterphaseError } from './errors.mjs';
import { moduleOfFeed, moduleOfItem } from './item-modules.mjs';

/**
 * What a route says about itself. `caller` is the person's door for the page and the agents' door for everybody else.
 * `person` is for the person alone. `agents` works through the agents' door, whoever asks. `none` reads no items and
 * names no sources.
 */
export const ROUTE_DOORS = Object.freeze(['person', 'caller', 'agents', 'none']);

/** The words of a text as the search reads them: without capitals and accents. */
const wordsIn = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

/** @typedef {ReturnType<typeof openDoors>} Doors */
/** @typedef {Doors['person']} Door */

/** @param {Awaited<ReturnType<typeof import('./feed-store.mjs').openFeedStore>>} store */
export function openDoors(store) {
  const isOn = (module) => store.choices.isOn(module);
  const statusOf = (url) => store.getFeedStatus(url);

  /** The module that an item is shown in, or null when all of its modules are off. */
  function placeOf(item) {
    const all = [moduleOfItem(item) || 'feeds', ...(item.alsoIn || []).map((url) => moduleOfFeed({ url }, statusOf(url)))];
    return all.find(isOn) || null;
  }

  function moduleOfSource(key, module) {
    const [type] = /^(mail|calendar|social)(?=:)/.exec(key) || [];
    if (key.startsWith('bluesky-search:')) return 'social';
    return type || moduleOfFeed({ url: key, module }, statusOf(key));
  }

  /** @param {{ name: string, maySee?: (id: string) => boolean, isSourceOpen?: (key: string) => boolean }} options */
  function openDoor({ name, maySee = () => true, isSourceOpen = () => true }) {
    const place = (item) => (maySee(item.id) ? placeOf(item) : null);
    const seesSource = (key, module) => isOn(moduleOfSource(key, module)) && isSourceOpen(key);
    // A sign-in code, sign-in link or pickup code in mail never leaves through the agents' door: everything an AI or an agent gets passes here.
    const shown = name === 'agents' ? withoutCodes : (item) => item;
    const getItem = (id) => {
      const item = store.getItem(id);
      return item && place(item) ? shown(item) : null;
    };
    /**
     * A word that is only in what was taken out of a mail does not find it, or a code could be guessed a digit at a time.
     * `raw` is what was matched, `clean` what is shown of it. `words` as the search reads them: the last may be unfinished.
     */
    const stillFound = (raw, clean, words) => {
      if (raw === clean) return true;
      const left = wordsIn([clean.title, clean.author, clean.sourceLabel, clean.body, clean.excerpt, clean.summary, clean.url, clean.state?.userNote].join(' '));
      return words.every((word, at) => left.some((one) => (at === words.length - 1 ? one.startsWith(word) : one === word)));
    };
    /** Everything that can be seen here, for as long as nothing changes. @type {{ revision: string, all: Map<string, any> }} */
    let seen = { revision: '', all: new Map() };
    function everything() {
      const revision = store.getRevision();
      if (seen.revision !== revision) seen = { revision, all: new Map(store.listAll(place).map((entry) => [entry.id, shown(entry)])) };
      return seen.all;
    }
    const sees = (id) => {
      const item = store.getItem(id);
      return item ? place(item) !== null : store.hasItem(id) && isOn('notes') && maySee(id);
    };
    return {
      name,
      /** An item with its state, or null. Never a note. @param {string} id */
      getItem,
      /** @param {string} url */
      findByLink: (url) => getItem(store.findByLink(url)?.id),
      /** As clients show them. @param {import('./config.mjs').FeedConfig[]} feeds @param {{ also?: Set<string> }} [options]   `also` are there whatever the limits of the list. What this door may not see stays out */
      listItems: (feeds, { also } = {}) => {
        const items = store.listItems(feeds, { place, expandStories: name === 'person', forPerson: name === 'person', also });
        return name === 'agents' ? items.map(withoutCodes) : items;
      },
      /** Chunked async version of `listItems` for snapshots and background views. */
      async listItemsAsync(feeds, { also } = {}) {
        const items = store.listItemsAsync
          ? await store.listItemsAsync(feeds, { place, expandStories: name === 'person', forPerson: name === 'person', also })
          : store.listItems(feeds, { place, expandStories: name === 'person', forPerson: name === 'person', also });
        return name === 'agents' ? items.map(withoutCodes) : items;
      },
      /** @param {string} text @param {{ limit?: number }} [options] */
      search: (text, { limit = 50 } = {}) => store.search(text, { limit: 200 }).filter(({ id }) => sees(id)).flatMap((hit) => {
        const raw = name === 'agents' && store.getItem(hit.id);
        const clean = raw && withoutCodes(raw);
        if (!raw || raw === clean) return [hit];
        // A piece of the text can be a code or half a link without the words that tell, so none is given.
        return stillFound(raw, clean, wordsIn(text)) ? [{ id: hit.id, snippet: '' }] : [];
      }).slice(0, limit),
      /** What is no longer in the lists: older items, and the history of what is gone. `used` is something the person did. */
      findKept: (text, { used, limit = 50 } = {}) => store.findKept(text)
        .filter((one) => place(one) && (!used || (used === 'unfinished' ? one.did?.played && !one.did.played.isFinished : one.did?.[used])))
        .flatMap((one) => {
          const clean = shown(one);
          return stillFound(one, clean, wordsIn(text)) ? [clean] : [];
        }).slice(0, limit),
      /** Another one after every change. */
      revision: () => store.getRevision(),
      /** Every item, every note and what is left of older ones, by id and without their text. Do not change what is in it. */
      listAll: everything,
      storyCopySort: (id) => sees(id) ? store.storyCopySort(id, sees) : null,
      storyLead: (id) => sees(id) ? store.storyLead(id, sees) : id,
      storyMembers: (id) => sees(id) ? store.storyMembers(id).filter(sees) : [id],
      /** What is left of something that the person used and that is no longer here, or null. @param {string} id */
      getGone(id) {
        const one = store.getHistory(id);
        return one && place(one) ? shown(one) : null;
      },
      /** How much a word, another form of it or one with a typing error says about each item and note that can be seen here. */
      words: {
        get size() { return everything().size; },
        warm: () => store.words.warm(),
        /** @param {string} word @param {boolean} isLast @returns {Map<string, number>} */
        lookup(word, isLast) {
          const all = everything();
          return new Map([...store.words.lookup(word, isLast)].filter(([id]) => {
            if (!all.has(id)) return false;
            const raw = name === 'agents' && all.get(id).kind === 'mail' && (store.getItem(id) || store.getHistory(id));
            if (!raw) return true;
            const typed = wordsIn(word);
            // Asked for one word at a time: only the last one may be unfinished.
            return stillFound(raw, withoutCodes(raw), isLast ? typed : [...typed, '']);
          }));
        },
        /** Only for the person, because it looks at everybody who ever wrote. @param {string} word */
        isName: (word) => name === 'person' && store.words.isName(word),
      },
      /** “Recently changed” names everything that was touched, so it is for the person alone. */
      ...(name === 'person' ? { listChanges: store.listChanges, undoChange: store.undoChange, forgetChange: store.forgetChange } : {}),
      /** Whether items from this source can be here. By its address or source id, and its module when that is known. */
      seesSource,
      /** Whether the source may be named. The person also sees what they switched off. */
      knowsSource: (key, module) => name === 'person' || seesSource(key, module),
      /** Like the store's. What is not here is left alone, and only the person hears how much was. */
      async applyChanges(input, { by, isRecorded }) {
        if (input?.notes?.length && !isOn('notes')) throw new CounterphaseError('Notes are switched off.', 'conflict');
        const { leftAlone, ...answer } = await store.applyChanges(input, { by, sees, isRecorded });
        if (leftAlone) store.noteLeftAlone(leftAlone);
        return answer;
      },
    };
  }

  /**
   * A mail without a sign-in code, sign-in link or pickup code, in whatever shape: the stored item, a line of a list, or
   * what is left of an older one. Remembered so that no other path sends a code either. Cached per text.
   */
  const MAX_SCRUBBED = 16000;
  const TEXTS = ['title', 'body', 'excerpt', 'gist', 'summary'];
  const scrubbed = new Map();
  function withoutCodes(record) {
    if (!record || record.kind !== 'mail') return record;
    // The whole mail tells what it holds, for as long as it is here. A list or the history has only parts of it.
    const whole = store.getItem(record.id);
    const from = [whole?.title ?? record.title, whole?.body, whole?.excerpt, record.title, record.body, record.excerpt, record.gist, record.summary, record.url, record.sourceUrl];
    const key = `${record.id}\u0000${['gist', 'body', 'summary'].filter((field) => record[field] !== undefined).join()}`;
    let entry = scrubbed.get(key);
    if (!entry || entry.isGone !== !whole || !from.every((value, at) => entry.from[at] === value)) {
      const mail = { subject: from[0], text: [whole?.body ?? record.body, whole?.excerpt ?? record.excerpt, record.gist, record.summary, record.url, record.sourceUrl].filter(Boolean).join('\n') };
      const found = signInCodeOf(mail);
      entry = {
        from,
        isGone: !whole,
        code: found ? found.code : null,
        // Without its text nothing can tell what an older mail was for, so no address of one stays.
        isSecret: !whole || holdsSignInSecret(mail),
        isLinkMail: !whole || isSignInLinkMail(mail),
        cleanVersion: -1,
        clean: null,
        gone: [],
      };
      if (scrubbed.has(key)) scrubbed.delete(key);
      else if (scrubbed.size >= MAX_SCRUBBED) scrubbed.delete(scrubbed.keys().next().value);
      scrubbed.set(key, entry);
    }
    if (!entry.isSecret) return record;
    rememberSignInCode(entry.code);
    const version = recentSignInCodesVersion();
    if (entry.cleanVersion !== version || !entry.clean) {
      const clean = {};
      for (const field of TEXTS) {
        if (typeof record[field] === 'string') clean[field] = withoutSignInSecrets(record[field], entry.isLinkMail);
      }
      // Addresses go as a whole, also those kept for matching.
      const gone = ['linkKey', 'storyMail', ...['url', 'sourceUrl'].filter((field) => record[field] && withoutSignInSecrets(record[field], entry.isLinkMail) !== record[field])];
      // A code on a line of its own cannot be told from the short summary of an older security mail.
      if (entry.isGone && isSecuritySubject(record.title)) gone.push('summary');
      entry.clean = clean;
      entry.gone = gone;
      entry.cleanVersion = version;
    }
    const out = { ...record, ...entry.clean };
    for (const field of entry.gone) delete out[field];
    return out;
  }

  const isOpen = (id) => !store.privacy.isPrivate(id);
  const person = openDoor({ name: 'person' });
  const agents = openDoor({ name: 'agents', maySee: isOpen, isSourceOpen: (key) => store.privacy.isSourceOpen(key) });
  const phones = { true: openDoor({ name: 'phone' }), false: openDoor({ name: 'phone', maySee: isOpen }) };
  return {
    person,
    agents,
    /** @param {boolean} knowsMark */
    phone: (knowsMark) => phones[String(knowsMark)],
    /** @param {import('./contract.mjs').Origin} by */
    of: (by) => (by === 'person' ? person : agents),
  };
}

/**
 * A route that can only be used through the door it names. One that names none does not start.
 * @param {import('./contract.mjs').Route} route
 * @param {Doors} doors
 * @returns {import('./contract.mjs').Route}
 */
export function guardRoute(route, doors) {
  if (!ROUTE_DOORS.includes(route.door)) throw new Error(`${route.path} does not say which door it uses.`);
  return {
    ...route,
    /** Whoever does not say who they are has the least rights. */
    async handle({ by = 'agent', ...request }) {
      if (route.door === 'person') requirePerson(by);
      const agent = by === 'agent' ? currentAgent() : null;
      if (route.asksPerson && agent?.isMuted) throw new CounterphaseError('The person muted this agent in Counterphase, so it cannot suggest anything or change the page or settings now. It can still read and tidy.', 'conflict');
      const door = route.door === 'none' ? undefined : route.door === 'agents' ? doors.agents : doors.of(by);
      return route.handle({ ...request, by, agent, door });
    },
  };
}

/** The answer is the same for everything that only the person can do, so it says nothing about what is there. */
export function requirePerson(by) {
  if (by !== 'person') throw new CounterphaseError('Only the person can do this, on the page.', 'not_allowed');
}

/** The store as features get it: everything except the ways to items. @param {any} store */
export function withoutItems(store) {
  const { storyCopySort, storyCopies, storyMembers, storyLead, setStoryFavourites, getItem, findByLink, listItems, search, applyChanges, noteLeftAlone, mail, findKept, listChanges, undoChange, undoNote, forgetChange, copyTo, words, listAll, getHistory, ...rest } = store;
  return rest;
}
