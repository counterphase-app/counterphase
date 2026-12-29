/**
 * A link opened in a mail, a newsletter or an article opens in the reading pane, in place of what was there, as the Mac
 * app's in-app browser does (ReaderWebPane.swift). Back, Escape and the browser's Back return to the mail or item, where
 * it was scrolled to. Where no reading pane is shown (the Brief, Glance) the same page opens over the page instead.
 *
 * The server fetches the page and extracts its text (`/api/reading/destination`). When it cannot (a subscription, a page
 * made by script, a site that refuses servers), the site's own page is shown in a sandboxed frame (`publisherFrame`),
 * unless the site forbids that. Then one sentence says so, next to Open in browser. A consent, sign-in or bot-check page is
 * never shown as the page. X never allows a frame: a post there opens as its card, in its own words. An item that leads to one keeps its own title, source and feed text.
 */
import { renderArticleReaderHeading, renderReaderProse } from '../design/feed.js';
import { X_FRAME_PROBLEM } from './xFrame.js';
import { isAgentAction } from '../shared/agentAction.js';
import { escapeHtml, isSafeExternalHref } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { isSocialPostAddress, siteName, videoService, withoutAddresses } from '../shared/itemType.js';
import { isNetworkPost, postAvatar, renderPostCard } from './postCard.js';
import { feedTitle } from '../shared/importance.js';
import { renderLinkedText } from '../player/views.js';
import { clearMissing, markMissing, PICTURE_LIMIT_MS } from './missingPictures.js';
import { articleReason, isArticle, isWholeArticle, linkOf, publisherFrame, publisherOf, renderBlocks } from './article.js';
import { designSurface } from '../design/production.js';
import { isXAddress, X_POST_CONSENT, xPageName, xPostLink } from '../shared/xPost.js';
import { renderLinkedXPost } from './xPost.js';

const OPEN_LINK = 'counterphase-open-link';
const STEP = 'counterphaseLinkReader';
const MAX_STEPS = 20;
export const LINK_WORDS = Object.freeze({
  back: 'Back',
  backToMail: 'Back to the mail',
  backToItem: 'Back to the article',
  website: 'Website',
  reader: 'Reader',
  openInBrowser: 'Open in browser',
  tryAgain: 'Try again',
  opening: 'Opening the link…',
  short: 'The whole article could not be read here.',
  frameRefused: 'This site doesn’t allow being shown inside other apps.',
  pageLabel: 'Linked page',
});

/** Forward an explicit open from a menu or a mail body (which lives in its own document). */
export function openReaderLink(url, { newTab = false, original = false, from = document.activeElement } = {}) {
  if (!isSafeExternalHref(url) || isAgentAction()) return;
  if (newTab) window.open(url, '_blank', 'noopener,noreferrer');
  else window.dispatchEvent(new CustomEvent(OPEN_LINK, { detail: { url, from, original } }));
}

export function readerAddress(event, location) {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return '';
  const link = event.target?.closest?.('a[href]');
  if (!link || link.hasAttribute('download') || link.hasAttribute('data-open-browser') || !isSafeExternalHref(link.href)) return '';
  return new URL(link.href).origin === location.origin ? '' : link.href;
}

/**
 * Drawn by the app beside the open item, in the same grid cell (frame/app.js). Empty until a link opens in it; its key
 * belongs to the item, so another item never shows the page of the last one.
 */
export function renderLinkPane(state, readerHtml) {
  const id = state.selectedId;
  if (!readerHtml || !id || state.focus?.isOpen) return '';
  return designSurface(state, `<article class="rd k-article link-page" data-key="link-page" data-kept aria-label="${LINK_WORDS.pageLabel}"></article>`,
    'route-feed-reader detail-col link-pane', '', ` data-key="link-pane-${escapeHtml(id)}"`);
}

/** An address without what only says where the reader came from. */
function plainAddress(value) {
  try {
    const url = new URL(value);
    for (const name of [...url.searchParams.keys()]) if (/^(?:utm_|at_|mc_)|^(?:fbclid|gclid|ref|source|cmp)$/i.test(name)) url.searchParams.delete(name);
    url.searchParams.sort();
    return `${url.host.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}?${url.searchParams}`;
  } catch {
    return '';
  }
}

