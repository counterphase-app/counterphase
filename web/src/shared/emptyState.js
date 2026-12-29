import { connectedSocialNetworks, effectiveSocialNetwork, shouldShowSocialNetworkFilter, socialNetworkLabel } from '../places/feed/socialNetworks.js';
import { renderSourceFilterEmpty } from '../places/feed/sourceFilter.js';
import { escapeHtml } from './html.js';
import { iconSvg } from './icons.js';
import { xStatusMessage } from './xStatus.js';

const button = (action, label) => `<button type="button" class="pill-btn" data-action="${action}">${label}</button>`;

function serverWords({ section }) {
  if (section === 'note') return { text: 'Notes you write stay on this computer.', buttons: button('toggle-composer', 'Write a note') };
  if (section === 'saved') return { text: 'What you save stays here.', buttons: '' };
  return {
    text: 'Everything in this view is clear. New items appear here when your feeds publish them.',
    buttons: `${button('open-sources', 'Add a source')} ${button('server-refresh', 'Refresh feeds')}`,
  };
}

/** A Feed that never had anything: no source yet, or none that answers. Empty when neither is the case. */
export function renderNothingYet(state) {
  if (!state.isServerMode || state.query || state.section !== 'feed' || !Array.isArray(state.server?.checks)) return '';
  const checks = state.server.checks.filter(({ type }) => !['mail', 'calendar'].includes(type));
  if (!checks.length && !state.server.x?.enabled) {
    return `<div class="empty-state"><div class="empty-ic">${iconSvg(state.section, 22)}</div><h3>No sources yet</h3>
      <p>Add a source here, or later in Settings, under Sources.</p><div class="empty-actions">${button('open-sources', 'Add a source')}</div></div>`;
  }
  const failed = checks.filter(({ state: at }) => at === 'failed');
  if (!failed.length || checks.some(({ succeededAt }) => succeededAt)) return '';
  const others = failed.length - 1;
  const who = others ? `${failed[0].title} and ${others} other ${others === 1 ? 'source do' : 'sources do'}` : `${failed[0].title} does`;
  return `<div class="empty-state"><div class="empty-ic">${iconSvg(state.section, 22)}</div>
    <p role="status">${escapeHtml(`Nothing yet. ${who} not answer at the moment.`)}</p>
    <div class="empty-actions">${button('server-refresh', 'Try again')}${button('open-sources', 'Add a source')}</div></div>`;
}

export function renderEmptyState(state) {
  const sourceEmpty = renderSourceFilterEmpty(state);
  if (sourceEmpty) return sourceEmpty;
  const nothingYet = renderNothingYet(state);
  if (nothingYet) return nothingYet;
  const socialNet = !state.query && shouldShowSocialNetworkFilter(state) ? effectiveSocialNetwork(state) : 'all';
  const isOnlyXSocial = !state.query && state.section === 'social' && state.server?.x?.enabled
    && (socialNet === 'x' || (socialNet === 'all' && connectedSocialNetworks(state).length === 1));
  if (isOnlyXSocial) {
    const socialChoice = state.server?.choices?.modules?.find?.(({ id }) => id === 'social');
    const status = xStatusMessage(state.server.x, { socialOn: socialChoice ? socialChoice.on !== false : true });
    if (status) {
      const retry = status.canRetry ? '<button type="button" class="empty-link" data-action="x-retry">Try again</button>' : '';
      const settings = status.showSettings ? '<button type="button" class="empty-link" data-action="open-x">X settings</button>' : '';
      const allBtn = socialNet === 'x' ? '<button type="button" class="empty-link" data-action="social-network" data-network="all">Show all networks</button>' : '';
      return `
        <div class="empty-state" data-x-status="${escapeHtml(status.kind)}">
          <div class="empty-ic">${iconSvg(state.section, 22)}</div>
          <p role="status">${escapeHtml(status.text)}</p>
          <div class="empty-actions">${retry}${settings}${allBtn}</div>
        </div>
      `;
    }
  }
  if (socialNet !== 'all') {
    const network = socialNetworkLabel(socialNet);
    return `
      <div class="empty-state">
        <div class="empty-ic">${iconSvg(state.section, 22)}</div>
        <h3>Nothing new from ${escapeHtml(network)}.</h3>
        <div class="empty-actions">
          <button type="button" class="empty-link" data-action="social-network" data-network="all">Show all networks</button>
        </div>
      </div>
    `;
  }
  const isSnapshot = Boolean(state.isSnapshotMode);
  const isLive = Boolean(state.isLiveMode);
  return `
    <div class="empty-state">
      <div class="empty-ic">${iconSvg(state.section, 22)}</div>
      <h3>${state.query ? 'No results' : state.section === 'saved' ? 'Nothing saved yet' : 'No items to show'}</h3>
      <p>
        ${
          state.query
            ? `No ${isLive ? 'live' : isSnapshot ? 'imported' : state.isServerMode ? '' : 'synthetic'} items match "${escapeHtml(state.query)}".`
            : isLive
              ? 'No items in this section of the current live snapshot. Switch sections or refresh from Counterphase on your Mac.'
              : isSnapshot
                ? 'No items in this section of the imported snapshot. Switch sections, import another snapshot, or return to demo data.'
                : state.isServerMode
                  ? serverWords(state).text
                  : 'Everything in this view is clear. Switch filters, press Z to undo, or reset demo data.'
        }
      </p>
      <div class="empty-actions">
        ${state.query ? '<button type="button" class="pill-btn" data-action="clear-search">Clear search</button>' : ''}
        ${
          isLive
            ? `<button type="button" class="pill-btn" data-action="live-refresh">Refresh now</button>
               <button type="button" class="disconnect-pill" data-action="live-disconnect">Disconnect</button>`
            : isSnapshot
              ? `<button type="button" class="pill-btn" data-action="trigger-import">Import another snapshot</button>
                 <button type="button" class="primary-pill" data-action="return-to-demo">Return to demo</button>`
              : `${state.canUndo ? '<button type="button" class="pill-btn" data-action="undo">Undo last action</button>' : ''}
                 ${
                   state.isServerMode
                     ? serverWords(state).buttons
                     : '<button type="button" class="pill-btn" data-action="reset-demo">Reset demo data</button>'
                 }`
        }
      </div>
    </div>
  `;
}
