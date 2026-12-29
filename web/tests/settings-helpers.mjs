/** The demo, and a state in which every setting has something to do. */
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { createStore } from '../src/state/store.js';

export async function openDemoStore() {
  const store = createStore(createDemoAdapter(), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  return store;
}

/** A state in which every setting has something to do. */
export function everything(state) {
  return {
    ...state, isServerMode: true, isReadOnly: false, canCustomizeLayout: true, less: ['golf'], interests: ['boats'], canUndoCustomization: true,
    chosen: { modules: [{ id: 'mail', on: true }], sources: { mail: 1 } },
    keep: { ...state.keep, limits: { mailDays: 7, feedDays: 7 } },
    items: [...state.items, { ...state.items[0], id: 'hidden', hiddenBy: { id: 'r', label: 'Never golf' } }],
    rules: { list: [{ id: 'r', at: 1, origin: 'words', effect: 'never', label: 'Never golf' }, { id: 'c', at: 1, origin: 'click', effect: 'less', label: 'Less of golf' }], felt: {}, proposals: [], waiting: 0 },
    reminders: { open: [], done: [], lists: [{ name: 'Reminders', isShown: true }], suggestions: [] },
    calendar: { ...state.calendar, version: 1, calendars: ['a', 'b'].map((id) => ({ id, account: 'x', kind: 'dav', name: id, canWrite: true, tone: 'green', isShown: true })) },
    server: { ...state.server, updates: { applicable: true, enabled: true, intervalHours: 6, currentVersion: '0.4.1', availableVersion: null, notesUrl: null, lastCheckedAt: null, checking: false, dismissed: false, showBanner: false }, people: { mode: 'on', pauseUntil: null, agentAccess: 'none', count: 2, suggestions: 0 }, work: { today: '2026-12-14', zone: 'UTC', tasks: [], projects: [], isShared: false, isUsed: false, hasTasks: false, counts: {} }, sessions: { sources: { claude: false, codex: false }, reminderMinutes: 15, reminderOptions: [0, 5, 15, 30, 60], canRevealFolder: true, checkedAt: 0, sessions: [] }, journal: { enabled: true, window: 'all', showPrompt: true, shareWithAgent: false, todayPrompt: 'What caught your attention today?', entries: [] }, knowledge: { folder: '', isAvailable: false, isObsidian: false, vaultName: '', warnedPrivate: false, pendingCount: 0, saved: {} }, agents: { list: [{ id: 'a', name: 'Codex', program: 'Codex', place: '~/.codex', state: 'approved', isMuted: false, since: 1, approvedAt: 1, lastUsedAt: 1 }] }, phone: { state: 'off' }, socialActions: {}, ask: { memory: true, working: 0, total: 0 }, x: { enabled: false, hasKey: true, budget: { month: '2026-12', runs: 0 } }, speech: { state: 'missing', bytes: 1 }, ai: { state: 'ready', mode: 'background', dailyItems: 60, agentSortingBudget: 24, replacesSeen: true, label: 'Claude Code', localLabels: { off: false, counts: { work: 2, family: 1, money: 1, health: 0, unknown: 0 }, total: 4, rulesCount: 1, hasLocalModel: false }, usage: { ais: [{ id: 'claude', label: 'Claude Code', kind: 'plan', today: { calls: 1 }, month: { calls: 1 } }], uses: [] } }, mail: { accounts: 1, needAttention: 0, list: [{ source: 'mail:a', label: 'Home', ai: 'agent', aiAnswered: true, state: 'ok' }] }, layout: { versions: [], suggestions: [] }, checks: [], brief: { choices: { name: '', greeting: 'warm', days: [], birthday: '', place: null, unit: 'c', clocks: [], countdowns: [], tree: null, feedGrouping: 'groups' } } },
  };
}
