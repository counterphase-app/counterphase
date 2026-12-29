const toggleChoice = (store, id, field) => {
  const person = store.getState().people?.data?.people?.find((p) => p.id === id);
  if (!person) return;
  const active = Boolean(person.choices?.[field]);
  void store.setPersonChoice(id, active ? { clear: field } : { [field]: true });
};

export const peopleActions = {
  'people-load': ({ store }) => void store.loadPeople(),
  'people-open': ({ store, id }) => store.openPerson(id),
  'open-people-why': ({ store, id }) => store.openPeopleWhy(id),
  'people-favourite': ({ store, el }) => void store.setPersonFavourite({ identity: el.dataset.identity }, el.getAttribute('aria-pressed') !== 'true'),
  'people-important': ({ store, id }) => toggleChoice(store, id, 'important'),
  'people-not-important': ({ store, id }) => toggleChoice(store, id, 'notImportant'),
  'people-family': ({ store, id }) => toggleChoice(store, id, 'family'),
  'people-not-family': ({ store, id }) => toggleChoice(store, id, 'notFamily'),
  'people-accept-join': ({ store, id }) => void store.acceptPeopleJoin(id),
  'people-dismiss-join': ({ store, id }) => void store.dismissPeopleJoin(id),
  'people-split': ({ store, el, id }) => void store.splitPersonIdentity(id, el.dataset.identity || ''),
  'people-forget': ({ store, id }) => void store.forgetPerson(id),
  'people-pause': ({ store }) => void store.setPeopleMode('paused', null),
  'people-resume': ({ store }) => void store.setPeopleMode('on'),
  'people-off': ({ store }) => void store.setPeopleMode('off'),
  'people-on': ({ store }) => void store.setPeopleMode('on'),
  'people-reset': ({ store }) => void store.resetPeopleLearning(),
};

export const peopleChanges = {
  'people-agent-access': ({ store, el }) => void store.setPeopleAgentAccess(el.value),
};
