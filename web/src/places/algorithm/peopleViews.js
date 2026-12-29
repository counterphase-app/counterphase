import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { pauseTime } from './suggestions.js';
import { initialsOf } from '../../shared/initials.js';

const KIND_LABELS = { email: 'Email', social: 'Social', byline: 'Byline' };

function kindLabel(identity) {
  if (identity.kind === 'social' && identity.service) {
    return identity.service.charAt(0).toUpperCase() + identity.service.slice(1);
  }
  return KIND_LABELS[identity.kind] || 'Identity';
}

function renderBadges(choices, favourite) {
  const badges = [];
  if (favourite) badges.push('<span class="alg-people-badge is-important">Favourite</span>');
  if (choices.family) badges.push('<span class="alg-people-badge is-family">Family</span>');
  if (choices.important) badges.push('<span class="alg-people-badge is-important">Important</span>');
  if (choices.notImportant) badges.push('<span class="alg-people-badge is-muted">Not important</span>');
  if (choices.notFamily) badges.push('<span class="alg-people-badge is-muted">Not family</span>');
  return badges.length ? `<span class="alg-people-badges">${badges.join('')}</span>` : '';
}

function placeSummary(label, score) {
  if (!score) return `${label}: No activity yet`;
  if (score.score <= 0 && score.items === 0) return `${label}: No activity yet`;
  const parts = [];
  if (score.score > 0) parts.push(`${Math.round(score.score)} pts`);
  if (score.items > 0) parts.push(`${score.items} ${score.items === 1 ? 'item' : 'items'} across ${score.days} ${score.days === 1 ? 'day' : 'days'}`);
  if (score.starting > 0) parts.push(`starts at +${Math.round(score.starting)}`);
  return `${label}: ${parts.join(' · ') || '0 pts'}`;
}

export function renderPeople({ people }) {
  const { data, problem, open, isBusy } = people || { data: null, problem: '', open: null, isBusy: false };
  if (!data) {
    return `
      <div class="alg-people" data-closed>
        ${problem
          ? `<p class="alg-people-problem" role="alert">${escapeHtml(problem)}</p><div class="setting-buttons"><button type="button" class="btn" id="people-load" data-action="people-load">Try again</button></div>`
          : '<p class="setting-note" role="status">Loading…</p>'}
      </div>`;
  }

  const { mode, pauseUntil, agentAccess, people: list, suggestions } = data;
  const modeBanner = mode === 'off'
    ? '<p class="alg-people-status is-off" role="status">People learning is off. Nothing new is recorded, and past learning isn’t used to rank items. Your own rules and choices still apply.</p>'
    : mode === 'paused'
      ? `<p class="alg-people-status is-paused" role="status">People learning is paused${pauseUntil ? ` until ${escapeHtml(pauseTime(pauseUntil))}` : ''}. Nothing new is recorded; what Counterphase has learnt stays.</p>`
      : '';

  return `
    <div class="alg-people" data-closed>
      ${problem ? `<p class="alg-people-problem" role="alert">${escapeHtml(problem)}</p>` : ''}
      ${modeBanner}
      <p class="setting-note">Private items and accounts you keep private are never included.</p>

      ${suggestions.length ? renderSuggestions(suggestions, isBusy) : ''}

      ${list.length
        ? `<h4 id="people-h-list">People (${list.length})</h4>
           <ul class="alg-people-list" aria-labelledby="people-h-list">
             ${list.map((person) => renderPerson(person, { isOpen: open === person.id, isBusy })).join('')}
           </ul>`
        : '<p class="alg-people-none">No people here yet. Counterphase learns from direct replies, contacts, follows and posts you read — never from private items or accounts you keep private.</p>'}

      <div class="alg-people-controls" aria-label="People learning controls">
        <div class="alg-people-mode-buttons">
          ${mode === 'paused'
            ? `<button type="button" class="btn" id="people-resume" data-action="people-resume" ${isBusy ? 'disabled' : ''}>Resume</button>`
            : `<button type="button" class="btn" id="people-pause" data-action="people-pause" ${isBusy ? 'disabled' : ''}>Pause</button>`}
          ${mode === 'off'
            ? `<button type="button" class="btn" id="people-on" data-action="people-on" ${isBusy ? 'disabled' : ''}>Turn on</button>`
            : `<button type="button" class="btn" id="people-off" data-action="people-off" ${isBusy ? 'disabled' : ''}>Turn off</button>`}
          <button type="button" class="btn" id="people-reset" data-action="people-reset" ${isBusy ? 'disabled' : ''}>Reset</button>
        </div>
        <label class="alg-people-access">
          <span>Agents’ access</span>
          <select id="people-agent-access" data-action="people-agent-access" ${isBusy ? 'disabled' : ''}>
            <option value="none" ${agentAccess !== 'summary' ? 'selected' : ''}>None (default)</option>
            <option value="summary" ${agentAccess === 'summary' ? 'selected' : ''}>Names and choices only</option>
          </select>
        </label>
      </div>
    </div>`;
}

