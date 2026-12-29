/**
 * "More on this" and "More from" under an open item: what is stored here already. No model and no network.
 *
 * It ranks with the indexes and the order of Find, and answers only through the agents' door, whoever asks. So nothing
 * private is ever in it, and a private item has nothing under it: the answer is the same as for one that never existed.
 */
import { order, rankNames } from '../../../src/shared/find/engine.js';
import { fold, wordsIn } from '../../../src/shared/find/words.js';
import { CounterphaseError } from '../../errors.mjs';
import { tellingWords } from '../trending/groups.mjs';

export const MAX_RELATED = 6;
export const MAX_FROM_AUTHOR = 8;
const KINDS = ['reading', 'podcast', 'video', 'social', 'mail'];
const MAX_WORDS = 16;
/** Enough to leave out copies and further mail of one conversation. */
const MAX_RANKED = 40;
/** One shared word says nothing, unless the title has hardly any. */
const LEAST_SHARED = 2;
/** With this much of the question in it, a text is about the same thing whatever its title says. */
const MOSTLY = 0.6;

const wordsOf = (text) => [...new Set(tellingWords(String(text || '')).map(fold))];
const subjectKeys = (item) => new Set((item?.subjects || []).map((name) => fold(name).trim()));

/** Who wrote a post, the same on every network and server that shows it. '' when nothing says so. */
export function authorKeyOf(item) {
  if (item?.kind !== 'social') return '';
  const { network = '', xHandle, handle } = item.extra || {};
  if (xHandle) return `x:${String(xHandle).toLowerCase()}`;
  if (handle) {
    const name = String(handle).replace(/^@/, '').toLowerCase();
    // Mastodon leaves out the server of its own people.
    const host = network === 'Mastodon' && !name.includes('@') ? `@${URL.parse(item.url || '')?.hostname || item.sourceId || ''}` : '';
    return `${network.toLowerCase()}:${name}${host}`;
  }
  const source = item.sourceId || item.feedUrl;
  return source && item.author ? `${source}:${fold(item.author)}` : '';
}

/** @param {import('../../contract.mjs').ModuleContext & { ordinary: ReturnType<typeof import('./ordinary.mjs').createOrdinary> }} ctx */
export function createRelated({ doors, listView, agentMail, ordinary, now }) {
  const door = doors.agents;
  /** Also mail that is archived, when an agent may see it. */
  const read = (id) => door.getItem(id) || agentMail?.item(id) || null;

  function openItem(id) {
    const item = typeof id === 'string' ? read(id) : null;
    if (!item || !KINDS.includes(item.kind)) throw new CounterphaseError('This is not there any more.', 'not_found');
    return item;
  }
  /** As the list has them: with their subjects, and with what a rule of the person hides. */
  const listed = async () => new Map((await listView(door)).map((item) => [item.id, item]));
  const copiesOf = (id) => new Set([id, ...door.storyMembers(id)]);

  function toRow(item, entry = {}) {
    const status = door.listAll().get(item.id)?.status || item.status;
    return {
      id: item.id, kind: item.kind, title: item.title, author: item.author || '', source: entry.source || item.sourceLabel || '', at: item.publishedAt,
      ...(item.url ? { url: item.url } : {}), ...(entry.account ? { account: entry.account } : {}),
      ...(['done', 'archived'].includes(status) ? { isArchived: true } : {}),
    };
  }

  return {
    async related(id) {
      const item = openItem(id);
      const list = await listed();
      const about = list.get(id) || item;
      const subjects = subjectKeys(about);
      const own = [...new Set([...[...subjects].flatMap(wordsIn).filter((word) => word.length > 1), ...wordsOf(item.title), ...(item.kind === 'mail' ? wordsOf(about.mail?.line) : [])])].slice(0, MAX_WORDS);
      if (!own.length) return { items: [] };
      const least = Math.min(LEAST_SHARED, own.length);
      const place = ordinary.open();
      const conversation = place.read(id)?.conversation;
      const copies = copiesOf(id);
      const sharesSubject = (one) => [...subjectKeys(list.get(one))].some((name) => subjects.has(name));
      const ranked = rankNames([door.words, ...place.parts.map(({ index }) => index)], own.map((word) => ({ word })), []);
      const readFit = (one) => {
        if (copies.has(one) || list.get(one)?.hiddenBy) return null;
        const found = read(one);
        if (!found || !KINDS.includes(found.kind)) return null;
        const entry = place.read(one) || {};
        if (conversation && entry.conversation === conversation) return null;
        const shared = wordsOf(`${found.title} ${list.get(one)?.gist || ''}`).filter((word) => own.includes(word)).length;
        const isSame = sharesSubject(one);
        if (!isSame && shared < least && ranked.get(one).part < MOSTLY) return null;
        return { ...toRow(found, entry), conversation: entry.conversation, account: entry.account, isSame };
      };
      const found = ordinary.once(order(ranked, readFit, { text: item.title, words: own, now: now(), limit: MAX_RANKED }));
      const stories = new Set();
      const items = [...found.filter(({ isSame }) => isSame), ...found.filter(({ isSame }) => !isSame)].filter((one) => {
        const lead = door.storyLead(one.id);
        return !stories.has(lead) && stories.add(lead);
      });
      return { items: items.slice(0, MAX_RELATED).map(({ conversation: _c, isSame: _s, isWhole: _w, isStrong: _t, part: _p, ...row }) => row) };
    },

    async fromAuthor(id) {
      const item = openItem(id);
      const key = authorKeyOf(item);
      if (!key) return { items: [] };
      const list = await listed();
      const seen = new Set([...copiesOf(id), item.url].filter(Boolean));
      const items = [];
      const posts = [...door.listAll().values()].filter(({ kind, isHere }) => kind === 'social' && isHere).sort((a, b) => b.at - a.at);
      for (const { id: other, source } of posts) {
        if (items.length === MAX_FROM_AUTHOR) break;
        const post = door.getItem(other);
        // One post can be here twice: from two topics on X, or from somebody who reposted it.
        if (!post || seen.has(other) || seen.has(post.url) || list.get(other)?.hiddenBy || authorKeyOf(post) !== key) continue;
        seen.add(post.url || other);
        items.push(toRow(post, { source }));
      }
      return { items };
    },
  };
}
