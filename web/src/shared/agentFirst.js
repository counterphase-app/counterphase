/**
 * Shared agent-first sorting strings & formatting (Comms-approved 15 December 2026).
 * Single source of truth used by both server modules and browser views.
 */
import { subscriptionPausePercentOf } from './subscriptionUsage.js';

export const FALLBACK_NOTE = 'Sorted without your agent.';
export const FALLBACK_TOOLTIP = 'Your agent wasn’t available or today’s limit was reached, so Counterphase used its own rules.';
export const BUDGET_EXHAUSTED_NOTE = 'Today’s limit is used. Items that still need sorting stay under Not sorted yet.';
export const BUDGET_EXHAUSTED_COMPACT = 'Today’s limit is used · Not sorted yet';
export const PICKED_BY_AGENT_EARLIER = 'Picked by your agent earlier.';
export const AGENT_FOUND_IMPORTANT = 'Your agent found this important.';
export const pickedByAgentAt = (time) => `Picked by your agent at ${time}.`;
export const AGENT_SORTING_TITLE = 'Automatic requests';
export const AGENT_SORTING_HELP = (percent) => `On Unlimited, subscription requests pause when reported use reaches ${subscriptionPausePercentOf(percent)}% of a plan limit. Sorting right after setup is not counted towards a daily request limit. Questions in Ask are counted separately.`;
export const AGENT_SORTING_CHOICES = Object.freeze([0, 1, 12, 24, 48, 100]);
export const DEFAULT_AGENT_SORTING_BUDGET = 24;

/** Comms-approved copy for empty "For you" invite (15 December 2026). */
export const FOR_YOU_INVITE_LINE = 'No recommendations yet. Tell your agent what you’d like to see.';
export const FOR_YOU_INVITE_BUTTON = 'Tell your agent';
export const FOR_YOU_INVITE_PROMPT = 'Here’s what I’d like to see more of in my Feed: ';
export const FOR_YOU_REFILLING_LINE = 'Finding more…';

/** Comms-approved value formatting for Settings → Your AI & usage → Agent sorting. */
export function formatAgentSortingBudget(limit) {
  if (limit === 0) return 'Off';
  if (limit === 1) return 'Once a day';
  return `Up to ${limit} times a day`;
}

/** Comms' words (15 Dec 2026): label and count for agent calls saved by sorting on this computer. */
export const LOCAL_SORT_SAVED_LABEL = 'Sorted on this computer';
export function formatCallsSavedToday(count) {
  if (!count || count <= 0) return '';
  return count === 1 ? '1 agent request avoided today' : `${count.toLocaleString('en-GB')} agent requests avoided today`;
}
/** The longer sentence for the AI settings dialog, with its full stop. */
export function formatCallsSavedSentence(count) {
  const line = formatCallsSavedToday(count);
  return line ? `${line} by sorting on this computer.` : '';
}

/** Daily automatic request presets (aligned with server/modules/ai/usage-level.mjs). */
export const USAGE_LEVEL_PRESETS = Object.freeze({
  off: { preset: 'off', limit: 0, label: 'Off' },
  low: { preset: 'low', limit: 24, label: 'Low (24 a day)' },
  standard: { preset: 'standard', limit: 72, label: 'Standard (72 a day)' },
  high: { preset: 'high', limit: 144, label: 'High (144 a day)' },
  unlimited: { preset: 'unlimited', limit: null, label: 'Unlimited' },
});
export const USAGE_LEVEL_ORDER = Object.freeze(['off', 'low', 'standard', 'high', 'unlimited']);

/** Placeholder pending Comms wording for the steady indicator when both roles fail. */
export const WITHOUT_AI_LABEL = 'Without AI';
export const WITHOUT_AI_NOTE = 'Sorting uses Counterphase’s rules. Summaries and answers are unavailable.';

const PRESET_BY_LIMIT = Object.freeze({ 0: 'off', 24: 'low', 72: 'standard', 144: 'high' });

