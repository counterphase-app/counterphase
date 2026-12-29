/**
 * Thin Setup adapter over the shared task-app provider registration (`places/taskApps/providers.js`).
 * Both Settings and Setup ("Reminders and tasks") render from `taskAppProviders(state)`.
 */
import { taskAppProviders } from '../taskApps/providers.js';

/** Task-app providers shown on Setup Screen 2: supported on this platform and available in this build. @param {any} state */
export function availableReminderProviders(state) {
  return taskAppProviders(state).filter((provider) => provider.supported && provider.available);
}

/** Connected task-app providers with their non-empty summary strings. @param {any} state */
export function connectedReminderProviders(state) {
  return availableReminderProviders(state)
    .filter((provider) => provider.connected)
    .map((provider) => ({
      provider,
      summary: String(provider.connectedSummary || 'Connected').trim(),
    }));
}
