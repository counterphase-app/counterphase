/** Opens what was found, in the place where it belongs. */
import { listQuery } from '../../places/mail/list.js';
import { isSafeExternalHref } from '../../shared/html.js';
import { focusReader } from '../focus.js';

const dayOf = (at) => new Date(at).toLocaleDateString('sv');

/** @param {{ store: any, isNarrow: boolean }} context @param {any} result   As the server found it */
export async function openResult({ store, isNarrow }, result) {
  const { id, kind, event, item, at } = result;
  const isInPage = (one) => store.getState().items.some((entry) => entry.id === one);
  if (kind === 'reminder' || event) {
    store.setSection('event');
    return store.showEvent(event || id, dayOf(at));
  }
  if (kind === 'note' && result.isSourceGone) return showOwn(store, result);
  if (kind === 'highlight') {
    if (!isInPage(item)) return showOwn(store, result);
    store.openInPlace(item, { isNarrow });
    store.openHighlight(id);
    return undefined;
  }
  if (!isInPage(id)) {
    if (kind === 'mail' && result.account) return openMail(store, result);
    if (!(await store.bringBack(result))) return undefined;
  }
  store.openInPlace(id, { isNarrow });
  return focusReader();
}

/** The text that it is from is gone, so only the person's note or the passage itself is left: it is in the Library, under Notes. */
function showOwn(store, { title }) {
  if (store.getState().isServerMode) store.openLibrary('notes');
  else {
    store.setSection('saved');
    store.showHighlights(true);
  }
  store.setQuery(title.split(/\s+/).slice(0, 6).join(' '));
}

/** Mail of another folder is in no list of the page, so it opens in a list of what is like it. */
async function openMail(store, { id, title, author, account }) {
  const words = (title.match(/[\p{L}\p{N}]+/gu) || author.match(/[\p{L}\p{N}]+/gu) || []).slice(0, 8).join(' ');
  const answer = await store.findMailFor({ words, account }).catch((err) => store.showMailMessage(err.message));
  if (!answer?.items) return;
  store.setSection('mail');
  if (!listQuery({ ...store.getState(), query: words })?.includes(encodeURIComponent(account))) store.setMailAccount(account);
  store.showFilter(true);
  store.setQuery(words);
  const key = listQuery(store.getState());
  if (key) store.setMailList(key, { ...answer, isLoading: false, isAnswered: true });
  store.selectItem(id, { openMobile: true });
  focusReader();
}
