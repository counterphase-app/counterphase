/** Rendering for agent messages in the Brief, Projects and Agent progress. All text is hostile and escaped. */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { ago } from '../progress/model.js';
import { renderSessionNeed } from '../sessions/views.js';
import { renderMessageBody, renderMessageItem, renderMessageLink } from './message-item.js';

export { renderMessageBody, renderMessageLink };

const norm = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
export const MAX_PER_AGENT_NEEDS = 3;

/**
 * Cap Needs you to a few open questions and alerts per agent, adding an "and N more" expander
 * that reveals all remaining lines (including any beyond the server's 50-line cap) so nothing is unreachable.
 */
export function limitAgentNeeds(state, lines) {
  const expanded = new Set(state.messages?.expandedAgents || []);
  const allOpenMsgs = (state.server?.messages?.list || []).filter((m) =>
    (m.kind === 'question' && (m.state === 'new' || m.state === 'seen'))
    || (m.kind === 'alert' && m.priority === 'urgent' && m.state === 'new'),
  );
  const seenMsgIds = new Set(lines.filter((l) => l.messageId).map((l) => l.messageId));
  const extraByAgent = new Map();
  for (const m of allOpenMsgs) {
    if (seenMsgIds.has(m.id)) continue;
    const key = m.agent || m.formerAgent || m.from || 'agent';
    if (!extraByAgent.has(key)) extraByAgent.set(key, []);
    extraByAgent.get(key).push({
      id: `message:${m.id}`,
      kind: m.kind,
      title: m.title,
      detail: m.text || '',
      until: m.expiresAt,
      messageId: m.id,
      revision: m.revision,
      agent: key,
      from: m.from,
      at: m.createdAt,
      ...(m.project ? { project: m.project } : {}),
      ...(m.link ? { link: m.link } : {}),
      allowFreeText: Boolean(m.allowFreeText),
      priority: m.priority,
      actions: m.kind === 'question'
        ? (m.answers || []).slice(0, 4).map((label) => ({ label, path: '/api/messages/answer', body: { id: m.id, answer: label, revision: m.revision } }))
        : [{ label: 'Dismiss', path: '/api/messages/seen', body: { id: m.id } }],
    });
  }

  const byAgent = new Map();
  for (const line of lines) {
    if (line.kind !== 'question' && line.kind !== 'alert') continue;
    const key = line.agent || line.from || 'agent';
    if (!byAgent.has(key)) byAgent.set(key, []);
    byAgent.get(key).push(line);
  }
  for (const [key, extras] of extraByAgent) {
    if (!byAgent.has(key)) byAgent.set(key, []);
    byAgent.get(key).push(...extras);
  }

  const emittedCount = new Map();
  const emittedMore = new Set();
  const out = [];
  for (const line of lines) {
    if (line.kind !== 'question' && line.kind !== 'alert') {
      out.push(line);
      continue;
    }
    const key = line.agent || line.from || 'agent';
    const total = (byAgent.get(key) || []).length;
    const count = emittedCount.get(key) || 0;
    if (expanded.has(key) || count < MAX_PER_AGENT_NEEDS) {
      out.push(line);
      emittedCount.set(key, count + 1);
      if (expanded.has(key) && count + 1 === (lines.filter((l) => (l.kind === 'question' || l.kind === 'alert') && (l.agent || l.from || 'agent') === key).length)) {
        for (const extra of extraByAgent.get(key) || []) out.push(extra);
      }
    } else if (!emittedMore.has(key)) {
      emittedMore.add(key);
      out.push({
        id: `more-agent:${key}`,
        kind: 'more-agent',
        agentKey: key,
        agentName: line.from || 'this agent',
        count: total - MAX_PER_AGENT_NEEDS,
      });
    }
  }
  // If an agent had few enough in `lines` (e.g. due to server 50-cap) but has extras in messages.list, emit the expander too.
  for (const [key, extras] of extraByAgent) {
    if (!extras.length || expanded.has(key) || emittedMore.has(key)) continue;
    const shown = emittedCount.get(key) || 0;
    const total = (byAgent.get(key) || []).length;
    if (total > shown) {
      emittedMore.add(key);
      out.push({
        id: `more-agent:${key}`,
        kind: 'more-agent',
        agentKey: key,
        agentName: extras[0].from || 'this agent',
        count: total - shown,
      });
    }
  }
  return out;
}

/** A folder project with several needs shows one row as "First need, and N more". */
const COMBINED_NEEDS_RE = /,\s+and\s+\d+\s+more$/i;

/** The first need title of an open folder project, used only when its row is in the combined form. */
function firstFolderNeedTitle(state, projectTitle) {
  const progress = state.server?.progress;
  if (!progress?.on) return null;
  const project = (progress.projects || []).find((p) => norm(p.title) === projectTitle);
  const first = Array.isArray(project?.needs) ? project.needs[0] : null;
  return first ? norm(first.title) : null;
}

/** Find an open question message matching a project name and a STATUS.md need line. */
export function findMatchingQuestion(state, projectTitle, lineText) {
  const list = state.server?.messages?.list || [];
  const pNorm = norm(projectTitle);
  const lNorm = norm(lineText);
  if (!pNorm || !lNorm) return null;
  // A multi-need folder row collapses to "First need, and N more"; match that row against the first need exactly.
  const firstNeed = COMBINED_NEEDS_RE.test(String(lineText || '')) ? firstFolderNeedTitle(state, pNorm) : null;
  return list.find((m) => {
    if (m.kind !== 'question' || (m.state !== 'new' && m.state !== 'seen')) return false;
    if (norm(m.project) !== pNorm) return false;
    const status = norm(m.statusLine);
    const title = norm(m.title);
    if (status === lNorm || title === lNorm) return true;
    return Boolean(firstNeed) && (status === firstNeed || title === firstNeed);
  }) || null;
}

