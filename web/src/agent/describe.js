/**
 * The one description of the screen, for Ask and for agents outside Counterphase: where the person is, what “this” means,
 * and everything in view with a short name (ref), its role, its words, its value and its state.
 */
import { openItem } from '../places/ask/screen.js';
import { PLACE_NAMES } from '../places/ask/words.js';
import { isOpen, ownerOf, ownerOfId, withoutHeld } from './owner.js';
import { isSecret, mayTouch } from './table.js';
import { withoutSignature } from '../places/mail/signature.js';

const THINGS = '[data-action], input, textarea, select, mail-body-editor, summary, button[type="submit"]';
const MAX_THINGS = 240;
const MAX_NAME = 120;
const MAX_VALUE = 4000;
const MAX_PART = 12_000;
/** Enough to say how something looks. None of these can hold an address or words. */
const STYLES = ['display', 'position', 'width', 'height', 'color', 'background-color', 'opacity', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'margin', 'padding', 'border-width', 'border-style', 'border-color', 'border-radius', 'gap', 'overflow'];

const tidy = (text, max) => text.replace(/\s+/g, ' ').trim().slice(0, max);
export const isField = (el) => el.matches('input, textarea, select, mail-body-editor');

/** The same thing has the same name for as long as the page is open, also after it was drawn again. */
export function createRefs(root) {
  const names = new Map();
  let last = 0;
  const all = () => [...root.querySelectorAll(THINGS)];
  function keyOf(el) {
    const { action = '', ...data } = el.dataset;
    delete data.pointer;
    return JSON.stringify([el.closest('[data-part]')?.dataset.part, el.tagName, action || el.form?.id || '', el.name || '', data, el.closest('[data-id]')?.dataset.id]);
  }
  function list() {
    const seen = new Map();
    return all().map((el) => {
      if (isField(el) && el.id && mayTouch(el) !== 'person') return { el, ref: el.id };
      const key = keyOf(el);
      const n = (seen.get(key) || 0) + 1;
      seen.set(key, n);
      const name = `${key} ${n}`;
      if (!names.has(name)) names.set(name, `e${(last += 1)}`);
      return { el, ref: names.get(name) };
    });
  }
  return { list, find: (ref) => list().find((one) => one.ref === ref)?.el || null };
}

export function isInView(el) {
  if (el.closest('[inert], [hidden]') || !el.getClientRects().length) return false;
  const box = el.getBoundingClientRect();
  return box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth && box.width > 0 && getComputedStyle(el).visibility !== 'hidden';
}

/** Every piece of text on its own: what is private can stand in the middle of what is not. */
function wordsOf(el, state) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const parts = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!node.data.trim() || parent.closest('svg, style, script, kbd, textarea, mail-body-editor, [aria-hidden="true"]')) continue;
    const owner = ownerOf(parent, state);
    parts.push(isOpen(owner) ? node.data.trim() : owner.is === 'private' ? 'private' : '');
  }
  return withoutHeld(parts.filter((part, at) => part && (part !== 'private' || parts[at - 1] !== 'private')).join(' '), state);
}

/** The person's signature is theirs alone: an agent sees a draft without it. */
const valueOf = (el, state) => (el.id === 'draft-text' ? withoutSignature(state, state.mail?.drafts?.[el.dataset.id], String(el.value)) : String(el.value));

const plain = (action = '') => action.replace(/-/g, ' ');
function nameOf(el, state) {
  if (isField(el)) return tidy(el.getAttribute('aria-label') || [...(el.labels || [])].map((label) => label.textContent).join(' ') || el.placeholder || el.name, MAX_NAME);
  return tidy(withoutHeld(el.getAttribute('aria-label') || wordsOf(el, state) || el.title || '', state), MAX_NAME);
}
const roleOf = (el) => (isField(el) ? (el.tagName === 'SELECT' ? 'choice' : el.type === 'checkbox' ? 'tick' : el.type === 'range' ? 'slider' : 'field') : el.getAttribute('role') || 'button');
function stateOf(el) {
  const is = (name) => el.getAttribute(`aria-${name}`) === 'true';
  return [is('pressed') && 'on', is('selected') && 'chosen', is('checked') && 'on', ![null, 'false'].includes(el.getAttribute('aria-current')) && 'here', is('expanded') && 'unfolded', el.disabled && 'off', el.readOnly && 'fixed', el.type === 'checkbox' && el.checked && 'ticked'].filter(Boolean);
}

/** @returns {any}   Null when the agent should not even know of it */
function describeThing({ el, ref }, state) {
  const may = mayTouch(el);
  const owner = ownerOf(el, state);
  if (owner.is === 'private') return { role: 'private', name: 'private' };
  if (may === 'person' || may === 'item' || (isField(el) && (isSecret(el) || !isOpen(owner)))) return null;
  const { action } = el.dataset;
  const isRow = ['select-item', 'open-report', 'open-entry'].includes(action);
  return {
    ref, role: isRow && owner.is === 'item' ? 'item' : roleOf(el), name: (isOpen(owner) && nameOf(el, state)) || plain(action) || 'button',
    ...(owner.is === 'item' ? { item: owner.id } : owner.is === 'draft' ? { draft: { account: owner.account, ...(owner.reply ? { reply: owner.reply } : {}) } } : {}),
    ...(isField(el) && !['checkbox', 'range'].includes(el.type) ? { value: valueOf(el, state).slice(0, MAX_VALUE) } : {}),
    ...(el.tagName === 'SELECT' ? { options: [...el.options].map((one) => tidy(one.textContent, 60)).slice(0, 40) } : {}),
    ...(stateOf(el).length ? { state: stateOf(el) } : {}), ...(may === 'asks' ? { asks: true } : {}), ...(may === 'mail' ? { viaMail: true } : {}),
  };
}

