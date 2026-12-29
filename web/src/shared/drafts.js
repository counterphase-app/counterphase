/**
 * Text that is typed and not saved yet. Fields with `data-draft` are remembered when they leave the page, for
 * example because the person looks at another place, and filled again when they come back. Only in memory.
 */
const asideOf = new WeakMap();

const fields = (root) => [...(root.querySelectorAll?.('[data-draft]') || [])];
const isTicked = (field) => field.type === 'checkbox';
const valueOf = (field) => (isTicked(field) ? field.checked : field.value);
const baseOf = (field) => (isTicked(field) ? field.defaultChecked : field.defaultValue);

/** Takes down what is typed now. Answers the keys of the fields that are on the page. */
export function keepDrafts(root) {
  const aside = asideOf.get(root) || new Map();
  asideOf.set(root, aside);
  const present = new Set();
  for (const field of fields(root)) {
    const key = field.dataset.draft;
    present.add(key);
    if (valueOf(field) === baseOf(field)) aside.delete(key);
    else aside.set(key, { value: valueOf(field), base: baseOf(field) });
  }
  return present;
}

/** Fills the fields that were not on the page before. */
export function fillDrafts(root, present) {
  const aside = asideOf.get(root);
  for (const field of fields(root)) {
    const draft = aside.get(field.dataset.draft);
    if (!draft || present.has(field.dataset.draft)) continue;
    // Saved elsewhere in the meantime: that is the text now.
    if (draft.base !== baseOf(field)) continue;
    if (isTicked(field)) field.checked = draft.value;
    else field.value = draft.value;
  }
}

export function forgetDrafts(root, prefix = '') {
  for (const key of [...(asideOf.get(root)?.keys() || [])]) if (key.startsWith(prefix)) asideOf.get(root).delete(key);
  for (const field of fields(root)) {
    if (!field.dataset.draft.startsWith(prefix)) continue;
    if (isTicked(field)) field.checked = field.defaultChecked;
    else field.value = field.defaultValue;
  }
}

/** What was typed on an item that is no longer open, per item. Each draft is answered once. */
export function takeDraftsOfOthers(root, openId) {
  const aside = asideOf.get(root);
  const found = new Map();
  for (const [key, { value }] of [...(aside || [])]) {
    const match = /^(note):(.+):(title|body)$/.exec(key);
    if (!match || match[2] === openId) continue;
    aside.delete(key);
    found.set(match[2], { ...found.get(match[2]), [match[3]]: value });
  }
  return found;
}

/** For the moment before the page closes. */
export function hasUnsavedText(root, state) {
  const { selectedItem: item } = state;
  const value = (selector) => root.querySelector(selector)?.value;
  const isWriting = ['#note-composer-title', '#note-composer-body'].some((field) => value(field)?.trim());
  if (Object.keys(state.work?.unsent || {}).length) return true;
  if (Object.values(state.mail?.drafts || {}).some(({ save }) => save)) return true;
  const noteWindow = root.ownerDocument?.querySelector('.passage-note textarea');
  if (noteWindow && noteWindow.value.trim() !== noteWindow.defaultValue.trim()) return true;
  // An example Counterphase put in Ask, untouched, is not the person's text.
  const ask = value('#ask-input')?.trim();
  const isExample = Boolean(state.ask?.exampleLabel && ask && ask === state.ask.draft?.trim());
  if (value('#quick-note')?.trim() || (ask && !isExample)) return true;
  const isSetAside = [...(asideOf.get(root)?.entries() || [])].some(([key, draft]) => /^new-note:(title|body)$/.test(key) && draft.value.trim());
  if (isWriting || isSetAside) return true;
  if (!item) return false;
  if (item.kind === 'note') {
    const body = value('#note-edit-body');
    return body !== undefined && (value('#note-edit-title') !== item.title || body.trim() !== item.body.trim());
  }
  return false;
}

/** Forgets the text kept for one field that is no longer on the page, for example a question that was sent. */
export function forgetKeptDraft(root, key) {
  asideOf.get(root)?.delete(key);
}
