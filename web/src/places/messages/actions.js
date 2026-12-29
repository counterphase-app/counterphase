export const messageActions = {
  'msg-answer': ({ store, el, id }) => void store.answerMessage(id, el.dataset.answer, el.dataset.revision ? Number(el.dataset.revision) : undefined),
  'msg-dismiss': ({ store, id }) => void store.dismissMessage(id),
  'msg-remove': ({ store, id }) => void store.removeMessage(id),
  'msg-undo': ({ store, el, id }) => void store.undoMessage(el.dataset.undo, id),
  'toggle-msg-results': ({ store }) => store.toggleMessageResults(),
  'msg-expand-agent': ({ store, el }) => store.expandAgentMessages(el.dataset.agent),
  'agent-urgent': ({ store, id, el }) => void (el.getAttribute('aria-disabled') === 'true' || store.setAgentUrgent(id, el.getAttribute('aria-checked') !== 'true')),
  async 'msg-notices-on'({ store, el }) {
    const nextOn = el.getAttribute('aria-checked') !== 'true';
    if (nextOn && typeof globalThis.Notification === 'function' && Notification.permission === 'default') {
      const perm = await Notification.requestPermission().catch(() => 'denied');
      if (perm !== 'granted') return;
    }
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    void store.updateMessageNotices({ isOn: nextOn, ...(zone ? { zone } : {}) });
  },
  'msg-notices-detail': ({ store, el }) => void store.updateMessageNotices({ showDetail: el.getAttribute('aria-checked') !== 'true' }),
};

export const messageChanges = {
  'agent-notice-level': ({ store, el }) => void store.updateMessageNotices({ agent: { id: el.dataset.id, level: el.value } }),
  'msg-quiet-start': ({ store, el }) => void store.updateMessageNotices({ quietStart: el.value, zone: Intl.DateTimeFormat().resolvedOptions().timeZone || '' }),
  'msg-quiet-end': ({ store, el }) => void store.updateMessageNotices({ quietEnd: el.value, zone: Intl.DateTimeFormat().resolvedOptions().timeZone || '' }),
};

export const messageForms = {
  'msg-reply-form'({ store, form }) {
    const id = form.dataset.id;
    const revision = form.dataset.revision ? Number(form.dataset.revision) : undefined;
    const input = form.elements.answer;
    const text = input?.value?.trim();
    if (!text) return;
    void store.answerMessage(id, text, revision).then((ok) => {
      if (ok && input) input.value = '';
    });
  },
};
