import { withMic } from '../../shared/dictation/mic.js';
import { isFeedItem } from '../feed/edition.js';
import { hostOfLink } from '../../shared/moreLess/muteScope.js';
import { openMenu } from '../../shared/menu.js';

export function openMuteWord(store, anchor) {
  if (document.querySelector('.mute-word-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog mute-word-dialog';
  dialog.setAttribute('aria-labelledby', 'mute-word-heading');
  dialog.innerHTML = `
    <form class="ai-dialog-inner">
      <h2 id="mute-word-heading">Mute in Feed titles</h2>
      <div class="ai-section"><label for="mute-word">Word or phrase</label>
        ${withMic(`<input type="text" id="mute-word" name="word" maxlength="80" required autofocus>`, { ai: false })}
      </div>
      <div class="mail-later-date-buttons">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button type="submit" class="btn is-first">Mute</button>
      </div>
    </form>`;
  const input = dialog.querySelector('input');
  input.addEventListener('input', () => input.setCustomValidity(''));
  dialog.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!/[\p{L}\p{N}]/u.test(input.value)) {
      input.setCustomValidity('Enter a word or phrase.');
      input.reportValidity();
      return;
    }
    dialog.close();
    void store.muteContent({ kind: 'word', words: input.value });
  });
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  });
  dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
  document.body.append(dialog);
  dialog.showModal();
}

export function muteEntry({ store, state, item, anchor }) {
  if (state.isReadOnly || !state.rules || !state.items.some(({ id }) => id === item.id)) return false;
  const feed = isFeedItem(item);
  const canBlock = item.kind === 'mail' && item.mail?.box === 'inbox' && !item.mail.isSelf;
  if (!feed && !canBlock) return false;
  const mute = (kind, label, note) => ({ label, note, act: () => void store.muteContent({ id: item.id, kind }) });
  const choices = feed ? [
    item.sourceLabel && mute('feed', 'Mute this feed'),
    item.author && mute('creator', 'Mute this creator'),
    hostOfLink(item.sourceUrl) && mute('domain', 'Mute this domain'),
    { label: 'Mute a word or phrase…', act: () => openMuteWord(store, anchor) },
  ] : [
    mute('sender', 'Block this sender', 'Order and delivery mail stays in view.'),
    mute('promotions', 'Hide promotions and newsletters', 'You’ll find them under Hidden by rules. Order and delivery mail stays in view.'),
  ];
  const label = feed ? 'Mute…' : 'Sender controls…';
  return { label, icon: 'eye', submenu: choices.filter(Boolean), submenuLabel: label.replace(/…$/, '') };
}
