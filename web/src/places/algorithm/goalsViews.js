import { escapeHtml } from '../../shared/html.js';
import { withMic } from '../../shared/dictation/mic.js';
import { diffLines } from '../../shared/textDiff.js';

const OVERRIDE_FILES = [
  { id: 'algorithm.jsonc', label: 'algorithm.jsonc', hint: 'Weights and learning mode' },
  { id: 'rules.jsonc', label: 'rules.jsonc', hint: 'Goals and exceptions' },
  { id: 'people.jsonc', label: 'people.jsonc', hint: 'Explicit choices by local ID' },
];

export function renderGoals(state) {
  const { goals: slice = {}, server } = state;
  const { data, preview, input = '', isBusy, problem } = slice;
  if (!data && !preview) {
    return `
      <div class="alg-goals" data-closed>
        ${problem
          ? `<p class="taste-problem" role="alert">${escapeHtml(problem)}</p><div class="setting-buttons"><button type="button" class="btn" id="goals-load" data-action="load-goals">Try again</button></div>`
          : '<p class="setting-note" role="status">Loading…</p>'}
      </div>`;
  }

  const goalsList = data?.goals || [];
  const proposals = data?.proposals || [];
  const learningOff = Boolean(data?.learningOff ?? server?.ai?.learningOff);

  return `
    <div class="alg-goals" data-closed>
      ${problem ? `<p class="taste-problem" role="alert">${escapeHtml(problem)}</p>` : ''}
      ${learningOff ? '<p class="taste-paused" role="status">Learning is off. Your approved goals and rules still apply.</p>' : ''}
      <p class="setting-note">Goals stay on this computer and rank below your own rules and More/Less.</p>

      <form id="goal-form" class="alg-goal-form" aria-label="Preview a ranking goal">
        <label class="sr-only" for="goal-input">Ranking goal</label>
        ${withMic(`<input
          id="goal-input"
          class="alg-goal-input"
          name="goal"
          type="text"
          maxlength="240"
          autocomplete="off"
          value="${escapeHtml(input)}"
          placeholder="e.g. less news, more from my friends"
          ${isBusy ? 'disabled' : ''}
        />`, { ai: false })}
        <button type="submit" class="btn ${preview ? '' : 'is-first'}" id="goal-preview-btn" data-action="propose-goal" ${isBusy ? 'disabled' : ''}>Preview goal</button>
      </form>

      ${proposals.length ? renderGoalProposals(proposals, isBusy) : ''}
      ${preview ? renderGoalPreview(preview, isBusy) : ''}

      ${goalsList.length
        ? `<h4 id="goals-h-active">Saved goals</h4>
           <ul class="choice-list alg-goals-list" aria-labelledby="goals-h-active">
             ${goalsList.map((goal) => renderSavedGoal(goal, isBusy)).join('')}
           </ul>`
        : (!preview ? '<p class="setting-note">No saved goals yet.</p>' : '')}
    </div>`;
}

function renderGoalProposals(proposals, isBusy) {
  return `
    <div class="alg-goal-proposals">
      <h4 id="goals-h-proposals">Proposed goals waiting for your yes</h4>
      <ul class="choice-list alg-goals-list" aria-labelledby="goals-h-proposals">
        ${proposals.map((prop) => {
          const from = prop.agentName ? `Proposed by ${prop.agentName}` : prop.by === 'ask' ? 'Proposed via Ask' : 'Proposed by your agent';
          return `
            <li data-key="gprop-${escapeHtml(prop.id)}">
              <div class="alg-goal-meta">
                <b>“${escapeHtml(prop.text)}”</b>
                <span class="setting-note">${escapeHtml(from)} · ${escapeHtml(prop.summary)}</span>
              </div>
              <div class="alg-goal-actions">
                <button type="button" class="btn is-first" data-action="preview-goal-proposal" data-id="${escapeHtml(prop.id)}" ${isBusy ? 'disabled' : ''}>Preview</button>
                <button type="button" class="btn" data-action="decline-goal" data-id="${escapeHtml(prop.id)}" ${isBusy ? 'disabled' : ''}>Decline</button>
              </div>
            </li>`;
        }).join('')}
      </ul>
    </div>`;
}

