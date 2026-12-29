/**
 * Registry of outside task app providers.
 * Adding Google Tasks, Microsoft To Do, TickTick, Things or Apple Reminders adds one provider file here.
 */
import { createAppleRemindersProvider } from './apple-reminders.mjs';
import { createTodoistProvider } from './todoist.mjs';

export function createTaskProviders({
  dataDir = '',
  fetchFn,
  todoistOrigin,
  todoistHttpsOnly,
  platform = process.platform,
  appleRemindersBundlePath,
  appleRemindersSocketPath,
  appleRemindersAvailable,
  appleRemindersLaunchHelper,
  appleRemindersSendCommand,
} = {}) {
  const todoist = createTodoistProvider({
    fetchFn,
    ...(todoistOrigin ? { origin: todoistOrigin } : {}),
    ...(todoistHttpsOnly !== undefined ? { httpsOnly: todoistHttpsOnly } : {}),
  });

  const appleReminders = createAppleRemindersProvider({
    dataDir,
    platform,
    ...(appleRemindersBundlePath !== undefined ? { bundlePath: appleRemindersBundlePath } : {}),
    ...(appleRemindersSocketPath !== undefined ? { socketPath: appleRemindersSocketPath } : {}),
    ...(appleRemindersAvailable !== undefined ? { available: appleRemindersAvailable } : {}),
    ...(appleRemindersLaunchHelper ? { launchHelper: appleRemindersLaunchHelper } : {}),
    ...(appleRemindersSendCommand ? { sendCommand: appleRemindersSendCommand } : {}),
  });

  return {
    todoist,
    appleReminders,
    byId: new Map([
      ['todoist', todoist],
      ['apple-reminders', appleReminders],
    ]),
  };
}
