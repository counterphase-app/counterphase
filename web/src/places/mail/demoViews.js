import { escapeHtml, renderParagraphs } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';

export function renderMailDetail(state, item) {
  return `
    <section class="detail-body">
      ${
        item.attachmentName
          ? `<div class="attachment-pill">
               ${iconSvg('paperclip', 14)}
               <span>${escapeHtml(item.attachmentName)}</span>
             </div>`
          : ''
      }
      <div class="prose">
        ${renderParagraphs(item.body)}
      </div>
      <div class="demo-notice">
        ${
          state.isLiveMode
            ? 'Live snapshot from Counterphase on your Mac · Read-only in memory (never saved to browser storage).'
            : state.isSnapshotMode
              ? 'Imported local snapshot · Kept in memory only (not saved to browser storage). Sending and live mail sync are not connected.'
              : 'Demo message · Sending is unavailable.'
        }
      </div>
    </section>
  `;
}
