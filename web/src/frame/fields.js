import { countResults } from './find/views.js';
import { agentForms } from '../places/agents/actions.js';
import { algorithmForms } from '../places/algorithm/actions.js';
import { askForms, enterInAsk, escapeInAskBar } from '../places/ask/actions.js';
import { briefChanges } from '../places/brief/settings.js';
import { mailSettingChanges } from '../places/mail/settings.js';
import { calendarChanges, calendarForms, calendarTyping } from '../places/calendar/actions.js';
import { calendarSettingsChanges } from '../places/calendar/settings.js';
import { feedForms } from '../places/feed/actions.js';
import { bindComposeFiles, composeChanges, composeTyping, keyInCompose } from '../places/mail/composeActions.js';
import { progressChanges, progressForms } from '../places/progress/actions.js';
import { projectsPageChanges } from '../places/projects/store.js';
import { bindJournalFiles, journalChanges, journalForms } from '../places/journal/actions.js';
import { knowledgeForms } from '../places/knowledge/actions.js';
import { workChanges, workForms } from '../places/work/actions.js';
import { messageChanges, messageForms } from '../places/messages/actions.js';
import { sessionChanges } from '../places/sessions/actions.js';
import { taskAppsChanges, taskAppsForms } from '../places/taskApps/actions.js';
import { remindersChanges, remindersForms } from '../places/reminders/actions.js';
import { trackingForms } from '../places/tracking/actions.js';
import { peopleChanges } from '../places/algorithm/peopleActions.js';
import { goalsForms, goalsTyping } from '../places/algorithm/goalsActions.js';
import { ruleForms } from '../places/algorithm/ruleActions.js';
import { tasteForms } from '../places/algorithm/tasteActions.js';
import { savedChanges, savedForms, saveTypedNote } from '../places/saved/actions.js';
import { settingsChanges, settingsForms } from '../places/settings/actions.js';
import { startChanges, startForms } from '../places/start/actions.js';
import { panelForms } from '../panel/actions.js';
import { panelSettingsChanges, panelSettingsForms } from '../panel/settings.js';
import { previewScrub } from '../player/views.js';
import { shareTyping } from '../places/share/actions.js';
import { socialTyping } from '../places/social/actions.js';

const FORMS = { ...agentForms, ...savedForms, ...algorithmForms, ...ruleForms, ...tasteForms, ...goalsForms, ...settingsForms, ...panelForms, ...panelSettingsForms, ...calendarForms, ...feedForms, ...progressForms, ...journalForms, ...knowledgeForms, ...workForms, ...messageForms, ...askForms, ...startForms, ...taskAppsForms, ...remindersForms, ...trackingForms };
const CHANGES = {
  'ask-review-date': ({ el }) => {
    const button = el.form?.ownerDocument.querySelector(`button[form="${CSS.escape(el.form.id)}"]`);
    if (button) button.disabled = !el.value;
  },
  'feed-type': ({ store, el }) => store.setSection(el.value),
  ...settingsChanges,
  ...briefChanges,
  ...mailSettingChanges,
  ...calendarChanges,
  ...calendarSettingsChanges,
  ...panelSettingsChanges,
  ...progressChanges,
  ...projectsPageChanges,
  ...composeChanges,
  ...journalChanges,
  ...workChanges,
  ...messageChanges,
  ...sessionChanges,
  ...startChanges,
  ...peopleChanges,
  ...savedChanges,
  ...taskAppsChanges,
  ...remindersChanges,
  'pod-scrub'({ store, el }) {
    delete el.dataset.dragging;
    if (store.getState().isServerMode) store.seekPodcast(el.dataset.id, Number(el.value));
  },
};
const TYPING = {
  ...socialTyping,
  ...shareTyping,
  ...calendarTyping,
  ...composeTyping,
  ...goalsTyping,
  'find-input': ({ store, el }) => store.typeInFind(el.value),
  'settings-search': ({ store, el }) => store.setSettingsQuery(el.value),
  'search-input': ({ store, el }) => store.setQuery(el.value),
  'transcript-search-input': ({ store, el }) => store.setTranscriptQuery(el.value),
  'glance-clock-input': ({ store, el }) => store.typeClockQuery(el.value),
  'customization-json-input': ({ store, el }) => store.setCustomizationDraft(el.value, { silent: true }),
};

/** For the table of what an agent may fill in. See agent/table.js. */
export const FORM_NAMES = Object.keys(FORMS);
export const CHANGE_NAMES = Object.keys(CHANGES);
export const TYPING_NAMES = Object.keys(TYPING);

