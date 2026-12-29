/**
 * Changes a part of the page into new HTML, and leaves alone what stays the same. So the text someone types, the
 * focus, the place in a list and a playing video survive. Siblings are recognised by `data-key` or `id`.
 */
export function morph(parent, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  morphChildren(parent, template.content);
}

/** Changes one element into the one element of this HTML, in the same way. */
export function morphElement(element, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const next = template.content.firstElementChild;
  if (next && isSame(element, next)) morphNode(element, next);
  else if (next) element.replaceWith(next);
}

const keyOf = (node) => (node.nodeType === 1 ? node.dataset.key || node.id || null : null);
const isSame = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);

/**
 * Rows that stay are never taken out and put back: that replays their animations and reloads what plays in them. So what
 * left goes first, and only the rows that really changed places move.
 */
function morphChildren(from, to) {
  const wanted = [...to.childNodes];
  const keyed = new Map();
  for (const child of from.children) if (keyOf(child)) keyed.set(keyOf(child), child);
  /** The element that is there already, for each keyed one that is wanted. */
  const present = new Map();
  for (const next of wanted) {
    const key = keyOf(next);
    const match = key && keyed.get(key);
    if (!match || !isSame(match, next)) continue;
    present.set(next, match);
    keyed.delete(key);
  }
  const found = new Set(present.values());
  for (const child of [...from.children]) if (keyOf(child) && !found.has(child)) child.remove();
  const staying = inOrder(from, [...found]);
  let place = from.firstChild;
  for (const next of wanted) {
    let match = present.get(next);
    if (!keyOf(next)) {
      let candidate = place;
      while (candidate && !isSame(candidate, next)) candidate = keyOf(candidate) ? candidate.nextSibling : null;
      match = candidate;
    }
    if (!match) {
      from.insertBefore(next, place);
      continue;
    }
    if (staying.has(match)) {
      // What stands before it waits for its own turn: a keyed one is moved from there, the rest follows it.
      const after = match.nextSibling;
      while (place !== match) {
        const passed = place;
        place = place.nextSibling;
        if (passed.nodeType !== 1) passed.remove();
        else if (!keyOf(passed)) from.insertBefore(passed, after);
      }
    }
    if (match === place) place = place.nextSibling;
    else from.insertBefore(match, place);
    morphNode(match, next);
  }
  while (place) {
    const rest = place.nextSibling;
    place.remove();
    place = rest;
  }
}

/** The most of these children that already stand in the wanted order (the longest increasing run of their places). */
function inOrder(from, wanted) {
  const at = new Map([...from.children].map((child, index) => [child, index]));
  const places = wanted.map((child) => at.get(child));
  if (places.every((one, index) => !index || places[index - 1] < one)) return new Set(wanted);
  const ends = [];
  const before = [];
  places.forEach((one, index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (places[ends[middle]] < one) low = middle + 1;
      else high = middle;
    }
    before[index] = low ? ends[low - 1] : -1;
    ends[low] = index;
  });
  const staying = new Set();
  for (let index = ends.at(-1); index >= 0; index = before[index]) staying.add(wanted[index]);
  return staying;
}

function morphNode(from, to) {
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  if (from.isEqualNode(to)) return;
  // Whoever made such an element fills it: the video, or a page of settings.
  if (from.hasAttribute('data-kept')) return;
  const field = FIELDS[from.nodeName];
  const was = field?.read(from);
  morphAttributes(from, to);
  if (from.nodeName === 'MAIL-BODY-EDITOR') from.syncBody(to);
  else if (from.nodeName !== 'TEXTAREA') morphChildren(from, to);
  field?.write(from, to, was);
}

const TOOLBAR_FIT_ATTRS = new Set(['data-overflowed', 'data-active-overflow']);

function morphAttributes(from, to) {
  const keepsToolbarFit = from.nodeName === 'BUTTON'
    && from.getAttribute('data-action') === to.getAttribute('data-action')
    && from.getAttribute('data-menu') === to.getAttribute('data-menu')
    && from.getAttribute('data-format') === to.getAttribute('data-format');
  for (const { name } of [...from.attributes]) {
    if (!to.hasAttribute(name) && !(from.nodeName === 'DETAILS' && name === 'open') && !(keepsToolbarFit && TOOLBAR_FIT_ATTRS.has(name))) {
      from.removeAttribute(name);
    }
  }
  for (const { name, value } of to.attributes) {
    if (keepsToolbarFit && name === 'data-overflowed' && !to.hasAttribute('data-toolbar-folded')) continue;
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
}

/** What the person typed or chose stays, until the page itself has another value for the field. */
const FIELDS = {
  INPUT: {
    read: ({ defaultValue, defaultChecked }) => ({ defaultValue, defaultChecked }),
    write(input, to, was) {
      if (was.defaultValue !== to.defaultValue && input.value !== to.defaultValue && !input.dataset.dragging) input.value = to.defaultValue;
      if (was.defaultChecked !== to.defaultChecked) input.checked = to.defaultChecked;
    },
  },
  TEXTAREA: {
    read: ({ defaultValue, value, dataset }) => ({ defaultValue, draft: value !== defaultValue && dataset.draft }),
    write(area, to, was) {
      if (was.defaultValue === to.defaultValue) return;
      const typed = area.value;
      area.defaultValue = to.defaultValue;
      // Not saved yet, and the text below it changed elsewhere, for example with Undo. Words are never lost that way.
      area.value = was.draft && was.draft === to.dataset.draft ? typed : to.defaultValue;
    },
  },
  SELECT: {
    read: (select) => [...select.options].find((option) => option.defaultSelected)?.value,
    write(select, to, was) {
      const value = [...select.options].find((option) => option.defaultSelected)?.value;
      if (value !== undefined && value !== was) select.value = value;
    },
  },
};
