/**
 * Puts the hours, the blocks and the card in their place. The page forbids styles in its HTML, so each says in a `data-`
 * attribute where it belongs, and this runs after every drawing, before the browser paints.
 */
import { isNarrow } from '../../shared/widths.js';

const DAY_MINUTES = 1440;
const GAP = 10;
let scrolledTo = '';
let shownCard = '';
let picked = '';

/** @param {HTMLElement} root @param {any} state */
export function arrangeCalendar(root, state) {
  const page = root.querySelector('.cal');
  if (!page) {
    scrolledTo = '';
    shownCard = '';
    return;
  }
  page.querySelectorAll('.cal-grid').forEach((grid) => grid.style.setProperty('--days', grid.dataset.days));
  page.querySelectorAll('.cal-month').forEach((month) => month.style.setProperty('--weeks', month.dataset.weeks));
  for (const el of page.querySelectorAll('[data-at]')) {
    el.style.top = `${(Number(el.dataset.at) / DAY_MINUTES) * 100}%`;
    if (!el.dataset.long) continue;
    const lanes = Number(el.dataset.lanes);
    Object.assign(el.style, { height: `${(Number(el.dataset.long) / DAY_MINUTES) * 100}%`, left: `${(Number(el.dataset.lane) / lanes) * 100}%`, width: `${100 / lanes}%` });
  }
  scrollOnce(page);
  followPicked(page, state);
  placeCard(page, state.calendar.isPhone);
}

/** To the first hour that matters, once for every other day or view. After that the person scrolls. */
function scrollOnce(page) {
  const box = page.querySelector('[data-scroll-key]');
  if (!box) return void (scrolledTo = '');
  const { scrollKey, scrollTo, scrollDay } = box.dataset;
  if (scrolledTo === scrollKey) return;
  scrolledTo = scrollKey;
  if (scrollTo !== undefined) box.scrollTop = (Number(scrollTo) / DAY_MINUTES) * box.firstElementChild.offsetHeight;
  const day = scrollDay && box.querySelector(`[data-day="${scrollDay}"]`);
  if (day) box.scrollTop = day.offsetTop - box.offsetTop;
}

/** The keys J and K: what is chosen is in view and has the focus, so Enter opens it. */
function followPicked(page, { calendar: { selectedId, card } }) {
  if (selectedId === picked) return;
  picked = selectedId;
  if (card || !selectedId) return;
  const chip = page.querySelector(`.cal-body [data-action="open-entry"][data-id="${CSS.escape(selectedId)}"]`);
  chip?.scrollIntoView({ block: 'nearest' });
  chip?.focus({ preventScroll: true });
}

function placeCard(page, compact) {
  const card = page.querySelector('.cal-card');
  const key = card?.dataset.key || '';
  const isNew = key !== shownCard;
  const last = shownCard;
  shownCard = key;
  if (!card) {
    if (last && document.activeElement === document.body) page.querySelector('.cal-body .is-picked :is(button), .cal-body button.is-picked, .cal-add')?.focus({ preventScroll: true });
    return;
  }
  if (isNarrow()) card.removeAttribute('style');
  else if (compact) {
    const { left, width } = page.getBoundingClientRect();
    card.style.left = `${left + GAP}px`;
    card.style.width = `${Math.min(width - 2 * GAP, 340)}px`;
    const { top, bottom } = page.getBoundingClientRect();
    card.style.maxHeight = `${Math.max(0, bottom - top - 2 * GAP)}px`;
    card.style.top = `${Math.max(top + GAP, bottom - card.offsetHeight - GAP)}px`;
  } else if (isNew || !card.style.left || card.style.width) {
    card.removeAttribute('style');
    putBeside(card, anchorOf(page, card), page.getBoundingClientRect());
  } else keepInside(card);
  if (isNew) (card.querySelector('#cal-line, input[name="title"]') || card.querySelector('h2'))?.focus({ preventScroll: true });
}

function anchorOf(page, { dataset: { anchor, anchorDay, anchorMinute } }) {
  const entry = anchor && page.querySelector(`.cal-body [data-id="${CSS.escape(anchor)}"]`);
  if (entry) return entry.getBoundingClientRect();
  const column = anchorDay && page.querySelector(`.cal-body [data-day="${anchorDay}"]:is(.cal-grid-day, .cal-month-day)`);
  if (!column) return page.querySelector('.cal-add').getBoundingClientRect();
  const { left, right, top, bottom, height } = column.getBoundingClientRect();
  if (!anchorMinute) return { left, right, top, bottom };
  const at = top + (Number(anchorMinute) / DAY_MINUTES) * height;
  return { left, right, top: at, bottom: at + 20 };
}

/** Beside what it is about, on the side with room. */
function putBeside(card, from, page) {
  const { width, height } = card.getBoundingClientRect();
  const clamp = (value, least, most) => Math.max(least, Math.min(most, value));
  let left = from.right + GAP;
  if (left + width > page.right - GAP) left = from.left - GAP - width;
  let top = from.top;
  if (left < page.left + GAP) {
    left = clamp(from.left, page.left + GAP, page.right - width - GAP);
    top = from.bottom + GAP + height < page.bottom ? from.bottom + GAP : from.top - GAP - height;
  }
  card.style.left = `${left}px`;
  card.style.top = `${clamp(top, page.top + GAP, Math.max(page.top + GAP, page.bottom - height - GAP))}px`;
}

function keepInside(card) {
  const { bottom, height } = card.getBoundingClientRect();
  if (bottom > window.innerHeight - GAP) card.style.top = `${Math.max(GAP, window.innerHeight - GAP - height)}px`;
}
