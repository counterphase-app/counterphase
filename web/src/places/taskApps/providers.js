/**
 * Single registration of outside task-app providers shared by Settings and Setup ("Reminders and tasks").
 *
 * Adding a future provider (Google Tasks, Microsoft To Do, TickTick, Things) adds one entry here
 * matching its server provider under `web/server/modules/task-apps/providers/`.
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   note: string,
 *   platform: 'all' | 'darwin',
 *   supported: boolean,
 *   available: boolean,
 *   connected: boolean,
 *   state?: string,
 *   connectedSummary: string,
 *   connectAction: string | null,
 *   connectMode: 'token' | 'native' | 'unavailable',
 *   disconnectAction: string | null,
 *   error: string,
 *   openUrl: string,
 * }} TaskAppProviderRegistration
 */

export const TASK_APP_PROVIDER_IDS = Object.freeze(['todoist', 'apple-reminders']);

/**
 * Returns the registered task-app providers with live connection and platform state.
 * Both Settings (`places/taskApps/views.js`) and Setup ("Reminders and tasks") render from this list.
 *
 * @param {any} state
 * @returns {TaskAppProviderRegistration[]}
 */
export function taskAppProviders(state) {
  const taskApps = state?.taskApps || state?.server?.taskApps || {};
  const todoist = taskApps.todoist || {};
  const apple = taskApps.appleReminders || {};
  const todoistConnected = Boolean(todoist.connected);
  const todoistLastSync = todoist.lastRefreshAt
    ? new Date(todoist.lastRefreshAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : '';
  const todoistSummary = todoistConnected
    ? `Connected${todoist.firstName ? ` as ${todoist.firstName}` : ''}${todoistLastSync ? ` · Updated ${todoistLastSync}` : ''}`
    : '';

  const appleSupported = Boolean(apple.supported);
  const appleAvailable = Boolean(appleSupported && apple.available);
  const appleConnected = Boolean(appleAvailable && apple.connected);
  const appleState = typeof apple.state === 'string' && apple.state
    ? apple.state
    : !appleSupported
      ? 'unsupported'
      : !appleAvailable
        ? 'helper-missing'
        : appleConnected
          ? 'connected'
          : 'not-asked';
  const appleLastSync = apple.lastRefreshAt
    ? new Date(apple.lastRefreshAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : '';
  const appleListCount = Array.isArray(apple.lists) ? apple.lists.length : 0;
  const appleSummary = appleConnected
    ? `Connected${appleListCount ? ` · ${appleListCount} ${appleListCount === 1 ? 'list' : 'lists'}` : ''}${appleLastSync ? ` · Updated ${appleLastSync}` : ''}`
    : '';
  const appleNote = typeof apple.note === 'string' && apple.note
    ? apple.note
    : !appleSupported
      ? 'Apple Reminders is only available on macOS.'
      : appleAvailable
        ? 'Read and update your Apple Reminders on this Mac. Permission is asked only when you click Connect.'
        : '';

  return [
    {
      id: 'todoist',
      name: 'Todoist',
      note: 'See due tasks in Agenda, Brief and Glance, complete them, or add tasks from items.',
      platform: 'all',
      supported: true,
      available: true,
      connected: todoistConnected,
      connectedSummary: todoistSummary,
      connectAction: 'open-task-apps-settings',
      connectMode: 'token',
      disconnectAction: todoistConnected ? 'todoist-disconnect' : null,
      error: typeof todoist.error === 'string' ? todoist.error : '',
      openUrl: typeof todoist.openUrl === 'string' && todoist.openUrl ? todoist.openUrl : 'https://app.todoist.com/app/today',
    },
    {
      id: 'apple-reminders',
      name: 'Apple Reminders',
      note: appleNote,
      platform: 'darwin',
      supported: appleSupported,
      available: appleAvailable,
      connected: appleConnected,
      state: appleState,
      connectedSummary: appleSummary,
      connectAction: appleAvailable && appleState !== 'restricted' ? 'apple-reminders-connect' : null,
      connectMode: appleAvailable ? 'native' : 'unavailable',
      disconnectAction: appleConnected ? 'apple-reminders-disconnect' : null,
      error: typeof apple.error === 'string' ? apple.error : '',
      openUrl: '',
    },
  ];
}