function renderGoalPreview(preview, isBusy) {
  const { goal, summary, qualifyingPeople = [], brief = {}, feed = {} } = preview;
  const added = brief.added || [];
  const removed = brief.removed || [];
  const moved = brief.moved || [];
  const movedUp = feed.movedUp || [];
  const movedDown = feed.movedDown || [];

  const briefChanges = [
    ...added.map((item) => renderPreviewRow(item, `+ Enters #${item.afterPlace}`, 'is-up')),
    ...moved.map((item) => renderPreviewRow(item, `${item.direction === 'up' ? '↑' : '↓'} #${item.beforePlace} → #${item.afterPlace}`, item.direction === 'up' ? 'is-up' : 'is-down')),
    ...removed.map((item) => renderPreviewRow(item, `− Leaves #${item.beforePlace}`, 'is-down')),
  ].slice(0, 3);

  const feedChanges = [
    ...movedUp.slice(0, 2).map((item) => renderPreviewRow(item, `↑ #${item.beforePlace} → #${item.afterPlace}`, 'is-up')),
    ...movedDown.slice(0, 1).map((item) => renderPreviewRow(item, `↓ #${item.beforePlace} → #${item.afterPlace}`, 'is-down')),
  ];

  return `
    <section class="alg-goal-preview" aria-label="Goal preview">
      <div class="alg-preview-head">
        <div>
          <span class="alg-preview-kicker">Preview before saving</span>
          <h4>“${escapeHtml(goal.text)}”</h4>
          <p class="setting-note">${escapeHtml(summary)}</p>
        </div>
      </div>

      ${qualifyingPeople.length
        ? `<div class="alg-preview-people" aria-label="People who qualify">
             <span class="alg-preview-label">Who qualifies</span>
             <div class="alg-preview-chips">
               ${qualifyingPeople.map((p) => `<span class="alg-preview-chip"><b>${escapeHtml(p.name)}</b> <em>${escapeHtml(p.reason)}</em></span>`).join('')}
             </div>
           </div>`
        : ''}

      <div class="alg-preview-grid">
        <div class="alg-preview-col">
          <h5>Brief changes</h5>
          ${briefChanges.length
            ? `<ul class="alg-preview-list">${briefChanges.join('')}</ul>`
            : '<p class="setting-note">No items move in the current Brief.</p>'}
          ${goal.brief?.maxOtherNews !== undefined ? '<p class="setting-note">All news stays accessible in Feed.</p>' : ''}
        </div>

        <div class="alg-preview-col">
          <h5>Feed changes</h5>
          ${feedChanges.length
            ? `<ul class="alg-preview-list">${feedChanges.join('')}</ul>`
            : '<p class="setting-note">No items change order in Feed.</p>'}
          ${feed.unchangedCount ? `<p class="setting-note">${feed.unchangedCount} ${feed.unchangedCount === 1 ? 'item stays' : 'items stay'} in the same place.</p>` : ''}
        </div>
      </div>

      <div class="alg-preview-foot">
        <button type="button" class="btn" id="goal-preview-cancel" data-action="discard-goal-preview" ${isBusy ? 'disabled' : ''}>Cancel</button>
        <button type="button" class="btn is-first" id="goal-preview-confirm" data-action="confirm-goal" ${isBusy ? 'disabled' : ''}>Apply goal</button>
      </div>
    </section>`;
}

function renderPreviewRow(item, shiftLabel, toneClass) {
  const badges = [];
  if (item.isFriend) badges.push('<span class="alg-preview-tag is-friend">Friend</span>');
  else if (item.isOtherNews) badges.push('<span class="alg-preview-tag is-news">News</span>');
  return `
    <li class="alg-preview-row">
      <span class="alg-preview-shift ${toneClass}">${escapeHtml(shiftLabel)}</span>
      <span class="alg-preview-item">
        <b>${escapeHtml(item.title)}</b>
        <em>${escapeHtml(item.source)}${item.reason ? ` · ${escapeHtml(item.reason)}` : ''}</em>
      </span>
      ${badges.length ? `<span class="alg-preview-tags">${badges.join('')}</span>` : ''}
    </li>`;
}

function renderSavedGoal(goal, isBusy) {
  const isOn = goal.enabled !== false;
  return `
    <li data-key="goal-${escapeHtml(goal.id)}" class="${isOn ? '' : 'is-off'}">
      <div class="alg-goal-meta">
        <b>“${escapeHtml(goal.text)}”</b>
        <span class="setting-note">${escapeHtml(goal.summary || '')}${isOn ? '' : ' · Paused'}</span>
      </div>
      <div class="alg-goal-actions">
        <button type="button" class="btn" data-action="toggle-goal" data-id="${escapeHtml(goal.id)}" data-enabled="${isOn ? 'false' : 'true'}" ${isBusy ? 'disabled' : ''}>${isOn ? 'Pause' : 'Resume'}</button>
        <button type="button" class="btn" data-action="remove-goal" data-id="${escapeHtml(goal.id)}" ${isBusy ? 'disabled' : ''}>Remove</button>
      </div>
    </li>`;
}

