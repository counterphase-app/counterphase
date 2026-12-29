import { overflowEntries } from '../reader/toolbar.js';
import { panelActions } from '../panel/actions.js';
import { agentActions } from '../places/agents/actions.js';
import { algorithmActions } from '../places/algorithm/actions.js';
import { goalsActions } from '../places/algorithm/goalsActions.js';
import { peopleActions } from '../places/algorithm/peopleActions.js';
import { ruleActions } from '../places/algorithm/ruleActions.js';
import { tasteActions } from '../places/algorithm/tasteActions.js';
import { takeAskRow } from '../places/ask/find.js';
import { askActions, focusAsk } from '../places/ask/actions.js';
import { briefActions } from '../places/brief/actions.js';
import { calendarActions } from '../places/calendar/actions.js';
import { calendarSettingsActions } from '../places/calendar/settings.js';
import { feedActions } from '../places/feed/actions.js';
import { keepActions } from '../places/keep/actions.js';
import { mailActions } from '../places/mail/actions.js';
import { composeActions } from '../places/mail/composeActions.js';
import { progressActions } from '../places/progress/actions.js';
import { projectsPageActions } from '../places/projects/store.js';
import { journalActions } from '../places/journal/actions.js';
import { knowledgeActions } from '../places/knowledge/actions.js';
import { focusKeepActions } from '../reader/focus/keep.js';
import { workActions } from '../places/work/actions.js';
import { messageActions } from '../places/messages/actions.js';
import { sessionActions } from '../places/sessions/actions.js';
import { taskAppsActions } from '../places/taskApps/actions.js';
import { remindersActions } from '../places/reminders/actions.js';
import { trackingActions } from '../places/tracking/actions.js';
import { shareActions } from '../places/share/actions.js';
import { socialActions } from '../places/social/actions.js';
import { savedActions } from '../places/saved/actions.js';
import { startActions } from '../places/start/actions.js';
import { settingsActions } from '../places/settings/actions.js';
import { whatItDoesActions } from '../places/whatItDoes/actions.js';
import { playerActions } from '../player/actions.js';
import { readerActions } from '../reader/actions.js';
import { moreActions } from '../reader/more.js';
import { dictationActions } from '../shared/dictation/settings.js';
import { isNarrow } from '../shared/widths.js';
import { itemClicks } from '../shared/itemClicks.js';
import { moreLessActions } from '../shared/moreLess/actions.js';
import { COMMANDS } from './find/commands.js';
import { openResult } from './find/open.js';
import { takeXRow } from './find/x.js';
import { focusSetting } from './focus.js';
import { openMenuFor } from './menus.js';
import { openMenu } from '../shared/menu.js';

