/**
 * Views for outside task apps (Settings control, Add preview dialog, and compact rows for Brief/Glance/Agenda).
 */
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { identityOf } from '../../shared/identity.js';
import { taskAppProviders } from './providers.js';

export function hasConnectedTaskApp(state) {
  return Boolean(
    state?.taskApps?.todoist?.connected
    || (state?.taskApps?.appleReminders?.available && state?.taskApps?.appleReminders?.connected),
  );
}

export function addTaskLabel(state) {
  const todoistOn = Boolean(state?.taskApps?.todoist?.connected);
  const appleOn = Boolean(state?.taskApps?.appleReminders?.available && state?.taskApps?.appleReminders?.connected);
  if (todoistOn && appleOn) return 'Add to Todoist / Reminders';
  if (appleOn) return 'Add to Apple Reminders';
  return 'Add to Todoist';
}

export function todayAndOverdueTasks(state) {
  const tasks = state?.taskApps?.tasks;
  if (!Array.isArray(tasks) || !hasConnectedTaskApp(state)) return [];
  return tasks.filter((task) => !task.done && (task.isOverdue || task.isToday));
}

export function renderOpenInTodoist(task) {
  if (task?.provider && task.provider !== 'todoist') return '';
  const href = task?.url && isSafeExternalHref(task.url) ? task.url : 'https://app.todoist.com/app/today';
  return `<a class="task-app-open" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${escapeHtml(task?.title || 'task')} in Todoist" title="Open in Todoist">${iconSvg('external', 13)}<span>Open in Todoist</span></a>`;
}

/** When it is due, with the word for one that is late: a time that passed today says so too. */
export const taskDueWords = (task) => (task.isOverdue && task.due && !/^overdue/i.test(task.due) ? `Overdue · ${task.due}` : task.due || '');

/** Compact task row for Brief and Glance Reminders widget: title, due, project, Complete, Open in Todoist (when Todoist). */
export function renderCompactTaskRow(task, { readOnly = false, compact = false } = {}) {
  const id = escapeHtml(task.id);
  const meta = [taskDueWords(task), task.project].filter(Boolean);
  const ring = identityOf(task.project || task.providerLabel || 'Tasks');
  return `<div class="task-app-row${compact ? ' is-compact' : ''}${task.isOverdue ? ' is-overdue' : ''}" data-key="taskapp-${id}" data-task-id="${id}">
    ${readOnly
      ? `<span class="ck idr-${ring}"><span class="bx1"></span></span>`
      : `<button type="button" class="ck task-app-complete idr-${ring}" role="checkbox" aria-checked="false" data-action="complete-task-app" data-id="${id}" aria-label="Complete: ${escapeHtml(task.title)}"><span class="bx1"></span></button>`}
    <span class="task-app-body">
      <b class="task-app-title" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</b>
      ${meta.length ? `<small class="task-app-meta${task.isOverdue ? ' late' : ''}">${escapeHtml(meta.join(' · '))}</small>` : ''}
    </span>
    ${renderOpenInTodoist(task)}
  </div>`;
}

