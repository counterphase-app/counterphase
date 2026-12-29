import { escapeHtml } from '../../shared/html.js';

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 10 });
const count = new Intl.NumberFormat('en-GB');

export function hasGrokUsage(status) {
  return Boolean(status?.budget && (status.enabled || status.hasKey || status.budget.runs > 0));
}

export function renderGrokUsage(status) {
  if (!hasGrokUsage(status)) return '';
  const { month, reportedUsd, reportedRuns = 0, runs = 0 } = status.budget;
  const lookup = runs === 1 ? 'lookup' : 'lookups';
  const summary = reportedRuns > 0
    ? `<strong>USD ${usd.format(reportedUsd)}</strong> reported by xAI · ${count.format(reportedRuns)} of ${count.format(runs)} ${lookup} with a recorded cost`
    : runs > 0
      ? `No xAI cost recorded for ${count.format(runs)} ${lookup}`
      : 'No lookups recorded this month';
  return `<p class="ai-dim">Counterphase’s X lookups · ${escapeHtml(month)} (UTC)</p>
    <p>${summary}</p>
    <p class="ai-dim">For your account balance, see <a href="https://console.x.ai/" target="_blank" rel="noopener noreferrer">xAI Console</a>.</p>`;
}