/** Normalises a server AI status or usageLevel object into `{ preset, limit }`. */
export function usageLevelFromStatus(ai) {
  const level = ai?.usageLevel;
  if (level && typeof level === 'object') {
    if (level.preset === 'custom' && Number.isInteger(level.limit) && level.limit >= 1 && level.limit <= 200) {
      return { preset: 'custom', limit: level.limit };
    }
    if (Object.hasOwn(USAGE_LEVEL_PRESETS, level.preset)) {
      const limit = USAGE_LEVEL_PRESETS[level.preset].limit;
      if (Number.isInteger(level.limit) && level.limit > 0 && level.limit <= 200 && level.limit !== limit) {
        return { preset: 'custom', limit: level.limit };
      }
      return { preset: level.preset, limit };
    }
  }
  const budget = ai?.agentSortingBudget;
  if (Number.isInteger(budget) && budget >= 0 && budget <= 200) {
    const preset = PRESET_BY_LIMIT[budget];
    if (preset) return { preset, limit: USAGE_LEVEL_PRESETS[preset].limit };
    return { preset: 'custom', limit: budget };
  }
  return { preset: 'low', limit: 24 };
}

export function usageLevelKey(level) {
  if (!level) return 'low';
  if (level.preset === 'custom' && Number.isInteger(level.limit)) return `custom:${level.limit}`;
  return Object.hasOwn(USAGE_LEVEL_PRESETS, level.preset) ? level.preset : 'low';
}

export function parseUsageLevelKey(value) {
  const text = String(value || '').trim().toLowerCase();
  if (Object.hasOwn(USAGE_LEVEL_PRESETS, text)) return { preset: text };
  const custom = /^custom:(\d+)$/.exec(text);
  if (custom) {
    const limit = Number(custom[1]);
    if (Number.isInteger(limit) && limit >= 1 && limit <= 200) return { preset: 'custom', limit };
  }
  return { preset: 'low' };
}

export function formatUsageLevel(level) {
  const current = level && typeof level === 'object' ? level : { preset: 'low', limit: 24 };
  if (current.preset === 'custom' && Number.isInteger(current.limit)) return current.limit === 200 ? 'Full (200 a day)' : `Custom (${current.limit} a day)`;
  return USAGE_LEVEL_PRESETS[current.preset]?.label || USAGE_LEVEL_PRESETS.low.label;
}

/** Options for the daily automatic request level selector, preserving a custom value when active. */
export function usageLevelOptions(level, recommended) {
  const current = level && typeof level === 'object' ? level : { preset: 'low', limit: 24 };
  const list = USAGE_LEVEL_ORDER.map((preset) => ({ value: preset, label: USAGE_LEVEL_PRESETS[preset].label }));
  list.splice(-1, 0, { value: 'custom:200', label: 'Full (200 a day)' });
  if (current.preset === 'custom' && Number.isInteger(current.limit) && current.limit !== 200) {
    list.push({ value: `custom:${current.limit}`, label: formatUsageLevel(current) });
  }
  return list.map(option => option.value === recommended ? { ...option, label: option.label + ' (Recommended)' } : option);
}

/** Formats automatic and direct requests for the daily summary. */
export function formatDailyUsageLine({ used = 0, limit = 24, direct = 0 } = {}) {
  const parts = [];
  if (limit === null) {
    parts.push(`${used.toLocaleString('en-GB')} automatic ${used === 1 ? 'request' : 'requests'} today`);
  } else {
    parts.push(`${used.toLocaleString('en-GB')} of ${limit.toLocaleString('en-GB')} automatic requests`);
  }
  if (direct > 0) {
    parts.push(`${direct.toLocaleString('en-GB')} direct ${direct === 1 ? 'request' : 'requests'}`);
  }
  return parts.join(' · ');
}

/** Reports token totals separately from request counts. */
export function formatTokenUsage({ reportedTokens = 0, reportedCalls = 0, unreported = 0 } = {}) {
  const parts = [];
  if (reportedCalls > 0 && reportedTokens > 0) {
    parts.push(`${reportedTokens.toLocaleString('en-GB')} tokens reported`);
  }
  if (unreported > 0) {
    parts.push(`${unreported.toLocaleString('en-GB')} ${unreported === 1 ? 'request' : 'requests'} without token counts`);
  }
  return parts.join(' · ');
}
