export const sessionActions = {
  'session-source-toggle': ({ store, id, el }) => {
    const nextOn = el.getAttribute('aria-checked') !== 'true';
    if (['claude', 'codex', 't3', 'claudeIndex', 'codexIndex'].includes(id)) {
      void store.updateSessionSettings({ [id]: nextOn });
    }
  },
  'session-dismiss': ({ store, id, el }) => void store.dismissSessionQuestion(id, el.dataset.questionKey || ''),
  'session-open-folder': ({ store, id }) => void store.openSessionFolder(id),
  'session-refresh': ({ store }) => void store.refreshSessions(),
};

export const sessionChanges = {
  'session-reminder-minutes': ({ store, el }) => {
    const minutes = Number(el.value);
    if (Number.isInteger(minutes)) void store.updateSessionSettings({ reminderMinutes: minutes });
  },
};
