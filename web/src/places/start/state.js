/**
 * The setup: step by step, or on one screen with what an agent suggested. The server keeps every choice, so a reload, another tab or
 * a new link goes on at the same place. Nothing is followed before the person starts.
 */
import { runIt } from '../../shared/reopen.js';
import { subscriptionModel, canRecommendModel, recommendedSorter, choiceForOption, sortingOptions, sameModelProvider } from '../../shared/modelChoices.js';
import { signInWith, SIGN_IN_PARTS } from '../settings/signInWith.js';
import { connectedReminderProviders } from './reminderProviders.js';
import { accountUseOf, FEED_PARTS, plural, sourcesOn, sameIn, startersOf, stepBeside, suggestionsOf, withoutThose, connectedMailAccounts, setupLimits, modelLocation, needsAgentConsent, workNeedsAgentConsent, WORK_ACCESS_NOTE, SUBPAGES, shownStep, subpageOf, roleRows, sameChoice, setupOf, ROLE_KEYS } from './model.js';

const toggled = (list, one) => (list.includes(one) ? list.filter((entry) => entry !== one) : [...list, one]);

/** What was said about the last source, once another one came in. */
const NOTHING_SAID = { lookupProblem: '', importSaid: '', importProblem: '' };

/** Counterphase stopped, or this page lost its access. The server keeps what was chosen, so starting it again goes on at the same place. */
const isLostConnection = (err) => ['unreachable', 'access_denied'].includes(err?.code);
const inPlainWords = (err, command) => {
  if (!isLostConnection(err)) return err.message;
  const again = `${err.message} Ask your agent to open Counterphase again, or ${runIt(command)}`;
  return err.code === 'unreachable' ? `${again}\nYour earlier choices are kept.` : again;
};

const NO_USE = { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: false };

