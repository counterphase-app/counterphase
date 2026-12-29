/**
 * Fetches the whole article that the person opened, and remembers how far they read. The text of the feed shows at
 * once, and moving through items with the keyboard fetches nothing: only an item that stays open is fetched.
 *
 * Open is what the reader shows: an item opened from a list, in Focus or on a phone, and also the item that the reader
 * beside the Feed shows by itself, as on arrival. That one waits a little longer, because the keys move through it.
 * A post that shares an article fetches that article.
 */
import { paintFocusRead } from './focus/progress.js';
import { isFeedItem } from '../places/feed/edition.js';
import { articleOf, canFetch, isWholeArticle } from './article.js';
import { isStarted } from './length.js';
import { holdArticle, readingBlock, readingTop } from './position.js';

const STAY_MS = 250;
const PREVIEW_STAY_MS = 700;
const SAVE_MS = 1500;
/**
 * @param {{ root: HTMLElement, store: any, call: (path: string, body?: unknown) => Promise<any>, isCover: () => boolean }} options
 *   `isCover` is true when the open item hides the list
 */
export function followArticles({ root, store, call, isCover }) {
  let waiting = null;
  let timer = null;
  let shown = null;
  let saveTimer = null;
  let unsaved = null;
  let focusPlace = null;
  /** Items already asked whether their text is here, while "Get the full article" is off. */
  const looked = new Set();

  /** A text that the person got before shows again. Nothing is asked of its site. */
  async function showKept(id) {
    if (looked.has(id)) return;
    looked.add(id);
    const article = await call(`/api/reading/article?${new URLSearchParams({ id, kept: '1' })}`).catch(() => null);
    if (article?.state === 'ready') store.setArticle(id, article);
  }

  async function load(id) {
    store.setArticle(id, { state: 'loading' });
    const article = await call(`/api/reading/article?${new URLSearchParams({ id })}`).catch(() => ({ state: 'failed' }));
    store.setArticle(id, article);
  }

  function save() {
    clearTimeout(saveTimer);
    if (!unsaved) return;
    const { id, ...place } = unsaved;
    unsaved = null;
    // A missed save only costs the place.
    void call('/api/reading/place', { id, ...place }).catch(() => {});
  }

  /** The text and what it scrolls in: Focus, or the open item. Only one of them is there. */
  function findText() {
    const column = root.querySelector('.focus-scroll, .detail-col');
    return { column, text: column?.querySelector('.article-text[data-article]'), holder: column?.closest('.focus') || column };
  }

  function followFocusReflow(column, text) {
    if (!text || !column.matches('.focus-scroll')) {
      focusPlace = null;
      return;
    }
    const { innerWidth: width, innerHeight: height } = window;
    if (focusPlace?.text === text && (focusPlace.width !== width || focusPlace.height !== height)) {
      // A shorter document can clamp the old offset. Any other movement supersedes the held passage.
      const expected = Math.min(focusPlace.scrollTop, column.scrollHeight - column.clientHeight);
      if (Math.abs(column.scrollTop - expected) < 1) focusPlace.restore?.();
    }
    focusPlace = { text, width, height, scrollTop: column.scrollTop, restore: holdArticle(root) };
  }

  function measure() {
    const { column, text, holder } = findText();
    if (!column?.clientHeight) {
      focusPlace = null;
      return null;
    }
    followFocusReflow(column, text);
    const frame = column.getBoundingClientRect();
    const hidden = column.scrollHeight - column.clientHeight;
    const box = text?.getBoundingClientRect();
    const read = box ? (frame.bottom - box.top) / box.height : column.scrollTop / hidden;
    const progress = hidden < 8 ? 1 : column.scrollTop < 10 ? 0 : Math.min(1, Math.max(0, read));
    if (column.matches('.focus-scroll')) paintFocusRead(holder, column);
    else holder.style.setProperty('--read', String(progress));
    return text ? { text, progress, id: text.dataset.article } : null;
  }

  function onScroll(event) {
    if (!event.target.matches?.('.detail-col, .focus-scroll')) return;
    const now = measure();
    if (!now || now.id !== shown?.id) return;
    const first = readingBlock(now.text, readingTop(event.target));
    unsaved = { id: now.id, block: Number(first?.dataset.block) || 0, progress: Math.round(now.progress * 1000) / 1000 };
    store.rememberPlace(now.id, { block: unsaved.block, progress: unsaved.progress });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_MS);
  }

  /** Back to the paragraph where the person stopped, unless they already started to scroll. */
  function restore({ column, text }, item, isOtherView) {
    if (!isStarted(item.readPlace) || column.scrollTop > 40 || latest.soughtHighlight) return;
    const block = text.querySelector(`[data-block="${item.readPlace.block}"]`);
    // In the first paragraph the title and the byline stay in view above it.
    if (!block || block === text.firstElementChild) return;
    column.scrollTop += block.getBoundingClientRect().top - readingTop(column) - 10;
    if (!isOtherView) store.tellPlace();
  }

  /** The reader beside the Feed shows the selected item without its being opened. */
  function isShownBeside(state, item) {
    if (state.section !== 'feed' || !isFeedItem(item)) return false;
    const column = root.querySelector('.shell.editorial-home .detail-col:not(.is-empty)');
    return Boolean(column?.clientWidth && state.visibleItems?.some(({ id }) => id === item.id) &&
      getComputedStyle(column).visibility === 'visible');
  }

  const layout = new ResizeObserver(measure);
  let observed = {};
  let layoutFrame = 0;
  let latest;
  let isOpened = false;

  function hasOpened(state) {
    const item = state.selectedItem;
    return canFetch(item) && (state.focus.isOpen || state.mobileDetailOpen ||
      ((state.section !== 'feed' || state.openedId === item.id) && !isCover()));
  }

  function update(state) {
    const item = state.selectedItem;
    const isPreview = !isOpened && canFetch(item) && isShownBeside(state, item);
    const isOpen = isOpened || isPreview;
    const needed = isOpen && state.isServerMode && !state.isReadOnly && state.getsArticles && !articleOf(state, item) ? item.id : null;
    if (needed !== waiting) {
      clearTimeout(timer);
      waiting = needed;
      if (needed) timer = setTimeout(() => void load(needed), isOpened ? STAY_MS : PREVIEW_STAY_MS);
    }
    if (isOpen && state.isServerMode && !state.isReadOnly && !state.getsArticles && canFetch(item) && !articleOf(state, item)) void showKept(item.id);
    const isReady = isOpen && isWholeArticle(state, item);
    const found = findText();
    // A mail or a post in Focus has no whole article, but its length counts the same.
    const page = found.column?.querySelector(':scope > article') || null;
    const changed = found.column !== observed.column || found.text !== observed.text || page !== observed.page || item?.id !== observed.id;
    if (found.column !== observed.column || found.text !== observed.text || page !== observed.page) {
      layout.disconnect();
      if (found.column) layout.observe(found.column);
      if (found.text) layout.observe(found.text);
      if (page) layout.observe(page);
    }
    observed = { column: found.column, text: found.text, page, id: item?.id };
    const before = shown;
    if (isReady && found.text) {
      if (before?.id === item.id && before.column === found.column) {
        if (changed) measure();
        return;
      }
      save();
      shown = { id: item.id, column: found.column };
      restore(found, item, before?.id === item.id);
    } else if (before) {
      save();
      shown = null;
    }
    if (changed || before !== shown) measure();
  }

  function afterDraw() {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      if (latest) update(latest);
    });
  }

  function remember(state) {
    latest = state;
    isOpened = hasOpened(state);
    afterDraw();
  }

  store.subscribe(remember);
  root.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('pagehide', save);
  window.addEventListener('resize', () => { if (latest) remember(latest); });
  return { retry: (id) => load(id) };
}