/** Render a question or urgent alert card inside "Needs you". */
export function renderNeedMessage(state, line) {
  if (line.isSession) return renderSessionNeed(state, line);
  return renderMessageItem(state, line);
}

/** Answered-but-not-yet-collected questions, with Undo until the agent collects them. */
export function renderAnsweredPending(state) {
  const list = (state.server?.messages?.list || []).filter((m) => m.kind === 'question' && m.state === 'answered' && m.reply);
  if (!list.length) return '';
  const now = Date.now();
  const undoById = state.messages?.undoById || {};
  return `<div class="msg-answered-list">${list.map((m) => {
    const undoId = undoById[m.id] || '';
    const status = m.reply.toldAt ? `${escapeHtml(m.from)} has read it`
      : m.notToldAt ? `${escapeHtml(m.from)} was not told`
      : `Waiting for ${escapeHtml(m.from)}`;
    return `
      <div class="msg-answered" data-key="msg-ans-${escapeHtml(m.id)}">
        <span class="day-text">
          <span class="msg-answered-title">${escapeHtml(m.title)}</span>
          <span class="day-sub">Answered “${escapeHtml(m.reply.answer)}” · ${status} · ${escapeHtml(ago(m.reply.at, now))}</span>
        </span>
        ${!state.isReadOnly ? `<span class="msg-answered-acts">${undoId && !m.reply.toldAt && !m.notToldAt ? `<button type="button" class="btn is-quiet" data-action="msg-undo" data-id="${escapeHtml(m.id)}" data-undo="${escapeHtml(undoId)}">Undo</button>` : ''}<button type="button" class="btn is-quiet" data-action="msg-remove" data-id="${escapeHtml(m.id)}">Remove</button></span>` : ''}
      </div>`;
  }).join('')}</div>`;
}

/** Quiet result lines that belong to a named project. */
export function renderProjectResults(state, projectTitle) {
  const pNorm = norm(projectTitle);
  if (!pNorm) return '';
  const now = Date.now();
  const results = (state.server?.messages?.list || []).filter((m) =>
    m.kind === 'result' && m.state !== 'expired' && norm(m.project) === pNorm,
  );
  if (!results.length) return '';
  return `<div class="msg-project-results">${results.map((m) => `
    <div class="msg-result-line" data-key="msg-res-${escapeHtml(m.id)}">
      <span class="msg-result-text">
        <b>${escapeHtml(m.title)}</b>${m.text ? ` — ${escapeHtml(m.text)}` : ''}
        ${renderMessageLink(m.link)}
        <span class="day-sub">${escapeHtml(m.from)} · ${escapeHtml(ago(m.createdAt, now))}</span>
      </span>
      ${!state.isReadOnly ? `<button type="button" class="icon-btn msg-close" data-action="msg-remove" data-id="${escapeHtml(m.id)}" aria-label="Remove result: ${escapeHtml(m.title)}" title="Remove">${iconSvg('close', 14)}</button>` : ''}
    </div>`).join('')}</div>`;
}

/** Results (and non-urgent alerts) not matched to a shown project: one folded line in the Brief. */
export function renderUnmatchedResults(state, shownProjectTitles = []) {
  const shown = new Set(shownProjectTitles.map(norm).filter(Boolean));
  const now = Date.now();
  const items = (state.server?.messages?.list || []).filter((m) => {
    if (m.state === 'expired') return false;
    if (m.kind === 'result') return !m.project || !shown.has(norm(m.project));
    if (m.kind === 'alert' && m.priority !== 'urgent' && m.state === 'new') return true;
    return false;
  });
  if (!items.length) return '';
  const isOpen = Boolean(state.messages?.resultsOpen);
  return `
    <section class="brief-part msg-folded-part" aria-label="Agent results">
      <div class="day-rows work-box">
        <button type="button" class="work-fold" id="msg-results-fold" data-action="toggle-msg-results" aria-expanded="${isOpen}">
          <span class="group-chevron">${iconSvg('down', 15)}</span>From your agents<em>${items.length}</em>
        </button>
        ${isOpen ? `<ul class="work-list">${items.map((m) => `
          <li class="work-row msg-folded-row" data-key="msg-fold-${escapeHtml(m.id)}">
            <span class="work-text">
              <b>${escapeHtml(m.title)}</b>
              ${renderMessageBody(m.text)}
              ${renderMessageLink(m.link)}
              <span class="day-sub">${[m.project ? escapeHtml(m.project) : '', escapeHtml(m.from), escapeHtml(ago(m.createdAt, now))].filter(Boolean).join(' · ')}</span>
            </span>
            ${!state.isReadOnly ? `<button type="button" class="btn is-quiet" data-action="${m.kind === 'alert' ? 'msg-dismiss' : 'msg-remove'}" data-id="${escapeHtml(m.id)}">${m.kind === 'alert' ? 'Dismiss' : 'Remove'}</button>` : ''}
          </li>`).join('')}</ul>` : ''}
      </div>
    </section>`;
}