/** Settings custom control for connecting Todoist and Apple Reminders (honest state at every step). */
export function renderTaskAppsSettings(state) {
  const taskApps = state.taskApps || {};
  const todoistState = taskApps.todoist || {};
  const appleState = taskApps.appleReminders || {};
  const busy = Boolean(taskApps.busy);
  const appleBusy = Boolean(taskApps.appleBusy);
  const providers = taskAppProviders(state);
  const cannotKeep = todoistState.keyProblem || '';
  const off = busy || cannotKeep ? 'disabled' : '';
  return `<div class="task-apps-settings">${providers.map((provider) => {
    if (provider.id === 'todoist') {
      return `<div class="task-app-card" data-provider="todoist">
      <div class="task-app-card-head">
        <div>
          <b>${escapeHtml(provider.name)}</b>
          <span class="setting-note">${provider.connected
            ? escapeHtml(provider.connectedSummary)
            : cannotKeep
              ? `${escapeHtml(cannotKeep)} So Todoist can’t be connected.`
              : 'Paste your personal API token from Todoist settings. Stored only in your system credential store, bound to api.todoist.com.'}</span>
        </div>
        ${provider.connected ? '<span class="setting-value is-ready">Connected</span>' : ''}
      </div>
      ${provider.connected ? `
        <div class="task-app-connected-controls">
          <div class="task-app-private-row">
            <label for="todoist-private-switch">Keep out of AI and agents</label>
            <button type="button" role="switch" class="switch" id="todoist-private-switch" data-action="todoist-private" aria-checked="${Boolean(todoistState.private)}"><i></i></button>
          </div>
          <div class="setting-buttons">
            <button type="button" class="btn" data-action="todoist-test" ${busy ? 'disabled' : ''}>Test connection</button>
            <button type="button" class="btn" data-action="todoist-refresh" ${busy ? 'disabled' : ''}>Refresh now</button>
            ${provider.disconnectAction ? `<button type="button" class="btn" data-action="${escapeHtml(provider.disconnectAction)}" ${busy ? 'disabled' : ''}>Disconnect</button>` : ''}
          </div>
        </div>
      ` : `
        <form id="todoist-connect-form" class="task-app-form">
          <label class="sr-only" for="todoist-token-input">Todoist personal token</label>
          <input id="todoist-token-input" name="token" type="password" autocomplete="off" placeholder="Paste Todoist personal token" ${off} />
          <div class="setting-buttons">
            <button type="submit" class="btn is-first" ${off}>Connect</button>
            <button type="button" class="btn" data-action="todoist-test" ${off}>Test</button>
          </div>
        </form>
      `}
      ${taskApps.testStatus ? `<p class="task-app-status" role="status">${escapeHtml(taskApps.testStatus)}</p>` : ''}
      ${taskApps.testError ? `<p class="task-app-error" role="alert">${escapeHtml(taskApps.testError)}</p>` : ''}
      ${taskApps.connectError ? `<p class="task-app-error" role="alert">${escapeHtml(taskApps.connectError)}</p>` : ''}
      ${provider.error ? `<p class="task-app-error" role="alert">${escapeHtml(provider.error)}</p>` : ''}
    </div>`;
    }
    if (provider.id === 'apple-reminders') {
      // On Linux/Windows: absent option with one honest line.
      if (!provider.supported) {
        return `<div class="task-app-card is-muted" data-provider="apple-reminders" data-state="unsupported">
          <div class="task-app-card-head">
            <div>
              <b>${escapeHtml(provider.name)}</b>
              <span class="setting-note">${escapeHtml(provider.note)}</span>
            </div>
          </div>
        </div>`;
      }
      // On macOS when helper is missing or not built: row is completely absent.
      if (!provider.available) return '';

      const pState = provider.state || 'not-asked';
      const isWaiting = appleBusy || pState === 'waiting';
      const isDenied = pState === 'denied';
      const isRestricted = pState === 'restricted';
      return `<div class="task-app-card" data-provider="apple-reminders" data-state="${escapeHtml(pState)}">
        <div class="task-app-card-head">
          <div>
            <b>${escapeHtml(provider.name)}</b>
            <span class="setting-note">${escapeHtml(provider.connected ? provider.connectedSummary : provider.note)}</span>
          </div>
          ${provider.connected ? '<span class="setting-value is-ready">Connected</span>' : ''}
        </div>
        ${provider.connected ? `
          <div class="task-app-connected-controls">
            <div class="task-app-private-row">
              <label for="apple-reminders-private-switch">Keep out of AI and agents</label>
              <button type="button" role="switch" class="switch" id="apple-reminders-private-switch" data-action="apple-reminders-private" aria-checked="${Boolean(appleState.private)}"><i></i></button>
            </div>
            <div class="setting-buttons">
              <button type="button" class="btn" data-action="apple-reminders-refresh" ${appleBusy ? 'disabled' : ''}>Refresh now</button>
              <button type="button" class="btn" data-action="apple-reminders-disconnect" ${appleBusy ? 'disabled' : ''}>Disconnect</button>
            </div>
          </div>
        ` : isRestricted ? '' : `
          <div class="setting-buttons">
            <button type="button" class="btn is-first" data-action="apple-reminders-connect" ${isWaiting ? 'disabled' : ''}>${isWaiting ? 'Waiting…' : isDenied ? 'Try again' : 'Connect'}</button>
          </div>
        `}
        ${provider.error && provider.error !== provider.note ? `<p class="task-app-error" role="alert">${escapeHtml(provider.error)}</p>` : ''}
      </div>`;
    }
    return `<div class="task-app-card${provider.available ? '' : ' is-muted'}" data-provider="${escapeHtml(provider.id)}">
      <div class="task-app-card-head">
        <div>
          <b>${escapeHtml(provider.name)}</b>
          <span class="setting-note">${escapeHtml(provider.connected ? provider.connectedSummary : provider.note)}</span>
        </div>
        ${provider.connected ? '<span class="setting-value is-ready">Connected</span>' : ''}
      </div>
    </div>`;
  }).join('')}</div>`;
}

