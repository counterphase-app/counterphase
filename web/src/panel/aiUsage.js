/** What is left of each AI and what Counterphase used, for the side panel, Settings and its dialog. An unknown figure is said to be unknown. */
import { formatCallsSavedToday, LOCAL_SORT_SAVED_LABEL } from '../shared/agentFirst.js';
import { escapeHtml } from '../shared/html.js';

const WINDOWS = { session: 'This session', week: 'This week' };
export const USE_NAMES = Object.freeze({ sorting: 'Sorting and summaries', brief: 'Brief', ask: 'Ask', search: 'Search', writing: 'Writing', speech: 'Transcripts and speech' });

const dayOf = (time) => new Date(time).toDateString();
const DAY_MS = 86_400_000;
/** Today only the hour, this week with its day, later the date. */
export function whenText(time, now = Date.now()) {
  const clock = new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (dayOf(time) === dayOf(now)) return clock;
  return time - now < 6 * DAY_MS ? `${new Date(time).toLocaleDateString('en-GB', { weekday: 'short' })} ${clock}` : new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
}

export const money = (amount) => (amount > 0 && amount < 0.01 ? 'less than $0.01' : `$${amount.toFixed(2)}`);
const count = (calls) => `${calls.toLocaleString('en-GB')} ${calls === 1 ? 'request' : 'requests'}`;

