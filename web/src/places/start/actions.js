import { parseUsageLevelKey } from '../../shared/agentFirst.js';
import { playOpening } from './opening.js';
import { accountUseOf, endOf, sourcesOn } from './model.js';
import { OPML_TYPES, pickFile } from '../../shared/pickFile.js';
import { openSignInTab } from '../settings/signInWith.js';

/** Start Counterphase and go straight into the Brief or the Feed (with priorities an earlier page kept saved deterministically, zero model calls). */
async function openFeedFromSetup({ store, hooks }) {
  const { start, server } = store.getState();
  const text = String(start.priorityText ?? '').trim();
  if (text) {
    if (server?.ai) {
      const feeds = sourcesOn(store.getState().start).map(({ url, title }) => ({ url, title: title || '' }));
      if (!(await store.confirmGoal({ text, feeds, silent: true }))) return;
    }
  }
  const latest = store.getState().start;
  if (!latest.hasBegun) {
    const ok = await store.beginStart({ isWithoutAi: Boolean(latest.withoutAi) });
    if (!ok) return;
  }
  hooks.refreshServer?.();
  await store.finishStart({ target: endOf(latest) });
}

/** One-screen agent-proposal flow or direct begin. */
async function begin({ store, hooks }, how) {
  if (!(await store.beginStart(how))) return;
  hooks.refreshServer?.();
  if (store.getState().start.isAgain || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return void store.finishStart({ target: 'feed' });
  await playOpening({ onCovered: () => void store.finishStart({ target: 'feed' }), isReady: () => !store.getState().start.isOpen && store.getState().items.length > 0 });
}

export const startActions = {
  'start-retry': ({ store }) => void store.readStart(),
  'start-skip-ai': ({ store }) => void store.nextStep({ withoutAi: true }),
  'start-next': ({ store }) => void store.nextStep(),
  'start-back': ({ store }) => void store.previousStep(),
  'start-steps': ({ store }) => void store.goStepByStep(),
  'start-take': ({ store }) => void store.takeSuggestion(),
  'start-part': ({ store, id, el }) => {
    if (!el.hasAttribute('data-account-part')) return store.togglePart(id);
    const use = accountUseOf(store.peek().start);
    store.setStartAccountUse({ ...use, [id]: !use[id] });
  },
  'start-more': ({ store }) => store.showAllTopics(),
  'start-topic': ({ store, id }) => store.toggleStartTopic(id),
  'start-suggest': ({ store }) => {
    store.showSuggestions();
    store.openStartPage('list');
  },
  'start-page': ({ store, id }) => store.openStartPage(id || ''),
  'start-account-agent': ({ store }) => store.setStartAccountAgent(!store.peek().start.accountAgent),
  'start-account-shared': ({ store, id, el }) => void store.setStartAccountPrivacy(id, el.getAttribute('aria-checked') === 'true' ? 'none' : 'agent'),
  'start-app-password': ({ store }) => store.useStartAppPassword(),
  'start-starter': ({ store, id }) => store.toggleStarter(id),
  'start-apple-connect': async ({ store }) => {
    if (await store.connectAppleReminders({ isPrivate: !store.peek().start.accountAgent })) store.showConnected({ from: 'mail-apple-reminders' });
  },
  'start-todoist-test': ({ store, root }) => {
    const input = root.querySelector('#start-todoist-token');
    const token = input?.value?.trim() || '';
    void store.testTodoist(token);
  },
  // The tab opens now, while the click counts: a browser blocks one that opens after waiting for the server.
  'start-sign-in': ({ store, id }) => void store.signInFromStart(id, openSignInTab()),
  'start-sign-in-stop': ({ store }) => store.stopStartSignIn(),
  'start-pick': ({ store, id }) => {
    const [role, choice] = id.split(':');
    void store.pickStartRole(role, choice);
  },
  'start-mark': ({ store, id }) => {
    const [role, choice] = id.split(':');
    store.markStartRole(role, choice);
  },
  'start-use-setup': ({ store }) => void store.useStartSetup(),
  'start-all-sources': ({ store }) => store.showAllSources(),
  'start-import': ({ store }) => pickFile(OPML_TYPES, (file) => {
    // What the file brought is on this page, and so is what was wrong with it.
    store.openStartPage('follow');
    void store.importToStart(file);
  }),
  'start-source': ({ store, id }) => store.toggleStartSource(id),
  'start-location': ({ store, id }) => store.chooseStartLocation(id),
  'start-model': ({ store, id }) => void store.chooseStartModel(Number(id)),
  'start-remove-priority': async ({ store, id }) => {
    const [key, index] = id.split(':');
    const original = store.getState().goals?.preview?.goal;
    if (!original || !['topics', 'people', 'sources'].includes(key) || !original[key]?.[index]) return;
    const goal = { ...original, [key]: original[key].filter((_, entry) => entry !== Number(index)) };
    if (!goal[key].length) delete goal[key];
    if (key === 'people' && !goal.people) {
      delete goal.exceptions;
      if (goal.brief) {
        const { friendsPlaces, ...rest } = goal.brief;
        goal.brief = rest;
      }
    }
    if (![goal.topics, goal.people, goal.sources, Object.keys(goal.brief || {}), Object.keys(goal.weights || {})].some((entries) => entries?.length)) {
      store.discardGoalPreview();
      await store.keepStartPriorityGoal(null);
      return;
    }
    if (await store.previewGoal({ goal })) await store.keepStartPriorityGoal(store.getState().goals.preview.goal);
  },
  'start-discard-priorities': ({ store }) => {
    store.discardGoalPreview();
    void store.keepStartPriorityGoal(null);
  },
  'start-save-priorities': async (context) => {
    if (await context.store.confirmGoal()) await begin(context, { isWithoutAi: !context.store.getState().start.ai?.chosen });
  },
  // Prepare Brief with priorities typed but not yet read: they are read and saved first, never lost on the way.
  'start-prepare': async (context) => {
    const { store } = context;
    const text = String(store.getState().start.priorityText ?? '').trim();
    if (text) {
      await store.keepStartPriorities(text);
      store.setGoalInput(text);
      if (!(await store.previewGoal({ text })) || !(await store.confirmGoal())) return;
    }
    await begin(context, { isWithoutAi: !store.getState().start.ai?.chosen });
  },
  'start-open-feed': (context) => void openFeedFromSetup(context),
  // Nothing to add, or no network: the app opens empty and says how to add sources.
  'start-skip-sources': (context) => void openFeedFromSetup(context),
  'start-open-mail': async ({ store }) => { if (await store.finishStart({ target: 'mail' })) store.setSection('mail'); },
  'start-look-again': ({ store }) => void store.readStartAi(),
  'start-ai-settings': ({ store, hooks }) => {
    store.chooseStartLocation('cloud');
    hooks.openAi?.('setup-keys');
  },
  'start-begin': (context) => void begin(context),
  'start-without-ai': (context) => void begin(context, { isWithoutAi: true }),
  'start-finish': ({ store }) => void store.finishStart({ target: 'today' }),
  'start-close': ({ store }) => void store.finishStart({ target: '' }),
  'first-read': ({ store }) => store.closeFirst(),
  'open-first-brief': ({ store }) => store.openFirstBrief(),
  'dismiss-first-brief-bar': ({ store }) => store.dismissFirstBriefBar(),
};

async function add({ store, form }) {
  const field = form.querySelector('input');
  if (await store.addToStart(field.value)) field.value = '';
  field.focus();
}

export const startForms = {
  'start-add': add,
  'start-todoist-connect': async ({ store, form }) => {
    const input = form.elements.token;
    const token = input?.value?.trim() || '';
    if (!token) return;
    const ok = await store.connectTodoist(token, { isPrivate: !store.peek().start.accountAgent });
    if (ok) {
      if (input) input.value = '';
      store.showConnected({ from: 'mail-todoist' });
    }
  },
  'start-priorities': async ({ store, form }) => {
    const text = form.elements.priorities.value;
    await store.keepStartPriorities(text);
    store.setGoalInput(text);
    const feeds = sourcesOn(store.getState().start).map(({ url, title }) => ({ url, title: title || '' }));
    if (await store.previewGoal({ text, feeds })) await store.keepStartPriorityGoal(store.getState().goals.preview.goal);
  },
};
export const startChanges = {
  'start-account-privacy': ({ store, el }) => void store.setStartAccountPrivacy(el.dataset.id, el.value),
  'start-subscription-pause': ({ store, el }) => store.setStartSubscriptionPause(Number(el.value)),
  'start-work-consent': ({ store, el }) => store.setStartWorkConsent(el.checked),
  'start-agent-consent': ({ store, el }) => store.setStartAgentConsent(el.checked),
  'start-main-model': ({ store, el }) => store.chooseStartModel(Number(el.dataset.id), el.value),
  'start-role': ({ store, el }) => store.chooseStartRole(el.dataset.role, el.value ? Number(el.value.split(':')[0]) : -1, el.selectedOptions?.[0]?.dataset.model),
  'start-experience-limit': ({ store, el }) => store.setStartExperience(el.value === 'usage' ? null : Number(el.value)),
  'start-automatic-limit': ({ store, el }) => store.chooseStartUsage(parseUsageLevelKey(el.value)),
};
