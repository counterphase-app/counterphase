/** Social network filter: All · X · Bluesky · Mastodon (connected networks only). */

export const SOCIAL_NETWORKS = Object.freeze([
  { id: 'x', label: 'X' },
  { id: 'bluesky', label: 'Bluesky' },
  { id: 'mastodon', label: 'Mastodon' },
]);

const KNOWN_IDS = new Set(SOCIAL_NETWORKS.map(({ id }) => id));
const LABELS = Object.freeze(Object.fromEntries([['all', 'All'], ...SOCIAL_NETWORKS.map(({ id, label }) => [id, label])]));

export function normalizeSocialNetwork(value) {
  if (typeof value !== 'string') return 'all';
  const key = value.trim().toLowerCase();
  return KNOWN_IDS.has(key) ? key : 'all';
}

export function socialNetworkLabel(id) {
  return LABELS[normalizeSocialNetwork(id)] || 'All';
}

/** Which network a social item came from: 'x' | 'bluesky' | 'mastodon' | null. */
export function socialNetworkOf(item) {
  if (!item || item.kind !== 'social') return null;
  const raw = typeof item.extra?.network === 'string' ? item.extra.network.trim().toLowerCase() : '';
  if (KNOWN_IDS.has(raw)) return raw;
  if (item.extra?.via === 'grok-x' || item.extra?.xHandle) return 'x';
  const sourceId = typeof item.sourceId === 'string' ? item.sourceId : '';
  if (sourceId.startsWith('social:x:')) return 'x';
  if (sourceId.startsWith('social:bluesky:')) return 'bluesky';
  if (sourceId.startsWith('social:mastodon:')) return 'mastodon';
  const label = typeof item.sourceLabel === 'string' ? item.sourceLabel : '';
  if (label === 'X via Grok' || label.startsWith('X via Grok ·')) return 'x';
  const address = item.sourceUrl || item.url || '';
  if (address) {
    try {
      const { hostname, pathname } = new URL(address);
      const host = hostname.replace(/^www\./, '').toLowerCase();
      if (host === 'bsky.app') return 'bluesky';
      if (['x.com', 'twitter.com', 'mobile.twitter.com'].includes(host)) return 'x';
      if (/^\/@[^/]+\/\d+\/?$/.test(pathname) || /^\/users\/[^/]+\/statuses\/\d+\/?$/.test(pathname) || /^\/notice\/[A-Za-z0-9]+\/?$/.test(pathname)) return 'mastodon';
    } catch {
      // Ignore malformed URLs.
    }
  }
  return null;
}

/**
 * Connected social networks in canonical order: X, Bluesky, Mastodon.
 * Uses server module status when available; otherwise infers from social items.
 */
export function connectedSocialNetworks(state) {
  const hasServerNetworks = Array.isArray(state?.server?.sources?.networks);
  const hasServerX = state?.server?.x != null;
  if (hasServerNetworks || hasServerX) {
    const connected = new Set();
    if (state.server?.x?.enabled) connected.add('x');
    if (hasServerNetworks) {
      for (const entry of state.server.sources.networks) {
        const id = normalizeSocialNetwork(entry);
        if (id !== 'all') connected.add(id);
      }
    }
    return SOCIAL_NETWORKS.map(({ id }) => id).filter((id) => connected.has(id));
  }
  const seen = new Set();
  for (const item of state?.items || []) {
    const net = socialNetworkOf(item);
    if (net) seen.add(net);
  }
  return SOCIAL_NETWORKS.map(({ id }) => id).filter((id) => seen.has(id));
}

export function canFilterSocialNetworks(state) {
  return connectedSocialNetworks(state).length >= 2;
}

/** Active network filter when in Social; falls back to 'all' if < 2 connected or network disconnected. */
export function effectiveSocialNetwork(state) {
  const connected = connectedSocialNetworks(state);
  if (connected.length < 2) return 'all';
  const chosen = normalizeSocialNetwork(state?.feed?.socialNetwork);
  return chosen !== 'all' && connected.includes(chosen) ? chosen : 'all';
}

export function shouldShowSocialNetworkFilter(state) {
  return state?.section === 'social' && canFilterSocialNetworks(state);
}

export function countSocialNetworks(items) {
  const counts = { x: 0, bluesky: 0, mastodon: 0 };
  for (const item of items || []) {
    const net = socialNetworkOf(item);
    if (net && net in counts) counts[net] += 1;
  }
  return counts;
}
