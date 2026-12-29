function minutesOf(item) {
  if (Number.isFinite(item.durationSec) && item.durationSec > 0) return Math.round(item.durationSec / 60);
  if (typeof item.body === 'string' && item.body.trim()) return Math.max(1, Math.round(item.body.trim().split(/\s+/).length / 220));
  return 0;
}

export function topicsOf(item) {
  const fromChips = Array.isArray(item.chips) ? item.chips.map((c) => (typeof c === 'string' ? c : c?.label)).filter(Boolean) : [];
  const fromTopics = Array.isArray(item.topics) ? item.topics.filter((t) => typeof t === 'string' && t.trim()) : [];
  return [...new Set([...fromTopics, ...fromChips])];
}

export function filterSavedItems(items, filters = {}) {
  const { type = 'all', length = 'all', source = 'all', readState = 'all', topic = 'all', sort = 'newest' } = filters || {};
  const filtered = (items || []).filter((item) => {
    if (type !== 'all' && item.kind !== type) return false;
    if (source !== 'all' && (item.sourceLabel || '') !== source) return false;
    if (readState === 'unread' && (item.read || item.status === 'done')) return false;
    if (readState === 'read' && !item.read && item.status !== 'done') return false;
    if (length !== 'all') {
      const mins = minutesOf(item);
      if (length === 'short' && !(mins > 0 && mins <= 5)) return false;
      if (length === 'medium' && !(mins > 5 && mins <= 15)) return false;
      if (length === 'long' && !(mins > 15)) return false;
    }
    if (topic !== 'all' && !topicsOf(item).includes(topic)) return false;
    return true;
  });
  if (sort === 'oldest') {
    return filtered.sort((a, b) => {
      if (a.publishedAt && b.publishedAt) return a.publishedAt - b.publishedAt;
      return (b.publishedAt || 0) - (a.publishedAt || 0) || (b.sortOrder || 0) - (a.sortOrder || 0);
    });
  }
  return filtered;
}
