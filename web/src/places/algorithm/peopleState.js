import { truncate } from '../../shared/text.js';

/** Local people record for “Your algorithm → People”. Person-only. */
export function peopleSlice(core) {
  const { state, own, isServer } = core;
  Object.assign(state, {
    people: {
      data: null,
      open: /** @type {string | null} */ (null),
      isBusy: false,
      problem: '',
    },
  });

  const set = (patch) => {
    state.people = { ...state.people, ...patch };
    core.notify();
  };
  const call = (path, body) => own.activeAdapter.callFeature(path, body);

  async function mutate(label, path, body, { keepOpen = true, nextOpen } = {}) {
    if (state.people.isBusy) return false;
    set({ isBusy: true, problem: '' });
    try {
      const res = await call(path, body);
      const open = nextOpen !== undefined ? nextOpen : keepOpen ? state.people.open : null;
      set({ data: res.people, open, problem: '' });
      if (label) core.setToast(label, false);
      void core.actions.syncServer();
      return true;
    } catch (err) {
      set({ problem: err.message });
      core.showServerProblem(err);
      return false;
    } finally {
      set({ isBusy: false });
    }
  }

  const personOf = (id) => state.people.data?.people?.find((p) => p.id === id) || null;
  const short = (name) => `“${truncate(name, 40)}”`;

  return {
    async loadPeople() {
      if (!isServer || !state.server?.people) return;
      try {
        const res = await call('/api/people/list');
        set({ data: res.people, problem: '' });
      } catch (err) {
        set({ problem: err.message });
      }
    },

    loadPeopleIfShown() {
      if (state.section === 'settings' && state.settings.section === 'you') void this.loadPeople();
    },

    openPerson(id) {
      set({ open: state.people.open === id ? null : id });
    },

    openPeopleWhy(id) {
      set({ open: id || null });
      this.openSetting('you.people');
      void this.loadPeople();
    },

    setPersonFavourite(target, on) {
      return mutate(on ? 'Added to favourites' : 'Removed from favourites', '/api/people/favourite', { ...target, on });
    },

    setPersonChoice(id, choice) {
      const person = personOf(id);
      if (!person) return Promise.resolve(false);
      const label = choice.family === true ? `Marked ${short(person.name)} as family`
        : choice.notFamily === true ? `Marked ${short(person.name)} as not family`
          : choice.important === true ? `Marked ${short(person.name)} as important`
            : choice.notImportant === true ? `Marked ${short(person.name)} as not important`
              : `Updated ${short(person.name)}`;
      return mutate(label, '/api/people/choice', { id, ...choice });
    },

    acceptPeopleJoin(suggestionId) {
      return mutate('Joined identities', '/api/people/join', { suggestionId });
    },

    dismissPeopleJoin(suggestionId) {
      return mutate('Dismissed suggestion', '/api/people/dismiss-suggestion', { suggestionId });
    },

    splitPersonIdentity(id, identityKey) {
      const person = personOf(id);
      const label = person ? `Split identity from ${short(person.name)}` : 'Split identity';
      return mutate(label, '/api/people/split', { id, identityKey });
    },

    forgetPerson(id) {
      const person = personOf(id);
      const label = person ? `Forgot ${short(person.name)}` : 'Forgot person';
      return mutate(label, '/api/people/forget', { id }, { nextOpen: null });
    },

    setPeopleMode(mode, until = null) {
      const label = mode === 'paused' ? 'Paused people learning' : mode === 'off' ? 'People learning is off.' : 'People learning is back on.';
      return mutate(label, '/api/people/mode', { mode, ...(mode === 'paused' ? { until } : {}) });
    },

    resetPeopleLearning() {
      return mutate('People learning reset. Your choices stay.', '/api/people/reset', {});
    },

    setPeopleAgentAccess(agentAccess) {
      const label = agentAccess === 'summary' ? 'Agents can now read names and choices' : 'Counterphase won’t share your people list with agents.';
      return mutate(label, '/api/people/settings', { agentAccess });
    },
  };
}
