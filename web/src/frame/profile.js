import { currentHealth } from './banners.js';
import { escapeHtml } from '../shared/html.js';

export const profileName = (state) => state.server?.brief?.choices?.name?.trim() || '';

export function profileRecovery(state) {
  if (!state.isServerMode || state.server?.problem) return null;
  const health = currentHealth(state);
  const account = health.accountAlerts.find(({ kind }) => kind === 'auth');
  if (account) return {
    section: 'accounts', title: `Sign in to ${account.label} again`,
    detail: 'You can still read items already here and use your other accounts.',
    action: 'account-reconnect', label: 'Reconnect', account,
  };
  const unavailable = health.accountAlerts.find(({ kind }) => kind === 'connection');
  if (unavailable && !health.offline) return {
    section: 'accounts', title: `Can’t reach ${unavailable.label}`, detail: unavailable.message,
    action: 'account-retry', label: 'Try again', account: unavailable,
  };
  const ai = state.server.ai;
  const role = [ai?.roles?.assistant, ai?.roles?.intelligence, ai?.roles?.sorting].find(
    (one) => one?.state === 'attention' || ['auth', 'credit'].includes(one?.reason),
  );
  if (!role && (!health.aiAlert || health.aiAlert.dismissible)) return null;
  return {
    section: 'ai', title: health.aiAlert?.title || 'Your AI needs attention',
    detail: role?.message || health.aiAlert.detail,
    action: 'open-ai', label: 'Review your AI',
  };
}

export function renderRecovery(recovery) {
  if (!recovery) return '';
  const { account, title, detail, section, action, label } = recovery;
  const attributes = account ? `data-id="${escapeHtml(account.id)}" data-type="${escapeHtml(account.type)}" data-label="${escapeHtml(account.label)}" data-answered="${account.aiAnswered ? 'yes' : ''}"` : '';
  return `<section class="settings-recovery" role="status">
    <h3>${escapeHtml(title)}</h3>
    <p>${escapeHtml(detail)}</p>
    ${section === 'ai' ? '<p>Reading, search, Agenda and playback still work. You can reply by hand.</p>' : ''}
    <button type="button" class="btn" data-action="${action}" ${attributes}>${label}</button>
  </section>`;
}
