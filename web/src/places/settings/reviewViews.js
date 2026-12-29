import { escapeHtml } from '../../shared/html.js';

export function renderCustomizationReview(state, review) {
  const isLive = Boolean(state.isLiveMode);
  const isProposal = Boolean(review.fromProposal);
  return `
    <section class="customization-review ${isProposal ? 'is-proposal-review' : ''}" aria-label="Review configuration changes">
      <div class="customization-review-head">
        <div class="customization-review-title">
          <strong>${escapeHtml(review.config.title || 'Validated configuration')}</strong>
          ${review.fileName && !isProposal ? `<span class="customization-review-file muted-small mono">${escapeHtml(review.fileName)}</span>` : ''}
        </div>
        <div class="customization-field-tools">
          ${isProposal ? '<span class="mini-badge tone-voice">Local proposal</span>' : ''}

        </div>
      </div>
      ${
        review.config.summary
          ? `<p class="customization-review-summary">${escapeHtml(review.config.summary)}</p>`
          : ''
      }
      ${
        review.diff.hasChanges
          ? `<ul class="customization-diff-list">
               ${review.diff.changes
                 .map(
                   (change) => `
                 <li>
                   <span class="diff-field">${escapeHtml(change.label)}</span>
                   <span class="diff-detail">${escapeHtml(change.detail)}</span>
                 </li>
               `,
                 )
                 .join('')}
             </ul>`
          : `<p class="muted-small customization-review-summary">${
              isLive
                ? 'Matches your current live layout — no changes needed.'
                : 'Matches your current demo layout — no changes needed.'
            }</p>`
      }
      ${
        review.diff.notes.length > 0
          ? `<div class="customization-notes">
               ${review.diff.notes.map((note) => `<p>${escapeHtml(note)}</p>`).join('')}
             </div>`
          : ''
      }
      <div class="customization-review-actions">
        <button id="customization-cancel-btn" type="button" class="pill-btn" data-action="clear-customization-review">Cancel</button>
        <button
          id="customization-apply-btn"
          type="button"
          class="primary-pill"
          data-action="apply-customization"
          ${review.diff.hasChanges ? '' : 'disabled'}
        >Apply changes</button>
      </div>
    </section>
  `;
}

export function renderCustomizationAdvanced(state, { isLive, isStagedProposal, advancedOpen }) {
  return `
    <details id="customization-advanced" class="customization-advanced" ${advancedOpen ? 'open' : ''}>
      <summary id="customization-advanced-summary" class="customization-advanced-summary" data-action="toggle-customization-advanced">
        <span class="customization-advanced-title">
          <span class="customization-advanced-chevron" aria-hidden="true">▸</span>
          <span>Advanced</span>
        </span>

      </summary>
      <div class="customization-advanced-body">
        <form id="customization-form" class="customization-form ${isLive ? 'is-live-proposal-form' : ''}">
          <div class="customization-field-head">
            <label class="field-label" for="customization-json-input">${isLive ? 'Optional: agent JSON proposal' : 'Layout JSON'}</label>
            <div class="customization-field-tools">
              <button type="button" class="text-btn compact-text-btn" data-action="trigger-config-file">Open file…</button>
              <button type="button" class="text-btn compact-text-btn" data-action="load-config-example">Load example</button>
            </div>
          </div>
          <textarea
            id="customization-json-input"
            name="configJson"
            class="customization-textarea mono"
            rows="${isLive ? '4' : '5'}"
            spellcheck="false"
            placeholder='${
              isLive
                ? '{"format":"counterphase-web-config-1","version":1,"sections":["reading","today","mail"],"theme":"mocha","interests":["design"]}'
                : '{"format":"counterphase-web-config-1","version":1,"sections":["today","reading","saved"],"theme":"mocha","interests":["design"]}'
            }'
          >${escapeHtml(state.customizationDraftText || '')}</textarea>
          <div class="customization-form-foot">
            <span class="muted-small">${
              isLive
                ? 'Session only · Read-only items · Never saved or sent to an agent'
                : 'Demo only · Validated locally before applying'
            }</span>
            <button type="submit" class="pill-btn">Review changes</button>
          </div>
        </form>
        ${
          state.customizationError
            ? `<div class="customization-error" role="alert">
                 <strong>Could not validate config:</strong> ${escapeHtml(state.customizationError)}
               </div>`
            : ''
        }
      </div>
    </details>
  `;
}
