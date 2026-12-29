import { escapeHtml } from '../../shared/html.js';

const LABEL_NAMES = Object.freeze({
  work: 'Work',
  family: 'Family',
  money: 'Money',
  health: 'Health',
  unknown: 'Unknown',
});
const ASSIGNABLE = ['work', 'family', 'money', 'health'];
const MATCH_NAMES = Object.freeze({ sender: 'Sender', domain: 'Domain' });

export function renderLocalLabels(state) {
  const { localLabels = {}, server } = state;
  const { data, isBusy, problem, formError } = localLabels;
  const summary = data || server?.ai?.localLabels;
  if (!summary && !data) {
    return problem
      ? `<div class="labels-section" data-closed><p class="taste-problem" role="alert">${escapeHtml(problem)}</p><div class="setting-buttons"><button type="button" class="btn" id="labels-load" data-action="load-labels">Try again</button></div></div>`
      : '<div class="labels-section" data-closed><p class="setting-note" role="status">Loading…</p></div>';
  }

  const off = Boolean(data ? data.off : summary.off);
  const learningOff = Boolean(data ? data.learningOff : server?.ai?.learningOff);
  const counts = summary?.counts || { work: 0, family: 0, money: 0, health: 0, unknown: 0 };
  const total = Number(summary?.total || 0);
  const rules = Array.isArray(data?.rules) ? data.rules : [];
  const hasLocalModel = Boolean(summary?.hasLocalModel);
  const localModelLabel = summary?.localModelLabel || '';

  const countsLine = total > 0
    ? Object.entries(LABEL_NAMES)
      .filter(([key]) => counts[key] > 0)
      .map(([key, name]) => `<span class="labels-pill"><b>${name}</b> <em>${counts[key]}</em></span>`)
      .join('')
    : '<span class="setting-note">No local labels stored yet.</span>';

  const modelNote = hasLocalModel
    ? `Your agent labels shared mail (sent to the cloud if it uses a cloud model). Private items and accounts you keep private use local rules only, and fallback without an agent uses local rules and ${escapeHtml(localModelLabel)} on this computer — never sent to the cloud.`
    : 'Your agent labels shared mail (sent to the cloud if it uses a cloud model). Private items, accounts you keep private and fallback without an agent use local rules on this computer — never sent to the cloud.';

  return `
    <div class="labels-section" data-closed>
      ${problem ? `<p class="taste-problem" role="alert">${escapeHtml(problem)}</p>` : ''}
      ${off ? '<p class="taste-paused" role="status">Local labels are off. No items are labelled, and your own label rules stay ready if you turn them back on.</p>' : ''}
      ${!off && learningOff ? '<p class="taste-paused" role="status">Learning is off. Automatic local labelling is paused; your own label rules stay.</p>' : ''}
      <div class="labels-summary">
        <div class="labels-counts" aria-label="Stored local label counts">${countsLine}</div>
        <button type="button" class="btn" id="clear-labels" data-action="clear-labels" ${isBusy ? 'disabled' : ''}>Clear labels</button>
      </div>
      <p class="setting-note">${modelNote}</p>
      <h4 id="labels-rules-heading">Your label rules</h4>
      ${rules.length
        ? `<ul class="choice-list labels-rule-list" aria-labelledby="labels-rules-heading">${rules.map((rule) => renderLabelRule(rule, isBusy)).join('')}</ul>`
        : '<p class="setting-note">No label rules yet. Add a sender address or domain below to always give matching items that label.</p>'}
      <form id="label-rule-form" class="add-form labels-rule-form" aria-label="Add a label rule">
        <select id="label-rule-match" name="matchType" aria-label="Match by" ${isBusy ? 'disabled' : ''}>
          <option value="sender">Sender</option>
          <option value="domain">Domain</option>
        </select>
        <input id="label-rule-value" class="labels-rule-input" name="value" type="text" placeholder="claire@example.com or bank.example.com" aria-label="Sender address or domain" maxlength="200" ${isBusy ? 'disabled' : ''} />
        <select id="label-rule-label" name="label" aria-label="Label" ${isBusy ? 'disabled' : ''}>
          ${ASSIGNABLE.map((key) => `<option value="${key}">${LABEL_NAMES[key]}</option>`).join('')}
        </select>
        <button type="submit" class="btn is-first" ${isBusy ? 'disabled' : ''}>Add rule</button>
      </form>
      ${formError ? `<p class="taste-problem" role="alert">${escapeHtml(formError)}</p>` : ''}
    </div>`;
}

function renderLabelRule({ id, matchType, value, label }, isBusy) {
  const matchName = MATCH_NAMES[matchType] || 'Sender';
  const labelName = LABEL_NAMES[label] || label;
  return `
    <li data-key="label-rule-${escapeHtml(id)}">
      <div class="labels-rule-meta">
        <b>${escapeHtml(value)}</b>
        <span class="setting-note">${escapeHtml(matchName)} → ${escapeHtml(labelName)}</span>
      </div>
      <button type="button" class="btn" id="remove-label-rule-${escapeHtml(id)}" data-action="remove-label-rule" data-id="${escapeHtml(id)}" aria-label="${escapeHtml(`Remove label rule for ${value}`)}" ${isBusy ? 'disabled' : ''}>Remove</button>
    </li>`;
}
