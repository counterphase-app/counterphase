import { escapeHtml } from '../../shared/html.js';
import { ago } from '../progress/model.js';
import { isSafeT3Link, renderSessionOpenControl } from '../sessions/views.js';

const runLabels = new Map([
  ['queued', 'Run queued'], ['preparing', 'Preparing'], ['starting', 'Starting'],
  ['running', 'Working'], ['waiting', 'Run waiting'], ['completed', 'Run ended'],
  ['failed', 'Run failed'], ['cancelled', 'Run cancelled'], ['aborted', 'Run stopped'],
  ['interrupted', 'Run interrupted'], ['error', 'Run failed'], ['stopped', 'Run stopped'], ['idle', 'Idle'],
]);

export const threadWorking = row => row.state === 'working' || row.runStatus === 'running';

const sources = [
  ['t3', 'T3 Code'],
  ['claudeIndex', 'Claude Code'],
  ['codexIndex', 'Codex'],
];

export function projectThreads(state, tracked = [], references = []) {
  const byProject = new Map();
  const groups = [];
  const unassigned = [];
  const notes = [];
  const data = state.isReadOnly ? null : state.server?.sessions;
  if (!data) return { byProject, groups, unassigned, notes };

  const threads = new Map();
  for (const [source, tool] of sources) {
    const index = data.indexes?.[source];
    if (!index) continue;
    if (index.loading) notes.push(`Checking ${tool}…`);
    else if (index.unavailable) notes.push(`Couldn’t read ${tool} projects. Check the app and refresh.`);
    else if (index.truncated) notes.push(`Showing recent threads from ${tool}.`);
    else if (!index.threads.length) notes.push(`No threads found in ${tool}.`);
    for (const row of index.threads) {
      const identity = source === 't3' && isSafeT3Link(row.link) ? row.link : row.id;
      threads.set(identity, { ...row, tool, at: row.at || 0 });
    }
  }

  for (const session of data.sessions || []) {
    if (!data.sources?.[session.source]) continue;
    const identity = threads.has(session.link) ? session.link : session.threadKey || session.id;
    const previous = threads.get(identity);
    threads.set(identity, {
      ...session, ...previous,
      localId: session.id,
      canOpenFolder: session.canOpenFolder,
      question: session.question,
      questionKey: session.questionKey,
      needsYou: session.needsYou,
      state: session.state,
      folderKey: previous?.folderKey || session.folderKey,
      projectFolderKey: previous?.projectFolderKey || session.projectFolderKey,
      title: previous?.title || session.title,
      tool: previous?.tool || session.agent,
      at: Math.max(previous?.at || 0, session.lastActiveAt || 0),
    });
    // A provider index can also carry this session. An explicit T3 link wins.
    if (identity === session.link && session.threadKey !== identity) threads.delete(session.threadKey);
  }

  const ownersByLink = new Map();
  for (const [id, links] of [...tracked.map(row => [row.id, row.threads || []]), ...references]) {
    for (const link of links.filter(isSafeT3Link)) {
      if (!ownersByLink.has(link)) ownersByLink.set(link, new Set());
      ownersByLink.get(link).add(id);
    }
  }
  const trackedByFolder = new Map(tracked.filter(row => row.folderKey).map(row => [row.folderKey, row.id]));
  const t3ProjectsByFolder = new Map();
  for (const thread of threads.values()) {
    if (!thread.workspace || !thread.folderKey) continue;
    const projects = t3ProjectsByFolder.get(thread.folderKey) || new Set();
    projects.add(thread.workspace);
    t3ProjectsByFolder.set(thread.folderKey, projects);
  }
  const byGroup = new Map();
  for (const [identity, thread] of [...threads].sort((a, b) => b[1].at - a[1].at)) {
    thread.identity = identity;
    const folder = thread.folderKey;
    const root = thread.projectFolderKey || folder;
    const sourceProjects = t3ProjectsByFolder.get(root);
    const ambiguous = sourceProjects?.size > 1;
    const owners = ownersByLink.get(thread.link);
    const trackedId = owners?.size === 1 ? [...owners][0]
      : !ambiguous && (trackedByFolder.get(folder) || trackedByFolder.get(root));
    if (trackedId) {
      if (!byProject.has(trackedId)) byProject.set(trackedId, []);
      byProject.get(trackedId).push(thread);
      continue;
    }
    const key = thread.workspace || (sourceProjects?.size === 1 ? [...sourceProjects][0] : root);
    if (!key) {
      unassigned.push(thread);
      continue;
    }
    if (!byGroup.has(key)) byGroup.set(key, { id: key, title: thread.project || 'Project folder', threads: [] });
    const group = byGroup.get(key);
    if (thread.workspace && thread.project) group.title = thread.project;
    group.threads.push(thread);
  }
  groups.push(...byGroup.values());
  groups.sort((a, b) => Number(b.threads.some(row => row.needsYou)) - Number(a.threads.some(row => row.needsYou)));
  return { byProject, groups, unassigned, notes };
}

export function threadAttention(threads) {
  const count = threads.filter(thread => thread.needsYou).length;
  return count ? `<span class="pr-tag is-you">${count} ${count === 1 ? 'thread needs' : 'threads need'} you</span>` : '';
}

export function renderThreads(threads, state, now, label = '') {
  if (!threads.length) return '';
  const rows = threads.map(thread => {
    const status = thread.needsYou ? 'Needs you' : threadWorking(thread) ? 'Working' : runLabels.get(thread.runStatus) || 'Status unavailable';
    const time = thread.at ? ` · ${ago(thread.at, now)}` : '';
    const open = renderSessionOpenControl({ ...thread, id: thread.localId, sessionId: thread.localId }, { plain: true });
    const dismiss = thread.needsYou && thread.localId
      ? `<button type="button" class="pr-link-btn" data-action="session-dismiss" data-id="${escapeHtml(thread.localId)}" data-question-key="${escapeHtml(thread.questionKey || '')}" ${state.sessions?.busyId ? 'disabled' : ''}>Dismiss question</button>`
      : '';
    return `<li data-key="${escapeHtml(thread.identity)}">
      <div><strong>${escapeHtml(thread.title || 'Untitled thread')}</strong>
      <p class="pr-thread-meta">${escapeHtml(thread.tool)} · ${status}${escapeHtml(time)}</p>
      ${thread.question ? `<p class="pr-thread-question">${escapeHtml(thread.question)}</p>` : ''}
      ${thread.lastLine && !thread.needsYou ? `<p class="pr-thread-meta">Last reply · ${escapeHtml(thread.lastLine)}</p>` : ''}</div>
      ${open || dismiss ? `<div class="pr-thread-actions">${open}${dismiss}</div>` : ''}
    </li>`;
  }).join('');
  return `<details class="pr-threads" data-closed data-key="project-threads">
    <summary>${label || `Threads (${threads.length})`} ${threadAttention(threads)}</summary>
    <ul>${rows}</ul>
  </details>`;
}
