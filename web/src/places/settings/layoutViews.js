import { iconSvg } from '../../shared/icons.js';
import { renderCustomizationAdvanced, renderCustomizationReview } from './reviewViews.js';

/** Looks at a layout from an agent before it counts, in the demo and the live reader. What the person arranges themselves is in Settings. */
export function renderCustomizationModal(state) {
  const isLive = Boolean(state.isLiveMode);
  const review = state.customizationReview;
  const isStagedProposal = Boolean(review?.fromProposal);
  return `
    <div class="modal-backdrop" data-action="close-customization">
      <div class="modal-card customization-modal ${isStagedProposal ? 'is-proposal-modal' : ''}" role="dialog" aria-modal="true" aria-labelledby="customization-modal-title">
        <div class="modal-head">
          <h3 id="customization-modal-title" tabindex="-1">${iconSvg('sliders', 17)} ${isStagedProposal ? 'Review layout proposal' : 'Layout from your agent'}</h3>
          <button id="customization-close-btn" type="button" class="text-btn" data-action="close-customization">Close <kbd>Esc</kbd></button>
        </div>
        <p class="muted-small modal-note">${
          isStagedProposal ? 'Changes apply to this demo only.' : isLive ? 'Paste what your agent made. Changes stay in memory until you disconnect.' : 'Paste what your agent made, and look at it before it counts.'
        }</p>
        ${review ? renderCustomizationReview(state, review) : ''}
        ${renderCustomizationAdvanced(state, { isLive, isStagedProposal, advancedOpen: Boolean(state.customizationAdvancedOpen || state.customizationError) })}
      </div>
    </div>
  `;
}