export function startSlice(core) {
  const { state, own } = core;
  Object.assign(state, {
    firstBriefPreparation: core.prefs.get('firstBriefPreparation', 0),
    firstBriefBarDismissed: Boolean(core.prefs.get('firstBriefBarDismissed', false)),
    firstBriefOpened: Boolean(core.prefs.get('firstBriefOpened', false)),
    firstBriefShortcutsSeen: Boolean(core.prefs.get('firstBriefShortcutsSeen', false)),
    firstBriefBarJustDismissed: false,
    start: {
      isOpen: false,
      isReady: false,
      isConnecting: false,
      isBusy: false,
      isLookingUp: false,
      isImporting: false,
      problem: '',
      /** The problem is that the server can't be reached. The page looks again by itself and offers Try again. */
      isLost: false,
      lookupProblem: '',
      isAgain: false,
      /** After it, what was chosen counts. The person can still go back. */
      hasBegun: false,
      way: /** @type {'steps' | 'one'} */ ('steps'),
      step: 'welcome',
      /** A page inside the step, such as other ways to connect a model. Only this page knows it. */
      subpage: '',
      modelLocation: null,
      use: NO_USE,
      topics: /** @type {{ label: string, feeds: { url: string, title: string, module: string }[] }[]} */ ([]),
      /** What they follow already, when they go through it again. */
      followed: /** @type {string[]} */ ([]),
      /** A suggestion that came while the person was choosing. */
      hasNewer: false,
      /** Addresses that an agent put on the page. @type {string[]} */
      agentSources: [],
      /** The starter sets, by the label of their topic. @type {{ label: string, name: string }[]} */
      starters: [],
      /** The sets that the person added, by label, each with the addresses that only a set brought. @type {Record<string, string[]>} */
      starterSets: {},
      showsAll: false,
      /** The suggested sites stand there only when the person asks for them. */
      showsSuggestions: false,
      showsAllSources: false,
      /** What came of the file of a feed reader. */
      importSaid: '',
      importProblem: '',
      /** Topics that are on, topics that were named and so stand first, sources added by name, and sources switched off. */
      chosen: [], named: [], added: [], off: [],
      newest: /** @type {Record<string, { title: string, at: number }[] | null>} */ ({}),
      /** Why a password or a key can't be kept on this computer, and '' when it can. */
      keepProblem: '',
      ai: /** @type {null | { options: { label: string, choice: any }[], unusable: string[], programProblem?: string | null, main: any, chosen: any }} */ (null),
      subscriptionPausePercent: null,
      /** The agent whose link opened this page. The person can grant it access. */
      openedBy: /** @type {null | { id: string, name: string }} */ (null),
      workScope: /** @type {'new_chats' | 'when_asked' | 'off'} */ ('off'),
      workConsentFromChat: false,
      needsAgentConsent: false,
      missed: /** @type {string[]} */ ([]),
      /** What the Brief asks for, because it was skipped, until the person answers. */
      asks: /** @type {string[]} */ ([]),
      asksAccounts: false,
      mail: /** @type {null | { accounts: number, needAttention: number }} */ (null),
      calendar: /** @type {null | { accounts: number, needAttention: number }} */ (null),
      /** The switch “Let my agent read this account” of the account being connected. Off until the person turns it on. */
      accountAgent: false,
      /** Google with an app password, although signing in on Google’s own page is possible here. */
      withAppPassword: false,
      /** What there is to say about the account that was just connected, and the addresses this page connected, by source. */
      accountSaid: '',
      accountAddresses: /** @type {Record<string, string>} */ ({}),
      /** Which of Google and Microsoft can be signed in with here, and how a sign-in from this page is going. */
      signIn: /** @type {null | { google: boolean, microsoft: boolean }} */ (null),
      signingIn: /** @type {null | { provider: string, state: string, text: string, url?: string }} */ (null),
    },
  });
  /** The page within each step, kept in this browser for this setup only, so that a reload opens the same page. */
  const PAGES = 'startPages';
  const pagesKept = () => core.prefs.get(PAGES, null) || {};
  const set = (patch) => {
    state.start = { ...state.start, ...patch };
    const { isOpen, isReady, way, step } = state.start;
    if (isOpen && isReady && way === 'steps' && pagesKept()[shownStep(step)] !== subpageOf(state.start)) core.prefs.set(PAGES, { ...pagesKept(), [shownStep(step)]: subpageOf(state.start) });
    core.notify();
  };
  const ask = (path, payload) => own.activeAdapter.callFeature(path, payload);

  // ---- What the server keeps ------------------------------------------------------------------

  /** How far the server was when this page last heard of it. Another number means: another tab, or an agent. */
  let heard = -1;
  let unsent = null;
  let sending = null;
  let reading = null;

  /** Shown at once, and sent in order. What could not be sent goes with the next. */
  function keep(patch, shown = patch) {
    set({ ...shown, ...(patch.step ? { subpage: '' } : {}), problem: '', isLost: false });
    unsent = { ...unsent, ...patch };
    sending ||= send().finally(() => { sending = null; });
    return sending;
  }
  const forServer = (patch) => ({ ...patch, ...(patch.added ? { added: patch.added.map(({ url }) => url) } : {}) });
  async function send() {
    while (unsent) {
      const patch = unsent;
      unsent = null;
      try {
        heard = (await ask('/api/start/save', forServer(patch))).seq;
      } catch (err) {
        if (err.code !== 'rejected') unsent = { ...patch, .../** @type {any} */ (unsent) };
        else heard = -1;
        return set({ problem: inPlainWords(err, state.server.openCommand), isLost: isLostConnection(err) });
      }
    }
  }
  const isWriting = () => Boolean(sending || unsent || state.start.isBusy);

  core.applyStart = (incoming) => {
    const isOpen = Boolean(incoming?.needed);
    const asksAccounts = Boolean(incoming?.asksAccounts);
    // The setup has ended: the next one begins on the first page of each step.
    if (incoming && !isOpen && core.prefs.get(PAGES, null)) core.prefs.set(PAGES, null);
    state.start = {
      ...state.start, isOpen, asksAccounts, asks: incoming?.asks || (asksAccounts ? ['mail', 'calendar', 'work'] : []), mail: incoming?.mail || null, calendar: incoming?.calendar || null, signIn: incoming?.signIn || null,
      // The next time it begins with what the server knows then.
      ...(isOpen ? {} : { isReady: false, showsAll: false, showsSuggestions: false, showsAllSources: false, importSaid: '', importProblem: '', accountSaid: '' }),
    };
    if (isOpen && state.start.isReady && incoming.seq !== heard && !isWriting()) void slice.readStart();
  };

  async function show({ needed: _needed, ok: _ok, seq, ai: wanted, sortingAi: wantedSorting, assistantAi: wantedAssistant, usageLevel, experienceLimit, agentConsent, withoutAi, ...answer }) {
    heard = seq;
    const { ai } = state.start;
    const nextAi = ai && selections(ai, wanted, wantedSorting, wantedAssistant, withoutAi, answer.way);
    // After a reload, the page within the step that the person was on.
    const kept = state.start.isReady ? '' : pagesKept()[shownStep(answer.step)];
    const subpage = kept && SUBPAGES[kept]?.step === shownStep(answer.step) && (answer.way || state.start.way) === 'steps' ? kept : '';
    set({ ...answer, ...(answer.step !== state.start.step || subpage ? { subpage } : {}), modelLocation: null, jobMode: answer.jobMode, priorityText: answer.priorityText || '', priorityGoal: answer.priorityGoal || null, usageLevel, experienceLimit, agentConsent, withoutAi, isReady: true, problem: '', ...(nextAi ? { ai: nextAi } : {}) });
    if (answer.step === 'personalise' && answer.priorityGoal) await core.actions.previewGoal({ goal: answer.priorityGoal });
    // The last step shows back what was saved, also after the page was opened again.
    if (answer.step === 'ready' && !state.goals?.data && core.actions.loadGoals) void core.actions.loadGoals();
    void lookAtNewest();
  }

  async function lookAtNewest() {
    const { newest } = state.start;
    const { start } = state;
    const inView = [...sourcesOn(start), ...(start.showsSuggestions || start.way === 'one' ? suggestionsOf(start) : [])];
    const wanted = [...new Map(inView.map((one) => [one.url, one])).values()]
      .filter(({ url, isPerson }) => !isPerson && !(url in newest))
      .map(({ url }) => url)
      .slice(0, 60);
    if (!wanted.length) return;
    const answer = await ask('/api/start/newest', { feeds: wanted }).catch(() => null);
    if (answer) set({ newest: { ...state.start.newest, ...answer.newest } });
  }

  function selections(ai, wanted, wantedSorting, wantedAssistant, withoutAi, way = state.start.way) {
    const { options, main, for: overrides = {} } = ai;
    // Discovery does not constitute a choice. Only resume an actual model or a proposed agent.
    const provider = options.find(({ choice }) => sameModelProvider(choice, wanted));
    const chosen = withoutAi ? null : wanted?.model ? wanted
      : wanted && way === 'one' ? choiceForOption(provider) : main || null;
    const followOrDefault = (draft, saved) => draft !== undefined ? draft : saved || null;
    return {
      ...ai,
      chosen,
      sortingChosen: followOrDefault(wantedSorting, overrides.sorting),
      assistantChosen: followOrDefault(wantedAssistant, overrides.ask),
    };
  }

  async function readAi(wanted, wantedSorting, wantedAssistant, withoutAi) {
    const answer = await ask('/api/ai/choices').catch(() => null);
    if (!answer) return set({ hasLookedForAi: true });
    const { start } = state;
    const draft = start.ai;
    set({
      keepProblem: answer.keys?.reason || '',
      hasLookedForAi: true,
      ai: selections(answer, wanted ?? draft?.chosen,
        wantedSorting !== undefined ? wantedSorting : draft?.sortingChosen,
        wantedAssistant !== undefined ? wantedAssistant : draft?.assistantChosen, start.isReady ? start.withoutAi : withoutAi),
    });
  }

  /** @param {{ chosen: any, sortingChosen: any, assistantChosen: any }} setup */
  function keepSetup(setup, shown = {}) {
    const jobMode = setup.sortingChosen || setup.assistantChosen ? 'custom' : 'recommended';
    return keep({ ai: setup.chosen, sortingAi: setup.sortingChosen, assistantAi: setup.assistantChosen, withoutAi: false, jobMode }, {
      ai: { ...state.start.ai, ...setup }, withoutAi: false, jobMode, ...shown,
    });
  }

  const touch = (patch) => {
    void keep(patch);
    void lookAtNewest();
  };
  const goTo = (step) => keep({ step });
  const run = async (work) => {
    if (state.start.isBusy) return false;
    set({ isBusy: true, problem: '', isLost: false });
    try {
      await sending;
      await work();
      const snapshot = await own.activeAdapter.sync({ force: true });
      set({ isBusy: false });
      if (snapshot) core.applyServerSnapshot(snapshot);
      core.notify();
      return true;
    } catch (err) {
      set({ isBusy: false, problem: inPlainWords(err, state.server.openCommand), isLost: isLostConnection(err) });
      // Another tab can have done it already.
      if (err.code === 'rejected') void slice.readStart({ isAgain: true });
      return false;
    }
  };

  /** Ends the wait for a sign-in in another tab. */
  let stopSignIn = null;

  const slice = {
    /** Looks at what the server has: another tab, or a suggestion of an agent. */
    async readStart({ isAgain = false } = {}) {
      if (!state.start.isOpen || state.start.isBusy || reading) return reading;
      reading = (async () => {
        if (unsent && !sending) sending = send().finally(() => { sending = null; });
        await sending;
        const before = heard;
        const answer = await ask('/api/start/state');
        // Counterphase answers again, and what could not be sent has gone with it: the message about it goes.
        if (state.start.isLost && !unsent) set({ problem: '', isLost: false });
        if (!answer.needed) return set({ isOpen: false, isReady: false });
        // The setup opens at once. What is on this computer is still being looked for while the person reads.
        if (!state.start.isReady || !state.start.ai) void slice.readStartAi(answer.ai, answer.sortingAi, answer.assistantAi, answer.withoutAi);
        if (isWriting()) return undefined;
        const { problem } = state.start;
        if (!state.start.isReady || answer.seq !== before || isAgain) await show(answer);
        if (isAgain && problem) set({ problem });
        return undefined;
      })().catch((err) => set({ problem: inPlainWords(err, state.server.openCommand), isLost: isLostConnection(err) })).finally(() => {
        reading = null;
        if (state.start.isConnecting) set({ isConnecting: false });
      });
      if (!state.start.isReady) set({ isConnecting: true });
      return reading;
    },
    async readStartAi(...wanted) {
      if (state.start.isLookingForAi) return;
      set({ isLookingForAi: true });
      try { await readAi(...wanted); } finally { set({ isLookingForAi: false }); }
    },
    setStartAccountPrivacy: (account, ai) => run(() => ask('/api/choices/account', { account, ai })),
    keepStartPriorities: (priorityText) => priorityText === state.start.priorityText ? sending : keep({ priorityText, priorityGoal: null }),
    keepStartPriorityGoal: (priorityGoal) => keep({ priorityGoal }),
    /** The page closes or loads again, so what still waits for an answer to the one before goes now. */
    sendStartNow() {
      if (!unsent) return;
      void ask('/api/start/save', forServer(unsent)).catch(() => {});
      unsent = null;
    },

    nextStep({ withoutAi = false } = {}) {
      const { start } = state;
      const step = stepBeside(core.getState(), 1);
      if (shownStep(start.step) !== 'welcome') return goTo(step);
      if (withoutAi) {
        return keep({ step, withoutAi: true, ai: null, sortingAi: null, assistantAi: null }, {
          step, withoutAi: true, ai: start.ai && { ...start.ai, chosen: null, sortingChosen: null, assistantChosen: null },
        });
      }
      const setup = setupOf(start.ai);
      if (!setup.chosen) {
        return keep({ step, withoutAi: true }, { step, withoutAi: true, ai: start.ai && { ...start.ai, chosen: null } });
      }
      return keep({
        step, withoutAi: false, ai: setup.chosen, sortingAi: setup.sortingChosen ?? null, assistantAi: setup.assistantChosen ?? null,
      }, { step, withoutAi: false, ai: start.ai && { ...start.ai, ...setup } });
    },
    /** The one screen has no steps, so back is all of it. From a page inside a step, back is the page it was opened from. */
    previousStep() {
      const subpage = subpageOf(state.start);
      const { back } = SUBPAGES[subpage] || {};
      // Nothing is connected yet, so `mail` is the list of providers itself.
      const hasOne = connectedMailAccounts(state.start).length || connectedReminderProviders(core.getState()).length;
      if (subpage) return slice.openStartPage(back === 'mail-add' && !hasOne ? 'mail' : back);
      return goTo(state.start.way === 'one' ? 'welcome' : stepBeside(core.getState(), -1));
    },
    openStartPage(subpage) {
      if (SUBPAGES[subpage]?.step !== shownStep(state.start.step) && subpage !== '') return;
      core.actions.clearTaskAppMessages?.();
      set({ subpage, accountUse: null, accountAgent: false, withAppPassword: false, accountSaid: '', rolePick: null, ...(stopSignIn ? {} : { signingIn: null }) });
    },
    /** Back from connecting to what is connected, unless the person went elsewhere meanwhile. */
    showConnected({ from, said = '', addresses = {} }) {
      set({ accountAddresses: { ...state.start.accountAddresses, ...addresses } });
      if (from && subpageOf(state.start) !== from) return;
      slice.openStartPage('mail');
      if (said) set({ accountSaid: said });
    },
    setStartAccountAgent: (accountAgent) => set({ accountAgent }),
    useStartAppPassword: () => set({ withAppPassword: true, signingIn: null }),
    setStartAccountUse(accountUse) {
      set({ accountUse });
    },
    enableStartAccountPart(part) {
      if (!state.start.use[part]) void keep({ use: { ...state.start.use, [part]: true } });
    },
    /**
     * Signing in with Google or Microsoft from its page in the setup. Mail and calendar, as chosen there, come from the one sign-in.
     * The agent reads the new accounts only when its switch is on. `tab` was opened by the click.
     * @param {'google' | 'microsoft'} provider @param {Window | null} tab
     */
    async signInFromStart(provider, tab) {
      if (stopSignIn || !SIGN_IN_PARTS[provider]) return void tab?.close();
      let isStopped = false;
      stopSignIn = () => { isStopped = true; };
      try {
        const from = subpageOf(state.start);
        const parts = SIGN_IN_PARTS[provider].filter((part) => accountUseOf(state.start)[part]);
        const result = await signInWith({
          provider, parts, call: ask, tab, ai: state.start.accountAgent ? 'agent' : 'none',
          onStep: (step) => set({ signingIn: { provider, ...step } }), isStopped: () => isStopped,
        });
        if (!result.ok) return;
        if (parts.some(part => !state.start.use[part])) {
          const use = { ...state.start.use, ...Object.fromEntries(parts.map(part => [part, true])) };
          void keep({ use });
        }
        const snapshot = await own.activeAdapter.sync({ force: true }).catch(() => null);
        if (snapshot) core.applyServerSnapshot(snapshot);
        stopSignIn = null;
        slice.showConnected({ from, said: result.connected.length < parts.length ? result.text : '' });
      } finally {
        stopSignIn = null;
      }
    },
    stopStartSignIn: () => stopSignIn?.(),
    /** A row on a role's page is marked first. Its button then uses it. Only this page knows it. */
    markStartRole: (role, id) => set({ rolePick: { role, id } }),
    /** One model for one role. The other roles keep what is shown for them, chosen or recommended. Back to the three roles. */
    pickStartRole(role, id) {
      const { ai } = state.start;
      const row = roleRows(ai, role).find((one) => one.id === id);
      if (!row || row.isOff) return undefined;
      const setup = setupOf(ai);
      // The same model as Intelligence is no model of its own: it follows Intelligence.
      const choice = role !== 'main' && sameChoice(row.choice, setup.chosen) ? null : row.choice;
      return keepSetup({ ...setup, [ROLE_KEYS[role]]: choice }, { subpage: 'setup', rolePick: null });
    },
    /** The three roles as shown: from Change subpage returns to Screen 1; from Screen 1 continues to Screen 2. */
    useStartSetup() {
      const setup = setupOf(state.start.ai);
      if (!setup.chosen) return undefined;
      if (subpageOf(state.start) === 'setup') return keepSetup(setup, { subpage: '' });
      void keepSetup(setup);
      return slice.nextStep();
    },
    goStepByStep: () => keep({ way: 'steps', step: 'welcome' }),
    async takeSuggestion() {
      await run(async () => {
        const answer = await ask('/api/start/take', {});
        state.start = { ...state.start, isReady: false };
        if (answer.needed) await show(answer);
      });
    },

    /** @param {string} part   One of the parts, or `feed` for articles, podcasts, video and social together */
    togglePart(part) {
      const { use } = state.start;
      const names = part === 'feed' ? FEED_PARTS : [part];
      const isOn = !names.some((name) => use[name]);
      touch({ use: { ...use, ...Object.fromEntries(names.map((name) => [name, isOn])) } });
    },
    showAllTopics: () => set({ showsAll: true }),
    toggleStartTopic: (label) => touch({ chosen: toggled(state.start.chosen, label) }),
    showSuggestions() {
      set({ showsSuggestions: true });
      void lookAtNewest();
    },
    showAllSources: () => set({ showsAllSources: true }),
    /** All of a starter set at once, or all of it out again. @param {string} label */
    toggleStarter(label) {
      const starter = startersOf(state.start).find((one) => one.label === label);
      if (!starter) return undefined;
      const { added, off, use, starterSets = {} } = state.start;
      const { [label]: mine = [], ...others } = starterSets;
      const fromOthers = Object.values(others).flat();
      if (starter.isOn) {
        // Only what this set brought. What came from a file, an address or another set stays.
        const gone = mine.filter((url) => !fromOthers.includes(url));
        return touch({ added: added.filter(({ url }) => !gone.includes(url)), off: off.filter((url) => !gone.includes(url)), starterSets: others });
      }
      const urls = starter.feeds.map(({ url }) => url);
      const fresh = starter.feeds.filter(({ url }) => !sameIn(added, url));
      const theirs = urls.map((url) => sameIn(added, url)?.url);
      const isFromSet = (url) => fresh.some((one) => one.url === url) || mine.includes(url) || fromOthers.includes(url);
      set(NOTHING_SAID);
      return touch({ added: [...added, ...fresh], off: off.filter((url) => !urls.includes(url) && !theirs.includes(url)), use: { ...use, articles: true }, starterSets: { ...others, [label]: urls.filter(isFromSet) } });
    },
    toggleStartSource(url) {
      const { added, off } = state.start;
      const here = sameIn(added, url);
      const suggested = here ? null : suggestionsOf(state.start).find((one) => one.url === url);
      if (!suggested) return touch({ off: toggled(off, here?.url ?? url) });
      const { isOn: _isOn, topic: _topic, ...feed } = suggested;
      return touch({ added: [...added, feed], off: off.filter((one) => one !== url) });
    },
    /** The file that a feed reader exports. Everything in it is on, and the person can switch off what they don't want. @param {Blob} file */
    async importToStart(file) {
      if (state.start.isImporting) return;
      set({ isImporting: true, importSaid: '', importProblem: '' });
      try {
        // The server names the feeds with what it knows of this page.
        await sending;
        const { sources, left, max } = await ask('/api/start/import', { text: await file.text() });
        const { added, off, use, starterSets } = state.start;
        const here = new Set(added.map(({ url }) => url));
        const fresh = sources.filter(({ url }) => !here.has(url));
        const named = new Map(sources.map((one) => [one.url, one]));
        const urls = new Set(sources.map(({ url }) => url));
        const hasVideo = sources.some(({ module }) => module === 'youtube');
        set({ ...NOTHING_SAID, isImporting: false, importSaid: [`${plural(fresh.length, 'source')} added.`, left ? `Only the first ${max} feeds were added.` : ''].filter(Boolean).join(' ') });
        touch({ added: [...added.map((one) => named.get(one.url) || one), ...fresh], off: off.filter((url) => !urls.has(url)), starterSets: withoutThose(starterSets, [...urls]), use: { ...use, articles: true, ...(hasVideo ? { video: true } : {}) } });
      } catch (err) {
        set({ isImporting: false, importProblem: inPlainWords(err, state.server.openCommand) });
      }
    },
    /** Who was ticked takes the place of who was chosen there before. @param {{ id: string, network: string, ids: string[] }} answer */
    async choosePeople({ id, network, ids }) {
      const { sources } = await ask('/api/start/people', { id, ids });
      const { added, off, use } = state.start;
      const isFromThere = ({ url, isPerson }) => isPerson && url.startsWith(`social:${network}:`);
      const here = new Set(sources.map(({ url }) => url));
      touch({ added: [...added.filter((one) => !isFromThere(one) && !here.has(one.url)), ...sources], off: off.filter((url) => !here.has(url)), use: { ...use, social: true } });
    },
    chooseStartLocation(location) {
      if (['cloud', 'local'].includes(location)) set({ modelLocation: location });
    },
    chooseStartModel(index, model) {
      const { ai } = state.start;
      const option = ai?.options[index];
      if (!option || !canRecommendModel(option)) return;
      const chosen = choiceForOption(option, model || subscriptionModel(option));
      const cloud = modelLocation(chosen) === 'cloud';
      const sorter = cloud && recommendedSorter([option], option);
      // Changing the writer must not silently replace a chosen specialist.
      const keepSorter = ai.sortingChosen?.type === 'decision' && (cloud || modelLocation(ai.sortingChosen) === 'local');
      const sortingChosen = keepSorter ? ai.sortingChosen : sorter && sorter.model !== 'default' && sorter.model !== chosen.model
        && sorter.model !== (chosen.hostModel || (chosen.model === 'default' && option.defaultModel)) ? sorter : null;
      const jobMode = sortingChosen ? 'custom' : 'recommended';
      return keep({ ai: chosen, sortingAi: sortingChosen, assistantAi: null, withoutAi: false, jobMode }, {
        ai: { ...ai, chosen, sortingChosen, assistantChosen: null }, modelLocation: modelLocation(chosen), withoutAi: false, jobMode,
      });
    },
    chooseStartRole(role, index, model) {
      const ai = state.start.ai;
      const option = ai && (role === 'sortingAi' ? sortingOptions(ai) : ai.options)[index];
      if (!option && role === 'ai') return;
      if (role === 'ai' && !ai.sortingChosen && !ai.assistantChosen && canRecommendModel(option)) return slice.chooseStartModel(index, model);
      const choice = choiceForOption(option, model || (role === 'assistantAi' ? option?.defaultModel : undefined));
      const key = { ai: 'chosen', sortingAi: 'sortingChosen', assistantAi: 'assistantChosen' }[role];
      const mode = role === 'ai' ? {} : { jobMode: 'custom' };
      const resumeAi = role === 'ai' ? { withoutAi: false } : {};
      return keep({ [role]: choice, ...resumeAi, ...mode }, { ai: { ...ai, [key]: choice }, ...(role === 'ai' ? { modelLocation: modelLocation(choice) } : {}), ...resumeAi, ...mode });
    },
    setStartExperience(experienceLimit) {
      return keep({ experienceLimit });
    },
    chooseStartUsage(usageLevel) {
      return keep({ usageLevel });
    },
    setStartAgentConsent(enabled) {
      return keep({ agentConsent: enabled, consentAgent: state.start.openedBy?.id });
    },
    setStartSubscriptionPause(subscriptionPausePercent) {
      void keep({ subscriptionPausePercent });
    },
    setStartWorkConsent(enabled) {
      void keep({ workScope: enabled ? 'new_chats' : 'off' });
    },

    /** A source address (site, feed, podcast, YouTube channel or public account). @returns {Promise<boolean>} whether it was added */
    async addToStart(text) {
      if (state.start.isLookingUp || !text.trim()) return false;
      set({ isLookingUp: true, lookupProblem: '' });
      try {
        const { source } = await ask('/api/start/find', { text: text.trim() });
        if (!source) {
          set({ isLookingUp: false, lookupProblem: 'Enter a site, podcast, YouTube channel or feed address.' });
          return false;
        }
        const { added, off, use, starterSets } = state.start;
        const here = sameIn(added, source.url);
        const part = { podcasts: 'podcasts', youtube: 'video', social: 'social' }[source.module] || 'articles';
        // What an imported file said is over once another source is added.
        set({ ...NOTHING_SAID, isLookingUp: false });
        touch({
          // Who adds a podcast wants podcasts.
          added: [source, ...added.filter(({ url }) => url !== here?.url)],
          off: off.filter((url) => url !== source.url && url !== here?.url),
          starterSets: withoutThose(starterSets, [source.url]),
          use: { ...use, [part]: true },
        });
        return true;
      } catch (err) {
        set({ isLookingUp: false, lookupProblem: inPlainWords(err, state.server.openCommand) });
        return false;
      }
    },

    /** Start Counterphase with the chosen sources and AI. @param {{ isWithoutAi?: boolean }} [how] @returns {Promise<boolean>} */
    async beginStart({ isWithoutAi = false } = {}) {
      const { start } = state;
      if (start.isBusy) return false;
      const setup = isWithoutAi || start.withoutAi ? { chosen: null, sortingChosen: null, assistantChosen: null } : setupOf(start.ai);
      if (!isWithoutAi && !start.withoutAi && !setup.chosen) return false;
      if (workNeedsAgentConsent(start)) {
        set({ problem: WORK_ACCESS_NOTE });
        return false;
      }
      const isFeed = FEED_PARTS.some((part) => start.use[part]);
      const use = { ...start.use, tasks: start.use.tasks && (start.isAgain || start.hasBegun || start.workScope !== 'off') };
      const withoutAi = Boolean(isWithoutAi || start.withoutAi || !setup.chosen);
      const ok = await run(() => ask('/api/start/begin', {
        use, topics: isFeed || start.isAgain ? start.chosen : [], feeds: sourcesOn(start).map(({ url }) => url), ai: withoutAi ? null : setup.chosen,
        ...(!withoutAi && start.jobMode ? { jobMode: start.jobMode } : {}),
        assistantAi: withoutAi ? null : (setup.assistantChosen ?? null),
        ...(!withoutAi ? setupLimits({ ...start, ai: start.ai ? { ...start.ai, ...setup } : null }) : {}),
        sortingAi: withoutAi ? null : (setup.sortingChosen ?? null),
        ...(!withoutAi && start.subscriptionPausePercent != null ? { subscriptionPausePercent: start.subscriptionPausePercent } : {}),
        workScope: use.tasks ? (start.workScope || 'new_chats') : 'off',
        ...(needsAgentConsent(start) && start.agentConsent ? { agent: start.openedBy.id } : {}),
      }));
      if (ok) set({ hasBegun: true });
      return ok;
    },
    /** Ends setup and opens Feed (or the requested target). @returns {Promise<boolean>} */
    async finishStart({ target = 'feed' } = {}) {
      const { missed, isAgain } = state.start;
      const { section } = state;
      const isDone = await run(() => ask('/api/start/finish', {}));
      if (isDone && !isAgain) {
        const now = Date.now();
        core.prefs.set('firstBriefPreparation', now);
        core.prefs.set('firstBriefBarDismissed', false);
        core.prefs.set('firstBriefOpened', false);
        state.firstBriefPreparation = now;
        state.firstBriefBarDismissed = false;
        state.firstBriefOpened = false;
        state.firstBriefBarJustDismissed = false;
        // The setup can close before this answer is in, and then the person may have opened another place already.
        if (target && state.section === section) core.actions.setSection(target);
      }
      if (isDone && missed.length) core.setToast(`${missed.join(', ')} could not be added. Try again under Sources.`, false);
      return isDone;
    },
    openFirstBrief() {
      core.prefs.set('firstBriefOpened', true);
      state.firstBriefOpened = true;
      state.firstBriefBarJustDismissed = false;
      core.actions.setSection('today');
    },
    dismissFirstBriefBar() {
      core.prefs.set('firstBriefBarDismissed', true);
      state.firstBriefBarDismissed = true;
      state.firstBriefBarJustDismissed = true;
      core.notify();
    },
    markFirstBriefOpened() {
      if (state.firstBriefOpened) return;
      core.prefs.set('firstBriefOpened', true);
      state.firstBriefOpened = true;
      state.firstBriefBarJustDismissed = false;
    },
    markFirstBriefShortcutsSeen() {
      if (state.firstBriefShortcutsSeen) return;
      core.prefs.set('firstBriefShortcutsSeen', true);
      state.firstBriefShortcutsSeen = true;
    },
    startAgain: () => run(() => ask('/api/start/again', {})).then((isDone) => {
      if (!isDone) core.setToast(state.start.problem, false);
      set({ problem: '' });
    }),

    /** Answers the questions on the first Brief. Everything is in Settings from then on. */
    async closeFirst() {
      const { asksAccounts } = state.start;
      set({ asksAccounts: false });
      if (!asksAccounts) return;
      try {
        await ask('/api/start/accounts-later', {});
      } catch (err) {
        set({ asksAccounts });
        core.setToast(inPlainWords(err, state.server.openCommand), false);
      }
    },
  };

  return slice;
}
