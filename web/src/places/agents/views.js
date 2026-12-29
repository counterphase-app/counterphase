/** The agents that connected: one quiet line in the Brief when one waits for approval, and all of them in Settings. Their names are theirs, so they are only ever text. */
import { escapeHtml } from '../../shared/html.js';
import { whenOf } from '../keep/words.js';

const button = (action, label, { id, name, isBusy, isQuiet = false, elementId = '' }) =>
  `<button type="button" class="btn ${isQuiet ? 'is-quiet' : ''}" ${elementId ? `id="${elementId}"` : ''} data-action="${action}" data-id="${id}" aria-label="${escapeHtml(`${label}: ${name}`)}" ${isBusy ? 'disabled' : ''}>${label}</button>`;

const LOST = 'The list of agents was damaged and started again, so one that you removed can show up as new.';

/** In the Brief only one quiet line. The person decides in Settings, where they see when it came and from where. */
export function renderNewAgents({ server }) {
  const waiting = (server.agents?.list || []).filter(({ state }) => state === 'waiting');
  if (!waiting.length) return '';
  const who = waiting.length === 1
    ? `${escapeHtml(waiting[0].name)} wants to connect to Counterphase so you can ask it about your Brief, mail and feeds from outside the app. Nothing is shared until you approve it.`
    : `${waiting.length} agents want to connect to Counterphase so you can ask them about your Brief, mail and feeds from outside the app. Nothing is shared until you approve them.`;
  return `<p class="notice-line" role="status"><span>${who}</span><button type="button" class="link" data-action="open-setting" data-id="privacy.connected">Review access</button></p>`;
}

const renderNameForm = ({ id, name }, { error, busyId }) => `
  <form id="agent-name-form" class="add-form agent-name-form" data-id="${id}">
    <input class="field" id="agent-name" name="name" value="${escapeHtml(name)}" maxlength="40" required autocomplete="off" aria-label="New name for ${escapeHtml(name)}" ${error ? 'aria-invalid="true" aria-describedby="agent-name-error"' : ''} />
    <button type="submit" class="btn is-first" ${busyId ? 'disabled' : ''}>Save</button>
    <button type="button" class="btn" data-action="keep-agent-name" data-id="${id}">Cancel</button>
    ${error ? `<p class="setting-note is-problem" id="agent-name-error" role="alert">${escapeHtml(error)}</p>` : ''}
  </form>`;

const historyOf = ({ state, since, approvedAt, removedAt, lastUsedAt }) => [
  { waiting: `Waiting for approval. Approving lets you ask it about your Counterphase content from outside the app. Nothing is shared until then. First asked ${whenOf(since)}`, approved: `Approved ${whenOf(approvedAt)}`, removed: `Removed ${whenOf(removedAt)}` }[state],
  `last used ${whenOf(lastUsedAt)}`,
].join(', ');

function renderAgent(agent, work, noUrgent = [], noticeLevels = {}) {
  const { id, name, program, place, state, isMuted, usesPage = false } = agent;
  const isRemoved = state === 'removed';
  const allowUrgent = !noUrgent.includes(id);
  const noticeLevel = noticeLevels[id] || 'questions';
  const about = { id, name, isBusy: Boolean(work.busyId) };
  const from = [program === name ? '' : `It called itself ${program}`, place ? `${program === name ? 'It says it runs' : 'and says it runs'} from ${place}` : ''].filter(Boolean).join(' ');
  return `
    <li data-key="agent-${id}" class="${isRemoved ? 'is-off' : ''}">
      <div class="agent-about"><b>${escapeHtml(name)}</b>
        <span class="setting-note">${escapeHtml(historyOf(agent))}</span>${from ? `<span class="setting-note agent-place">${escapeHtml(from)}</span>` : ''}</div>
      ${work.renamingId === id && !isRemoved ? renderNameForm(agent, work) : `<div class="agent-tools">
        ${state === 'approved' ? `<select class="field agent-notice-select" id="agent-notice-${id}" data-action="agent-notice-level" data-id="${id}" aria-label="Browser notices for ${escapeHtml(name)}">
          <option value="none" ${noticeLevel === 'none' ? 'selected' : ''}>No notices</option>
          <option value="questions" ${noticeLevel === 'questions' ? 'selected' : ''}>Questions</option>
          <option value="alerts" ${noticeLevel === 'alerts' ? 'selected' : ''}>Questions & alerts</option>
        </select>` : ''}
        ${state === 'approved' ? `<span class="agent-mute"><span aria-hidden="true">Urgent</span><button type="button" role="switch" class="switch" id="agent-urgent-${id}" data-action="agent-urgent" data-id="${id}" aria-checked="${allowUrgent}" aria-label="Allow urgent alerts from ${escapeHtml(name)}" ${about.isBusy ? 'aria-disabled="true"' : ''}><i></i></button></span>` : ''}
        ${state === 'approved' ? `<span class="agent-mute"><span aria-hidden="true">Mute</span><button type="button" role="switch" class="switch" id="agent-mute-${id}" data-action="mute-agent" data-id="${id}" aria-checked="${isMuted}" aria-label="Mute ${escapeHtml(name)}" ${about.isBusy ? 'aria-disabled="true"' : ''}><i></i></button></span>` : ''}
        ${state === 'approved' ? `<span class="agent-mute"><span aria-hidden="true">Can use the page</span><button type="button" role="switch" class="switch" id="agent-page-${id}" data-action="page-agent" data-id="${id}" aria-checked="${usesPage}" aria-label="${escapeHtml(name)} can use the page" ${about.isBusy ? 'aria-disabled="true"' : ''}><i></i></button></span>` : ''}
        ${isRemoved ? '' : button('name-agent', 'Rename', { ...about, isQuiet: true, elementId: `agent-rename-${id}` })}
        ${isRemoved ? button('approve-agent', 'Let it back in', about) : button('remove-agent', 'Remove', about)}
        ${state === 'waiting' ? button('approve-agent', 'Approve', about) : ''}
      </div>`}
    </li>`;
}