/** Editable Add-task preview modal; creation happens only when the person submits this form. */
export function renderTaskAddDialog(state) {
  const dialog = state.taskApps?.addDialog;
  if (!dialog) return '';
  const todoistOn = Boolean(state.taskApps?.todoist?.connected);
  const appleOn = Boolean(state.taskApps?.appleReminders?.available && state.taskApps?.appleReminders?.connected);
  const provider = dialog.provider === 'apple-reminders' && appleOn ? 'apple-reminders' : 'todoist';
  const isApple = provider === 'apple-reminders';
  const label = isApple ? 'Apple Reminders' : 'Todoist';
  const rawLists = isApple
    ? (state.taskApps?.appleReminders?.lists || [])
    : (state.taskApps?.todoist?.projects || []);
  const defaultList = rawLists.find((p) => p.isInbox);
  const nonDefault = rawLists.filter((p) => !p.isInbox);
  return `<div class="modal-backdrop task-add-backdrop" data-action="close-task-add">
    <div class="dialog task-add-dialog" role="dialog" aria-modal="true" aria-labelledby="task-add-heading">
      <header class="task-add-head">
        <h2 id="task-add-heading">Add to ${escapeHtml(label)}</h2>
        <button type="button" class="icon-btn" data-action="close-task-add" aria-label="Close">${iconSvg('close', 16)}</button>
      </header>
      <form id="task-add-form" class="task-add-form">
        ${todoistOn && appleOn ? `
          <label class="task-add-field">
            <span>App</span>
            <select id="task-add-provider" name="provider" data-action="task-add-provider" ${dialog.busy ? 'disabled' : ''}>
              <option value="todoist" ${!isApple ? 'selected' : ''}>Todoist</option>
              <option value="apple-reminders" ${isApple ? 'selected' : ''}>Apple Reminders</option>
            </select>
          </label>
        ` : `<input type="hidden" name="provider" value="${escapeHtml(provider)}" />`}
        <label class="task-add-field">
          <span>Title</span>
          ${withMic(`<input id="task-add-title" aria-label="Title" name="title" type="text" maxlength="200" required autocomplete="off" value="${escapeHtml(dialog.title || '')}" ${dialog.busy ? 'disabled' : ''} />`, { ai: false })}
        </label>
        <div class="task-add-row">
          <label class="task-add-field">
            <span>Due day (optional)</span>
            <input id="task-add-due" name="dueDay" type="date" value="${escapeHtml(dialog.dueDay || '')}" ${dialog.busy ? 'disabled' : ''} />
          </label>
          <label class="task-add-field">
            <span>${isApple ? 'List' : 'Project'}</span>
            <select id="task-add-project" name="projectId" ${dialog.busy ? 'disabled' : ''}>
              <option value="" ${!dialog.projectId ? 'selected' : ''}>${escapeHtml(defaultList?.name || (isApple ? 'Default list' : 'Inbox'))}</option>
              ${nonDefault.map((project) => `<option value="${escapeHtml(project.id)}" ${dialog.projectId === project.id ? 'selected' : ''}>${escapeHtml(project.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <label class="task-add-field">
          <span>Note</span>
          ${withMic(`<textarea id="task-add-note" aria-label="Note" name="note" rows="3" maxlength="2000" ${dialog.busy ? 'disabled' : ''}>${escapeHtml(dialog.note || '')}</textarea>`, { ai: false })}
        </label>
        ${dialog.error ? `<p class="task-app-error" role="alert">${escapeHtml(dialog.error)}</p>` : ''}
        <footer class="task-add-foot">
          <button type="button" class="btn" data-action="close-task-add" ${dialog.busy ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="btn is-first" ${dialog.busy ? 'disabled' : ''}>${dialog.busy ? 'Adding…' : `Add to ${escapeHtml(label)}`}</button>
        </footer>
      </form>
    </div>
  </div>`;
}