/** Every folder says what its own `data-action`s do: `({ store, hooks, el, id, event, root }) => void`. */
const ACTIONS = {
  'back-to-playing'({ store, root, id }) {
    store.openInPlace(id, { isNarrow: isNarrow() });
    const reader = root.querySelector('.detail-col');
    if (reader) reader.scrollTop = 0;
  },
  nav({ store, el }) {
    if (el.dataset.mediaKind) store.setMediaKind(el.dataset.mediaKind);
    store.setSection(el.dataset.section);
  },
  'toggle-sidebar': ({ store }) => store.toggleSidebar(),
  'open-find': ({ store }) => store.openFind(),
  'close-find': ({ store, el, event }) => isInside(el, event) || store.closeFind(),
  'take-result'({ store, hooks, el, id, root, event }) {
    const { act } = el.dataset;
    // A person's click says whether Shift was held. For the Return key the field says it, see fields.js.
    const send = event?.isTrusted ? !event.shiftKey : el.dataset.send === 'yes';
    if (act === 'ask-help') return store.askForHelp();
    if (act === 'stop-help') return store.stopHelp();
    if (takeXRow({ store, act, id, root })) return undefined;
    if (takeAskRow({ store, act, id, focus: focusAsk, send })) return store.closeFind();
    const result = act === 'open-found' ? store.findResult(id) : null;
    store.closeFind();
    if (act === 'nav') store.setSection(el.dataset.section);
    else if (act === 'command') COMMANDS.find((command) => command.id === id)?.run({ store, hooks });
    else if (act === 'open-setting') {
      store.openSetting(id);
      focusSetting(id);
    } else if (result) void openResult({ store, isNarrow: isNarrow() }, result);
    return undefined;
  },
  'drop-filter'({ store, root, id }) {
    store.dropFilter(id);
    root.querySelector('#find-input')?.focus();
  },
  'toggle-filter'({ store, root }) {
    const { view, query } = store.getState();
    store.showFilter(!(view.hasFilter || query));
    root.querySelector('#search-input')?.focus();
  },
  'fold-group': ({ store, id }) => store.toggleFold(id),
  'show-whole': ({ store, id }) => store.showWhole(id),
  'set-overall-amount': ({ store, el }) => store.setOverallAmount(el.dataset.amount),
  'set-density': ({ store, el, id }) => store.setDensity(id, el.dataset.density),
  'open-menu'(context) {
    const { el } = context;
    const runOverflow = (button, event) => {
      if (button.isConnected && !button.disabled) ACTIONS[button.dataset.action]?.({ ...context, el: button, anchor: el, event, id: button.dataset.id });
    };
    if (el.hasAttribute('data-mail-reply-menu')) {
      return openMenu(el, overflowEntries(el, null, runOverflow, { reply: true }), 'Reply options');
    }
    return openMenuFor({ ...context, runOverflow });
  },
  'filter-status': ({ store, el }) => {
    const { status } = el.dataset;
    if (status === 'saved' && store.getState().section !== 'feed') store.goTo({ section: 'feed', status });
    else store.setStatusFilter(status);
  },
  'clear-search': ({ store }) => store.setQuery(''),
  'toggle-shortcuts': ({ store }) => store.toggleShortcuts(),
  'open-shortcuts-settings'({ store }) {
    store.toggleShortcuts(false);
    store.openSetting('shortcuts.keys');
  },
  'switch-look': ({ store }) => store.switchLook(),
  'close-shortcuts': ({ store, el, event }) => isInside(el, event) || store.toggleShortcuts(false),
  'return-to-demo': ({ store }) => void store.returnToDemo(),
  'dismiss-snapshot-error': ({ store }) => store.clearSnapshotError(),
  'live-refresh': ({ store, hooks }) => (hooks.refreshLive ? hooks.refreshLive() : void store.refreshLiveSnapshot()),
  'live-disconnect': ({ store, hooks }) =>
    void (hooks.disconnectLive ? hooks.disconnectLive() : store.disconnectLiveReader({ notifyBridge: true, reason: 'user_disconnected' })),
  'retry-sorting': ({ store, el, id }) => void store.retrySorting(el.dataset.kind, id === 'sort-today'),
  'sort-now': ({ store, el }) => void store.sortNow(el.dataset.kind),
  'x-retry': ({ store }) => void store.retryX(),
  'section-refresh': ({ store, el }) => void store.refreshSection(el.dataset.section),
  'server-refresh': ({ hooks }) => hooks.refreshServer?.(),
  'connectivity-retry': ({ hooks }) => hooks.retryConnectivity?.(),
  'account-reconnect': ({ hooks, el, id }) => hooks.reconnectAccount?.({ id, type: el.dataset.type || 'mail', label: el.dataset.label || '', aiAnswered: el.dataset.answered === 'yes' }),
  'account-retry': ({ hooks, el, id }) => hooks.retryAccount?.({ id, type: el.dataset.type || 'mail' }),
  'dismiss-ai-banner': ({ store, id }) => store.dismissAiBanner(id),
  'update-show-command': ({ store }) => store.toggleUpdateCommand(),
  'update-copy': ({ store }) => void store.copyUpdateCommand(),
  'update-later': ({ store }) => void store.dismissUpdateLater(),
  'update-check': ({ store }) => void store.checkForUpdates(),
  'report-problem-open': ({ store }) => void store.openReportProblem(),
  'report-problem-close': ({ store }) => store.closeReportProblem(),
  'report-problem-copy': ({ store }) => void store.copyReportProblem(),
  'report-problem-save': ({ store }) => store.saveReportProblem(),
  'reload-page': ({ hooks }) => void hooks.reloadPage?.(),
  ...itemClicks,
  ...moreLessActions,
  ...panelActions,
  ...briefActions,
  ...feedActions,
  ...algorithmActions,
  ...mailActions,
  ...composeActions,
  ...ruleActions,
  ...tasteActions,
  ...peopleActions,
  ...goalsActions,
  ...calendarActions,
  ...calendarSettingsActions,
  ...savedActions,
  ...settingsActions,
  ...whatItDoesActions,
  ...agentActions,
  ...keepActions,
  ...startActions,
  ...readerActions,
  ...moreActions,
  ...playerActions,
  ...dictationActions,
  ...askActions,
  ...progressActions,
  ...projectsPageActions,
  ...journalActions,
  ...knowledgeActions,
  ...focusKeepActions,
  ...workActions,
  ...messageActions,
  ...sessionActions,
  ...taskAppsActions,
  ...remindersActions,
  ...trackingActions,
  ...socialActions,
  ...shareActions,
};

/** For the table of what an agent may press. See agent/table.js. */
export const ACTION_NAMES = Object.keys(ACTIONS);

/** These take the person to another item or place. */
const GOES_ELSEWHERE = new Set(['open-ask-source', 'open-setting', 'open-proposal', 'ask-rule']);

/**
 * Ask beside the text in Focus asks before it goes elsewhere. A new tab leaves Focus as it is.
 * @returns {'elsewhere' | 'here' | ''}   'here': to the item that is being read, so there is nothing to do
 */
function fromFocusAsk(store, el, event) {
  if (!GOES_ELSEWHERE.has(el.dataset.action) || !el.closest('.focus-ask') || event.metaKey || event.ctrlKey) return '';
  return el.dataset.action === 'open-ask-source' && el.dataset.id === store.getState().selectedId ? 'here' : 'elsewhere';
}

/** A dialog closes by its backdrop, but not by a click inside the dialog itself. */
export const isInside = (backdrop, event) => backdrop.matches('.modal-backdrop, .overlay, .find') && event.target !== backdrop;

export function bindActions(root, context) {
  root.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el) return;
    if (el.matches?.('a[href^="#"]')) event.preventDefault?.();
    const act = () => ACTIONS[el.dataset.action]?.({ ...context, root, el, id: el.dataset.id, event });
    const goes = fromFocusAsk(context.store, el, event);
    if (!goes) return void act();
    event.preventDefault?.();
    if (goes === 'elsewhere') context.store.askToLeaveFocus(act);
  });
}