const ORDER = ['waiting', 'approved', 'removed'];

export function renderAgents({ server, agentWork }) {
  const list = [...(server.agents?.list || [])].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.lastUsedAt - a.lastUsedAt);
  const noUrgent = server.messages?.noUrgent || [];
  const notices = server.messages?.notices || { isOn: false, showDetail: false, quietStart: '', quietEnd: '', perAgent: {} };
  const hasSessionSources = Boolean(server.sessions?.sources?.claude || server.sessions?.sources?.codex);
  return `
    ${list.length
      ? `<ul class="choice-list agent-list">${list.map((agent) => renderAgent(agent, agentWork, noUrgent, notices.perAgent)).join('')}</ul>`
      : '<p class="setting-note">None yet. An agent such as Claude Code or Codex comes here by itself when it first uses Counterphase.</p>'}
    ${list.length || hasSessionSources ? `
      <div class="agent-notices-box">
        <div class="check-row"><span class="agent-mute"><button type="button" role="switch" class="switch" id="msg-notices-on" data-action="msg-notices-on" aria-checked="${Boolean(notices.isOn)}" aria-label="Browser notices for agent messages"><i></i></button><span>Browser notices for agent messages</span></span></div>
        ${notices.isOn ? `
          <div class="check-row"><span class="agent-mute"><button type="button" role="switch" class="switch" id="msg-notices-detail" data-action="msg-notices-detail" aria-checked="${Boolean(notices.showDetail)}" aria-label="Show message titles in browser notices"><i></i></button><span>Show message titles in notices</span></span></div>
          <div class="check-row"><label for="msg-quiet-start">Quiet hours</label><input type="time" id="msg-quiet-start" class="field" data-action="msg-quiet-start" value="${escapeHtml(notices.quietStart || '')}" aria-label="Quiet hours start" /><span>to</span><input type="time" id="msg-quiet-end" class="field" data-action="msg-quiet-end" value="${escapeHtml(notices.quietEnd || '')}" aria-label="Quiet hours end" /></div>
          <p class="setting-note">Notices say only “Your agent has a question” unless you choose to show titles. At most five per agent per hour; the rest are grouped.</p>
        ` : '<p class="setting-note">Off by default. Notices appear only while Counterphase is open in this browser.</p>'}
      </div>` : ''}
    ${list.length ? '<p class="setting-note agent-note">A muted agent cannot suggest anything or change the page or settings. It can still read and tidy. A removed one can do nothing until you let it back in.</p>' : ''}
    ${list.some(({ state }) => state === 'approved') ? '<p class="setting-note agent-note">This permission lets your agent read and interact with the Counterphase page. Counterphase excludes private items from page access. Review recorded changes in Recently changed. You can undo page changes from the agent bar.</p>' : ''}
    ${server.agents?.lostAt ? `<p class="setting-note agent-note is-problem">${LOST} That was ${escapeHtml(whenOf(server.agents.lostAt))}.</p>` : ''}
    <p class="setting-note agent-note">Counterphase can share items and notes with approved agents, including mail and calendars you choose to share. Items marked private are excluded from this access. Agents may have separate access outside Counterphase.${server.mail?.accounts ? ' <button type="button" class="link" data-action="open-setting" data-id="privacy.agents">Accounts your agents may read</button>' : ''}</p>
    <p class="setting-note agent-note">Names keep honest agents apart. They are no protection against a harmful program that runs under your own account on this computer: it can read the same files as you, and use the key of another agent or none.</p>`;
}