export function renderOverrides(state) {
  const { overrides: slice = {} } = state;
  const { data, activeFile = 'algorithm.jsonc', drafts = {}, isBusy, problem, saveError } = slice;
  if (!data) {
    return `
      <div class="alg-overrides" data-closed>
        ${problem
          ? `<p class="taste-problem" role="alert">${escapeHtml(problem)}</p><div class="setting-buttons"><button type="button" class="btn" id="overrides-load" data-action="load-overrides">Try again</button></div>`
          : '<p class="setting-note" role="status">Loading…</p>'}
      </div>`;
  }

  const fileInfo = data.files?.[activeFile] || { text: '', error: '' };
  const draft = drafts[activeFile] ?? fileInfo.text ?? '';
  const errorText = saveError || fileInfo.error || '';
  const revisions = data.revisions || [];
  const proposals = data.proposals || [];

  return `
    <div class="alg-overrides" data-closed>
      ${problem ? `<p class="taste-problem" role="alert">${escapeHtml(problem)}</p>` : ''}
      <p class="setting-note">Stored in your Counterphase data folder. Invalid edits keep the last good version active, and overrides can’t widen access or raise spending limits.</p>

      ${proposals.length
        ? `<div class="alg-override-proposals">
             <h4>Proposed edits waiting for your yes</h4>
             <ul class="choice-list">
               ${proposals.map((p) => {
                 const lines = Array.isArray(p.diff) ? p.diff : diffLines(p.before ?? data.files?.[p.file]?.text ?? '', p.text ?? '');
                 const diffHtml = lines.map((line) => {
                   const prefix = line.type === 'del' ? '- ' : line.type === 'add' ? '+ ' : '  ';
                   const cls = line.type === 'del' ? 'alg-diff-line alg-diff-del' : line.type === 'add' ? 'alg-diff-line alg-diff-add' : 'alg-diff-line';
                   return `<span class="${cls}">${escapeHtml(prefix + line.text)}</span>`;
                 }).join('\n');
                 return `
                 <li data-key="oprop-${escapeHtml(p.id)}" class="alg-override-proposal">
                   <div class="alg-goal-meta">
                     <b>${escapeHtml(p.file)}</b>
                     <span class="setting-note">${escapeHtml(p.note || 'Proposed by your agent')}</span>
                   </div>
                   <pre class="alg-override-diff" aria-label="Changes to ${escapeHtml(p.file)}">${diffHtml}</pre>
                   <div class="alg-goal-actions">
                     <button type="button" class="btn is-first" data-action="confirm-override" data-id="${escapeHtml(p.id)}" ${isBusy ? 'disabled' : ''}>Apply edit</button>
                     <button type="button" class="btn" data-action="decline-override" data-id="${escapeHtml(p.id)}" ${isBusy ? 'disabled' : ''}>Decline</button>
                   </div>
                 </li>`;
               }).join('')}
             </ul>
           </div>`
        : ''}

      <div class="alg-override-tabs" role="tablist" aria-label="Override files">
        ${OVERRIDE_FILES.map((f) => `
          <button
            type="button"
            role="tab"
            class="btn ${activeFile === f.id ? 'is-first' : ''}"
            data-action="select-override-file"
            data-id="${f.id}"
            aria-selected="${activeFile === f.id}"
          >${f.label}</button>`).join('')}
      </div>

      ${errorText ? `<p class="taste-problem" role="alert">Last good version kept. ${escapeHtml(errorText)}</p>` : ''}

      <form id="override-form" class="alg-override-form" data-file="${escapeHtml(activeFile)}">
        <label class="sr-only" for="override-jsonc-input">${escapeHtml(activeFile)} contents</label>
        <textarea
          id="override-jsonc-input"
          class="alg-override-editor"
          name="text"
          rows="10"
          spellcheck="false"
          ${isBusy ? 'disabled' : ''}
        >${escapeHtml(draft)}</textarea>
        <div class="setting-buttons">
          <button type="submit" class="btn is-first" ${isBusy ? 'disabled' : ''}>Save ${escapeHtml(activeFile)}</button>
          <button type="button" class="btn" data-action="reload-overrides" ${isBusy ? 'disabled' : ''}>Reload from disk</button>
          ${revisions.length
            ? `<button type="button" class="btn" id="undo-override-btn" data-action="undo-override" ${isBusy ? 'disabled' : ''}>Undo revision (${revisions.length}/${data.maxRevisions || 50})</button>`
            : ''}
        </div>
      </form>

      ${revisions.length
        ? `<ol class="change-list alg-override-history">
             ${revisions.slice(0, 5).map((r) => `<li><span>${escapeHtml(r.label)}</span><em>${escapeHtml(r.file)}</em></li>`).join('')}
           </ol>`
        : ''}
    </div>`;
}
