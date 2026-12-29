/**
 * Keeps Send on screen while an open reply grows. The writing area is as tall as its text (compose.css, brief.css), so
 * the reply grows downwards; when it reaches the bottom of its pane it rises over the end of the mail above instead.
 * Nothing scrolls for that: the mail keeps its place, and scrolling down lets the reply sink back and shows what it covers.
 */

/** The editor on the page, and the draft that the person has worked in: opening a reply only scrolls, it never covers. */
let editor = null;
let touched = null;
let over = 0;
/** The pane and its place before the browser scrolls to the caret of what is being typed. */
let held = null;
let observer = null;

function setOver(next) {
  if (next === over) return;
  over = next;
  // On the root, because the page's re-render takes away styles it did not write itself.
  const root = document.documentElement;
  root.toggleAttribute('data-reply-over', over > 0);
  if (over) root.style.setProperty('--reply-over', `${over}px`);
  else root.style.removeProperty('--reply-over');
}

/** What rises, its bottom row and the pane it is in. Null for the full-pane composer, which fills its pane. */
function partsOf(field) {
  const reply = field?.closest('.route-design .bo-reply');
  const group = reply || field?.closest('.route-mail-reader :is(.short-reply, .compose.route-reply.is-inline)');
  const pane = group?.closest(reply ? '.bd-rowsbox' : '.route-mail-reader');
  if (!pane || !/auto|scroll/.test(getComputedStyle(pane).overflowY)) return null;
  const last = reply ? reply.parentElement.querySelector('.bo-acts') : group;
  return last && { group, last, pane };
}

const bottomOf = (pane) => Math.min(pane.getBoundingClientRect().bottom, innerHeight);

function place(mayRise) {
  const parts = partsOf(editor);
  if (!parts) return setOver(0);
  const needed = Math.max(0, Math.ceil(parts.last.getBoundingClientRect().bottom + over - bottomOf(parts.pane) + 12));
  setOver(mayRise ? needed : Math.min(over, needed));
}

/** Typing never scrolls the pane, as long as the reply is in view. */
function hold() {
  const parts = !held && partsOf(editor);
  if (!parts) return;
  const { bottom } = parts.last.getBoundingClientRect();
  if (bottom > bottomOf(parts.pane) + 1 || bottom < parts.pane.getBoundingClientRect().top) return;
  held = { pane: parts.pane, top: parts.pane.scrollTop };
  requestAnimationFrame(() => {
    if (held.pane.scrollTop !== held.top) held.pane.scrollTop = held.top;
    held = null;
  });
}

function onWork({ type, target }) {
  if (!editor || !target.closest) return;
  const parts = partsOf(editor);
  if (parts && (parts.group.contains(target) || parts.last.contains(target))) touched = editor.dataset.id;
  if (editor.contains(target) && (type === 'beforeinput' || type === 'paste')) hold();
}

function start() {
  // Once a frame, after layout and before paint, whatever changed the height: typing, a suggestion, Undo.
  observer = new ResizeObserver(() => place(Boolean(editor) && touched === editor.dataset.id));
  for (const type of ['pointerdown', 'click', 'keydown', 'beforeinput', 'paste']) document.addEventListener(type, onWork, { capture: true, passive: true });
  document.addEventListener('scroll', () => { if (over && !held) place(false); }, { capture: true, passive: true });
  addEventListener('resize', () => { if (editor) place(touched === editor.dataset.id); });
}

/** @param {HTMLElement} field   The editor that came on the page */
export function fitComposer(field) {
  if (typeof ResizeObserver === 'undefined') return;
  if (!observer) start();
  observer.disconnect();
  editor = field;
  observer.observe(field);
  const sheet = field.closest('.compose');
  if (sheet) observer.observe(sheet);
}

/** The page may put another editor in its place at once, for the same draft: only a reply that is really gone is forgotten. */
export function leaveComposer(field) {
  queueMicrotask(() => {
    if (editor !== field || field.isConnected) return;
    observer?.disconnect();
    editor = null;
    touched = null;
    setOver(0);
  });
}