/** Compact token count (e.g. 420, 1.2k, 18.4M); exact full counts go in the hover title. */
export function compactTokens(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  if (n < 1_000) return String(n);
  if (n < 1_000_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n >= 100_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
}

export function formatSinceDay(dayIso, now = Date.now()) {
  if (!dayIso || !/^\d{4}-\d{2}-\d{2}$/.test(dayIso)) return '';
  const dt = new Date(`${dayIso}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dayIso;
  const sameYear = dt.getUTCFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(dt);
}

function periodText(label, row) {
  if (!row?.calls) return '';
  const parts = [count(row.calls)];
  if ((row.totalTokens || 0) > 0) parts.push(`${compactTokens(row.totalTokens)} tokens`);
  return `${label}: ${parts.join(' · ')}${(row.unreported || 0) > 0 ? ' (some not counted)' : ''}`;
}

function periodTitle(label, row) {
  if (!row?.calls) return '';
  const bits = [count(row.calls)];
  if ((row.totalTokens || 0) > 0) {
    const split = (row.inputTokens || 0) + (row.outputTokens || 0) > 0
      ? ` (${(row.inputTokens || 0).toLocaleString('en-GB')} in, ${(row.outputTokens || 0).toLocaleString('en-GB')} out)`
      : '';
    bits.push(`${row.totalTokens.toLocaleString('en-GB')} tokens${split}`);
  }
  if ((row.unreported || 0) > 0) bits.push(`${count(row.unreported)} without counts`);
  return `${label}: ${bits.join(' · ')}`;
}

function sumRoleBuckets(byRole, keys) {
  const sum = { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, unreported: 0 };
  for (const key of keys) {
    const b = byRole?.[key];
    if (!b) continue;
    sum.calls += b.calls || 0;
    sum.inputTokens += b.inputTokens || 0;
    sum.outputTokens += b.outputTokens || 0;
    sum.totalTokens += b.totalTokens || 0;
    sum.unreported += b.unreported || 0;
  }
  return sum;
}

function renderRoleSplit(today, lifetime, sinceLabel) {
  const groups = [
    ['Sorting', ['sorting']],
    ['Writing', ['intelligence', 'experience']],
  ];
  const rows = groups.map(([name, keys]) => {
    const t = sumRoleBuckets(today?.byRole, keys);
    const l = sumRoleBuckets(lifetime?.byRole, keys);
    if (!t.calls && !l.calls) return '';
    const lines = [
      t.calls ? `<span title="${escapeHtml(periodTitle('Today', t))}">${escapeHtml(periodText('Today', t))}</span>` : '',
      l.calls && sinceLabel ? `<span title="${escapeHtml(periodTitle(sinceLabel, l))}">${escapeHtml(periodText(sinceLabel, l))}</span>` : '',
    ].filter(Boolean);
    return `<div class="use-bar"><span>${escapeHtml(name)}</span><b>${lines.join('<br>')}</b></div>`;
  }).filter(Boolean);
  return rows.length ? `<div class="use-ai"><h4>By role</h4>${rows.join('')}</div>` : '';
}

function renderCounterphaseTotals(today, lifetime, { isShort = false, now = Date.now() } = {}) {
  const hasToday = Boolean(today?.calls);
  const sinceDate = lifetime?.since ? formatSinceDay(lifetime.since, now) : '';
  const sinceLabel = sinceDate ? `Since ${sinceDate}` : '';
  const hasLifetime = Boolean(lifetime?.calls && sinceLabel);
  if (!hasToday && !hasLifetime) return '';
  return `<div class="use-ai use-totals">
    ${hasToday ? `<p class="use-line" title="${escapeHtml(periodTitle('Today', today))}">${escapeHtml(periodText('Today', today))}</p>` : ''}
    ${hasLifetime ? `<p class="use-line" title="${escapeHtml(periodTitle(sinceLabel, lifetime))}">${escapeHtml(periodText(sinceLabel, lifetime))}</p>` : ''}
  </div>${isShort ? '' : renderRoleSplit(today, lifetime, sinceLabel)}`;
}

function renderBar(label, text, share, note = '') {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return `<div class="use-bar ${percent <= 20 ? 'is-low' : ''}"><span>${escapeHtml(label)}</span><b>${escapeHtml(text)}</b><progress max="100" value="${percent}" aria-label="${escapeHtml(`${label}, ${text}`)}"></progress>${note ? `<em>${escapeHtml(note)}</em>` : ''}</div>`;
}

function renderLeft({ kind, windows = [], checkedAt }, dailyLimit) {
  if (kind === 'local') return Number.isFinite(dailyLimit) ? '<em>Your automatic request limit still applies.</em>' : '';
  if (!windows.length) return '';
  return windows
    .map(({ name, leftShare, left, resetsAt }) => {
      if (name === 'credit') return `<div class="use-bar"><span>Credit</span><b>${money(left)} left</b></div>`;
      return renderBar(WINDOWS[name] || name, `${Math.round(leftShare * 100)}% left`, leftShare, resetsAt ? `Resets ${whenText(resetsAt)}` : '');
    })
    .join('') + (Date.now() - checkedAt > 2 * 3_600_000 ? `<em>Checked ${escapeHtml(whenText(checkedAt))}</em>` : '');
}

const renderBudget = ({ monthly, spent, resetsAt, isNear }) =>
  `<div class="use-ai"><h4>Monthly budget</h4>${renderBar(`$${monthly} for keys`, `about ${money(Math.max(0, monthly - spent))} left`, 1 - spent / monthly, `${isNear ? 'Almost used. ' : ''}Resets ${whenText(resetsAt)}`)}</div>`;

function tokenLine(entry) {
  const { inputTokens, outputTokens, totalTokens, unreported } = entry;
  const split = Number.isFinite(inputTokens) && Number.isFinite(outputTokens);
  const unknown = totalTokens - (split ? inputTokens + outputTokens : 0);
  return [
    split && (inputTokens || outputTokens) ? `${inputTokens.toLocaleString('en-GB')} in · ${outputTokens.toLocaleString('en-GB')} out` : '',
    unknown > 0 ? `${unknown.toLocaleString('en-GB')} without a split` : '',
    unreported ? `${count(unreported)} without counts` : '',
  ].filter(Boolean).join(' · ');
}

export function renderDailyTokens(today, isShort = false) {
  if (!today?.calls) return '';
  const models = Object.entries(today.byModel || {}).filter(([, row]) => row.calls);
  const price = (row) => row.cost > 0 ? ` · about ${money(row.cost)}` : '';
  return `<div class="use-ai"><h4>Tokens today</h4>
    <b>${escapeHtml(tokenLine(today))}${price(today)}</b>
    ${isShort ? '' : models.map(([name, row]) => `<div class="use-bar"><span>${escapeHtml(name)}</span><b>${escapeHtml(tokenLine(row))}${price(row)}</b></div>`).join('')}
    ${isShort ? '' : '<em>Prices cover metered requests with known rates. Subscription fees and local running costs are excluded.</em>'}
  </div>`;
}

/** @param {{ ais: any[], today?: any, lifetime?: any, uses: any[], budget?: any, dailyLimit?: number | null, saved?: { today?: number, byJob?: Record<string, number> } }} usage @param {{ isShort?: boolean }} [options]   `isShort` leaves out what each job used */
export function renderUsage({ ais, uses, budget, saved, dailyLimit, today: report, lifetime }, { isShort = false } = {}) {
  const savedLine = formatCallsSavedToday(saved?.today || 0);
  const activeUses = (uses || []).filter(({ today, month }) => (today?.calls || 0) > 0 || (month?.calls || 0) > 0);
  return `
    <div class="use">
      ${renderCounterphaseTotals(report, lifetime, { isShort })}
      ${isShort ? '' : renderDailyTokens(report, false)}
      ${ais
        .map((ai) => `<div class="use-ai"><h4>${escapeHtml(ai.label)}</h4>${renderLeft(ai, dailyLimit)}${ai.pause ? `<p>${escapeHtml(ai.pause.message)}</p>` : ''}${
          ai.today?.calls ? `\n          <em>Counterphase: ${count(ai.today.calls)} today${ai.kind === 'key' && ai.month?.cost > 0 ? `, about ${money(ai.month.cost)} this month` : ''}</em>` : ''
        }</div>`)
        .join('')}
      ${budget ? renderBudget(budget) : ''}
      ${isShort ? '' : `<div class="use-ai"><h4>Used for</h4>${activeUses.length ? activeUses.map(({ use, today, month }) => `<div class="use-bar"><span>${USE_NAMES[use]}</span><b>${count(today.calls)} today, ${month.calls.toLocaleString('en-GB')} this month</b></div>`).join('') : '<em>No model requests recorded this month.</em>'}${savedLine ? `<div class="use-bar use-saved"><span>${escapeHtml(LOCAL_SORT_SAVED_LABEL)}</span><b>${escapeHtml(savedLine)}</b></div>` : ''}</div>`}
    </div>`;
}

/** The section of the side panel. Nothing to show without an AI. */
export function renderAiWidget({ server }) {
  const usage = server?.ai?.usage;
  if (!usage?.ais.length) return '';
  return `<div class="box is-use">${renderUsage(usage, { isShort: true })}<button type="button" class="link" data-action="open-setting" data-id="ai.usage">Show more</button></div>`;
}
