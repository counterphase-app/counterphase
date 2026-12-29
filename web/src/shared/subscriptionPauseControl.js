import { SUBSCRIPTION_PAUSE_OPTIONS, subscriptionPausePercentOf } from './subscriptionUsage.js';

export function renderSubscriptionPauseControl({ id, percent, setup = false }) {
  const selected = subscriptionPausePercentOf(percent);
  return `
    <div${setup ? ' class="start-sorting"' : ''}>
      <div${setup ? '' : ' class="ai-row"'}>
        <label for="${id}">Pause automatic tasks at
          <select id="${id}" aria-describedby="${id}-help"${setup ? ` data-action="${id}"` : ''}>
            ${SUBSCRIPTION_PAUSE_OPTIONS.map((value) => `<option value="${value}"${value === selected ? ' selected' : ''}>${value}%</option>`).join('')}
          </select>
        </label>
      </div>
      <p class="${setup ? 'start-dim' : 'ai-dim'}" id="${id}-help">Keep part of your allowance for your own questions. Counterphase pauses automatic tasks when your provider reports this level of usage.</p>
    </div>`;
}