/**
 * @param {{ root: HTMLElement, store: any, refs: ReturnType<typeof createRefs>, cursor: () => any }} page   `cursor` is the field that had the cursor last
 * @returns {any} What the server gets. It takes out what the agent may not see before anybody reads it
 */
export function describePage({ root, store, refs, cursor }) {
  const state = store.getState();
  const item = openItem(state);
  const owner = item && ownerOfId(state, item.id);
  const field = cursor();
  const fieldRef = field && refs.list().find(({ el }) => el === field)?.ref;
  const marked = field && field.selectionEnd > field.selectionStart ? valueOf(field, state).slice(field.selectionStart, field.selectionEnd) : '';
  const selected = state.ask.selected && state.ask.selected.item === item?.id ? state.ask.selected : null;
  let wasPrivate = false;
  const things = refs.list().filter(({ el }) => isInView(el)).flatMap((one) => {
    const thing = describeThing(one, state);
    // One word for a private row, not one for each of its buttons.
    const isAgain = thing?.role === 'private' && wasPrivate;
    wasPrivate = thing ? thing.role === 'private' : wasPrivate;
    return thing && !isAgain ? [thing] : [];
  });
  return {
    place: PLACE_NAMES[state.place.id] || state.place.label,
    ...(item ? (owner?.is === 'item' ? { open: item.id } : { isPrivateOpen: true }) : {}),
    ...(!item && state.selectedItem && ownerOfId(state, state.selectedItem.id)?.is === 'item' ? { row: state.selectedItem.id } : {}),
    ...(fieldRef && isOpen(ownerOf(field, state)) ? { cursor: { ref: fieldRef, at: field.selectionStart ?? 0, ...(marked ? { selected: marked.slice(0, MAX_VALUE) } : {}) } } : {}),
    ...(selected && owner?.is === 'item' ? { selected: { item: item.id, text: selected.text } } : {}),
    ...(document.querySelector('dialog[open]') || state.start?.isOpen ? { isCovered: true } : {}),
    things: things.slice(0, MAX_THINGS), ...(things.length > MAX_THINGS ? { more: things.length - MAX_THINGS } : {}),
  };
}

// ---- One part, on request -------------------------------------------------------------------------

/** The part around a thing that says something: the row, the open item, the form. */
const partOf = (el) => el.closest('.item-card, .compose, .widget, .detail-col, .list-head, .brief-part, form, .menu') || el;

/** Made here letter by letter, so that only what is named here can be in it: no addresses, no ids, no scripts. */
function htmlOf(el, state, depth = 0) {
  if (depth > 14 || ['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME'].includes(el.tagName)) return '';
  const owner = ownerOf(el, state);
  if (owner.is === 'private') return '<!-- private -->';
  const tag = el.tagName.toLowerCase();
  const escape = (text) => text.replace(/[&<>"]/g, (one) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[one]);
  const marks = ['class', 'role', 'type', 'data-action', 'aria-pressed', 'aria-expanded', 'aria-selected', 'aria-checked', 'disabled'].flatMap((name) => (el.hasAttribute(name) ? [` ${name}="${escape(el.getAttribute(name))}"`] : []));
  if (tag === 'svg' || isField(el)) return `<${tag}${marks.join('')}>`;
  const inner = [...el.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? (node.data.trim() ? (isOpen(owner) ? escape(withoutHeld(node.data.replace(/\s+/g, ' '), state)) : '…') : '') : node.nodeType === Node.ELEMENT_NODE ? htmlOf(/** @type {Element} */ (node), state, depth + 1) : '')).join('');
  return `<${tag}${marks.join('')}>${inner}</${tag}>`;
}

/** @param {any} page @param {{ ref?: string, as: 'text' | 'html' | 'style' }} wanted */
export function describePart({ root, store, refs }, { ref, as }) {
  const state = store.getState();
  const el = ref ? refs.find(ref) : root.querySelector('.detail-col') || root.querySelector('.feed-col');
  const owner = el && ownerOf(el, state);
  if (!el || owner.is === 'unknown' || (isField(el) && mayTouch(el) === 'person')) return { problem: 'missing' };
  if (owner.is === 'private') return { text: 'private' };
  const about = owner.is === 'item' ? { item: owner.id } : owner.is === 'draft' ? { draft: { account: owner.account, ...(owner.reply ? { reply: owner.reply } : {}) } } : {};
  if (as === 'style') {
    const style = getComputedStyle(el);
    return { ...about, text: STYLES.map((name) => `${name}: ${style.getPropertyValue(name)}`).join('\n') };
  }
  const part = partOf(el);
  return { ...about, text: (as === 'html' ? htmlOf(part, state) : wordsOf(part, state)).slice(0, MAX_PART) };
}
