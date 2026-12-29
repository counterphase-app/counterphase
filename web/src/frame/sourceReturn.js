/** A paused browser or sleeping computer leaves a gap between the visible page's heartbeats. */
export function sourceReturn({ check, online, now = Date.now, gapMs = 120_000 }) {
  let lastSeen = now();
  let pending = null;
  return ({ restored = false, visible = true } = {}) => {
    if (!visible) return pending;
    const at = now();
    const wasAway = at - lastSeen >= gapMs;
    lastSeen = at;
    if (!online() || (!restored && !wasAway)) return pending;
    pending ||= Promise.resolve().then(check).finally(() => { pending = null; });
    return pending;
  };
}
