/**
 * The quiet row at the foot of an open item: "More on this", and under a post also "More from" its author. Nothing is
 * looked up before the person presses. A section opens in place below the row, and the same button closes it.
 */
import { openResult } from '../frame/find/open.js';
import { mailKind } from '../places/mail/kinds.js';
import { creatorName } from '../shared/showName.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { itemType } from '../shared/itemType.js';
import { renderTime } from '../shared/itemTime.js';
import { isNarrow } from '../shared/widths.js';

const KINDS = { mail: 'Mail', article: 'Article', newsletter: 'Newsletter', video: 'Video', podcast: 'Podcast', post: 'Post' };
const ICONS = { mail: 'mail', article: 'reading', newsletter: 'mail', video: 'video', podcast: 'podcast', post: 'social' };
const PATHS = { topic: '/api/search/related', author: '/api/search/author' };
const EMPTY = { topic: 'Nothing else about this here yet.', author: 'No other posts by them here yet.' };

const isPrivate = (item) => Boolean(item.private || item.localLabel?.localOnly);
const isPost = (item) => item.kind === 'social';
/** "Ada (@ada)" of a post on X is Ada. */
const authorOf = (item) => String(item.author || item.extra?.handle || '').replace(/\s*\(@\w+\)$/, '').trim() || item.sourceLabel || 'this author';

/** Whether an item has the row. Nothing private has it. */
export const canShowMore = (state, item) => Boolean(state.isServerMode && item && !isPrivate(item)
  && (['reading', 'podcast', 'video', 'social'].includes(item.kind) || (item.kind === 'mail' && mailKind(item) === 'newsletter')));

function renderRow(one) {
  const type = one.kind === 'mail' ? 'mail' : itemType(one);
  const who = one.kind === 'podcast' ? one.source : isPost(one) ? authorOf(one) : one.kind === 'mail' ? String(one.author).replace(/\s*<[^>]*>$/, '') : one.source || creatorName(one);
  return `<li><button type="button" class="more-item" data-action="more-open" data-id="${escapeHtml(one.id)}">
    <span class="more-kind">${iconSvg(ICONS[type], 15)}${KINDS[type]}</span>
    <b dir="auto">${escapeHtml(one.title || 'No title')}</b>
    <span class="more-about">${who ? `<span dir="auto">${escapeHtml(who)}</span>` : ''}${renderTime(one.at, { form: 'wide' })}${one.isArchived ? '<span>Archived</span>' : ''}</span>
  </button></li>`;
}

/** Where newer posts of this author can be asked for, from the page of the author themselves. */
const canCheck = (state, item) => !state.isReadOnly && isPost(item) && !item.extra?.repostedBy && ['Bluesky', 'Mastodon'].includes(item.extra?.network);

const usd = (amount) => `$${Number(amount || 0).toFixed(2)}`;

/** One search by Grok for this account. What it takes, and what goes out, is said before the press. */
function renderFromX(state, item) {
  const handle = item.extra?.network === 'X' && item.extra.xHandle;
  if (!handle || state.isReadOnly) return '';
  const x = state.server?.x;
  const { fresh } = state.more;
  const isBusy = fresh?.state === 'loading';
  const isUsedUp = x?.budget?.isStopped;
  const about = !x?.enabled || !x.hasKey ? 'Switch on X in Settings to get recent posts.'
    : isUsedUp ? `This month’s allowance for X is used up. It starts again on ${new Date(x.budget.resetsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}.`
      : `Uses one X request from your monthly allowance: ${usd(x.budget?.remainingUsd)} of ${usd(x.budget?.limitUsd)} is left. Sends @${handle} and a date to xAI, which searches X.`;
  return `<h3>From X</h3>
    <p class="more-line" id="more-x-about">${escapeHtml(about)}</p>
    ${x?.enabled && x.hasKey && (!isUsedUp || isBusy) ? `<button type="button" class="more-get" data-action="more-x" data-id="${escapeHtml(item.id)}" aria-describedby="more-x-about"${isBusy ? ' aria-disabled="true"' : ''}>${iconSvg('reset', 15)}Get recent posts from X</button>` : ''}
    <p class="more-line" role="status">${escapeHtml(isBusy ? 'Searching X. This can take a minute…' : fresh?.message || '')}</p>`;
}

