import { renderSubscriptionPauseControl } from '../../shared/subscriptionPauseControl.js';

export function renderStartSubscriptionPause(start, intelligence, sorting) {
  if (![intelligence, sorting, { choice: start.ai?.assistantChosen || {} }].some((option) => option?.choice.type === 'cli')) return '';
  return renderSubscriptionPauseControl({
    id: 'start-subscription-pause',
    percent: start.subscriptionPausePercent ?? start.ai.subscriptionPausePercent,
    setup: true,
  });
}
