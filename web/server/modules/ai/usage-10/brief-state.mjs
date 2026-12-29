/** Brief states for AI usage (Run 10). Emits placeholder tokens only, never user-facing copy. */
import { dayOf as defaultDayOf } from '../limits.mjs';

export const ROLES = Object.freeze(['sorting', 'intelligence']);
export const FAILURE_REASONS = Object.freeze(['outage', 'exhaustion']);

export const DAILY_LIMIT_TOKEN = '[PLACEHOLDER: brief-daily-limit-line]';
export const USAGE_COUNTS_TOKEN = '[PLACEHOLDER: brief-usage-counts-line]';
export const BOTH_ROLES_WITHOUT_AI_TOKEN = '[PLACEHOLDER: brief-both-roles-without-ai]';

export function roleWarningToken(role, reason) {
  if (!ROLES.includes(role)) throw new TypeError(`Unknown role: ${String(role)}`);
  if (!FAILURE_REASONS.includes(reason)) throw new TypeError(`Unknown failure reason: ${String(reason)}`);
  return `[PLACEHOLDER: brief-role-${role}-${reason}]`;
}

export function roleSetupAgainToken(role) {
  if (!ROLES.includes(role)) throw new TypeError(`Unknown role: ${String(role)}`);
  return `[PLACEHOLDER: brief-role-setup-again-${role}]`;
}

/** @param {{ now?: () => number, dayOf?: (at: number) => string }} [options] */
export function createBriefState({ now = Date.now, dayOf = defaultDayOf } = {}) {
  const roles = {
    sorting: { status: 'ready', reason: null },
    intelligence: { status: 'ready', reason: null },
  };
  let dailyLimitDay = null;

  const today = () => dayOf(now());
  const dailyLimitLineVisible = () => dailyLimitDay !== null && dailyLimitDay === today();

  return {
    recordDailyLimitHit() {
      if (dailyLimitDay === null) dailyLimitDay = today();
      return dailyLimitDay;
    },
    recordCapacityRenewed() {
      dailyLimitDay = null;
    },
    dailyLimitLineVisible,
    setRoleFailure(role, reason) {
      if (!ROLES.includes(role)) throw new TypeError(`Unknown role: ${String(role)}`);
      if (!FAILURE_REASONS.includes(reason)) throw new TypeError(`Unknown failure reason: ${String(reason)}`);
      roles[role] = { status: 'failed', reason };
    },
    setRoleReady(role) {
      if (!ROLES.includes(role)) throw new TypeError(`Unknown role: ${String(role)}`);
      roles[role] = { status: 'ready', reason: null };
    },
    roleStatus(role) {
      if (!ROLES.includes(role)) throw new TypeError(`Unknown role: ${String(role)}`);
      return { ...roles[role] };
    },
    withoutAiIndicatorVisible() {
      return ROLES.every((role) => roles[role].status !== 'ready');
    },
    visibleTokens({ withCounts = false } = {}) {
      const tokens = [];
      if (dailyLimitLineVisible()) tokens.push(DAILY_LIMIT_TOKEN);
      if (withCounts) tokens.push(USAGE_COUNTS_TOKEN);
      for (const role of ROLES) {
        const entry = roles[role];
        if (entry.status === 'failed') {
          tokens.push(roleWarningToken(role, entry.reason));
          tokens.push(roleSetupAgainToken(role));
        }
      }
      if (this.withoutAiIndicatorVisible()) tokens.push(BOTH_ROLES_WITHOUT_AI_TOKEN);
      return tokens;
    },
  };
}
