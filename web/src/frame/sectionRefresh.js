import { accountsOf, chosenAccount, isWithAgent } from '../places/mail/list.js';
import { sortingJobsOf, whyNotNow } from '../shared/sortingStatus.js';
import { iconSvg } from '../shared/icons.js';
import { escapeHtml } from '../shared/html.js';

const sections = {
  mail: {
    label: 'Check mail now',
    retry: 'Retry mail refresh',
    checking: 'Checking mail…',
    checked: 'Mail checked',
    problem: 'Couldn’t refresh mail. Check your account connection and try again.',
    path: '/api/mail/refresh',
  },
  feed: {
    label: 'Check Feed now',
    retry: 'Retry Feed refresh',
    checking: 'Checking Feed sources…',
    checked: 'Feed checked',
    problem: 'Couldn’t refresh all Feed sources. Check Sources or try again in a moment.',
    path: '/api/feed/refresh',
  },
  agents: {
    label: 'Refresh project sources',
    retry: 'Retry project source refresh',
    checking: 'Checking agent sessions and projects…',
    problem: 'Couldn’t read all enabled agent sources. Check that the apps are available on this computer and try again.',
    path: '/api/sessions/refresh',
  },
};

function mailTarget(state) {
  if (state.statusFilter === 'folder' && state.mail.folder) {
    const { account, path } = state.mail.folder;
    return { folder: { account, path } };
  }
  const chosen = chosenAccount(state);
  const ids = (chosen ? [chosen] : accountsOf(state).filter(isWithAgent)).map(({ id }) => id);
  return ids.length ? { ids } : null;
}

function canRefresh(state, section) {
  if (section === 'mail') return Boolean(state.mail?.isOn && mailTarget(state));
  if (section === 'agents') {
    const { sources, indexes } = state.server?.sessions || {};
    return Boolean(sources?.claude || sources?.codex || Object.keys(indexes || {}).length);
  }
  return section === 'feed';
}

export function sectionRefreshSlice(core) {
  const { state, own } = core;
  state.sectionRefresh = {};

  function set(section, value) {
    state.sectionRefresh = { ...state.sectionRefresh, [section]: value };
    core.notify();
  }

  let retrying = false;
  return {
    async resortPlaces() {
      if (!core.isServer || core.isReadOnly() || retrying) return;
      if (!window.confirm('Re-sort recent Feed and Mail? It uses more of your plan, and an API key may be charged.')) return;
      retrying = true;
      try {
        await own.activeAdapter.callFeature('/api/ai/resort', {});
        await core.actions.syncServer();
      } catch {
        core.setToast('Couldn’t re-sort Feed and Mail. Try again.', false);
      } finally {
        retrying = false;
      }
    },
    async retrySorting(kind, today = false) {
      if (!core.isServer || core.isReadOnly() || retrying) return;
      if (today) {
        const { feed, mail } = sortingJobsOf(state.server);
        if ([feed, mail].some(job => job?.allowance?.isBilled)
          && !window.confirm('Keep sorting today? Your API key may be charged for the extra requests.')) return;
      }
      retrying = true;
      try {
        const scope = { feed: 'read', mail: 'mail', intelligence: 'review', labels: 'feedLabels', brief: 'brief' }[kind];
        const res = kind === 'brief'
          ? await own.activeAdapter.callFeature('/api/brief/edition/retry', {})
          : await own.activeAdapter.callFeature('/api/ai/retry', { scope, today });
        await core.actions.syncServer();
        if (res?.message) core.setToast(res.message, false);
      } catch {
        core.setToast('Couldn’t restart sorting. Try again in a moment.', false);
      } finally {
        retrying = false;
      }
    },
    async sortNow(kind) {
      if (!core.isServer || core.isReadOnly() || retrying) return;
      retrying = true;
      try {
        const res = await own.activeAdapter.callFeature('/api/ai/sort-now', { scope: kind === 'mail' ? 'mail' : 'read' });
        await core.actions.syncServer();
        const why = whyNotNow(res?.job);
        if (why) core.setToast(why, false);
      } catch {
        core.setToast('Couldn’t start sorting. Try again in a moment.', false);
      } finally {
        retrying = false;
      }
    },
    async retryX() {
      if (!core.isServer || core.isReadOnly() || retrying) return;
      retrying = true;
      try {
        await own.activeAdapter.callFeature('/api/x/refresh', { force: true });
        await core.actions.syncServer();
      } catch {
        core.setToast('Couldn’t check X right now. Try again in X settings.', false);
      } finally {
        retrying = false;
      }
    },
    async refreshSection(section) {
      if (!Object.hasOwn(sections, section) || !core.isServer || core.isReadOnly() ||
          state.sectionRefresh[section]?.busy || (section === 'agents' && state.sessions.busy) ||
          !canRefresh(state, section)) return false;
      const payload = section === 'mail' ? mailTarget(state) : {};
      set(section, { busy: true });
      let ok = false;
      let names = [];
      try {
        const answer = await own.activeAdapter.callFeature(sections[section].path, payload);
        const synced = await core.actions.syncServer();
        ok = answer.ok && synced.ok;
        if (!ok) names = [...(Array.isArray(answer.failedSources) ? answer.failedSources : []), ...(answer.socialFailed ? ['your social accounts'] : [])];
      } catch {
        // The header keeps the retry visible after a failed request.
      } finally {
        set(section, { busy: false, failed: !ok, checked: ok, ...(names.length ? { names } : {}) });
      }
      return ok;
    },
  };
}

export function renderSectionRefreshButton(state, section) {
  if (!state.isServerMode || state.isReadOnly || !canRefresh(state, section)) return '';
  const { busy, failed } = state.sectionRefresh?.[section] || {};
  const { label, retry } = sections[section];
  const name = failed ? retry : label;
  const disabled = busy || (section === 'agents' && state.sessions?.busy);
  const isMail = section === 'mail';
  return `<button type="button" class="${isMail ? 'text-btn mail-head-action' : 'icon-btn'} section-refresh" data-action="section-refresh" data-section="${section}" aria-label="${name}" title="${name}" ${disabled ? 'disabled' : ''} ${busy ? 'aria-busy="true"' : ''}>${iconSvg('reset', 17)}${isMail ? `<span>${failed ? 'Retry' : 'Check mail now'}</span>` : ''}</button>`;
}

/** "Dezeen", "Dezeen and BBC World", "Dezeen, BBC World and 3 more". */
function listNames(names) {
  if (names.length === 1) return names[0];
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

export function renderSectionRefreshStatus(state, section) {
  if (!state.isServerMode || state.isReadOnly || !canRefresh(state, section)) return '';
  const { busy, failed, checked, names } = state.sectionRefresh?.[section] || {};
  const words = sections[section];
  const problem = failed && names?.length ? `Couldn’t refresh ${escapeHtml(listNames(names))}. Check Sources or try again in a moment.` : words.problem;
  return `<div class="section-refresh-status" role="status">${busy ? words.checking : failed ? problem : checked ? words.checked || '' : ''}</div>`;
}
