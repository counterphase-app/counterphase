import { socialNetworkLabel, socialNetworkOf } from '../places/feed/socialNetworks.js';
import { escapeHtml } from './html.js';
import { iconSvg } from './icons.js';

const providers = [
  [/^(icloud|me|mac)(\.com)?$/, 'iCloud', 'iC', 'agents'],
  [/^(gmail|googlemail)(\.com)?$/, 'Gmail', 'G', 'world'],
  [/^(outlook|hotmail|live|office365)(\.com|\.co\.uk)?$/, 'Outlook', 'O', 'agents'],
];

function sourceMark(source, name, icon = '') {
  return `<span class="origin-mark is-${source}" role="img" aria-label="${name}" title="${name}">${icon ? iconSvg(icon, 14) : '<span class="origin-logo" aria-hidden="true"></span>'}</span>`;
}

export const socialOriginMark = (network) => sourceMark(network, socialNetworkLabel(network));

export function originMark(state, item) {
  const network = socialNetworkOf(item);
  if (network) return socialOriginMark(network);
  if (item.kind === 'podcast') return sourceMark('podcast', 'Podcast', 'podcast');
  if (item.kind === 'reading' && item.isRss) return sourceMark('rss', 'RSS', 'rss');

  // Identify a mailbox by its own label. The sender can be on any service.
  if (item.kind === 'mail') {
    const account = state.server?.mail?.list?.find(a => a.source === item.mail?.account);
    const label = (account?.label || '').trim().toLowerCase().split('@').pop();
    const provider = providers.find(([pattern]) => pattern.test(label));
    if (!provider) return '';
    const [, name, letters, tone] = provider;
    return `<span class="origin-mark tone-${tone}" role="img" aria-label="${escapeHtml(name)}" title="${escapeHtml(name)}">${letters}</span>`;
  }
  return '';
}
