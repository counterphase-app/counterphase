import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { openMenu } from '../../shared/menu.js';
import { isNarrow } from '../../shared/widths.js';
import { shownSources } from './list.js';

const path = '/api/mail/follow-ups';

export function mailFollowUpSlice(core) {
  const { state, own } = core;
  let queued = Promise.resolve();
  const usePage = () => state.mail.isOn && !core.isReadOnly() && state.section === 'mail';
  function call(body) {
    const adapter = own.activeAdapter;
    const work = queued.then(async () => {
      if (!usePage() || adapter !== own.activeAdapter) return;
      const answer = await adapter.callFeature(path, body);
      if (adapter !== own.activeAdapter) return;
      state.mail = { ...state.mail, followUps: answer.followUps };
      core.notify();
      return answer;
    });
    queued = work.catch(() => {});
    return work;
  }

  return {
    loadMailFollowUps: () => call().catch(() => {}),
    async changeMailFollowUp(id, source, dueAt) {
      try {
        const result = await call({ id, source, dueAt });
        if (!result) return;
        const message = dueAt === null ? 'Follow-up cancelled.'
          : result.alreadyAnswered ? 'Mail already has a reply.' : 'Follow-up set.';
        core.actions.showMailMessage(message);
      } catch (err) {
        core.actions.showMailMessage(err.message);
      }
    },
    async openMailFollowUp(id, source) {
      if (!usePage()) return;
      const adapter = own.activeAdapter;
      const { account, folder } = state.mail;
      const { statusFilter, selectedId, mobileDetailOpen } = state;
      const stillHere = () => usePage() && adapter === own.activeAdapter && state.mail.account === account
        && state.mail.folder === folder && state.mobileDetailOpen === mobileDetailOpen
        && state.statusFilter === statusFilter && state.selectedId === selectedId;
      try {
        const query = new URLSearchParams({ id, source, item: '1' });
        const { item, ...detail } = await adapter.callFeature(`/api/mail/message?${query}`);
        if (stillHere() && item?.id === id && item.mail?.account === source) core.openTrackedMessage(item, detail, isNarrow());
      } catch {
        if (stillHere()) core.actions.showMailMessage('The original message is no longer available in Mail.');
      }
    },
  };
}

export function followUpTimes(now = Date.now()) {
  const at = (days) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return date.setHours(9, 0, 0, 0);
  };
  let days = 0;
  for (let weekdays = 0; weekdays < 2;) {
    days += 1;
    const day = new Date(at(days)).getDay();
    if (day !== 0 && day !== 6) weekdays += 1;
  }
  return [
    { label: 'Tomorrow', dueAt: at(1) },
    { label: 'In 2 working days', dueAt: at(days) },
    { label: 'In a week', dueAt: at(7) },
  ];
}

export const mailFollowUpActions = {
  'mail-follow-up'({ store, el, id }) {
    const state = store.getState();
    const item = state.selectedItem;
    if (state.isReadOnly || state.section !== 'mail' || item?.id !== id || item.mail?.box !== 'sent' || item.mail.writing) return;
    const source = item.mail.account;
    const tracked = state.mail.followUps?.some((row) => row.id === id && row.source === source);
    openMenu(el, [
      ...followUpTimes().map(({ label, dueAt }) => ({
        label, act: () => void store.changeMailFollowUp(id, source, dueAt),
      })),
      ...(tracked ? [null, { label: 'Cancel follow-up', act: () => void store.changeMailFollowUp(id, source, null) }] : []),
    ], 'Follow up if no reply', ['Choose when this is due if there’s no reply.']);
  },
  'mail-follow-up-open': ({ store, el, id }) => void store.openMailFollowUp(id, el.dataset.source),
  'mail-follow-up-cancel': ({ store, el, id }) => void store.changeMailFollowUp(id, el.dataset.source, null),
};

export function renderFollowUpButton(state, item) {
  if (state.isReadOnly || !state.isServerMode || state.section !== 'mail' || item.mail?.box !== 'sent' || item.mail.writing) return '';
  return `<button type="button" class="btn" data-closed data-action="mail-follow-up" data-id="${escapeHtml(item.id)}" aria-haspopup="menu" title="Follow up if no reply">${iconSvg('later', 16)}<span>Follow up</span></button>`;
}

export function renderFollowUps(state, now = Date.now()) {
  if (state.isReadOnly) return '';
  const sources = state.statusFilter === 'folder' && state.mail.folder
    ? new Set([state.mail.folder.account]) : shownSources(state);
  const rows = (state.mail.followUps || []).filter(({ source }) => sources?.has(source));
  if (!rows.length) return '';
  const due = rows.filter(({ dueAt }) => dueAt <= now).length;
  const pending = rows.length - due;
  const counts = [due && `${due} due`, pending && `${pending} pending`].filter(Boolean).join(' · ');
  return `
    <details class="outbox-queue mail-follow-ups" data-closed ${due ? 'open' : ''}>
      <summary class="outbox-queue-head"><strong>Follow-ups</strong><span class="outbox-queue-sub">${counts}</span></summary>
      <ul class="outbox-queue-list">${rows.map(({ id, source, subject, dueAt, canOpen }) => {
        const title = subject || '(no subject)';
        const attrs = `data-id="${escapeHtml(id)}" data-source="${escapeHtml(source)}"`;
        const date = new Date(dueAt);
        const when = date.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        const status = dueAt <= now ? 'Due' : 'Pending';
        const contents = `<span class="outbox-queue-subject">${escapeHtml(title)}</span>
          <span class="outbox-queue-meta">${status} · <time datetime="${date.toISOString()}">${escapeHtml(when)}</time>${canOpen ? '' : ' · Original unavailable'}</span>`;
        return `<li class="outbox-queue-row">
          ${canOpen ? `<button type="button" class="outbox-queue-open" data-action="mail-follow-up-open" ${attrs} aria-label="Open original message: ${escapeHtml(title)}">${contents}</button>` : `<div class="outbox-queue-open">${contents}</div>`}
          <button type="button" class="text-btn outbox-queue-cancel" data-action="mail-follow-up-cancel" ${attrs} aria-label="Cancel follow-up: ${escapeHtml(title)}">Cancel</button>
        </li>`;
      }).join('')}</ul>
    </details>`;
}
