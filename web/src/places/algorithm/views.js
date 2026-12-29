import { withMic } from '../../shared/dictation/mic.js';
import { escapeHtml } from '../../shared/html.js';
import { MAX_INTERESTS } from '../../state/interests.js';

export function renderInterestsControl(state) {
  const interests = state.interests || [];
  const hasInterests = interests.length > 0;
  const atLimit = interests.length >= MAX_INTERESTS;
  const isSessionOnly = Boolean(state.isSnapshotMode || state.isLiveMode);
  const suggestions = state.suggestedInterests || [];

  let summaryText = '';
  if (hasInterests) {
    const total = state.todayInterestMatchCount || 0;
    const surfaced = state.todaySurfacedCount || 0;
    if (state.page) {
      const { pinned, top, more } = state.page.groups;
      const onPage = [...pinned, ...top, ...more].filter((item) => state.interestMatchesById.has(item.id)).length;
      summaryText = total ? `${onPage} of ${total} matching ${total === 1 ? 'item' : 'items'} on this page.` : 'No active items match these topics yet.';
    } else if (surfaced > 0) {
      summaryText =
        total > surfaced
          ? `${total} active matches in the Brief · ${surfaced} surfaced below Matters now.`
          : `Surfacing ${surfaced} matching ${surfaced === 1 ? 'item' : 'items'} below Matters now.`;
    } else if (total > 0) {
      summaryText = `${total} matching ${total === 1 ? 'item is' : 'items are'} already in Pinned or Matters now.`;
    } else {
      summaryText = 'No active items match these topics yet — Pinned and Matters now stay visible.';
    }
  } else {
    summaryText = `Choose up to ${MAX_INTERESTS} topics to see more of them in the Brief.`;
  }

  return `
    <section class="interests-panel ${hasInterests ? 'has-interests' : ''}" aria-label="Your content. Your algorithm.">
      <div class="interests-head">
        <div class="interests-title-wrap">
          <span class="interests-scope ${isSessionOnly ? 'is-session' : ''}">
            ${isSessionOnly ? 'Session only' : 'Saved locally'}
          </span>
        </div>
        <div class="interests-head-actions">
          ${
            state.canUndoInterests
              ? `<button type="button" class="text-btn compact-text-btn" data-action="undo-interests" aria-label="Undo last interest change">Undo</button>`
              : ''
          }
          ${
            hasInterests
              ? `<button type="button" class="text-btn compact-text-btn" data-action="reset-interests" aria-label="Reset all topic interests">Reset</button>`
              : ''
          }
          <button
            type="button"
            class="pill-btn compact interests-toggle-btn"
            data-action="toggle-interests-editor"
            aria-expanded="${state.interestsEditorOpen ? 'true' : 'false'}"
            aria-controls="interests-editor"
          >
            ${state.interestsEditorOpen ? 'Done' : hasInterests ? 'Add topic' : 'Set topics'}
          </button>
        </div>
      </div>

      ${
        hasInterests
          ? `<div class="interests-chips" role="list" aria-label="Active topic interests">
              ${interests
                .map(
                  (topic) => `
                <span class="interest-chip" role="listitem">
                  <span>${escapeHtml(topic)}</span>
                  <button
                    type="button"
                    class="interest-chip-remove"
                    data-action="remove-interest"
                    data-interest="${escapeHtml(topic)}"
                    aria-label="Remove interest ${escapeHtml(topic)}"
                    title="Remove ${escapeHtml(topic)}"
                  >×</button>
                </span>
              `,
                )
                .join('')}
            </div>`
          : ''
      }

      <p class="interests-summary" role="status" aria-live="polite">${escapeHtml(summaryText)}</p>

      ${
        state.interestsEditorOpen
          ? `<div id="interests-editor" class="interests-editor">
              <form id="interest-form" class="interests-form">
                <label class="sr-only" for="interest-input">Add a topic interest</label>
                ${withMic(`<input
                  id="interest-input"
                  name="topic"
                  type="text"
                  maxlength="40"
                  autocomplete="off"
                  placeholder="${atLimit ? 'Remove a topic to add another' : 'Add a topic (e.g. design, coffee, harbour)…'}"
                  ${atLimit ? 'disabled' : ''}
                />`)}
                <span class="interests-count mono" aria-label="${interests.length} of ${MAX_INTERESTS} topics used">${interests.length}/${MAX_INTERESTS}</span>
                <button type="submit" class="primary-pill compact-pill" ${atLimit ? 'disabled' : ''}>Add</button>
              </form>
              ${
                state.interestNotice
                  ? `<p class="interests-notice" role="status">${escapeHtml(state.interestNotice)}</p>`
                  : ''
              }
              ${
                !atLimit && suggestions.length > 0
                  ? `<div class="interests-suggestions" aria-label="Suggested topics">
                      <span class="interests-sugg-label">Try:</span>
                      ${suggestions
                        .map(
                          (sugg) => `
                        <button
                          type="button"
                          class="sugg-chip"
                          data-action="add-suggested-interest"
                          data-interest="${escapeHtml(sugg)}"
                        >+ ${escapeHtml(sugg)}</button>
                      `,
                        )
                        .join('')}
                    </div>`
                  : ''
              }
            </div>`
          : ''
      }
    </section>
  `;
}

export function renderLess(topics) {
  if (!topics.length) return '';
  return `
    <div class="layout-meta-line less-line">
      <strong id="less-label">Less about</strong>
      <div class="chip-row" role="group" aria-labelledby="less-label">
        ${topics
          .map((topic) => `<button type="button" class="pill-btn compact" id="less-${escapeHtml(encodeURIComponent(topic))}" data-action="remove-less" data-topic="${escapeHtml(topic)}" aria-label="No longer less about ${escapeHtml(topic)}">${escapeHtml(topic)} <span aria-hidden="true">×</span></button>`)
          .join('')}
      </div>
    </div>`;
}