/** The text field keeps the focus, the arrows choose a result. */
function moveInFind(event, store, root) {
  const { index } = store.getState().find;
  const total = countResults(store.getState());
  const next = { ArrowDown: index + 1, ArrowUp: index - 1 }[event.key];
  if (next !== undefined && total) {
    event.preventDefault();
    store.chooseInFind((next + total) % total);
    root.querySelector('.find-row.is-current')?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    if (event.metaKey || event.ctrlKey) return store.askForHelp();
    const take = () => {
      const row = root.querySelector('.find-row.is-current');
      if (!row) return;
      // A click made here says nothing of the keys that were held, nor that a person pressed them.
      if (event.isTrusted && !event.shiftKey) row.dataset.send = 'yes';
      row.click();
      delete row.dataset.send;
    };
    // The answer to what was just typed can be on its way.
    const waiting = store.whenFound();
    if (waiting) void waiting.then(() => store.getState().find.isOpen && take());
    else take();
  }
}

/** From the search field down to the results of Settings and back. The space bar switches what is on or off, and opens the rest. */
function moveInResults(event, root) {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
  const field = document.getElementById('settings-search');
  const stops = [field, ...root.querySelectorAll('.setting-open')];
  const at = stops.indexOf(event.target);
  const isField = event.target === field;
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step) {
    event.preventDefault();
    const next = stops[at + step];
    next?.focus();
    next?.closest('.setting')?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter' && isField) {
    event.preventDefault();
    stops[1]?.click();
  } else if (event.key === ' ' && !isField) {
    event.preventDefault();
    (event.target.closest('.setting').querySelector('.switch') || event.target).click();
  }
}

function moveInTabs(event) {
  const tabs = [...event.target.closest('[role="tablist"]').querySelectorAll('[role="tab"]')];
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  const target = { Home: 0, End: -1, ArrowRight: index + 1, ArrowLeft: index - 1 }[event.key];
  const next = tabs.at(target % tabs.length);
  next.click();
  const focus = () => (next.isConnected ? next : document.getElementById(next.id))?.focus();
  focus();
  // The page is drawn in a microtask after the change (state/store.js). Another view of the panel has its own tabs.
  queueMicrotask(focus);
}

/** Forms by their id, fields that act at once by their `data-action`, and text that is followed while it is typed. */
export function bindFields(root, context) {
  const { store } = context;
  bindComposeFiles(root, store);
  bindJournalFiles(root, store);
  root.addEventListener('input', ({ target: el }) => {
    if (el.dataset.action === 'pod-scrub') {
      if (store.getState().isServerMode) previewScrub(el);
      else store.seekPodcast(el.dataset.id, Number(el.value));
    } else if (el.id?.startsWith('brief-reply-') && el.dataset.draft) {
      // A reply written in the Brief is kept as it is typed, so leaving the Brief does not lose it.
      store.typeInReply(el.dataset.draft, el.value);
    } else TYPING[el.id]?.({ ...context, root, el });
  });
  root.addEventListener('change', ({ target: el }) => CHANGES[el.dataset.action]?.({ ...context, root, el }));
  root.addEventListener('submit', (event) => {
    const submit = FORMS[event.target.id] || FORMS[event.target.dataset?.form];
    if (!submit) return;
    event.preventDefault();
    submit({ ...context, root, event, form: event.target });
  });
  root.addEventListener('keydown', (event) => {
    if (event.target.id === 'find-input') return moveInFind(event, store, root);
    if (event.target.id === 'glance-clock-input') {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        return void store.closeWidgetInline();
      }
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.isComposing) {
        const total = root.querySelectorAll('.widget-clock-match').length;
        if (total) {
          event.preventDefault();
          store.moveClockChoice(event.key === 'ArrowDown' ? 1 : -1, total);
        }
        return;
      }
    }
    if (event.key === 'Escape' && event.target.closest?.('form[data-form="glance-countdown-form"]')) {
      event.preventDefault();
      event.stopPropagation();
      return void store.closeWidgetInline();
    }
    if (escapeInAskBar(event, store, root) || enterInAsk(event) || keyInCompose(event, store)) return;
    if (event.target.matches('#settings-search, .setting-open')) return moveInResults(event, root);
    if (event.target.closest('[role="tablist"]') && /^(ArrowLeft|ArrowRight|Home|End)$/.test(event.key)) return void moveInTabs(event);
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && saveTypedNote(root, event.target)) event.preventDefault();
  });
}