function renderFresh(state, item) {
  if (!canCheck(state, item)) return '';
  const { fresh } = state.more;
  const isBusy = fresh?.state === 'loading';
  return `<div class="more-fresh">
    <button type="button" class="more-get" data-action="more-newer" data-id="${escapeHtml(item.id)}"${isBusy ? ' aria-disabled="true"' : ''}>${iconSvg('reset', 15)}Check for newer posts</button>
    <p class="more-line" role="status">${escapeHtml(isBusy ? `Asking ${item.extra.network}…` : fresh?.message || '')}</p>
  </div>`;
}

const line = (words, more = '') => `<p class="more-line" role="status">${escapeHtml(words)}${more}</p>`;

function renderFound(part, found) {
  if (found.state === 'loading') return line('Looking…');
  if (found.state === 'failed') return line(found.message || 'This could not be looked up.', ` <button type="button" class="more-again" data-action="more-again" data-part="${part}">Try again</button>`);
  return found.items.length ? `<ul class="more-list">${found.items.map(renderRow).join('')}</ul>` : line(EMPTY[part]);
}

/** A plain search address with the title, or the subject of a mail, and nothing else. '' without a title. @param {string} title */
export function webSearchAddress(title) {
  // Whole characters only: half a symbol is no address.
  const words = [...String(title || '').toWellFormed().replace(/\s+/g, ' ').trim()].slice(0, 200).join('').trim();
  return words ? `https://duckduckgo.com/?q=${encodeURIComponent(words)}` : '';
}

/** The person's own browser searches. Counterphase fetches nothing, so the link must not open in its own reader either. */
function renderWebSearch(item) {
  const address = webSearchAddress(item.title);
  return address ? `<p class="more-web"><a data-open-browser href="${escapeHtml(address)}" target="_blank" rel="noopener noreferrer">Search the web ›</a> <span>Opens your browser. The search site sees the title.</span></p>` : '';
}

function renderSection(state, item, part) {
  const found = state.more.id === item.id && state.more[part];
  if (!found) return '';
  const title = part === 'topic' ? 'More on this' : `More from ${authorOf(item)}`;
  return `<section class="more-part" id="more-${part}" aria-labelledby="more-${part}-title">
    <h2 id="more-${part}-title" dir="auto">${escapeHtml(title)}</h2>
    <h3>In Counterphase</h3>
    ${renderFound(part, found)}
    ${part === 'topic' ? renderWebSearch(item) : found.state === 'ready' ? renderFresh(state, item) + renderFromX(state, item) : ''}
  </section>`;
}

/** @param {any} state @param {any} item */
export function renderMore(state, item) {
  if (!canShowMore(state, item)) return '';
  const button = (part, label, icon) => {
    const isOpen = Boolean(state.more.id === item.id && state.more[part]);
    return `<button type="button" class="more-open" data-action="more-${part}" data-id="${escapeHtml(item.id)}" aria-expanded="${isOpen}"${isOpen ? ` aria-controls="more-${part}"` : ''}>${iconSvg(icon, 16)}<span dir="auto">${escapeHtml(label)}</span>${iconSvg('down', 14)}</button>`;
  };
  const parts = isPost(item) ? ['author', 'topic'] : ['topic'];
  return `<div class="more-on" data-key="more-${escapeHtml(item.id)}">
    <div class="more-row">${isPost(item) ? button('author', `More from ${authorOf(item)}`, 'profile') : ''}${button('topic', 'More on this', 'search')}</div>
    ${parts.map((part) => renderSection(state, item, part)).join('')}
  </div>`;
}

/** `steps` counts what was opened from a row, and the address makes each a step that Back takes back. */
const CLOSED = { id: '', topic: null, author: null, fresh: null, steps: 0 };