function renderSuggestions(suggestions, isBusy) {
  return `
    <div class="alg-people-suggestions" data-closed>
      <h4 id="people-h-suggestions">Suggested joins</h4>
      <ul class="alg-people-list" aria-labelledby="people-h-suggestions">
        ${suggestions.map((sug) => {
          const sameName = sug.first.name.trim().toLowerCase() === sug.second.name.trim().toLowerCase();
          const title = sameName ? escapeHtml(sug.first.name) : `${escapeHtml(sug.first.name)} &amp; ${escapeHtml(sug.second.name)}`;
          return `
          <li class="alg-people-suggestion" data-key="sug-${escapeHtml(sug.id)}">
            <div class="alg-people-suggestion-text">
              <b>${title}</b>
              <em>${escapeHtml(sug.first.display)} · ${escapeHtml(sug.second.display)}</em>
              <span class="setting-note">${escapeHtml(sug.reason)}. Joined only if you say yes.</span>
            </div>
            <div class="alg-people-suggestion-actions">
              <button type="button" class="btn" id="people-join-${escapeHtml(sug.id)}" data-action="people-accept-join" data-id="${escapeHtml(sug.id)}" ${isBusy ? 'disabled' : ''}>Join</button>
              <button type="button" class="btn" id="people-dismiss-${escapeHtml(sug.id)}" data-action="people-dismiss-join" data-id="${escapeHtml(sug.id)}" ${isBusy ? 'disabled' : ''}>Dismiss</button>
            </div>
          </li>`;
        }).join('')}
      </ul>
    </div>`;
}

function renderPerson(person, { isOpen, isBusy }) {
  const { id, name, choices, scores, why, identities } = person;
  const safeId = escapeHtml(id);
  const canSplit = identities.length > 1;
  const meta = identities.length === 1 ? identities[0].display : `${identities.length} identities`;

  return `
    <li data-key="person-${safeId}" class="${isOpen ? 'is-open' : ''}">
      <button type="button" class="alg-people-line" id="person-${safeId}" data-action="people-open" data-id="${safeId}" aria-expanded="${isOpen}" ${isOpen ? `aria-controls="person-about-${safeId}"` : ''}>
        <span class="alg-people-avatar ${choices.important || choices.family ? 'is-up' : ''}" aria-hidden="true">${escapeHtml(initialsOf(name) || '?')}</span>
        <span>
          <span class="alg-people-head-row"><b>${escapeHtml(name)}</b>${renderBadges(choices, identities.some(({ favourite }) => favourite))}<i>${escapeHtml(meta)}</i></span>
          <em>${escapeHtml(why)}</em>
        </span>
        <span class="alg-people-chevron">${iconSvg('down', 15)}</span>
      </button>
      ${isOpen ? `
        <div class="alg-people-about" id="person-about-${safeId}">
          <div class="alg-people-places">
            <span>${escapeHtml(placeSummary('Mail', scores.mail))}</span>
            <span>${escapeHtml(placeSummary('Feed', scores.feed))}</span>
          </div>
          <ul class="alg-people-identities" aria-label="Linked identities for ${escapeHtml(name)}">
            ${identities.map((ident) => `
              <li>
                <span class="alg-people-id-kind">${escapeHtml(kindLabel(ident))}</span>
                <span class="alg-people-id-value">${escapeHtml(ident.display)}</span>
                <button type="button" class="btn compact" data-action="people-favourite" data-identity="${escapeHtml(ident.key)}" aria-label="${escapeHtml(`Favourite: ${ident.display}`)}" aria-pressed="${Boolean(ident.favourite)}" ${isBusy ? 'disabled' : ''}>${iconSvg(ident.favourite ? 'starFill' : 'star', 13)}Favourite</button>
                ${canSplit ? `<button type="button" class="btn compact" data-action="people-split" data-id="${safeId}" data-identity="${escapeHtml(ident.key)}" aria-label="${escapeHtml(`Split ${ident.display} from ${name}`)}" ${isBusy ? 'disabled' : ''}>Split</button>` : ''}
              </li>`).join('')}
          </ul>
          <div class="alg-people-tools" role="group" aria-label="Controls for ${escapeHtml(name)}">
            <button type="button" class="btn ${choices.important ? 'is-active' : ''}" data-action="people-important" data-id="${safeId}" aria-pressed="${choices.important}" aria-label="${escapeHtml(`Important: ${name}`)}" ${isBusy ? 'disabled' : ''}>Important</button>
            <button type="button" class="btn ${choices.notImportant ? 'is-active' : ''}" data-action="people-not-important" data-id="${safeId}" aria-pressed="${choices.notImportant}" aria-label="${escapeHtml(`Not important: ${name}`)}" ${isBusy ? 'disabled' : ''}>Not important</button>
            <button type="button" class="btn ${choices.family ? 'is-active' : ''}" data-action="people-family" data-id="${safeId}" aria-pressed="${choices.family}" aria-label="${escapeHtml(`Family: ${name}`)}" ${isBusy ? 'disabled' : ''}>Family</button>
            <button type="button" class="btn ${choices.notFamily ? 'is-active' : ''}" data-action="people-not-family" data-id="${safeId}" aria-pressed="${choices.notFamily}" aria-label="${escapeHtml(`Not family: ${name}`)}" ${isBusy ? 'disabled' : ''}>Not family</button>
            <button type="button" class="btn" data-action="people-forget" data-id="${safeId}" aria-label="${escapeHtml(`Forget: ${name}`)}" ${isBusy ? 'disabled' : ''}>Forget</button>
          </div>
          <p class="setting-note">Choices stay until you change them. Splitting restores each identity’s own history.</p>
        </div>` : ''}
    </li>`;
}
