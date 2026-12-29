import { money, renderUsage } from '../../panel/aiUsage.js';
import { escapeHtml } from '../../shared/html.js';

const count = (value) => (value || 0).toLocaleString('en-GB');
const date = (day) => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', timeZone: 'UTC',
}).format(new Date(day));

const figures = ({ inputTokens, outputTokens, totalTokens, unreported, cost, calls }) => {
  const unsplit = (totalTokens || 0) - (inputTokens || 0) - (outputTokens || 0);
  return `<td>${count(calls)}</td><td>${count(inputTokens)}</td><td>${count(outputTokens)}</td><td>${count(unsplit)}</td><td>${count(unreported)}</td><td>${cost > 0 ? money(cost) : calls ? '—' : ''}</td>`;
};

function table(heading, rows) {
  return `<div class="usage-table" tabindex="0" role="region" aria-label="${heading} usage"><table><caption>${heading}</caption><thead><tr><th scope="col">${heading}</th><th scope="col">Requests</th><th scope="col">Read</th><th scope="col">Written</th><th scope="col">Tokens not split</th><th scope="col">Requests with no token count</th><th scope="col">Estimated API cost</th></tr></thead>
    <tbody>${rows.map(([label, row]) => `<tr><th scope="row">${escapeHtml(label)}</th>${figures(row)}</tr>`).join('')}</tbody></table></div>`;
}

/** Jobs keep their own names, except those a tester reads off: a fresh edition is counted apart from the scheduled ones. */
const JOB_NAMES = { brief: 'Brief edition', briefOnReturn: 'Brief edition, on return', briefRefresh: 'Brief edition, refreshed', briefLonger: 'Brief edition, longer', itemSummary: 'Summary', itemLonger: 'Longer summary', sourceWeek: 'Catch up', itemNote: 'Detailed note', replySuggestions: 'Reply suggestions', replyDraft: 'Reply draft' };

function jobsOf(days) {
  const jobs = new Map();
  for (const { byJob } of days) {
    for (const [job, row] of Object.entries(byJob || {})) {
      const sum = jobs.get(job) || {};
      for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'unreported', 'cost', 'calls']) {
        sum[key] = (sum[key] || 0) + (row[key] || 0);
      }
      jobs.set(job, sum);
    }
  }
  return [...jobs].map(([job, row]) => [JOB_NAMES[job] || job, row]).sort(([a], [b]) => a.localeCompare(b));
}

function chart(days) {
  const daysInOrder = [...days].reverse();
  const max = Math.max(1, ...days.map(({ inputTokens, outputTokens }) => inputTokens + outputTokens));
  const read = days.reduce((total, one) => total + one.inputTokens, 0);
  const written = days.reduce((total, one) => total + one.outputTokens, 0);
  const cost = days.reduce((total, one) => total + one.cost, 0);
  const equivalents = days.map(({ subscriptionEquivalent }) => subscriptionEquivalent).filter(Number.isFinite);
  return `<dl class="usage-figures"><div><dt>Tokens read</dt><dd>${count(read)}</dd></div>
    <div><dt>Tokens written</dt><dd>${count(written)}</dd></div>
    <div><dt>Estimated API cost</dt><dd>${cost > 0 ? money(cost) : '—'}</dd></div>
    ${equivalents.length ? `<div><dt>Subscription API equivalent</dt><dd>${money(equivalents.reduce((sum, amount) => sum + amount, 0))}</dd></div>` : ''}</dl>
    ${equivalents.length ? '<p class="setting-note">Comparison only. Uses standard short-context API rates for subscription requests with reported models and token counts. Rates checked 19 December 2026.</p>' : ''}
    <p class="usage-legend"><span>Read</span><span>Written</span></p><div class="usage-chart" aria-label="Tokens by date">
    ${daysInOrder.map(({ day, inputTokens, outputTokens }) => {
      const label = `${date(day)}, ${count(inputTokens)} read, ${count(outputTokens)} written`;
      return `<div class="usage-column" tabindex="0" role="img" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
        <span class="usage-write" style="--share:${100 * outputTokens / max}%"></span>
        <span class="usage-read" style="--share:${100 * inputTokens / max}%"></span>
        <span class="usage-point" aria-hidden="true">${escapeHtml(label)}</span>
      </div>`;
    }).join('')}</div>
    <div class="usage-axis"><span>${date(daysInOrder[0].day)}</span><span>${days.length > 1 ? date(days[0].day) : ''}</span></div>`;
}

export function renderSpending(usage) {
  const history = usage.history || [];
  const month = history[0]?.day.slice(0, 7);
  const periods = [['Day', history.slice(0, 1)], ['Week', history.slice(0, 7)], ['Month', history.filter(({ day }) => day.startsWith(month))]];
  return `${history.length ? `<div class="usage-periods">
    <div class="usage-picker" role="group" aria-label="Period">
      ${periods.map(([label], index) => `<label><input type="radio" name="usage-period" value="${index}" ${index === 1 ? 'checked' : ''}><span>${label}</span></label>`).join('')}
    </div>
    ${periods.map(([label, days], index) => {
      const jobs = jobsOf(days);
      return `<section class="usage-period usage-period-${index}" aria-label="${label}">
        ${chart(days)}
        <details><summary>Show as a table</summary>${table('Date', [...days].reverse().map(({ day, ...row }) => [date(day), row]))}</details>
        ${jobs.length ? table('Job', jobs) : '<p class="setting-note">No model requests by job in this period.</p>'}
      </section>`;
    }).join('')}
  </div>` : ''}
  ${renderUsage(usage)}`;
}

export function renderSpendingLimit({ server, settings }) {
  const monthly = settings.limitPending ? settings.requestedLimit : (settings.confirmedLimit ?? server.ai.usage?.budget?.monthly ?? 0);
  return `<form class="setting-buttons" data-form="usage-limit">
    <label>US dollars <input type="number" name="monthly" data-action="usage-monthly-change" value="${monthly || ''}" placeholder="No limit" min="0" max="10000" step="0.01" ${settings.limitPending ? 'disabled' : ''}></label>
    <button class="btn" type="submit" ${settings.limitPending ? 'disabled' : ''}>Save limit</button>
    <span role="status">${escapeHtml(settings.limitFeedback || '')}</span>
  </form>`;
}