export function moreSlice(core) {
  const { state } = core;
  Object.assign(state, { more: CLOSED });
  const call = (path, body) => core.own.activeAdapter.callFeature(path, body);
  const itemNow = (id) => {
    const view = core.getState();
    const item = view.items.find((one) => one.id === id) || (view.selectedItem?.id === id ? view.selectedItem : null);
    return canShowMore(view, item) ? item : null;
  };
  /** Only while the same item is there and its section is still open. */
  function put(id, part, value) {
    if (state.more.id !== id || !state.more[part]) return;
    state.more = { ...state.more, [part]: value };
    core.notify();
  }

  async function look(id, part) {
    state.more = { ...(state.more.id === id ? state.more : { ...CLOSED, steps: state.more.steps }), id, [part]: { state: 'loading', items: [] } };
    core.notify();
    const mine = state.more[part];
    const answer = await call(PATHS[part], { id }).then(({ items }) => ({ state: 'ready', items }), (err) => ({ state: 'failed', items: [], message: err.message }));
    // Closed, or closed and opened again, in the meantime.
    if (state.more[part] === mine) put(id, part, answer);
  }

  /** What was found is stored like any other post, so it is read again from what is here. */
  async function getNewer(id, ask) {
    if (!itemNow(id) || state.more.id !== id || state.more.author?.state !== 'ready' || state.more.fresh?.state === 'loading') return;
    const mine = { state: 'loading' };
    state.more = { ...state.more, fresh: mine };
    core.notify();
    const known = new Set(state.more.author.items.map((one) => one.id));
    let message = '';
    try {
      const answer = await ask();
      message = answer.message || '';
      await core.actions.syncServer();
      const { items } = await call(PATHS.author, { id });
      put(id, 'author', { state: 'ready', items });
      const added = items.filter((one) => !known.has(one.id)).length;
      message ||= added ? `${added} newer ${added === 1 ? 'post' : 'posts'}.` : answer.state === 'soon' ? 'Checked a moment ago. Try again in a few minutes.' : 'Nothing newer.';
    } catch (err) {
      message = err.message;
    }
    if (state.more.fresh !== mine) return;
    state.more = { ...state.more, fresh: { state: 'done', message } };
    core.notify();
  }

  return {
    getPostsFromX: (id) => getNewer(id, () => call('/api/x/author', { id })),
    checkNewerPosts: (id) => getNewer(id, () => call('/api/sources/author', { id })),
    /** Opens a section, and closes it when it is open. @param {string} id @param {'topic' | 'author'} part */
    toggleMore(id, part) {
      if (state.more.id === id && state.more[part]) {
        state.more = { ...state.more, [part]: null, ...(part === 'author' ? { fresh: null } : {}) };
        core.notify();
        return undefined;
      }
      return itemNow(id) ? look(id, part) : undefined;
    },
    retryMore: (part) => (itemNow(state.more.id) ? look(state.more.id, part) : undefined),
    /** Opens a row of a section. @param {string} id */
    openMore(id) {
      const one = ['topic', 'author'].flatMap((part) => state.more[part]?.items || []).find((row) => row.id === id);
      if (!one) return undefined;
      // Counted as it opens: one that is fetched first would otherwise be a step to where the person still is.
      const openInPlace = (...args) => {
        state.more = { ...state.more, steps: state.more.steps + 1 };
        core.actions.openInPlace(...args);
      };
      return openResult({ store: { ...core.actions, openInPlace }, isNarrow: isNarrow() }, { ...one, isHere: true });
    },
  };
}

export const moreActions = {
  'more-topic': ({ store, id }) => void store.toggleMore(id, 'topic'),
  'more-author': ({ store, id }) => void store.toggleMore(id, 'author'),
  'more-again': ({ store, el }) => void store.retryMore(el.dataset.part),
  'more-newer': ({ store, id }) => void store.checkNewerPosts(id),
  'more-x': ({ store, id }) => void store.getPostsFromX(id),
  'more-open': ({ store, id }) => void store.openMore(id),
};
