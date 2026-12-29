import { escapeHtml } from '../shared/html.js';

const NOUNS = { mail: 'mail', reading: 'article', podcast: 'episode', video: 'video', social: 'post' };

/** Why there is no summary, or no longer one, in the same words in the reader and in the side panel. '' for a state with words of its own. */
export function summaryProblem(item, wait) {
  if (wait?.state === 'failed') {
    const what = wait.detail ? 'longer summary' : 'summary';
    return wait.reason === 'rejected'
      ? `The AI’s ${what} did not match this ${NOUNS[item.kind] || 'item'} closely enough, so it is not shown.`
      : `A ${what} could not be written.`;
  }
  return wait?.state === 'none' && wait.detail && wait.reason === 'nothing_more' ? 'The AI found nothing to add to this summary.' : '';
}

/** The same in a few words, for the one line of a minimised summary. */
export function summaryStateWords(wait) {
  return {
    waiting: 'Writing…', working: 'Writing…', paused: 'Paused', off: 'Needs an AI',
    none: 'Too short to summarise', failed: wait?.reason === 'rejected' ? 'Not shown' : 'Not written',
  }[wait?.state] || '';
}

/** Asks once more for the summary that failed, at the same length. */
export const summaryRetry = (item, cls) =>
  `<button type="button" class="${cls}" data-action="summary-retry" data-id="${escapeHtml(item.id)}">Try again</button>`;
