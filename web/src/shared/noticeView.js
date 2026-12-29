import { escapeHtml } from './html.js';
import { iconSvg } from './icons.js';
import { renderSaid } from './moreLess/views.js';
import { shortcutLabelOf } from './shortcuts.js';

export function renderToast(toast, state) {
  if (toast.said) return renderSaid(toast, state);
  const undoKey = shortcutLabelOf(state?.shortcuts, 'undo');
  const undoButton =
    toast.undoAction === 'undo-customization'
      ? '<button type="button" class="toast-undo" data-action="undo-customization">Undo</button>'
      : toast.undoAction === 'undo-interests'
        ? '<button type="button" class="toast-undo" data-action="undo-interests">Undo</button>'
        : toast.undoAction === 'undo-shortcuts'
          ? '<button type="button" class="toast-undo" data-action="undo-shortcuts">Undo</button>'
          : toast.canUndo
          ? `<button type="button" class="toast-undo" data-action="undo">Undo <kbd>${escapeHtml(undoKey)}</kbd></button>`
          : '';

  return `
    <div class="toast" role="status" aria-live="polite">
      ${toast.icon ? iconSvg(toast.icon, 16) : ''}<span>${escapeHtml(toast.message)}${toast.note ? `<small>${escapeHtml(toast.note)}</small>` : ''}</span>
      <div class="toast-actions">
        ${toast.offer ? `<button type="button" data-action="${toast.offer.action}" data-id="${escapeHtml(toast.offer.id)}">${escapeHtml(toast.offer.label)}</button>` : ''}
        ${undoButton}
        <button type="button" class="toast-close" data-action="dismiss-toast" aria-label="Dismiss notification">×</button>
      </div>
    </div>
  `;
}