/** Where the whole text of this item is: its own page, or the article that its post links to. */
export const articleAddressOf = (item) => (isArticle(item) ? item.sourceUrl : linkOf(item));
export const isArticleOf = (item, url) => Boolean(item && articleAddressOf(item)) && plainAddress(url) === plainAddress(articleAddressOf(item));

export const isFramable = (address) => typeof address === 'string' && isSafeExternalHref(address) && new URL(address).protocol === 'https:';

const isShown = (element) => Boolean(element?.getClientRects().length) && getComputedStyle(element).visibility !== 'hidden';

/** A page of a social network calls itself what the owner of its server likes, so only its address names it. */
const isNetworkPage = (address) => isSocialPostAddress(address) || /^https?:\/\/[^/]+\/@[^/?#]+\/?(?:[?#]|$)/.test(address);
function siteOf({ url, answer, item, ownPost }) {
  if (ownPost) return item.author || item.sourceLabel || siteName(url);
  const address = answer.url || url;
  if (isNetworkPage(address)) return siteName(address);
  return withoutAddresses(answer.site) || (answer.state === 'loading' ? '' : publisherOf(item) || siteName(address));
}
/** "The storm | Quay TV" is "The storm" under a bar that says Quay TV. */
const titleOf = (title, site) => {
  const words = withoutAddresses(title);
  const end = site && [' | ', ' - ', ' – ', ' — ', ' · '].map((mark) => `${mark}${site}`).find((tail) => words.endsWith(tail));
  return (end ? words.slice(0, -end.length) : words).trim() || site;
};
/** What came with the feed, unless it only repeats the headline and the source, as Google News does. */
function feedWords(item) {
  const text = item?.body?.trim() || '';
  if (!text || text.startsWith('This feed only sends the headline.')) return '';
  const plain = (value) => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return plain(text).replace(plain(feedTitle(item)), '').replace(plain(publisherOf(item)), '').trim() ? text : '';
}
/** What the page shows: its text, the site's own page, or one line about why neither. */
export function renderLinkPage(entry, { pictures = true, view } = {}) {
  const { url, answer, website, item } = entry;
  const site = siteOf(entry);
  // A post that is here already is shown as the post. Its buttons are with the post in the reader.
  if (entry.ownPost) return renderPostCard({ items: [], ...view, isReadOnly: true }, item, { avatar: postAvatar(item, 'link-page') });
  if (entry.post) return renderLinkedXPost(entry.xUrl, entry.post, { isFramed: entry.isFramed, frameProblem: entry.frameProblem, canAsk: entry.canAsk, view });
  if (answer.state === 'loading') return `<p class="linked-line" role="status">${escapeHtml(LINK_WORDS.opening)}</p>`;
  if (website) return publisherFrame(answer.website, site || LINK_WORDS.pageLabel, ' class="link-page-frame"');
  if (isXAddress(answer.url || url)) {
    return `${renderArticleReaderHeading({ title: xPageName(answer.url || url, withoutAddresses(answer.title)), live: true, mark: '' })}<div class="link-page-news" role="status"><p>${escapeHtml(articleReason({ state: 'browser' }, 'X'))}</p></div>`;
  }
  const title = titleOf((item && (answer.state === 'browser' || !answer.title) ? feedTitle(item) : answer.title), site);
  // The bar above names the site already.
  const heading = renderArticleReaderHeading({ title, live: true, mark: '' });
  // Only who asked for the site itself hears why it is not here.
  const isRefused = Boolean(entry.original && answer.frameBlocked) && !['failed', 'paid'].includes(answer.state);
  if (answer.state === 'ready' && answer.blocks?.length) {
    // Asked for the original, the site refused to be shown here: say so above its text (Test 7, B5).
    const refused = isRefused ? `<p class="linked-line link-page-refused" role="status">${escapeHtml(LINK_WORDS.frameRefused)}</p>` : '';
    return refused + heading + renderReaderProse({ content: renderBlocks(answer, { id: answer.id || 'destination' }, { destination: pictures, title, url: answer.url || url }), className: 'article-text is-whole link-page-text' });
  }
  // Subscriber-only or frame-blocked pages never draw a broken frame: show any fetched text above one plain line.
  const partial = answer.blocks?.length
    ? renderReaderProse({ content: renderBlocks(answer, { id: answer.id || 'destination' }, { destination: pictures, title, url: answer.url || url }), className: 'article-text link-page-text' })
    : feedWords(item) ? renderReaderProse({ content: renderLinkedText(feedWords(item)).replaceAll('<p>', '<p dir="auto">'), className: 'article-text link-page-text' }) : '';
  const reason = isRefused ? LINK_WORDS.frameRefused
    : answer.state === 'paid' || answer.state === 'browser' ? articleReason(answer, publisherOf(item))
      : answer.state === 'short' ? LINK_WORDS.short : articleReason(answer);
  const retry = answer.state === 'failed' ? `<div class="linked-actions"><button type="button" class="b" data-link-retry>${escapeHtml(LINK_WORDS.tryAgain)}</button></div>` : '';
  return `${heading}${partial}<div class="link-page-news" role="status">${reason ? `<p>${escapeHtml(reason)}</p>` : ''}</div>${retry}`;
}

export function followReaderLinks({ view = window, call, openVideo, store, loadArticle, pictureLimitMs = PICTURE_LIMIT_MS } = {}) {
  const { document, history } = view;
  const entries = new Map();
  let next = 0;
  let active = null;
  let waitingForBack = false;
  /** @type {{ kind: 'pane' | 'sheet', page: HTMLElement, scroller: HTMLElement, id?: string, section?: string } | null} */
  let place = null;
  const pictures = new WeakMap();

  /** Few at once, so that waiting for its turn does not use up the time of a picture. */
  const PICTURES_AT_ONCE = 6;
  const waiting = [];
  let running = 0;
  async function fetchPicture(id, part) {
    if (running >= PICTURES_AT_ONCE) await new Promise((resolve) => { waiting.push(resolve); });
    else running += 1;
    let timer;
    const request = call('/api/reading/destination-picture', { id, part }).catch(() => ({ picture: null, reason: 'unreachable' }));
    const late = new Promise((resolve) => { timer = view.setTimeout(() => resolve({ picture: null, reason: 'slow', request }), pictureLimitMs); });
    const answer = await Promise.race([request, late]);
    view.clearTimeout(timer);
    // The turn passes on to the next one.
    if (waiting.length) waiting.shift()();
    else running -= 1;
    return answer;
  }

  async function showPicture(place, answered) {
    const result = await answered;
    if (!place.isConnected) return undefined;
    if (!/^data:image\/(?:jpeg|png|gif|webp|avif);base64,/.test(result?.picture || '')) {
      markMissing(place, result?.reason);
      // It took too long, but it can still come.
      return result?.request ? showPicture(place, result.request) : undefined;
    }
    const shown = document.createElement('img');
    shown.src = result.picture;
    shown.alt = place.dataset.alt || '';
    try {
      await shown.decode();
    } catch {
      return place.isConnected ? markMissing(place, 'format') : undefined;
    }
    if (!place.isConnected) return undefined;
    clearMissing(place);
    return place.replaceWith(shown);
  }

  // Over the page, only where no reading pane is shown.
  const sheet = document.createElement('dialog');
  sheet.className = 'link-reader';
  sheet.setAttribute('aria-label', LINK_WORDS.pageLabel);
  document.body.append(sheet);
  sheet.addEventListener('cancel', (event) => {
    event.preventDefault();
    goBack();
  });

  const isOpen = () => Boolean(active && place?.page.isConnected && (place.kind === 'pane' || sheet.open));

  function toolbar(entry) {
    const { answer, website } = entry;
    const site = siteOf(entry);
    const backLabel = entry.fromPage ? LINK_WORDS.back : place?.kind === 'pane' && entry.fromMail ? LINK_WORDS.backToMail
      : place?.kind === 'pane' ? LINK_WORDS.backToItem : LINK_WORDS.back;
    const canSwitch = Boolean(answer.website && answer.blocks?.length);
    return `<div class="bar tbr link-page-bar" role="group" aria-label="${LINK_WORDS.pageLabel}">
      <button type="button" class="ib back back-pill" data-link-back aria-label="${escapeHtml(backLabel)}" title="${escapeHtml(backLabel)} (Esc)">${iconSvg('back', 18)}</button>
      <span class="link-page-site" dir="auto" title="${escapeHtml(answer.url || entry.url)}">${escapeHtml(site)}</span>
      ${canSwitch ? `<button type="button" class="b" data-link-mode>${escapeHtml(website ? LINK_WORDS.reader : LINK_WORDS.website)}</button>` : ''}
      <a class="b push" data-open-browser href="${escapeHtml(answer.url || entry.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(LINK_WORDS.openInBrowser)}">${iconSvg('external', 17)}<span>${escapeHtml(LINK_WORDS.openInBrowser)}</span></a>
    </div>`;
  }

  function draw() {
    if (!place || !active) return;
    const { page } = place;
    const entry = active;
    // A control that had focus keeps it when the page is drawn again.
    const focused = ['data-link-back', 'data-link-mode', 'data-link-retry'].find((name) => document.activeElement?.hasAttribute?.(name) && page.contains(document.activeElement));
    page.classList.toggle('shows-website', Boolean(entry.website));
    page.innerHTML = `<div class="bx link-page-in">${toolbar(entry)}<div class="link-page-body">${renderLinkPage(entry, { pictures: Boolean(call), view: store?.getState() })}</div></div>`;
    if (focused) (page.querySelector(`[${focused}]`) || page.querySelector('[data-link-back]'))?.focus({ preventScroll: true });
    const answer = entry.answer;
    for (const image of page.querySelectorAll('[data-destination-part]')) {
      const part = Number(image.dataset.destinationPart);
      let cache = pictures.get(answer);
      if (!cache) pictures.set(answer, cache = new Map());
      if (!cache.has(part)) cache.set(part, answer.id ? fetchPicture(answer.id, part) : Promise.resolve({ picture: null, reason: 'unreachable' }));
      void showPicture(image, cache.get(part));
    }
  }

  /** The reading pane when one is shown with the open item, otherwise the sheet. */
  function placeFor() {
    const page = document.querySelector('.link-pane > .link-page');
    const pane = page?.parentElement;
    const reader = pane && [...pane.parentElement.children].find((one) => one !== pane && one.matches('.detail-col'));
    if (page && isShown(reader)) {
      const state = store?.getState();
      return { kind: 'pane', page, scroller: pane, id: state?.selectedId, section: state?.section };
    }
    let page2 = sheet.querySelector('.link-page');
    if (!page2) {
      sheet.innerHTML = '<article class="rd k-article link-page"></article>';
      page2 = sheet.firstElementChild;
    }
    const palette = { black: ' dark', paper: ' mist', graphite: ' harbour' }[document.documentElement.dataset.theme] || '';
    sheet.className = `link-reader app route-design route-feed-reader${palette}`;
    return { kind: 'sheet', page: page2, scroller: sheet };
  }

  function detach() {
    if (!place) return;
    place.page.replaceChildren();
    place.page.classList.remove('shows-website');
    if (place.kind === 'sheet' && sheet.open) sheet.close();
    place = null;
  }

  function show(entry) {
    if (active && place) active.top = place.scroller.scrollTop;
    active = entry;
    if (!entry) {
      detach();
      return;
    }
    if (!place || !place.page.isConnected) place = placeFor();
    draw();
    if (place.kind === 'sheet' && !sheet.open) sheet.showModal();
    place.page.querySelector('[data-link-back]')?.focus({ preventScroll: true });
    place.scroller.scrollTop = entry.top || 0;
  }

  /** `consent` when the person pressed "Show the post here" while exact posts are switched off. */
  async function fetchXPost(entry, consent) {
    entry.answer = { state: 'loading', site: 'X' };
    entry.post = undefined;
    if (active === entry && isOpen()) draw();
    const answer = call ? await call('/api/x/post', { url: entry.xUrl, ...(consent ? { consent: X_POST_CONSENT } : {}) }).catch(() => null) : null;
    entry.canAsk = Boolean(call);
    entry.answer = { state: 'ready', site: 'X', url: entry.xUrl };
    entry.post = answer?.state ? answer : { state: 'unavailable' };
    if (active === entry && isOpen()) draw();
  }

  /** The open item, when its reader is on the screen and the address is its article. */
  function ownerOf(url) {
    const state = store?.getState();
    const item = state?.selectedItem;
    if (!loadArticle || !state?.isServerMode || state.isReadOnly || !isArticleOf(item, url)) return null;
    const isThere = [...document.querySelectorAll('.detail-col:not(.link-pane)')].some((one) => one.getClientRects().length);
    return isThere ? item : null;
  }

  /**
   * The item's own article is read in the item's reader, where it has all the item's buttons, its summary and Ask. A
   * second page with only the text would have none of them. When it cannot be got, the reader says why.
   */
  async function readInItem(item, { isRefused = false } = {}) {
    if (isRefused) store.say(LINK_WORDS.frameRefused);
    if (!isWholeArticle(store.getState(), item)) await loadArticle(item.id);
    view.requestAnimationFrame(() => view.requestAnimationFrame(() => {
      if (store.getState().selectedId !== item.id) return;
      document.querySelector('.detail-col:not(.link-pane) :is(.article-text, .linked-article, .article-news)')?.scrollIntoView({ block: 'start' });
    }));
  }

  /** From the page of the item's own article back to the item, with the text. */
  function handBack(entry, how) {
    const { own } = entry;
    goBack();
    void readInItem(own, how);
  }

  async function fetchEntry(entry) {
    if (entry.xUrl) return fetchXPost(entry);
    entry.answer = { state: 'loading' };
    entry.website = undefined;
    if (active === entry) draw();
    const answer = call ? await call('/api/reading/destination', { url: entry.url }).catch(() => ({ state: 'failed', reason: 'unreachable' }))
      : { state: 'failed', reason: 'offline' };
    // A tracker or a short link can lead to a post on X.
    entry.xUrl = xPostLink(answer.url);
    if (entry.xUrl) return fetchXPost(entry);
    entry.answer = answer;
    // Only a secure public address is ever framed; the server checks that too (page.mjs canFrame).
    if (!isFramable(answer.website)) delete answer.website;
    // Text when there is text, the site's own page when there is not (never for subscriber-only or browser-only pages).
    // "Open original" asks for the site itself, with the text one switch away (Test 7, B5).
    entry.website = Boolean(answer.website) && !answer.frameBlocked && !['paid', 'browser'].includes(answer.state) && !isXAddress(answer.url)
      && (entry.original || !(answer.state === 'ready' && answer.blocks?.length));
    // Where a tracker or a short link led to the item's own article, or its site refused to be shown here.
    entry.own ||= ownerOf(answer.url);
    if (entry.own && !entry.website && answer.state === 'ready' && answer.blocks?.length && active === entry && isOpen()) {
      handBack(entry, { isRefused: Boolean(entry.original && answer.frameBlocked) });
      return undefined;
    }
    if (active === entry && isOpen()) draw();
    return undefined;
  }

  async function open(url, from, { original = false } = {}) {
    if (!isSafeExternalHref(url)) return;
    // The video feature can consume recognised URLs here and own the player and its navigation.
    if (videoService(url) && openVideo?.(url, { from })) return;
    const own = ownerOf(url);
    if (own && !original) {
      await readInItem(own);
      return;
    }
    const fromPage = Boolean(active && place?.page.contains(from));
    const fromIndex = fromPage ? [...place.page.querySelectorAll('.link-page-body a')].indexOf(from) : -1;
    const fromMail = Boolean(from?.ownerDocument !== document || from?.closest?.('.kind-mail, .route-mail-reader'));
    const shown = store?.getState();
    // The item whose own link this is, so that a site that stays closed never takes its title and source away.
    const item = [shown?.selectedItem, ...(shown?.items || [])].find((one) => one?.sourceUrl === url && one.kind !== 'mail');
    const entry = { url, xUrl: xPostLink(url), from, item, own, fromIndex, fromPage, fromMail: fromPage ? active.fromMail : fromMail, original, answer: { state: 'loading' } };
    // A post of the Feed needs no page fetched.
    entry.ownPost = !entry.xUrl && isNetworkPost(item);
    if (entry.ownPost) entry.answer = { state: 'ready', url };
    const key = ++next;
    entries.set(key, entry);
    if (entries.size > MAX_STEPS) entries.delete(entries.keys().next().value);
    history.pushState({ ...history.state, [STEP]: key }, '');
    show(entry);
    if (!entry.ownPost) await fetchEntry(entry);
  }

  function goBack() {
    if (waitingForBack) return;
    waitingForBack = true;
    history.back();
  }

  document.addEventListener('click', (event) => {
    const xControl = event.target?.closest?.('.link-page [data-action^="show-x-"]');
    if (xControl && active?.post && place?.page.contains(xControl)) {
      event.preventDefault();
      event.stopPropagation();
      if (isAgentAction()) return;
      if (['show-x-frame', 'show-x-always'].includes(xControl.dataset.action)) {
        active.isFramed = true;
        active.frameProblem = '';
        if (xControl.dataset.action === 'show-x-always') void store?.setXOwnView(true);
        draw();
      } else {
        active.frameProblem = '';
        void fetchXPost(active, true);
      }
      return;
    }
    const control = event.target?.closest?.('.link-page [data-link-back], .link-page [data-link-mode], .link-page [data-link-retry]');
    if (control && active && place?.page.contains(control)) {
      event.preventDefault();
      if (control.matches('[data-link-back]')) goBack();
      else if (control.matches('[data-link-retry]')) void fetchEntry(active);
      else if (active.website && active.own) handBack(active);
      else {
        const position = place.scroller.scrollTop;
        if (!active.website) active.readerTop = position;
        active.website = !active.website;
        draw();
        place.scroller.scrollTop = active.website ? 0 : active.readerTop || 0;
      }
      return;
    }
    const url = readerAddress(event, view.location);
    if (!url) return;
    event.preventDefault();
    event.stopPropagation();
    const link = event.target.closest('a');
    if (!isAgentAction()) void open(url, link, { original: link.hasAttribute('data-link-original') });
  }, true);
  document.addEventListener(X_FRAME_PROBLEM, ({ target, detail }) => {
    if (!active?.post || !place?.page.contains(target)) return;
    active.isFramed = false;
    active.frameProblem = detail;
    draw();
  });
  view.addEventListener(OPEN_LINK, ({ detail }) => void open(detail.url, detail.from, { original: detail.original }));
  view.addEventListener('popstate', (event) => {
    const entry = entries.get(event.state?.[STEP]);
    if (!isOpen() && !entry) {
      active = null;
      return;
    }
    waitingForBack = false;
    const previous = active;
    show(entry || null);
    const from = entry ? place?.page.querySelectorAll('.link-page-body a')[previous?.fromIndex] : previous?.from;
    if (from?.isConnected) from.focus({ preventScroll: true });
    event.stopImmediatePropagation();
  });
  // Escape goes back from the page in the pane, as from the sheet, unless a menu or another dialog is open over it.
  view.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !isOpen() || place.kind !== 'pane') return;
    const target = event.target;
    const isHere = place.page.contains(target) || target === document.body || target === document.documentElement
      || Boolean(target?.closest?.('[data-part="reader"]'));
    if (!isHere || document.querySelector('dialog[open]:not(.link-reader), [role="menu"]')) return;
    event.preventDefault();
    event.stopPropagation();
    goBack();
  }, true);
  // Keys typed while reading the page belong to it, not to the list behind it.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' && isOpen() && place.page.contains(event.target)) event.stopPropagation();
  });
  // Another item, another place: the page stays with the item it was opened from.
  store?.subscribe?.((state) => {
    if (!active || place?.kind !== 'pane') return;
    if (state.selectedId === place.id && state.section === place.section) return;
    entries.clear();
    active = null;
    detach();
  });
  return { isOpen };
}
